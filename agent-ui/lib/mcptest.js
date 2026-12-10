// @ts-check
// "MCP server" test jobs: connect, run the checks (lib/mcp-check), render the UI tools, optionally ask a model which
// tool it would pick for realistic requests (tool selection evals), compare with the previous test of the same
// server, export JUnit for CI. One job at a time; state and widget screenshots in <data>/mcptests/<id>/.
// Access headers (tokens) live only in memory for the job: a repeated test needs them again.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const check = require('./mcp-check');
const guard = require('./net-guard');

/** @param {any} [opts] */
function create({ dataDir, complete = null, runCheck = check.run } = {}) {
  const root = path.join(dataDir, 'mcptests');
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
  /** Keep the trace small on disk: the last 300 messages, long payloads cut. */
  const slimTrace = (t) => (t || []).slice(-300).map((x) => { const s = JSON.stringify(x.msg); return { t: x.t, dir: x.dir, sse: x.sse || undefined, method: x.msg && (x.msg.method || (x.msg.error ? 'error' : 'result')), id: x.msg && x.msg.id, text: s.length > 1500 ? s.slice(0, 1500) + '…' : s }; });

  async function runJob(j, secret) {
    j.status = 'running'; j.startedAt = new Date().toISOString(); save(j);
    try {
      const r = await runCheck({ url: j.url || undefined, command: j.command || undefined, args: j.args, headers: secret.headers, transport: j.transport || undefined, allowTools: j.allowTools, callTools: j.callTools, widgets: j.widgets !== false, shotDir: dirOf(j.id), onProgress: (p) => { if (j.cancel) throw new Error('cancelled'); log(j, p.text); } });
      Object.assign(j, { server: r.server, tools: r.tools.map((t) => ({ name: t.name, title: t.title, description: String(t.description || '').slice(0, 600), inputSchema: t.inputSchema, annotations: t.annotations, ui: !!(t._meta && (t._meta.ui || t._meta['ui/resourceUri'] || t._meta['openai/outputTemplate'])) })),
        resources: r.resources.slice(0, 100).map((x) => ({ uri: x.uri, name: x.name, mimeType: x.mimeType })), prompts: r.prompts.slice(0, 100).map((x) => ({ name: x.name, description: x.description, arguments: x.arguments })),
        checks: r.checks, calls: r.calls, widgets: r.widgets, summary: r.summary, trace: slimTrace(r.trace), ms: r.ms });
      save(j);
      if (j.evals && complete && r.tools.length) {
        log(j, 'Asking a model which tool it would pick for realistic requests');
        try {
          j.evalResult = await check.evals({ tools: r.tools, complete, cases: j.evalCases });
          const bad = j.evalResult.perTool.filter((p) => p.right < p.cases);
          j.checks.push({ id: 'tool-selection', group: 'Evals', title: 'A model picks the right tool from your descriptions', severity: 'Major', verdict: j.evalResult.accuracy === null ? 'skipped' : bad.length ? (j.evalResult.accuracy >= 80 ? 'warn' : 'fail') : 'pass',
            detail: `${j.evalResult.accuracy}% of ${j.evalResult.cases.length} request(s)${bad.length ? '; confused: ' + bad.map((p) => `${p.tool} → ${Object.keys(p.confusedWith).join('/')}`).join(', ') : ''}`, evidence: '' });
        } catch (e) { log(j, 'Evals failed: ' + String(e.message).split('\n')[0]); j.evalError = String(e.message).split('\n')[0]; }
      }
      j.summary = { checks: j.checks.length, passed: j.checks.filter((x) => x.verdict === 'pass').length, failed: j.checks.filter((x) => x.verdict === 'fail').length, warnings: j.checks.filter((x) => x.verdict === 'warn').length, calls: (j.calls || []).length,
        critical: j.checks.filter((x) => x.verdict === 'fail' && x.severity === 'Critical').length };
      const prev = [...jobs.values()].filter((x) => x.id !== j.id && x.target === j.target && x.status === 'done' && x.checks).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (prev) {
        const before = new Map(prev.checks.map((x) => [x.id, x.verdict]));
        j.compare = { with: prev.id, at: prev.createdAt, newlyFailing: j.checks.filter((x) => x.verdict === 'fail' && before.get(x.id) === 'pass').map((x) => x.id), fixed: j.checks.filter((x) => x.verdict === 'pass' && before.get(x.id) === 'fail').map((x) => x.id) };
      }
      j.status = 'done';
      log(j, `Done: ${j.summary.passed} passed, ${j.summary.failed} failed, ${j.summary.warnings} warning(s), ${j.summary.calls} tool call(s)`);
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
      j.command = str(b.command, 300); j.args = (Array.isArray(b.args) ? b.args : String(b.args || '').split(' ').filter(Boolean)).map((x) => str(x, 300)).slice(0, 30);
      j.target = `stdio:${j.command} ${j.args.join(' ')}`;
    } else {
      let u;
      try { u = new URL(String(b.url || '').trim()); } catch (_) { throw Object.assign(new Error('Give the MCP server\'s address, e.g. https://example.com/mcp'), { status: 400 }); }
      if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Only http(s) addresses (or a local command) can be tested.'), { status: 400 });
      if (guard.hosted()) await guard.assertPublicUrl(u.toString()).catch((e) => { throw Object.assign(new Error(e.message), { status: 400 }); });
      j.url = u.toString(); j.target = j.url;
    }
    const allow = (Array.isArray(b.allowTools) ? b.allowTools : String(b.allowTools || '').split(/[\s,]+/)).map((x) => str(x, 128)).filter(Boolean).slice(0, 50);
    if (allow.length && !b.confirmTestServer) throw Object.assign(new Error('Calling tools that may change data needs a test server. Confirm that this server is one.'), { status: 400 });
    Object.assign(j, { transport: ['http', 'sse'].includes(b.transport) ? b.transport : '', allowTools: allow, callTools: b.callTools === 'none' ? 'none' : 'read-only', widgets: b.widgets !== false,
      evals: !!b.evals, evalCases: str(b.evalCases, 6000), headerNames: [] });
    const headers = {};
    if (b.token) headers.authorization = /^(bearer|basic) /i.test(String(b.token)) ? str(b.token, 4000) : `Bearer ${str(b.token, 4000)}`;
    if (b.headers && typeof b.headers === 'object') for (const [k, v] of Object.entries(b.headers).slice(0, 10)) if (/^[A-Za-z0-9-]{1,60}$/.test(k) && typeof v === 'string') headers[k.toLowerCase()] = v.slice(0, 4000);
    j.headerNames = Object.keys(headers);
    jobs.set(j.id, j); save(j);
    chain = chain.then(() => runJob(j, { headers }), () => runJob(j, { headers }));
    return summary(j);
  }
  const summary = (j) => ({ id: j.id, target: j.target, url: j.url, command: j.command, status: j.status, progress: j.progress, createdAt: j.createdAt, finishedAt: j.finishedAt, error: j.error, server: j.server ? { name: j.server.name, version: j.server.version, protocolVersion: j.server.protocolVersion, transport: j.server.transport } : null, summary: j.summary || null, compare: j.compare || null });
  const list = () => [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50).map(summary);
  const get = (id) => { const j = jobs.get(id); if (!j) throw Object.assign(new Error('Not found'), { status: 404 }); return j; };
  function cancel(id) { const j = get(id); if (j.status === 'queued' || j.status === 'running') { j.cancel = true; if (j.status === 'queued') { j.status = 'cancelled'; save(j); } } return summary(j); }
  function remove(id) { const j = get(id); if (j.status === 'running') throw Object.assign(new Error('Stop it first.'), { status: 409 }); jobs.delete(id); fs.rmSync(dirOf(id), { recursive: true, force: true }); }
  function screenshot(id, file) { get(id); if (!/^w-\d{1,3}-(desktop|phone)\.jpg$/.test(file)) throw Object.assign(new Error('Not found'), { status: 404 }); return fs.readFileSync(path.join(dirOf(id), file)); }
  async function rerun(id, b = {}) {
    const j = get(id);
    return start({ url: j.url, command: j.command, args: j.args, transport: j.transport, allowTools: j.allowTools, confirmTestServer: !!(j.allowTools && j.allowTools.length), callTools: j.callTools, widgets: j.widgets, evals: j.evals, evalCases: j.evalCases, token: b.token, headers: b.headers });
  }
  return { start, rerun, list, get, summary, cancel, remove, screenshot, idle: () => chain };
}

/** JUnit XML of a finished test: one test case per check (CI systems show it as a test report). */
function junit(j) {
  const x = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const checks = j.checks || [];
  const cases = checks.map((c) => `  <testcase classname="mcp.${x(c.group)}" name="${x(c.id)}: ${x(c.title)}">${c.verdict === 'fail' ? `<failure message="${x(c.severity)}: ${x((c.detail || '').slice(0, 300))}">${x(c.detail)}${c.evidence ? '\n' + x(c.evidence) : ''}</failure>` : c.verdict === 'skipped' ? `<skipped message="${x(c.detail)}"/>` : ''}</testcase>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="Flawtrace MCP server test: ${x(j.target)}" tests="${checks.length}" failures="${checks.filter((c) => c.verdict === 'fail').length}" skipped="${checks.filter((c) => c.verdict === 'skipped').length}" time="${((j.ms || 0) / 1000).toFixed(1)}">\n${cases}\n</testsuite>\n`;
}

module.exports = { create, junit };
