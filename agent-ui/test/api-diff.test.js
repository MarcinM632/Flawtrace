// Comparing two versions of an API (lib/api-diff.js) and reading YAML specifications (lib/yaml-lite.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { brief, diff, isSpec } = require('../lib/api-diff');
const yaml = require('../lib/yaml-lite');

const spec = () => ({
  openapi: '3.0.3', info: { title: 'Shop', version: '1' },
  paths: {
    '/orders/{id}': { get: { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }, { name: 'view', in: 'query', schema: { type: 'string', enum: ['full', 'short'] } }], responses: { 200: { description: '', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } }, 404: { description: '' } } } },
    '/orders': {
      get: { responses: { 200: { description: '', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Order' } } } } } } },
      post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/NewOrder' } } } }, responses: { 201: { description: '', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } } } },
    },
  },
  components: { schemas: {
    Order: { type: 'object', required: ['id', 'total'], properties: { id: { type: 'integer' }, total: { type: 'number' }, state: { type: 'string', enum: ['new', 'paid'] }, note: { type: 'string' }, parent: { $ref: '#/components/schemas/Order' } } },
    NewOrder: { type: 'object', required: ['sku'], properties: { sku: { type: 'string', maxLength: 20 }, qty: { type: 'integer', minimum: 1 }, note: { type: 'string', nullable: true } } },
  } },
});
/** The changes of one edit, as [breaking lines, other lines]. */
function changed(edit, base = spec()) { const b = structuredClone(base); edit(b, b.components && b.components.schemas); const d = brief(diff(base, b)); return [d.items, d.others]; }

test('the same document has no changes, also written another way', () => {
  assert.deepEqual(changed(() => {}), [[], []]);
  // A renamed path parameter, a schema inlined, allOf for the same fields, "type or null" of 3.1: nothing a caller sees.
  assert.deepEqual(changed((d, s) => {
    const get = d.paths['/orders/{id}'].get; get.parameters[0].name = 'orderId'; d.paths['/orders/{orderId}'] = d.paths['/orders/{id}']; delete d.paths['/orders/{id}'];
    s.Base = { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } };
    s.Order = { allOf: [{ $ref: '#/components/schemas/Base' }, { type: 'object', required: ['total'], properties: { total: s.Order.properties.total, state: s.Order.properties.state, note: s.Order.properties.note, parent: s.Order.properties.parent } }] };
    s.NewOrder.properties.note = { type: ['string', 'null'] };
  }), [[], []]);
});

test('what breaks the caller who reads: one line for a shared schema, with every operation it reaches', () => {
  assert.deepEqual(changed((d, s) => { delete s.Order.properties.note; }), [['GET /orders/{id}, GET /orders, POST /orders: "Order.note": the field is gone'], []]);
  assert.match(changed((d, s) => { s.Order.properties.total = { type: 'string' }; })[0][0], /"Order\.total": the type changed from number to string/);
  assert.match(changed((d, s) => { s.Order.required = ['id']; })[0][0], /"Order\.total": can now be missing/);
  assert.match(changed((d, s) => { s.Order.properties.total.nullable = true; })[0][0], /can now be null/);
  assert.match(changed((d) => { const r = d.paths['/orders'].post.responses; r[200] = r[201]; delete r[201]; })[0][0], /POST \/orders: the answer 201 is gone \(now 200\)/);
  // Narrower is safe to read, a new field too; a new value is told but does not break.
  assert.deepEqual(changed((d, s) => { s.Order.properties.total = { type: 'integer' }; s.Order.properties.extra = { type: 'string' }; })[0], []);
  const [bad, rest] = changed((d, s) => { s.Order.properties.state.enum.push('refunded'); });
  assert.deepEqual([bad, rest.length], [[], 1]); assert.match(rest[0], /new value refunded can come back/);
});

test('what breaks the caller who sends', () => {
  const only = (f, re) => { const [b] = changed(f); assert.equal(b.length, 1, JSON.stringify(b)); assert.match(b[0], re); };
  only((d, s) => { s.NewOrder.properties.email = { type: 'string' }; s.NewOrder.required.push('email'); }, /POST \/orders: "NewOrder\.email": a new required field/);
  only((d, s) => { s.NewOrder.required.push('qty'); }, /"NewOrder\.qty": is now required/);
  only((d, s) => { s.NewOrder.properties.sku.maxLength = 10; }, /maxLength changed from 20 to 10/);
  only((d, s) => { s.NewOrder.properties.note.nullable = false; }, /null is no longer accepted/);
  only((d) => { d.paths['/orders/{id}'].get.parameters[1].schema.enum = ['full']; }, /GET \/orders\/\{id\}: "query parameter view": the value short is no longer accepted/);
  only((d) => { d.paths['/orders'].get.parameters = [{ name: 'tenant', in: 'header', required: true, schema: { type: 'string' } }]; }, /header parameter "tenant": is new and required/);
  only((d) => { d.paths['/orders'].post.requestBody.required = true; }, /the request body is now required/);
  only((d) => { d.security = [{ key: [] }]; delete d.paths['/orders']; d.paths['/orders/{id}'].get.security = []; }, /GET \/orders, POST \/orders: the operation is gone/);
  only((d) => { d.paths['/orders'].get.security = [{ key: [] }]; }, /GET \/orders: a sign-in is now required/);
  assert.deepEqual(changed((d, s) => { s.NewOrder.properties.coupon = { type: 'string' }; s.NewOrder.properties.sku.maxLength = 40; s.NewOrder.properties.qty.type = 'number'; delete s.NewOrder.properties.note; })[0], []);
  // A field the server fills in is no part of a request, even a required one.
  assert.deepEqual(changed((d, s) => { s.NewOrder.properties.id = { type: 'integer', readOnly: true }; s.NewOrder.required.push('id'); })[0], []);
});

test('Swagger 2 and OpenAPI 3 describe the same API: only real differences are told', () => {
  const v2 = { swagger: '2.0', info: { title: 'Shop', version: '1' }, basePath: '/api', consumes: ['application/json'], produces: ['application/json'],
    paths: { '/orders': { post: { parameters: [{ in: 'body', name: 'b', required: true, schema: { $ref: '#/definitions/N' } }], responses: { 201: { description: '', schema: { $ref: '#/definitions/O' } } } } } },
    definitions: { N: { type: 'object', required: ['sku'], properties: { sku: { type: 'string' } } }, O: { type: 'object', properties: { id: { type: 'integer' } } } } };
  const v3 = { openapi: '3.1.0', info: v2.info, paths: { '/api/orders': { post: { requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/N' } } } }, responses: { 201: { description: '', content: { 'application/json; charset=utf-8': { schema: { $ref: '#/components/schemas/O' } } } } } } } }, components: { schemas: v2.definitions } };
  assert.deepEqual(brief(diff(v2, v3)), { breaking: 0, other: 0, items: [], others: [] });
  assert.equal(isSpec({ swagger: '2.0' }), false);
  assert.throws(() => diff({}, v3), /not an OpenAPI/);
});

test('a large specification with schemas that refer to each other is compared quickly', () => {
  const big = { openapi: '3.0.0', info: {}, paths: {}, components: { schemas: {} } };
  for (let i = 0; i < 150; i++) big.components.schemas['S' + i] = { type: 'object', properties: { a: { $ref: '#/components/schemas/S' + ((i * 7 + 1) % 150) }, b: { type: 'array', items: { $ref: '#/components/schemas/S' + ((i * 3 + 2) % 150) } }, c: { $ref: '#/components/schemas/S' + ((i + 1) % 150) }, v: { type: 'string' } } };
  for (let i = 0; i < 400; i++) big.paths['/r' + i] = { get: { responses: { 200: { description: '', content: { 'application/json': { schema: { $ref: '#/components/schemas/S' + (i % 150) } } } } } } };
  const next = structuredClone(big); next.components.schemas.S5.properties.v.type = 'integer';
  const t0 = Date.now(), d = diff(big, next);
  assert.equal(d.breaking.length, 1); assert.match(d.breaking[0].text, /S5\.v/);
  assert.ok(d.breaking[0].where.length > 1);
  assert.ok(d.breaking[0].where.length === 400); // every operation reaches S5
  assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
});

test('YAML: what specifications use, read as other readers do; what is not supported is an error with its line', () => {
  const doc = yaml.parse(`%YAML 1.2
---
openapi: "3.0.3"   # a comment
info: {title: Shop, version: 1.10, tags: [a, 'b, c', {x: 1}]}
paths:
  /orders/{id}:
    get:
      description: |
        First line
          indented: not a key

        last
      summary: >-
        folded
        text
      parameters:
      - name: id
        in: path
        required: true
      -   $ref: '#/components/parameters/View'
      responses:
        '200': &ok
          description: It's # not a comment? yes it is
        201: *ok
        404: {<<: *ok, x: ~}
x: http://a.b/c#d
long: one
  two
empty:
`);
  assert.deepEqual(doc.info, { title: 'Shop', version: 1.1, tags: ['a', 'b, c', { x: 1 }] });
  const get = doc.paths['/orders/{id}'].get;
  assert.equal(get.description, 'First line\n  indented: not a key\n\nlast\n');
  assert.equal(get.summary, 'folded text');
  assert.deepEqual(get.parameters, [{ name: 'id', in: 'path', required: true }, { $ref: '#/components/parameters/View' }]);
  assert.deepEqual(get.responses, { 200: { description: "It's" }, 201: { description: "It's" }, 404: { description: "It's", x: null } });
  assert.deepEqual([doc.x, doc.long, doc.empty], ['http://a.b/c#d', 'one two', null]);
  assert.deepEqual(yaml.read('{"a": 1}'), { a: 1 });
  const bad = (t, re) => assert.throws(() => yaml.parse(t), re);
  bad('a: 1\nb: !custom x', /line 2: tags/); bad('a: 1\na: 2', /line 2: the key "a" is there twice/); bad('a: *no', /anchor &no/);
  bad('a:\n\t- x', /line 2: a tab/); bad('a: 1\n---\nb: 2', /several documents/); bad('a: "open', /not closed/); bad('a: 1\n   b: 2', /line 2/); bad('a: b: c', /line 1/);
  const p = yaml.parse('__proto__: {x: 1}\na: 1'); assert.equal(/** @type {any} */ ({}).x, undefined); assert.equal(p.a, 1); assert.equal(Object.keys(p).length, 2);
});
