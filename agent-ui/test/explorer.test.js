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
    // T5: zapis zablokowany przez nas (i odrzucony przez to fetch strony) nie może wrócić jako defekt aplikacji.
    assert.deepEqual(f.filter((x) => /\/contact/.test(text(x)) && x.kind !== 'a11y').map((x) => x.title), []);
    // Tryb bezpieczny: niczego nie usunięto, nie wylogowano, a zapis wysyłany przez samą stronę został zablokowany.
    assert.deepEqual([app.state.deleteCalls, app.state.logoutCalls, app.state.trackCalls], [0, 0, 0]);
    assert.ok(m.blockedWrites.some((b) => b.method === 'POST' && b.path === '/api/track'));
    assert.ok(m.skippedClicks.some((s) => s.text === 'Delete account') && m.skippedClicks.some((s) => s.text === 'Log out'));
    assert.deepEqual(m.external, ['https://example.org']);
  } finally { await app.close(); }
});

test('eksplorator: okno powitalne nad stroną nie zatrzymuje zwiedzania (zamyka je i dociera do tras tylko-po-kliknięciu)', { skip: noBrowser, timeout: 120000 }, async () => {
  const ex = require('../lib/explorer');
  const app = await web.start({ overlay: true });
  try {
    const m = await ex.explore({ url: app.url, maxPages: 15 });
    const routes = m.pages.map((p) => p.route);
    // /reports jest osiągalny TYLKO przez kliknięcie przycisku w menu; okno powitalne zasłaniałoby je, gdyby nie zamknięcie.
    assert.ok(routes.includes('/reports'), `okno powitalne zatrzymało zwiedzanie, /reports nieosiągnięty: ${routes}`);
    assert.ok(routes.includes('/products') && routes.includes('/dashboard'), `brak tras: ${routes}`);
    // Zamknięcie okna to nie szkoda: nic nie usunięto ani nie wylogowano.
    assert.deepEqual([app.state.deleteCalls, app.state.logoutCalls], [0, 0]);
  } finally { await app.close(); }
});

test('eksplorator: trasy odsłonięte dopiero po kliknięciu menu (nawigacja SPA bez linków na starcie) są odwiedzane', { skip: noBrowser, timeout: 120000 }, async () => {
  const ex = require('../lib/explorer');
  const app = await web.start({ hiddenNav: true });
  try {
    const m = await ex.explore({ url: app.url, maxPages: 15 });
    const routes = m.pages.map((p) => p.route);
    // Na starcie menu jest ukryte (jak hamburger w Angular/React); przycisk „Menu” ma type="submit" poza formularzem,
    // jak przyciski Material. Linki do tras pojawiają się w DOM dopiero po jego kliknięciu.
    assert.ok(routes.includes('/products') && routes.includes('/dashboard') && routes.includes('/contact'), `trasy zza menu nieodwiedzone: ${routes}`);
    assert.deepEqual([app.state.deleteCalls, app.state.logoutCalls], [0, 0]);
  } finally { await app.close(); }
});

test('an app like the real ones: background polling is no slow page, Log in inside a menu, items of a menu, a folded field, a CAPTCHA', { skip: noBrowser, timeout: 120000 }, async () => {
  const app = await web.start({ live: true });
  try {
    const m = await require('../lib/explorer').explore({ url: app.url, maxPages: 12, login: { username: 'ann@example.com', password: 'pw-ann' }, site: { headers: {} } });
    const routes = m.pages.map((p) => p.route);
    assert.equal(m.login.ok, true, m.notes.join(' ')); assert.ok(routes.includes('/orders'), `the item of the account menu: ${routes}`);
    assert.ok(!routes.includes('/closed'), 'Close account is never clicked');
    assert.deepEqual(m.pages.filter((p) => !(p.loadMs < 3000)).map((p) => [p.route, p.loadMs]), []);
    assert.ok(!m.pages.some((p) => p.a11y.some((a) => /folded/.test(a.target + a.detail))), 'a field nobody sees');
    const r = await require('../lib/form-runner').run({ forms: m.forms.filter((f) => f.page === '/orders'), origin: app.url, storageState: m.storageState });
    assert.match(r.forms.find((f) => /comment/.test(f.fields.join())).control.why, /CAPTCHA/);
    const box = r.forms.find((f) => f.fields.includes('news'));
    assert.equal(box.control.verdict, 'pass', `a checkbox under its own label: ${JSON.stringify(box.control)}`);
  } finally { await app.close(); }
});

test('a field keeps its name when the framework numbers its forms and ids anew each time', () => {
  const tech = require('../lib/test-techniques');
  const names = (h) => tech.formFields(h).map((f) => f.name);
  assert.deepEqual(names('<input name="ng.form7.email" type="email"><input id="mat-input-3" aria-label="Caption" required><input id="mat-input-4" required><input id="city" required>'), ['email', 'Caption', 'mat-input-4', 'city']);
  assert.match(tech.fieldSelector('email'), /\[name\^="ng\.form"\]\[name\$="\.email"\]/);
});

test('a window over the page is closed only by a button that says just that', () => {
  const src = require('node:fs').readFileSync(require.resolve('../lib/explorer'), 'utf8');
  const re = new RegExp(/** @type {any} */ (/const MODAL_CLOSE = '(.*)';/.exec(src))[1], 'i');
  for (const t of ['Close', 'Dismiss', 'Close Welcome Banner', 'Close dialog', 'No thanks', 'Got it!', 'Skip for now', 'Zamknij okno']) assert.ok(re.test(t), t);
  for (const t of ['Close account', 'Close issue', 'Close the ticket', 'Continue', 'Get started', 'OK, delete it', 'Skip payment']) assert.ok(!re.test(t), t);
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

test('an application that limits the pace of the requests: no defect, but the report says that a part may be missing', () => {
  const socket = "WebSocket connection to 'ws://h/ws' failed: Error during WebSocket handshake: Unexpected response code: 429";
  const map = { pages: ['/', '/a', '/b', '/c', '/d'].map((route) => ({ route, a11y: [], loadMs: 100 })), api: [{ method: 'GET', path: '/api/x', statuses: { 200: 1, 429: 2 }, pages: ['/c'] }], failed: [], pageErrors: [], blockedWrites: [], console: [{ page: '/', text: socket }, { page: '/a', text: socket }, { page: '/b', text: 'boom' }, { page: '/d', text: 'Request failed with status code 429' }] };
  assert.deepEqual(xf.findings(map).map((x) => [x.kind, x.where]), [['console-error', '/b']]);
  assert.deepEqual(xf.limited(map).sort(), ['/c', '/d'], 'a refused live connection takes nothing from the page');
  const gaps = require('../lib/quicktest').gapsOf({ status: 'done', mode: 'safe', map, findings: [] });
  assert.ok(gaps.some((g) => /429/.test(g.why) && /^\/d, \/c$/.test(g.what)), JSON.stringify(gaps));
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

test('Quick test: walidacja wejścia, kolejka, hasło nigdy w pliku, wiedza dla reszty aplikacji, eksport Playwright', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-'));
  const map = {
    origin: 'http://127.0.0.1:5000', start: 'http://127.0.0.1:5000/', mode: 'safe', stats: { pages: 1, api: 1, forms: 1, blockedWrites: 0 }, notes: [], login: { tried: true, ok: true },
    pages: [{ route: '/signup', url: 'http://127.0.0.1:5000/signup', status: 200, title: 'Shop', headings: [{ level: 1, text: 'Sign up' }], a11y: [], loadMs: 200, text: 'secret page text' }],
    api: [{ method: 'GET', path: '/api/stats', calls: 1, statuses: { 500: 1 }, pages: ['/signup'], query: [], request: null, response: null }],
    forms: [{ name: 'signup', page: '/signup', url: 'http://127.0.0.1:5000/signup', selector: '#su', html: '<form id="su"><input name="age" type="number" min="18" max="120" required><select name="plan"><option value="free">Free</option></select></form>', submit: { selector: '#su button', text: 'Create' } }],
    console: [], pageErrors: [], failed: [], blockedWrites: [], skippedClicks: [], external: [],
  };
  let seen = null, formsSeen = null;
  const qt = require('../lib/quicktest').create({
    dataDir: dir, specsDir: () => path.join(dir, 'specs'), knowledgeDir: () => path.join(dir, 'knowledge'),
    explore: async (o) => { seen = o; o.onProgress({ text: 'Visiting /signup' }); const m = JSON.parse(JSON.stringify(map)); Object.defineProperty(m, 'storageState', { value: { cookies: [{ name: 'sid', value: 'S3CR3T' }] }, enumerable: false }); return m; },
    runForms: async (o) => { formsSeen = o; return { summary: { items: 2, pass: 1, fail: 1 }, forms: [{ name: 'signup', page: '/signup', control: { verdict: 'pass' }, items: [
      { id: 'BVA:form-signup:age:max+1', field: 'age', value: 121, expect: 'reject', verdict: 'fail', why: 'the form saved a value it must refuse', writes: [{ method: 'POST', path: '/api/signup', status: 201 }], message: 'Saved!' },
      { id: 'EP:form-signup:plan:not-in-enum', field: 'plan', value: '__NOT_IN_ENUM__', expect: 'reject', verdict: 'pass', why: 'the field does not accept it: "__NOT_IN_ENUM__" is not one of the choices', writes: [], message: '' }] }] }; },
  });
  await assert.rejects(qt.start({ url: 'ftp://x' }), /http\(s\)/);
  await assert.rejects(qt.start({ url: 'not a url' }), /full address/);
  await assert.rejects(qt.start({ url: 'http://127.0.0.1:5000', mode: 'test' }), /Confirm that this address is a test environment/);
  const s = await qt.start({ url: 'http://127.0.0.1:5000/signup', username: 'ann', password: 'Pa55word!', mode: 'test', confirmTestEnvironment: true });
  await qt.idle();
  const j = qt.get(s.id);
  assert.equal(j.status, 'done', j.error);
  assert.deepEqual(seen.login, { username: 'ann', password: 'Pa55word!' });
  assert.equal(seen.allowWrites, false, 'exploration never writes, also in the test-environment mode');
  assert.deepEqual(formsSeen.storageState, { cookies: [{ name: 'sid', value: 'S3CR3T' }] }, 'forms run in the signed-in session');
  assert.deepEqual(j.findings.map((f) => f.kind), ['server-error', 'form']);
  const onDisk = fs.readFileSync(path.join(dir, 'quicktests', s.id, 'job.json'), 'utf8');
  assert.ok(!/Pa55word|S3CR3T|secret page text/.test(onDisk), 'password, session and page text never reach the disk');
  assert.ok(fs.existsSync(path.join(dir, 'specs', 'observed-127-0-0-1-5000.json')));
  assert.ok(fs.existsSync(path.join(dir, 'knowledge', 'services', 'web-127-0-0-1-5000.json')));
  // Po restarcie serwera zadanie wraca z dysku; w toku → oznaczone jako przerwane.
  const again = require('../lib/quicktest').create({ dataDir: dir });
  assert.equal(again.get(s.id).status, 'done');
  assert.throws(() => again.screenshot(s.id, '../job.json'), /Not found/);
  const spec = require('../lib/quicktest-export').spec(j);
  assert.match(spec, /test\("page \/signup"/);
  assert.match(spec, /age = 121 is refused \(defect found by Flawtrace\)/);
  assert.match(spec, /option\[value=\\"__NOT_IN_ENUM__\\"\]"\), 'the list does not offer it'\)\.toHaveCount\(0\)/);
  assert.match(spec, /fill\("121"\);\n.*\n?    await refuses\(page, form, SEND\);/); assert.match(spec, /E2E_USERNAME=\.\.\. E2E_PASSWORD=\.\.\. npx playwright test/);
});

test('podpowiedziane scenariusze UI: potwierdzenie defektów, formularz z pękniętymi granicami, lista → szczegóły, menu; bez duplikatów', () => {
  const { scenarios } = require('../lib/explore-scenarios');
  const O = 'http://h';
  const pg = (route, h, extra = {}) => ({ route, url: O + route.replace('{id}', '1'), status: 200, headings: [{ level: 1, text: h }], ...extra });
  const job = {
    map: { origin: O, pages: [pg('/', 'Welcome'), pg('/products', 'Products'), pg('/products/{id}', 'Desk'), { ...pg('/products/{id}', 'Lamp'), url: O + '/products/2' }, pg('/dashboard', 'Dashboard'), pg('/reports', 'Reports'), pg('/signup', 'Sign up')],
      forms: [{ name: 'signup', page: '/signup', url: O + '/signup', html: '<form><input name="age" type="number" min="18" max="120" required><input name="email" type="email" required></form>', submit: { text: 'Create account' } }] },
    findings: [
      { kind: 'server-error', severity: 'Critical', title: 'GET /api/stats answers 500', detail: 'Called by /dashboard; statuses seen: {"500":2}', where: 'GET /api/stats' },
      { kind: 'js-error', severity: 'Major', title: 'Uncaught JavaScript error on /reports', detail: 'x is undefined', where: '/reports' },
      { kind: 'broken-link', severity: 'Major', title: 'Link "Archive" on / leads to 404 (/old-page)', where: '/old-page' },
      { kind: 'a11y', severity: 'Major', title: 'Accessibility: image has no alt text', where: '/' },
    ],
    forms: { forms: [{ name: 'signup', items: [{ field: 'age', value: 121, expect: 'reject', verdict: 'fail' }, { field: 'email', value: '(empty)', expect: 'reject', verdict: 'fail' }, { field: 'age', value: 18, expect: 'accept', verdict: 'pass' }] }] },
  };
  const s = scenarios(job);
  assert.deepEqual(s.map((x) => x.kind), ['defect', 'defect', 'defect', 'form', 'detail', 'navigation']);
  assert.equal(s[0].url, O + '/dashboard');
  assert.match(s[0].goal, /Flawtrace saw: GET \/api\/stats answers 500/);
  assert.match(s[2].goal, /click the link "Archive"/);
  assert.match(s[3].goal, /age = 121 .*must refuse it[\s\S]*email = empty .*must refuse it/);
  assert.equal(s.filter((x) => x.kind === 'detail').length, 1, '/products/1 and /products/2 are one scenario');
  assert.ok(s.every((x, i) => x.id === `S${i + 1}` && x.goal.length >= 10 && x.url.startsWith(O)));
  assert.deepEqual(scenarios({ map: { pages: [] } }), []);
});
