// A page run of a written Playwright project from start to end (lib/ui-run.js startTestRun): how it ends in each case, with a
// stand-in for npx; and, where Playwright is installed, one real run of a project that signs in once for all its tests,
// followed by the real check against a broken application (lib/ui-mutation.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-page-run-'));
process.env.QA_DATA_DIR = data;
process.env.QA_SOURCES_FILE = path.join(data, 'sources.json');
delete process.env.UITEST_BROWSERS; delete process.env.UITEST_DEVICE;
const ur = require('../lib/ui-run');
const um = require('../lib/ui-mutation');
const { loadPlaywright } = require('../lib/pentest-browser');
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

/** Puts a script named npx first on the PATH, for the length of fn. */
async function withNpx(script, fn) {
  const bin = fs.mkdtempSync(path.join(data, 'bin-')), was = process.env.PATH;
  fs.writeFileSync(path.join(bin, 'npx'), `#!${process.execPath}\n${script}`, { mode: 0o755 });
  process.env.PATH = bin + path.delimiter + was;
  try { return await fn(); } finally { process.env.PATH = was; }
}
let n = 0;
function run(files, url) {
  const work = path.join(data, 'runs', 'work', 'r' + ++n), project = path.join(work, 'autotests', 'ts-playwright');
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true }); fs.writeFileSync(path.join(project, f), text); }
  fs.mkdirSync(path.join(work, 'ts-run', 'node_modules'), { recursive: true }); // installed before: no npm in a test
  return { meta: { id: 'r' + n, agent: 'autotest', stack: 'ts-playwright', status: 'done', url, staging: { dir: path.join(work, 'autotests'), state: 'pending' } }, events: [] };
}
const until = async (f, ms = 90000) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 50)); assert.ok(f(), 'it ends in time'); };
const ended = (r) => until(() => r.meta.testRun.finishedAt);

/** The JSON report of Playwright: rows [title, status, project]; the project "setup" is the one the tests wait for. */
const report = (rows) => ({
  config: { projects: [{ name: 'setup', metadata: { flawtrace: 'helper' } }, { name: 'chromium', metadata: {} }] },
  suites: [{ file: 'a.spec.ts', specs: rows.map(([title, status, projectName = 'chromium']) => ({ title, tests: [{ projectName, status, results: status === 'skipped' ? [] : [{ duration: 5, ...(status === 'unexpected' ? { error: { message: 'Error: not seen' } } : {}) }] }] })) }],
  stats: Object.fromEntries(['expected', 'unexpected', 'flaky', 'skipped'].map((s) => [s, rows.filter((r) => r[1] === s).length])),
});
const STANDIN = `const fs = require('fs'), a = process.argv.slice(2); if (a[1] !== 'test') process.exit(0);
const again = a.some((x) => /stability/.test(x)), plan = JSON.parse(fs.readFileSync('plan.json', 'utf8')), r = again ? plan.repeat : plan.first;
if (r) fs.writeFileSync(again ? 'flawtrace-stability.json' : 'flawtrace-results.json', JSON.stringify(r)); process.exit(r && !r.stats.unexpected ? 0 : 1);`;
const SIGN_IN = ['signs in', 'expected', 'setup'];

test('how a page run ends: passed and stable, unstable, sign-in failed, no tests, repeats that did not run', async () => {
  const end = async (plan, creds = { username: 'anna', password: 'pw' }) => {
    const r = run({ 'plan.json': JSON.stringify(plan) }, 'http://127.0.0.1:9/orders');
    ur.startTestRun(r, creds); assert.equal(r.meta.testRun.state === 'passed', false); await ended(r);
    ur.reconcile(r.meta); // as every look at the run does
    return r.meta.testRun;
  };
  await withNpx(STANDIN, async () => {
    const ok = await end({ first: report([SIGN_IN, ['total is 5', 'expected']]), repeat: report([SIGN_IN, ['total is 5', 'expected'], ['total is 5', 'expected']]) });
    assert.deepEqual([ok.state, ok.error, ok.stability], ['passed', null, { repeats: 2, checked: true, unstable: [] }], 'the end of the repeats is the end of the run');
    assert.deepEqual([ok.stats.passed, ok.stats.total, ok.tests.map((t) => !!t.helper)], [1, 1, [true, false]], 'the sign-in is no test');
    const flips = await end({ first: report([SIGN_IN, ['total is 5', 'expected']]), repeat: report([SIGN_IN, ['total is 5', 'expected'], ['total is 5', 'unexpected']]) });
    assert.equal(flips.state, 'flaky'); assert.match(flips.error, /passed the first time and failed in a repeat/);
    const out = { first: report([['signs in', 'unexpected', 'setup'], ['total is 5', 'skipped']]) };
    const noLogin = await end(out, {});
    assert.deepEqual([noLogin.state, noLogin.stats.failed, noLogin.stats.skipped, noLogin.stats.total, noLogin.selfHeal], ['failed', 1, 1, 1, undefined]);
    assert.match(noLogin.error, /step before the tests failed \(usually the sign-in\).*No login was given/); assert.doesNotMatch((await end(out)).error, /No login was given/);
    const none = await end({ first: report([]) });
    assert.equal(none.state, 'failed'); assert.equal(none.error, 'No tests were found to run.');
    const free = run({ 'plan.json': JSON.stringify({ first: report([['total is 5', 'expected']]) }) }, '');
    assert.throws(() => ur.startTestRun(free, {}), (e) => e.code === 400 && /Enter the address of the page/.test(e.message));
    ur.startTestRun(free, {}, 'http://127.0.0.1:9/orders'); await ended(free);
    assert.deepEqual([free.meta.testRun.state, free.meta.url], ['passed', 'http://127.0.0.1:9/orders'], 'the page given with the first run stays: the check against a broken app needs it too');
    const half = await end({ first: report([['total is 5', 'expected']]) });
    assert.deepEqual([half.state, half.stability.checked], ['passed', false]);
  });
});

/** A small application: a sign-in, and a page that calls its API by the full address. */
async function shop() {
  const http = require('node:http'); let origin = '';
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      const inside = /sid=1/.test(req.headers.cookie || ''), html = (t) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>Shop</title>' + t); };
      if (req.url === '/login' && req.method === 'POST') { const ok = b === 'user=anna&pass=secret-pw'; res.writeHead(302, { location: origin + (ok ? '/' : '/login'), ...(ok ? { 'set-cookie': 'sid=1; Path=/' } : {}) }); return res.end(); }
      if (req.url === '/login') return html('<h1>Sign in</h1><form method="post"><label>User <input name="user"></label><label>Password <input name="pass" type="password"></label><button>Sign in</button></form>');
      if (!inside) { res.writeHead(req.url.startsWith('/api') ? 401 : 302, { location: '/login', 'content-type': 'application/json' }); return res.end('{}'); }
      if (req.url === '/api/orders') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"count":5}'); }
      return html(`<h1>Orders</h1><p id="n"></p><script>fetch("${origin}/api/orders").then((r) => r.json()).then((o) => { document.querySelector('#n').textContent = 'Orders: ' + o.count; });</script>`);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(null)));
  origin = `http://127.0.0.1:${srv.address().port}`;
  return { origin, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const PROJECT = {
  'package.json': '{"name":"shop-tests","private":true}',
  'playwright.config.ts': `import { defineConfig, devices } from '@playwright/test';
const signedIn = { storageState: 'playwright/.auth/user.json' };
export default defineConfig({
  testDir: './tests',
  use: { baseURL: process.env.BASE_URL },
  projects: [
    { name: 'setup', testMatch: /.*\\.setup\\.ts/ },
    { name: 'chromium', use: { ...devices['Desktop Chrome'], ...signedIn }, dependencies: ['setup'] },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], ...signedIn }, dependencies: ['setup'] },
  ],
});
`,
  'tests/auth.setup.ts': `import { expect, test as setup } from '@playwright/test';
setup('signs in once', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('User').fill(process.env.E2E_USERNAME ?? '');
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD ?? '');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
  await page.context().storageState({ path: 'playwright/.auth/user.json' });
});
`,
  'tests/orders.spec.ts': `import { expect, test } from '@playwright/test';
test('the page shows the number of orders', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Orders: 5')).toBeVisible();
});
`,
};

test('a real project that signs in once for all tests: it passes on the page, is stable, and catches a broken application', { skip: loadPlaywright() ? false : 'Playwright is not installed' }, async () => {
  const pw = path.dirname(require.resolve('playwright/package.json')), app = await shop();
  try {
    await withNpx(`const a = process.argv.slice(2); if (a[1] !== 'test') process.exit(0);
const r = require('child_process').spawnSync(process.execPath, [${JSON.stringify(path.join(pw, 'cli.js'))}, ...a.slice(1)], { stdio: 'inherit' }); process.exit(r.status === null ? 1 : r.status);`, async () => {
      const r = run(PROJECT, app.origin + '/'), creds = { username: 'anna', password: 'secret-pw' };
      const lib = path.join(path.dirname(r.meta.staging.dir), 'ts-run', 'node_modules', '@playwright', 'test');
      fs.mkdirSync(lib, { recursive: true });
      fs.writeFileSync(path.join(lib, 'package.json'), '{"name":"@playwright/test","version":"0.0.0","main":"index.js"}');
      fs.writeFileSync(path.join(lib, 'index.js'), `module.exports = require(${JSON.stringify(path.join(pw, 'test.js'))});`);
      ur.startTestRun(r, creds); await ended(r);
      const tr = r.meta.testRun;
      assert.equal(tr.state, 'passed', tr.error + '\n' + tr.tail);
      assert.deepEqual(tr.tests.map((t) => [t.title, t.project, !!t.helper, t.status]), [['signs in once', 'setup', true, 'expected'], ['the page shows the number of orders', 'chromium', false, 'expected']], 'the sign-in ran first, and one browser ran the test once');
      assert.deepEqual(tr.stability, { repeats: 2, checked: true, unstable: [] });
      assert.ok(!tr.tail.includes('secret-pw')); assert.ok(tr.hasReport);
      um.startMutation(r, creds, { max: 2 }); await until(() => r.meta.mutation.state !== 'running');
      const mu = r.meta.mutation;
      assert.deepEqual([mu.state, mu.error, mu.killed, mu.survived], ['done', null, 1, 0], JSON.stringify(mu)); assert.equal(mu.verdict, 'strong');
      assert.match(mu.log, /M1 killed +GET \/api\/orders count: 5 → 6/, 'the page calls its API by the full address, and the check sees it');
    });
  } finally { app.close(); }
});
