#!/usr/bin/env node
// Sits between the agent and the Playwright MCP server (stdio, one JSON message per line) and applies lib/ui-budget.js.
// node ui-budget-proxy.js <limitFile> <actions> <reads> <origin> [<screenshots>] [<replay>] [<signals>] [<mailFile>] -- <command> <args...>
// mailFile: the test mail inbox of the run (lib/mail-inbox.js runConfig, JSON). The proxy then adds the tools mail_address,
// mail_wait, mail_list and mail_read to the browser's tool list and answers them itself, outside the budget; each call
// is a line of the navigation log, so a replay can receive the same e-mail again.
// signals (1 = on): after each successful action the proxy asks the browser for its console and network calls
// (lib/ui-signals.js), outside the budget; what failed since the last action is added to the action's answer and to its
// line of the navigation log. The answer waits for those two calls (a few milliseconds).
// replay: after each successful action the proxy itself asks the browser for a JPEG screenshot saved to a file
// (replay-<n>.jpeg in the output folder) and swallows the answer — the model never sees it and it does not use the
// agent's screenshot budget. The file name goes on the action's line of the navigation log, which makes the replay.
// Failure evidence: a screenshot the agent asks for with the file name fail-<n>.jpeg is saved in the output folder, and
// its answer reaches the agent as a short text instead of the image, so the model pays no tokens for it (lib/ui-budget.js).
// limitFile is written when a call is first refused. When it already exists (the correction turn resumes the session
// with a new process), the budget stays used up.
const fs = require('fs');
const { spawn } = require('child_process');
const readline = require('readline');
const path = require('path');
const { budget, failShot } = require('../lib/ui-budget');
const nav = require('../lib/ui-nav');

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const [limitFile, actions, reads, origin, shots, replay, signals, mailFile] = argv.slice(0, sep);
const REPLAY = Math.max(0, Number(replay) || 0);
const SIGNALS = signals === '1';
const sig = require('../lib/ui-signals').tracker(origin);
const sigNote = require('../lib/ui-signals').note;
const held = new Map(); // "fxs-<n>" -> { m, entry, url, console, network }: an action answer waiting for the browser's signals
let sigN = 0;
let replayN = 0;
const [command, ...args] = argv.slice(sep + 1);
// The replay screenshots go by absolute path into the server's --output-dir: a bare file name is resolved by the
// Playwright MCP server against the client's working folder (it landed in the repository root), not the output folder.
const outDir = args.indexOf('--output-dir') >= 0 ? args[args.indexOf('--output-dir') + 1] : '';
const shotPath = (name) => (outDir ? require('path').join(outDir, name) : name);
let exhausted = '';
try { exhausted = JSON.parse(fs.readFileSync(limitFile, 'utf8')).reason || 'The browser budget is used up.'; } catch (_) { /* a fresh run */ }
const b = budget({ actions: Number(actions), reads: Number(reads), exhausted, origin, ...(shots ? { shots: Number(shots) } : {}) });
const notes = new Map(); // request id -> text added to its answer
const failIds = new Map(); // request id -> file name of a failure screenshot: its image is kept from the agent
// Navigation log (lib/ui-nav.js): one line per browser call, written when its answer comes back.
const navLog = path.join(path.dirname(limitFile), nav.FILE);
const pending = new Map(); // request id -> the line of a call that waits for its answer
let lastUrl = ''; // the page the browser is on, from the last answer: the page an action starts from
const logCall = (line) => { try { fs.appendFileSync(navLog, JSON.stringify(line) + '\n'); } catch (_) { /* the run goes on without it */ } };

// The test mail inbox (optional).
const mailLib = require('../lib/mail-inbox');
let mail = null;
if (mailFile && mailFile !== '-') {
  try { mail = mailLib.tools(JSON.parse(fs.readFileSync(mailFile, 'utf8')), { log: (l) => logCall({ t: Date.now(), ms: 0, from: lastUrl || undefined, ...l }) }); } catch (e) { console.error('Test mail inbox not available: ' + e.message); }
}
const listIds = new Set(); // ids of the agent's tools/list requests: the answer gets the mail tools

const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
child.on('error', (e) => { console.error('Browser server did not start: ' + e.message); process.exit(1); });
child.on('exit', (code) => process.exit(code || 0));
child.stdin.on('error', () => {});
const toAgent = (line) => process.stdout.write(line + '\n');

const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  let m = null; try { m = JSON.parse(line); } catch (_) { /* passed on as it is */ }
  if (mail && m && m.method === 'tools/list') listIds.add(m.id);
  if (mail && m && m.method === 'tools/call' && m.params && mailLib.isMailTool(m.params.name)) {
    const h = mail[m.params.name];
    Promise.resolve().then(() => h(m.params.arguments || {}))
      .then((text) => toAgent(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: String(text) }] } })))
      .catch((e) => toAgent(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'Error: ' + (e && e.message || e) }], isError: true } })));
    return;
  }
  if (m && m.method === 'tools/call' && m.params) {
    const tool = String(m.params.name || '');
    const t = b.take(tool, m.params.arguments, lastUrl);
    const a = m.params.arguments || {};
    // sel: a locator the agent passed as the target (not a run-local ref), so the memory of controls can forget one that fails.
    const entry = { t: Date.now(), tool, kind: nav.kindOf(tool), target: nav.describe(tool, a), from: lastUrl || undefined, sel: typeof a.target === 'string' && !/^(f\d+)?e\d+$/.test(a.target) ? a.target.slice(0, 300) : undefined };
    if (!t.ok) {
      logCall({ ...entry, ms: 0, refused: t.kind || 'budget', error: true });
      if (t.reason) try { fs.writeFileSync(limitFile, JSON.stringify({ reason: t.reason })); } catch (_) { /* the refusal still reaches the agent */ }
      return toAgent(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: t.text }], isError: true } }));
    }
    if (t.note) notes.set(m.id, t.note);
    const fail = /take_screenshot$/.test(tool) ? failShot(a) : '';
    if (fail) {
      failIds.set(m.id, fail); entry.failShot = fail;
      m.params.arguments = { ...a, type: 'jpeg', filename: shotPath(fail) };
      line = JSON.stringify(m);
    }
    pending.set(m.id, entry);
  }
  child.stdin.write(line + '\n');
});
input.on('close', () => child.stdin.end());

/** Sends a held action answer on, with the signals the browser reported since the last action. */
function release(key) {
  const h = held.get(key);
  if (!h || h.console === undefined || h.network === undefined) return;
  held.delete(key);
  const found = sig.fresh(h.url, h.console, h.network);
  logCall({ ...h.entry, signals: found.length ? found : undefined });
  const text = sigNote(found);
  if (text && h.m.result && Array.isArray(h.m.result.content)) h.m.result.content.push({ type: 'text', text });
  toAgent(JSON.stringify(h.m));
}
const textOf = (m) => ((m.result && m.result.content) || []).map((c) => (c && c.type === 'text' ? c.text : '')).join('\n');

readline.createInterface({ input: child.stdout }).on('line', (line) => {
  // Odpowiedź na zrzut zlecony przez proxy nie trafia do agenta.
  if (replayN && line.includes('"fxr-')) { try { const x = JSON.parse(line); if (typeof x.id === 'string' && x.id.startsWith('fxr-')) return; } catch (_) { /* nie JSON */ } }
  // Answers to the proxy's own console / network reads: they complete a held action answer.
  if (line.includes('"fxs-')) {
    try {
      const x = JSON.parse(line);
      const k = typeof x.id === 'string' && x.id.match(/^(fxs-\d+)-(c|n)$/);
      if (k) { const h = held.get(k[1]); if (h) { h[k[2] === 'c' ? 'console' : 'network'] = x.error ? '' : textOf(x); release(k[1]); } return; }
    } catch (_) { /* nie JSON */ }
  }
  if (listIds.size && line.includes('"tools"')) {
    try {
      const x = JSON.parse(line);
      if (listIds.has(x.id) && x.result && Array.isArray(x.result.tools)) { listIds.delete(x.id); x.result.tools.push(...mailLib.TOOLS); return toAgent(JSON.stringify(x)); }
    } catch (_) { /* nie JSON */ }
  }
  if (!notes.size && !pending.size && !failIds.size) return toAgent(line);
  let m = null; try { m = JSON.parse(line); } catch (_) { return toAgent(line); }
  if (m.method === undefined && m.id != null && failIds.has(m.id)) {
    const name = failIds.get(m.id); failIds.delete(m.id); line = '';
    const bad = !!(m.error || (m.result && m.result.isError));
    if (!bad) m.result = { content: [{ type: 'text', text: `[app] Saved as ${name}. It is not shown to you: it is evidence for the tester. Write "Screenshot: ${name}" in the FAIL line it belongs to.` }] };
  }
  const call = m.method === undefined && m.id != null && pending.get(m.id);
  if (call) {
    pending.delete(m.id);
    const text = ((m.result && m.result.content) || []).map((c) => (c && c.type === 'text' ? c.text : '')).join('\n');
    const url = nav.pageUrl(text);
    if (url) lastUrl = url;
    const failed = !!(m.error || (m.result && m.result.isError));
    const shot = call.kind === 'action' && !failed && replayN < REPLAY ? `replay-${++replayN}.jpeg` : undefined;
    const done = { ...call, ms: Date.now() - call.t, url: url || undefined, error: failed || undefined, code: call.kind === 'action' ? nav.ranCode(text) || undefined : undefined, shot };
    // Zrzut do odtworzenia przebiegu: żądanie proxy (id "fxr-…"), odpowiedź połykana niżej.
    if (shot) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: `fxr-${replayN}`, method: 'tools/call', params: { name: 'browser_take_screenshot', arguments: { type: 'jpeg', filename: shotPath(shot) } } }) + '\n');
    if (SIGNALS && call.kind === 'action' && !failed && m.result) {
      const key = `fxs-${++sigN}`;
      const note = notes.get(m.id);
      if (note) { notes.delete(m.id); if (Array.isArray(m.result.content)) m.result.content.push({ type: 'text', text: note }); }
      held.set(key, { m, entry: done, url: url || lastUrl });
      for (const [suffix, name] of [['c', 'browser_console_messages'], ['n', 'browser_network_requests']]) {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: `${key}-${suffix}`, method: 'tools/call', params: { name, arguments: {} } }) + '\n');
      }
      // A browser that does not answer must not hold the agent: after 5 s the answer goes on without the signals.
      setTimeout(() => { const h = held.get(key); if (h) { h.console = h.console || ''; h.network = h.network || ''; release(key); } }, 5000).unref();
      return;
    }
    logCall(done);
  }
  const note = m.method === undefined && notes.get(m.id);
  if (!note) return toAgent(line || JSON.stringify(m)); // line is '' when the answer was changed (a failure screenshot)
  notes.delete(m.id);
  if (m.result && Array.isArray(m.result.content)) m.result.content.push({ type: 'text', text: note });
  toAgent(JSON.stringify(m));
});
