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
  await page.close();
  assert.deepEqual(errors, []);
});
