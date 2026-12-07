// "Prompt tests" of an MCP server as jobs: the prompts (the team's own and/or written by a model from the tools),
// configurations (models × system prompts), repeats and parallelism → lib/mcp-evals → a report with the confusion
// matrix, kept in <data>/mcpprompts/<id>/ and compared with the previous test of the same server.
// The server's access token lives only in memory for the job.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ev = require('./mcp-evals');
const guard = require('./net-guard');

function create({ dataDir, complete = null, turnFor = () => null, runEvals = ev.run, budget = () => null } = {}) {
  const root = path.join(dataDir, 'mcpprompts');
  const jobs = new Map();
  let chain = Promise.resolve();
  const dirOf = (id) => path.join(root, id);
  const save = (j) => { try { fs.mkdirSync(dirOf(j.id), { recursive: true }); const tmp = path.join(dirOf(j.id), 'job.json.tmp'); fs.writeFileSync(tmp, JSON.stringify(j)); fs.renameSync(tmp, path.join(dirOf(j.id), 'job.json')); } catch (_) { /* best effort */ } };
  try {
    for (const id of fs.readdirSync(root)) {
      try { const j = JSON.parse(fs.readFileSync(path.join(root, id, 'job.json'), 'utf8')); if (j.status === 'running' || j.status === 'queued') { j.status = 'failed'; j.error = 'the server restarted during the test'; } jobs.set(j.id, j); } catch (_) { /* damaged */ }
    }
  } catch (_) { /* none */ }
  const log = (j, text) => { j.log.push({ at: new Date().toISOString(), text: String(text).slice(0, 300) }); if (j.log.length > 200) j.log.shift(); j.progress = text; };

  async function runJob(j, secret) {
    j.status = 'running'; j.startedAt = new Date().toISOString(); save(j);
    try {
      const b = budget();
      if (b && b.limit && b.used >= b.limit) throw new Error(`The daily token budget of this workspace is used up (${b.used.toLocaleString('en')} of ${b.limit.toLocaleString('en')}).`);
      let cases = j.fixedCases || ev.parseCases(j.ownCases);
      if (j.generate && !j.fixedCases) {
        if (!complete) throw new Error('Writing prompts needs an AI provider (Settings › AI provider).');
        log(j, 'Reading the tools and writing test prompts');
        const { connect } = require('./mcp-test-client');
        const c = await connect({ url: j.url, command: j.command, args: j.args, headers: secret.headers });
        let tools = [];
        try { tools = ((await c.request('tools/list')) || {}).tools || []; } finally { await c.close().catch(() => {}); }
        const g = await ev.generateCases({ tools, complete, perTool: j.perTool, categories: j.categories });
        cases = [...cases, ...g.cases];
        log(j, `${g.cases.length} prompt(s) written${g.dropped.length ? `, ${g.dropped.length} dropped (they named tools the server does not have)` : ''}`);
      }
      cases = cases.filter((c) => j.categories.includes(c.category) || c.own);
      j.cases = cases;
      save(j);
      const r = await runEvals({ url: j.url, command: j.command, args: j.args, headers: secret.headers, configs: j.configs, cases, repeats: j.repeats, concurrency: j.concurrency,
        allowTools: j.allowTools, turnFor, complete, judgeAnswers: j.judge, onProgress: (p) => log(j, p.text), isCancelled: () => j.cancel });
      if (j.cancel) throw new Error('cancelled');
      j.result = r;
      j.markdown = ev.markdown(r, { title: 'MCP prompt test' });
      const prev = [...jobs.values()].filter((x) => x.id !== j.id && x.target === j.target && x.status === 'done' && x.result).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (prev) j.compare = { with: prev.id, at: prev.createdAt, correctBefore: prev.result.overall.correct.p, loBefore: prev.result.overall.correct.lo, hiBefore: prev.result.overall.correct.hi, correctNow: r.overall.correct.p, f1Before: prev.result.overall.matrix.f1, f1Now: r.overall.matrix.f1 };
      j.status = 'done';
      log(j, `Done: P(correct) ${(r.overall.correct.p * 100).toFixed(1)}% over ${r.overall.correct.n} conversations; TP ${r.overall.matrix.tp}, FP ${r.overall.matrix.fp}, FN ${r.overall.matrix.fn}, TN ${r.overall.matrix.tn}`);
    } catch (e) {
      j.status = e && e.message === 'cancelled' ? 'cancelled' : 'failed';
      j.error = j.status === 'cancelled' ? null : String(e && e.message || e).split('\n')[0];
      log(j, j.status === 'cancelled' ? 'Stopped' : 'Failed: ' + j.error);
    }
    j.finishedAt = new Date().toISOString();
    save(j);
  }

  async function start(b = {}) {
    const str = (v, n) => String(v || '').slice(0, n);
    const j = { id: crypto.randomBytes(6).toString('hex'), status: 'queued', createdAt: new Date().toISOString(), log: [], progress: 'Queued' };
    if (b.command) {
      if (guard.hosted()) throw Object.assign(new Error('Local (stdio) servers can only be tested in a local Flawtrace.'), { status: 400 });
      j.command = str(b.command, 300); j.args = (Array.isArray(b.args) ? b.args : String(b.args || '').split(' ').filter(Boolean)).slice(0, 30); j.target = `stdio:${j.command} ${j.args.join(' ')}`;
    } else {
      let u;
      try { u = new URL(String(b.url || '').trim()); } catch (_) { throw Object.assign(new Error('Give the MCP server\'s address, e.g. https://example.com/mcp'), { status: 400 }); }
      if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Only http(s) addresses (or a local command) can be tested.'), { status: 400 });
      if (guard.hosted()) await guard.assertPublicUrl(u.toString()).catch((e) => { throw Object.assign(new Error(e.message), { status: 400 }); });
      j.url = u.toString(); j.target = j.url;
    }
    const allow = (Array.isArray(b.allowTools) ? b.allowTools : String(b.allowTools || '').split(/[\s,]+/)).map((x) => str(x, 128)).filter(Boolean).slice(0, 50);
    if (allow.length && !b.confirmTestServer) throw Object.assign(new Error('Executing tools that may change data needs a test server. Confirm that this server is one.'), { status: 400 });
    const models = (Array.isArray(b.models) ? b.models : String(b.models || '').split(/[\s,]+/)).map((x) => str(x, 120)).filter((x) => /^[\w.:\/@-]+$/.test(x)).slice(0, 3);
    const systems = (Array.isArray(b.systems) ? b.systems : []).map((x) => str(x, 4000)).filter((x) => x.trim()).slice(0, 2);
    const configs = [];
    for (const m of models.length ? models : ['']) for (const s of systems.length ? systems : ['']) configs.push({ id: `c${configs.length + 1}`, model: m, system: s, label: [m || 'default model', s ? `system prompt ${systems.indexOf(s) + 1}` : ''].filter(Boolean).join(' · ') });
    const categories = (Array.isArray(b.categories) && b.categories.length ? b.categories : Object.keys(ev.CATEGORIES)).filter((c) => ev.CATEGORIES[c]);
    Object.assign(j, { allowTools: allow, configs, categories, generate: b.generate !== false, perTool: Math.max(1, Math.min(10, Number(b.perTool) || 3)), ownCases: str(b.cases, 30000),
      repeats: Math.max(1, Math.min(20, Number(b.repeats) || 3)), concurrency: Math.max(1, Math.min(10, Number(b.concurrency) || 3)), judge: b.judge !== false, headerNames: [] });
    if (Array.isArray(b.caseList)) j.fixedCases = b.caseList.slice(0, 300).filter((c) => c && c.prompt && ev.CATEGORIES[c.category]).map((c, i) => ({ id: String(c.id || `case-${i + 1}`).slice(0, 40), own: !!c.own, category: c.category, prompt: str(c.prompt, 4000), expect: (Array.isArray(c.expect) ? c.expect : []).map((x) => str(x, 128)), args: c.args && typeof c.args === 'object' ? c.args : {}, ask: !!c.ask, rubric: str(c.rubric, 400) }));
    if (!j.generate && !j.fixedCases && !ev.parseCases(j.ownCases).length) throw Object.assign(new Error('Add your own prompts or let Flawtrace write them.'), { status: 400 });
    const headers = {};
    if (b.token) headers.authorization = /^(bearer|basic) /i.test(String(b.token)) ? str(b.token, 4000) : `Bearer ${str(b.token, 4000)}`;
    j.headerNames = Object.keys(headers);
    jobs.set(j.id, j); save(j);
    chain = chain.then(() => runJob(j, { headers }), () => runJob(j, { headers }));
    return summary(j);
  }
  const summary = (j) => {
    const o = j.result && j.result.overall;
    return { id: j.id, target: j.target, status: j.status, progress: j.progress, createdAt: j.createdAt, finishedAt: j.finishedAt, error: j.error, configs: (j.configs || []).length, repeats: j.repeats,
      server: j.result && j.result.server ? { name: j.result.server.name, version: j.result.server.version } : null,
      result: o ? { correct: o.correct, matrix: { tp: o.matrix.tp, fp: o.matrix.fp, fn: o.matrix.fn, tn: o.matrix.tn, f1: o.matrix.f1 } } : null, compare: j.compare || null };
  };
  const list = () => [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50).map(summary);
  const get = (id) => { const j = jobs.get(id); if (!j) throw Object.assign(new Error('Not found'), { status: 404 }); return j; };
  function cancel(id) { const j = get(id); if (j.status === 'queued' || j.status === 'running') { j.cancel = true; if (j.status === 'queued') { j.status = 'cancelled'; save(j); } } return summary(j); }
  function remove(id) { const j = get(id); if (j.status === 'running') throw Object.assign(new Error('Stop it first.'), { status: 409 }); jobs.delete(id); fs.rmSync(dirOf(id), { recursive: true, force: true }); }
  /** The same prompts again (no new writing), same configurations: comparable results. */
  async function rerun(id, b = {}) {
    const j = get(id);
    return start({ caseList: j.cases || [], url: j.url, command: j.command, args: j.args, allowTools: j.allowTools, confirmTestServer: !!(j.allowTools && j.allowTools.length), models: j.configs.map((c) => c.model).filter((m, i, a) => a.indexOf(m) === i && m), systems: [...new Set(j.configs.map((c) => c.system).filter(Boolean))], categories: j.categories, generate: false, repeats: j.repeats, concurrency: j.concurrency, judge: j.judge, token: b.token });
  }
  return { start, rerun, list, get, summary, cancel, remove, idle: () => chain };
}

module.exports = { create };
