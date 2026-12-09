// Saved autotests for push rules: the tests already accepted into autotests/ run on every push a rule matches.
//  - API tests: the Python suite in autotests/tests (whole suite, or the files the rule picks), on the environment
//    selected in the app, with the same secrets, environment lock and Hedge guard as Test suite > Run.
//  - UI tests: the TypeScript Playwright project in autotests/ts-playwright, on the page address of the rule (BASE_URL),
//    with the rule's login. Run in a copy under <data>/ci/ui-suite so node_modules and reports stay out of autotests/.
// Both are async and report { state: 'passed'|'failed'|'error', passed, failed, total, text, failures }.
// "busy" means the environment or the suite runner is in use: the caller tries again on its next tick.
const fs = require('fs');
const path = require('path');

const UI_FOLDER = 'ts-playwright';
const SKIP_COPY = new Set(['node_modules', 'test-results', 'playwright-report', 'flawtrace-report', 'playwright', '.git']);

function create({ autotestRepo, dataDir, suiteLib, uiRun, scrub = (s) => s }) {
  const uiProject = () => path.join(autotestRepo, UI_FOLDER);

  /** What can be chosen in a rule: the Python test files and whether a UI project exists. */
  function list() {
    const api = [];
    const walk = (dir) => {
      let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of ents) {
        if (e.name === '__pycache__' || e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/^test_.*\.py$|_test\.py$/.test(e.name)) api.push(path.relative(autotestRepo, p).split(path.sep).join('/'));
      }
    };
    walk(path.join(autotestRepo, 'tests'));
    const ui = fs.existsSync(path.join(uiProject(), 'playwright.config.ts'));
    let uiSpecs = 0;
    if (ui) { const w = (d) => { let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; } for (const e of ents) { if (SKIP_COPY.has(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) w(p); else if (/\.spec\.ts$/.test(e.name)) uiSpecs++; } }; w(uiProject()); }
    return { api: api.sort(), ui, uiSpecs, uiFolder: UI_FOLDER };
  }

  /** The Python suite. targets: [] = every file in tests/. */
  async function runApi(targets) {
    const files = list().api;
    const want = targets && targets.length ? targets.filter((t) => files.includes(t)) : ['tests/'];
    if (!want.length) return { state: 'error', passed: 0, failed: 0, total: 0, text: 'none of the chosen API test files is in autotests/tests any more' };
    if (!files.length) return { state: 'error', passed: 0, failed: 0, total: 0, text: 'there are no saved API tests in autotests/tests' };
    let run;
    try { run = await suiteLib.startSuiteRun(want); } catch (e) {
      if (e.code === 409 && /already in progress|busy/i.test(e.message)) return { busy: e.message };
      return { state: 'error', passed: 0, failed: 0, total: 0, text: e.message };
    }
    while (!run.finishedAt) await new Promise((r) => setTimeout(r, 2000));
    const res = Object.entries(run.results);
    const bad = res.filter(([, o]) => o === 'failed' || o === 'error');
    const passed = res.filter(([, o]) => o === 'passed').length;
    const flaky = res.filter(([, o]) => o === 'flaky').map(([id]) => id);
    const failures = bad.slice(0, 10).map(([id]) => ({ test: id, why: String((run.messages[id] || '').split('\n')[0]).slice(0, 300) }));
    if (run.status === 'cancelled') return { state: 'error', passed, failed: bad.length, total: res.length, text: 'the API test run was cancelled', failures };
    if (run.error && !res.length) return { state: 'error', passed, failed: bad.length, total: res.length, text: run.error, failures };
    if (!res.length) return { state: 'error', passed: 0, failed: 0, total: 0, text: 'no API test ran (see Test suite > History)', failures };
    return { state: bad.length ? 'failed' : 'passed', passed, failed: bad.length, total: res.length, text: `API autotests: ${passed} passed, ${bad.length} failed` + (flaky.length ? `, ${flaky.length} flaky (failed, then passed alone: ${flaky.slice(0, 3).join(', ')}${flaky.length > 3 ? ', …' : ''})` : '') + (run.error ? ` (${run.error})` : ''), failures, flaky: flaky.length, suiteRunId: run.id };
  }

  /** The Playwright UI project on the rule's page. One at a time. */
  let uiBusy = false;
  async function runUi({ url, username, password }) {
    if (!list().ui) return { state: 'error', passed: 0, failed: 0, total: 0, text: `there is no saved UI test project in autotests/${UI_FOLDER}` };
    if (!url) return { state: 'error', passed: 0, failed: 0, total: 0, text: 'UI autotests need the page address in the rule' };
    if (uiBusy) return { busy: 'another push is running the UI autotests' };
    uiBusy = true;
    const dir = path.join(dataDir, 'ci', 'ui-suite');
    let tail = '';
    const secretsList = password ? [password] : [];
    const log = (s) => { tail = scrub((tail + s).replace(/\x1b\[[0-9;]*m/g, ''), secretsList).slice(-4000); };
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (const f of fs.readdirSync(dir)) if (f !== 'node_modules') fs.rmSync(path.join(dir, f), { recursive: true, force: true });
      for (const f of fs.readdirSync(uiProject())) if (!SKIP_COPY.has(f)) fs.cpSync(path.join(uiProject(), f), path.join(dir, f), { recursive: true, force: true });
      fs.writeFileSync(path.join(dir, 'flawtrace.config.ts'), uiRun.configSource(['chromium']));
      const env = uiRun.testEnv({ url }, { username, password });
      const base = { cwd: dir, env, onData: log };
      if (!fs.existsSync(path.join(dir, 'node_modules'))) {
        const i = await uiRun.exec('npm', ['install', '--no-audit', '--no-fund'], { ...base, ms: 5 * 60000 });
        if (i.code !== 0) return { state: 'error', passed: 0, failed: 0, total: 0, text: 'npm install of the UI test project failed', tail };
      }
      const b = await uiRun.exec('npx', ['playwright', 'install', 'chromium'], { ...base, ms: 10 * 60000 });
      if (b.code !== 0) return { state: 'error', passed: 0, failed: 0, total: 0, text: 'could not install the browser for the UI autotests', tail };
      const t = await uiRun.exec('npx', ['playwright', 'test', '-c', 'flawtrace.config.ts'], { ...base, ms: 20 * 60000 });
      let parsed = null;
      try { parsed = uiRun.parseResults(JSON.parse(fs.readFileSync(path.join(dir, 'flawtrace-results.json'), 'utf8'))); } catch (_) { /* below */ }
      if (!parsed) return { state: 'error', passed: 0, failed: 0, total: 0, text: t.timedOut ? 'the UI autotests timed out' : 'the UI autotests did not run', tail };
      const s = parsed.stats;
      const failures = parsed.tests.filter((x) => x.status !== 'passed' && x.status !== 'skipped').slice(0, 10).map((x) => ({ test: x.title, why: String(x.error || x.status).split('\n')[0].slice(0, 300) }));
      if (!s.total) return { state: 'error', passed: 0, failed: 0, total: 0, text: 'no UI test was found to run', tail };
      return { state: s.failed || t.timedOut ? 'failed' : 'passed', passed: s.passed, failed: s.failed, total: s.total, text: `UI autotests: ${s.passed} passed, ${s.failed} failed${s.flaky ? `, ${s.flaky} flaky` : ''}`, failures };
    } catch (e) {
      return { state: 'error', passed: 0, failed: 0, total: 0, text: 'could not run the UI autotests: ' + ((e && e.message) || e), tail };
    } finally { uiBusy = false; }
  }

  return { list, runApi, runUi };
}

module.exports = { create, UI_FOLDER };
