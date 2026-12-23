// Service map: services, their kind, screens, endpoints, vocabulary and dependencies, read from code without a model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sm = require('../lib/service-map');

function shop() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sm-'));
  const w = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  w('docker-compose.yml', 'services:\n  web:\n    build: ./web\n    depends_on:\n      - orders\n  orders:\n    build: ./orders\n    depends_on: [billing]\n  billing:\n    build: ./billing\n');
  w('web/package.json', JSON.stringify({ name: 'web', dependencies: { react: '18', next: '14' } }));
  w('web/src/pages/index.tsx', 'export default () => null');
  w('web/src/pages/checkout.tsx', 'export default () => null');
  w('web/src/pages/orders/[id].tsx', 'export default () => null');
  w('web/src/api/orders.ts', "export const list = () => fetch('/api/orders');\nexport const cancel = (id) => axios.post(`/api/orders/${id}/cancel`);\n");
  w('web/src/pages/orders.test.tsx', "fetch('/api/should-not-count')");
  w('orders/package.json', JSON.stringify({ name: 'orders-service', description: 'Order lifecycle', dependencies: { express: '4' } }));
  w('orders/src/routes/orders.js', "router.get('/api/orders', list);\nrouter.post('/api/orders/:id/cancel', cancel);\nconst r = await axios.post(process.env.BILLING_SERVICE_URL + '/charges', body);\n");
  w('orders/src/models/order.ts', "export class Order { id: string }\nexport enum OrderStatus { NEW = 'NEW', PAID = 'PAID', CANCELLED = 'CANCELLED' }\n");
  w('billing/requirements.txt', 'fastapi\n');
  w('billing/app/main.py', '@app.post("/charges")\ndef charge(): pass\n\nclass ChargeState(str, Enum):\n    PENDING = "pending"\n    SETTLED = "settled"\n');
  return root;
}

test('a monorepo becomes one service per package, each with its kind, screens, endpoints and statuses', () => {
  const m = sm.build({ repos: [{ name: 'shop', path: shop() }] });
  const by = Object.fromEntries(m.services.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(by).sort(), ['shop/billing', 'shop/orders', 'shop/web']);
  assert.equal(by['shop/web'].kind, 'ui'); assert.equal(by['shop/orders'].kind, 'api'); assert.equal(by['shop/billing'].kind, 'api');
  assert.deepEqual(by['shop/web'].uiRoutes.map((r) => r.path).sort(), ['/', '/checkout', '/orders/[id]']);
  assert.deepEqual(by['shop/orders'].endpoints.map((e) => `${e.method} ${e.path}`), ['GET /api/orders', 'POST /api/orders/:id/cancel']);
  assert.deepEqual(by['shop/orders'].enums[0], { name: 'OrderStatus', values: ['NEW', 'PAID', 'CANCELLED'], ref: 'orders/src/models/order.ts:2' });
  assert.deepEqual(by['shop/billing'].enums[0].values, ['PENDING', 'SETTLED']);
  assert.ok(by['shop/orders'].entities.some((e) => e.name === 'Order'));
  assert.ok(!by['shop/web'].calls.some((c) => /should-not-count/.test(c.target)), 'test files are not read');
});

test('dependencies come from compose, configuration and real calls, each with evidence', () => {
  const m = sm.build({ repos: [{ name: 'shop', path: shop() }] });
  const has = (from, to, via) => m.edges.find((e) => e.from === from && e.to === to && e.via === via);
  assert.ok(has('shop/web', 'shop/orders', 'compose'));
  assert.ok(has('shop/orders', 'shop/billing', 'compose'));
  assert.ok(has('shop/orders', 'shop/billing', 'config'));
  const http = has('shop/web', 'shop/orders', 'http');
  assert.ok(http, 'the UI calls a path the orders service serves'); assert.match(http.refs[0], /web\/src\/api\/orders\.ts:1/);
  assert.ok(!m.edges.some((e) => e.from === 'shop/billing'), 'billing calls nobody');
  const md = sm.renderMarkdown(m);
  assert.match(md, /\*\*shop\/web\*\* → \*\*shop\/orders\*\* \(http\)/); assert.match(md, /`OrderStatus`: `NEW`, `PAID`, `CANCELLED`/);
  assert.deepEqual(sm.briefLines(m), ['shop/billing (API, 1 endpoints)', 'shop/orders (API, 2 endpoints) → uses shop/billing', 'shop/web (UI, 3 screens) → uses shop/orders']);
});

test('an imported API that a repository serves is recognised as that service', () => {
  const m = sm.build({ repos: [{ name: 'shop', path: shop() }], api: { title: 'Shop API', endpoints: [{ method: 'GET', path: '/api/orders' }, { method: 'POST', path: '/api/orders/{id}/cancel' }] } });
  assert.equal(m.services.find((s) => s.name === 'api').sameAs, 'shop/orders');
});

test('no dependency is invented: separate repositories with nothing in common stay unrelated', () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sm-a-')); fs.writeFileSync(path.join(a, 'server.js'), "app.get('/a', h)");
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sm-b-')); fs.writeFileSync(path.join(b, 'server.js'), "app.get('/b', h)");
  const m = sm.build({ repos: [{ name: 'alpha', path: a }, { name: 'beta', path: b }] });
  assert.equal(m.services.length, 2); assert.equal(m.edges.length, 0);
  assert.match(sm.renderMarkdown(m), /No dependency between the services was found/);
});

test('helpers: paths compare without their parameters, names lose their service suffix, enums of several languages', () => {
  assert.equal(sm.normPath('/orders/:id/cancel'), sm.normPath('/orders/{orderId}/cancel'));
  assert.equal(sm.normPath('https://x/api/orders/${id}?a=1'), '/api/orders/*');
  assert.equal(sm.core('orders-service'), 'orders'); assert.equal(sm.core('billing_svc'), 'billing');
  assert.deepEqual(sm.enums("type Role = 'admin' | 'clerk'").map((e) => e.values), [['admin', 'clerk']]);
  assert.deepEqual(sm.enums('public enum Tier { GOLD("g"), SILVER("s"); private String c; }').map((e) => e.values), [['GOLD', 'SILVER']]);
  assert.equal(sm.fileRoute('src/app/(shop)/cart/page.tsx'), '/cart');
  assert.equal(sm.serviceOf('Billing refuses a charge twice', { services: [{ name: 'shop/billing' }, { name: 'shop/orders' }] }), 'shop/billing');
  assert.equal(sm.serviceOf('orders and billing', { services: [{ name: 'shop/billing' }, { name: 'shop/orders' }] }), null);
});

test('Laravel routes keep their group prefixes and constants; an Angular service address is filled in from its fields', () => {
  const php = "<?php\ndefine('ID_PARAM', '/{id}');\nRoute::get('/status', fn () => 1);\nRoute::controller(B::class)->prefix('brands')->group(function () {\n  Route::middleware('x')->group(function () {\n    Route::get('', 'index');\n    Route::get(ID_PARAM, 'show');\n  });\n  Route::match(['QUERY'], '/search', 'search');\n  Route::options('', $o);\n});\nRoute::post('/after', 'x');\nRoute::apiResource('tags', T::class);\n";
  assert.deepEqual(sm.laravelRoutes(php, '/api').map((e) => `${e.method} ${e.path}`), ['GET /api/status', 'GET /api/brands', 'GET /api/brands/{id}', 'QUERY /api/brands/search', 'POST /api/after', 'GET /api/tags', 'POST /api/tags', 'GET /api/tags/{id}', 'PUT /api/tags/{id}', 'DELETE /api/tags/{id}']);
  const ts = "export class P {\n  private readonly apiURL = `${environment.apiUrl}/products`;\n  one(id) { return this.httpClient.get<Product>(`${this.apiURL}/${id}`); }\n  all() { return this.query<Page<Product>>(this.apiURL, {}); }\n}";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sm-ng-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@angular/core': '17' } }));
  fs.mkdirSync(path.join(root, 'src')); fs.writeFileSync(path.join(root, 'src', 'product.service.ts'), ts);
  const svc = sm.build({ repos: [{ name: 'ui', path: root }] }).services[0];
  assert.deepEqual(svc.calls.map((c) => c.path).sort(), ['/products', '/products/*']);
});

test('the same values under two names in services that talk to each other are spelled out as one concept', () => {
  const ui = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sm-u-')), api = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sm-p-'));
  fs.writeFileSync(path.join(ui, 'package.json'), JSON.stringify({ dependencies: { react: '18' } }));
  fs.writeFileSync(path.join(ui, 'orders.ts'), "export enum OrderState { NEW = 'NEW', SHIPPED = 'SHIPPED', DONE = 'DONE' }\nfetch('/invoices/7')\n");
  fs.writeFileSync(path.join(api, 'server.js'), "app.get('/invoices/:id', h)\nconst InvoiceStatus = z.enum(['NEW', 'SHIPPED', 'DONE'])\n");
  const m = sm.build({ repos: [{ name: 'shop-ui', path: ui }, { name: 'billing', path: api }] });
  assert.equal(m.sameValues.length, 1);
  assert.match(sm.renderMarkdown(m), /`OrderState` in shop-ui = `InvoiceStatus` in billing/);
  assert.ok(sm.briefLines(m).includes('same concept, two names: OrderState in shop-ui = InvoiceStatus in billing'));
});

test('change impact: the changed service, what its changed files define, and who depends on it', () => {
  const m = sm.build({ repos: [{ name: 'shop', path: shop() }] });
  const im = sm.impact(['billing/app/main.py'], m, { repo: 'shop' });
  assert.deepEqual(im.services.map((s) => s.name), ['shop/billing']);
  assert.deepEqual(im.services[0].endpoints, ['POST /charges']);
  assert.deepEqual(im.dependents.map((d) => [d.name, d.through, d.depth]), [['shop/orders', 'shop/billing', 1], ['shop/web', 'shop/orders', 2]]);
  const ui = sm.impact(['web/src/pages/checkout.tsx', 'README.md'], m);
  assert.deepEqual(ui.services[0].screens, ['/checkout']); assert.deepEqual(ui.dependents, []); assert.deepEqual(ui.unmapped, ['README.md']);
  const md = sm.impactMarkdown(im);
  assert.match(md, /\*\*shop\/billing\*\* \(API\): 1 file/); assert.match(md, /\*\*shop\/web\*\* \(UI\) calls shop\/orders .*\(indirectly\)/);
  assert.equal(sm.impactMarkdown(sm.impact(['x.js'], { services: [] })), '');
  assert.ok(sm.impact(['orders/package.json'], m).broad, 'a build file of a service touches all of it');
  assert.deepEqual(sm.impact(['billing/app/main.py'], m, { repo: 'other' }).unmapped, ['billing/app/main.py']);
});

const repoOf = (files) => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sm-')); for (const [rel, text] of Object.entries(files)) { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); } return root; };
const eps = (s) => s.endpoints.map((e) => e.method + ' ' + e.path).sort();

test('Django: include() prefixes, typed and named parameters, routers; the admin and the includes themselves are no endpoints', () => {
  const root = repoOf({
    'requirements.txt': 'django\n',
    'site/urls.py': "from django.urls import path, include\nurlpatterns = [\n  path('admin/', admin.site.urls),\n  path('api/', include('orders.urls')),\n]\n",
    'orders/urls.py': "from django.urls import path, re_path\nrouter = routers.DefaultRouter()\nrouter.register(r'items', ItemViewSet)\nurlpatterns = [\n  path('orders/<int:pk>/', view),\n  re_path(r'^orders/(?P<ref>[a-z]{2}(\\d+))/cancel/$', cancel, name='cancel'),\n  path('v2/', include('orders.v2.urls')),\n]\n",
    'orders/v2/urls.py': "from django.urls import path\nurlpatterns = [path('orders/', view)]\n",
  });
  const [s] = sm.build({ repos: [{ name: 'app', path: root }] }).services;
  assert.deepEqual(eps(s), ['ANY /api/items', 'ANY /api/items/{id}', 'ANY /api/orders/{pk}', 'ANY /api/orders/{ref}/cancel', 'ANY /api/v2/orders'].sort());
});

test('a plain Node server that compares the method and the path itself', () => {
  const root = repoOf({ 'package.json': '{"name":"n"}', 'server.js': "if (req.method === 'GET' && p === '/api/orders') return a();\nif (req.method === 'POST' && (p === '/api/login' || p === '/api/register')) return b();\nif (req.method === 'GET' && (m = p.match(/^\\/api\\/orders\\/([^/]+)$/))) return c();\nif (p === '/not-a-route-without-method') d();\n" });
  const [s] = sm.build({ repos: [{ name: 'n', path: root }] }).services;
  assert.equal(s.kind, 'api');
  assert.deepEqual(eps(s), ['GET /api/orders', 'GET /api/orders/{id}', 'POST /api/login', 'POST /api/register']);
});

test('an application in the root is not lost when the repository also has two packages; a root with only scripts is not one', () => {
  const files = { 'requirements.txt': 'fastapi\n', 'app/main.py': '@app.get("/health")\ndef h(): pass\n', 'frontend/package.json': '{"dependencies":{"react":"18"}}', 'frontend/src/a.js': '', 'docs/package.json': '{}', 'docs/x.js': '' };
  const names = (root) => sm.build({ repos: [{ name: 'app', path: root }] }).services.map((s) => s.name).sort();
  assert.deepEqual(names(repoOf(files)), ['app', 'app/docs', 'app/frontend']);
  assert.deepEqual(names(repoOf({ ...files, 'app/main.py': 'print(1)\n' })), ['app/docs', 'app/frontend']);
});

test('routes of Flask-AppBuilder classes, and Express routes whose path goes through a function', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sm-'));
  const w = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  w('py/requirements.txt', 'flask\n');
  w('py/app/charts.py', 'class ChartApi(BaseSupersetModelRestApi):\n    resource_name = "chart"\n\n    @expose("/<int:pk>/data/", methods=("GET", "POST"))\n    def data(self, pk): pass\n\n    @expose("/", methods=["DELETE"])\n    def drop(self): pass\n\nclass ExploreView(BaseView):\n    route_base = "/explore"\n\n    @expose("/")\n    def root(self): pass\n\nclass Welcome(BaseView):\n    @expose("/hello")\n    def hi(self): pass\n');
  w('js/package.json', JSON.stringify({ name: 'js', dependencies: { express: '4' } }));
  w('js/src/routes.js', "router.get(wrapPath('/users/:id'), show);\nrouter.post(paths.wrap('/users'), auth, add);\nrouter.get(cache.get('/not-a-route'));\n");
  const by = Object.fromEntries(sm.build({ repos: [{ name: 'r', path: root }] }).services.map((s) => [s.name, s.endpoints.map((e) => e.method + ' ' + e.path).sort()]));
  assert.deepEqual(by['r/py'], ['DELETE /api/v1/chart', 'GET /api/v1/chart/{pk}/data', 'GET /explore', 'GET /welcome/hello', 'POST /api/v1/chart/{pk}/data']);
  assert.deepEqual(by['r/js'], ['GET /users/:id', 'POST /users']);
  fs.rmSync(root, { recursive: true, force: true });
});
