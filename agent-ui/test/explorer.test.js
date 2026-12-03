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
