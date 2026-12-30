#!/usr/bin/env node
// Sits between the agent and the Playwright MCP server (stdio, one JSON message per line) and applies lib/ui-budget.js.
// node ui-budget-proxy.js <limitFile> <actions> <reads> <origin> [<screenshots>] [<replay>] [<signals>] [<mailFile>] [<usersFile>] [<timeFile>] -- <command> <args...>
// mailFile: the test mail inbox of the run (lib/mail-inbox.js runConfig, JSON). The proxy then adds the tools mail_address,
// mail_wait, mail_list and mail_read to the browser's tool list and answers them itself, outside the budget; each call
// is a line of the navigation log, so a replay can receive the same e-mail again.
// usersFile: the users of a scenario with several (JSON, [{ label, storageFile }], first one first; lib/ui-users.js). Each
// user gets a browser server of its own (the same command, that user's session), started when the user first acts. The
// proxy adds the tool browser_switch_user, answers it itself and sends the browser calls to the user chosen last. The
// budget, the pictures and the log are shared; the page, the browser signals and the element refs are per user.
// signals (1 = on): after each successful action the proxy asks the browser for its console and network calls
// (lib/ui-signals.js), outside the budget; what failed since the last action is added to the action's answer and to its
// line of the navigation log. The answer waits for those two calls (a few milliseconds).
// replay: after each successful action the proxy itself asks the browser for a JPEG screenshot saved to a file
// (replay-<n>.jpeg in the output folder) and swallows the answer — the model never sees it and it does not use the
// agent's screenshot budget. The file name goes on the action's line of the navigation log, which makes the replay.
// Failure evidence: a screenshot the agent asks for with the file name fail-<n>.jpeg is saved in the output folder, and
// its answer reaches the agent as a short text instead of the image, so the model pays no tokens for it (lib/ui-budget.js).
// The pages of the run: the browser server writes the page after an action to a file of the output folder and names it in
// its answer; a whole page read by the agent comes in the answer, so the proxy writes that one there (seen-<n>.yml). The
// file's name goes on the line of the navigation log: a repeat of the run is compared with these pages (lib/ui-shown.js).
// limitFile is written when a call is first refused. When it already exists (the correction turn resumes the session
// with a new process), the budget stays used up.
const fs = require('fs');
const { spawn } = require('child_process');
const readline = require('readline');
const path = require('path');
const { budget, failShot } = require('../lib/ui-budget');
const nav = require('../lib/ui-nav');
const { rowsOf } = require('../lib/ui-row');

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const [limitFile, actions, reads, origin, shots, replay, signals, mailFile, usersFile, timeFile] = argv.slice(0, sep);
const REPLAY = Math.max(0, Number(replay) || 0);
const SIGNALS = signals === '1';
const { tracker } = require('../lib/ui-signals');
const exact = require('../lib/exact-text');
const sigNote = require('../lib/ui-signals').note;
const held = new Map(); // "fxs-<n>" -> { s, m, entry, url, console, network }: an action answer waiting for the browser's signals
let sigN = 0;
let replayN = 0;
const [command, ...args] = argv.slice(sep + 1);
// The replay screenshots go by absolute path into the server's --output-dir: a bare file name is resolved by the
// Playwright MCP server against the client's working folder (it landed in the repository root), not the output folder.
const outDir = args.indexOf('--output-dir') >= 0 ? args[args.indexOf('--output-dir') + 1] : '';
const shotPath = (name) => (outDir ? require('path').join(outDir, name) : name);
const born = Date.now().toString(36); // a correction turn starts a new proxy, which must not write over the pages of the first
let seenN = 0;
/** The file with the whole page of an answer, for the navigation log. */
function pageFile(text) {
  const there = nav.snapshotFile(text), page = there || !outDir ? '' : nav.snapshotIn(text);
  if (!page) return there || undefined;
  const name = `seen-${born}-${++seenN}.yml`;
  try { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, name), page); return name; } catch (_) { return undefined; /* the run goes on without it */ }
}
let exhausted = '';
try { exhausted = JSON.parse(fs.readFileSync(limitFile, 'utf8')).reason || 'The browser budget is used up.'; } catch (_) { /* a fresh run */ }
const b = budget({ actions: Number(actions), reads: Number(reads), exhausted, origin, ...(shots ? { shots: Number(shots) } : {}) });
const notes = new Map(); // request id -> text added to its answer
const failIds = new Map(); // request id -> file name of a failure screenshot: its image is kept from the agent
// Navigation log (lib/ui-nav.js): one line per browser call, written when its answer comes back.
const navLog = path.join(path.dirname(limitFile), nav.FILE);
const pending = new Map(); // request id -> the line of a call that waits for its answer
const logCall = (line) => { try { fs.appendFileSync(navLog, JSON.stringify(line) + '\n'); } catch (_) { /* the run goes on without it */ } };

const users = (() => { try { return usersFile && usersFile !== '-' ? JSON.parse(fs.readFileSync(usersFile, 'utf8')) : []; } catch (e) { console.error('Users of the run not available: ' + e.message); return []; } })();
const names = users.map((u) => u.label);
const SEVERAL = users.length > 1;
const usersLib = require('../lib/ui-users');
const MAX_SWITCHES = 60;
let switches = 0;
// A correction turn resumes the session with new browsers, so the first user acts again: the agent is told once.
let restarted = SEVERAL && fs.existsSync(navLog);
/** One browser server per user; a run with one user has exactly one. lastUrl: the page this browser is on. */
/** @type {any[]} */
const sessions = [];
let cur = null; // the session the browser calls go to

// The test mail inbox (optional).
const mailLib = require('../lib/mail-inbox');
let mail = null;
if (mailFile && mailFile !== '-') {
  try { mail = mailLib.tools(JSON.parse(fs.readFileSync(mailFile, 'utf8')), { log: (l) => logCall({ t: Date.now(), ms: 0, from: cur.lastUrl || undefined, user: cur.label, ...l }) }); } catch (e) { console.error('Test mail inbox not available: ' + e.message); }
}
// The time of the application and of the browsers (optional, lib/clock.js). timeFile: { source, mark, offset, header, tool }.
const clocks = require('../lib/clock');
let clock = null;
if (timeFile && timeFile !== '-') {
  try { const s = clocks.load(timeFile); if (s.tool) clock = clocks.create(s.source, { mark: s.mark, offset: s.offset }); } catch (e) { console.error('The time of the application cannot be moved: ' + e.message); }
}
/** Moves the application first, then every browser that is open. A browser opened later reads the time from the file. */
let moves = 0;
const moving = new Map(); // the proxy's own calls that move a browser: id -> done(error)
async function moveTime(to) {
  const line = { t: Date.now(), tool: 'time_set', kind: 'time', to, target: to, from: cur.lastUrl || undefined, user: cur.label };
  try {
    const m = await clock.move(to);
    clocks.save(timeFile, { ...clocks.load(timeFile), offset: clock.offset });
    const bad = (await Promise.all(sessions.filter(Boolean).map((s) => new Promise((done) => {
      const id = `fxt-${++moves}`, end = (e) => { clearTimeout(timer); if (moving.delete(id)) done(e); }, timer = setTimeout(() => end('no answer in 8 s'), 8000);
      moving.set(id, end);
      s.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'browser_run_code_unsafe', arguments: { code: `async (page) => { await page.context().clock.setSystemTime(Date.now() + (${clock.offset})); }` } } }));
    })))).filter(Boolean);
    if (bad.length) throw new Error('the application was moved, but the browser was not (' + bad[0] + ')');
    logCall({ ...line, ms: Date.now() - line.t });
    return `[app] The application and the browser are now at ${m.time} (UTC)${clock.offset ? '' : ', the real time'}. The open page still shows what it loaded before: load it again.`;
  } catch (e) { logCall({ ...line, ms: Date.now() - line.t, error: true }); throw e; }
}
const listIds = new Set(); // ids of the agent's tools/list requests: the answer gets the app's own tools and the way to write a long text

const TYPES = /(type|fill_form)$/; // the tools that type a text
const toAgent = (line) => process.stdout.write(line + '\n');
const say = (id, text, isError = false) => toAgent(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) } }));

/** The command line of a user's browser server: that of the first one with this user's own session. */
function argsOf(k) {
  if (!k) return args;
  const i = args.indexOf('--storage-state');
  const rest = i >= 0 ? [...args.slice(0, i), ...args.slice(i + 2)] : args;
  return users[k].storageFile ? [...rest, '--storage-state', users[k].storageFile] : rest;
}
let protocol = '2025-06-18'; // the version the agent asked for: the other browser servers are opened with the same one
let ending = false;
function open(k) {
  const s = { k, label: SEVERAL ? names[k] : undefined, lastUrl: '', sig: tracker(origin), ready: k === 0, queue: [], unread: false, child: spawn(command, argsOf(k), { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }), send: null };
  s.send = (line) => { if (s.ready) s.child.stdin.write(line + '\n'); else s.queue.push(line); };
  s.child.stdin.on('error', () => {});
  s.child.on('error', (e) => { console.error('Browser server did not start: ' + e.message); if (k === 0) process.exit(1); else gone(s); });
  s.child.on('exit', (code) => { if (k === 0) endAll(code || 0); else gone(s); });
  readline.createInterface({ input: s.child.stdout }).on('line', (line) => fromBrowser(s, line));
  if (k) s.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: `fxu-${k}`, method: 'initialize', params: { protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'flawtrace', version: '1' } } }) + '\n');
  sessions[k] = s;
  return s;
}
/** The browser server of a later user ended: its waiting calls get an answer, and the next call starts it again. */
function gone(s) {
  if (sessions[s.k] !== s) return;
  sessions[s.k] = null;
  if (ending) return;
  for (const [id, call] of pending) if (call.s === s) { pending.delete(id); notes.delete(id); failIds.delete(id); logCall({ ...call.entry, ms: Date.now() - call.entry.t, error: true }); say(id, `Error: the browser of ${s.label} closed. It starts again with the next call, at an empty page.`, true); }
  for (const [key, h] of held) if (h.s === s) { h.console = h.console || ''; h.network = h.network || ''; release(key); }
}
/** The first browser server ended, so the run is over: the others are closed too, by force after 3 s. */
function endAll(code) {
  ending = true;
  const rest = sessions.filter((s) => s && s.k && s.child.exitCode === null && s.child.signalCode === null);
  if (!rest.length) return process.exit(code);
  let left = rest.length;
  for (const s of rest) { s.child.on('exit', () => { if (--left === 0) process.exit(code); }); s.child.stdin.end(); }
  setTimeout(() => { for (const s of rest) s.child.kill('SIGKILL'); process.exit(code); }, 3000);
}
cur = open(0);

/** browser_switch_user: who acts next. */
function switchUser(id, input) {
  const k = names.findIndex((n) => usersLib.same(n, input && input.user));
  if (k < 0) return say(id, `[app] There is no user "${String((input && input.user) || '').slice(0, 40)}" in this scenario. The users are: ${names.join(', ')}. You still act as ${cur.label}.`, true);
  if (cur.k === k) return say(id, `[app] You already act as ${names[k]}.`);
  if (++switches > MAX_SWITCHES) return say(id, `[app] Refused: the user was changed ${MAX_SWITCHES} times in this run. You still act as ${cur.label}. Finish the checks of this user and write the report.`, true);
  cur = sessions[k] || open(k);
  cur.unread = true;
  b.switched();
  logCall({ t: Date.now(), ms: 0, tool: usersLib.SWITCH, kind: 'other', target: cur.label, user: cur.label });
  return say(id, `[app] You now act as ${cur.label}. ` + (cur.lastUrl
    ? `This browser is on ${cur.lastUrl}, as you left it. It does not show later changes of other users until the page is loaded again. Read the page before you use an element ref.`
    : 'This browser is empty: open the page with browser_navigate.'));
}
const REF = /^(f\d+)?e\d+$/;
/** Does a call name an element by its ref? */
const usesRef = (a) => [a, ...(Array.isArray(a.fields) ? a.fields : [])].some((o) => o && Object.entries(o).some(([key, v]) => /(ref|target)$/i.test(key) && typeof v === 'string' && REF.test(v)));

const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  let m = null; try { m = JSON.parse(line); } catch (_) { /* passed on as it is */ }
  if (m && m.method === 'initialize' && m.params && m.params.protocolVersion) protocol = m.params.protocolVersion;
  if (m && m.method === 'tools/list') listIds.add(m.id);
  if (SEVERAL && m && m.method === 'tools/call' && m.params && m.params.name === usersLib.SWITCH) return switchUser(m.id, m.params.arguments);
  const own = m && m.method === 'tools/call' && m.params && (mail && mailLib.isMailTool(m.params.name) ? mail[m.params.name] : clock && m.params.name === clocks.TOOL.name ? (a) => moveTime(String(a.to || '')) : null);
  if (own) {
    const h = own;
    Promise.resolve().then(() => h(m.params.arguments || {}))
      .then((text) => toAgent(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: String(text) }] } })))
      .catch((e) => toAgent(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'Error: ' + (e && e.message || e) }], isError: true } })));
    return;
  }
  if (m && m.method === 'tools/call' && m.params) {
    const tool = String(m.params.name || '');
    let typed = {};
    try {
      const full = exact.expand(m.params.arguments || {});
      if (full !== m.params.arguments && m.params.arguments) { m.params.arguments = full; line = JSON.stringify(m); }
      if (TYPES.test(tool)) typed = exact.lengths(Array.isArray(full.fields) ? Object.fromEntries(full.fields.map((f, i) => [String((f && (f.name || f.element)) || i + 1), f && f.value])) : { text: full.text });
    } catch (e) { return say(m.id, `[app] Refused, NOT performed: ${e.message} No action was used.`, true); }
    const a = m.params.arguments || {};
    if (!sessions[cur.k]) { cur = open(cur.k); cur.unread = true; } // it closed since the last call
    const s = cur;
    // The same ref names another element in each browser, so a click by a ref read elsewhere would hit the wrong control.
    if (s.unread && usesRef(a)) {
      logCall({ t: Date.now(), tool, kind: nav.kindOf(tool), target: nav.describe(tool, a), from: s.lastUrl || undefined, user: s.label, ms: 0, refused: 'stale', error: true });
      return say(m.id, `[app] Refused, NOT performed: you act as ${s.label} now, and this element ref was read in another browser. Read the page with browser_snapshot and use the ref it shows. No action was used.`, true);
    }
    const t = b.take(tool, m.params.arguments, s.lastUrl);
    // sel: a locator the agent passed as the target (not a run-local ref), so the memory of controls can forget one that fails.
    const entry = { t: Date.now(), tool, kind: nav.kindOf(tool), target: nav.describe(tool, a), from: s.lastUrl || undefined, user: s.label, sel: typeof a.target === 'string' && !REF.test(a.target) ? a.target.slice(0, 300) : undefined,
      rows: nav.kindOf(tool) === 'action' ? rowsOf(s.page, a) : undefined, // whose row it acts in, for a repeat without the model
      answer: tool === 'browser_handle_dialog' ? { accept: a.accept === true || a.accept === 'true', ...(a.promptText === undefined ? {} : { text: String(a.promptText) }) } : undefined };
    if (!t.ok) {
      logCall({ ...entry, ms: 0, refused: t.kind || 'budget', error: true });
      if (t.reason) try { fs.writeFileSync(limitFile, JSON.stringify({ reason: t.reason })); } catch (_) { /* the refusal still reaches the agent */ }
      return toAgent(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: t.text }], isError: true } }));
    }
    const again = restarted ? `[app] These are new browsers: you act as ${s.label} again, and every user starts where this run started.` : '';
    restarted = false;
    const long = Object.entries(typed).map(([k, v]) => (k === 'text' ? v : `${k}: ${v}`)).join('; ');
    if (t.note || again || long) notes.set(m.id, [t.note, again, long && `[app] Typed ${long}.`].filter(Boolean).join('\n'));
    const fail = /take_screenshot$/.test(tool) ? failShot(a) : '';
    if (fail) {
      failIds.set(m.id, fail); entry.failShot = fail;
      m.params.arguments = { ...a, type: 'jpeg', filename: shotPath(fail) };
      line = JSON.stringify(m);
    }
    pending.set(m.id, { s, entry, part: tool === 'browser_snapshot' && !!(a.target || a.depth || a.filename) });
    return s.send(line);
  }
  // A cancelled call belongs to the browser that got it; everything else is between the agent and the first one.
  const of = m && m.method === 'notifications/cancelled' && m.params && pending.get(m.params.requestId);
  (of ? of.s : sessions[0]).send(line);
});
input.on('close', () => { ending = true; for (const s of sessions) if (s) s.child.stdin.end(); });

/** Sends a held action answer on, with the signals the browser reported since the last action. */
function release(key) {
  const h = held.get(key);
  if (!h || h.console === undefined || h.network === undefined) return;
  held.delete(key);
  const found = h.s.sig.fresh(h.url, h.console, h.network);
  logCall({ ...h.entry, signals: found.length ? found : undefined });
  const text = sigNote(found);
  if (text && h.m.result && Array.isArray(h.m.result.content)) h.m.result.content.push({ type: 'text', text });
  toAgent(JSON.stringify(h.m));
}
const textOf = (m) => ((m.result && m.result.content) || []).map((c) => (c && c.type === 'text' ? c.text : '')).join('\n');

/** A line of a browser server: the answer to the agent's call, to the proxy's own call, or a message of the server. */
function fromBrowser(s, line) {
  if (s.k) {
    // The proxy opened this server itself: its handshake and its own messages are not the agent's.
    let x = null; try { x = JSON.parse(line); } catch (_) { return; }
    if (x.id === `fxu-${s.k}`) { s.ready = true; s.child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n'); for (const l of s.queue.splice(0)) s.child.stdin.write(l + '\n'); return; }
    if (x.method !== undefined) { if (x.id != null) s.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: x.id, error: { code: -32601, message: 'Not supported' } }) + '\n'); return; }
  }
  // Odpowiedź na zrzut zlecony przez proxy nie trafia do agenta.
  if (replayN && line.includes('"fxr-')) { try { const x = JSON.parse(line); if (typeof x.id === 'string' && x.id.startsWith('fxr-')) return; } catch (_) { /* nie JSON */ } }
  if (moving.size && line.includes('"fxt-')) {
    try { const x = JSON.parse(line), end = typeof x.id === 'string' && x.id.startsWith('fxt-') && moving.get(x.id); if (end) return end(x.error || (x.result && x.result.isError) ? (textOf(x) || 'error').replace(/\s+/g, ' ').slice(0, 160) : ''); if (typeof x.id === 'string' && x.id.startsWith('fxt-')) return; } catch (_) { /* nie JSON */ }
  }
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
      if (listIds.has(x.id) && x.result && Array.isArray(x.result.tools)) { listIds.delete(x.id); for (const t of x.result.tools) if (TYPES.test(t.name)) t.description = `${t.description || ''}. ${exact.HOW}`; x.result.tools.push(...(mail ? mailLib.TOOLS : []), ...(clock ? [clocks.TOOL] : []), ...(SEVERAL ? [usersLib.tool(names)] : [])); return toAgent(JSON.stringify(x)); }
    } catch (_) { /* nie JSON */ }
  }
  if (!notes.size && !pending.size && !failIds.size) return toAgent(line);
  let m = null; try { m = JSON.parse(line); } catch (_) { return toAgent(line); }
  if (m.method === undefined && m.id != null && failIds.has(m.id)) {
    const name = failIds.get(m.id); failIds.delete(m.id); line = '';
    const bad = !!(m.error || (m.result && m.result.isError));
    if (!bad) m.result = { content: [{ type: 'text', text: `[app] Saved as ${name}. It is not shown to you: it is evidence for the tester. Write "Screenshot: ${name}" in the FAIL line it belongs to.` }] };
  }
  const wait = m.method === undefined && m.id != null && pending.get(m.id);
  const call = wait && wait.entry;
  if (call) {
    pending.delete(m.id);
    const text = ((m.result && m.result.content) || []).map((c) => (c && c.type === 'text' ? c.text : '')).join('\n');
    const url = nav.pageUrl(text);
    if (url) s.lastUrl = url;
    const failed = !!(m.error || (m.result && m.result.isError));
    if (!failed && (call.tool === 'browser_snapshot' || text.includes('[ref='))) s.unread = false;
    if (!failed && text.includes('[ref=')) s.page = text; // what the refs of the next call name
    const shot = call.kind === 'action' && !failed && replayN < REPLAY ? `replay-${++replayN}.jpeg` : undefined;
    const done = { ...call, ms: Date.now() - call.t, url: url || undefined, error: failed || undefined, code: call.kind === 'action' ? nav.ranCode(text) || undefined : undefined, shot, page: failed || wait.part ? undefined : pageFile(text) };
    // Zrzut do odtworzenia przebiegu: żądanie proxy (id "fxr-…"), odpowiedź połykana niżej.
    if (shot) s.send(JSON.stringify({ jsonrpc: '2.0', id: `fxr-${replayN}`, method: 'tools/call', params: { name: 'browser_take_screenshot', arguments: { type: 'jpeg', filename: shotPath(shot) } } }));
    if (SIGNALS && call.kind === 'action' && !failed && m.result) {
      const key = `fxs-${++sigN}`;
      const note = notes.get(m.id);
      if (note) { notes.delete(m.id); if (Array.isArray(m.result.content)) m.result.content.push({ type: 'text', text: note }); }
      held.set(key, { s, m, entry: done, url: url || s.lastUrl });
      for (const [suffix, name] of [['c', 'browser_console_messages'], ['n', 'browser_network_requests']]) {
        s.send(JSON.stringify({ jsonrpc: '2.0', id: `${key}-${suffix}`, method: 'tools/call', params: { name, arguments: {} } }));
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
}
