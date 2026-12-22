// The benchmark (eval/, scripts/eval.js) started from the app: one run at a time, in the background, with its log kept
// so the page can show the progress. The run itself is the same `npm run eval`: its own Flawtrace instance, its own
// temporary data folder, the result appended to eval/history.jsonl, which the Accuracy panel reads (lib/accuracy.js).
// Local installs only: it starts processes (the shop, a second app) on this machine.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const TICKETS = ['BENCH-1', 'BENCH-2', 'BENCH-3', 'BENCH-4', 'BENCH-5'];
/** The tickets of the second application (eval/desk). A run tests one application. */
const DESK = ['BENCH-4', 'BENCH-5'];
/** Rough cost of one ticket, USD (the budget pauses a case before it spends more). */
const PER_TICKET_USD = 3;

/** The last progress line of the eval log ("BENCH-2: running | static:done design:running ... | $0.42"), shortened. */
function progressOf(log) {
  const lines = String(log || '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].replace(/^\d\d:\d\d:\d\d\s+/, '');
    if (/^BENCH-\d+:|^Detected|^No score|^(Shop|Desk) on|^Flawtrace \(eval/i.test(l)) return l.slice(0, 200);
  }
  return '';
}

function create({ app, dataDir, spawnImpl = spawn, now = Date.now }) {
  const dir = path.join(dataDir, 'benchmark');
  const logFile = path.join(dir, 'last.log');
  let child = null;
  let run = null; // { tickets, budget, startedAt, finishedAt, code, stopped }
  try { run = JSON.parse(fs.readFileSync(path.join(dir, 'last.json'), 'utf8')); if (run && !run.finishedAt) run = { ...run, finishedAt: run.startedAt, code: -1, lost: true }; } catch (_) { run = null; }
  const keep = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'last.json'), JSON.stringify(run)); } catch (_) { /* the state stays in memory */ } };
  const tail = () => { try { const t = fs.readFileSync(logFile, 'utf8'); return t.slice(-4000); } catch (_) { return ''; } };

  function state() {
    const log = tail();
    return {
      running: !!child, tickets: TICKETS, desk: DESK, perTicketUsd: PER_TICKET_USD,
      run: run ? { ...run, progress: progressOf(log), ok: !child && run.code === 0 } : null,
      log: child || (run && run.code) ? log.split('\n').slice(-12).join('\n') : '',
    };
  }

  /**
   * Starts a run. Throws 409 when one runs, 400 for an unknown ticket.
   * @param {{ tickets?: string[], budget?: number }} [opts] budget: USD per ticket
   */
  function start({ tickets, budget } = {}) {
    if (child) throw Object.assign(new Error('A benchmark is already running.'), { status: 409 });
    const list = (Array.isArray(tickets) && tickets.length ? tickets : ['BENCH-2']).map((t) => String(t).toUpperCase());
    for (const t of list) if (!TICKETS.includes(t)) throw Object.assign(new Error(`Unknown ticket ${t}. Use: ${TICKETS.join(', ')}.`), { status: 400 });
    if (list.some((t) => DESK.includes(t)) && !list.every((t) => DESK.includes(t))) throw Object.assign(new Error(`One run tests one application: choose ${DESK.join(' and ')}, or the other tickets.`), { status: 400 });
    const b = Math.min(20, Math.max(1, Number(budget) || PER_TICKET_USD));
    fs.mkdirSync(dir, { recursive: true });
    const out = fs.openSync(logFile, 'w');
    child = spawnImpl(process.execPath, [path.join(app, 'scripts', 'eval.js'), '--only', list.join(','), '--budget', String(b)], { cwd: app, stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env } });
    try { fs.closeSync(out); } catch (_) { /* the child holds its own copy */ }
    run = { tickets: list, budget: b, startedAt: now(), finishedAt: 0, code: null, stopped: false };
    keep();
    child.on('exit', (code) => { run = { ...run, finishedAt: now(), code: code == null ? -1 : code }; child = null; keep(); });
    child.on('error', (e) => { try { fs.appendFileSync(logFile, '\nCould not start: ' + e.message + '\n'); } catch (_) { /* no log */ } });
    return state();
  }

  function stop() {
    if (!child) return state();
    run = { ...run, stopped: true };
    try { child.kill('SIGINT'); } catch (_) { /* already gone */ }
    return state();
  }

  return { state, start, stop };
}

module.exports = { create, progressOf, TICKETS, PER_TICKET_USD };
