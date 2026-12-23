// Tabela tras (lib/router.js) i zasada „w chmurze domyślnie zabronione” (lib/hosted.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRouter } = require('../lib/router');

const APP = path.resolve(__dirname, '..');

function fakeRes() {
  const r = { status: 0, body: null, headersSent: false, ended: false, end() { this.ended = true; } };
  return r;
}
const json = (res, status, body) => { res.status = status; res.body = body; res.headersSent = true; };
const call = async (router, method, p, extra = {}) => {
  const res = fakeRes();
  const handled = await router.dispatch({ method, headers: {} }, res, { p, url: new URL('http://x' + p), json, hosted: false, ...extra });
  return { handled, ...res };
};

test('router: parameters, the longest prefix, 404 and the wrong method inside an area, errors as status codes', async () => {
  const r = createRouter();
  r.area('/api/x', { hosted: true })
    .get('/api/x/:id(hex12)', async (req, res, { params }) => json(res, 200, { id: params.id }))
    .post(/^\/api\/x\/([a-f0-9]{12})\/go$/, async (req, res, { m }) => json(res, 202, { id: m[1] }))
    .get('/api/x/boom', async () => { throw Object.assign(new Error('nope'), { code: 409 }); })
    .get('/api/x/crash', async () => { throw Object.assign(new Error('fs'), { code: 'ENOENT' }); });
  r.area('/api/x/hook', {}).all('/api/x/hook/:name', async (req, res, { params }) => json(res, 200, { hook: params.name }));

  assert.deepEqual((await call(r, 'GET', '/api/x/0123456789ab')).body, { id: '0123456789ab' });
  assert.equal((await call(r, 'GET', '/api/x/0123456789ZZ')).status, 404, 'parameter type is enforced');
  assert.equal((await call(r, 'POST', '/api/x/0123456789ab/go')).status, 202);
  assert.equal((await call(r, 'DELETE', '/api/x/0123456789ab')).status, 404, 'a wrong method is not found, as before');
  assert.deepEqual((await call(r, 'PUT', '/api/x/hook/gh')).body, { hook: 'gh' }, 'the longer prefix wins');
  const boom = await call(r, 'GET', '/api/x/boom');
  assert.deepEqual([boom.status, boom.body.error], [409, 'nope']);
  assert.equal((await call(r, 'GET', '/api/x/crash')).status, 500, 'a non-HTTP error code becomes 500');
  assert.equal((await call(r, 'GET', '/api/other')).handled, false, 'paths outside every area go on to the old chain');
  assert.equal((await call(r, 'GET', '/api/xy')).handled, false, 'a prefix matches whole segments only');
});

test('router: a shared entry check, and an area without hosted:true answers 403 in the cloud', async () => {
  const r = createRouter();
  r.area('/api/a', { before: (req, res, ctx) => { if (ctx.p.endsWith('/open')) return false; json(res, 401, { error: 'token' }); return true; } })
    .get('/api/a/open', async (req, res) => json(res, 200, {}))
    .get('/api/a/closed', async (req, res) => json(res, 200, {}));
  assert.equal((await call(r, 'GET', '/api/a/open')).status, 200);
  assert.equal((await call(r, 'GET', '/api/a/closed')).status, 401);
  assert.equal((await call(r, 'GET', '/api/a/open', { hosted: true })).status, 403);
});

test('every /api area in server.js is a conscious cloud decision (allowed or denied, never both)', () => {
  const hosted = require('../lib/hosted');
  const src = fs.readFileSync(path.join(APP, 'server.js'), 'utf8');
  const areas = new Set([...src.matchAll(/'\/api\/([a-z0-9-]+)|\\\/api\\\/([a-z0-9-]+)/g)].map((m) => m[1] || m[2]));
  assert.ok(areas.size > 20, 'found the areas');
  for (const a of areas) {
    const allowed = hosted.HOSTED_AREAS.has(a), denied = hosted.HOSTED_DENIED_AREAS.has(a);
    assert.ok(allowed !== denied, `/api/${a} must be in exactly one of HOSTED_AREAS / HOSTED_DENIED_AREAS (lib/hosted.js)`);
  }
});

test('in the cloud an unknown /api area is refused, a known one passes, static pages pass, router areas decide themselves', () => {
  const env = { ...process.env };
  process.env.QA_HOSTED = '1';
  delete require.cache[require.resolve('../lib/hosted')];
  try {
    const { blocked } = require('../lib/hosted');
    assert.equal(blocked('GET', '/api/brand-new-feature'), true);
    assert.equal(blocked('GET', '/api/runs'), false);
    assert.equal(blocked('GET', '/api/llm'), false);
    for (const p of ['/api/llm/login', '/api/llm/detect', '/api/tools/rescan', '/api/admin/restart', '/api/suite/run', '/api/autotests', '/api/v1/runs', '/api/integration', '/api']) assert.equal(blocked('POST', p), true, p);
    assert.equal(blocked('GET', '/index.html'), false);
    const r = createRouter(); r.area('/api/new-area', {});
    assert.equal(blocked('GET', '/api/new-area/x', r), false, 'the router answers 403 itself (no hosted:true)');
  } finally {
    process.env = env;
    delete require.cache[require.resolve('../lib/hosted')];
  }
});

test('the CI/CD area moved to routes/ci.js with every route it had', () => {
  const r = createRouter();
  require('../routes/ci').register(r, {});
  const have = r.list().map((x) => `${x.method} ${x.pattern}`);
  const want = [
    'GET /api/ci/script', 'POST /api/ci/review', 'POST /api/ci/mcp', 'POST /api/ci/ai-tests', 'POST /api/ci/push', 'GET /api/demo', 'POST /api/demo/start', 'POST /api/demo/stop', 'POST /api/demo/review', 'POST /api/demo/sample', 'DELETE /api/demo/sample',
    'GET /api/cicd', 'PUT /api/cicd/push/rules', 'POST /api/cicd/push/secret', 'POST /api/cicd/push/notify-test', 'POST /api/cicd/push/run', 'POST /api/cicd/push/reference', 'POST /api/cicd/tokens', 'GET /api/cicd/workflow',
    'GET /api/cicd/settings', 'GET /api/cicd/ai-workflow', 'PUT /api/cicd/settings', 'GET /api/cicd/feedback', 'PUT /api/cicd/publish', 'POST /api/cicd/publish/test', 'POST /api/cicd/publish', 'POST /api/cicd/review',
  ];
  for (const w of want) assert.ok(have.includes(w), w);
  assert.equal(have.length, 43, 'route count: 13 in /api/ci, 6 in /api/demo, 24 in /api/cicd (update when routes are added)');
  for (const x of r.list()) assert.equal(x.hosted, true, `${x.pattern} is available in the cloud, as before`);
});

test('site access in the cloud: the state of a site can be read, a browser window cannot be opened there', async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ui-acc-'));
  try {
    const r = createRouter();
    require('../routes/ui-access').register(r, { dataDir: dir, hosted: true });
    for (const p of ['/api/ui-access/open', '/api/ui-access/save']) {
      const a = await call(r, 'POST', p, { hosted: true });
      assert.equal(a.status, 409, p);
      assert.match(a.body.error, /access header/);
    }
    assert.equal(require('../lib/ui-access').view(dir, 'https://shop.example.com/', { hosted: true }).hosted, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
