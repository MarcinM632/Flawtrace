// An API as many real applications write it: PUT creates and POST changes, one schema describes both the request and the
// answer and marks nothing as required or read-only, parameters of one resource have different names, and tasks are
// created under a project but read at an address of their own.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-put-'));
process.env.QA_DATA_DIR = dir; process.env.QA_SOURCES_FILE = path.join(dir, 'sources.json'); // before the modules: never the settings of this computer
const { loadFolder, parseSpec } = require('../lib/openapi');
const model = require('../lib/app-model');
const plan = require('../lib/test-data-plan');
const tech = require('../lib/test-techniques');
const load = require('../lib/load');

const T = (n) => ({ $ref: '#/definitions/' + n }), int = { type: 'integer' }, str = { type: 'string' };
const id = (n) => ({ name: n, in: 'path', required: true, type: 'integer' }), takes = (n) => ({ name: 'x', in: 'body', required: true, schema: T(n) });
const gives = (code, n) => ({ responses: { [code]: { description: 'ok', schema: T(n) } } }), list = (n) => ({ responses: { 200: { description: 'ok', schema: { type: 'array', items: T(n) } } } });
const stamp = { type: 'string', description: 'A timestamp when this was created. You cannot change this value.' };
const SPEC = {
  swagger: '2.0', info: { title: 'Board' }, basePath: '/api/v1',
  definitions: {
    User: { type: 'object', properties: { id: int, username: { type: 'string', minLength: 1 } } },
    Message: { type: 'object', properties: { message: str } }, Token: { type: 'object', properties: { token: str } },
    Login: { type: 'object', properties: { username: str, password: str, long_token: { type: 'boolean' }, totp_passcode: str } },
    Project: { type: 'object', properties: { id: int, title: { type: 'string', minLength: 1, maxLength: 40 }, color: { type: 'string', maxLength: 7 }, due_date: str, password: { type: 'string', description: 'You can only set it, not retrieve it.' }, hash: { type: 'string', description: 'The public id.' }, created: stamp, owner: { description: 'The user who created this project.', allOf: [T('User')] } } },
    Task: { type: 'object', properties: { id: int, title: { type: 'string', minLength: 1 }, created: stamp, assignees: { type: 'array', items: T('User') } } },
    Label: { type: 'object', properties: { id: int, title: { type: 'string', minLength: 1, maxLength: 40 }, created: stamp } },
    LabelTask: { type: 'object', properties: { label_id: int, created: stamp } },
  },
  paths: {
    '/info': { get: gives(200, 'Message') },
    '/notifications': { get: list('Message'), post: gives(200, 'Message') },
    '/projects': { get: list('Project'), put: { parameters: [takes('Project')], ...gives(201, 'Project') } },
    '/projects/{id}': { get: { parameters: [id('id')], ...gives(200, 'Project') }, post: { parameters: [id('id'), takes('Project')], ...gives(200, 'Project') }, delete: { parameters: [id('id')], ...gives(200, 'Message') } },
    '/projects/{projectID}/tasks': { put: { parameters: [id('projectID'), takes('Task')], ...gives(201, 'Task') } },
    '/projects/{projectID}/archive': { post: { parameters: [id('projectID')], ...gives(200, 'Message') } },
    '/tasks': { get: list('Task') },
    '/tasks/bulk': { post: { parameters: [takes('Task')], ...gives(200, 'Task') } },
    '/tasks/{id}': { get: { parameters: [id('id')], ...gives(200, 'Task') }, post: { parameters: [id('id'), takes('Task')], ...gives(200, 'Task') }, delete: { parameters: [id('id')], ...gives(200, 'Message') } },
    '/tasks/{task}/labels': { get: { parameters: [id('task')], ...list('Label') }, put: { parameters: [id('task'), takes('LabelTask')], ...gives(201, 'LabelTask') } },
    '/labels': { get: list('Label'), put: { parameters: [takes('Label')], ...gives(201, 'Label') } },
    '/labels/{id}': { get: { parameters: [id('id')], ...gives(200, 'Label') }, delete: { parameters: [id('id')], ...gives(200, 'Message') } },
    '/user/password': { post: gives(200, 'Message') },
    '/login': { post: { parameters: [takes('Login')], ...gives(200, 'Token') } },
  },
};
const EPS = parseSpec(SPEC, 'board').endpoints;

/** The application: strict about colours and dates, silent about the hash, and with one defect: a label may have no title. */
let base = '', server, rows, n, log;
before(async () => {
  server = http.createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const at = String(q.url).replace(/^\/api\/v1/, '').split('?')[0], b = raw ? JSON.parse(raw) : {}, m = q.method, s = at.split('/').filter(Boolean);
    log.push(`${m} ${at}`);
    const say = (code, x) => { r.writeHead(code, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(x)); };
    if (!String(q.url).startsWith('/api/v1')) { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<html></html>'); return; }
    if (at !== '/info' && q.headers.authorization !== 'Bearer good') return say(401, { message: 'no' });
    const kind = s.length === 3 && s[0] === 'projects' ? s[2] : s[0], all = rows[kind];
    if (m === 'PUT' && s.length === 3 && s[0] === 'tasks') { rows.tasks[s[1]].labels.push(b.label_id); return say(201, { label_id: b.label_id, created: 'now' }); }
    if (!all) return say(at === '/info' ? 200 : 404, { message: at });
    if (m === 'PUT') {
      if (typeof b.title !== 'string' || b.title.length > 40 || (!b.title && kind !== 'labels')) return say(412, { message: 'title' });
      if (['id', 'created', 'owner', 'assignees'].some((k) => k in b)) return say(400, { message: 'Invalid model provided' });
      if (b.color !== undefined && !/^#?[0-9a-f]{6}$/i.test(b.color)) return say(412, { message: `color: ${b.color} is no colour` });
      if (b.due_date !== undefined && !(Date.parse(b.due_date) > 0)) return say(400, { message: 'Invalid model provided' });
      if (kind === 'projects' && b.password !== undefined && typeof b.password !== 'string') return say(400, { message: 'Invalid model provided' });
      const one = { ...b, id: ++n, hash: 'h' + Math.random(), password: '', labels: [], ...(b.due_date ? { due_date: b.due_date.replace('Z', '.000Z') } : {}) };
      all[n] = one; return say(201, one);
    }
    if (s.length === 1) return say(200, Object.values(all));
    const one = all[s[1]];
    if (!one) return say(404, { message: 'gone' });
    if (m === 'DELETE') delete all[s[1]];
    say(200, m === 'DELETE' ? { message: 'deleted' } : one);
  });
  await new Promise((k) => server.listen(0, '127.0.0.1', () => k()));
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(() => server.close());
beforeEach(() => { rows = { projects: {}, tasks: {}, labels: {}, notifications: {} }; n = 0; log = []; });

test('the model: PUT creates, POST changes, a POST that only answers a message makes nothing, one resource under two parameter names', () => {
  const by = Object.fromEntries(model.build(EPS).resources.map((r) => [r.path, r.flow.map((f) => f.step)]));
  assert.deepEqual(by['/projects'], ['create', 'read', 'list', 'update', 'action', 'action', 'delete']);
  assert.deepEqual(by['/labels'], ['create', 'read', 'list', 'delete']);
  assert.ok(!Object.values(by['/notifications']).includes('create'), 'POST /notifications marks them as read');
  assert.ok(!by['/user/password'] || !by['/user/password'].includes('create'));
  assert.ok(!('/projects/{projectID}/archive' in by), 'an action of /projects');
  const usual = model.build(parseSpec({ openapi: '3.0.0', info: {}, paths: { '/orders': { get: {}, post: {} }, '/orders/{id}': { get: {}, put: {} } } }, 's').endpoints).resources[0];
  assert.deepEqual(usual.flow.map((f) => [f.step, f.endpoint]), [['create', 'post_orders'], ['read', 'get_orders_id'], ['list', 'get_orders'], ['update', 'put_orders_id']], 'the usual way stays as it was');
});

test('test data: what the application fills itself is not sent, and what a record needs comes first', async () => {
  const want = (p) => plan.draft([SPEC], EPS, [{ path: p }]);
  assert.deepEqual(want('/projects').steps.map((s) => [s.method, s.path, s.body]), [['PUT', '/projects', { title: 'Test project {{unique}}' }]]);
  const { steps, notes } = want('/tasks/{task}/labels');
  assert.deepEqual(notes, []);
  assert.deepEqual(steps.map((s) => [s.path, s.body]), [
    ['/projects', { title: 'Test project {{unique}}' }], ['/projects/{{projects}}/tasks', { title: 'Test task {{unique}}' }],
    ['/labels', { title: 'Test label {{unique}}' }], ['/tasks/{{tasks}}/labels', { label_id: '{{labels}}' }]]);
  const td = require('../lib/test-data').create({ dataDir: fs.mkdtempSync(path.join(dir, 'td-')), api: () => ({ baseUrl: base, authHeader: 'Authorization', authValue: 'Bearer good' }), docs: () => [SPEC], endpoints: () => EPS, lock: { tryAcquire: () => () => {}, current: () => null } });
  assert.deepEqual(td.view().resources.map((r) => r.path), ['/labels', '/projects', '/projects/{projectID}/tasks', '/tasks/{task}/labels']);
  td.saveSet({ name: 'x', steps }); td.prepare(td.sets()[0].id); await td.idle();
  assert.deepEqual([Object.keys(rows.projects).length, Object.values(rows.tasks)[0].labels.length, Object.keys(rows.labels).length], [1, 1, 1]);
  td.clean(td.view().batches[0].id); await td.idle();
  assert.deepEqual([rows.projects, rows.tasks, rows.labels], [{}, {}, {}], 'deleted again, the task at its own address');
});

test('a repeated proof takes the ids of records made with PUT, and a scenario that deletes makes its own record first', () => {
  const rd = require('../lib/retest-data'), ids = rd.translator(), put = EPS.find((e) => e.method === 'PUT' && e.path === '/projects');
  rd.learn(ids, put, '/projects', { id: 3 }, { id: 41 });
  assert.deepEqual(ids.params('/projects/{id}', { id: 3 }), { id: 41 });
  const d = require('../lib/load-scenario').draft([SPEC], EPS, 'DELETE /labels/{id}', []);
  assert.deepEqual(d.steps.map((s) => [s.method, s.path]), [['PUT', '/labels'], ['DELETE', '/labels/{{labels}}']]);
});

test('a scenario signs in with the account alone, and reads and deletes the task it has made under a project', () => {
  const { check, draft } = require('../lib/load-scenario'); let have = [], auth = '';
  for (const w of ['POST /login', 'PUT /projects/{projectID}/tasks', 'GET /tasks/{id}', 'DELETE /tasks/{id}']) { const d = draft([SPEC], EPS, w, have); have = [...have, ...d.steps]; auth = d.auth || auth; assert.deepEqual(d.notes, []); }
  assert.deepEqual(have.map((s) => `${s.method} ${s.path}`), ['POST /login', 'PUT /projects', 'PUT /projects/{{projects}}/tasks', 'GET /tasks/{{tasks}}', 'DELETE /tasks/{{tasks}}']);
  assert.deepEqual([have[0].body, auth], [{ username: '{{user}}', password: '{{password}}' }, 'Bearer {{login.token}}'], 'no made-up one-time code');
  assert.deepEqual(check({ steps: have, auth }, EPS, 1).stay, []);
  assert.deepEqual(draft([SPEC], EPS, 'DELETE /tasks/{id}', []).steps.map((s) => `${s.method} ${s.path}`), ['PUT /projects', 'PUT /projects/{{projects}}/tasks', 'DELETE /tasks/{{tasks}}'], 'a task to delete is made first');
});

test('boundary values: a made-up value blocks only itself, and only the real defect is one', async () => {
  const { items } = tech.build({ docs: [SPEC], endpoints: ['PUT /projects', 'PUT /labels'] });
  assert.deepEqual([...new Set(items.map((x) => `${x.endpoint} ${x.field}`))], ['PUT /projects title', 'PUT /projects color', 'PUT /projects due_date', 'PUT /projects password', 'PUT /projects hash', 'PUT /labels title'], 'no tests of what the application fills itself, nor of the user');
  const { results } = await require('../lib/technique-exec').runItems({ baseUrl: base, docs: [SPEC], items, headers: { Authorization: 'Bearer good' } });
  const not = (v) => results.filter((x) => x.verdict === v).map((x) => x.id);
  assert.deepEqual(not('fail'), ['BVA:put-labels:title:len-min-1'], 'a label without a title is accepted');
  assert.deepEqual(not('blocked'), ['EP:put-projects:color:valid', 'BVA:put-projects:color:len-max'], 'the specification does not say that it is a colour');
  assert.deepEqual(not('skip'), ['EP:put-projects:hash:valid', 'EP:put-projects:hash:wrong-type'], 'the hash is new every time');
  const real = await require('../lib/technique-exec').runItems({ baseUrl: base, docs: [SPEC], items: items.filter((x) => x.field === 'color'), headers: { Authorization: 'Bearer good' }, baseBody: { 'PUT /projects': { color: '336699' } } });
  assert.deepEqual(real.results.map((x) => [x.id.split(':').pop(), x.verdict]), [['valid', 'pass'], ['wrong-type', 'pass'], ['len-max', 'blocked'], ['len-max+1', 'pass']], 'a real value given by the agent is used');
});

test('an ignored field is a defect where the request has a schema of its own', async () => {
  const own = JSON.parse(JSON.stringify(SPEC)); own.definitions.NewProject = { type: 'object', required: ['title'], properties: { title: str, hash: str } };
  own.paths['/projects'].put.parameters = [takes('NewProject')];
  const { items } = tech.build({ docs: [own], endpoints: ['PUT /projects'] }), { results } = await require('../lib/technique-exec').runItems({ baseUrl: base, docs: [own], items: items.filter((x) => x.id === 'EP:put-projects:hash:valid'), headers: { Authorization: 'Bearer good' } });
  assert.deepEqual(results.map((x) => x.verdict), ['fail']); assert.match(results[0].why, /accepted "qaqaqa" but stored "h0/);
});

test('Performance suggests what the application is about first', () => {
  assert.deepEqual(load.plainReads(EPS).map((x) => x.path), ['/projects', '/tasks', '/labels', '/info', '/notifications']);
});

test('operations seen by a Quick test are told from the address of the test environment', () => {
  const d = fs.mkdtempSync(path.join(dir, 'seen-')), write = (name, doc) => fs.writeFileSync(path.join(d, name), JSON.stringify(doc));
  const seen = (url, paths) => ({ openapi: '3.0.0', info: { title: 'Observed' }, servers: [{ url }], paths: Object.fromEntries(paths.map((p) => [p, { get: { responses: { 200: { description: 'ok' } } } }])) });
  const paths = (b) => loadFolder(d, b).endpoints.map((e) => `${e.source} ${e.path}`).sort(), left = (b) => loadFolder(d, b).specs.map((s) => s.left || 0);
  write('observed-app.json', seen('http://127.0.0.1:3456', ['/api/v1/projects', '/api/v1/reports/{id}', '/api/v10/x', '/health']));
  assert.deepEqual(paths(''), ['observed-app /api/v1/projects', 'observed-app /api/v1/reports/{id}', 'observed-app /api/v10/x', 'observed-app /health'], 'no address: as they were seen');
  assert.deepEqual(paths('http://localhost:3456/api/v1'), ['observed-app /projects', 'observed-app /reports/{id}'], 'not /health, which lies outside, and not /api/v10');
  assert.deepEqual(left('http://localhost:3456/api/v1'), [2]);
  assert.deepEqual(paths('http://localhost:3456'), paths(''));
  write('board.json', SPEC);
  assert.deepEqual(paths('http://127.0.0.1:3456/api/v1').filter((x) => x.startsWith('observed')), ['observed-app /reports/{id}'], 'the specification of the team already has /projects');
  assert.deepEqual(paths('https://other.example/api/v1').filter((x) => x.startsWith('observed')), [], 'another application');
  assert.deepEqual(tech.loadDocs(d, 'http://127.0.0.1:3456/api/v1').flatMap((x) => Object.keys(x.paths)).filter((p) => p.startsWith('/reports')), ['/reports/{id}'], 'the technique engine reads the same');
});

test('Check connections reads a list with the authorization, and says what is wrong', async () => {
  const sources = require('../lib/sources'); assert.equal(sources.FILE, process.env.QA_SOURCES_FILE);
  fs.mkdirSync(sources.SPECS_DIR, { recursive: true }); fs.writeFileSync(path.join(sources.SPECS_DIR, 'board.json'), JSON.stringify(SPEC));
  const check = async (api) => { sources.save({ api: { baseUrl: base, authHeader: 'Authorization', authValue: '', ...api } }); const { ok, message, detail, text } = /** @type {any} */ ((await sources.test()).api); return `${ok ? 'ok' : 'no'}: ${message || detail || text}`; };
  assert.match(await check({ authValue: 'Bearer good' }), /^ok: Connected: GET \/projects answers 200, and the authorization is accepted\.$/);
  assert.match(await check({ authValue: 'Bearer old' }), /^no: .*GET \/projects answers 401: the authorization set here is wrong, expired or has no access\.$/);
  assert.match(await check({ baseUrl: base.replace('/api/v1', '/app'), authValue: 'Bearer good' }), /^no: .*a web page, not data\. Is the path in the address right\? The specification says \/api\/v1\.$/);
  log = []; await check({ authValue: 'Bearer good' }); assert.ok(log.every((x) => x.startsWith('GET ')) && log.length <= 6, log.join());
});

test('the tools of the agents: a wrong method is answered with what the address has, a concrete path works, calls are numbered on', async () => {
  const mcp = require('../lib/mcp-client'), calls = path.join(dir, 'calls.jsonl');
  fs.mkdirSync(path.join(dir, 'specs2'), { recursive: true }); fs.writeFileSync(path.join(dir, 'specs2', 'board.json'), JSON.stringify(SPEC));
  const own = path.join(dir, 'sources2.json'); fs.writeFileSync(own, JSON.stringify({ api: { baseUrl: base, authHeader: 'Authorization', authValue: 'Bearer good' } }));
  const open = () => mcp.connectAll({ qa: { command: process.execPath, args: [path.join(__dirname, '..', 'mcp', 'api-server.js')] } }, { cwd: dir, env: { QA_DATA_DIR: dir, QA_SOURCES_FILE: own, QA_SPECS_DIR: path.join(dir, 'specs2'), QA_CALL_LOG: calls } });
  let s = await open();
  const ask = async (a) => (await s.clients[0].call('general_call_endpoint', a)).text;
  try {
    const wrong = await ask({ name: 'post_projects', body: { title: 'A' } });
    assert.match(wrong, /Unknown endpoint post_projects\. This address has: get_projects \(GET \/projects\); put_projects \(PUT \/projects\)\./);
    assert.match(await ask({ method: 'POST', path: '/projects' }), /This address has: get_projects .*put_projects/);
    assert.match(await ask({ method: 'PATCH', path: '/tasks/5' }), /This address has: get_tasks_id .*post_tasks_id .*delete_tasks_id/);
    assert.deepEqual(log, [], 'nothing was sent');
    const made = JSON.parse(await ask({ method: 'put', path: '/projects', body: { title: 'A' } }));
    assert.equal(made._call, 'c1'); assert.equal(made.status, 201);
    assert.match(await ask({ name: 'get_projects_id' }), /\[c2\] Missing path parameter "id" of \/projects\/\{id\}\. Send it in path_params, such as \{"id": "3"\}/);
    // The path as the documentation, the browser or a log shows it, with the value in it.
    for (const p of ['/projects/1', '/projects/1/', '/api/v1/projects/1', '/projects/1?x=2']) assert.equal(JSON.parse(await ask({ method: 'GET', path: p })).body.title, 'A', p);
    assert.equal(JSON.parse(await ask({ method: 'GET', path: '/projects/{id}', path_params: { id: 1 } })).body.id, 1);
    log = []; await ask({ method: 'POST', path: '/tasks/bulk', body: { title: 'x' } }); await ask({ method: 'POST', path: '/tasks/9', body: { title: 'x' } });
    assert.deepEqual(log, ['POST /tasks/bulk', 'POST /tasks/9'], 'the fixed path before the one with a parameter');
  } finally { s.close(); }
  // The correction turn of a run starts the server again: [c1] in the report still means one call.
  s = await open();
  try { assert.equal(JSON.parse(await ask({ name: 'get_projects' }))._call, 'c10'); } finally { s.close(); }
  const refs = fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l).ref);
  assert.deepEqual(refs, ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10']);
});
