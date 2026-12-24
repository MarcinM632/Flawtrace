// The shared reading of schemas and request bodies (lib/schema.js) and everything that sends by it: patterns found in
// real public specifications (Stripe, Twilio, Slack, Plaid, OpenAI, Kubernetes, Box, FastAPI applications).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { encode, flat, requestBody } = require('../lib/schema');
const { loadFolder, parseSpec } = require('../lib/openapi');
const { endpointFields, operations } = require('../lib/test-techniques');
const plan = require('../lib/test-data-plan');

const str = { type: 'string' }, form = (schema, encoding) => ({ content: { 'application/x-www-form-urlencoded': { schema, ...(encoding ? { encoding } : {}) } } });
const json = (schema) => ({ content: { 'application/json': { schema } } });
const PAY = {
  openapi: '3.0.0', info: { title: 'Pay' }, paths: {
    '/customers': { get: { operationId: 'listCustomers' }, post: { operationId: 'createCustomer', requestBody: form({ type: 'object', required: ['name', 'address'], properties: { name: str, address: { type: 'object', required: ['city'], properties: { city: str } }, tags: { type: 'array', items: str } } }, { address: { style: 'deepObject' } }) } },
    '/customers/{id}': { parameters: [{ name: 'id', in: 'path', required: true, schema: str }], get: {}, delete: {} },
    '/files': { post: { operationId: 'upload', requestBody: { content: { 'multipart/form-data': { schema: { type: 'object', properties: { purpose: str, file: { type: 'string', format: 'binary' } } } } } } } },
  },
};
const OLD = { swagger: '2.0', info: { title: 'Old' }, consumes: ['*/*'], paths: {
  '/chat': { post: { operationId: 'postMessage', consumes: ['application/x-www-form-urlencoded', 'application/json'], parameters: [{ name: 'channel', in: 'formData', required: true, type: 'string' }, { name: 'count', in: 'formData', type: 'integer', minimum: 1, maximum: 5 }] } },
  '/pods': { post: { parameters: [{ name: 'body', in: 'body', required: true, schema: { type: 'object', properties: { a: str } } }] } },
} };

let srv, base, got = [];
before(async () => {
  srv = http.createServer(async (q, r) => { let raw = ''; for await (const c of q) raw += c; got.push({ m: q.method, url: q.url, type: q.headers['content-type'] || '', raw }); r.writeHead(q.method === 'POST' ? 201 : 200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ id: 'cus_1', name: new URLSearchParams(raw).get('name') })); });
  await new Promise((k) => srv.listen(0, '127.0.0.1', () => k())); base = `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}`;
});
after(() => srv.close());

test('a schema is read whole: "X or null", allOf around an enum, const, two types, references with %7B', () => {
  const doc = { components: { schemas: { P: { type: 'string', enum: ['low', 'high'] } } }, paths: { '/a/{id}': { get: { x: { type: 'integer' } } } } };
  assert.deepEqual(flat(doc, { anyOf: [{ type: 'integer', minimum: 1, maximum: 5 }, { type: 'null' }], title: 'Age' }), { type: 'integer', minimum: 1, maximum: 5, title: 'Age', nullable: true });
  assert.deepEqual(flat(doc, { allOf: [{ $ref: '#/components/schemas/P' }], default: 'low' }), { type: 'string', enum: ['low', 'high'], default: 'low' });
  assert.deepEqual(flat(doc, { type: ['string', 'null'], maxLength: 3 }), { type: 'string', maxLength: 3, nullable: true });
  assert.deepEqual(flat(doc, { const: 'card' }).enum, ['card']);
  assert.equal(flat(doc, { $ref: '#/paths/~1a~1%7Bid%7D/get/x' }).type, 'integer');
  assert.deepEqual(flat({ components: { schemas: { A: { anyOf: [{ $ref: '#/components/schemas/A' }, { type: 'null' }] } } } }, { $ref: '#/components/schemas/A' }).nullable, true, 'a schema that contains itself ends');
  const o = { doc, op: { requestBody: json({ type: 'object', properties: { age: { anyOf: [{ type: 'integer', minimum: 18, maximum: 120 }, { type: 'null' }] }, level: { allOf: [{ $ref: '#/components/schemas/P' }] } } }) } };
  assert.deepEqual(endpointFields(o).map((f) => [f.name, f.type, f.maximum || (f.enum || []).join()]), [['age', 'integer', 120], ['level', 'string', 'low,high']], 'so boundary values are found');
});

test('the catalogue says what a request takes, and shows alternatives instead of "any"', () => {
  const [, c, , , f] = parseSpec(PAY, 'pay').endpoints;
  assert.deepEqual([c.contentType, c.deep, c.body], ['application/x-www-form-urlencoded', ['address'], { name: 'string', address: { city: 'string' }, 'tags?': ['string'] }]);
  assert.deepEqual([f.contentType, f.files], ['multipart/form-data', ['file']]);
  const [chat, pods] = parseSpec(OLD, 'old').endpoints;
  assert.deepEqual([chat.contentType, chat.body, chat.params.map((p) => p.in)], ['application/x-www-form-urlencoded', { channel: 'string', 'count?': 'integer' }, ['body']]);
  assert.equal(pods.contentType, undefined, '*/* takes JSON');
  assert.deepEqual(endpointFields(operations([OLD])[0]).map((x) => x.name), ['channel', 'count']);
  const one = parseSpec({ openapi: '3.1.0', paths: { '/p': { $ref: '#/components/pathItems/P' } }, components: { pathItems: { P: { post: { requestBody: json({ oneOf: [{ type: 'object', properties: { card: str } }, { type: 'object', properties: { iban: str } }] }) } } } } }, 'x').endpoints;
  assert.deepEqual(one[0].body, { 'one of': [{ 'card?': 'string' }, { 'iban?': 'string' }] });
});

test('how a body goes over the wire', async () => {
  const how = { type: 'application/x-www-form-urlencoded', deep: ['items'] };
  assert.equal(decodeURIComponent(encode({ a: 1, items: [{ price: 5 }], tags: ['x', 'y'], none: null }, how).body), 'a=1&items[0][price]=5&tags=x&tags=y');
  assert.equal(encode('{"a":"b c"}', how).body, 'a=b+c'); assert.equal(encode('a=1', how).body, 'a=1');
  assert.deepEqual(encode({ a: 1 }, {}), { body: '{"a":1}', headers: { 'Content-Type': 'application/json' } });
  assert.deepEqual(encode({ a: 1 }, how, { 'content-type': 'application/json' }), { body: '{"a":1}', headers: {} }, 'a type given by hand wins');
  const m = encode({ purpose: 'logo', file: 'hello' }, { type: 'multipart/form-data', files: ['file'] });
  assert.equal(await /** @type {any} */ (m.body).get('file').text(), 'hello'); assert.deepEqual(m.headers, {});
  assert.equal(requestBody({}, { requestBody: { content: { 'text/plain': {}, 'application/problem+json': {} } } }).type, 'application/problem+json');
});

test('two specifications with one operation name: each name means one endpoint', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-sc-')), s = (p) => ({ openapi: '3.0.0', info: { title: p }, paths: { [p]: { get: { operationId: 'listUsers' } } } });
  fs.writeFileSync(path.join(d, 'orders.json'), JSON.stringify(s('/o/users'))); fs.writeFileSync(path.join(d, 'staff.json'), JSON.stringify(s('/s/users')));
  assert.deepEqual(loadFolder(d).endpoints.map((e) => [e.name, e.path]), [['list_users', '/o/users'], ['list_users_staff', '/s/users']]);
});

test('the agent calls an API of forms through the qa server, as JSON, and the API gets forms', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-sc-')); fs.mkdirSync(path.join(d, 'specs')); fs.writeFileSync(path.join(d, 'specs', 'pay.json'), JSON.stringify(PAY));
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'api-server.js')], { env: { ...process.env, QA_SPECS_DIR: path.join(d, 'specs'), QA_SOURCES_FILE: path.join(d, 'none.json'), API_BASE_URL: base }, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '', n = 0; const wait = new Map();
  p.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) { const m = JSON.parse(l); (wait.get(m.id) || (() => {}))(m); } } });
  const rpc = (method, params) => new Promise((k) => { const id = ++n; wait.set(id, k); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result.content[0].text;
  try {
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.match(await call('general_read_describe_endpoint', { name: 'create_customer' }), /"contentType": ?"application\/x-www-form-urlencoded"/);
    got = []; assert.match(await call('general_call_endpoint', { name: 'create_customer', body: { name: 'Ana Ś', address: { city: 'Łódź' } } }), /"name": "Ana Ś"/);
    await call('general_call_endpoint', { name: 'upload', body: { purpose: 'logo', file: 'hello' }, headers: { 'Content-Type': 'multipart/form-data' } });
    assert.deepEqual([got[0].type, decodeURIComponent(got[0].raw.replace(/\+/g, ' '))], ['application/x-www-form-urlencoded', 'name=Ana Ś&address[city]=Łódź']);
    assert.match(await call('general_read_app_model', { filter: 'customers' }), /## \/customers/); assert.doesNotMatch(await call('general_read_app_model', { filter: 'customers' }), /\/files/);
    assert.match(got[1].type, /^multipart\/form-data; ?boundary=/); assert.match(got[1].raw, /name="file"; filename="test\.txt"[\s\S]*hello/);
  } finally { p.kill(); }
});

test('test data: a form API, alternatives with their word, nested alternatives, limits of names', async () => {
  const eps = parseSpec(PAY, 'pay').endpoints, { steps, notes } = plan.draft([PAY], eps, [{ path: '/customers' }]);
  assert.deepEqual(notes, []); assert.deepEqual(Object.keys(steps[0].body), ['name', 'address']);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-sc-')), td = require('../lib/test-data').create({ dataDir: d, api: () => ({ baseUrl: base }), docs: () => [PAY], endpoints: () => eps, lock: { tryAcquire: () => () => {}, current: () => null } });
  got = []; td.saveSet({ name: 'x', steps }); td.prepare(td.sets()[0].id); await td.idle();
  assert.equal(got[0].type, 'application/x-www-form-urlencoded'); assert.match(got[0].raw, /address%5Bcity%5D=/);
  const long = '/' + 'very_long_name_of_a_collection_in_this_api' + '_records';
  const doc = { openapi: '3.0.0', info: {}, components: { schemas: { Card: { type: 'object', required: ['type', 'no'], properties: { type: str, no: { type: 'string', example: 4242 } } }, Bank: { type: 'object', properties: { type: str } } } }, paths: {
    [long]: { get: {}, post: { requestBody: json({ type: 'object', required: ['pay', 'age', 'mobile_number', 'code'], properties: { pay: { oneOf: [{ oneOf: [{ $ref: '#/components/schemas/Card' }, { $ref: '#/components/schemas/Bank' }], discriminator: { propertyName: 'type', mapping: { card: '#/components/schemas/Card' } } }, { type: 'string' }] }, age: { anyOf: [{ type: 'integer', minimum: 3, maximum: 3 }, { type: 'null' }] }, mobile_number: str, code: { type: 'string', pattern: '^(0|[1-9][0-9]*)$' } } }) } },
    '/things/x#one': { post: { requestBody: json({ type: 'object', properties: { a: str } }) } }, '/things': { get: {}, post: {} },
  } }, e2 = parseSpec(doc, 'z').endpoints, r = plan.draft([doc], e2, [{ path: long }]);
  assert.deepEqual(r.steps[0].body, { pay: { type: 'card', no: '4242' }, age: 3, mobile_number: '+48600100200', code: '1' });
  plan.check(r.steps, e2);
  const ix = plan.index(parseSpec({ openapi: '3.0.0', info: {}, paths: { '/auth/login': { post: {} }, '/token': { post: {} }, '/users': { post: {} } } }, 'l').endpoints);
  assert.deepEqual(ix.all.filter(ix.creatable).map((r) => r.path), ['/users'], 'a sign-in is no record');
  assert.equal(plan.idOf({ sid: 'AC1' }, { param: 'Sid' }), 'AC1'); assert.equal(plan.idOf({ data: { gid: '7' } }, { param: 'project_gid' }), '7'); assert.equal(plan.idOf({ metadata: { name: 'ns' } }, { param: 'name' }), 'ns');
});

test('a very large API: the model is answered in parts, and the specification is read again only when it changes', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-sc-')), paths = Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`/area${i % 30}/collection_with_a_long_name_${i}`, { get: {}, post: {} }]));
  fs.writeFileSync(path.join(d, 'big.json'), JSON.stringify({ openapi: '3.0.0', info: { title: 'Big' }, paths }));
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'mcp', 'api-server.js')], { encoding: 'utf8', env: { ...process.env, QA_SPECS_DIR: d, QA_SOURCES_FILE: path.join(d, 'none.txt') }, input: [{ filter: '' }, { filter: 'area7/' }].map((a, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'general_read_app_model', arguments: a } })).join('\n') + '\n' });
  const [all, some] = r.stdout.trim().split('\n').map((l) => JSON.parse(l).result.content[0].text);
  assert.ok(all.length < 41000, String(all.length)); assert.match(all, /1500 resources, too many/); assert.match(some, /## \/area7\/collection_with_a_long_name_7\b/);
  const one = loadFolder(d).endpoints; assert.equal(loadFolder(d).endpoints[0], one[0], 'kept'); one.length = 0; assert.equal(loadFolder(d).endpoints.length, 3000, 'a caller cannot change what is kept');
  fs.writeFileSync(path.join(d, 'big.json'), JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/x': { get: {} } } })); assert.equal(loadFolder(d).endpoints.length, 1);
  fs.rmSync(path.join(d, 'big.json')); assert.equal(loadFolder(d).endpoints.length, 0);
});

test('boundary values on a real sign-up: a password that passes the usual rules, a new e-mail each time, right in all but the length', async () => {
  const { build } = require('../lib/test-techniques'), { runItems } = require('../lib/technique-exec');
  const doc = { openapi: '3.0.0', info: {}, paths: { '/users': { post: { requestBody: json({ type: 'object', required: ['email', 'password'], properties: { email: { type: 'string', format: 'email', maxLength: 60 }, password: { type: 'string', minLength: 8 } } }) } } } };
  const users = new Set(), s = http.createServer(async (q, r) => { let raw = ''; for await (const c of q) raw += c; const b = JSON.parse(raw), bad = !/^[^@\s]+@[^@\s]+\.\w+$/.test(b.email || '') || b.email.length > 60 || typeof b.password !== 'string' || b.password.length <= 8 || !/\d/.test(b.password) || !/[A-Z]/.test(b.password); const code = bad ? 400 : users.has(b.email) ? 409 : 201; if (code === 201) users.add(b.email); r.writeHead(code, { 'content-type': 'application/json' }); r.end('{}'); });
  await new Promise((k) => s.listen(0, '127.0.0.1', () => k()));
  const { items } = build({ docs: [doc], endpoints: ['POST /users'] }), { results } = await runItems({ baseUrl: `http://127.0.0.1:${/** @type {any} */ (s.address()).port}`, docs: [doc], items }); s.close();
  assert.deepEqual(results.filter((x) => x.verdict !== 'pass').map((x) => [x.id, x.verdict]), [['BVA:post-users:password:len-min', 'fail']], 'only the seeded defect: 8 characters are refused');
});

test('specifications without an address are listed, survive an import and can be removed', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-sc-')), port = 45000 + Math.floor(Math.random() * 900), u = `http://127.0.0.1:${port}`;
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), QA_DATA_DIR: d, QA_SOURCES_FILE: path.join(d, 's.json'), QA_SPECS_DIR: path.join(d, 'specs') }, stdio: 'ignore' });
  const call = async (m, at, b) => { const r = await fetch(u + at, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json() }; };
  try {
    for (let i = 0; i < 400; i++) { try { await fetch(u); break; } catch (_) { await new Promise((k) => setTimeout(k, 100)); } }
    await call('POST', '/api/sources/specs/upload', { name: 'pay.json', text: JSON.stringify(PAY) });
    const dir = path.join(d, 'specs'); fs.copyFileSync(path.join(dir, 'upload-pay.json'), path.join(dir, 'observed-shop.json')); fs.copyFileSync(path.join(dir, 'upload-pay.json'), path.join(dir, 'gone.json'));
    await call('POST', '/api/tools/rescan');
    const files = async () => (await call('GET', '/api/sources')).json.specFiles.map((f) => [f.name, f.operations, f.observed]);
    assert.equal(fs.existsSync(path.join(dir, 'gone.json')), false, 'one that is no longer in the settings goes');
    assert.deepEqual(await files(), [['observed-shop', 5, true], ['upload-pay', 5, false]]);
    assert.equal((await call('DELETE', '/api/sources/specs/observed-shop')).status, 200);
    assert.equal((await call('DELETE', '/api/sources/specs/sources')).status, 404); assert.equal((await call('DELETE', '/api/sources/specs/..%2Fs')).status >= 400, true);
    assert.deepEqual(await files(), [['upload-pay', 5, false]]);
  } finally { p.kill(); }
});
