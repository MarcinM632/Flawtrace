// Runs the TypeScript Playwright project an UI Tests run produced, on the real page, and keeps the evidence:
// a Playwright HTML report with every step, a screenshot after each step, a video and a trace per test.
// The project is copied to <work dir>/ts-run first, so node_modules, reports and the saved session never end up in the
// staging copy that "Save to repo" copies from. The login is given per run and lives only in the environment of the child process.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { persist } = require('./store');
const { scrub } = require('./uitest');
const usersLib = require('./ui-users');

const FOLDER = 'ts-playwright';
const INSTALL_MS = 5 * 60000, BROWSER_MS = 10 * 60000, TEST_MS = Number(process.env.QA_UI_TEST_MIN || 10) * 60000;
const TAIL = 6000;
const active = new Map(); // run id -> { proc }

const httpErr = (code, message) => Object.assign(new Error(message), { code });
const runDir = (meta) => path.join(path.dirname(meta.staging.dir), 'ts-run');
const reportDir = (meta) => path.join(runDir(meta), 'flawtrace-report');

const browsers = require('./browsers');
/** Overrides only the evidence settings of the generated config: everything on, no retries (a flaky test must show).
 *  Runs the chosen desktop browsers (UITEST_BROWSERS) and/or mobile devices (UITEST_DEVICE, e.g. iphone,pixel) — the
 *  same test on Chromium/Firefox/WebKit and on emulated phones/tablets. Accepts a browser list or a projects snippet. */
const configSource = (projectsOrList) => { const projects = Array.isArray(projectsOrList) ? browsers.projectsSnippet(projectsOrList) : String(projectsOrList); return `import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

${browsers.projectsCode(projects)}
export default defineConfig({
  ...base,
  retries: 0,
  timeout: 20000,            // a failing test should fail in seconds, not wait 30 s per step
  expect: { timeout: 5000 },
  outputDir: 'test-results',
  reporter: [['list'], ['json', { outputFile: 'flawtrace-results.json' }], ['html', { outputFolder: 'flawtrace-report', open: 'never' }]],
  use: { ...base.use, actionTimeout: 8000, screenshot: 'on', video: 'on', trace: 'on' },
  projects,
});
`; };
/** The stability check: the same projects, the evidence off (no screenshots, video or trace), so repeats are fast. */
const stabilityConfigSource = () => `import { defineConfig } from '@playwright/test';
import evidence from './flawtrace.config';

export default defineConfig({
  ...evidence,
  reporter: [['list'], ['json', { outputFile: 'flawtrace-stability.json' }]],
  outputDir: 'test-results-stability',
  use: { ...evidence.use, screenshot: 'off', video: 'off', trace: 'off' },
});
`;
/** How many more times a passing test runs before it counts as stable (QA_UI_REPEAT, default 2; 0 = no check). */
const repeats = () => { const n = Number(process.env.QA_UI_REPEAT ?? 2); return Number.isFinite(n) ? Math.max(0, Math.min(10, Math.floor(n))) : 2; };

/**
 * The tests that did not pass every repeat: { title, project, passed, of, error }. A test that passed in the evidence run
 * and fails in a repeat depends on timing, order or data an earlier run left behind: it would fail in CI now and then.
 */
function unstable(parsed) {
  const by = new Map();
  for (const t of (parsed && parsed.tests) || []) {
    const k = t.project + '\u0000' + t.title;
    const x = by.get(k) || { title: t.title, project: t.project, passed: 0, of: 0, error: '' };
    x.of++;
    if (t.status === 'expected') x.passed++; else if (!x.error) x.error = t.error;
    by.set(k, x);
  }
  return [...by.values()].filter((x) => x.passed < x.of);
}

// Domyślny wariant (chromium) — używany przez naprawę testu (ui-fix) i sprawdzany przez testy.
const CONFIG_SOURCE = configSource(['chromium']);

/** Environment of the test process: the page and the login the generated tests read. Never the app's own secrets. */
function testEnv(meta, creds, base = process.env) {
  /** @type {any} */
  const env = { ...base, BASE_URL: new URL(meta.url).origin, FORCE_COLOR: '0' };
  delete env.CI;
  return Object.assign(env, usersLib.env(creds)); // E2E_USERNAME, E2E_PASSWORD, and _2, _3 ... for the other users
}

const ANSI = /\x1b\[[0-9;]*m/g;
/**
 * Playwright JSON report -> counts and one row per test. A project that the tests wait for (a sign-in) is a row marked
 * helper: it is no test, so it does not count as a passed one, but its failure is a failure of the run.
 */
function parseResults(json) {
  const tests = [];
  const helpers = new Set(((json && json.config && json.config.projects) || []).filter((p) => p.metadata && p.metadata.flawtrace === 'helper').map((p) => p.name));
  const walk = (suite, file) => {
    for (const spec of suite.specs || []) {
      for (const t of spec.tests || []) {
        const results = t.results || [];
        const last = results[results.length - 1] || {};
        tests.push({
          title: spec.title, file: spec.file || file || suite.file || '', project: t.projectName || '',
          ...(helpers.has(t.projectName) ? { helper: true } : {}),
          status: t.status, ms: results.reduce((s, x) => s + (x.duration || 0), 0),
          error: last.error && last.error.message ? String(last.error.message).replace(ANSI, '').split('\n').slice(0, 6).join('\n').slice(0, 600) : '',
        });
      }
    }
    for (const s of suite.suites || []) walk(s, s.file || file);
  };
  for (const s of (json && json.suites) || []) walk(s, s.file);
  const st = (json && json.stats) || {};
  const done = tests.filter((t) => t.helper && t.status === 'expected').length;
  return { stats: { passed: (st.expected || 0) - done, failed: st.unexpected || 0, flaky: st.flaky || 0, skipped: st.skipped || 0, total: tests.filter((t) => !t.helper).length }, tests };
}

/** The words for a run whose tests never started, because a step of the project before them failed; '' when none did. */
const stepFailed = (tests) => (tests.some((x) => x.helper && x.status === 'unexpected') ? 'The step before the tests failed (usually the sign-in), so the tests could not run.' : '');

/** One child process with a time limit; stdout and stderr go to onData. Resolves { code, timedOut }. */
/** @param {string} cmd @param {string[]} args @param {{ cwd?: string, env?: object, ms?: number, onData?: Function, onProc?: Function }} opts */
function exec(cmd, args, { cwd, env, ms, onData, onProc }) {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const proc = spawn(win ? 'cmd' : cmd, win ? ['/c', cmd, ...args] : args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    if (onProc) onProc(proc);
    let timedOut = false, done = false;
    const kill = () => { if (win) spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); else proc.kill('SIGKILL'); };
    const timer = setTimeout(() => { timedOut = true; kill(); }, ms);
    const end = (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, timedOut }); };
    proc.stdout.on('data', (c) => onData(c.toString('utf8')));
    proc.stderr.on('data', (c) => onData(c.toString('utf8')));
    proc.on('error', (e) => { onData(`\n[could not start ${cmd}: ${e.message}]\n`); end(-1); });
    proc.on('close', (code) => end(code));
  });
}

/** Starts the run in the background; progress is in meta.testRun, which the UI polls. */
function startTestRun(r, creds, page = '') {
  const m = r.meta;
  if (m.agent !== 'autotest' || m.stack !== 'ts-playwright') throw httpErr(400, 'Only a TypeScript Playwright project can be run here.');
  if (m.status !== 'done') throw httpErr(409, 'Wait until the test is written.');
  const project = m.staging && path.join(m.staging.dir, FOLDER);
  if (!project || !fs.existsSync(project)) throw httpErr(410, 'The staged project is gone, so there is nothing to run. Accept the UI run again.');
  if (!page && !m.url) throw httpErr(400, 'Enter the address of the page to test.');
  if (active.has(m.id)) throw httpErr(409, 'The test is already running.');
  const secrets = usersLib.passwords(creds);
  if (m.mutation && m.mutation.state === 'running') throw httpErr(409, 'The mutation check is running on this project. Wait until it ends.');
  if (page) m.url = page; // a test written from a description gets its page here; it stays with the run
  m.testFix = null; // a new run starts a new question; an older patch no longer belongs to it
  m.mutation = null; // so does an older mutation check: the project may have changed
  /** @type {any} */
  const tr = m.testRun = { state: 'preparing', startedAt: Date.now(), finishedAt: null, stats: null, tests: [], tail: '', error: null, hasReport: false, withLogin: usersLib.hasLogin(creds) };
  const entry = { proc: null, cancelled: false };
  active.set(m.id, entry);
  const log = (s) => { tr.tail = scrub((tr.tail + s).replace(ANSI, ''), secrets).slice(-TAIL); };
  const set = (state) => { tr.state = state; persist(r); };
  const fail = (msg) => { tr.error = msg; tr.state = 'error'; };

  (async () => {
    try {
      const dir = runDir(m);
      fs.mkdirSync(dir, { recursive: true });
      // Fresh sources every time, but keep node_modules; old evidence is replaced by the new run.
      for (const f of fs.readdirSync(project)) {
        if (['node_modules', 'test-results', 'playwright-report', 'flawtrace-report', 'playwright'].includes(f)) continue;
        fs.cpSync(path.join(project, f), path.join(dir, f), { recursive: true, force: true });
      }
      for (const old of ['flawtrace-report', 'test-results', 'flawtrace-results.json', 'playwright']) fs.rmSync(path.join(dir, old), { recursive: true, force: true });
      // Desktop (UITEST_BROWSERS) i/lub mobile (UITEST_DEVICE, np. "iphone,pixel"). Natywne apki iOS/Android to osobny
      // silnik (Appium/symulatory, farma urządzeń) — tu testujemy aplikację webową na emulowanych urządzeniach.
      const plan = browsers.devicePlan({ browsers: process.env.UITEST_BROWSERS || '', devices: m.device || process.env.UITEST_DEVICE || '', browsersSet: 'UITEST_BROWSERS' in process.env });
      const browserList = plan.install;
      fs.writeFileSync(path.join(dir, 'flawtrace.config.ts'), configSource(plan.projectsSnippet));
      const env = testEnv(m, creds);
      const base = { cwd: dir, env, onData: log, onProc: (p) => { entry.proc = p; } };

      if (!fs.existsSync(path.join(dir, 'node_modules'))) {
        set('installing'); log('> npm install\n');
        const i = await exec('npm', ['install', '--no-audit', '--no-fund'], { ...base, ms: INSTALL_MS });
        if (entry.cancelled) return;
        if (i.code !== 0) return fail(i.timedOut ? 'npm install timed out.' : 'npm install failed. See the output.');
      }
      set('installing'); log('> npx playwright install ' + browserList.join(' ') + '\n');
      const b = await exec('npx', ['playwright', 'install', ...browserList], { ...base, ms: BROWSER_MS });
      if (entry.cancelled) return;
      if (b.code !== 0) return fail(b.timedOut ? 'Downloading the browser timed out.' : 'Could not install the browser. See the output.');

      set('running'); log('> npx playwright test\n');
      const t = await exec('npx', ['playwright', 'test', '-c', 'flawtrace.config.ts'], { ...base, ms: TEST_MS });
      if (entry.cancelled) return;
      let parsed = null;
      try { parsed = parseResults(JSON.parse(fs.readFileSync(path.join(dir, 'flawtrace-results.json'), 'utf8'))); } catch (_) { /* no JSON: the run did not get as far as running tests */ }
      tr.hasReport = fs.existsSync(path.join(reportDir(m), 'index.html'));
      if (!parsed) return fail(t.timedOut ? `The test run timed out after ${TEST_MS / 60000} min.` : 'The tests did not run. See the output.');
      for (const x of parsed.tests) x.error = scrub(x.error, secrets); // Playwright's call log can quote a typed value
      Object.assign(tr, parsed);
      tr.state = parsed.stats.failed || t.timedOut || !parsed.stats.total ? 'failed' : 'passed';
      // Samonaprawianie: gdy test padł, klasyfikacja awarii doradza odtworzyć z intencji (zmiana UI) albo załatać.
      const before = stepFailed(parsed.tests);
      if (before) tr.error = before + (tr.withLogin ? '' : ' No login was given: type it above and run again.');
      else if (tr.state === 'failed' && parsed.stats.failed) {
        const bad = (parsed.tests || []).filter((x) => x.status !== 'passed' && x.error).map((x) => x.error);
        tr.selfHeal = require('./self-heal').recommend({ failures: bad, hasIntent: !!require('./self-heal').intentFrom(m) });
      }
      // Stable? A passing test runs again without evidence; one that fails in a repeat is not saved as a regression test
      // without the tester seeing it. Data: the tests make their data unique at run time (lib/uitest.buildFlow).
      const n = repeats();
      if (tr.state === 'passed' && n > 0) {
        set('stability'); log(`> npx playwright test --repeat-each=${n} (stability)\n`);
        fs.writeFileSync(path.join(dir, 'flawtrace.stability.config.ts'), stabilityConfigSource());
        fs.rmSync(path.join(dir, 'flawtrace-stability.json'), { force: true });
        const st = await exec('npx', ['playwright', 'test', '-c', 'flawtrace.stability.config.ts', `--repeat-each=${n}`], { ...base, ms: TEST_MS });
        if (entry.cancelled) return;
        let rep = null;
        try { rep = parseResults(JSON.parse(fs.readFileSync(path.join(dir, 'flawtrace-stability.json'), 'utf8'))); } catch (_) { /* below */ }
        tr.state = 'passed'; // the repeats are over; only an unstable test takes the result back
        if (!rep) tr.stability = { repeats: n, checked: false, note: st.timedOut ? 'The repeats timed out.' : 'The repeats did not run.' };
        else {
          for (const x of rep.tests) x.error = scrub(x.error, secrets);
          const bad = unstable(rep);
          tr.stability = { repeats: n, checked: true, unstable: bad };
          if (bad.length) { tr.state = 'flaky'; tr.error = `${bad.length} test(s) passed the first time and failed in a repeat: timing, order or data left by an earlier run.`; }
        }
      }
      if (t.timedOut) tr.error = `Stopped after ${TEST_MS / 60000} min (QA_UI_TEST_MIN).`;
      else if (!parsed.stats.total && !before) tr.error = 'No tests were found to run.';
    } catch (e) {
      fail('Could not run the test: ' + ((e && e.message) || e));
    } finally {
      active.delete(m.id);
      if (!entry.cancelled) { tr.finishedAt = Date.now(); persist(r); }
    }
  })();
  return tr;
}

/** A run saved as busy by a server that has since restarted is not running: say so instead of showing it forever. */
function reconcile(meta) {
  const tr = meta.testRun;
  if (tr && ['preparing', 'installing', 'running', 'stability'].includes(tr.state) && !active.has(meta.id)) { tr.state = 'error'; tr.error = tr.error || 'Interrupted: the server restarted while the test was running.'; tr.finishedAt = tr.finishedAt || Date.now(); }
}

function cancelTestRun(r) {
  const e = active.get(r.meta.id);
  if (!e) throw httpErr(409, 'No test is running.');
  e.cancelled = true;
  if (e.proc) { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(e.proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); else e.proc.kill('SIGKILL'); }
  const tr = r.meta.testRun; tr.state = 'cancelled'; tr.finishedAt = Date.now(); active.delete(r.meta.id); persist(r);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webm': 'video/webm', '.zip': 'application/zip', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

/** The file of the HTML report for a relative URL path, or '' when it is outside the report folder or missing. */
function reportFile(meta, rel) {
  if (!meta.staging) return '';
  const base = path.resolve(reportDir(meta));
  let r; try { r = decodeURIComponent(rel || ''); } catch (_) { return ''; }
  const file = path.resolve(base, r.replace(/^\/+/, '') || 'index.html');
  if (file !== base && !file.startsWith(base + path.sep)) return '';
  try { return fs.statSync(file).isFile() ? file : ''; } catch (_) { return ''; }
}

/** Serves one report file, with Range support (a video cannot be seeked without it). Returns false when there is no such file. */
function serveReport(req, res, meta, rel) {
  const file = reportFile(meta, rel);
  const type = file && MIME[path.extname(file).toLowerCase()];
  if (!file || !type) return false;
  const size = fs.statSync(file).size;
  // The report's pages hold what the agent's test code and the tested site put there: an HTML or SVG file runs in a
  // sandbox (an origin of its own), so a script in it cannot call this app's API or read its storage.
  const sandbox = /^(text\/html|image\/svg)/.test(type) ? { 'Content-Security-Policy': 'sandbox allow-scripts allow-popups allow-downloads allow-forms' } : {};
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return true; }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', ...sandbox });
    fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res); // the file pruned meanwhile
    return true;
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', ...sandbox });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}

module.exports = { CONFIG_SOURCE, configSource, stabilityConfigSource, unstable, repeats, cancelTestRun, exec, parseResults, reconcile, reportFile, serveReport, startTestRun, stepFailed, testEnv };
