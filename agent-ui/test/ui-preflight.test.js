// UI Tests pre-flight (lib/ui-preflight.js): sign-in without a model and a site map before the agent starts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pre = require('../lib/ui-preflight');
const { loadPlaywright } = require('../lib/pentest-browser');

test('a scenario about signing in starts signed out; "log in as" is only a precondition', () => {
  assert.equal(pre.aboutLogin('Check that a wrong password shows an error', 'http://s.test/'), true);
  assert.equal(pre.aboutLogin('Register a new account and check the welcome text', 'http://s.test/'), true);
  assert.equal(pre.aboutLogin('Sprawdź logowanie z błędnym hasłem', 'http://s.test/'), true);
  assert.equal(pre.aboutLogin('Check the cart', 'http://s.test/#/register'), true, 'the start page decides too');
  assert.equal(pre.aboutLogin('Log in as anna and add two products to the cart; the total is 20.00', 'http://s.test/'), false);
  assert.equal(pre.aboutLogin('Apply the discount code SAVE10 in the cart', 'http://s.test/'), false);
  assert.equal(pre.aboutLogin('x'.repeat(700) + ' password', 'http://s.test/'), false, 'a long design starts signed in; its login checks sign out through the page');
});

test('pre-flight: signs in, hands the session over, keeps the map for the next run and then only signs in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-pre-'));
  const calls = [];
  const explore = async (o) => {
    calls.push(o);
    return {
      origin: 'http://s.test', login: o.login ? { tried: true, ok: true } : null, storageState: { cookies: [{ name: 'sid', value: 'abc' }], origins: [] }, notes: [],
      pages: o.maxPages ? [
        { url: 'http://s.test/', route: '/', status: 200, title: 'Shop', headings: [{ level: 1, text: 'Products' }, { level: 3, text: 'x' }], forms: [], reachedBy: [], text: 'secret page text' },
        { url: 'http://s.test/#/cart', route: '/#/cart', status: 200, title: 'Shop', headings: [{ level: 1, text: 'Your cart' }], forms: ['cart'], reachedBy: [{ page: '/', text: 'Cart' }] },
        { url: 'http://s.test/gone', route: '/gone', status: 404, headings: [] },
      ] : [],
    };
  };
  const cred = { username: 'anna', password: 'pw' };
  const a = await pre.preflight({ url: 'http://s.test/', credentials: cred, goal: 'Add a product to the cart', workDir: dir, cacheDir: path.join(dir, 'maps'), explore });
  assert.equal(a.signedIn, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(a.storageFile, 'utf8')).cookies[0].name, 'sid');
  assert.match(a.map, /#\/cart · title "Shop" · headings "Your cart" · 1 form · reached from \/ by link "Cart"/);
  assert.doesNotMatch(a.map, /gone|secret page text/, 'no broken pages and no page text in the map');
  assert.equal(calls[0].allowWrites, false);
  const b = await pre.preflight({ url: 'http://s.test/', credentials: cred, goal: 'Check the cart', workDir: dir, cacheDir: path.join(dir, 'maps'), explore });
  assert.equal(calls[1].maxPages, 0, 'the second run only signs in');
  assert.equal(b.map, a.map);
  const c = await pre.preflight({ url: 'http://s.test/', credentials: cred, goal: 'Check the cart', workDir: dir, cacheDir: path.join(dir, 'maps'), explore, now: Date.now() + pre.MAP_TTL_MS + 1 });
  assert.ok(calls[2].maxPages > 0, 'an old map is read again');
  assert.ok(c.map);
  const d = await pre.preflight({ url: 'http://s.test/', goal: 'Check the cart', workDir: dir, cacheDir: path.join(dir, 'maps'), explore });
  assert.equal(d.storageFile, '');
  assert.equal(calls.length, 4, 'an anonymous run has its own map (other pages are visible signed out)');
  const failing = await pre.preflight({ url: 'http://t.test/', credentials: cred, goal: 'x', workDir: dir, cacheDir: path.join(dir, 'maps'), explore: async () => { throw new Error('no browser'); } });
  assert.deepEqual([failing.storageFile, failing.signedIn, failing.map], ['', false, '']);
  assert.match(failing.notes.join(' '), /starts without it/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pre-flight on the benchmark shop: a real sign-in whose session opens the cart in a new browser', { skip: !loadPlaywright() ? 'no Playwright' : false, timeout: 180000 }, async () => {
  const { build } = require('../eval/build-shop');
  const built = build();
  const { server } = require(path.join(built.app, 'server.js'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-pre-shop-'));
  try {
    const p = await pre.preflight({ url: base, credentials: { username: 'demo@shop.test', password: 'Demo12345' }, goal: 'Add a product to the cart', workDir: dir, cacheDir: path.join(dir, 'maps') });
    assert.equal(p.signedIn, true, p.notes.join(' | '));
    assert.match(p.map, /#\/cart/);
    const browser = await loadPlaywright().chromium.launch({ headless: true });
    try {
      const ctx = await browser.newContext({ storageState: p.storageFile });
      const page = await ctx.newPage();
      await page.goto(base + '#/cart');
      await page.waitForTimeout(500);
      assert.equal(new URL(page.url()).hash, '#/cart', 'the session is valid: the cart does not send the user to the login');
      assert.ok(await page.getByText('demo@shop.test').count(), 'the page shows the signed-in user');
    } finally { await browser.close(); }
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('form constraints of a single-page app: read from the rendered forms of the map, also fields outside any <form>', () => {
  const m = require('../lib/ui-preflight').compact({
    pages: [{ url: 'http://h/signup', route: '/signup', title: 'S', headings: [], forms: ['signup'] }],
    forms: [{ name: 'signup', page: '/signup', html: '<form novalidate><input name="username" minlength="3" maxlength="20" required><input name="age" type="number" min="18" max="120"></form>' }],
    looseFields: [{ name: 'search-fields', page: '/search', html: '<input name="q" maxlength="50">' }],
  });
  assert.deepEqual(m.forms.map((f) => f.name), ['signup', 'search-fields']);
  const t = require('../lib/ui-preflight').formsText(m);
  assert.match(t, /form signup on \/signup/);
  assert.match(t, /username/);
  assert.match(t, /\b17\b/, 'the value below the age boundary');
  assert.match(t, /username:len-max\+1/, 'one character past the username maximum');
  assert.match(t, /\bq\b/);
  assert.equal(require('../lib/ui-preflight').formsText({ forms: [] }), '');
  assert.equal(require('../lib/ui-preflight').formsText(null), '');
  // A list of tasks with a box each says nothing about a limit; a box that must be ticked does.
  const box = (n, req = '') => `<input type="checkbox" aria-label="Mark '${n}' as done" ${req}>`;
  const l = require('../lib/ui-preflight').formsText({ forms: [{ name: 'tasks', page: '/tasks', html: box('a') + box('b') }, { name: 'join', page: '/join', html: box('terms', 'required') + '<select name="kind"><option value="x">X</option></select>' }] });
  assert.doesNotMatch(l, /\/tasks|Mark 'a'|not-in-enum|no field with a constraint/); assert.match(l, /^\(form join on \/join\)/); assert.match(l, /Mark 'terms' as done omitted/); assert.match(l, /kind="x"/);
  assert.equal(require('../lib/ui-preflight').formsText({ forms: [{ name: 'tasks', page: '/tasks', html: box('a') }] }), '');
});

test('a real SPA: the sign-up form behind a client-side link reaches the boundaries through the pre-flight map, then from the cache', { skip: !loadPlaywright() ? 'no Playwright' : false, timeout: 180000 }, async () => {
  const app = await require('../bench/web-app').start({ bugs: true });
  const base = app.url || `http://127.0.0.1:${app.port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-spa-'));
  try {
    const p = await require('../lib/ui-preflight').preflight({ url: base + '/', goal: 'Sign up', workDir: dir, cacheDir: path.join(dir, 'maps') });
    assert.match(p.forms, /on \/signup/, p.notes.join('\n'));
    assert.match(p.forms, /age/);
    assert.match(p.forms, /\b(17|121)\b/);
    // The next run reads the same constraints from the cached map.
    const again = await require('../lib/ui-preflight').preflight({ url: base + '/', goal: 'Sign up', workDir: dir, cacheDir: path.join(dir, 'maps'), explore: () => { throw new Error('not again'); } });
    assert.equal(again.forms, p.forms);
  } finally { (app.close ? app.close() : app.server.close()); fs.rmSync(dir, { recursive: true, force: true }); }
});
