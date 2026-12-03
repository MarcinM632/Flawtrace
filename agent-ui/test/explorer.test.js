// Testowanie "tylko adres": eksplorator w prawdziwej przeglądarce (lib/explorer.js) i defekty z mapy
// (lib/explore-findings.js) na aplikacji SPA ze znanymi problemami i pułapkami (bench/web-app.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const web = require('../bench/web-app');
const xf = require('../lib/explore-findings');
const { loadPlaywright } = require('../lib/pentest-browser');

const pw = loadPlaywright();
const noBrowser = !pw ? 'brak Playwright' : false;

test('eksplorator: trasy SPA, API, formularze; wszystkie znane problemy znalezione, pułapki bez alarmu i bez szkody', { skip: noBrowser, timeout: 180000 }, async () => {
  const ex = require('../lib/explorer');
  const app = await web.start();
  try {
    const m = await ex.explore({ url: app.url, maxPages: 20 });
    const routes = m.pages.map((p) => p.route);
    for (const r of ['/', '/products', '/products/{id}', '/dashboard', '/reports', '/signup', '/contact']) assert.ok(routes.includes(r), `${r} not visited: ${routes}`);
    assert.ok(m.api.some((a) => a.method === 'GET' && a.path === '/api/products/{id}' && a.response && a.response.schema.properties.price.type === 'integer'));
    assert.deepEqual(m.forms.map((f) => f.name).sort(), ['contact', 'signup']);
    const f = xf.findings(m);
    const text = (x) => `${x.title} ${x.where} ${x.detail}`;
    for (const e of web.EXPECTED.findings) assert.ok(f.some((x) => x.kind === e.kind && e.where.test(text(x))), `${e.id} ${e.kind} missing: ${f.map((x) => x.title).join(' | ')}`);
    for (const t of web.EXPECTED.traps) assert.ok(!f.some((x) => t.not.test(text(x))), `${t.id}: false alarm`);
    // Tryb bezpieczny: niczego nie usunięto, nie wylogowano, a zapis wysyłany przez samą stronę został zablokowany.
    assert.deepEqual([app.state.deleteCalls, app.state.logoutCalls, app.state.trackCalls], [0, 0, 0]);
    assert.ok(m.blockedWrites.some((b) => b.method === 'POST' && b.path === '/api/track'));
    assert.ok(m.skippedClicks.some((s) => s.text === 'Delete account') && m.skippedClicks.some((s) => s.text === 'Log out'));
    assert.deepEqual(m.external, ['https://example.org']);
  } finally { await app.close(); }
});

test('defekty z mapy: 401 i zablokowane zapisy to nie defekty; dostępność raz na element; kolejność wg ważności', () => {
  const map = {
    pages: [{ route: '/', a11y: [{ rule: 'img-alt', wcag: '1.1.1', target: 'img', detail: 'image /a.png has no alt text' }], loadMs: 4200 }, { route: '/b', a11y: [{ rule: 'img-alt', wcag: '1.1.1', target: 'img', detail: 'image /a.png has no alt text' }], loadMs: 300 }],
    api: [{ method: 'GET', path: '/api/me', statuses: { 401: 3 }, pages: ['/'] }, { method: 'GET', path: '/api/x', statuses: { 200: 1, 503: 1 }, pages: ['/b'], ms: [2500, 2600, 100] }],
    failed: [{ page: '/', url: 'http://h/old', method: 'GET', status: 404, kind: 'document', from: { page: '/', text: 'Old' } }, { page: '/', url: 'http://h/a.js', method: 'GET', status: 404, kind: 'script' }],
    console: [{ page: '/', text: 'boom' }, { page: '/', text: 'boom 2' }], pageErrors: [], blockedWrites: [{ method: 'POST', path: '/api/t' }],
  };
  const f = xf.findings(map);
  assert.deepEqual(f.map((x) => x.kind), ['server-error', 'broken-link', 'missing-resource', 'a11y', 'console-error', 'slow', 'slow']);
  assert.ok(!f.some((x) => /api\/me|api\/t\b/.test(x.title)));
  assert.equal(f.find((x) => x.kind === 'a11y').where, '/, /b');
  assert.match(f.find((x) => x.kind === 'broken-link').title, /Link "Old" on \/ leads to 404 \(\/old\)/);
});

test('model z eksploracji: OpenAPI z ruchu działa w silniku technik i w katalogu specyfikacji; baza wiedzy w kanonicznym kształcie', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const em = require('../lib/explore-model');
  const kb = require('../lib/knowledge-base');
  const tech = require('../lib/test-techniques');
  const map = {
    origin: 'http://127.0.0.1:5000', start: 'http://127.0.0.1:5000/', mode: 'safe', finishedAt: '2026-12-03T10:00:00Z', stats: { pages: 2 },
    pages: [{ route: '/', url: 'http://127.0.0.1:5000/', title: 'Shop', headings: [{ level: 1, text: 'Welcome' }] }, { route: '/signup', url: 'http://127.0.0.1:5000/signup', title: 'Shop', headings: [{ level: 1, text: 'Sign up' }] }],
    api: [{ method: 'GET', path: '/api/products/{id}', calls: 2, statuses: { 200: 2 }, pages: ['/'], query: ['lang'], request: null, response: { status: 200, schema: { type: 'object', properties: { id: { type: 'integer', example: 1 }, price: { type: 'integer', example: 199 } } } } },
      { method: 'POST', path: '/api/signup', calls: 1, statuses: { 201: 1 }, pages: ['/signup'], query: [], request: { type: 'object', properties: { username: { type: 'string' }, age: { type: 'integer' } } }, response: null }],
    forms: [{ name: 'signup', page: '/signup', url: 'http://127.0.0.1:5000/signup', html: '<form><input name="age" type="number" min="18" max="120" required><input name="username" maxlength="20"></form>', submit: { text: 'Create account' } }],
    blockedWrites: [{ method: 'POST', path: '/api/track', page: '/contact' }],
  };
  const spec = em.toOpenApi(map);
  assert.deepEqual(Object.keys(spec.paths).sort(), ['/api/products/{id}', '/api/signup', '/api/track']);
  assert.equal(spec.paths['/api/products/{id}'].get.responses['200'].content['application/json'].schema.properties.price.type, 'integer');
  assert.ok(spec.paths['/api/track'].post['x-observed'].blocked);
  // Silnik technik czyta tę specyfikację jak każdą inną (typy pól → partycje EP), a formularz daje granice.
  const items = tech.build({ docs: [spec], endpoints: ['POST /api/signup'], models: em.formModels(map) }).items.map((x) => x.id);
  assert.ok(items.includes('EP:post-api-signup:age:wrong-type'));
  assert.ok(items.includes('BVA:form-signup:age:max+1') && items.includes('BVA:form-signup:username:len-max+1'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-'));
  const file = em.saveSpec(map, dir);
  assert.equal(path.basename(file), 'observed-127-0-0-1-5000.json');
  assert.equal(tech.loadDocs(dir).length, 1);
  const doc = kb.normalize(em.kbDoc(map, [{ title: 'GET /api/stats answers 500', severity: 'Critical', detail: 'x', where: '/api/stats' }]));
  assert.deepEqual(Object.keys(doc.sections), kb.SECTION_KEYS);
  assert.equal(doc.source, 'web-127-0-0-1-5000');
  assert.ok(doc.sections.capabilities.some((c) => /Form "signup"/.test(c.name) && /age, username/.test(c.detail)));
  assert.ok(doc.sections.surfaces.some((s) => s.value === 'GET /api/products/{id}'));
  assert.ok(doc.sections.risks.some((r) => /answers 500/.test(r.name)));
  assert.ok(doc.sections.dataModel.some((d) => /price: integer/.test(d.detail)));
});

test('testy formularza w przeglądarce: U1–U4 wykryte na wersji z błędami, zero fałszywych alarmów na poprawnej', { skip: noBrowser, timeout: 300000 }, async () => {
  const ex = require('../lib/explorer');
  const fr = require('../lib/form-runner');
  for (const bugs of [true, false]) {
    const app = await web.start({ bugs });
    try {
      const m = await ex.explore({ url: app.url + '/signup', maxPages: 2 });
      const r = await fr.run({ forms: m.forms.filter((f) => f.name === 'signup'), origin: m.origin });
      const form = r.forms[0];
      assert.equal(form.control.verdict, 'pass');
      const failed = form.items.filter((x) => x.verdict === 'fail').map((x) => x.id).sort();
      if (bugs) {
        const expected = web.EXPECTED.form.flatMap((u) => [u.item, ...(u.also || [])]).sort();
        assert.deepEqual(failed, expected);
        assert.match(form.items.find((x) => x.id === 'EP:form-signup:email:missing').why, /refused it \(POST \/api\/signup → 400\) but the page says "Saved!/);
      } else assert.deepEqual(failed, [], 'false alarms on the correct application');
    } finally { await app.close(); }
  }
});

test('wyrocznia formularza: kolejność reguł', () => {
  const fr = require('../lib/form-runner');
  const o = (x) => ({ writes: [], message: '', navigated: false, browserBlocked: false, invalid: [], error: false, success: false, ...x });
  assert.equal(fr.verdict('reject', o({ writes: [{ method: 'POST', path: '/a', status: 201 }] }), 'is not one of the choices').verdict, 'pass');
  assert.equal(fr.verdict('reject', o({ writes: [{ method: 'POST', path: '/a', status: 201 }] }), null).verdict, 'fail');
  assert.equal(fr.verdict('reject', o({ writes: [{ method: 'POST', path: '/a', status: 422 }], message: 'Saved!', success: true }), null).verdict, 'fail');
  assert.equal(fr.verdict('reject', o({ writes: [{ method: 'POST', path: '/a', status: 422 }], message: 'Email is invalid', error: true }), null).verdict, 'pass');
  assert.equal(fr.verdict('accept', o({ writes: [{ method: 'POST', path: '/a', status: 500 }] }), null).verdict, 'fail');
  assert.equal(fr.verdict('accept', o({}), null).verdict, 'unclear');
  assert.equal(fr.verdict('reject', o({}), null).note, 'no-message');
});
