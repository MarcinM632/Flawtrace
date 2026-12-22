// The measuring process of a performance test (lib/load.js). Gets the plan as JSON on stdin, writes one JSON line per
// step on stdout. A closed model: each user sends the next request when the answer to the last one has come.
const http = require('http');
const https = require('https');
const { monitorEventLoopDelay, performance } = require('perf_hooks');

const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const round = (n) => Math.round(n * 10) / 10;
/** Value below which p % of the sorted times are (nearest rank). */
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : 0);

/** plan: { base, headers, paths: [string], steps: [users], stepMs, warmMs, timeoutMs, pauseMs } */
async function run(plan, emit = say) {
  const base = new URL(plan.base), lib = base.protocol === 'https:' ? https : http;
  const agent = new lib.Agent({ keepAlive: true, maxSockets: Math.max(...plan.steps) });
  const prefix = base.pathname.replace(/\/+$/, '');
  let next = 0, recording = null, stop = false;

  const once = () => new Promise((done) => {
    const i = next++ % plan.paths.length, t0 = performance.now(), into = recording;
    let over = false;
    const end = (status, why) => {
      if (over) return; over = true; clearTimeout(timer);
      // A request belongs to the step it was sent in; the warm-up is not counted.
      if (into && into === recording) { const ms = performance.now() - t0; into.push([i, ms, status, why]); }
      done(status);
    };
    const req = lib.request({ protocol: base.protocol, hostname: base.hostname.replace(/^\[|\]$/g, ''), port: base.port || undefined, path: prefix + plan.paths[i], method: 'GET', headers: { accept: '*/*', 'user-agent': 'Flawtrace performance test', ...plan.headers }, agent },
      (res) => { res.on('data', () => {}); res.on('end', () => end(res.statusCode, '')); res.on('error', (e) => end(0, /** @type {any} */ (e).code || 'broken answer')); res.on('aborted', () => end(0, 'connection closed')); });
    const timer = setTimeout(() => { req.destroy(); end(0, 'timeout'); }, plan.timeoutMs);
    req.on('error', (e) => end(0, /** @type {any} */ (e).code || e.message));
    req.end();
  });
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
    const rows = recording = /** @type {any[]} */ ([]);
    const delay = monitorEventLoopDelay({ resolution: 10 }); delay.enable();
    const t0 = performance.now();
    // Hardly anything but errors for a while: more load would only do harm.
    const guard = setInterval(() => { const last = rows.slice(-50); if (rows.length >= 20 && last.length >= 20 && last.filter((r) => !r[2] || r[2] >= 500).length > last.length * 0.8) stop = true; }, 500);
    await users(n, plan.stepMs);
    clearInterval(guard); delay.disable();
    const secs = (performance.now() - t0) / 1000;
    recording = null;
    const sum = (rs) => {
      const ok = rs.filter((r) => r[2] && r[2] < 400).map((r) => r[1]).sort((a, b) => a - b), errors = {};
      for (const r of rs) if (!r[2] || r[2] >= 400) { const k = r[2] ? 'HTTP ' + r[2] : r[3]; errors[k] = (errors[k] || 0) + 1; }
      return { requests: rs.length, failed: rs.length - ok.length, errors, p50: round(pct(ok, 50)), p95: round(pct(ok, 95)), p99: round(pct(ok, 99)), max: round(ok.length ? ok[ok.length - 1] : 0) };
    };
    emit({ step: { users: n, perSecond: round(rows.length / secs), ...sum(rows), lagMs: round(Math.max(0, delay.percentile(95) / 1e6 - 10)), paths: plan.paths.map((p, i) => ({ path: p, ...sum(rows.filter((r) => r[0] === i)) })) } });
    if (stop) { emit({ stopped: 'almost every request failed' }); break; }
  }
  agent.destroy();
  emit({ done: true });
}

if (require.main === module) {
  let text = '';
  process.stdin.setEncoding('utf8').on('data', (c) => { text += c; }).on('end', () => { run(JSON.parse(text)).then(() => process.exit(0), (e) => { say({ error: e.message }); process.exit(1); }); });
}

module.exports = { pct, run };
