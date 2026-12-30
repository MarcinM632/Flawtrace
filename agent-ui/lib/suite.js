// Test suite: lista testów z repo (z cache), uruchamianie wybranych, historia wyników, edycja pliku.
const path = require('path');
const { capAppend } = require('./buffers');
const fs = require('fs');
const { spawn } = require('child_process');
const crypto = require('crypto');
const { AUTOTEST_REPO, DATA_DIR } = require('./config');
const { snapTests } = require('./autotest-repo');
const envLock = require('./env-lock');
const pace = require('./pace');

// Treść żądania jako UTF-8 (bez rozcinania znaków wielobajtowych na granicy chunków). Zbyt duże ciało
// kończy się pustym obiektem zamiast wiszącego żądania.
// ---------------------------------------------------------------------------------------------
// Test suite: testy, które JUŻ są w autotests/. Lista z checkboxami, uruchamianie wybranych, historia wyników
// i edycja pliku. Działa na prawdziwym repo (to testy zatwierdzone), bez agenta i bez pętli poprawek.
// ---------------------------------------------------------------------------------------------
const SUITE_FILE = path.join(DATA_DIR, 'suite-results.json');
const suite = { last: {}, runs: [] }; // last: nodeid -> { outcome, at }, runs: podsumowania ostatnich uruchomień
try { Object.assign(suite, JSON.parse(fs.readFileSync(SUITE_FILE, 'utf8'))); } catch (_) { /* pierwszy start */ }
const saveSuite = () => { try { require('./safe-write').safeWrite(SUITE_FILE, JSON.stringify(suite)); } catch (_) { /* wyniki są dodatkiem */ } };
let suiteRun = null; // bieżący albo ostatni run: { id, status, startedAt, finishedAt, targets, total, results, messages, output, proc }
let suiteListCache = [];

/** Markery (@pytest.mark.XYZ, także z klasy i z pytestmark pliku) per funkcja testowa, z samego kodu — pytest --collect-only ich nie wypisuje. */
function markersOf(file) {
  const out = {};
  let src = '';
  try { src = fs.readFileSync(path.join(AUTOTEST_REPO, file), 'utf8'); } catch (_) { return out; }
  const lint = require('./autotest-lint');
  for (const fn of lint.testFunctions(src)) out[fn.name] = [...new Set(lint.markersOf(fn, src).filter((m) => /^[A-Z][A-Z0-9_]*$/.test(m)))];
  return out;
}
/** The line that says why a test failed: the first line of its last error. pytest writes the comparison and "where …" lines under it. */
function whyOf(block) {
  const l = block.split('\n');
  let i = l.length - 1;
  while (i >= 0 && !/^E\s/.test(l[i])) i--;
  while (i > 0 && /^E(\s|$)/.test(l[i - 1])) i--;
  return i < 0 ? '' : l[i].replace(/^E\s*/, '');
}

/**
 * Lista testów z cache. Zebranie ich przez pytest trwa kilka sekund (import pytest, requests, plików testów), a lista
 * zmienia się tylko, gdy zmieni się któryś plik .py, więc odpowiedź jest ważna, dopóki zgadza się podpis plików.
 */
let suiteListSig = null;
let suiteListVal = null;
let suiteListInflight = null;
function listSuite() {
  const sig = [...snapTests()].map(([k, v]) => k + '=' + v).join('|');
  if (suiteListVal && sig === suiteListSig) return Promise.resolve(suiteListVal);
  if (suiteListInflight && suiteListInflight.sig === sig) return suiteListInflight.p;
  const p = listSuiteUncached().then((v) => {
    if (!v.error) { suiteListSig = sig; suiteListVal = v; }
    if (suiteListInflight && suiteListInflight.p === p) suiteListInflight = null;
    return v;
  });
  suiteListInflight = { sig, p };
  return p;
}

/** Lista wszystkich testów z repo (pytest --collect-only), z markerami. */
function listSuiteUncached() {
  return new Promise((resolve) => {
    const proc = spawn('python', ['-m', 'pytest', '--collect-only', '-q', '--color=no', '-p', 'no:cacheprovider'],
      { cwd: AUTOTEST_REPO, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { proc.kill(); resolve({ tests: [], error: 'Listing the tests timed out' }); }, 60000);
    proc.stdout.on('data', (c) => { out = capAppend(out, c); });
    proc.stderr.on('data', (c) => { out = capAppend(out, c); });
    proc.on('error', () => { clearTimeout(timer); resolve({ tests: [], error: 'Python is not available' }); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const marks = {};
      const tests = [];
      for (const line of out.split(/\r?\n/)) {
        const m = line.match(/^(tests\/[^\s:]+\.py)::(.+)$/);
        if (!m) continue;
        const file = m[1];
        const rest = m[2];
        const fnName = rest.split('::').pop().replace(/\[.*$/, '');
        if (!marks[file]) marks[file] = markersOf(file);
        const br = rest.match(/\[(.*)\]$/);
        tests.push({ id: line.trim(), file, name: rest.split('::').pop().replace(/\[.*$/, ''), param: br ? br[1] : '', markers: marks[file][fnName] || [] });
      }
      suiteListCache = tests;
      // Exit code 5 is "no tests collected": an empty repository, not an error (and so it is cached like any list).
      resolve({ tests, error: code === 5 && !tests.length ? null : code !== 0 && !tests.length ? out.trim().slice(-1200) : (code !== 0 && code !== 5 ? 'Some files could not be collected:\n' + out.trim().slice(-900) : null) });
    });
  });
}

const targetOk = (t) => typeof t === 'string' && t.length < 400 && /^tests\//.test(t) && !t.includes('..') && !/[\x00-\x1f]/.test(t)
  && fs.existsSync(path.join(AUTOTEST_REPO, t.split('::')[0]));
const SUITE_RERUN_MAX = 20; // more failures than this are not flakiness: the environment or a shared helper is broken
const suiteSummary = (r) => r && ({ id: r.id, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt, total: r.total, environment: r.environment,
  passed: Object.values(r.results).filter((o) => o === 'passed').length, failed: Object.values(r.results).filter((o) => o === 'failed' || o === 'error').length,
  flaky: Object.values(r.results).filter((o) => o === 'flaky').length, ...(r.paced ? { paced: r.paced } : {}),
  done: Object.keys(r.results).length, targets: r.targets.length });

async function startSuiteRun(targets) {
  if (suiteRun && suiteRun.status === 'running') throw Object.assign(new Error('A test run is already in progress'), { code: 409 });
  if (!Array.isArray(targets) || !targets.length) throw Object.assign(new Error('Select at least one test'), { code: 400 });
  if (targets.length > 400 || !targets.every(targetOk)) throw Object.assign(new Error('The selection contains something that is not a test in autotests/tests'), { code: 400 });
  if (targets.join(' ').length > 24000) throw Object.assign(new Error('The selection is too long. Select whole files instead of single tests.'), { code: 400 });
  const release = envLock.tryAcquire('Test suite run');
  if (!release) throw Object.assign(new Error(`The environment is busy: ${envLock.current().label} is running tests on it. Try again when it finishes.`), { code: 409 });
  const matches = (id, t) => id === t || id.startsWith(t + '::') || id.startsWith(t.replace(/\/?$/, '/'));
  const total = suiteListCache.length ? suiteListCache.filter((x) => targets.some((t) => matches(x.id, t))).length : null;
  const id = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14) + '-' + crypto.randomBytes(2).toString('hex');
  const run = { id, status: 'running', startedAt: Date.now(), finishedAt: null, targets, total, results: {}, messages: {}, output: '', proc: null };
  suiteRun = run;
  // The same address as in the run that verified the tests (lib/autotest-repo.js pytestEnv): BASE_URL / API_BASE_URL.
  const repoLib = require('./autotest-repo');
  const childEnv = { ...repoLib.pytestEnv(null), PYTHONUNBUFFERED: '1' };
  const pytestArgs = (t) => ['-m', 'pytest', '-v', '--tb=short', '--color=no', '-p', 'no:cacheprovider', ...t];
  const proc = spawn('python', pytestArgs(targets), { cwd: AUTOTEST_REPO, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  run.proc = proc;
  let buf = '';
  let again = null; // the second pass over the failed tests (their ids): its outcomes tell a flaky test from a failing one
  let passText = ''; // what pytest printed in the current pass
  const refused = new Set(); // tests the application refused for the pace of the run (429): running again is no sign of a flaky test
  const onLine = (line) => {
    const m = line.match(/^(tests\/\S+?::.+?)\s+(PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)\b/);
    if (!m) return;
    const o = m[2].toLowerCase();
    if (!again || o === 'failed' || o === 'error') run.results[m[1]] = o; // an ERROR of the clean-up comes after the PASSED of the test
    else if (o === 'passed' && again.has(m[1])) run.results[m[1]] = refused.has(m[1]) ? 'passed' : 'flaky';
  };
  const onData = (chunk) => {
    const text = chunk.toString('utf8');
    run.output = repoLib.scrubAuth(run.output + text, childEnv).slice(-60000);
    passText = capAppend(passText, chunk);
    buf += text;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  const timer = setTimeout(() => { run.timedOut = true; require('./kill-tree').killTree(run.proc); }, 20 * 60 * 1000);
  const end = async (status, error) => {
    if (run.finishedAt || run.ending) return;
    run.ending = true;
    release();
    clearTimeout(timer);
    if (buf.trim()) onLine(buf.replace(/\r$/, ''));
    // Komunikaty błędów: bloki "____ nazwa testu ____" z sekcji FAILURES / ERRORS, z pierwszego przebiegu.
    for (const f of firstFailures || repoLib.failures(repoLib.scrubAuth(passText, childEnv), bad())) {
      const block = f.block.trim(), why = whyOf(block);
      const limit = refused.has(f.id) && run.results[f.id] !== 'passed' ? repoLib.refusedText(1) + ', also after a wait. That is a limit of the environment, not the result of the test.\n\n' : '';
      if (block) run.messages[f.id] = (limit + (why ? why.slice(0, 300) + '\n\n' : '') + block).slice(0, 2500);
    }
    run.paced = refused.size; run.note = '';
    run.status = run.timedOut ? 'failed' : status;
    run.error = run.timedOut ? 'The run took longer than 20 minutes and was stopped' : error || null;
    run.finishedAt = Date.now();
    const at = run.finishedAt;
    for (const [tid, outcome] of Object.entries(run.results)) suite.last[tid] = { outcome, at, runId: id };
    suite.runs.unshift({ ...suiteSummary(run), error: run.error, results: run.results, messages: run.messages, output: run.output.slice(-8000) });
    suite.runs = suite.runs.slice(0, 30);
    saveSuite();
  };
  /** The failed tests in the order pytest ran them: [[id, outcome]]. */
  const bad = () => Object.entries(run.results).filter(([, o]) => o === 'failed' || o === 'error');
  let firstFailures = null;
  const flush = () => { if (buf.trim()) onLine(buf.replace(/\r$/, '')); buf = ''; };
  const stopped = () => run.status !== 'running' || !!run.timedOut;
  /** One more pass over the given tests; their outcomes go through onLine(). -> those the application refused for the pace */
  const pass = (ids) => new Promise((resolve) => {
    const p2 = spawn('python', pytestArgs(ids), { cwd: AUTOTEST_REPO, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    run.proc = p2; passText = '';
    p2.stdout.on('data', onData);
    p2.stderr.on('data', onData);
    p2.on('error', () => resolve([]));
    p2.on('close', () => { flush(); resolve(repoLib.failures(passText, bad()).filter((f) => pace.inOutput(f.block)).map((f) => f.id)); });
  });
  // Failed tests run once more, alone: one that passes then is FLAKY (shown apart, never counted as passed), so an
  // unstable test is named instead of turning a push red now and then. A real failure fails twice.
  // A test the application refused for the pace of the run (429) runs again after a minute, twice at most, and counts as
  // what it gives then: the tests of our own repository wait by themselves (autotests/utils/pace.py), others do not.
  const rerunFailed = async () => {
    flush();
    if (process.env.QA_SUITE_RERUN === '0' || stopped() || !bad().length) return;
    firstFailures = repoLib.failures(repoLib.scrubAuth(passText, childEnv), bad());
    let limited = firstFailures.filter((f) => pace.inOutput(f.block)).map((f) => f.id), next = bad().map(([id]) => id);
    if (next.length - limited.length > SUITE_RERUN_MAX) return;
    limited.forEach((id) => refused.add(id));
    again = new Set(next);
    run.rerun = { tests: next.length, ...(limited.length ? { refused: limited.length } : {}) };
    for (let k = 0; k < 2 && next.length; k++) {
      const n = next.length;
      run.note = limited.length ? `${repoLib.refusedText(limited.length)}. Waiting ${repoLib.paceSeconds()} s, then running ${n > 1 ? `${n} tests` : 'it'} again…` : `Running the ${n} failed test${n > 1 ? 's' : ''} once more, to tell a flaky test from a real failure…`;
      run.output += `\n\n[app] ${run.note}\n`;
      if (limited.length) { run.proc = null; await repoLib.waitSeconds(repoLib.paceSeconds(), stopped); if (stopped()) break; }
      next = limited = await pass(next);
      if (stopped()) break;
    }
    run.rerun.flaky = Object.values(run.results).filter((o) => o === 'flaky').length;
  };
  proc.on('error', () => end('failed', 'Python is not available'));
  proc.on('close', async () => { try { await rerunFailed(); } finally { end(run.status === 'cancelling' ? 'cancelled' : 'done', null); } });
  return run;
}

function cancelSuiteRun() {
  if (!suiteRun || suiteRun.status !== 'running') throw Object.assign(new Error('No test run in progress'), { code: 404 });
  suiteRun.status = 'cancelling';
  require('./kill-tree').killTree(suiteRun.proc);
}

const suiteFileOk = (p) => typeof p === 'string' && /^(tests|utils)\/[\w\-\/]+\.py$/.test(p) && !p.includes('..');

module.exports = {
  cancelSuiteRun,
  listSuite,
  startSuiteRun,
  suite,
  suiteFileOk,
  suiteSummary,
  get suiteRun() { return suiteRun; },
};
