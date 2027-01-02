// When does a repeated failure count as fixed? Only when the application really behaves otherwise. A real defect (Vikunja
// 2.8.0 takes a password that is too short) was called fixed because the link made again had another random code, and an
// expired key, an error of the server or a limit on the pace would have done the same.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const D = require('../lib/defects');
const R = require('../lib/retest-data');
const pace = require('../lib/pace');
const { create } = require('../lib/test-data');
const { parseSpec } = require('../lib/openapi');

const S = { type: 'string' }, body = { content: { 'application/json': { schema: { type: 'object', properties: { name: S, password: S } } } } }, param = (name) => ({ name, in: 'path', required: true, schema: S });
const EPS = parseSpec({ openapi: '3.0.0', info: { title: 'Links' }, paths: {
  '/projects/{project}/shares': { parameters: [param('project')], get: {}, put: { requestBody: body } }, '/projects/{project}/shares/{share}': { parameters: [param('project'), param('share')], get: {}, delete: {} },
  '/shares/{share}/auth': { parameters: [param('share')], post: { requestBody: body } },
} }, 'links').endpoints, eps = new Map(EPS.map((e) => [e.name, e]));
const NAME = (m, p) => EPS.find((e) => e.method === m && e.path === p).name;

let srv, base, db, seq, mode, dir;
const code = () => Array.from({ length: 40 }, () => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 56)]).join('');
const make = (b) => { const x = { id: ++seq, hash: code(), name: b.name, permission: 0, sharing_type: 2, index: seq, created: new Date().toISOString() }; db.set(x.id, { ...x, password: b.password }); return x; };
before(async () => {
  srv = http.createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const b = raw ? JSON.parse(raw) : {}, send = (c, o, h = {}) => { r.writeHead(c, { 'content-type': 'application/json', ...h }); r.end(JSON.stringify(o)); }, s = q.url.split('/');
    if (mode.key) return send(401, { message: 'invalid token' });
    if (mode.html) { r.writeHead(200, { 'content-type': 'text/html' }); return r.end('<!doctype html><title>Sign in</title>'); }
    if (mode.busy) { mode.busy--; return send(429, { message: 'slow down' }, { 'retry-after': String(mode.after || 0) }); }
    if (s[1] === 'shares') { const x = [...db.values()].find((y) => y.hash === s[2]); return x ? (x.password === b.password ? send(200, { token: `eyJ.${code()}.${code()}`, project_id: 3 }) : send(403, { message: 'wrong password' })) : send(500, { message: 'Internal Server Error' }); }
    const id = Number(s[4]);
    if (q.method === 'PUT') { if (mode.down) return send(503, { message: 'down' }); if (mode.fixed && b.password.length < 8) return send(412, { message: 'The password is too short' }); if (mode.other) return send(mode.other, { message: 'no' }); return send(201, make(b)); }
    if (q.method === 'DELETE') { db.delete(id); return send(200, { message: 'ok' }); }
    if (id) return db.has(id) ? send(200, db.get(id)) : send(404, { message: 'no such link' });
    send(200, [...db.values()].map(({ password, ...x }) => x));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(undefined)));
  base = `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}`;
});
after(() => srv.close());
beforeEach(() => { db = new Map(); seq = 100; mode = {}; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-rv-')); make({ name: 'Bob one', password: 'x' }); });

const TEXT = { title: 'A password shorter than 8 bytes is accepted', detail: 'PUT /projects/{project}/shares | expected: Status 412, and no link is created. | got: 7 bytes gave 201 [c1]. The link is in the list and works [c2, c3].' };
const about = `${TEXT.title} | ${TEXT.detail}`;
/** The calls of the run: a link with a short password, a sign-in with it by its random code, the list, and the clean-up. */
async function run() {
  const ask = async (ref, method, at, args) => {
    const p = at.replace(/\{(\w+)\}/g, (_, k) => args.path_params[k]), r = await fetch(base + p, { method, body: args.body ? JSON.stringify(args.body) : undefined });
    return { ref, endpoint: NAME(method, at), args, response: { status: r.status, body: await r.json(), url: base + p } };
  };
  const c1 = await ask('c1', 'PUT', '/projects/{project}/shares', { path_params: { project: 3 }, body: { name: 'AUTOTEST-7', password: 'abcdefg' } }), made = c1.response.body;
  const c2 = await ask('c2', 'GET', '/projects/{project}/shares', { path_params: { project: 3 } });
  const c3 = await ask('c3', 'POST', '/shares/{share}/auth', { path_params: { share: made.hash }, body: { password: 'abcdefg' } });
  const c4 = await ask('c4', 'DELETE', '/projects/{project}/shares/{share}', { path_params: { project: 3, share: made.id } });
  return { c1, c2, c3, c4 };
}
async function verdict(calls, refs, text = about, o = {}) {
  const steps = D.apiSteps(calls, refs), ids = R.translator(), r = await D.replayApi(steps, { endpoints: eps, baseUrl: base, ids, about: text, limited: pace.create({ wait: async () => {} }), ...o });
  return D.judgeApi(steps, r, refs, null, ids, text);
}

test('the record made again has another id and another random code: the same failure is still the same', async () => {
  const calls = await run();
  make({ name: 'Kate', password: 'y' }); // somebody else works there meanwhile
  const v = await verdict(calls, ['c1', 'c2', 'c3']); assert.equal(v.result, 'reproduces', v.why); assert.match(v.why, /c1 .* answered HTTP 201/);
  assert.equal((await verdict(calls, ['c3'], 'The link works without the right to it')).result, 'reproduces', 'addressed by its new code');
  assert.equal((await verdict(calls, ['c2'], 'The link is in the list')).result, 'reproduces', 'of the list only its own record is compared');
});

test('fixed is a refusal where the run was accepted; what the run did with the wrong record later does not matter', async () => {
  const calls = await run(); mode.fixed = true;
  const v = await verdict(calls, ['c1', 'c2', 'c3']); assert.equal(v.result, 'not reproduced', v.why); assert.match(v.why, /c1 .* now answers HTTP 412 \(the run got HTTP 201\)/);
  assert.equal((await verdict(calls, ['c1', 'c2', 'c3'], 'A short password is accepted')).result, 'not reproduced', 'also when the text names no status');
});

test('no answer, an ended key, an error of the server, a sign-in page or another refusal is no fix', async () => {
  const calls = await run(), is = async (m, re, o) => { mode = m; const v = await verdict(calls, ['c1', 'c3'], about, o); assert.equal(v.result, 'inconclusive', `${JSON.stringify(m)}: ${v.why}`); assert.match(v.why, re); };
  await is({ down: true }, /c1 .* now answers HTTP 503, an error of the server and no sign of a fix/);
  await is({ key: true }, /HTTP 401: the key or token of this call is not accepted any more/);
  await is({ html: true }, /with a web page instead of data/);
  await is({ other: 403 }, /c1 .* now answers HTTP 403, which is neither the answer of the run \(HTTP 201\) nor the expected one \(HTTP 412\)/);
  await is({ busy: 99, after: 0 }, /HTTP 429: the application limits the pace/);
  await is({}, /call c1 got no answer/, { baseUrl: 'http://127.0.0.1:9' });
  mode = { other: 400 }; assert.equal((await verdict(calls, ['c1', 'c3'])).result, 'not reproduced', 'refused, with another status of the same kind');
});

test('a limit on the pace is waited out, as in the run', async () => {
  const calls = await run(), slept = []; mode.busy = 1; mode.after = 4;
  const v = await verdict(calls, ['c1'], about, { limited: pace.create({ wait: async (ms) => { slept.push(ms); } }) });
  assert.equal(v.result, 'reproduces', v.why); assert.deepEqual(slept, [5000]);
});

test('the statuses a defect says were expected', () => {
  const e = (t) => { const x = D.expected(t); return [x.any, x.text]; };
  assert.deepEqual(e('expected: Status 412, and no link is created | got: 7 bytes gave 201 [c10]'), [true, 'HTTP 412']);
  assert.deepEqual(e('returned 201 instead of the expected 409'), [true, 'HTTP 409']); assert.deepEqual(e('The design expects 423'), [true, 'HTTP 423']); assert.deepEqual(e('Expected 4xx, got 500'), [true, '4xx']);
  assert.deepEqual(e('Expected total 400.50, the answer has 201.00'), [false, '']); assert.deepEqual(e('The total is -1'), [false, '']);
  const x = D.expected('expected 412'); assert.ok(x.named(412) && !x.named(422) && x.near(422) && !x.near(401) && !x.near(404));
});

test('codes and counters: what the application gives each record is carried over, what the defect is about is not', () => {
  const ep = eps.get(NAME('PUT', '/projects/{project}/shares')), at = '/projects/3/shares', learned = (a, b, t = '') => { const tr = R.translator(), made = R.learn(tr, ep, at, a, b, t); return [made, (x) => tr.has(x)]; };
  let [made, has] = learned({ id: 7, hash: 'RqAhdPFHx2', number: 'INV-42', state: 'processing', total: '130.99PLN', day: '2026-12-01', in: { token: 'aB3dE5gH7jK9mN1p' } }, { id: 8, hash: 'x9BlueRoSk', number: 'INV-43', state: 'finished!!', total: '131.99PLN', day: '2026-12-02', in: { token: 'zY8xW6vU4tS2rQ0o' } });
  assert.equal(made, true); assert.ok([7, 'RqAhdPFHx2', 'INV-42', 'aB3dE5gH7jK9mN1p'].every(has)); assert.ok(!['processing', '130.99PLN', '2026-12-01'].some(has), 'a state, an amount or a date is compared as it is');
  [, has] = learned({ id: 7, number: 'INV-42' }, { id: 8, number: 'INV-43' }, 'The number INV-42 is given twice'); assert.ok(!has('INV-42'));
  assert.deepEqual(R.counted({ index: 5, qty: -3 }, { index: 6, qty: -3 }), [{ qty: -3 }, { qty: -3 }]);
  assert.deepEqual(R.counted({ index: 5 }, { index: 6 }, 'index is 5, expected 1'), [{ index: 5 }, { index: 6 }], 'the defect is about it');
});

test('a retest deletes what it made, and nothing else', async () => {
  const calls = await run(), names = () => [...db.values()].map((x) => x.name);
  const lock = { tryAcquire: () => () => {}, current: () => null }, api = { baseUrl: base };
  const testData = create({ dataDir: dir, api: () => api, docs: () => [], endpoints: () => EPS, lock });
  const s = D.create({ dataDir: dir, testData, sources: { read: () => ({ api }), jiraRest: () => false }, runMeta: () => ({ id: 'r1' }), callsOf: () => calls, endpoints: () => eps });
  const [d] = s.fromCase({ id: 'c', ticket: 'VIK-1', options: { url: '' }, stages: { api: { runId: 'r1' }, ui: {} }, confirm: { items: [{ id: 'api:1', layer: 'api', ...TEXT, evidence: [{ ref: 'c1' }, { ref: 'c3' }], decision: 'defect' }] } });
  let r = await s.retest(d.id); assert.equal(r.lastResult, 'reproduces', r.retests[0].why); assert.deepEqual(names(), ['Bob one']); assert.equal(testData.view().batches.length, 0, 'and it is off the list');
  mode.fixed = true; r = await s.retest(d.id); assert.equal(r.lastResult, 'not reproduced', r.retests[0].why); assert.equal(r.state, 'fixed'); assert.deepEqual(names(), ['Bob one']);
});

test('a retest that the stop of the app cut off: what it had made is on the list after the start', async () => {
  const calls = await run(), lock = { tryAcquire: () => () => {}, current: () => null }, api = { baseUrl: base };
  for (const [at, want] of [['PUT', [null, true]], ['POST', ['id', false]]]) { // the link itself, and the sign-in after it
    const own = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-rv-')), logs = path.join(own, 'repeat-calls'), had = new Set(db.keys());
    let went = () => {}, stop = (_) => {}; const gone = new Promise((ok) => { went = () => ok(undefined); }), cut = new Promise((_, no) => { stop = no; }); cut.catch(() => {});
    const testData = create({ dataDir: own, api: () => api, docs: () => [], endpoints: () => EPS, lock });
    const store = (fetchImpl) => D.create({ dataDir: own, testData, fetchImpl, sources: { read: () => ({ api }), jiraRest: () => false }, runMeta: () => ({ id: 'r1' }), callsOf: () => calls, endpoints: () => eps });
    const first = store(async (u, o) => { const r = await fetch(u, o); if (o && o.method === at) { went(); await cut; } return r; });
    const [d] = first.fromCase({ id: 'c', ticket: 'VIK-1', options: { url: '' }, stages: { api: { runId: 'r1' }, ui: {} }, confirm: { items: [{ id: 'api:1', layer: 'api', ...TEXT, evidence: [{ ref: 'c1' }, { ref: 'c3' }], decision: 'defect' }] } });
    const result = first.retest(d.id); await gone;
    fs.writeFileSync(path.join(logs, 'c.jsonl'), ''); // the repeats of a Full test have a log of their own, and it stays
    const next = store(fetch); next.recover(); next.recover();
    const made = [...db.keys()].find((k) => !had.has(k)), b = testData.view().batches;
    assert.deepEqual(b.map((x) => [x.name, x.base, x.records.map((r) => [r.id, !!r.unsure])]), [['Calls of a retest that was cut off', base, [[want[0] && made, want[1]]]]], at);
    assert.deepEqual(fs.readdirSync(logs), ['c.jsonl']);
    stop(new Error('stopped')); await result;
  }
});

test('an environment busy with another run does not hold the result of a retest', { timeout: 20000 }, async () => {
  const calls = await run(); let tidied = 0;
  const testData = { addRun: () => {}, tidy: () => { tidied++; return new Promise(() => {}); } };
  const s = D.create({ dataDir: dir, testData, tidyMs: 50, sources: { read: () => ({ api: { baseUrl: base } }), jiraRest: () => false }, runMeta: () => ({ id: 'r1' }), callsOf: () => calls, endpoints: () => eps });
  const [d] = s.fromCase({ id: 'c', ticket: 'VIK-1', options: { url: '' }, stages: { api: { runId: 'r1' }, ui: {} }, confirm: { items: [{ id: 'api:1', layer: 'api', ...TEXT, evidence: [{ ref: 'c1' }], decision: 'defect' }] } });
  assert.equal((await s.retest(d.id)).lastResult, 'reproduces'); assert.equal(tidied, 1);
});

test('a page defect: its steps keep whose row they acted in, and the retest knows how far the run had got and what failed in it', async () => {
  const base2 = require('../lib/ui-baseline'), kept = path.join(dir, 'ui-baselines'), rows = [{ in: 'row', says: ['Order #13 of ft1a2b3c', 'open'], fields: ['/orders/13'] }];
  base2.saveSteps(kept, 'r1', [{ kind: 'action', tool: 'browser_navigate', code: "await page.goto('http://t.test/orders/13');" }, { kind: 'action', tool: 'browser_click', code: "await page.locator('tr:nth-child(2) button').click();", rows }, { kind: 'action', tool: 'browser_click', code: "await page.getByRole('button', { name: 'Close' }).click();" }]);
  const asked = [], answer = { ran: 2, of: 3, stop: 'the record this step acted on is not on the page now', texts: ['Orders'], trouble: ['HTTP 500 to POST /api/ping'] };
  const meta = { id: 'r1', url: 'http://t.test/orders', confirm: { trouble: ['HTTP 500 to POST /api/ping'], fails: [{ ref: 's1', result: 'reproduced', evidence: ['Order closed'], after: 2 }] } };
  const testData = { withData: (set, fn) => fn([{ at: '/orders/13', old: 13, now: 14 }], { was: 0, now: 0 }) };
  const s = D.create({ dataDir: dir, testData, sources: { read: () => ({ api: {} }), jiraRest: () => false }, runMeta: () => meta, uiSteps: (id) => base2.readSteps(kept, id), replayUi: async (o) => { asked.push(o); return answer; } });
  const make = (id, data) => s.fromCase({ id, ticket: 'T-1', ...(data ? { data: { snapshot: { name: 'x' } } } : {}), options: { url: '' }, stages: { api: {}, ui: { runId: 'r1' } }, confirm: { items: [{ id: 'ui:s1', layer: 'ui', title: 'A closed order is closed again', members: [{ ref: 's1', text: 'x' }], decision: 'defect' }] } })[0].id;
  let r = await s.retest(make('c1'));
  assert.deepEqual(asked[0].navLines[1].rows, rows); assert.deepEqual(asked[0].allow, []);
  assert.equal(r.lastResult, 'not reproduced', r.retests[0].why); assert.match(r.retests[0].why, /2 of 3 action\(s\), past the one after which the run showed "Order closed"/);
  answer.trouble = ['HTTP 500 to POST /api/orders']; r = await s.retest(r.id); assert.equal(r.lastResult, 'inconclusive'); assert.match(r.retests[0].why, /HTTP 500 to POST \/api\/orders/);
  // On prepared data, which is made again: the new id also in the row, and these records may be deleted as in the run.
  await s.retest(make('c2', true)); const last = asked.pop();
  assert.equal(last.navLines[0].code, "await page.goto('http://t.test/orders/14');"); assert.deepEqual(last.navLines[1].rows, [{ in: 'row', says: ['Order #14 of ft1a2b3c', 'open'], fields: ['/orders/14'] }]); assert.deepEqual(last.allow, ['14']);
});
