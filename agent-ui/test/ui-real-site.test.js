// UI Tests on a site built like public ones (test/fixtures/real-site): several hosts, sign-in on another domain in two
// steps, a bot check. What a run may reach, how it gets in, and what it says when it cannot.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../lib/ui-site');
const access = require('../lib/ui-access');
const wall = require('../lib/bot-wall');
const { preflight } = require('../lib/ui-preflight');
const { loadPlaywright } = require('../lib/pentest-browser');
const { start, USER } = require('./fixtures/real-site/server');

const pw = loadPlaywright();
const skip = pw ? false : 'Playwright is not installed';
const LOGIN = { username: USER.email, password: USER.password };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ui-real-'));

test('the site is the registrable domain; a shared host belongs to one tenant', () => {
  assert.ok(S.sameSite('https://www.example.com/a', 'https://api.example.com'));
  assert.ok(S.sameSite('https://shop.example.co.uk', 'https://example.co.uk'));
  assert.ok(!S.sameSite('https://a.co.uk', 'https://b.co.uk'));
  assert.ok(!S.sameSite('https://one.github.io', 'https://two.github.io'));
  assert.ok(!S.sameSite('https://one.s3.eu-west-1.amazonaws.com', 'https://two.s3.eu-west-1.amazonaws.com'));
  assert.ok(!S.sameSite('https://example.com', 'https://example.com.evil.net'));
  assert.ok(S.sameSite('http://localhost:3000', 'http://localhost:8080'), 'the page and its API on two ports');
  assert.ok(!S.sameSite('http://10.0.0.1', 'http://10.0.0.2'));
  assert.equal(S.strayed('https://accounts.google.com/v3/signin', 'https://example.com'), '');
  assert.equal(S.strayed('https://news.other.org/login-tips-2026', 'https://example.com'), 'https://news.other.org');
  assert.equal(S.strayed('chrome-error://chromewebdata/', 'https://example.com'), '');
});

test('budget: nothing is clicked on another site, going back is allowed, a sign-in page is not another site', () => {
  const b = require('../lib/ui-budget').budget({ actions: 20, reads: 20, origin: 'https://example.com' });
  assert.equal(b.take('browser_navigate', { url: 'https://www.example.com/x' }).ok, true);
  assert.equal(b.take('browser_navigate', { url: 'https://other.org/' }).kind, 'offsite');
  assert.equal(b.take('browser_click', { target: 'Buy' }, 'https://other.org/').kind, 'offsite');
  assert.equal(b.take('browser_navigate_back', {}, 'https://other.org/').ok, true);
  assert.equal(b.take('browser_click', { target: 'Next' }, 'https://login.microsoftonline.com/common').ok, true);
});

test('signals: what the app blocked and failed reads of other sites are not failures of the page; a failed call to its API is', () => {
  const sig = require('../lib/ui-signals');
  const net = ['1. [GET] https://cdn.other.net/font.woff => [404] Not Found', '2. [GET] https://news.org/ => [net::ERR_BLOCKED_BY_CLIENT] x', '3. [POST] https://www.google-analytics.com/g/collect => [503] x',
    '4. [POST] https://project.supabase.co/rest/v1/orders => [500] Internal Server Error', '5. [GET] https://api.example.com/items => [500] Internal Server Error'].join('\n');
  const got = sig.tracker('https://www.example.com').fresh('https://www.example.com/', '', net);
  assert.deepEqual(got.map(sig.line), ['HTTP 500 POST project.supabase.co/rest/v1/orders (Internal Server Error)', 'HTTP 500 GET /items (Internal Server Error)']);
});

test('a bot check is recognised in any language; a plain 403 and a page about captchas are not one', () => {
  assert.equal(wall.detect({ status: 403, headers: { 'cf-mitigated': 'challenge' }, title: 'Chwileczkę…' }).by, 'Cloudflare');
  assert.equal(wall.detect({ status: 200, title: 'Cierpliwości...', challenge: true }).by, 'Cloudflare');
  assert.equal(wall.detect({ status: 403, title: 'ERROR: The request could not be satisfied', text: 'Request blocked.' }).by, 'CloudFront');
  assert.equal(wall.detect({ status: 403, title: 'Forbidden', text: 'You do not have the role for this page.' }), null);
  assert.equal(wall.detect({ status: 200, title: 'How to verify you are human', text: 'Verify you are human: a guide to captchas. ' + 'x'.repeat(3000) }), null);
});

test('site access: headers are checked, stored privately and never shown; a kept value survives an edit', () => {
  const dir = tmp();
  const url = 'https://www.example.com/login';
  assert.throws(() => access.setHeaders(dir, url, [{ name: 'Cookie', value: 'a=b' }]), /set by the browser/);
  assert.throws(() => access.setHeaders(dir, url, [{ name: 'X Y', value: 'a' }]), /not a header name/);
  assert.throws(() => access.setHeaders(dir, url, [{ name: 'X-A', value: 'a\r\nHost: b' }]), /cannot carry/);
  assert.throws(() => access.setHeaders(dir, url, [{ name: 'X-A', value: '' }]), /Enter the value/);
  access.setHeaders(dir, url, [{ name: 'CF-Access-Client-Id', value: 'id-1' }, { name: 'CF-Access-Client-Secret', value: 'secret-1' }]);
  assert.doesNotMatch(JSON.stringify(access.view(dir, url)), /id-1|secret-1/);
  access.setHeaders(dir, 'https://api.example.com', [{ name: 'CF-Access-Client-Id', value: 'id-2' }, { name: 'CF-Access-Client-Secret', value: '' }]);
  assert.deepEqual(access.headersFor(dir, url), { 'CF-Access-Client-Id': 'id-2', 'CF-Access-Client-Secret': 'secret-1' });
  assert.deepEqual(access.headersFor(dir, 'https://example.org'), {});
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'ui-access.json')).mode & 0o777, 0o600);
  access.setHeaders(dir, url, []);
  assert.deepEqual(access.view(dir, url).headers, []);
  assert.throws(() => access.view(dir, 'example'), /Enter the address/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pre-flight on a real site: follows shop -> www, signs in on another domain in two steps, maps the site', { skip, timeout: 90000 }, async () => {
  const s = await start(), dir = tmp();
  try {
    const p = await preflight({ url: s.url, credentials: LOGIN, goal: 'Order a mug', workDir: dir, cacheDir: path.join(dir, 'maps') });
    assert.equal(p.signedIn, true, p.notes.join(' | '));
    assert.match(p.map, /www\.shop\.localhost:\d+\/about/);
    assert.ok(p.hosts.some((h) => h.includes('cdn.assets')), 'the hosts the site uses');
    assert.ok(JSON.parse(fs.readFileSync(p.storageFile, 'utf8')).cookies.some((c) => c.name === 'sid' && c.value === 'anna'));
    assert.equal(s.orders.length, 0, 'the crawl wrote nothing');
    const bad = await preflight({ url: s.url, credentials: { ...LOGIN, password: 'wrong' }, goal: 'Order a mug', workDir: dir, cacheDir: path.join(dir, 'maps') });
    assert.equal(bad.signedIn, false, 'a wrong password on another domain is no sign-in');
  } finally { await s.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pre-flight: a one-time code stops the sign-in and says who can go on', { skip, timeout: 90000 }, async () => {
  const s = await start({ otp: true }), dir = tmp();
  try {
    const p = await preflight({ url: s.url, credentials: LOGIN, goal: 'Order a mug', workDir: dir, cacheDir: dir, map: false });
    assert.equal(p.signedIn, false);
    assert.match(p.notes.join(' '), /one-time code.*by hand/);
  } finally { await s.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a bot check: found before the agent starts; the access header of the owner gets through and goes nowhere else', { skip, timeout: 90000 }, async () => {
  const s = await start({ wall: true, key: 'k-123' }), dir = tmp();
  try {
    const no = await preflight({ url: s.url, credentials: LOGIN, goal: 'Order a mug', workDir: dir, cacheDir: path.join(dir, 'maps') });
    assert.equal(no.wall && no.wall.by, 'Cloudflare');
    assert.match(access.wallText(no.wall, { site: 'shop.localhost' }), /not a defect.*Site access/);
    access.setHeaders(dir, s.url, [{ name: 'x-test-access', value: 'k-123' }]);
    const a = await access.forRun({ dataDir: dir, url: s.url, runId: 'r1' });
    const p = await preflight({ url: s.url, credentials: LOGIN, goal: 'Order a mug', workDir: dir, cacheDir: path.join(dir, 'maps'), access: a });
    assert.equal(p.wall, null);
    assert.equal(p.signedIn, true, p.notes.join(' | '));
    assert.ok(s.keys.length > 3);
    assert.deepEqual([...new Set(s.keys.map((k) => k.split(' ')[0]))].filter((h) => !/shop$/.test(h)), [], 'not to the CDN, not to the sign-in, not along a redirect');
  } finally { await s.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('replay on a real site: scripts from the CDN and the API run, a link to another site does not take the tab away', { skip, timeout: 90000 }, async () => {
  const s = await start();
  try {
    const step = (code) => ({ kind: 'action', tool: 'browser_click', code });
    const navLines = [step(`await page.goto('${s.home}');`), step("await page.getByRole('button', { name: 'Only necessary' }).click();"),
      step("await page.getByRole('link', { name: 'News' }).click();"), step("await page.getByRole('button', { name: 'Order Mug' }).click();")];
    const r = await require('../lib/ui-confirm').replay({ url: s.url, navLines });
    assert.equal(r.stop, '');
    assert.equal(r.ran, 4);
    assert.match(r.texts.join('\n'), /Order 1 placed/);
    assert.doesNotMatch(r.texts.join('\n'), /Another site/);
    assert.ok(!s.log.some((l) => l.startsWith('news.other')));
  } finally { await s.stop(); }
});

test('replay speed: a request cut off by a navigation and a stream that stays open do not make every step wait', { skip, timeout: 60000 }, async () => {
  const http = require('http');
  const server = http.createServer((q, r) => {
    if (q.url === '/stream') { r.writeHead(200, { 'content-type': 'text/event-stream' }); r.write('data: 1\n\n'); return; }
    if (q.url === '/slow') return; // never answers
    if (q.url === '/late') { setTimeout(() => r.end('Saved'), 700); return; }
    r.writeHead(200, { 'content-type': 'text/html' });
    r.end(`<button onclick="this.dataset.n=1">One</button><button onclick="fetch('/late').then(r=>r.text()).then(t=>out.textContent=t)">Save</button><p id="out"></p><script>new EventSource('/stream');fetch('/slow')</script>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const url = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/`;
  const step = (code) => ({ kind: 'action', tool: 'browser_click', code });
  const click = (n) => step(`await page.getByRole('button', { name: '${n}' }).click();`);
  try {
    const t0 = Date.now();
    const r = await require('../lib/ui-confirm').replay({ url, navLines: [step(`await page.goto('${url}');`), ...Array.from({ length: 8 }, () => click('One')), click('Save')] });
    const ms = Date.now() - t0;
    assert.equal(r.ran, 10);
    assert.match(r.texts[r.texts.length - 1] + r.texts[r.texts.length - 2], /Saved/, 'an answer that changes the page is still waited for');
    assert.ok(ms < 15000, `10 steps took ${ms} ms (30 s when each step waits its limit)`);
  } finally { server.closeAllConnections(); server.close(); }
});

test('replay that stopped early: evidence it did not get to is "not reached", not "not reproduced"', () => {
  const uc = require('../lib/ui-confirm');
  const v = uc.judge('[a1] FAIL — the page showed "Order 7 placed"', ['Order 7 placed'], ['Cart'], { stopped: true });
  assert.equal(v[0].result, 'not reached');
});

test('by hand: a person passes the check and signs in; the run works in the same browser, waits when the check is back', { skip, timeout: 180000 }, async (t) => {
  const sb = require('../lib/site-browser');
  process.env.QA_UI_WINDOW_HEADLESS = '1';
  if (process.getuid && process.getuid() === 0) process.env.QA_PLAYWRIGHT_NO_SANDBOX = '1';
  const s = await start({ wall: true, otp: true }), dir = tmp();
  const site = S.siteOf(s.url);
  // The person: works in the window itself, as no part of the app does.
  const person = (fn) => sb.withContext(site, (ctx) => fn(ctx.pages().find((p) => /localhost/.test(p.url()))));
  try {
    await assert.rejects(access.openWindow(dir, s.url), /allowed to test/);
    try { await access.openWindow(dir, s.url, { confirmed: true }); } catch (e) { return t.skip(e.message); }
    await assert.rejects(access.saveWindow(dir, s.url), /still shows the bot check/);
    await person(async (p) => {
      await p.getByRole('button', { name: 'I am human' }).click();
      await p.getByRole('button', { name: 'Only necessary' }).click();
      await p.getByRole('link', { name: 'Log in' }).click();
      await p.getByLabel('E-mail').fill(LOGIN.username); await p.getByRole('button', { name: 'Next' }).click();
      await p.getByLabel('Password').fill(LOGIN.password); await p.getByRole('button', { name: 'Sign in' }).click();
    });
    await person(async (p) => { await p.route('**/oauth/code', (r) => r.fulfill({ status: 302, headers: { location: s.home + 'callback?code=ok' } })); await p.getByLabel('Code').fill('123456'); await p.getByRole('button', { name: 'Verify' }).click(); await p.getByText('Signed in as Anna').waitFor(); });
    const done = await access.saveWindow(dir, s.url);
    assert.equal(done.signInPage, false);
    assert.equal(sb.state(site).open, false, 'the window closes when the person is done');
    assert.equal(access.view(dir, s.url).byHand.signIn, true);

    const a = await access.forRun({ dataDir: dir, url: s.url, runId: 'r1' });
    assert.ok(a.endpoint && a.signedIn, a.notes.join(' | '));
    assert.ok(a.storageState.cookies.some((c) => c.name === 'sid'), 'the session cookie survived the closed window');
    const p = await preflight({ url: s.url, goal: 'Order a mug', workDir: dir, cacheDir: path.join(dir, 'maps'), access: a });
    assert.equal(p.wall, null);
    assert.equal(p.signedIn, true);
    assert.equal(sb.state(site).open, true, 'the pre-flight only detached');
    const r = await require('../lib/ui-confirm').replay({ url: s.url, navLines: [{ kind: 'action', tool: 'browser_navigate', code: `await page.goto('${s.home}about');` }], storageFile: p.storageFile, access: a });
    assert.match(r.texts.join('\n'), /Signed in as Anna/);
    await assert.rejects(access.forget(dir, s.url), /using this browser/);
    sb.release(site, 'r1');

    // A scenario about signing in: signed out, but through the check.
    const out = await access.forRun({ dataDir: dir, url: s.url, runId: 'r2', signIn: false });
    assert.deepEqual(out.storageState.cookies.map((c) => c.name), ['cf_clearance']);
    sb.release(site, 'r2');

    // The check is back: the run says so and waits; the person passes it.
    s.expire();
    await person((page) => page.goto(s.home));
    const said = [];
    const waiting = access.forRun({ dataDir: dir, url: s.url, runId: 'r3', status: (x) => { said.push(x); setTimeout(() => person((page) => page.getByRole('button', { name: 'I am human' }).click()).catch(() => {}), 200); }, waitMs: 30000 });
    const again = await waiting;
    assert.equal(again.wall, null);
    assert.match(said.join(' '), /confirm that you are a person/);
    s.expire();
    await person((page) => page.goto(s.home));
    const late = await access.forRun({ dataDir: dir, url: s.url, runId: 'r4', waitMs: 1500 });
    assert.ok(late.wall, 'nobody passed it: the run ends as blocked');
    sb.release(site, 'r3'); sb.release(site, 'r4');
    await access.forget(dir, s.url);
    assert.equal(access.view(dir, s.url).byHand, null);
    assert.ok(!fs.existsSync(sb.profileDir(dir, site)));
  } finally { await sb.close(site); await s.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
