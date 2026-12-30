// A sign-in kept in sessionStorage (lib/ui-session.js) reaches the agent's browser, the replay and the form tests, and
// a user who signs out stays signed out.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('node:http');
const { loadPlaywright } = require('../lib/pentest-browser');
const pw = loadPlaywright();
const skip = !pw ? 'no Playwright' : false;

const HTML = `<!doctype html><html lang="en"><head><title>Portal</title></head><body><main></main><script>
const main = document.querySelector('main');
async function draw() {
  const token = sessionStorage.getItem('token'), once = sessionStorage.getItem('once');
  if (once) { const r = await fetch('/api/renew', { method: 'POST', body: once }); if (r.ok) sessionStorage.setItem('once', (await r.json()).once); }
  const me = token && await (await fetch('/api/me', { headers: { authorization: 'Bearer ' + token } })).json();
  if (me && me.name) {
    main.innerHTML = '<h1>Hello ' + me.name + '</h1><button id="out">Sign out</button><form id="f"><label>Nick <input name="nick" required maxlength="10"></label><button>Save</button></form>';
    document.querySelector('#out').onclick = () => { sessionStorage.clear(); draw(); };
    document.querySelector('#f').onsubmit = async (e) => { e.preventDefault(); const r = await fetch('/api/nick', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: e.target.nick.value }); main.insertAdjacentHTML('beforeend', r.ok ? '<p role="status">Saved</p>' : '<p role="alert">Not valid</p>'); };
    return;
  }
  main.innerHTML = '<h1>Sign in</h1><form id="l"><label>User <input name="username" autocomplete="username"></label><label>Password <input type="password" name="password"></label><button>Sign in</button></form>';
  document.querySelector('#l').onsubmit = async (e) => { e.preventDefault(); const r = await fetch('/api/login', { method: 'POST', body: e.target.password.value }); if (r.ok) { const t = await r.json(); sessionStorage.setItem('token', t.token); if (t.once) sessionStorage.setItem('once', t.once); draw(); } };
}
draw();
</script></body></html>`;

/** o.busy: how many sign-ins are refused for their pace first; o.after: the wait it asks for (s); o.once: each load of the page uses up a refresh token and gets the next one. */
async function start(o = {}) {
  const asked = [], good = new Set(); let busy = o.busy || 0, seq = 0;
  const next = () => { good.add('r' + ++seq); return { once: 'r' + seq }; };
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    asked.push(req.url);
    const json = (code, b) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    const ok = req.headers.authorization === 'Bearer tok-9f3a';
    if (req.url === '/api/login' && busy) { busy--; res.setHeader('retry-after', String(o.after)); return json(429, {}); }
    if (req.url === '/api/login') return raw === 'Secret-1' ? json(200, { token: 'tok-9f3a', ...(o.once ? next() : {}) }) : json(401, {});
    if (req.url === '/api/renew') { const fine = good.delete(raw); if (!fine) asked.push('refused'); return json(fine ? 200 : 401, fine ? next() : {}); }
    if (req.url === '/api/me') return json(ok ? 200 : 401, ok ? { name: 'Anna' } : {});
    if (req.url === '/api/nick') return json(ok && raw.trim() && raw.trim().length <= 10 ? 200 : 400, {});
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(HTML);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { asked, url: `http://127.0.0.1:${server.address().port}/`, stop: () => { server.closeAllConnections(); server.close(); } };
}

test('the sign-in before the run carries sessionStorage to the replay and to the agent; a sign-out holds', { skip, timeout: 90000 }, async () => {
  const app = await start();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-session-'));
  const { preflight } = require('../lib/ui-preflight');
  const argv = process.argv;
  let browser = null;
  try {
    const p = await preflight({ url: app.url, credentials: { username: 'anna', password: 'Secret-1' }, goal: 'save a nick', workDir, cacheDir: path.join(workDir, 'maps') });
    assert.equal(p.signedIn, true, p.notes.join(' | '));
    if (process.platform !== 'win32') assert.equal(fs.statSync(p.storageFile).mode & 0o77, 0, 'the file is private');
    // the replay and the accessibility check
    const s = await require('../lib/ui-context').open({ url: app.url, pw, storageFile: p.storageFile });
    browser = s.browser;
    const heading = (page) => page.locator('h1').first().textContent();
    await s.page.goto(app.url);
    assert.equal(await heading(s.page), 'Hello Anna');
    await s.page.click('#out');
    await s.page.locator('h1', { hasText: 'Sign in' }).waitFor();
    await s.page.reload();
    assert.equal(await heading(s.page), 'Sign in', 'nothing signs the user in again');
    // the agent's browser: the file its server loads for each page
    const policy = path.join(workDir, 'policy.json'), init = path.join(workDir, 'init.js');
    fs.writeFileSync(policy, JSON.stringify({ url: app.url }));
    fs.writeFileSync(init, require('../lib/ui-net').initPageCode(policy));
    const page = await (await browser.newContext({ storageState: p.storageFile })).newPage();
    process.argv = [...argv, '--storage-state', p.storageFile];
    await require(init).default({ page });
    assert.equal(page.url(), 'about:blank');
    await page.goto(app.url);
    assert.equal(await heading(page), 'Hello Anna');
    assert.ok(!app.asked.some((u) => /flawtrace/.test(u)), 'the site is not asked for the empty page');
  } finally { process.argv = argv; if (browser) await browser.close(); app.stop(); fs.rmSync(workDir, { recursive: true, force: true }); }
});

test('a sign-in the browser before has used up is made again, and one that still works is kept', { skip, timeout: 90000 }, async () => {
  const app = await start({ once: true }), workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-session-')), { preflight, renewAll } = require('../lib/ui-preflight');
  const user = { username: 'anna', password: 'Secret-1' }, count = (what) => app.asked.filter((u) => u === what).length;
  try {
    const p = await preflight({ url: app.url, credentials: user, goal: 'save a nick', workDir, cacheDir: '', map: false }), given = { url: app.url, credentials: user, storageFile: p.storageFile, signedIn: true };
    assert.equal(p.signedIn, true, p.notes.join(' | '));
    /** The next browser of the run, as the agent's or the one of the replay. */
    const visit = async () => { const s = await require('../lib/ui-context').open({ url: app.url, pw, storageFile: p.storageFile }); try { await s.page.goto(app.url); await s.page.locator('h1', { hasText: 'Hello Anna' }).waitFor(); } finally { await s.browser.close(); } };
    await visit(); assert.deepEqual([count('/api/login'), count('refused')], [1, 0]);
    await visit(); assert.equal(count('refused'), 1, 'the page still knows the user, but its refresh token was used up');
    assert.deepEqual(await renewAll(given), ['anna']); assert.deepEqual([count('/api/login'), count('refused')], [2, 2]);
    assert.deepEqual(await renewAll(given), [], 'nobody has used this one yet'); await visit(); assert.deepEqual([count('/api/login'), count('refused')], [2, 2]);
    if (process.platform !== 'win32') assert.equal(fs.statSync(p.storageFile).mode & 0o77, 0, 'the file is private');
    // Made by hand, or without a password: nothing the app could sign in with. A user who can no longer sign in: the run goes on.
    assert.deepEqual(await renewAll({ ...given, byHand: true }), []); assert.deepEqual(await renewAll({ ...given, credentials: null }), []); assert.equal(count('/api/login'), 2);
    assert.deepEqual(await renewAll({ ...given, credentials: { ...user, password: 'changed' } }), []); assert.equal(count('/api/login'), 3);
  } finally { app.stop(); fs.rmSync(workDir, { recursive: true, force: true }); }
});

test('an application that limits how often one can sign in: the app waits as asked, and says so when the wait is too long', { skip, timeout: 120000 }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-session-')), { preflight } = require('../lib/ui-preflight'), user = { username: 'anna', password: 'Secret-1' };
  const signIn = (app, credentials = user) => preflight({ url: app.url, credentials, goal: 'save a nick', workDir, cacheDir: '', map: false }), tries = (app) => app.asked.filter((u) => u === '/api/login').length;
  const soon = await start({ busy: 1, after: 0 }), late = await start({ busy: 99, after: 600 }), chat = await start({ busy: 1, after: 0 }), never = await start({ busy: 99, after: 600 });
  try {
    const [p, no] = await Promise.all([signIn(soon), signIn(late)]);
    assert.equal(p.signedIn, true, p.notes.join(' | ')); assert.equal(tries(soon), 2); assert.ok(p.notes.some((n) => /HTTP 429\): the sign-in worked after a wait of 1 s/.test(n)), p.notes.join(' | '));
    assert.equal(no.signedIn, false); assert.equal(tries(late), 1, 'nobody waits ten minutes');
    assert.match(no.why, /^Sign-in did not succeed: the application limits how often one can sign in \(HTTP 429\)\. Try again later$/);
    // A wrong password is no matter of pace: one try, or the account may be locked.
    const wrong = await signIn(soon, { username: 'anna', password: 'other' }); assert.equal(wrong.signedIn, false); assert.equal(tries(soon), 3); assert.doesNotMatch(wrong.why, /429/);
    // A retest says why it could not begin, instead of only that it could not.
    const r = await require('../lib/ui-access').replay({ url: late.url, runId: 'r1', credentials: user, navLines: [{ kind: 'action', tool: 'browser_navigate', code: `await page.goto('${late.url}');` }] }, { dataDir: workDir, signedIn: true });
    assert.equal(r.ran, 0); assert.match(r.stop, /the sign-in before the replay did not work \(Sign-in did not succeed: the application limits how often/);
    // The test of an AI chat signs in on its own.
    const ai = require('../lib/ai-chat'), open = (app) => ai.open({ url: app.url, login: user, selectors: { input: 'input' } });
    const [a, b] = await Promise.all([open(chat), open(never)]);
    try { assert.equal(await a.page.locator('h1').textContent(), 'Hello Anna'); assert.deepEqual(a.notes, []); assert.match(b.notes.join(), /limits how often one can sign in \(HTTP 429\)/); } finally { await Promise.all([a, b].map((s) => s.browser.close())); }
  } finally { for (const x of [soon, late, chat, never]) x.stop(); fs.rmSync(workDir, { recursive: true, force: true }); }
});

test('the form tests of a Quick test start signed in', { skip, timeout: 90000 }, async () => {
  const app = await start();
  try {
    const m = await require('../lib/explorer').explore({ url: app.url, login: { username: 'anna', password: 'Secret-1' }, maxPages: 1 });
    assert.ok(!JSON.stringify(m).includes('tok-9f3a'), 'the session is not saved with the map');
    const r = await require('../lib/form-runner').run({ forms: m.forms, origin: m.origin, storageState: m.storageState, maxItemsPerForm: 2 });
    assert.equal(r.forms[0].control.verdict, 'pass', JSON.stringify(r.forms[0].control));
  } finally { app.stop(); }
});

test('by hand: the sign-in is put back into the window that was closed, and nobody is asked to sign in again', { skip, timeout: 90000 }, async (t) => {
  const sb = require('../lib/site-browser'), access = require('../lib/ui-access');
  process.env.QA_UI_WINDOW_HEADLESS = '1';
  if (process.getuid && process.getuid() === 0) process.env.QA_PLAYWRIGHT_NO_SANDBOX = '1';
  const app = await start(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-session-'));
  const site = require('../lib/ui-site').siteOf(app.url), said = [];
  const person = (fn) => sb.withContext(site, (ctx) => fn(ctx.pages().find((p) => p.url().startsWith(app.url))));
  try {
    try { await access.openWindow(dir, app.url, { confirmed: true }); } catch (e) { return t.skip(e.message); }
    await person(async (p) => { await p.getByLabel('User').fill('anna'); await p.getByLabel('Password').fill('Secret-1'); await p.getByRole('button', { name: 'Sign in' }).click(); await p.locator('h1', { hasText: 'Hello' }).waitFor(); });
    assert.equal((await access.saveWindow(dir, app.url)).signInPage, false);
    assert.equal(sb.state(site).open, false);
    const a = await access.forRun({ dataDir: dir, url: app.url, runId: 'r1', waitMs: 15000, status: (x) => said.push(x) });
    assert.deepEqual([a.signedIn, said], [true, []], a.notes.join(' | '));
    const p = await require('../lib/ui-preflight').preflight({ url: app.url, goal: 'save a nick', workDir: dir, cacheDir: path.join(dir, 'maps'), access: a });
    assert.match(p.map, /Hello Anna/);
    const r = await require('../lib/ui-confirm').replay({ url: app.url, navLines: [{ kind: 'action', tool: 'browser_navigate', code: `await page.goto('${app.url}');` }], storageFile: p.storageFile, access: a });
    assert.match(r.texts.join('\n'), /Hello Anna/);
    sb.release(site, 'r1');
    await access.forget(dir, app.url);
  } finally { await sb.close(site).catch(() => {}); app.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the saved API map keeps no value of a secret field, and nothing of the sign-in', () => {
  const { shape } = require('../lib/explorer');
  const o = { access_token: 'tok-9f3a', apiKey: 'k1', user: { password: 'x', name: 'Anna' }, session: { id: 7 }, passport: 'AB1', author: 'Ann', tokens: ['t2'] };
  const s = JSON.stringify(shape(o));
  for (const v of ['tok-9f3a', 'k1', '"x"', ':7', 't2']) assert.ok(!s.includes(v), v);
  for (const v of ['Anna', 'AB1', 'Ann']) assert.ok(s.includes(v), v);
  assert.ok(!/example/.test(JSON.stringify(shape(o, 0, true))));
});

test('the state: only the origins of the site, nothing added when there is nothing', () => {
  const u = require('../lib/ui-session');
  const st = { cookies: [], origins: [] };
  assert.equal(u.withSession(st, []), st);
  const list = [{ origin: 'https://a.example', items: [{ name: 'k', value: 'v' }] }];
  assert.deepEqual(u.listOf(u.withSession(st, list)), list);
  assert.deepEqual(u.listOf({ sessionStorage: [{ origin: 'file://', items: [{}] }, null, { origin: 'https://a.example', items: [] }] }), []);
  assert.equal(u.fileOf(['node', 'x', '--storage-state', '/w/s.json', '--headless']), '/w/s.json');
  assert.equal(u.fileOf(['node', 'x']), '');
  assert.deepEqual(require('../lib/bot-wall').checkOnly(u.withSession(st, list)), { cookies: [], origins: [] });
});
