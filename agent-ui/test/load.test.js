// The performance test (lib/load.js, lib/load-worker.js): what it sends, what it measures and how it judges.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const load = require('../lib/load');
const { pct } = require('../lib/load-worker');

const listen = (h) => new Promise((ok) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => ok({ s, url: `http://127.0.0.1:${/** @type {any} */ (s.address()).port}/api` })); });
const lockOf = () => { let held = null; return { tryAcquire: (label) => (held ? null : ((held = { label }), () => { held = null; })), current: () => held }; };
const ended = async (m) => { for (let i = 0; i < 400; i++) { const r = m.list()[0]; if (r.status !== 'running') return r; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('still running'); };

test('the plan: only GET paths of the API, real values, upper limits', () => {
  const api = { baseUrl: 'http://127.0.0.1:1/api' };
  assert.deepEqual(load.stepsFor(50), [1, 5, 10, 25, 50]); assert.deepEqual(load.stepsFor(1), [1]); assert.deepEqual(load.stepsFor(3), [1, 2, 3]);
  const p = load.planOf({ paths: 'GET /orders?page=1\n\n/orders?page=1\n/items', users: 5000, stepS: 9999, goalErrors: 0 }, api);
  assert.deepEqual(p.paths, ['/orders?page=1', '/items']); assert.deepEqual([p.users, p.stepS, p.goalErrors, p.goalMs], [100, 60, 0, 500]);
  for (const [bad, re] of /** @type {Array<[string, RegExp]>} */ ([['POST /orders', /Only GET/], ['//evil.example/x', /not a path/], ['http://evil.example', /not a path/], ['/a\\b', /not a path/], ['/orders/{id}', /real value in place of \{id\}/], ['', /at least one/]])) assert.throws(() => load.planOf({ paths: [bad] }, api), re);
  assert.throws(() => load.planOf({ paths: ['/a'] }, { baseUrl: '' }), /Sources first/);
  assert.equal(pct([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10); assert.equal(pct([1, 2, 3, 4], 50), 2);
});

test('it finds up to how many users the API keeps to the goal, signs in, and leaves no secret behind', async (t) => {
  // One request at a time, 20 ms each: with N users an answer takes about N * 20 ms.
  let line = Promise.resolve(); const seen = new Set();
  const { s, url } = await listen((q, r) => { seen.add(`${q.method} ${q.url} ${q.headers['x-key']}`); line = line.then(() => new Promise((ok) => setTimeout(ok, 20))).then(() => { r.end('{}'); }); });
  t.after(() => { s.closeAllConnections(); s.close(); });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-load-')), lock = lockOf();
  const m = load.create({ dataDir, api: () => ({ baseUrl: url, authHeader: 'X-Key', authValue: 'load-secret' }), lock, stepMs: 1500 });
  m.start({ paths: ['/slow'], users: 10, goalMs: 120 });
  assert.throws(() => m.start({ paths: ['/slow'] }), /already running/); assert.equal(lock.current().label, 'Performance test');
  const r = await ended(m);
  assert.equal(r.status, 'done', r.error); assert.equal(lock.current(), null);
  assert.deepEqual(r.steps.map((x) => x.users), [1, 2, 5, 10]);
  assert.equal(r.result.verdict, 'fail'); assert.ok([2, 5].includes(r.result.holds), JSON.stringify(r.result)); assert.match(r.result.text, /Keeps to the goal up to \d users at once; with (5|10): 95 % of answers within/);
  assert.ok(r.steps[0].p50 >= 19 && r.steps[0].p50 < 60, String(r.steps[0].p50)); assert.ok(r.steps[3].p50 > 150);
  assert.deepEqual([...seen], ['GET /api/slow load-secret']);
  assert.ok(!fs.readFileSync(path.join(dataDir, 'performance.json'), 'utf8').includes('load-secret'));
});

test('errors: counted by kind; it stops by itself when the environment stops answering; the app can stop it', async (t) => {
  let n = 0;
  const { s, url } = await listen((q, r) => { n++; r.statusCode = q.url.endsWith('/gone') ? 503 : 200; r.end('x'); });
  t.after(() => { s.closeAllConnections(); s.close(); });
  const m = load.create({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ft-load-')), api: () => ({ baseUrl: url }), lock: lockOf(), stepMs: 1200 });
  m.start({ paths: ['/gone'], users: 20 });
  let r = await ended(m);
  assert.equal(r.steps.length, 1); assert.match(r.note, /almost every request failed/); assert.equal(r.steps[0].errors['HTTP 503'], r.steps[0].requests);
  assert.match(r.result.text, /not keep to the goal even with one user; with 1: every request failed/);
  m.start({ paths: ['/ok'], users: 2 }); await new Promise((ok) => setTimeout(ok, 700)); assert.equal(m.stop(), true);
  r = await ended(m); assert.equal(r.status, 'cancelled'); const at = n; await new Promise((ok) => setTimeout(ok, 300)); assert.ok(n - at < 5);
  m.remove(r.id); assert.equal(m.list().length, 1);
});

test('against the last run: slower only when it is more than noise', () => {
  const step = (users, p95, extra = {}) => ({ users, p95, requests: 200, failed: 0, lagMs: 0, ...extra });
  const plan = { users: 5, goalMs: 500, goalErrors: 1 }, before = { id: 'b', steps: [step(1, 100), step(5, 200)] };
  let j = load.judge({ plan, steps: [step(1, 115), step(5, 230)] }, before); assert.deepEqual([j.verdict, j.slower, j.faster], ['pass', [], []]);
  j = load.judge({ plan, steps: [step(1, 150), step(5, 90, { lagMs: 60 })] }, before); assert.deepEqual(j.slower, [{ users: 1, from: 100, to: 150 }]); assert.deepEqual(j.faster, [{ users: 5, from: 200, to: 90 }]); assert.equal(j.busy, true);
  j = load.judge({ plan, steps: [step(1, 900, { requests: 10 })] }, before); assert.deepEqual(j.slower, []);
  assert.equal(load.judge({ plan, steps: [step(1, 10), step(5, 10, { failed: 3 })] }, null).holds, 1); // 1.5 % errors
});

test('suggested paths: only of the specification of the connected address, when one names it', () => {
  const l = require('../lib/load').create({ dataDir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'qa-load-s-')), api: () => ({}) });
  const e = (source, p) => ({ source, method: 'GET', path: p, params: [], summary: '' }), all = [e('shop', '/items'), e('mail', '/letters'), e('plain', '/health')];
  const specs = [{ source: 'shop', servers: ['https://shop.example/api'], url: '' }, { source: 'mail', servers: ['https://mail.example'], url: '' }, { source: 'plain', servers: ['/'], url: '' }];
  const paths = (base) => l.suggestions(all, specs, base).map((s) => s.path);
  assert.deepEqual(paths('https://shop.example/api'), ['/items', '/health']);
  assert.deepEqual(paths('https://staging.example'), ['/items', '/letters', '/health'], 'no specification names the address: nothing is left out');
});
