// Performance test of the API in Sources, without a model: how fast it answers, up to how many users at once it keeps to
// the goal, and whether it got slower than last time. The load comes from a process of its own (lib/load-worker.js).
// Only GET requests to the address in Sources, with fixed upper limits; not in Flawtrace Cloud (routes/performance.js).
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_USERS = 100, MAX_STEP_S = 60, MAX_PATHS = 20, KEEP = 40;
const SLOWER = { part: 0.2, ms: 20 }; // slower than last time: more than both
const err = (m, status = 400) => Object.assign(new Error(m), { status });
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

function planOf(b, api) {
  b = b || {};
  if (!api || !/^https?:\/\//.test(api.baseUrl || '')) throw err('Add the address of the test environment API in Sources first.', 409);
  const paths = [...new Set((Array.isArray(b.paths) ? b.paths : String(b.paths || '').split(/\r?\n/)).map(cleanPath).filter(Boolean))];
  if (!paths.length) throw err('Add at least one path to test.');
  if (paths.length > MAX_PATHS) throw err(`At most ${MAX_PATHS} paths in one test.`);
  const users = int(b.users, 1, MAX_USERS, 10);
  return { paths, users, steps: stepsFor(users), stepS: int(b.stepS, 3, MAX_STEP_S, 10), goalMs: int(b.goalMs, 1, 60000, 500), goalErrors: Math.max(0, Math.min(100, Number.isFinite(Number(b.goalErrors)) && b.goalErrors !== '' && b.goalErrors !== null ? Number(b.goalErrors) : 1)) };
}
/** Runs with the same key can be compared: the same address, paths, users and time. */
const keyOf = (p, base) => crypto.createHash('sha1').update(JSON.stringify([base, [...p.paths].sort(), p.steps, p.stepS])).digest('hex').slice(0, 12);

const meets = (s, plan) => s.requests > 0 && s.p95 <= plan.goalMs && (s.failed / s.requests) * 100 <= plan.goalErrors && s.failed < s.requests;

/** The result in words and numbers. run.steps in the order of users; before: the last finished run of the same plan. */
function judge(run, before) {
  const steps = run.steps, plan = run.plan;
  let holds = 0; for (const s of steps) { if (!meets(s, plan)) break; holds = s.users; }
  const first = steps.find((s) => !meets(s, plan));
  const out = { verdict: !steps.length ? 'none' : holds === plan.users ? 'pass' : 'fail', holds, text: '', busy: steps.some((s) => s.lagMs > 25), slower: /** @type {any[]} */ ([]), faster: /** @type {any[]} */ ([]), against: before ? before.id : '' };
  const share = (s) => Math.round((s.failed / Math.max(1, s.requests)) * 1000) / 10;
  if (!steps.length) out.text = 'Nothing was measured.';
  else if (!first) out.text = holds === plan.users ? `Keeps to the goal up to ${holds} user${holds > 1 ? 's' : ''} at once.` : `Kept to the goal up to ${holds} users; the higher steps were not run.`;
  else out.text = `${holds ? `Keeps to the goal up to ${holds} user${holds > 1 ? 's' : ''} at once` : 'Does not keep to the goal even with one user'}; with ${first.users}: ${first.failed === first.requests ? 'every request failed' : `95 % of answers within ${Math.round(first.p95)} ms${first.failed ? `, ${share(first)} % errors` : ''}`}.`;
  if (before) for (const s of steps) {
    const o = before.steps.find((x) => x.users === s.users);
    // Too few answers say nothing about the slowest 5 %.
    if (!o || Math.min(o.requests - o.failed, s.requests - s.failed) < 40) continue;
    const d = s.p95 - o.p95;
    if (Math.abs(d) > SLOWER.ms && Math.abs(d) > Math.min(o.p95, s.p95) * SLOWER.part) (d > 0 ? out.slower : out.faster).push({ users: s.users, from: o.p95, to: s.p95 });
  }
  return out;
}

function create({ dataDir, api, lock = require('./env-lock'), worker = path.join(__dirname, 'load-worker.js'), stepMs = null }) {
  const file = path.join(dataDir, 'performance.json');
  let runs = [];
  try { runs = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* none yet */ }
  if (!Array.isArray(runs)) runs = [];
  for (const r of runs) if (r.status === 'running') { r.status = 'failed'; r.error = 'The app was restarted during the test.'; r.finishedAt = r.finishedAt || Date.now(); }
  const save = () => { runs = runs.slice(0, KEEP); try { require('./safe-write').safeWrite(file, JSON.stringify(runs)); } catch (_) { /* in memory still */ } };
  let live = null; // { run, proc }

  /** GET endpoints of the specifications that can be called as they are: no value to fill in. */
  function suggestions(endpoints, specs = [], base = '') {
    // Several specifications: those that name another address are left out when one belongs to the address under test.
    const at = (s) => [...(s.servers || []), s.url].filter((u) => /^https?:/i.test(u || '')), ours = (s) => at(s).some((u) => require('./inside').sameEnvironment(u, base));
    const other = new Set(base && specs.some(ours) ? specs.filter((s) => at(s).length && !ours(s)).map((s) => s.source) : []);
    return endpoints.filter((e) => !other.has(e.source)).filter((e) => e.method === 'GET' && !/[{}]/.test(e.path) && !e.params.some((p) => p.required && p.in !== 'header')).slice(0, 200).map((e) => ({ path: e.path, summary: e.summary || '' }));
  }

  function start(b) {
    if (live) throw err('A performance test is already running.', 409);
    const a = api(), plan = planOf(b, a);
    const release = lock.tryAcquire('Performance test');
    if (!release) throw err(`The environment is busy: ${lock.current().label} is running tests on it. Try again when it finishes.`, 409);
    /** @type {any} */
    const run = { id: crypto.randomBytes(6).toString('hex'), at: Date.now(), finishedAt: null, status: 'running', base: a.baseUrl, key: keyOf(plan, a.baseUrl), plan, steps: [], error: '' };
    runs.unshift(run);
    // No secret of the app in the environment of the process; the authorization goes in on stdin.
    const env = /** @type {any} */ ({}); for (const k of ['PATH', 'SystemRoot', 'NODE_EXTRA_CA_CERTS', 'TEMP', 'TMP', 'HOME']) if (process.env[k]) env[k] = process.env[k];
    /** @type {any} */
    const proc = spawn(process.execPath, [worker], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    live = { run, proc };
    save();
    let buf = '', errOut = '', finished = false;
    const ms = stepMs || plan.stepS * 1000;
    const timer = setTimeout(() => { run.error = 'The test took too long and was stopped.'; proc.kill(); }, ms * plan.steps.length + 60000);
    const end = () => {
      if (finished) return; finished = true;
      clearTimeout(timer); release(); live = null;
      run.finishedAt = Date.now();
      if (run.status === 'running') run.status = run.error || !run.steps.length ? 'failed' : 'done';
      if (run.status === 'failed' && !run.error) run.error = errOut.trim().split('\n').pop().slice(0, 300) || 'The measuring process ended without a result.';
      if (run.steps.length) run.result = judge(run, run.status === 'done' ? runs.find((x) => x !== run && x.key === run.key && x.status === 'done') : null);
      save();
    };
    proc.stdout.on('data', (c) => {
      buf += c;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        let o; try { o = JSON.parse(buf.slice(0, i)); } catch (_) { continue; }
        if (o.step) { run.steps.push(o.step); save(); }
        if (o.stopped) run.note = `Stopped at ${run.steps.length ? run.steps[run.steps.length - 1].users : 1} user(s): ${o.stopped}.`;
        if (o.error) run.error = String(o.error).slice(0, 300);
      }
    });
    proc.stderr.on('data', (c) => { errOut = (errOut + c).slice(-4000); });
    proc.on('error', (e) => { run.error = 'The measuring process did not start: ' + e.message; end(); });
    proc.on('close', end);
    proc.stdin.on('error', () => { /* it ended before it read the plan: close tells */ });
    proc.stdin.end(JSON.stringify({ base: a.baseUrl, headers: a.authValue ? { [a.authHeader || 'Authorization']: a.authValue } : {}, paths: plan.paths, steps: plan.steps, stepMs: ms, warmMs: Math.min(2000, ms / 3), timeoutMs: Math.max(10000, plan.goalMs * 4), pauseMs: 0 }));
    return run;
  }
  function stop() { if (!live) return false; live.run.status = 'cancelled'; live.proc.kill(); return true; }
  function remove(id) { const r = runs.find((x) => x.id === id); if (!r) throw err('No such test', 404); if (live && live.run === r) throw err('Stop the test first.', 409); runs = runs.filter((x) => x !== r); save(); }
  return { list: () => runs, remove, start, stop, suggestions };
}

module.exports = { cleanPath, create, judge, planOf, stepsFor };
