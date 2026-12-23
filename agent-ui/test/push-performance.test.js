// The performance test of a push rule: what a rule keeps, when a push counts as slower, and what the push says then.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const load = require('../lib/load');
const { range95 } = require('../lib/load-worker');
const perfLib = require('../lib/push-performance');
const pc = require('../lib/push-checks');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ft-pperf-'));
const BASE = 'http://shop.test/api';
const step = (users, p95, o = {}) => ({ users, p95, range: [p95 * 0.95, p95 * 1.05], requests: 300, failed: 0, lagMs: 0, paths: [], ...o });
const PLAN = { paths: ['/items', '/orders'], users: 5, steps: [1, 5], stepS: 10, goalMs: 500, goalErrors: 1 };

/** A load runner that gives the listed runs one after the other: steps, or what start() throws. */
function fakeLoad(first, next = []) {
  const make = (o) => { const r = { id: crypto.randomBytes(6).toString('hex'), at: 1, status: 'done', base: BASE, key: 'k1', plan: PLAN, error: '', ...o }; r.result = r.steps && load.judge(r, o.against || null); return r; };
  const runs = [make({ steps: first })], started = []; let live = null;
  return { runs, started, make, list: () => runs, start: (b, o) => { const x = next.shift(); if (x instanceof Error) throw x; started.push([b, o]); live = make({ ...(Array.isArray(x) ? { steps: x } : x), against: o.against }); runs.unshift(live); }, ended: async () => live };
}
const ref = [step(1, 100), step(5, 200)];
const pushOf = async (next, onSlow = 'warn', first = ref) => { const l = fakeLoad(first, next), m = perfLib.create({ load: l, api: () => ({ baseUrl: BASE }), retryMs: 1 }); return { l, r: await m.run({ ...m.choose(l.runs[0].id), onSlow }) }; };
const busy = () => Object.assign(new Error('The environment is busy'), { status: 409, code: 'BUSY' });

test('a slowdown counts only when a second measurement shows it too', async () => {
  let { l, r } = await pushOf([[step(1, 105), step(5, 210)]]);
  assert.deepEqual([r.state, l.started.length, r.slower], ['passed', 1, []]); assert.match(r.text, /^Performance: no slower than the reference, 95 % within 210 ms with 5 users$/);
  ({ l, r } = await pushOf([[step(1, 105), step(5, 400)], [step(1, 100), step(5, 205)]]));
  assert.deepEqual([r.state, l.started.length], ['passed', 2], 'only the first run was slow');
  ({ l, r } = await pushOf([[step(1, 180), step(5, 400)], busy(), [step(1, 100), step(5, 380)]]));
  assert.deepEqual([r.state, r.slower], ['warn', [{ name: 'with 5 users', from: '200 ms', to: '380 ms' }]]); assert.match(r.text, /slower than the reference: with 5 users 200 ms → 380 ms$/);
  ({ r } = await pushOf([[step(1, 100), step(5, 400)], [step(1, 100), step(5, 400)]], 'fail')); assert.equal(r.state, 'failed');
  ({ r } = await pushOf([[step(1, 100), step(5, 400, { lagMs: 90 })], [step(1, 100), step(5, 400, { lagMs: 90 })]], 'fail'));
  assert.equal(r.state, 'warn', 'a busy computer fails nobody'); assert.match(r.text, /this computer was busy/); assert.equal(r.measured, undefined, 'and is no reference');
  ({ r } = await pushOf([[step(1, 900, { requests: 11 }), step(5, 2000, { requests: 25 })], [step(1, 900, { requests: 11 }), step(5, 2000, { requests: 25 })]]));
  assert.deepEqual([r.state, r.slower.length], ['warn', 2], 'much slower means fewer answers, and still counts'); assert.equal(r.measured, undefined);
  ({ r } = await pushOf([[step(1, 40), step(5, 90)]])); assert.deepEqual([r.state, r.faster], ['passed', true]);
});

test('one slow path among fast ones, a missed goal, an answer that says nothing', async () => {
  const p = (path, p95) => ({ path, ...step(0, p95), users: undefined }), withPaths = (n) => [step(1, 100), step(5, 200, { paths: [p('/items', 200), p('/orders', n)] })];
  let { r } = await pushOf([withPaths(300), withPaths(290)], 'warn', withPaths(60));
  assert.deepEqual(r.slower, [{ name: '/orders', from: '60 ms', to: '290 ms' }]);
  const err5 = [step(1, 100), step(5, 200, { failed: 60 })];
  ({ r } = await pushOf([err5, err5])); assert.equal(r.state, 'warn'); assert.match(r.text, /keeps to the goal only up to 1 user, the reference up to 5/);
  const near = [step(1, 100), step(5, 505)]; // the goal is 500, the reference 490: not clearly missed
  const x = await pushOf([near], 'warn', [step(1, 100), step(5, 490)]); assert.deepEqual([x.r.state, x.l.started.length], ['passed', 1]);
  ({ r } = await pushOf([busy()])); assert.deepEqual(r, { busy: 'The environment is busy' });
  ({ r } = await pushOf([{ status: 'cancelled', steps: ref }])); assert.equal(r.state, 'error'); assert.match(r.text, /stopped in Flawtrace/);
  ({ r } = await pushOf([{ status: 'failed', steps: [], error: 'Step order: HTTP 500' }])); assert.deepEqual([r.state, r.text], ['error', 'Performance: Step order: HTTP 500']);
  ({ r } = await pushOf([[step(1, 10, { requests: 5 }), step(5, 10, { requests: 9 })]])); assert.match(r.text, /fewer than 40 good answers/); assert.equal(r.state, 'error');
});

test('what can be chosen: finished tests of this address that leave nothing behind and can be compared', async () => {
  const l = fakeLoad(ref), m = perfLib.create({ load: l, api: () => ({ baseUrl: BASE }) });
  const scenario = (stay) => ({ ...PLAN, paths: [], scenario: { steps: [{ name: 'events' }], stay, own: true, pauseS: 1, auth: '', writes: true } });
  l.runs.push(l.make({ key: 'k1', steps: ref }), l.make({ key: 'k2', steps: ref, base: 'http://old.test' }), l.make({ key: 'k3', steps: ref, plan: scenario(['events']) }), l.make({ key: 'k4', steps: [step(1, 9, { requests: 9 })] }), l.make({ key: 'k5', steps: ref, plan: scenario([]) }), l.make({ key: 'k6', status: 'failed', steps: [] }));
  assert.deepEqual(m.list().map((x) => x.problem.slice(0, 24)), ['', 'it tested another addres', 'the API cannot delete wh', 'it got fewer than 40 ans', ''], 'the same test only once');
  assert.throws(() => m.choose(l.runs[3].id), /cannot delete what events creates/); assert.throws(() => m.choose('0'.repeat(12)), /no longer there/);
  const moved = perfLib.create({ load: l, api: () => ({ baseUrl: 'http://new.test' }) }), r = await moved.run({ ...m.choose(l.runs[0].id), onSlow: 'warn' });
  assert.equal(r.state, 'error'); assert.match(r.text, /address in Sources has changed/); assert.equal(l.started.length, 0);
});

test('widely spread times: the range of the 95 % mark, and no alarm while the ranges meet', () => {
  const a = Array.from({ length: 100 }, (_, i) => i + 1), [lo, hi] = range95(a);
  assert.ok(lo <= 91 && lo >= 88 && hi >= 99 && hi <= 100, `${lo}-${hi}`); assert.deepEqual(range95([7]), [7, 7]); assert.deepEqual(range95([]), [0, 0]);
  const plan = { ...PLAN, users: 5 }, j = (range) => load.judge({ plan, steps: [step(5, 300, { range })] }, { id: 'b', steps: [step(5, 200, { range: [150, 260] })] }).slower.length;
  assert.deepEqual([j([255, 340]), j([261, 340])], [0, 1]);
});

test('from a finished test to a push that made the API slower, and to a new reference', async (t) => {
  process.env.QA_MASTER_KEY = 'test-master-key'; t.after(() => { delete process.env.QA_MASTER_KEY; });
  let ms = 3; const seen = new Set();
  const srv = http.createServer((q, r) => { seen.add(q.headers.authorization || ''); let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => setTimeout(() => { r.setHeader('content-type', 'application/json'); if (q.url === '/login') return r.end(JSON.stringify({ token: 't-' + JSON.parse(b).user })); r.end('[]'); }, q.url === '/login' ? 0 : ms)); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(null))); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const api = { baseUrl: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}` }, dataDir = tmp();
  const runner = load.create({ dataDir, api: () => api, endpoints: () => [], stepMs: 2000, lock: (() => { let h = null; return { tryAcquire: (label) => (h ? null : ((h = { label }), () => { h = null; })), current: () => h }; })() });
  const performance = perfLib.create({ load: runner, api: () => api, retryMs: 5 }), sent = [], events = [];
  const make = () => pc.create({ dataDir, ci: {}, fullTests: {}, sources: { repoList: () => [] }, performance, retryMs: 5, fetchImpl: async (url, o) => { sent.push(JSON.parse(o.body)); return { ok: true, status: 201 }; } });
  const m = make();
  const scenario = { steps: [{ name: 'login', method: 'POST', path: '/login', once: true, body: { user: '{{user}}', password: '{{password}}' } }, { name: 'items', method: 'GET', path: '/items' }], pauseS: 0, auth: 'Bearer {{login.token}}' };
  runner.start({ users: 1, stepS: 3, goalMs: 400, scenario: { ...scenario, accounts: 'anna geheim-1' } }); await runner.ended();
  const id = m.view().performance[0].id;
  assert.throws(() => m.saveRule({ name: 'shop', checks: {}, autotests: { perf: { id } } }), /enter its accounts/);
  let v = m.saveRule({ name: 'shop', repo: 'acme/shop', checks: {}, autotests: { perf: { id, accounts: 'anna geheim-1' } }, notifyUrl: 'https://chat.example/x', statusToken: 'ghp_x' });
  runner.remove(id);
  assert.deepEqual([v.rules[0].autotests.perf.onSlow, v.rules[0].autotests.perf.accountsSet, v.rules[0].autotests.perf.label], ['warn', true, 'scenario of 2 steps (login, items)']);
  assert.ok(!JSON.stringify(v).includes('geheim') && !fs.readFileSync(path.join(dataDir, 'ci', 'push.json'), 'utf8').includes('geheim'), 'accounts are sealed and never shown');
  // Other changes of the rule keep the test and its accounts.
  v = m.saveRule({ id: v.rules[0].id, autotests: { api: false, perf: { id: '', onSlow: 'warn' } } }); v = m.saveRule({ id: v.rules[0].id, waitFor: 'autotests' }); assert.equal(v.rules[0].autotests.perf.accountsSet, true);
  let n = 0;
  const push = async () => { const after = String(++n).repeat(40); await m.onPush({ provider: 'github', repo: 'acme/shop', branch: 'main', before: '', after, commits: [{ id: after, message: 'change ' + n }], via: 'pipeline' }); for (let i = 0; i < 1200; i++) { const e = m.events()[0]; if (e.status === 'done') return e; await new Promise((ok) => setTimeout(ok, 25)); await m.tick(); } throw new Error(JSON.stringify(m.events()[0])); };
  let e = await push(); events.push(e);
  assert.deepEqual([e.verdict, e.warn, e.autotests.perf.state], ['pass', false, 'passed'], e.summary); assert.ok(!sent.some((x) => x.text), 'nothing to tell the team');
  assert.ok(seen.has('Bearer t-anna')); assert.equal(runner.list()[0].push.commit, '1'.repeat(40));
  ms = 28; e = await push();
  assert.deepEqual([e.verdict, e.warn, e.autotests.perf.state], ['pass', true, 'warn'], e.summary); assert.match(e.summary, /slower than the reference: with 1 user \d+ ms → \d+ ms/);
  assert.match(sent.find((x) => x.text).text, /Passed with a warning[\s\S]*slower: with 1 user/); assert.equal(sent.at(-1).verdict, 'warn');
  assert.equal(sent.filter((x) => x.state).at(-1).state, 'success', 'a warning does not block the commit');
  e = await push(); assert.equal(e.autotests.perf.state, 'warn', 'it is not the new normal on the next push');
  v = m.acceptReference(e.id); assert.equal(v.events[0].autotests.perf.accepted, true);
  e = await push(); assert.equal(e.autotests.perf.state, 'passed', e.summary);
  v = m.saveRule({ id: v.rules[0].id, autotests: { api: false, perf: { id: '', onSlow: 'fail' } } }); ms = 110; // so slow that few answers come in time
  e = await push(); assert.deepEqual([e.verdict, e.autotests.perf.state], ['fail', 'failed']); assert.equal(e.autotests.perf.canAccept, false); assert.throws(() => m.acceptReference(e.id), /too few answers/);
  v = m.saveRule({ id: v.rules[0].id, checks: { review: true }, autotests: { api: false, perf: null } }); assert.equal(v.rules[0].autotests.perf, undefined);
  assert.throws(() => m.acceptReference(e.id), /another performance test/);
});
