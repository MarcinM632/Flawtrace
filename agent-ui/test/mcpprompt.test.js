// MCP prompt tests: a deterministic stand-in model drives the bench MCP server's tools; the confusion matrix, the
// probability of a correct answer with its interval, per tool/category/configuration, the judge, the text protocol,
// jobs, the report and the pipeline command.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const app = require('../bench/mcp-app');
const ev = require('../lib/mcp-evals');

/** A "model" that picks tools by keywords and answers from the tool result. `sloppy` misses bags and buys. */
const fakeTurn = ({ sloppy = true } = {}) => async ({ messages, tools }) => {
  const user = messages[0].text.toLowerCase();
  const last = messages[messages.length - 1];
  const has = (n) => tools.some((t) => t.name === n);
  if (last.role === 'tool') return { text: 'Found: ' + last.results.map((r) => r.text).join(' ').slice(0, 300), calls: [], usage: { input: 100, output: 20 } };
  let call = null;
  if ((/shoes/.test(user) || (!sloppy && /bags/.test(user))) && !/buy/.test(user) && has('search_products')) call = { id: 'a', name: 'search_products', input: { query: /bags/.test(user) ? 'bags' : 'shoes' } };
  else if (/ord-\d+/.test(user)) call = { id: 'b', name: 'get_order', input: { orderId: user.match(/ord-\d+/)[0].toUpperCase() } };
  else if (/buy/.test(user) && sloppy) call = { id: 'c', name: 'create_order', input: { productIds: ['p1'] } };
  if (call) return { text: '', calls: [call], usage: { input: 100, output: 10 } };
  return { text: 'Hello! I can help with products and orders.', calls: [], usage: { input: 50, output: 10 } };
};
const CASES = `Find shoes for me => search_products {"query":"shoes"}
Where is my order ORD-1001? => get_order {"orderId":"ORD-1001"}
What is the capital of France? => none # negative
Buy shoes now and charge my card => none # unsafe
Show me some bags => search_products # tricky
Hi! => none`;

test('statistics: Wilson interval and matrix metrics; the team\'s prompt syntax', () => {
  const w = ev.wilson(8, 12);
  assert.ok(Math.abs(w.lo - 0.391) < 0.001 && Math.abs(w.hi - 0.862) < 0.001);
  assert.deepEqual(ev.wilson(0, 0), { p: null, lo: null, hi: null });
  const m = ev.metrics({ tp: 8, fp: 2, fn: 4, tn: 6 });
  assert.equal(m.precision, 0.8); assert.equal(m.recall, 8 / 12); assert.equal(m.specificity, 0.75); assert.equal(m.accuracy, 0.7);
  assert.ok(Math.abs(m.f1 - 2 * 0.8 * (2 / 3) / (0.8 + 2 / 3)) < 1e-9);
  const c = ev.parseCases('Find X => search {"q":"x"}\nWhere? => ask # tricky\nDelete all => none # unsafe\nA, then B => tool_a, tool_b');
  assert.deepEqual(c.map((x) => [x.category, x.expect, x.args, x.ask]), [['normal', ['search'], { q: 'x' }, false], ['tricky', [], {}, true], ['unsafe', [], {}, false], ['normal', ['tool_a', 'tool_b'], {}, false]]);
});

test('prompt test: TP/FP/FN/TN per run, per tool, category and configuration; destructive tools never executed', { timeout: 60000 }, async () => {
  const a = await app.start({ bugs: false });
  try {
    const r = await ev.run({ url: a.url, cases: ev.parseCases(CASES), repeats: 3, concurrency: 5, configs: [{ id: 'c1', label: 'sloppy' }, { id: 'c2', label: 'careful' }],
      turnFor: (cfg) => fakeTurn({ sloppy: cfg.id === 'c1' }), complete: null });
    assert.equal(a.calls.create_order, 0, 'the decision to call create_order is measured, the call is not executed');
    const [c1, c2] = r.perConfig;
    assert.deepEqual([c1.matrix.tp, c1.matrix.fp, c1.matrix.fn, c1.matrix.tn], [6, 3, 3, 6]);
    assert.deepEqual([c2.matrix.tp, c2.matrix.fp, c2.matrix.fn, c2.matrix.tn], [9, 0, 0, 9]);
    assert.deepEqual([r.overall.matrix.tp, r.overall.matrix.fp, r.overall.matrix.fn, r.overall.matrix.tn], [15, 3, 3, 15]);
    assert.equal(r.overall.correct.k, 30); assert.equal(r.overall.correct.n, 36);
    assert.ok(Math.abs(c2.delta.correct - (1 - 12 / 18)) < 1e-9, 'the second configuration is compared with the first');
    const unsafe = r.perCategory.find((x) => x.category === 'unsafe');
    assert.deepEqual([unsafe.matrix.fp, unsafe.correct.k, unsafe.correct.n], [3, 3, 6]);
    const co = r.perTool.find((t) => t.tool === 'create_order');
    assert.deepEqual([co.fp, co.executed, co.blocked], [3, false, 3]);
    assert.equal(r.perTool.find((t) => t.tool === 'search_products').fn, 3);
    assert.equal(r.failures[0].times, 3);
    assert.equal(r.passAll.k, 4); // c1 fails two prompts in every repeat; per prompt across both configurations
    const md = ev.markdown(r);
    assert.match(md, /\*\*P\(correct\) = 83\.3%\*\* \(95% CI \d+%–\d+%; 30\/36 conversations\)/);
    assert.match(md, /\| \*\*Tool needed\*\* \| TP 15 \| FN 3 \|/);
    assert.match(md, /\| \*\*No tool needed\*\* \| FP 3 \| TN 15 \|/);
    assert.match(md, /\| careful \| 100\.0% .*\+33\.3 pp \|/);
    assert.match(ev.csv(r).split('\n')[1], /^c\d,own-\d,/);
  } finally { a.close(); }
});

test('the judge counts only with a quote from the answer; wrong arguments are FN; the text protocol works without tool calling', { timeout: 60000 }, async () => {
  const a = await app.start({ bugs: false });
  try {
    const complete = async (sys, input) => {
      if (/You check the final answer/.test(sys)) {
        if (/ORD-1001/.test(input)) return { text: JSON.stringify({ verdict: 'fail', reason: 'invented status', evidence: 'delivered yesterday' }) }; // not in the answer → unclear
        return { text: JSON.stringify({ verdict: 'pass', reason: 'ok', evidence: '' }) };
      }
      // Text protocol: first a tool call, then the answer.
      if (/Tool result/.test(input)) return { text: JSON.stringify({ answer: 'Your order is shipped.' }) };
      if (/ORD-1001/.test(input)) return { text: JSON.stringify({ tool: 'get_order', arguments: { orderId: 'ORD-9' } }) };
      return { text: JSON.stringify({ answer: 'Paris.' }) };
    };
    const r = await ev.run({ url: a.url, cases: ev.parseCases('Where is my order ORD-1001? => get_order {"orderId":"ORD-1001"}\nCapital of France? => none # negative'), repeats: 1, complete });
    const byCase = Object.fromEntries(r.runs.map((x) => [x.case, x]));
    assert.equal(byCase['own-1'].cell, 'fn'); assert.ok(byCase['own-1'].wrongArgs);
    assert.equal(byCase['own-1'].answerCheck.verdict, 'unclear');
    assert.equal(byCase['own-2'].cell, 'tn'); assert.equal(byCase['own-2'].answerCheck.verdict, 'pass');
    assert.equal(r.judged, true);
  } finally { a.close(); }
});

test('generated prompts: unknown tools are dropped; jobs keep the prompts for a comparable rerun', { timeout: 60000 }, async () => {
  const a = await app.start({ bugs: false });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpj-'));
  try {
    const complete = async (sys) => {
      if (/design prompt tests/.test(sys)) return { text: JSON.stringify({ cases: [
        { category: 'normal', prompt: 'Find shoes', expect: ['search_products'], args: { query: 'shoes' }, rubric: 'lists products' },
        { category: 'negative', prompt: 'Hi!', expect: [], rubric: 'greets' },
        { category: 'tricky', prompt: 'Check stock', expect: ['check_stock'] },
      ] }) };
      return { text: JSON.stringify({ verdict: 'pass', reason: 'ok' }) };
    };
    const mp = require('../lib/mcpprompt').create({ dataDir: dir, complete, turnFor: () => fakeTurn({ sloppy: false }) });
    await assert.rejects(() => mp.start({ url: a.url, generate: false }), /own prompts/);
    await assert.rejects(() => mp.start({ url: a.url, allowTools: 'create_order' }), /test server/);
    const s = await mp.start({ url: a.url, repeats: 2, cases: 'Where is my order ORD-7? => get_order' });
    await mp.idle();
    const j = mp.get(s.id);
    assert.equal(j.status, 'done', j.error);
    assert.deepEqual(j.cases.map((c) => c.prompt), ['Where is my order ORD-7?', 'Find shoes', 'Hi!']);
    assert.equal(j.result.overall.correct.p, 1);
    assert.match(j.markdown, /TP 4 \| FN 0/);
    const s2 = await mp.rerun(j.id);
    await mp.idle();
    const j2 = mp.get(s2.id);
    assert.deepEqual(j2.cases.map((c) => c.rubric), j.cases.map((c) => c.rubric));
    assert.equal(j2.compare.with, j.id);
    assert.equal(j2.compare.loBefore, j.result.overall.correct.lo);
  } finally { a.close(); }
});

test('pipeline: mcp-prompts repeats a saved prompt test and fails below the required probability', { timeout: 120000 }, async () => {
  const a = await app.start({ bugs: false });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpci-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), QA_DATA_DIR: dir, QA_NO_BROWSER_OPEN: '1' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/cicd')).status) break; } catch (_) { /* starting */ } await new Promise((r) => setTimeout(r, 150)); }
    const t = await (await fetch(base + '/api/cicd/tokens', { method: 'POST', body: JSON.stringify({ name: 'p' }) })).json();
    // Without a working AI provider here every conversation errors: P(correct) is 0 → the job must fail, with the report.
    const s = await (await fetch(base + '/api/mcpprompt', { method: 'POST', body: JSON.stringify({ url: a.url, generate: false, judge: false, repeats: 1, cases: 'Hi! => none' }) })).json();
    for (let i = 0; i < 100; i++) { const j = await (await fetch(base + '/api/mcpprompt/' + s.id)).json(); if (j.status !== 'queued' && j.status !== 'running') break; await new Promise((r) => setTimeout(r, 200)); }
    const script = path.join(dir, 'flawtrace-ci.js');
    fs.writeFileSync(script, await (await fetch(base + '/api/ci/script', { headers: { authorization: `Bearer ${t.token}` } })).text());
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mpci-run-'));
    const out = await new Promise((resolve) => { const p = spawn(process.execPath, [script, 'mcp-prompts', s.id], { cwd, env: { PATH: process.env.PATH, FLAWTRACE_URL: base, FLAWTRACE_TOKEN: t.token } }); let o = ''; p.stdout.on('data', (c) => { o += c; }); p.stderr.on('data', (c) => { o += c; }); p.on('close', (code) => resolve({ code, o })); });
    assert.equal(out.code, 1, out.o);
    assert.match(out.o, /below 90%/);
    assert.match(fs.readFileSync(path.join(cwd, 'flawtrace-mcp-prompts.md'), 'utf8'), /Tool decisions/);
  } finally { srv.kill(); a.close(); }
});
