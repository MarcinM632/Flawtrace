// Scenarios of the performance test (lib/load-scenario.js, lib/load-flow.js) against a small shop: users sign in as
// themselves, each sees only its own orders, and nothing the test created stays.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const load = require('../lib/load');
const sc = require('../lib/load-scenario');
const { idIn, keepCookies, valueAt } = require('../lib/load-flow');
const { parseSpec } = require('../lib/openapi');
const testData = require('../lib/test-data');

const J = (schema) => ({ content: { 'application/json': { schema } } });
const S = (properties, required = Object.keys(properties)) => ({ type: 'object', required, properties });
const id = (n = 'id') => ({ name: n, in: 'path', required: true, schema: { type: 'integer' } });
const SPEC = {
  openapi: '3.0.0', info: { title: 'Shop' },
  paths: {
    '/auth/login': { post: { requestBody: J(S({ username: { type: 'string' }, password: { type: 'string' } })), responses: { 200: { description: 'ok', ...J(S({ data: S({ accessToken: { type: 'string' } }) })) } } } },
    '/products': { get: { parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }] } },
    '/products/{id}': { parameters: [id()], get: {} },
    '/customers': { get: {}, post: { requestBody: J(S({ name: { type: 'string' } })) } },
    '/customers/{customerId}': { parameters: [id('customerId')], get: {}, delete: {} },
    '/orders': { get: {}, post: { requestBody: J(S({ customerId: { type: 'integer' }, note: { type: 'string' } })) } },
    '/orders/{id}': { parameters: [id()], get: {}, put: { requestBody: J(S({ note: { type: 'string' } })) }, delete: {} },
    '/orders/{id}/submit': { parameters: [id()], post: {} },
    '/events': { get: {}, post: { requestBody: J(S({ text: { type: 'string' } })) } },
    '/reviews': { get: {}, post: { requestBody: J(S({ productId: { type: 'integer' }, shelfId: { type: 'integer' } })) } },
    '/reviews/{id}': { parameters: [id()], delete: {} },
    '/cart': { get: {}, put: { requestBody: J(S({ size: { type: 'integer' } })) }, delete: {} },
  },
};
const EPS = parseSpec(SPEC, 'shop').endpoints;

/** @type {any} */ let srv, base, db, opt, seen, dir, api, td, held;
before(async () => {
  srv = http.createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const send = (c, b, h = {}) => { r.writeHead(c, { 'content-type': 'application/json', ...h }); r.end(b === undefined ? '' : JSON.stringify(b)); };
    const b = raw ? JSON.parse(raw) : null, p = String(q.url).split('?')[0], [, col, one, act] = p.split('/'), who = q.headers.authorization === 'Bearer admin-1' ? 'admin' : (/tok-(\w+)/.exec(q.headers.authorization || '') || /sid=(\w+)/.exec(q.headers.cookie || '') || [])[1];
    seen.push({ m: q.method, p, who, key: q.headers['x-key'], sid: /sid=/.test(q.headers.cookie || '') });
    if (p === '/auth/login') { if (b.password !== 'pw-' + b.username) return send(401, { error: `wrong password ${b.password}` }); return opt.cookie ? send(200, { ok: true }, { 'set-cookie': [`sid=${b.username}; Path=/; HttpOnly`] }) : send(200, { data: { accessToken: 'tok-' + b.username } }); }
    if (!who) return send(401, { error: 'sign in' });
    if (opt.slow) await new Promise((ok) => setTimeout(ok, opt.slow));
    if (col === 'products') return one ? send(one === '7' ? 200 : 404, { id: 7 }) : send(200, { items: [{ id: 7 }, { id: 8 }] });
    if (col === 'cart') return send(200, {});
    const T = db[col]; if (!T) return send(404, {});
    const mine = (x) => x && (who === 'admin' ? !opt.adminBlind : x.who === who);
    if (one && !mine(T[one])) return send(404, {});
    if (q.method === 'GET') return one ? send(200, T[one]) : send(200, Object.values(T).filter(mine));
    if (q.method === 'DELETE') { if (col === 'customers' && Object.values(db.orders).some((o) => o.customerId === Number(one))) return send(409, { error: 'has orders' }); delete T[one]; return send(204); }
    if (act === 'submit' || q.method === 'PUT') { Object.assign(T[one], b || { sent: true }); return send(200, T[one]); }
    if (col === 'orders' && opt.badNote) return send(422, { error: 'note is not allowed' });
    if (col === 'orders' && !db.customers[b.customerId]) return send(422, { error: 'no such customer' });
    const n = ++db.seq; T[n] = { ...b, id: n, who }; db.made++;
    if (opt.hang && n % 7 === 0) return undefined; // made, but the answer never comes
    return send(201, T[n]);
  });
  await new Promise((k) => srv.listen(0, '127.0.0.1', () => k(undefined)));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv.closeAllConnections(); srv.close(); });
beforeEach(() => {
  db = { customers: { 1: { id: 1, who: 'admin' } }, orders: {}, events: {}, seq: 10, made: 0 }; opt = {}; seen = []; held = null;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-ls-')); api = { baseUrl: base, authValue: 'Bearer admin-1' };
});
const lock = { tryAcquire: (label) => (held ? null : ((held = { label }), () => { held = null; })), current: () => held };
const create = (extra = {}) => { td = testData.create({ dataDir: dir, api: () => api, docs: () => [SPEC], endpoints: () => EPS, lock }); return load.create({ dataDir: dir, api: () => api, endpoints: () => EPS, keep: td.keeper, lock, stepMs: 700, ...extra }); };
const ended = async (m) => { for (let i = 0; i < 600; i++) { const r = m.list()[0]; if (r.status !== 'running') return r; await new Promise((ok) => setTimeout(ok, 30)); } throw new Error('still running'); };
const LOGIN = { name: 'login', method: 'POST', path: '/auth/login', once: true, body: { username: '{{user}}', password: '{{password}}' } };
const BUY = [{ name: 'search', method: 'GET', path: '/products?q=pen' }, { name: 'open', method: 'GET', path: '/products/{{search}}' }, { name: 'customer', method: 'POST', path: '/customers', body: { name: 'C {{unique}}' } }, { name: 'order', method: 'POST', path: '/orders', body: { customerId: '{{customer}}', note: 'for {{user}}' } }, { name: 'submit', method: 'POST', path: '/orders/{{order}}/submit' }];
const AS_USERS = { steps: [...BUY, LOGIN], pauseS: 0.05, auth: 'Bearer {{login.data.accessToken}}', accounts: 'ann pw-ann\nbob:pw-bob' };

test('users sign in as themselves, go through the steps, and nothing they made stays', async () => {
  api = { baseUrl: base, authHeader: 'X-Key', authValue: 'gate-key' }; opt.adminBlind = true;
  const m = create({ stepMs: 2000 }); // a slow computer needs the time to finish several flows for each user
  m.start({ scenario: AS_USERS, users: 6, goalMs: 400 });
  const r = await ended(m), last = r.steps[r.steps.length - 1];
  assert.equal(r.status, 'done', r.error); assert.deepEqual(r.steps.map((s) => s.users), [1, 3, 6]); assert.equal(r.result.verdict, 'pass', JSON.stringify(last));
  assert.deepEqual(last.paths.map((x) => x.path), ['login', 'search', 'open', 'customer', 'order', 'submit']); assert.ok(last.paths.every((x) => !x.failed && x.requests > 2), JSON.stringify(last.paths));
  assert.ok(last.flows.done > 5 && !last.flows.broken && last.flows.p50 > last.p50, JSON.stringify(last.flows));
  assert.ok(db.made > 20); assert.equal(r.records.made, db.made); assert.equal(r.records.left, 0);
  assert.deepEqual([Object.keys(db.customers), Object.keys(db.orders)], [['1'], []]); assert.deepEqual(td.view().batches, []); assert.equal(held, null);
  assert.equal(seen.filter((x) => x.p === '/auth/login').length, 6, 'one sign-in per user'); assert.deepEqual([...new Set(seen.slice(1).map((x) => x.who).filter(Boolean))].sort(), ['ann', 'bob']);
  assert.ok(seen.every((x) => x.key === 'gate-key'), 'the key of the environment goes along');
  const kept = fs.readFileSync(path.join(dir, 'performance.json'), 'utf8'); assert.ok(!/pw-ann|pw-bob|gate-key|tok-/.test(kept));
});

test('a sign-in with cookies; what the scenario deletes itself is not deleted twice; the Sources user cleans up', async () => {
  opt.cookie = true; let m = create();
  m.start({ scenario: { steps: [LOGIN, ...BUY.slice(2, 4), { name: 'drop', method: 'DELETE', path: '/orders/{{order}}' }], pauseS: 0, accounts: 'ann pw-ann' }, users: 1 });
  let r = await ended(m); assert.equal(r.status, 'done', r.error); assert.equal(r.records.left, 0); assert.ok(seen.slice(1).every((x) => x.sid && x.who === 'ann'));
  assert.equal(seen.filter((x) => x.m === 'DELETE' && x.p.startsWith('/orders/')).length, seen.filter((x) => x.m === 'POST' && x.p === '/orders').length);
  m = create(); m.start({ scenario: { steps: BUY.slice(2, 3), pauseS: 0 }, users: 1 }); seen = [];
  r = await ended(m); assert.equal(r.records.left, 0); assert.ok(r.records.made > 5 && seen.every((x) => x.who === 'admin')); assert.deepEqual(Object.keys(db.customers), ['1']);
});

test('a scenario that does not work ends before the load, says why, and cleans up; a wrong password is not repeated', async () => {
  const m = create(); opt.badNote = true;
  m.start({ scenario: AS_USERS, users: 50 }); let r = await ended(m);
  assert.equal(r.status, 'failed'); assert.match(r.error, /before the load\. Step "order": POST \/orders answered 422: \{"error":"note is not allowed"\}/); assert.equal(r.steps.length, 0);
  assert.deepEqual([r.records.made, r.records.left, Object.keys(db.customers).length], [1, 0, 1]); assert.ok(seen.length < 12);
  m.start({ scenario: { ...AS_USERS, accounts: 'ann secret-typo' } }); r = await ended(m);
  assert.match(r.error, /Step "login": POST \/auth\/login answered 401/); assert.ok(!r.error.includes('secret-typo'));
  m.start({ scenario: { ...AS_USERS, auth: 'Bearer {{login.token}}' } }); r = await ended(m); assert.match(r.error, /there is no "token" in the answer/);
});

test('an answer that never comes is counted, also when it was sent at the end of a step', async () => {
  opt.hang = true; const out = /** @type {any[]} */ ([]), s = sc.check({ steps: BUY.slice(2, 3), pauseS: 0 }, EPS);
  await require('../lib/load-worker').run({ base, headers: { Authorization: 'Bearer admin-1' }, paths: [], steps: [2], stepMs: 200, timeoutMs: 400, flow: { steps: sc.forWorker(s, EPS), auth: '', own: false, accounts: [], pauseMs: 0, tag: 't', max: 5000 } }, (o) => out.push(o));
  const step = out.find((o) => o.step).step, done = out.find((o) => o.done), lost = Object.values(db.customers).length - 1 - out.filter((o) => o.made).length;
  assert.ok(lost > 0); assert.equal(done.maybe, lost); assert.equal(step.errors.timeout, lost); assert.ok(step.flows.broken >= 1);
  db.customers = { 1: db.customers[1] }; opt.hang = false; const few = [];
  await require('../lib/load-worker').run({ base, headers: { Authorization: 'Bearer admin-1' }, paths: [], steps: [3], stepMs: 5000, timeoutMs: 400, flow: { steps: sc.forWorker(s, EPS), auth: '', own: false, accounts: [], pauseMs: 0, tag: 't', max: 20 } }, (o) => few.push(o));
  assert.ok(Object.keys(db.customers).length <= 21); assert.match(few.find((o) => o.stopped).stopped, /the limit of 20 created records/);
});

test('Stop lets the open requests end and deletes what was made', async () => {
  opt.slow = 60; const m = create({ stepMs: 5000 });
  m.start({ scenario: { steps: BUY.slice(2, 4).map((s) => ({ ...s, body: { ...s.body, note: 'x' } })), pauseS: 0 }, users: 10 });
  await new Promise((ok) => setTimeout(ok, 1200)); assert.equal(td.view().batches[0].load, m.list()[0].id, 'on the list while it runs'); assert.throws(() => td.forget(td.view().batches[0].id), /Wait/);
  assert.equal(m.stop(), true); const r = await ended(m);
  assert.equal(r.status, 'cancelled'); assert.equal(r.records.made, db.made); assert.deepEqual([Object.keys(db.customers), Object.keys(db.orders), held], [['1'], [], null]);
});

test('when the app ends in the middle, the measuring process deletes what was made and ends', async () => {
  const s = sc.check({ steps: BUY.slice(2, 4).map((x) => ({ ...x, body: { ...x.body, note: 'x' } })), pauseS: 0.02 }, EPS), p = require('child_process').spawn(process.execPath, [path.join(__dirname, '..', 'lib', 'load-worker.js')], { stdio: ['pipe', 'pipe', 'inherit'] });
  p.stdin.write(JSON.stringify({ base, headers: { Authorization: 'Bearer admin-1' }, paths: [], steps: [4], stepMs: 20000, timeoutMs: 5000, flow: { steps: sc.forWorker(s, EPS), auth: '', own: false, accounts: [], pauseMs: 20, tag: 't', max: 5000 } }) + '\n');
  for (let i = 0; i < 200 && db.made < 20; i++) await new Promise((ok) => setTimeout(ok, 30));
  const end = new Promise((ok) => p.on('exit', ok)); p.stdout.destroy(); p.stdin.end();
  assert.equal(await end, 0); assert.ok(db.made >= 20); assert.deepEqual([Object.keys(db.customers), Object.keys(db.orders)], [['1'], []]);
});

test('what cannot be deleted needs a yes first and stays on the list with the reason', async () => {
  const m = create(), b = { scenario: { steps: [{ name: 'event', method: 'POST', path: '/events', body: { text: 'x' } }], pauseS: 0.1 }, users: 1 };
  assert.throws(() => m.start(b), (e) => /** @type {any} */ (e).code === 'STAY' && /no way to delete what these steps create: event/.test(/** @type {any} */ (e).message)); assert.equal(held, null); assert.equal(m.list().length, 0);
  m.start({ ...b, stay: true }); const r = await ended(m);
  assert.ok(r.records.left && r.records.left === r.records.made); assert.match(r.records.text, /no way to delete/); assert.equal(td.view().batches[0].status, 'left');
  api.readOnly = true; assert.throws(() => m.start({ ...b, stay: true }), /read only/); assert.equal(held, null);
});

test('the check: existing records are never changed, references come from earlier steps, passwords are not saved', () => {
  const c = (steps, more = {}, accounts = 1) => sc.check({ steps, ...more }, EPS, accounts);
  const s = c([...BUY, LOGIN], { pauseS: 99 }); assert.deepEqual([s.steps[0].name, s.pauseS, s.own, s.writes, s.stay], ['login', 30, true, true, []]);
  assert.equal(c([BUY[0]]).pauseS, 1); assert.equal(c([BUY[0]]).writes, false);
  for (const [steps, re, more, n] of /** @type {any[]} */ ([
    [[{ name: 'x', method: 'DELETE', path: '/orders/5' }], /deletes a record that exists/], [[{ name: 'x', method: 'DELETE', path: '/cart' }], /deletes a record that exists/],
    [[BUY[0], { name: 'x', method: 'DELETE', path: '/orders/{{search}}' }], /must be one this scenario creates/], [[{ name: 'x', method: 'PUT', path: '/orders/5', body: {} }], /changes a record/], [[{ name: 'x', method: 'POST', path: '/orders/5/submit' }], /changes a record/],
    [[{ name: 'x', method: 'POST', path: '/nowhere' }], /the specification has no POST/], [[{ name: 'x', method: 'GET', path: '/orders/{id}' }], /real value or \{\{step name\}\}/], [[{ name: 'x', method: 'GET', path: '//evil.example' }], /not a path/],
    [[BUY[1], BUY[0]], /must come from an earlier step/], [[{ name: 'x', method: 'GET', path: '/products/{{nope}}' }], /is not known/], [[LOGIN], /every user repeats/], [[LOGIN, BUY[0]], /needs at least one account/, {}, 0],
    [[{ ...LOGIN, body: { username: 'a', password: 'real' } }, BUY[0]], /not saved/], [[LOGIN, BUY[0]], /must take a value from the sign-in/, { auth: 'Bearer abc' }], [[LOGIN, BUY[0]], /runs once per user/, { auth: 'Bearer {{search.token}}' }], [[{ name: 'user', method: 'GET', path: '/a' }], /short name/],
  ])) assert.throws(() => c(steps, more, n), re, JSON.stringify(steps));
  c([{ name: 'x', method: 'PUT', path: '/cart', body: {} }]); c([{ name: 'x', method: 'GET', path: '/not/in/spec' }]);
  assert.deepEqual(sc.accountsOf('a b c\n\nx@y.z:p:q'), [{ user: 'a', password: 'b c' }, { user: 'x@y.z', password: 'p:q' }]); assert.throws(() => sc.accountsOf('only'), /Account 1/);
});

test('a draft: the sign-in with its token, what a step needs first, and one record of a list', () => {
  const d = (want, have = []) => sc.draft([SPEC], EPS, want, have);
  const login = d('POST /auth/login'); assert.deepEqual(login, { steps: [{ ...LOGIN, name: 'login' }], notes: [], auth: 'Bearer {{login.data.accessToken}}' });
  const open = d('GET /products/{id}'); assert.deepEqual(open.steps.map((s) => [s.name, s.path]), [['products-list', '/products'], ['product', '/products/{{products-list}}']]);
  const buy = d('POST /orders', open.steps); assert.deepEqual(buy.steps.map((s) => s.name), ['customers', 'orders']); assert.equal(buy.steps[1].body.customerId, '{{customers}}');
  const have = [...login.steps, ...open.steps, ...buy.steps]; assert.deepEqual(d('GET /orders/{id}', have).steps.map((s) => s.path), ['/orders/{{orders}}']); assert.deepEqual(d('DELETE /orders/{id}', have).steps.map((s) => s.path), ['/orders/{{orders}}']);
  assert.deepEqual(d('DELETE /customers/{customerId}').steps.map((s) => [s.method, s.path]), [['POST', '/customers'], ['DELETE', '/customers/{{customers}}']]);
  assert.deepEqual(d('POST /orders/{id}/submit', have).steps.map((s) => s.path), ['/orders/{{orders}}/submit']);
  sc.check({ steps: [...have, ...d('DELETE /orders/{id}', have).steps], auth: login.auth }, EPS, 1);
  let r = d('POST /reviews'); assert.deepEqual(r.steps.map((s) => [s.name, s.body && s.body.productId]), [['products-list', null], ['reviews', '{{products-list}}']]); assert.deepEqual(r.notes.map((n) => /"(\w+)"/.exec(n)[1]), ['shelfId']);
  r = d('POST /reviews', open.steps); assert.deepEqual(r.steps.map((s) => s.body.productId), ['{{product}}']);
  assert.match(d('POST /login').notes[0], /not in the specification/); assert.throws(() => d('POST /nowhere'), /has no POST/); assert.throws(() => d('orders'), /Choose a request/);
});

test('values of an answer and cookies', () => {
  assert.equal(valueAt({ a: [{ b: 5 }] }, 'a.0.b'), 5); assert.equal(valueAt({ a: {} }, 'a'), undefined); assert.equal(valueAt({}, 'constructor.name'), undefined);
  assert.deepEqual([idIn({ data: { items: [{ id: 3 }] } }), idIn([{ uuid: 'u' }]), idIn({ total: 0, rows: [] }), idIn({ id: 4, tags: [{ id: 9 }] })], [3, 'u', undefined, 4]);
  const jar = new Map(); keepCookies(jar, { 'set-cookie': ['a=1; Path=/', 'b=x=y'] }); keepCookies(jar, { 'set-cookie': ['a=; Max-Age=0'] }); assert.deepEqual([...jar], [['b', 'x=y']]);
});
