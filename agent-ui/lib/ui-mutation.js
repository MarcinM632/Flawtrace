// Does the generated UI test catch a broken app? Mutation testing of a TypeScript Playwright project, from the app.
//
// The project already passed on the page (lib/ui-run). Now it runs again through lib/mutation-proxy: the proxy sits
// between the browser and the page (BASE_URL = proxy), records the answers of the app, then breaks ONE thing per run
// (a save or a delete that is refused, a list that comes back empty, another text, number or flag, an error turned into
// success), first of all in what the scenario itself changes. A test that still passes with the app broken does not check
// that thing. The result goes to meta.mutation:
//   score    killed / (killed + survived), in %
//   survivors per endpoint: what the tests never look at
//   verdict  strong when the tests notice every fault of the scenario itself (a refused save, an empty list, another text
//            than the one typed), weak when they miss one. A scenario that writes nothing: strong from 60%, weak below.
//            none when no mutant reached the tests (they do not use BASE_URL, or the page makes no API call the proxy
//            could change)
//   tail     for a check that could not start or end: what the tests said
// Fast settings: one browser, no screenshots, video or trace, a small number of mutants (QA_UI_MUTANTS, default 12).
const fs = require('fs');
const path = require('path');
const { persist } = require('./store');
const { scrub } = require('./uitest');
const uiRun = require('./ui-run');
const mutation = require('./mutation-proxy');
const browsers = require('./browsers');

const STRONG = 60;
const active = new Map(); // run id -> true
const httpErr = (code, message) => Object.assign(new Error(message), { code });
const runDir = (meta) => path.join(path.dirname(meta.staging.dir), 'ts-run');

const CONFIG = `import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

// Written by Flawtrace for the mutation check: the same tests, fast, one browser, no evidence files.
${browsers.projectsCode(browsers.projectsSnippet(['chromium']))}
export default defineConfig({
  ...base,
  retries: 0,
  timeout: 20000,
  expect: { timeout: 5000 },
  outputDir: 'mutation-results',
  reporter: 'line',
  use: { ...base.use, actionTimeout: 8000, screenshot: 'off', video: 'off', trace: 'off' },
  projects,
});
`;

/** The address of the API from Sources, when the page and its API are on different hosts: its answers go through the proxy too. */
function apiElsewhere(url) {
  try { const api = new URL(String((require('./sources').read().api || {}).baseUrl || '')).origin; return /^http/.test(api) && api !== new URL(url).origin ? [api] : []; } catch (_) { return []; }
}

const verdictOf = (res) => {
  if (res.score == null) return 'none';
  const m = res.main || {};
  return (m.killed || m.survived ? !m.survived : res.score >= STRONG) ? 'strong' : 'weak';
};
/** The end of the output of a suite that failed when nothing was broken: the reason, without colours and secrets. */
const tailOf = (res, clean) => clean(String((res.baseline && res.baseline.tail) || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '\n')).trim().slice(-2500);

/** Starts the mutation check of a passed ts-playwright run. creds: the page login, only for this process. */
function startMutation(r, creds, { max = Number(process.env.QA_UI_MUTANTS) || 12, runner = mutation.run } = {}) {
  const m = r.meta;
  if (m.agent !== 'autotest' || m.stack !== 'ts-playwright') throw httpErr(400, 'Only a TypeScript Playwright project can be checked here.');
  if (!m.testRun || m.testRun.state !== 'passed') throw httpErr(409, 'Run the test on the page first: only a passing test can be checked against a broken app.');
  if (!m.url) throw httpErr(400, 'This run has no page address.');
  if (active.has(m.id)) throw httpErr(409, 'The mutation check is already running.');
  const dir = runDir(m);
  if (!fs.existsSync(path.join(dir, 'node_modules'))) throw httpErr(409, 'The project is not installed any more. Run the test on the page again first.');
  const secrets = require('./ui-users').passwords(creds);
  const mu = m.mutation = { state: 'running', startedAt: Date.now(), finishedAt: null, done: 0, total: null, score: null, killed: 0, survived: 0, notReached: 0, survivors: {}, verdict: '', error: null, tail: '', log: '' };
  active.set(m.id, true);
  persist(r);
  (async () => {
    try {
      fs.writeFileSync(path.join(dir, 'flawtrace-mutation.config.ts'), CONFIG);
      const res = await runner({
        target: new URL(m.url).origin, page: new URL(m.url).pathname, also: apiElsewhere(m.url), cmd: 'npx playwright test -c flawtrace-mutation.config.ts', cwd: dir, envVar: 'BASE_URL',
        env: uiRun.testEnv(m, creds), max, timeoutMs: Number(process.env.QA_UI_TEST_MIN || 10) * 60000,
        log: (line) => { mu.log = scrub((mu.log + line + '\n'), secrets).slice(-4000); const n = /^M\d+\s/.test(line); if (n) mu.done += 1; const t = line.match(/(\d+) mutant\(s\)/); if (t) mu.total = Number(t[1]); },
      });
      if (res.error) { mu.state = 'error'; mu.error = res.error; mu.tail = tailOf(res, (t) => scrub(t, secrets)); return; }
      Object.assign(mu, { score: res.score, killed: res.killed, survived: res.survived, notReached: res.notReached, refused: res.refused || 0, main: res.main || null, survivors: res.survivors || {}, endpoints: res.baseline.endpoints });
      mu.verdict = verdictOf(res);
      mu.state = 'done';
      if (mu.verdict === 'none') mu.error = res.baseline.endpoints ? 'No mutant reached the tests.' : 'The tests made no API call through the proxy: the page has no API answers to change, or it calls an API at another address (type that address in Sources > API), or the tests do not open the page through BASE_URL.';
    } catch (e) {
      mu.state = 'error'; mu.error = 'The mutation check failed: ' + ((e && e.message) || e);
    } finally {
      active.delete(m.id);
      mu.finishedAt = Date.now();
      persist(r);
    }
  })();
  return mu;
}

/** A check saved as running by a server that has since restarted is not running. */
function reconcile(meta) {
  const mu = meta.mutation;
  if (mu && mu.kind !== 'api' && mu.state === 'running' && !active.has(meta.id)) { mu.state = 'error'; mu.error = 'Interrupted by a restart of the app.'; }
}

module.exports = { startMutation, reconcile, verdictOf, tailOf, CONFIG, STRONG };
