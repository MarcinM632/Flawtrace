// A Full test with prepared test data: created before the execution, deleted when the test ends, and made again for the
// retest of a defect (lib/pipeline.js dataReady/settleData, lib/test-data.js, lib/retest-data.js, lib/defects.js).
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const pl = require('../lib/pipeline');
const rf = require('../lib/report-format');
const D = require('../lib/defects');
const R = require('../lib/retest-data');
const { create } = require('../lib/test-data');
const { parseSpec } = require('../lib/openapi');

const J = (properties) => ({ content: { 'application/json': { schema: { type: 'object', properties } } } });
const item = [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }];
const EPS = parseSpec({ openapi: '3.0.0', info: { title: 'Shop' }, paths: {
  '/customers': { get: {}, post: { requestBody: J({ name: { type: 'string' } }) } }, '/customers/{id}': { parameters: item, get: {}, delete: {} },
  '/orders': { get: {}, post: { requestBody: J({ customerId: { type: 'integer' }, due: { type: 'string', format: 'date' } }) } }, '/orders/{id}': { parameters: item, get: {}, delete: {} },
} }, 'shop').endpoints;
const NAME = (m, p) => EPS.find((e) => e.method === m && e.path === p).name;

let srv, base, db, opt, dir;
before(async () => {
  srv = http.createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const send = (c, b) => { r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(b)); };
    const [, col, id] = q.url.split('/'), T = db[col];
    if (q.method === 'POST') { if (opt.fail === col) return send(503, { error: 'down' }); const n = ++db.seq; T[n] = { id: n, ...JSON.parse(raw), ...(col === 'orders' ? { total: opt.fixed ? 10 : -1, self: `/orders/${n}` } : {}) }; return send(201, T[n]); }
    if (!id) return send(200, Object.values(T));
    if (!T[id]) return send(404, {});
    if (q.method === 'DELETE') { if (opt.keep === col) return send(403, { error: 'locked' }); delete T[id]; return send(204); }
    send(200, T[id]);
  });
  await new Promise((k) => srv.listen(0, '127.0.0.1', () => k()));
  base = `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}`;
});
after(() => srv.close());
beforeEach(() => { db = { customers: { 1: { id: 1 } }, orders: {}, seq: 12 }; opt = {}; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-fd-')); });

const API_FAIL = '**BŁĄD** — one check failed\nReplikacja:\n1. Read\nBłędy:\n1. Gdzie: `orders` krok 1 [c1]\nOczekiwano: total 10\nOtrzymano: -1\n';
let held = null;
const lock = { tryAcquire: (label) => { if (held) return null; held = { label }; return () => { held = null; }; }, current: () => held };
function rig() {
  held = null;
  const td = create({ dataDir: dir, api: () => ({ baseUrl: base }), docs: () => [], endpoints: () => EPS, lock });
  td.saveSet({ name: 'An order', steps: [{ name: 'customers', method: 'POST', path: '/customers', count: 1, body: { name: 'QA {{unique}}' } }, { name: 'orders', method: 'POST', path: '/orders', count: 2, body: { customerId: '{{customers}}', due: '{{today+3}}' } }] });
  const runs = new Map(), started = [], confirmed = []; let n = 0;
  const AGENTS = Object.fromEntries(['static', 'design', 'core', 'execution', 'uitest'].map((k) => [k, { key: k }]));
  const P = pl.create({ testData: td, dir: path.join(dir, 'cases'), runs, AGENTS, agentAvailable: () => true, parseAnalysis: rf.parseAnalysis, parseDesign: rf.parseDesign, parseReport: rf.parseReport, sources: {}, uiTest: {},
    startRun: (agent, ticket, notes, extra) => { const m = { id: 'r' + (++n), agent, status: 'running', report: null, costUsd: 0 }; started.push({ id: m.id, agent, notes, extra }); runs.set(m.id, { meta: m, events: [] }); return m; },
    cancelRun: (r) => { r.meta.status = 'cancelled'; }, onConfirmed: (c) => confirmed.push(c) });
  const finish = (id, report, status) => Object.assign(runs.get(id).meta, { status: 'done', report, reportStatus: status });
  const turn = async () => { P.tick(); await td.idle(); P.tick(); };
  const start = (o = {}) => P.createCase('DEMO-1', '', { stages: { static: false, whitebox: false, design: false, api: true, ui: false }, dataSet: td.sets()[0].id, ...o });
  return { P, td, runs, started, finish, turn, start, confirmed };
}
const count = () => Object.keys(db.customers).length + Object.keys(db.orders).length;

test('the data is there before the execution starts, stays until the results are confirmed, and is deleted then', async () => {
  const t = rig(), c = t.start();
  assert.equal(t.started.length, 0, 'the execution waits for the data');
  assert.equal(t.P.list()[0].stage, 'data');
  await t.turn();
  assert.equal(count(), 4); assert.equal(t.started.length, 1);
  assert.match(t.td.brief('', t.started[0].extra.dataBatch), /customers: id 13[\s\S]*orders: id 1[45]/);
  assert.equal(t.td.brief(), '', 'no other run is told about data that belongs to one test');
  t.finish('r1', API_FAIL, 'BŁĄD'); await t.turn();
  assert.equal(t.P.view(t.P.get(c.id)).status, 'waiting'); assert.equal(count(), 4, 'the tester can still look at the records');
  t.P.act(c.id, 'confirm', { decisions: {} }); await t.turn();
  assert.deepEqual([t.P.view(t.P.get(c.id)).data.status, Object.keys(db.customers)], ['cleaned', ['1']]);
  assert.equal(t.confirmed[0].data.snapshot.records.length, 3);
});

test('data that cannot be made pauses the test with the reason: again, without it, or stop', async () => {
  const t = rig(); opt.fail = 'orders'; const c = t.start(); await t.turn();
  let v = t.P.view(t.P.get(c.id));
  assert.equal(v.pause.stage, 'data'); assert.match(v.pause.reason, /Step "orders".*503/); assert.equal(count(), 1, 'the half that was made is gone');
  t.P.act(c.id, 'retry'); await t.turn();
  assert.equal(t.P.get(c.id).status, 'paused'); assert.equal(t.started.length, 0);
  opt.fail = ''; t.P.act(c.id, 'retry'); await t.turn();
  assert.equal(t.started.length, 1); t.P.act(c.id, 'stop'); await t.turn(); assert.equal(count(), 1);
  const d = t.start(); opt.fail = 'orders'; await t.turn(); t.P.act(d.id, 'stop'); await t.turn(); assert.equal(count(), 1);
  const e = t.start(); await t.turn(); t.P.act(e.id, 'continue');
  assert.equal(t.started.length, 2, 'without the data'); assert.equal(t.started[1].extra.dataBatch, undefined);
  assert.throws(() => t.start({ dataSet: 'gone' }), /no longer exists/);
});

test('a busy environment is waited for, a stop in the middle leaves nothing, and what cannot be deleted is said', async () => {
  const t = rig(); held = { label: 'QA MCP' };
  const c = t.start(); await t.turn(); assert.equal(t.P.view(t.P.get(c.id)).data.status, 'waiting');
  held = null; await t.turn(); assert.equal(t.started.length, 1);
  held = { label: 'QA MCP' }; t.P.act(c.id, 'stop'); await t.turn(); assert.equal(count(), 4, 'waits for the environment');
  held = null; await t.turn(); assert.equal(count(), 1);
  const d = t.start(); t.P.act(d.id, 'stop'); await t.turn(); await t.turn(); assert.equal(count(), 1, 'stopped while it was being made');
  opt.keep = 'customers'; const e = t.start(); await t.turn(); t.P.act(e.id, 'stop'); await t.turn();
  const v = t.P.view(t.P.get(e.id)).data; assert.equal(v.status, 'left'); assert.match(v.text, /1 record\(s\) are still on the environment/);
  held = { label: 'x' }; const f = t.start(); t.P.act(f.id, 'stop'); held = null; await t.turn(); assert.equal(t.P.view(t.P.get(f.id)).data.status, '', 'nothing was ever made');
});

test('after a restart of the app the data of a test that ended meanwhile is still deleted', async () => {
  const t = rig(), c = t.start(); await t.turn(); assert.equal(count(), 4);
  const f = path.join(dir, 'cases', c.id + '.json'), saved = JSON.parse(fs.readFileSync(f, 'utf8')); saved.status = 'done'; fs.writeFileSync(f, JSON.stringify(saved));
  const u = rig(); u.P.load(); await u.turn(); await u.turn();
  assert.equal(count(), 1);
});

test('a defect seen on prepared data: the retest makes the data again, follows the new ids and deletes it', async () => {
  const t = rig(), c = t.start(); await t.turn();
  const order = db.orders[14], other = db.orders[15];
  const call = (ref, m, p, args, status, body) => ({ ref, endpoint: NAME(m, p), args, response: { status, body } });
  const calls = { c1: call('c1', 'GET', '/orders/{id}', { path_params: { id: 15 } }, 200, { ...other }), c2: call('c2', 'GET', '/orders/{id}', { path_params: { id: 14 } }, 200, { ...order }) };
  t.finish('r1', API_FAIL, 'BŁĄD'); await t.turn(); t.P.act(c.id, 'confirm', {}); await t.turn(); assert.equal(count(), 1);
  const store = (testData) => D.create({ dataDir: dir, testData, sources: { read: () => ({ api: { baseUrl: base } }), jiraRest: () => false }, runMeta: () => ({ id: 'r1' }), callsOf: () => calls, endpoints: () => new Map(EPS.map((e) => [e.name, e])) });
  const s = store(t.td), k = { ...t.confirmed[0], confirm: { items: [{ id: 'api:1', layer: 'api', title: 'Total is -1', evidence: [{ ref: 'c2' }], decision: 'defect' }] } };
  const [d] = s.fromCase(k); assert.deepEqual(d.dataSet, { name: 'An order' });
  db.seq = 13; // the new ids overlap the old ones: customer 14, orders 15 and 16
  let r = await s.retest(d.id); assert.equal(r.lastResult, 'reproduces', r.retests[0].why); assert.equal(count(), 1);
  opt.fixed = true; r = await s.retest(d.id); assert.equal(r.lastResult, 'not reproduced', r.retests[0].why); assert.equal(count(), 1);
  opt.fail = 'orders'; r = await s.retest(d.id); assert.equal(r.lastResult, 'inconclusive'); assert.match(r.retests[0].why, /could not be prepared/); assert.equal(count(), 1);
  // A defect without a data set whose record is gone is not "fixed".
  opt = {}; const [g] = s.fromCase({ ...k, id: 'other', data: null }); r = await s.retest(g.id);
  assert.equal(r.lastResult, 'inconclusive'); assert.match(r.retests[0].why, /no longer there/);
});

test('a replay that makes, deletes and asks again: its own record under a new id, and a 404 that means fixed', async () => {
  const st = (ref, m, p, args, status, body) => ({ ref, endpoint: NAME(m, p), args, status, body });
  const steps = [st('c1', 'POST', '/customers', { body: { name: 'A' } }, 201, { id: 5, name: 'A' }), st('c2', 'DELETE', '/customers/{id}', { path_params: { id: 5 } }, 204, null), st('c3', 'GET', '/customers/{id}', { path_params: { id: 5 } }, 200, { id: 5, name: 'A' })];
  const eps = new Map(EPS.map((e) => [e.name, e]));
  const r = await D.replayApi(steps, { endpoints: eps, baseUrl: base });
  assert.equal(D.judgeApi(steps, r, ['c3']).result, 'not reproduced');
  db.customers[5] = { id: 5, name: 'A' };
  assert.equal(D.judgeApi(steps.slice(1), await D.replayApi(steps.slice(1), { endpoints: eps, baseUrl: base }), ['c3']).result, 'not reproduced', 'a record that was there and that the replay itself deleted');
});

test('ids carried from the run to the retest: in one pass, only where they are ids', () => {
  const tr = R.translator([{ at: '/orders/13', old: 13, now: 14 }, { at: '/orders/14', old: 14, now: 15 }, { at: '/customers/14', old: 14, now: 90 }, { at: '/files/ab%2Fcd-12345', old: 'ab/cd-12345', now: 'zz/99-67890' }]);
  assert.equal(tr.code("goto('/orders/13/edit'); goto('/orders/14'); goto('/orders/140'); fill('13'); goto('/customers/14')"), "goto('/orders/14/edit'); goto('/orders/15'); goto('/orders/140'); fill('13'); goto('/customers/90')");
  assert.deepEqual(tr.params('/orders/{id}', { id: 13 }), { id: 14 }); assert.deepEqual(tr.params('/orders/{id}', { id: 7 }), { id: 7 });
  assert.deepEqual(tr.value({ orderId: 13, quantity: 13, customerId: 14, customer: { id: '14' }, orders: [{ id: 14 }], file: 'ab/cd-12345' }), { orderId: 14, quantity: 13, customerId: 90, customer: { id: '90' }, orders: [{ id: 15 }], file: 'zz/99-67890' });
  assert.deepEqual(tr.texts('Order 13 of 14'), ['Order 13 of 14', 'Order 14 of 15', 'Order 13 of 90']); assert.deepEqual(tr.texts('13.50 zł'), ['13.50 zł']);
  const days = { was: Date.UTC(2026, 11, 1), now: Date.UTC(2026, 11, 20) };
  assert.ok(R.same({ due: '2026-12-04', self: '/orders/13' }, { due: '2026-12-23', self: '/orders/14' }, days, tr));
  assert.ok(!R.same({ due: '2026-12-04' }, { due: '2026-12-24' }, days, tr)); assert.ok(!R.same({ a: 1 }, { a: 2 }, days, tr));
});
