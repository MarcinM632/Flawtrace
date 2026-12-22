// Test data without a model (lib/test-data-plan.js, lib/test-data.js) against a small API with real rules.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const plan = require('../lib/test-data-plan');
const { create } = require('../lib/test-data');
const { parseSpec } = require('../lib/openapi');

const J = (schema) => ({ content: { 'application/json': { schema } } });
const ref = (n) => ({ $ref: '#/components/schemas/' + n });
const id = (n) => ({ name: n, in: 'path', required: true, schema: { type: 'integer' } });
const SPEC = {
  openapi: '3.0.0', info: { title: 'Shop' },
  components: { schemas: {
    Customer: { type: 'object', required: ['name', 'email', 'password'], properties: { id: { type: 'integer', readOnly: true }, name: { type: 'string', maxLength: 40 }, email: { type: 'string', format: 'email' }, password: { type: 'string' }, note: { type: 'string' } } },
    Order: { type: 'object', required: ['customerId', 'items', 'dueDate', 'priority'], properties: { customerId: { type: 'integer' }, dueDate: { type: 'string', format: 'date' }, priority: { type: 'string', enum: ['low', 'high'] },
      items: { type: 'array', minItems: 2, items: { type: 'object', required: ['productId', 'quantity'], properties: { productId: { type: 'string' }, quantity: { type: 'integer', minimum: 1, maximum: 9 } } } } } },
    Product: { allOf: [{ type: 'object', required: ['sku'], properties: { sku: { type: 'string', maxLength: 12 } } }, { type: 'object', required: ['price'], properties: { price: { type: 'number', minimum: 0.5, maximum: 100 } } }] },
  } },
  paths: {
    '/customers': { get: {}, post: { requestBody: J(ref('Customer')) } },
    '/customers/{customerId}': { parameters: [id('customerId')], get: {}, delete: {} },
    '/customers/{customerId}/notes': { parameters: [id('customerId')], post: { requestBody: J({ type: 'object', required: ['text'], properties: { text: { type: 'string' } } }) } },
    '/products': { get: {}, post: { requestBody: J(ref('Product')) } },
    '/products/{id}': { parameters: [id('id')], get: {}, delete: {} },
    '/orders': { get: {}, post: { requestBody: J(ref('Order')) } },
    '/orders/{id}': { parameters: [id('id')], get: {}, put: { requestBody: J(ref('Order')) }, delete: {} },
    '/orders/{id}/submit': { parameters: [id('id')], post: {} },
    '/teams/{id}/customers': { parameters: [id('id')], post: { requestBody: J({ type: 'object', properties: { customerId: { type: 'integer' } } }) } },
  },
};
const EPS = parseSpec(SPEC, 'shop').endpoints;

let srv, base, db, calls, opt;
before(async () => {
  srv = http.createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const send = (c, b, h = {}) => { r.writeHead(c, { 'content-type': 'application/json', ...h }); r.end(b === undefined ? '' : JSON.stringify(b)); };
    const b = raw ? JSON.parse(raw) : null, [, col, one, act] = q.url.split('?')[0].split('/');
    calls.push({ m: q.method, url: q.url, b });
    if (q.headers.authorization !== 'Bearer sec-9') return send(401, { error: 'no token ' + q.headers.authorization });
    const T = db[col]; if (!T) return send(404, {});
    if (q.method === 'GET') return one ? (T[one] ? send(200, T[one]) : send(404, {})) : send(200, Object.values(T));
    if (q.method === 'DELETE') {
      if (!T[one]) return send(404, {});
      if (opt.noDelete === col) return send(403, { error: 'locked, token sec-9' });
      if (col === 'customers' && Object.values(db.orders).some((o) => o.customerId === Number(one))) return send(409, { error: 'has orders' });
      if (opt.soft === col) { T[one].deleted = true; return send(204); }
      delete T[one]; return send(204);
    }
    if (act === 'submit') { if (!T[one]) return send(404, {}); T[one].status = 'submitted'; return send(200, T[one]); }
    if (act === 'notes') return send(201, { id: 900 });
    if (col === 'customers' && Object.values(T).some((c) => c.email === b.email)) return send(409, { error: 'email taken' });
    if (col === 'orders') { if (opt.full && Object.keys(T).length >= opt.full) return send(422, { error: 'limit' }); if (!db.customers[b.customerId]) return send(422, { error: 'no customer' }); if (!b.items.every((i) => db.products[i.productId])) return send(422, { error: 'no product' }); }
    const n = ++db.seq;
    T[n] = { ...b, id: col === 'products' ? String(n) : n, ...(b.customerId ? { customerId: b.customerId } : {}) };
    return opt.location && col === 'products' ? send(201, undefined, { location: `${base}/products/${n}` }) : send(201, col === 'orders' ? { data: T[n] } : T[n]);
  });
  await new Promise((k) => srv.listen(0, '127.0.0.1', () => k()));
  base = `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}`;
});
after(() => srv.close());
let dir, api;
const make = (extra = {}) => create({ dataDir: dir, api: () => api, docs: () => [SPEC], endpoints: () => EPS, lock: { tryAcquire: () => () => {}, current: () => null }, ...extra });
beforeEach(() => {
  db = { customers: { 1: { id: 1, email: 'real@x' } }, products: {}, orders: {}, seq: 10 }; calls = []; opt = {};
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-td-')); api = { baseUrl: base, authValue: 'Bearer sec-9' };
});

test('a draft: what an order needs comes first, with valid values and references', () => {
  const { steps, notes } = plan.draft([SPEC], EPS, [{ path: '/orders', count: 3 }]);
  assert.deepEqual(steps.map((s) => [s.name, s.method, s.path, s.count]), [['customers', 'POST', '/customers', 1], ['products', 'POST', '/products', 1], ['orders', 'POST', '/orders', 3]]);
  const [c, p, o] = steps.map((s) => s.body);
  assert.deepEqual(Object.keys(c), ['name', 'email', 'password']);
  assert.equal(c.email, 'qa-{{unique}}@example.com'); assert.match(c.name, /\{\{unique\}\}/);
  assert.equal(p.sku, '{{unique}}'); assert.ok(p.price >= 0.5 && p.price <= 100);
  assert.equal(o.customerId, '{{customers}}'); assert.equal(o.dueDate, '{{today+8}}'); assert.equal(o.priority, 'low');
  assert.equal(o.items.length, 2); assert.equal(o.items[0].productId, '{{products}}');
  assert.deepEqual(notes, []);
  assert.deepEqual(plan.check(steps, EPS), steps);
});

test('a request added to a set uses the records the set has; what cannot be known is said', () => {
  const have = plan.draft([SPEC], EPS, [{ path: '/orders' }]).steps;
  const more = plan.draft([SPEC], EPS, [{ endpoint: 'POST /orders/{id}/submit' }], have);
  assert.deepEqual(more.steps, [{ name: 'submit', method: 'POST', path: '/orders/{{orders}}/submit', count: 1, body: null }]);
  plan.check([...have, ...more.steps], EPS);
  const alone = plan.draft([SPEC], EPS, [{ endpoint: 'POST /teams/{id}/customers' }]);
  assert.match(alone.notes.join(), /real value in place of \{id\}/);
  assert.throws(() => plan.check(alone.steps, EPS), /in place of \{id\}/);
});

test('a set that could touch the data of others, or cannot work, is refused with the step and the reason', () => {
  const c = { name: 'c', method: 'POST', path: '/customers', count: 1, body: {} };
  const bad = (steps, re) => assert.throws(() => plan.check(steps, EPS), re);
  bad([{ ...c, name: 'o', method: 'PUT', path: '/orders/5' }], /changes a record that exists/);
  bad([c, { ...c, name: 'o', path: '/orders/5/submit' }], /changes a record that exists/);
  bad([{ ...c, name: 'o', method: 'DELETE', path: '/orders/5' }], /only POST, PUT and PATCH/);
  bad([{ ...c, path: '//evil.example/customers' }], /is not a path/); bad([{ ...c, path: '/x/../customers' }], /is not a path/);
  bad([{ ...c, path: '/nothing' }], /has no POST \/nothing/); bad([c, c], /another step has this name/);
  bad([{ ...c, body: { a: '{{later}}' } }], /not known/); bad([{ ...c, body: { a: '{{d}}' } }, { ...c, name: 'd' }], /earlier step/);
  bad([{ ...c, name: 'today' }], /short name/); bad([{ ...c, body: '{x' }], /not valid JSON/);
  bad(Array.from({ length: 4 }, (_, i) => ({ ...c, name: 'c' + i, count: 100 })), /at most 300/);
});

test('ids: where they stand in an answer, and those that must never go into a path', () => {
  assert.equal(plan.idOf({ id: 0 }, {}), 0); assert.equal(plan.idOf({ data: { orderId: 'a/b' } }, { name: 'orders' }), 'a/b');
  assert.equal(plan.idOf({ code: 'X1' }, { name: 'coupons', param: 'code' }), 'X1');
  assert.equal(plan.idOf(null, { name: 'orders', location: 'https://h/api/orders/7?x' }), '7');
  assert.equal(plan.idOf(null, { name: 'orders', location: '/login' }), undefined);
  for (const v of ['..', '.', '', ' ', 'a b', {}, null, NaN]) assert.equal(plan.idOf({ id: v }, {}), undefined, String(v));
  const ix = plan.index(EPS), e = EPS.find((x) => x.path === '/teams/{id}/customers');
  assert.deepEqual(plan.addresses(ix, e, '/teams/3/customers', 5, { customerId: 5 }), { del: null, read: null }, 'customer 5 was there before');
  assert.equal(plan.addresses(ix, e, '/teams/3/customers', 77, { customerId: 5 }).del, '/customers/77');
  assert.equal(plan.addresses(ix, EPS.find((x) => x.name === 'post_orders'), '/orders', 'a/../b', {}).del, '/orders/a%2F..%2Fb');
});

test('created, brought into a state, told to the agents, deleted: nothing of others is touched', async () => {
  const td = make(), have = plan.draft([SPEC], EPS, [{ path: '/customers', count: 2 }, { path: '/orders', count: 5 }]).steps;
  td.saveSet({ name: 'Open orders', steps: [...have, { name: 'submit', method: 'POST', path: '/orders/{{orders}}/submit', count: 2, body: null }] });
  td.prepare(td.view().sets[0].id);
  assert.throws(() => td.prepare(td.view().sets[0].id), /already/);
  await td.idle();
  const b = td.view().batches[0];
  assert.equal(b.status, 'ready'); assert.equal(td.view().last.text, '8 records ready.');
  assert.deepEqual([2 + 1, 1, 5], [Object.keys(db.customers).length, Object.keys(db.products).length, Object.keys(db.orders).length]);
  assert.equal(new Set(Object.values(db.orders).map((o) => o.customerId)).size, 2, 'each customer in turn');
  assert.equal(typeof Object.values(db.orders)[0].customerId, 'number');
  assert.equal(Object.values(db.orders).filter((o) => o.status === 'submitted').length, 2);
  assert.ok(Object.values(db.orders)[0].dueDate > new Date().toISOString().slice(0, 10));
  const saved = fs.readFileSync(path.join(dir, 'test-data.json'), 'utf8');
  assert.ok(!saved.includes('sec-9') && !JSON.stringify(b.records).includes('Aa1'), 'no authorization and no password');
  assert.match(td.brief(), /orders: id \d+ \(customerId: \d+, dueDate/); assert.equal(td.brief('https://other.example/'), ''); assert.ok(td.brief(base + '/page'));
  assert.equal(td.readPaths().length, 3); assert.match(td.readPaths().find((x) => /orders/.test(x.path)).path, /^\/orders\/\d+$/);
  api = { ...api, baseUrl: base + '/v2' }; assert.throws(() => td.clean(b.id), /was created at/); assert.equal(td.brief(), '');
  api = { ...api, baseUrl: base, readOnly: true }; assert.throws(() => td.clean(b.id), /read only/);
  api = { ...api, readOnly: false };
  td.clean(b.id); await td.idle();
  assert.deepEqual(td.view().batches, []); assert.equal(td.view().last.text, '8 records deleted.');
  assert.deepEqual([Object.keys(db.customers), Object.keys(db.products), Object.keys(db.orders)], [['1'], [], []]);
});

test('a set that fails half way is undone, and the answer of the server says why', async () => {
  opt = { full: 2, location: true };
  const td = make(); td.saveSet({ name: 'x', steps: plan.draft([SPEC], EPS, [{ path: '/orders', count: 6 }]).steps });
  td.prepare(td.view().sets[0].id); await td.idle();
  const v = td.view();
  assert.match(v.last.text, /Step "orders": POST \/orders answered 422: \{"error":"limit"\}/); assert.match(v.last.text, /4 records deleted/); assert.equal(v.last.ok, false);
  assert.deepEqual(v.batches, []); assert.deepEqual(Object.keys(db.orders), []); assert.deepEqual(Object.keys(db.customers), ['1']);
});

test('what stays is listed with the reason and can be tried again', async () => {
  const td = make(), steps = plan.draft([SPEC], EPS, [{ path: '/orders' }]).steps;
  td.saveSet({ name: 'x', steps: [...steps, { name: 'notes', method: 'POST', path: '/customers/{{customers}}/notes', count: 1, body: { text: 'a' } }] });
  td.prepare(td.view().sets[0].id); await td.idle();
  opt = { noDelete: 'orders', soft: 'products' };
  td.clean(td.view().batches[0].id); await td.idle();
  const why = Object.fromEntries(td.view().batches[0].records.map((r) => [r.step, r.why]));
  assert.match(why.orders, /403.*locked, token \*\*\*/); assert.ok(!fs.readFileSync(path.join(dir, 'test-data.json'), 'utf8').includes('sec-9')); assert.match(why.customers, /409.*has orders/); assert.match(why.products, /can still be read/); assert.match(why.notes, /no way to delete/);
  assert.ok(td.view().last.text.startsWith('0 records deleted, 4 still there'));
  opt = {}; assert.equal(make().view().batches.length, 1, 'kept over a restart');
  td.clean(td.view().batches[0].id); await td.idle();
  assert.deepEqual(td.view().batches[0].records.map((r) => r.step), ['notes']);
  td.forget(td.view().batches[0].id); assert.deepEqual(td.view().batches, []);
});

test('stopped, or cut by a restart: what was created is not forgotten', async () => {
  const td = make(); td.saveSet({ name: 'x', steps: plan.draft([SPEC], EPS, [{ path: '/products', count: 100 }]).steps });
  td.prepare(td.view().sets[0].id);
  while (!td.view().batches[0].records.length) await new Promise((r) => setTimeout(r, 2));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'test-data.json'), 'utf8'));
  td.stop(); await td.idle();
  assert.match(td.view().last.text, /^Stopped\./); assert.deepEqual(Object.keys(db.products), []);
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-td-')); fs.writeFileSync(path.join(d2, 'test-data.json'), JSON.stringify(saved));
  const b = make({ dataDir: d2 }).view().batches[0];
  assert.equal(b.status, 'left'); assert.match(b.error, /restarted/); assert.ok(b.records.length);
  const busy = make({ lock: { tryAcquire: () => null, current: () => ({ label: 'QA MCP run 1' }) } });
  busy.saveSet({ name: 'y', steps: plan.draft([SPEC], EPS, [{ path: '/products' }]).steps });
  assert.throws(() => busy.prepare(busy.view().sets[0].id), /busy: QA MCP run 1/); assert.deepEqual(busy.view().batches, []);
});

test('what a QA MCP run left: only what it created itself and did not delete', async () => {
  const c = (endpoint, status, url, b, args = {}) => ({ endpoint, args, response: { status, url, body: b } });
  const entries = [
    c('get_customers', 200, '/customers?page=1', [{ id: 1 }, { id: 2 }]),
    c('post_customers', 201, '/customers', { id: 20 }, { body: { name: 'Eve', password: 'p' } }), c('get_customers', 200, '/customers', [{ id: 1 }, { id: 2 }, { id: 20 }]),
    c('post_customers', 200, '/customers', { id: 2 }), // answered with the one that was there
    c('post_customers', 422, '/customers', { id: 21 }), c('post_products', 201, '/products', { id: 1 }),
    c('POST /orders', 201, '/orders', { data: { id: 30 } }, { method: 'POST', path: '/orders', body: {} }), c('post_orders', 201, '/orders', { id: 31 }), c('delete_orders_id', 204, '/orders/31', null),
    c('post_orders', 201, '/orders', { id: 32 }), c('get_orders_id', 404, '/orders/32', {}), { endpoint: 'post_orders', error: 'x' },
  ];
  assert.deepEqual(plan.leftovers(entries, EPS).map((r) => [r.del, r.about]), [['/customers/20', 'name: Eve'], ['/products/1', ''], ['/orders/30', '']]);
  const td = make(); assert.equal(td.addRun({ id: 'r1', label: 'QA MCP: orders', base, entries }), 3); assert.equal(td.addRun({ id: 'r1', base, entries }), 0);
  assert.equal(td.brief(), '', 'leftovers are not offered to the agents');
  Object.assign(db.customers, { 20: { id: 20 } }); db.orders[30] = { id: 30, customerId: 20 };
  td.clean(td.view().batches[0].id); await td.idle();
  assert.equal(td.view().last.text, '3 records deleted.'); assert.deepEqual(Object.keys(db.customers), ['1']);
});
