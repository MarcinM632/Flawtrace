// The measuring process of a performance test (lib/load.js). Gets the plan as JSON on stdin, writes one JSON line per
// step on stdout. A closed model: each user sends the next request when the answer to the last one has come.
const http = require('http');
const https = require('https');
const { monitorEventLoopDelay, performance } = require('perf_hooks');

const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const round = (n) => Math.round(n * 10) / 10;
/** Value below which p % of the sorted times are (nearest rank). */
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : 0);
/** Between which times the 95 % mark lies, as far as this many answers can tell (ranks, 95 % sure). */
function range95(sorted) {
  const n = sorted.length; if (!n) return [0, 0];
  const at = (r) => sorted[Math.max(0, Math.min(n - 1, r - 1))], d = 1.96 * Math.sqrt(n * 0.95 * 0.05);
  return [at(Math.floor(n * 0.95 - d)), at(Math.ceil(n * 0.95 + d) + 1)];
}

/** What was measured with some users: a line for all requests and one for each path or step. rows: [index, ms, status, why]. */
function sum(rs) {
  const ok = rs.filter((r) => r[2] && r[2] < 400).map((r) => r[1]).sort((a, b) => a - b), errors = {};
  for (const r of rs) if (!r[2] || r[2] >= 400) { const k = r[2] ? 'HTTP ' + r[2] : r[3]; errors[k] = (errors[k] || 0) + 1; }
  return { requests: rs.length, failed: rs.length - ok.length, errors, p50: round(pct(ok, 50)), p95: round(pct(ok, 95)), range: range95(ok).map(round), p99: round(pct(ok, 99)), max: round(ok.length ? ok[ok.length - 1] : 0) };
}
/** Starts a step; the function it returns ends it. */
function measure(names) {
  return (users, rec) => {
    const delay = monitorEventLoopDelay({ resolution: 10 }); delay.enable();
    return (secs) => {
      delay.disable();
      const flows = rec.flows ? [...rec.flows].sort((a, b) => a - b) : null;
      return { step: { users, perSecond: round(rec.rows.length / secs), ...sum(rec.rows), lagMs: round(Math.max(0, delay.percentile(95) / 1e6 - 10)), ...(flows ? { flows: { done: flows.length, broken: rec.broken, p50: round(pct(flows, 50)), p95: round(pct(flows, 95)) } } : {}), paths: names.map((p, i) => ({ path: p, ...sum(rec.rows.filter((r) => r[0] === i)) })) } };
    };
  };
}

const KEEP_ANSWER = 2e6;
/** Sends requests to the one address of the plan. Redirects are not followed. */
function sender(plan) {
  const base = new URL(plan.base), lib = base.protocol === 'https:' ? https : http;
  const agent = new lib.Agent({ keepAlive: true, maxSockets: Math.max(10, ...plan.steps) });
  const prefix = base.pathname.replace(/\/+$/, '');
  /** keep: the text of the answer is wanted. Never rejects: status 0 and why say what went wrong. */
  const send = (method, path, headers, body, keep) => new Promise((done) => {
    const t0 = performance.now(), parts = /** @type {any[]} */ ([]);
    let over = false, size = 0;
    /** @type {any} */ let timer = null;
    const end = (status, why, got = {}) => { if (over) return; over = true; clearTimeout(timer); done({ status, why, ms: performance.now() - t0, headers: got, text: parts.length ? Buffer.concat(parts).toString('utf8') : '' }); };
    /** @type {any} */ let req;
    try {
      req = lib.request({ protocol: base.protocol, hostname: base.hostname.replace(/^\[|\]$/g, ''), port: base.port || undefined, path: prefix + path, method, headers: { 'user-agent': 'Flawtrace performance test', ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) }, agent },
        (res) => {
          res.on('data', (c) => { if ((keep || res.statusCode >= 400) && (size += c.length) < KEEP_ANSWER) parts.push(c); });
          res.on('end', () => end(res.statusCode, '', res.headers)); res.on('error', (e) => end(0, /** @type {any} */ (e).code || 'broken answer')); res.on('aborted', () => end(0, 'connection closed'));
        });
    } catch (e) { return end(0, e.message); }
    timer = setTimeout(() => { req.destroy(); end(0, 'timeout'); }, plan.timeoutMs);
    req.on('error', (e) => end(0, /** @type {any} */ (e).code || e.message));
    req.end(body);
  });
  return { send, close: () => agent.destroy() };
}

/** plan: { base, headers, paths: [string], steps: [users], stepMs, warmMs, timeoutMs, pauseMs, flow? }. ctl.stop ends it early. */
async function run(plan, emit = say, ctl = { stop: false, alone: false }) {
  const { send, close } = sender(plan);
  if (plan.flow) { await require('./load-flow').runFlow(plan, emit, { send, step: measure(plan.flow.steps.map((s) => s.name)), ctl }); close(); return; }
  let next = 0, recording = null, stop = false;
  const once = async () => {
    const i = next++ % plan.paths.length, into = recording, r = await send('GET', plan.paths[i], { accept: '*/*', ...plan.headers }, undefined, false);
    // A request belongs to the step it was sent in; the warm-up is not counted.
    if (into && into === recording) into.push([i, r.ms, r.status, r.why]);
    return r.status;
  };
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const users = async (n, ms) => {
    const until = performance.now() + ms;
    await Promise.all(Array.from({ length: n }, async (_, k) => {
      await sleep(Math.min(ms / 4, 200) * (k / n)); // not all in the same instant
      while (!stop && performance.now() < until) { const s = await once(); await sleep(s ? plan.pauseMs : Math.max(plan.pauseMs, 50)); }
    }));
  };

  if (plan.warmMs) await users(1, plan.warmMs);
  for (const n of plan.steps) {
    const rows = recording = /** @type {any[]} */ ([]), end = measure(plan.paths)(n, { rows });
    const t0 = performance.now();
    // Hardly anything but errors for a while: more load would only do harm.
    const guard = setInterval(() => { const last = rows.slice(-50); if (rows.length >= 20 && last.length >= 20 && last.filter((r) => !r[2] || r[2] >= 500).length > last.length * 0.8) stop = true; }, 500);
    await users(n, plan.stepMs);
    clearInterval(guard);
    recording = null;
    emit(end((performance.now() - t0) / 1000));
    if (stop) { emit({ stopped: 'almost every request failed' }); break; }
  }
  close();
  emit({ done: true });
}

if (require.main === module) {
  // The first line is the plan; "stop", or the end of the app that started it, ends the test and lets a scenario clean up.
  let text = '', started = false;
  const ctl = { stop: false, alone: false };
  process.stdout.on('error', () => { ctl.stop = true; });
  process.stdin.setEncoding('utf8').on('data', (c) => {
    text += c;
    for (let i; (i = text.indexOf('\n')) >= 0;) {
      const line = text.slice(0, i); text = text.slice(i + 1);
      if (started) { if (line === 'stop') ctl.stop = true; continue; }
      started = true;
      const plan = JSON.parse(line);
      run(plan, say, ctl).then(() => process.stdout.write('', () => process.exit(0)), (e) => { say({ error: e.message }); process.stdout.write('', () => process.exit(1)); });
      if (!plan.flow) process.stdin.on('end', () => process.exit(1));
    }
  }).on('end', () => { ctl.stop = ctl.alone = true; });
}

module.exports = { pct, range95, run };
