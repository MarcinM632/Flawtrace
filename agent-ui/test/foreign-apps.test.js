// What Quick test learned from real applications (npm run apps), without a browser.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('pages chosen by the query (?controller=board&action=show) are different pages; records and filters are not', () => {
  const q = require('../lib/explorer').routeQuery;
  assert.equal(q('?controller=board&action=show&project_id=7'), '?controller=board&action=show'); assert.equal(q('?c=subscription&a=add'), '?c=subscription&a=add');
  assert.equal(q('?p=2'), ''); assert.equal(q('?page=3&sort=name'), ''); assert.equal(q('?q=shoes'), ''); assert.equal(q(''), '');
});

test('a form that would change the password of the test account is left alone, a sign-up is not', () => {
  const c = require('../lib/form-runner').changesPassword, f = (...n) => n.map((x) => `<label>${x}</label><input type="password">`).join('');
  assert.ok(c(f('Current password', 'New password'))); assert.ok(c(f('Old password', 'Repeat'))); assert.ok(!c(f('Password', 'Repeat it'))); assert.ok(!c(f('New password')));
});

test('one console message on many pages is one finding; on one page it stays with the page', () => {
  const pages = ['/a', '/b', '/c', '/d'].map((route) => ({ route, status: 200 }));
  const F = require('../lib/explore-findings'), make = F.findings || F.fromMap || Object.values(F).find((x) => typeof x === 'function');
  const got = make({ origin: 'http://x', pages, forms: [], failed: [], blockedWrites: [], api: [], notes: [], console: [...pages.map((p, i) => ({ page: p.route, text: `Cannot load http://x/${i}.js` })), { page: '/a', text: 'boom' }] }).filter((f) => f.kind === 'console-error');
  assert.equal(got.length, 2, JSON.stringify(got)); assert.match(got.map((f) => f.title).join('|'), /same console error on 4 pages/);
});

test('the list of applications is complete and the floor is compared as it says', () => {
  const { below } = require('../scripts/apps'), apps = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'bench', 'apps.json'), 'utf8')).apps;
  assert.ok(apps.length >= 8); assert.equal(new Set(apps.map((a) => a.id)).size, apps.length); for (const a of apps) assert.ok(a.image && a.port && a.floor, a.id);
  assert.deepEqual(below({ status: 'done', signedIn: true, pages: 5 }, { signedIn: true, pages: 5 }), []); assert.equal(below({ status: 'failed', signedIn: false, pages: 4 }, { signedIn: true, pages: 5 }).length, 3);
});

test('Quick test says what it did not test, and nothing when there is nothing to say', () => {
  const { gapsOf } = require('../lib/quicktest'), form = (control, items = []) => ({ name: 'f', page: '/x', control, items });
  const map = { login: { ok: true }, notes: [], pages: [{ route: '/', status: 200 }], forms: [{}] };
  assert.deepEqual(gapsOf({ status: 'done', mode: 'test', map, forms: { forms: [form({ verdict: 'pass', why: 'saved' }, [{ verdict: 'pass' }])] } }), []);
  assert.deepEqual(gapsOf({ status: 'done', mode: 'test', map, forms: { forms: [form({ verdict: 'skip', why: 'no field with a constraint' })] } }), []);
  const g = gapsOf({ status: 'done', mode: 'test', map: { ...map, login: { ok: false }, notes: ['Stopped at 25 pages; 4 more address(es) were found but not visited.'], pages: [{ route: '/y', error: 'timeout' }], forms: [{}, {}, {}] }, forms: { forms: [form({ verdict: 'blocked', why: 'CAPTCHA' }), form({ verdict: 'pass' }, [{ verdict: 'unclear' }])] } });
  assert.deepEqual(g.map((x) => x.what), ['Everything behind the sign-in', 'More pages', '/y', 'Form "f" on /x', 'Form "f" on /x', '1 form(s)']);
  assert.match(gapsOf({ status: 'done', mode: 'safe', map })[0].why, /safe mode/); assert.deepEqual(gapsOf({ status: 'failed', map }), []);
});

test('a page that works although the server says 404 is no dead link; the "not found" page is', () => {
  const { findings } = require('../lib/explore-findings');
  const pages = [{ url: 'http://x/ok', route: '/ok', status: 404, title: 'Bookmarks - App', headings: [{ text: 'Bookmarks' }], text: 'Bookmarks No bookmarks yet' }, { url: 'http://x/gone', route: '/gone', status: 404, title: 'App', headings: [], text: 'Cannot GET /gone' }];
  const failed = pages.map((p) => ({ page: '/', url: p.url, method: 'GET', status: 404, kind: 'document', from: { page: '/', text: p.route } }));
  const kinds = (nf) => findings({ pages, failed, notFound: nf }).map((f) => f.kind + ' ' + f.where);
  assert.deepEqual(kinds({ title: 'App', headings: [], text: 'Cannot GET /flawtrace-no-such-page' }), ['broken-link /gone', 'wrong-status /ok']);
  assert.deepEqual(kinds(undefined), ['broken-link /ok', 'broken-link /gone'], 'nothing to compare with: as the server says');
});

test('many elements with the same accessibility problem are one finding', () => {
  const { findings } = require('../lib/explore-findings'), a = (n) => ({ rule: 'label', wcag: '1.3.1', target: '#f' + n, detail: `field "${n}" has no label` });
  const f = findings({ pages: [{ route: '/', a11y: [1, 2, 3, 4, 5].map(a) }] }); assert.equal(f.length, 1); assert.match(f[0].title, /5 elements/); assert.match(f[0].detail, /field "5"/);
  assert.equal(findings({ pages: [{ route: '/', a11y: [1, 2, 3].map(a) }] }).length, 3);
});

test('a disabled option of a list is no value to test (a separator line, "choose one")', () => {
  const f = require('../lib/test-techniques').formFields('<select name="s"><option value="a">A</option><option disabled>────</option><option value="b">B</option></select>'); assert.deepEqual(f[0].enum, ['a', 'b']);
});
