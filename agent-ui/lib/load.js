// Performance test of the API in Sources, without a model: how fast it answers, up to how many users at once it keeps to
// the goal, and whether it got slower than last time. The load comes from a process of its own (lib/load-worker.js).
// Only to the address in Sources, with fixed upper limits; not in Flawtrace Cloud (routes/performance.js). Either single
// GET paths, or a scenario every user goes through (lib/load-scenario.js); what a scenario creates is deleted after it.
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const scenarios = require('./load-scenario');

const MAX_USERS = 100, MAX_STEP_S = 60, MAX_PATHS = 20, KEEP = 40, CLEAN_MS = 600000;
const SLOWER = { part: 0.2, ms: 20 }; // slower than last time: more than both
const MIN_ANSWERS = 40; // fewer good answers say nothing about the slowest 5 %
const MIN_SLOW = 10;
const err = (m, status = 400, code = '') => Object.assign(new Error(m), { status, ...(code ? { code } : {}) });
const int = (v, min, max, def) => { const n = Math.round(Number(v)); return v === undefined || v === '' || v === null || !Number.isFinite(n) ? def : Math.max(min, Math.min(max, n)); };

/** 1 user, then towards the maximum: 1, 5, 10, 25, 50 for 50. */
function stepsFor(max) {
  const s = new Set([1, ...[0.1, 0.2, 0.5].map((p) => Math.max(1, Math.round(max * p))), max]);
  return [...s].sort((a, b) => a - b);
}

/** A path of the API: starts with one "/", no other host, no placeholder left, no line breaks. */
function cleanPath(v) {
  const p = String(v || '').trim().replace(/^GET\s+/i, '');
  if (!p) return '';
  if (/^[A-Z]+\s+\//.test(p)) throw err(`Only GET requests are sent, not "${p.slice(0, 60)}".`);
  if (!p.startsWith('/') || p.startsWith('//') || /[\s\\#]/.test(p) || p.length > 1000) throw err(`"${p.slice(0, 60)}" is not a path. Write it as /orders?page=1.`);
  if (/[{}]/.test(p)) throw err(`Put a real value in place of ${(p.match(/\{[^}]*\}?/) || ['{…}'])[0]} in ${p.slice(0, 80)}.`);
  const u = new URL(p, 'http://x');
  return u.pathname + u.search;
}

/** endpoints: of the specifications, needed for a scenario only. */
function planOf(b, api, endpoints = []) {
  b = b || {};
  if (!api || !/^https?:\/\//.test(api.baseUrl || '')) throw err('Add the address of the test environment API in Sources first.', 409);
  const users = int(b.users, 1, MAX_USERS, 10);
  const rest = { users, steps: stepsFor(users), stepS: int(b.stepS, 3, MAX_STEP_S, 10), goalMs: int(b.goalMs, 1, 60000, 500), goalErrors: Math.max(0, Math.min(100, Number.isFinite(Number(b.goalErrors)) && b.goalErrors !== '' && b.goalErrors !== null ? Number(b.goalErrors) : 1)) };
  if (b.scenario) {
    const s = scenarios.check(b.scenario, endpoints, scenarios.accountsOf(b.scenario.accounts).length);
    if (s.writes && api.readOnly) throw err('The environment is read only in Sources, so a scenario may only read.', 409);
    return { paths: [], scenario: s, ...rest };
  }
  const paths = [...new Set((Array.isArray(b.paths) ? b.paths : String(b.paths || '').split(/\r?\n/)).map(cleanPath).filter(Boolean))];
  if (!paths.length) throw err('Add at least one path to test.');
  if (paths.length > MAX_PATHS) throw err(`At most ${MAX_PATHS} paths in one test.`);
  return { paths, ...rest };
}
/** Runs with the same key can be compared: the same address, paths, users and time. */
const keyOf = (p, base) => crypto.createHash('sha1').update(JSON.stringify([base, p.scenario ? [p.scenario.steps, p.scenario.pauseS, p.scenario.auth] : [...p.paths].sort(), p.steps, p.stepS])).digest('hex').slice(0, 12);

const meets = (s, plan) => s.requests > 0 && s.p95 <= plan.goalMs && (s.failed / s.requests) * 100 <= plan.goalErrors && s.failed < s.requests;

/** Two measurements of the same thing: 1 slower, -1 faster, 0 no difference beyond noise. */
function change(o, s) {
  if (!o) return 0;
  // The slower side has fewer answers in the same time, just because it is slow: with its range a few are enough.
  const d = s.p95 - o.p95, [slow, fast] = d > 0 ? [s, o] : [o, s], good = (x) => x.requests - x.failed;
  if (good(fast) < MIN_ANSWERS || good(slow) < (slow.range ? MIN_SLOW : MIN_ANSWERS)) return 0;
  if (Math.abs(d) <= SLOWER.ms || Math.abs(d) <= Math.min(o.p95, s.p95) * SLOWER.part) return 0;
  // Widely spread times: the mark itself is uncertain, and the two ranges must not meet. Results before 2026-12-23 have none.
  if (o.range && s.range && (d > 0 ? s.range[0] <= o.range[1] : s.range[1] >= o.range[0])) return 0;
  return Math.sign(d);
}

/** The result in words and numbers. run.steps in the order of users; before: the last finished run of the same plan. */
function judge(run, before) {
  const steps = run.steps, plan = run.plan;
  let holds = 0; for (const s of steps) { if (!meets(s, plan)) break; holds = s.users; }
  const first = steps.find((s) => !meets(s, plan));
  const out = { verdict: !steps.length ? 'none' : holds === plan.users ? 'pass' : 'fail', holds, text: '', busy: steps.some((s) => s.lagMs > 25), slower: /** @type {any[]} */ ([]), faster: /** @type {any[]} */ ([]), slowerParts: /** @type {any[]} */ ([]), against: before ? before.id : '' };
  const share = (s) => Math.round((s.failed / Math.max(1, s.requests)) * 1000) / 10;
  if (!steps.length) out.text = 'Nothing was measured.';
  else if (!first) out.text = holds === plan.users ? `Keeps to the goal up to ${holds} user${holds > 1 ? 's' : ''} at once.` : `Kept to the goal up to ${holds} users; the higher steps were not run.`;
  else out.text = `${holds ? `Keeps to the goal up to ${holds} user${holds > 1 ? 's' : ''} at once` : 'Does not keep to the goal even with one user'}; with ${first.users}: ${first.failed === first.requests ? 'every request failed' : `95 % of answers within ${Math.round(first.p95)} ms${first.failed ? `, ${share(first)} % errors` : ''}`}.`;
  if (before) for (const s of steps) {
    const o = before.steps.find((x) => x.users === s.users);
    const c = change(o, s); if (c) (c > 0 ? out.slower : out.faster).push({ users: s.users, from: o.p95, to: s.p95 });
  }
  // One slow path hides among fast ones: each is compared too, where most users were at once.
  const most = before && run.steps.some((s) => (s.paths || []).length > 1) && steps.filter((s) => before.steps.some((x) => x.users === s.users)).pop();
  if (most) for (const p of most.paths || []) {
    const o = (before.steps.find((x) => x.users === most.users).paths || []).find((x) => x.path === p.path);
    if (o && change(o, p) > 0) out.slowerParts.push({ name: p.path, users: most.users, from: o.p95, to: p.p95 });
  }
  // Whole scenarios: none that got to the end says that the time was too short, not that the API is fast.
  const f = steps.filter((s) => s.flows);
  if (f.length && !f.some((s) => s.flows.done)) out.note = f.some((s) => s.flows.broken) ? 'No user got to the end of the scenario: a step failed every time.' : 'No user got to the end of the scenario in the time of the test. Raise the seconds per level or shorten the pause.';
  return out;
}

/**
 * GET endpoints of the specifications that can be called as they are: no value to fill in. What the API is about comes
 * first: the lists with the most operations on their records (/projects before /admin/invites and /migration/status).
 */
function plainReads(endpoints, specs = [], base = '') {
  // Several specifications: those that name another address are left out when one belongs to the address under test.
  const at = (s) => [...(s.servers || []), s.url].filter((u) => /^https?:/i.test(u || '')), ours = (s) => at(s).some((u) => require('./inside').sameEnvironment(u, base));
  const other = new Set(base && specs.some(ours) ? specs.filter((s) => at(s).length && !ours(s)).map((s) => s.source) : []);
  const records = (e) => endpoints.filter((x) => x.path.startsWith(e.path + '/{')).length;
  return endpoints.filter((e) => !other.has(e.source)).filter((e) => e.method === 'GET' && !/[{}]/.test(e.path) && !e.params.some((p) => p.required && p.in !== 'header'))
    .map((e) => ({ path: e.path, summary: e.summary || '', n: records(e) })).sort((a, b) => b.n - a.n).slice(0, 200).map(({ path: p, summary }) => ({ path: p, summary }));
}

/** keep: the list of records that are on the environment (lib/test-data.js keeper), for scenarios that create some. */
function create({ dataDir, api, endpoints = () => [], keep = null, lock = require('./env-lock'), worker = path.join(__dirname, 'load-worker.js'), stepMs = null }) {
  const file = path.join(dataDir, 'performance.json');
  let runs = [];
  try { runs = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* none yet */ }
  if (!Array.isArray(runs)) runs = [];
  for (const r of runs) if (r.status === 'running') { r.status = 'failed'; r.error = 'The app was restarted during the test.'; r.finishedAt = r.finishedAt || Date.now(); }
  // Pushes test often: they must not crowd out the tests somebody started.
  const save = () => { let n = 0; runs = runs.filter((r) => !r.push || ++n <= KEEP / 2).slice(0, KEEP); try { require('./safe-write').safeWrite(file, JSON.stringify(runs)); } catch (_) { /* in memory still */ } };
  let live = null; // { run, proc, ended }

  /** push: { commit, branch, repo } when a push rule starts it; against: the result to compare with, else the last one. */
  function start(b, { push = null, against = null } = {}) {
    if (live) throw err('A performance test is already running.', 409, 'BUSY');
    const a = api(), eps = b && b.scenario ? endpoints() : [], plan = planOf(b, a, eps), s = /** @type {any} */ (plan).scenario;
    if (s && s.stay.length && !b.stay) throw err(`The API has no way to delete what these steps create: ${s.stay.join(', ')}. With ${plan.users} user${plan.users > 1 ? 's' : ''} that can be hundreds of records that stay on the environment.`, 409, 'STAY');
    const release = lock.tryAcquire('Performance test');
    if (!release) throw err(`The environment is busy: ${lock.current().label} is running tests on it. Try again when it finishes.`, 409, 'BUSY');
    /** @type {any} */
    const run = { id: crypto.randomBytes(6).toString('hex'), at: Date.now(), finishedAt: null, status: 'running', base: a.baseUrl, key: keyOf(plan, a.baseUrl), plan, steps: [], error: '' };
    /** @type {any} */
    let kept = null;
    if (s && s.writes && keep) try { kept = keep({ id: run.id, label: 'Performance test', order: s.steps.map((x) => x.name) }); } catch (e) { release(); throw e; }
    if (push) run.push = push;
    if (against) run.against = against;
    runs.unshift(run);
    // No secret of the app in the environment of the process; the authorization goes in on stdin.
    const env = /** @type {any} */ ({}); for (const k of ['PATH', 'SystemRoot', 'NODE_EXTRA_CA_CERTS', 'TEMP', 'TMP', 'HOME']) if (process.env[k]) env[k] = process.env[k];
    /** @type {any} */
    const proc = spawn(process.execPath, [worker], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let over = (_) => {}; const done = new Promise((ok) => { over = ok; });
    live = { run, proc, flow: !!s, ended: done };
    save();
    let buf = '', errOut = '', finished = false;
    const ms = stepMs || plan.stepS * 1000;
    const late = () => { run.error = run.error || 'The test took too long and was stopped.'; proc.kill(); };
    let timer = setTimeout(late, ms * plan.steps.length + 60000 + (s ? Math.max(10000, plan.goalMs * 4) * (s.steps.length + plan.steps.length) : 0));
    const end = async () => {
      if (finished) return; finished = true;
      clearTimeout(timer);
      if (kept) {
        run.cleaning = kept.left();
        const tick = setInterval(() => { run.cleaning = kept.left(); }, 500);
        try { run.records = await kept.finish(); } catch (e) { run.records = { made: 0, left: kept.left(), text: String((e && e.message) || e) }; }
        clearInterval(tick); delete run.cleaning;
      }
      release(); live = null;
      if (run.stopping) { run.status = 'cancelled'; delete run.stopping; }
      run.finishedAt = Date.now();
      if (run.status === 'running') run.status = run.error || !run.steps.length ? 'failed' : 'done';
      if (run.status === 'failed' && !run.error) run.error = errOut.trim().split('\n').pop().slice(0, 300) || 'The measuring process ended without a result.';
      if (run.steps.length) run.result = judge(run, run.status === 'done' ? against || runs.find((x) => x !== run && x.key === run.key && x.status === 'done') : null);
      save(); over(run);
    };
    proc.stdout.on('data', (c) => {
      buf += c;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        let o; try { o = JSON.parse(buf.slice(0, i)); } catch (_) { continue; }
        if (o.step) { run.steps.push(o.step); save(); }
        if (o.stopped) run.note = `Stopped at ${run.steps.length ? run.steps[run.steps.length - 1].users : 1} user(s): ${o.stopped}.`;
        if (o.made && kept) kept.add(o.made);
        if (o.gone && kept) kept.gone(o.gone);
        if (o.cleaning && kept) { run.cleaning = kept.left(); clearTimeout(timer); timer = setTimeout(late, CLEAN_MS); }
        if (o.maybe) run.maybe = o.maybe;
        if (o.error) run.error = String(o.error).slice(0, 300);
      }
    });
    proc.stderr.on('data', (c) => { errOut = (errOut + c).slice(-4000); });
    proc.on('error', (e) => { run.error = 'The measuring process did not start: ' + e.message; end(); });
    proc.on('close', end);
    proc.stdin.on('error', () => { /* it ended before it read the plan: close tells */ });
    proc.stdin.write(JSON.stringify({ base: a.baseUrl, headers: a.authValue ? { [a.authHeader || 'Authorization']: a.authValue } : {}, paths: plan.paths, steps: plan.steps, stepMs: ms, warmMs: Math.min(2000, ms / 3), timeoutMs: Math.max(10000, plan.goalMs * 4), pauseMs: 0,
      ...(s ? { flow: { steps: scenarios.forWorker(s, eps), auth: s.auth, own: s.own, accounts: scenarios.accountsOf(b.scenario.accounts), pauseMs: s.pauseS * 1000, tag: 'pt' + run.id.slice(0, 4), max: scenarios.MAX_RECORDS } } : {}) }) + '\n');
    return run;
  }
  /** A scenario ends by itself: it waits for the open requests, so that no created record is missed, and cleans up. */
  function stop() { if (!live) return false; if (live.flow) { live.run.stopping = true; live.proc.stdin.write('stop\n'); } else { live.run.status = 'cancelled'; live.proc.kill(); } return true; }
  function remove(id) { const r = runs.find((x) => x.id === id); if (!r) throw err('No such test', 404); if (live && live.run === r) throw err('Stop the test first.', 409); runs = runs.filter((x) => x !== r); save(); }
  /** The running test when it is over, records deleted. */
  const ended = () => (live ? live.ended : Promise.resolve(null));
  return { ended, list: () => runs, remove, start, stop, suggestions: plainReads };
}

module.exports = { MIN_ANSWERS, cleanPath, create, judge, plainReads, planOf, stepsFor };
