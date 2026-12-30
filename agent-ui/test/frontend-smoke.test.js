// The front end in a real browser: every tab of the app opens on a running server without a JavaScript error, shows
// its view, and the run details and a Full test render. public/js/*.js are classic scripts sharing one global scope, so
// a name clash or a typo breaks a tab silently; test/frontend-syntax.test.js only parses them. Skips where no
// Playwright is installed (the "browser" job of CI installs it).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadPlaywright } = require('../lib/pentest-browser');

const pw = loadPlaywright();
const APP = path.resolve(__dirname, '..');
let proc, base, dataDir, browser;
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); try { return { status: res.status, data: JSON.parse(t) }; } catch (_) { return { status: res.status, data: t }; }
};
async function finished(id) {
  for (let i = 0; i < 240; i++) {
    const run = (await call('GET', '/api/runs/' + id)).data;
    if (run.meta && run.meta.status !== 'running' && !run.meta.queued) return run;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('run did not finish');
}

before(async () => {
  if (!pw) return;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-front-'));
  const knowledge = path.join(dataDir, 'knowledge');
  fs.mkdirSync(knowledge);
  fs.mkdirSync(path.join(dataDir, 'runs'));
  fs.writeFileSync(path.join(dataDir, 'bugs.json'), '[]');
  // A Playwright test written from a description: no page is known, and its project is gone, so nothing can really start.
  fs.writeFileSync(path.join(dataDir, 'runs', 'written-1.json'), JSON.stringify({ meta: { id: 'written-1', agent: 'autotest', label: 'Autotests', layer: 'ui', stack: 'ts-playwright', ticket: 'Two links are on the list', status: 'done', startedAt: Date.now(), finishedAt: Date.now(), report: 'STATUS: AUTOTEST READY',
    files: [{ path: 'ts-playwright/tests/two.spec.ts', status: 'new' }], staging: { state: 'pending', dir: path.join(dataDir, 'gone') } }, events: [] }));
  fs.writeFileSync(path.join(dataDir, 'jira-sync.json'), JSON.stringify({ lastTry: Date.now(), lastOk: Date.now(), lastComments: Date.now(), added: 0, found: 0, error: '' }));
  fs.writeFileSync(path.join(dataDir, 'sources.json'), JSON.stringify({ knowledgeDir: knowledge, repos: [], api: { baseUrl: 'http://127.0.0.1:9', authHeader: 'Authorization', authValue: '', specs: [], readOnly: true } }));
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  proc = spawn(process.execPath, ['server.js'], { cwd: APP, env: { ...process.env, PORT: String(port), QA_DATA_DIR: dataDir, QA_SOURCES_FILE: '', JIRA_SYNC_MINUTES: '999999',
    QA_CLAUDE_CMD: path.join(__dirname, 'fixtures', 'fake-claude.js'), QA_VERIFIER: '0', QA_UI_FORM_HINTS: '0', QA_UI_PREFLIGHT: '0', QA_UI_SPLIT: '0', QA_UI_VERIFY: '0', QA_OSV: '0', QA_FT_ENV_CHECK: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (code) => reject(new Error('server exited early: ' + code)));
  });
  await call('POST', '/api/sources/specs/upload', { name: 'pets', text: fs.readFileSync(path.join(__dirname, 'fixtures', 'petstore.json'), 'utf8') });
  browser = await pw.chromium.launch();
});
after(async () => {
  if (browser) await browser.close();
  if (proc) proc.kill();
  if (dataDir) try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* temp */ }
});

/** A page that records every JavaScript error and failed request of the app itself. */
async function openApp(hash = '') {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('response', (r) => { if (r.url().startsWith(base) && r.status() >= 500) errors.push(`HTTP ${r.status()} ${r.url().slice(base.length)}`); });
  await page.goto(base + '/' + hash, { waitUntil: 'load' });
  await page.waitForFunction(() => typeof window.showTab === 'function');
  return { page, errors };
}

test('every tab opens without a JavaScript error and shows its view', { skip: !pw && 'no Playwright' }, async () => {
  const { page, errors } = await openApp();
  const views = await page.evaluate(() => VIEWS);
  assert.ok(views.length >= 20, 'the app lists its views: ' + views.join(', '));
  const broken = [];
  for (const v of views) {
    const before = errors.length;
    await page.evaluate((t) => showTab(t), v);
    await page.waitForTimeout(400);
    const state = await page.evaluate((t) => { const el = document.getElementById('view-' + t); return { exists: !!el, visible: !!el && !el.hidden && el.offsetParent !== null, title: document.getElementById('pageTitle').textContent, text: el ? el.innerText.trim().length : 0 }; }, v);
    if (!state.exists || !state.visible || !state.title || !state.text) broken.push(`${v}: ${JSON.stringify(state)}`);
    if (errors.length > before) broken.push(`${v}: ${errors.slice(before).join(' | ')}`);
  }
  await page.close();
  assert.deepEqual(broken, [], broken.join('\n'));
});

test('one product and no Jira: nothing invented is shown, and each "?" stands at the words of its own field', { skip: !pw && 'no Playwright' }, async () => {
  assert.deepEqual((await call('GET', '/api/agents')).data.filter((a) => ['core', 'svc', 'mcp'].includes(a.key)).map((a) => [a.label, !!a.spare]), [['Product', false], ['Product 2', true], ['Product 3', true]]);
  assert.deepEqual((await call('GET', '/api/test-flow/monitor')).data.projects, [], 'no example projects');
  const { page, errors } = await openApp();
  const show = async (v) => { await page.evaluate((t) => showTab(t), v); await page.waitForTimeout(500); return page.locator('#view-' + v).innerText(); };
  assert.match(await show('tfmonitor'), /No Jira project/);
  assert.doesNotMatch(await show('bugs'), /Product [23]|App [ABC]/);
  const wrong = await page.evaluate(() => [...document.querySelectorAll('label .tip')].filter((t) => { const l = t.closest('label'), f = l.querySelector('input:not([type=checkbox]):not([type=radio]),select,textarea'); return f && (f.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING); }).map((t) => t.closest('label').textContent.trim().slice(0, 40)));
  assert.deepEqual(wrong, []);
  await page.close();
  assert.deepEqual(errors, []);
});

test('a finished run shows its report, its skills and no error', { skip: !pw && 'no Playwright' }, async () => {
  const start = await call('POST', '/api/runs', { agent: 'planning', ticket: 'DEMO-1: registration with a password of at least 8 characters' });
  assert.equal(start.status, 201, JSON.stringify(start.data));
  const id = start.data.id;
  await finished(id);
  const { page, errors } = await openApp();
  // A run opens in the tab of its agent (Planning: the Test Flow tab).
  await page.evaluate(async (rid) => { showTab(TAB_OF('planning')); await open(rid); }, id);
  await page.waitForSelector('#result .rv-audit', { timeout: 10000 });
  const text = await page.locator('#result').innerText();
  assert.match(text, /Skills loaded: 3 of 3/);
  assert.match(text, /\[product\] P1|P1/);
  await page.close();
  assert.deepEqual(errors, []);
});

test('opening the app starts no run: a single finished run stays single, a chain started here goes on by itself', { skip: !pw && 'no Playwright' }, async () => {
  const runs = async () => (await call('GET', '/api/runs')).data;
  const before = (await runs()).length;
  assert.ok((await runs()).some((r) => r.agent === 'planning' && r.status === 'done' && !r.pushedTo), 'a finished run of a chain agent is there');
  const { page, errors } = await openApp(); // a browser that has never seen the app
  await page.waitForTimeout(6000);
  assert.deepEqual((await runs()).filter((r) => r.source === 'flow-auto'), []); assert.equal((await runs()).length, before);
  await page.evaluate(() => showTab('flow'));
  await page.fill('#flTask', 'DEMO-9: the account locks after 5 failed sign-ins');
  await page.click('#flGo');
  let next; for (let i = 0; i < 80 && !next; i++) { next = (await runs()).find((r) => r.agent === 'analysis' && r.source === 'flow-auto'); await new Promise((r) => setTimeout(r, 250)); }
  assert.ok(next, 'the chain went on to its second phase'); assert.match(next.ticket, /DEMO-9/);
  await page.close();
  assert.deepEqual(errors, []);
});

test('a Full test case renders through confirmation without an error', { skip: !pw && 'no Playwright' }, async () => {
  const created = await call('POST', '/api/fulltest', { task: 'DEMO-1: registration with a password of at least 8 characters', stages: { static: true, whitebox: false, design: true, api: true, ui: false } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.id;
  for (let i = 0; i < 240; i++) { const v = (await call('GET', '/api/fulltest/' + id)).data; if (['waiting', 'done', 'paused', 'failed'].includes(v.status)) break; await new Promise((r) => setTimeout(r, 250)); }
  const { page, errors } = await openApp();
  await page.evaluate(() => showTab('fulltest'));
  await page.waitForTimeout(800);
  const text = await page.locator('#view-fulltest').innerText();
  assert.match(text, /DEMO-1/, 'the case is listed');
  // From the page of one of its runs back to the test.
  const run = (await call('GET', '/api/fulltest/' + id)).data.stages.design.runId;
  await page.evaluate(async (rid) => { FT.sel = null; showTab(TAB_OF('design')); await open(rid); }, run);
  await page.click('[data-open-ft]'); await page.waitForTimeout(600);
  assert.deepEqual(await page.evaluate(() => [FT.sel, document.getElementById('view-fulltest').hidden]), [id, false]);
  // The run of the API track is called like the task on the list and in its heading; what the agent was told is its input.
  const api = (await call('GET', '/api/fulltest/' + id)).data.stages.api.runId;
  await page.evaluate(async (rid) => { showTab(TAB_OF('execution')); await open(rid); }, api);
  await page.waitForFunction((rid) => document.querySelector(`.item[data-id="${rid}"]`), api);
  assert.match(await page.locator(`.item[data-id="${api}"] b`).first().textContent(), /^DEMO-1: registration/);
  assert.match(await page.locator('#title').innerText(), /DEMO-1: registration/);
  assert.match(await page.evaluate(() => document.querySelector(PANEL[TAB_OF('execution')]).textContent), /Execute this test design on the test environment/);
  // The autotests of the case: how their writing ended, and a second try only when nothing is left to save.
  const rows = (result) => page.evaluate((r) => { const d = document.createElement('div'); d.innerHTML = ftAutotestsHtml({ confirm: { status: 'done' }, stages: { api: { status: 'done' }, ui: { status: 'skipped' } }, autotests: { api: { state: 'started', runId: 'x1', result: r } } });
    const row = d.querySelector('.ft-row'); return [row.querySelector('.ft-sub').textContent, [...row.querySelectorAll('button')].map((b) => b.textContent + (b.disabled ? ' (off)' : ''))]; }, result);
  assert.deepEqual(await rows({ text: 'Verified: every test passed twice. Not saved yet', ok: true, again: false }), ['Verified: every test passed twice. Not saved yet', ['Open run']]);
  assert.deepEqual(await rows({ text: 'Discarded', again: true }), ['Discarded', ['Open run', 'Create again']]);
  await page.close();
  assert.deepEqual(errors, []);
});

test('a Playwright test written from a description asks for the page it runs on', { skip: !pw && 'no Playwright' }, async () => {
  const start = async (url) => { const r = await call('POST', '/api/runs/written-1/test-run', { url }); return [r.status, r.data.error]; };
  assert.deepEqual(await start(''), [400, 'Enter the address of the page to test, for example https://test.example.com/login.']);
  assert.match((await start('https://anna:pw@test.example.com/'))[1], /without a user name or password/);
  assert.match((await start('ftp://test.example.com/'))[1], /Use an http\(s\) link/);
  const { page, errors } = await openApp();
  await page.evaluate(async () => { showTab('autotest'); await open('written-1'); });
  const field = page.getByLabel('Address of the page');
  await field.fill('https://test.example.com/orders', { timeout: 10000 }); await page.evaluate(() => reload('written-1'));
  assert.equal(await field.inputValue(), 'https://test.example.com/orders', 'what was typed stays when the run is drawn again');
  const sent = page.waitForRequest((r) => r.url().endsWith('/test-run')); await page.locator('#trRun').click();
  assert.equal((await sent).postDataJSON().url, 'https://test.example.com/orders');
  await page.getByText('The staged project is gone').waitFor({ timeout: 10000 }); // the address was accepted
  assert.equal((await call('GET', '/api/runs/written-1')).data.meta.url, undefined, 'a run that did not start keeps no address');
  assert.deepEqual(errors, []); await page.close();
});

test('autotests of a known defect: saved with the failing ones in quarantine, and the Suite runner says when they pass', { skip: !pw && 'no Playwright' }, async () => {
  const { page, errors } = await openApp();
  const id = '20260101000000-abcd', T = (row) => `tests/shares/test_share_password.py::test_password_of_wrong_length_creates_no_link[${row}]`, OK = 'tests/shares/test_share_password.py::test_link_opens';
  const failing = [T(1), T(73)], sent = [], released = [];
  const meta = { id, agent: 'autotest', layer: 'api', ticket: 'QA-1: limits of the share password', status: 'done', startedAt: 1, finishedAt: 2, reportStatus: 'AUTOTEST GOTOWY',
    report: '**Files:** `tests/shares/test_share_password.py` (created)', files: [{ path: 'tests/shares/test_share_password.py', status: 'new' }], staging: { state: 'pending' },
    verify: { state: 'defect', summary: '2 of 3 tests fail in the same way twice and the agent judges that the environment, not the test, is wrong.', failing,
      attempts: [{ round: 0, passed: 1, failed: 2, cases: [{ test: 'test_password_of_wrong_length_creates_no_link', verdict: 'DEFEKT ŚRODOWISKA', steps: [], expected: '412', actual: '201', cause: 'the length is not checked' }] },
        { round: 0, passed: 0, failed: 2, only: ['test_password_of_wrong_length_creates_no_link'], count: 2 }] } };
  await page.route('**/api/runs/' + id, (r) => r.fulfill({ json: { meta, events: [] } }));
  await page.route(`**/api/runs/${id}/autotests/save`, (r) => { sent.push(r.request().postDataJSON()); meta.staging = { state: 'saved', known: failing }; return r.fulfill({ json: { ok: true, files: meta.files, quarantined: 2 } }); });
  await page.evaluate(async (rid) => { showTab('autotest'); atSetSub('write'); await open(rid); }, id);
  const panel = page.locator(await page.evaluate(() => PANEL.autotest));
  let text = await panel.innerText();
  assert.match(text, /ENVIRONMENT DEFECT/); assert.match(text, /only the 2 that failed/); assert.match(text, /The 2 failing tests go to quarantine/);
  assert.doesNotMatch(text, /DEFEKT|ŚRODOWISKA|GOTOWY/, 'the words of the layout are shown in English');
  assert.equal(await page.locator('#stSave').count(), 0, 'not as ordinary tests');
  await page.click('#stSaveKnown');
  await page.waitForFunction((p) => /Saved to autotests\//.test(document.querySelector(p).innerText), await page.evaluate(() => PANEL.autotest));
  assert.deepEqual(sent, [{ knownDefect: true }]);
  assert.match(await panel.innerText(), /2 of the tests cover a known defect and went to quarantine until it is fixed/);

  // The suite: failures of a known defect are expected; once they pass, the tests can be released.
  const run = (results) => ({ id: 'r1', status: 'done', startedAt: 10, finishedAt: 2010, targets: ['tests/shares/test_share_password.py'], total: 3, results, messages: {}, output: '' });
  let results = { [T(1)]: 'failed', [T(73)]: 'failed', [OK]: 'passed' }, passing = false;
  await page.route('**/api/suite', (r) => r.fulfill({ json: { tests: [T(1), T(73), OK].map((x) => ({ id: x, file: x.split('::')[0], name: x.split('::')[1].split('[')[0], param: (x.match(/\[(.*)\]/) || [])[1] || '', markers: ['INTEGRATION'] })),
    last: Object.fromEntries(Object.entries(results).map(([k, outcome]) => [k, { outcome, at: 20 }])), run: { id: 'r1', status: 'done' }, quarantine: failing.filter((x) => !released.includes(x)).map((x) => ({ id: x, reason: 'Known defect: expected 412, got 201', at: 15, defect: true, ...(passing ? { passing } : {}) })) } }));
  await page.route('**/api/suite/run', (r) => r.fulfill({ json: { run: run(results) } }));
  await page.route('**/api/suite/history', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/suite/quarantine', (r) => { if (r.request().method() === 'DELETE') released.push(r.request().postDataJSON().id); return r.fulfill({ json: { quarantine: [] } }); });
  await page.evaluate(async () => { SU.run = null; atSetSub('suite'); await loadSuite(); });
  text = await page.locator('#sDetail').innerText();
  assert.match(text, /Passed, except the quarantine/i); assert.match(text, /1 passed, 2 failed \(2 in quarantine\)/); assert.match(text, /because of a known defect: that does not turn a push red/);
  assert.equal((text.match(/KNOWN DEFECT/g) || []).length, 2); assert.equal(await page.locator('[data-su-release]').count(), 0);
  results = { [T(1)]: 'passed', [T(73)]: 'passed', [OK]: 'passed' }; passing = true;
  await page.evaluate(async () => { SU.run = null; await loadSuite(); });
  text = await page.locator('#sDetail').innerText();
  assert.match(text, /All passed/i); assert.match(text, /2 tests of a known defect pass now: the defect looks fixed/);
  await page.click('[data-su-release]');
  await page.waitForFunction(() => !document.querySelector('[data-su-release]'));
  assert.deepEqual(released, failing);
  await page.close();
  assert.deepEqual(errors, []);
});
