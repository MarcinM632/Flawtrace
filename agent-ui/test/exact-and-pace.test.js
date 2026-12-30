// What a real application showed (a limit of 72 bytes on a password, ten sign-ins a minute): an agent cannot count a
// long text it types itself and cannot wait, so the app makes the text (lib/exact-text.js) and waits (lib/pace.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const exact = require('../lib/exact-text');
const pace = require('../lib/pace');
const rf = require('../lib/report-format');
const { apiConfidence } = require('../lib/findings');

/** A tool server over stdin and stdout: ask(name, args) -> its answer. */
function start(args, env) {
  const p = spawn(process.execPath, args, { env: { ...process.env, ...env } }), wait = new Map();
  let buf = '', n = 0;
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); if (wait.has(m.id)) { wait.get(m.id)(m.result || { content: [{ text: m.error.message }], isError: true }); wait.delete(m.id); } } catch (_) { /* not an answer */ } } });
  const send = (method, params) => new Promise((ok) => { wait.set(++n, ok); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  return { ask: (name, a) => send('tools/call', { name, arguments: a }), tools: async () => (await send('tools/list', {})).tools, stop: () => p.kill() };
}
const text = (r) => r.content.map((c) => c.text).join('\n');

test('a text of an exact length is made by the app, and its real length is told in characters and bytes', () => {
  assert.equal(exact.expand('{repeat:a:73}').length, 73);
  assert.equal(exact.expand('{repeat:a:60}@example.com'), 'a'.repeat(60) + '@example.com');
  assert.deepEqual(exact.expand({ a: [{ p: '{repeat:ż1:3}' }], n: 5, z: null }), { a: [{ p: 'ż1ż1ż1' }], n: 5, z: null });
  const plain = { a: 'x', b: [1, 'y {repeat} {repeat:a:x}'] };
  assert.equal(exact.expand(plain), plain, 'nothing to write out: the same value');
  assert.throws(() => exact.expand('{repeat:abc:900000}'), /too long/);
  assert.deepEqual(exact.lengths({ password: 'a'.repeat(73), name: 'short', pl: 'żółw', in: { t: 'ż'.repeat(37) } }), { password: '73 characters', pl: '4 characters, 7 bytes', 'in.t': '37 characters, 74 bytes' });
  const c = exact.counts({ a: 'ż'.repeat(37), b: ['abc'] }); assert.ok([37, 74, 3].every((x) => c.has(x)));
});

test('the wait an application asks for: seconds, a date, a time of a reset', () => {
  const now = Date.parse('2026-12-30T12:00:00Z'), h = (o) => new Headers(o);
  assert.equal(pace.asked(h({ 'Retry-After': '7' }), now), 7);
  assert.equal(pace.asked(h({ 'Retry-After': 'Wed, 30 Dec 2026 12:00:30 GMT' }), now), 30);
  assert.equal(pace.asked(h({ 'X-Ratelimit-Reset': String(now / 1000 + 42) }), now), 42);
  assert.equal(pace.asked(h({ 'X-RateLimit-Reset': String(now + 5000) }), now), 5);
  assert.equal(pace.asked(h({ 'ratelimit-reset': '12' }), now), 12);
  assert.equal(pace.asked(h({ 'Retry-After': 'Wed, 30 Dec 2026 11:00:00 GMT' }), now), 0, 'a time that has passed');
  assert.equal(pace.asked(h({}), now), null);
});

test('429 is waited out and the request sent again; a long wait is not, and a run waits only so much in all', async () => {
  const say = (status, after) => ({ status, headers: new Headers(after == null ? {} : { 'retry-after': String(after) }) });
  const run = (answers, o = {}) => { const slept = [], l = pace.create({ wait: async (ms) => { slept.push(ms); }, ...o }); return { slept, send: (x) => l.send(async () => answers.shift(), x) }; };
  let r = run([say(429, 3), say(200)]), a = await r.send();
  assert.deepEqual([a.res.status, a.waited, r.slept], [200, 4000, [4000]]); assert.match(a.note, /waited 4 s and was sent again/);
  r = run([say(429), say(429), say(429)]); a = await r.send();
  assert.deepEqual([a.res.status, r.slept.length], [429, 2]); assert.match(a.note, /429 again after 30 s.*limit of the environment/s);
  r = run([say(429, 3600)]); a = await r.send();
  assert.deepEqual([a.res.status, r.slept.length], [429, 0]); assert.match(a.note, /asks to wait 60 min.*Leave the check open/s);
  r = run([say(429, 3)]); a = await r.send({ atOnce: true });
  assert.deepEqual([a.res.status, a.note, r.slept.length], [429, '', 0]);
  r = run([say(429, 5), say(200), say(429, 5), say(200)], { mostRun: 8 }); await r.send(); a = await r.send();
  assert.deepEqual([a.res.status, r.slept.length], [429, 1], 'the second wait would go over the time of the run');
  r = run([say(200)]); a = await r.send(); assert.deepEqual([a.note, a.waited], ['', 0]);
});

test('API tools: a call waits for the limit, sends a text of the exact length and says what it sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-pace-')), log = path.join(dir, 'calls.jsonl'), got = [];
  let refuse = 0;
  const app = http.createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const b = raw ? JSON.parse(raw) : null; got.push(b);
    const over = refuse > 0; if (over) refuse--;
    const code = over ? 429 : b && Buffer.byteLength(b.password || '') > 72 ? 500 : 201;
    r.writeHead(code, { 'Content-Type': 'application/json', ...(over ? { 'Retry-After': '0' } : {}) }); r.end(JSON.stringify({ message: 'm' + code }));
  });
  await new Promise((ok) => app.listen(0, '127.0.0.1', () => ok(undefined)));
  fs.mkdirSync(path.join(dir, 'specs'));
  fs.writeFileSync(path.join(dir, 'specs', 's.json'), JSON.stringify({ openapi: '3.0.0', info: { title: 'S', version: '1' }, paths: { '/shares': { put: { operationId: 'put_shares', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { password: { type: 'string', maxLength: 72 } } } } } }, responses: { 201: { description: 'ok' } } } } } }));
  const s = start([path.join(__dirname, '..', 'mcp', 'api-server.js')], { QA_SPECS_DIR: path.join(dir, 'specs'), QA_SOURCES_FILE: path.join(dir, 'none.json'), QA_CALL_LOG: log, API_BASE_URL: `http://127.0.0.1:${/** @type {any} */ (app.address()).port}` });
  const call = async (a) => JSON.parse(text(await s.ask('general_call_endpoint', { method: 'PUT', path: '/shares', ...a })));
  try {
    refuse = 1;
    const a = await call({ body: { password: '{repeat:a:73}' } });
    assert.equal(got.length, 2, 'refused once, then sent again'); assert.equal(got[1].password, 'a'.repeat(73));
    assert.equal(a.status, 500); assert.match(a._pace, /answered 429 \(too many requests\) first, so the call waited 1 s/); assert.deepEqual(a._sent, { password: '73 characters' }); assert.ok(a.ms < 900, 'the wait is not the time of the answer');
    refuse = 1;
    const b = await call({ body: { password: 'short' }, return_429: true });
    assert.equal(b.status, 429); assert.equal(b._pace, undefined); assert.equal(b._sent, undefined);
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].args.body.password.length, 73, 'the log holds what was sent'); assert.equal(lines.length, 2);
    // Boundary tests: an answer 429 is no "refused, as it should be" and no defect.
    const real = JSON.parse(text(await s.ask('technique_run_items', { endpoints: ['PUT /shares'], ids: ['BVA:put-shares:password:len-max'] })));
    assert.equal(real.summary.pass, 1, JSON.stringify(real)); assert.equal(real.summary.total, 1);
  } finally { s.stop(); app.close(); }
});

test('boundary tests: an answer 429 is neither a value refused as it should be nor a defect', async () => {
  const doc = { openapi: '3.0.0', info: { title: 'S', version: '1' }, paths: { '/shares': { put: { requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string', maxLength: 5 } } } } } }, responses: { 201: { description: 'ok' } } } } } };
  const tech = require('../lib/test-techniques'), items = tech.build({ docs: [doc], endpoints: 'all' }).items.filter((i) => i.technique === 'BVA');
  let n = 0;
  const { results } = await require('../lib/technique-exec').runItems({ baseUrl: 'http://x', docs: [doc], items, fetchImpl: async () => new Response('{}', { status: n++ ? 429 : 201 }) });
  assert.deepEqual(results.map((r) => r.verdict), ['blocked', 'blocked']); assert.match(results[1].why, /limits the pace/);
});

test('page tools: a text of an exact length reaches the browser written out, and the agent reads its length', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-type-')), fake = path.join(dir, 'fake.js'), seen = path.join(dir, 'seen.jsonl');
  fs.writeFileSync(fake, `require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l), list = m.method === 'tools/list'; if (!list) require('fs').appendFileSync(${JSON.stringify(seen)}, JSON.stringify(m.params) + '\\n'); process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: list ? { tools: ['browser_type', 'browser_fill_form', 'browser_click'].map((name) => ({ name, description: 'What it does' })) } : { content: [{ type: 'text', text: 'done' }] } }) + '\\n'); });`);
  const s = start([path.join(__dirname, '..', 'mcp', 'ui-budget-proxy.js'), path.join(dir, 'ui-limit.json'), '9', '20', 'https://t.example.com', '0', '0', '0', '--', process.execPath, fake], {});
  try {
    const said = Object.fromEntries((await s.tools()).map((t) => [t.name, t.description]));
    assert.equal(said.browser_click, 'What it does'); for (const n of ['browser_type', 'browser_fill_form']) assert.match(said[n], /^What it does\. A text of an exact length: write \{repeat:a:73\}/);
    assert.match(text(await s.ask('browser_type', { element: 'Password', target: '#p', text: '{repeat:a:73}' })), /done[\s\S]*Typed 73 characters\./);
    assert.match(text(await s.ask('browser_fill_form', { fields: [{ name: 'Name', type: 'textbox', value: 'x' }, { name: 'Password', type: 'textbox', value: '{repeat:ż:37}' }] })), /Typed Password: 37 characters, 74 bytes\./);
    assert.doesNotMatch(text(await s.ask('browser_type', { element: 'Name', target: '#n', text: 'Anna' })), /Typed/);
    const big = await s.ask('browser_type', { element: 'Name', target: '#n', text: '{repeat:abc:900000}' });
    assert.ok(big.isError); assert.match(text(big), /too long.*No action was used/);
    const sent = fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l).arguments);
    assert.equal(sent.length, 3); assert.equal(sent[0].text, 'a'.repeat(73)); assert.equal(sent[1].fields[1].value, 'ż'.repeat(37));
  } finally { s.stop(); }
});

test('the recorded actions of a run are whole: a form of twelve fields and a long text can be replayed without a model', () => {
  const nav = require('../lib/ui-nav'), { stepsOf } = require('../lib/ui-confirm');
  const code = (n, v) => Array.from({ length: n }, (_, i) => `await page.getByRole('textbox', { name: 'Address line ${i}' }).fill('${v}');`).join('\n'), answer = (c) => `### Ran Playwright code\n\`\`\`js\n${c}\n\`\`\`\n### Page\n- Page URL: http://t.test/`;
  for (const [n, v] of [[12, 'Long Street 12'], [1, 'a'.repeat(5000)]]) {
    const r = stepsOf([{ kind: 'action', tool: 'browser_fill_form', code: nav.ranCode(answer(code(n, v))) }]);
    assert.deepEqual([r.steps.length, r.stop], [n, '']); assert.equal(r.steps[n - 1].call.args[0], v);
  }
  assert.match(stepsOf([{ kind: 'action', tool: 'browser_type', code: nav.ranCode(answer(code(1, 'a'.repeat(300000)))) }]).stop, /recorded no code/, 'whole or not at all');
  const flow = (input) => require('../lib/uitest').buildFlow({ url: 'http://t.test/', ticket: 'x', report: 'r' }, [{ type: 'browser', text: 'browser_type', input: JSON.stringify({ text: input }) }]);
  assert.match(flow('{repeat:a:73}'), /means 73 letters "a": write it in the test as 'a'\.repeat\(73\)/); assert.doesNotMatch(flow('Anna'), /repeat/);
});

test('report check: the length of a text that was sent is in the call, another length is not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-len-'));
  const line = (ref, password, status) => JSON.stringify({ ref, tool: 'general_call_endpoint', endpoint: 'put_shares', args: { body: { password } }, response: { status, body: { message: 'x' } } });
  fs.writeFileSync(path.join(dir, 'calls.jsonl'), [line('c1', 'a'.repeat(73), 500), line('c2', 'ż'.repeat(37), 500)].join('\n') + '\n');
  const ev = [{ type: 'endpoint', text: 'general_call_endpoint · put_shares' }], rep = (steps) => `WYNIK: x\nZLECENIE:\n1. [ZROBIONO] a\nKROKI:\n${steps}\nSTAN KOŃCOWY: ok`;
  const missing = (steps) => rf.auditQamcp(rep(steps), 'SUKCES', ev, dir).filter((i) => i.code === 'value-not-in-call');
  assert.deepEqual(missing('1. A password of 73 characters answered 500 [c1].\n2. 37 letters, 74 bytes, answered 500 [c2].\n3. 73 × "a" answered 500 [c1].'), []);
  assert.equal(missing('1. A password of 72 characters answered 500 [c1].').length, 1);
  assert.equal(missing('1. The page shows 73 orders [c1].').length, 1, 'only a length may come from the text that was sent');
});

test('an answer 429 that was not asked for is no defect of the product', () => {
  const e = { kind: 'PRODUKT', title: 'The link does not open', actual: 'status 429 [c1]', expected: '200' }, c = (status, args = {}) => ({ endpoint: 'x', args, response: { status } });
  assert.equal(apiConfidence(e, { c1: c(429) }).confidence, 'check');
  assert.equal(apiConfidence(e, { c1: c(500) }).confidence, 'likely');
  assert.equal(apiConfidence(e, { c1: c(429, { return_429: true }) }).confidence, 'likely', 'the limit itself was tested');
});
