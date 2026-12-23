// The time of the tested application, for rules that depend on a date (a trial that ends, a code that expires). The
// application must offer a way to move it, set under Sources:
//   a header   "X-Test-Time: {{time}}", sent with every request; only that request sees the other time
//   a request  "POST /test/clock {"now":"{{time}}"}"; it moves the time for everybody, so the run that uses it holds the
//              environment, and the time is set back when the run ends (a marker file reminds of it after a crash)
// The time of the test browser is moved by lib/ui-net.js. Both are kept as an offset to the real time, so time goes on.
const fs = require('fs');
const path = require('path');

const MAX = 50 * 366 * 864e5;
const UNIT = { s: 1e3, m: 6e4, min: 6e4, h: 36e5, d: 864e5, w: 7 * 864e5 };
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** "+31d", "-2h", "+1d12h", "2027-01-31", "2027-01-31T23:59:00Z", "now" as { offset, rel?, at? }. offset: the one in force. */
function resolve(to, { offset = 0, now = Date.now() } = {}) {
  const s = String(to == null ? '' : to).trim();
  if (/^(now|real|reset|back)$/i.test(s)) return { offset: 0, at: 'now' };
  const parts = /^([+-])\s*((?:\d+(?:\.\d+)?\s*(?:min|[smhdw])\s*)+)$/i.exec(s);
  let out;
  if (parts) {
    let ms = 0; for (const [, n, u] of parts[2].matchAll(/(\d+(?:\.\d+)?)\s*(min|[smhdw])/gi)) ms += Number(n) * UNIT[u.toLowerCase()];
    const rel = Math.round(parts[1] === '-' ? -ms : ms); out = { offset: offset + rel, rel };
  } else {
    const m = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)\s*(Z|[+-]\d\d:?\d\d)?)?$/i.exec(s), t = m ? Date.parse(`${m[1]}T${m[2] || '00:00'}${m[3] || 'Z'}`) : NaN;
    // A day that does not exist ("2027-02-30") is moved on by some engines: refused, a test of dates must be exact.
    if (Number.isNaN(t) || new Date(`${m[1]}T00:00Z`).toISOString().slice(0, 10) !== m[1]) throw new Error('Give the time like +31d, +2h, 2027-01-31T23:59:00Z (UTC without a zone), or now.');
    out = { offset: t - now, at: iso(t) };
  }
  if (Math.abs(out.offset) > MAX) throw new Error('The time can be moved by at most 50 years.');
  return out;
}

const fill = (text, at) => String(text).replace(/\{\{\s*(time|date|seconds|ms)\s*\}\}/gi, (_, k) => ({ time: iso(at), date: iso(at).slice(0, 10), seconds: String(Math.floor(at / 1000)), ms: String(at) })[k.toLowerCase()]);
const METHOD = /^(GET|POST|PUT|PATCH|DELETE)\s+(\S+)\s*([\s\S]*)$/i;
function request(line, what) {
  const m = METHOD.exec(String(line).trim());
  if (!m) throw new Error(`${what}: write a request like POST /test/clock {"now":"{{time}}"}.`);
  if (!m[2].startsWith('/') || m[2].startsWith('//')) throw new Error(`${what}: write the path only, it is called on the base address.`);
  if (m[3]) { try { JSON.parse(fill(m[3], 0)); } catch (_) { throw new Error(`${what}: the text after the path must be JSON.`); } }
  return { method: m[1].toUpperCase(), path: m[2], body: m[3] };
}

/** The settings { set, reset, read } as they were typed. kind: '' (not set), 'header' or 'request'. */
function parse(cfg) {
  const { set = '', reset = '', read = '' } = cfg || {}, s = String(set).trim();
  if (!s) return { kind: '' };
  const show = String(read).trim() ? request(/^GET\s/i.test(String(read).trim()) ? read : 'GET ' + String(read).trim(), 'Where the time is shown') : null;
  if (!/\{\{\s*(time|date|seconds|ms)\s*\}\}/i.test(s)) throw new Error('How to set the time: put {{time}} where the time belongs.');
  if (METHOD.test(s)) return { kind: 'request', set: request(s, 'How to set the time'), reset: String(reset).trim() ? request(reset, 'How to set it back') : null, read: show };
  const h = /^([A-Za-z0-9!#$%&'*+.^_`|~-]+)\s*:\s*([^\r\n]+)$/.exec(s);
  if (!h) throw new Error('How to set the time: write a header like X-Test-Time: {{time}}, or a request like POST /test/clock {"now":"{{time}}"}.');
  if (/^(host|content-length|connection|transfer-encoding|cookie|authorization)$/i.test(h[1])) throw new Error(`The header ${h[1]} cannot carry the time.`);
  return { kind: 'header', header: { name: h[1], value: h[2].trim() }, read: show };
}
/** The header of a request at this offset, or {}. */
const headerAt = (header, offset, now = Date.now()) => (header && offset ? { [header.name]: fill(header.value, now + offset) } : {});

/** A time inside an answer: the first ISO date or a number of seconds or milliseconds of this century. */
function timeIn(text) {
  const d = /\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/.exec(text); if (d) return Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(d[0]) ? d[0] : d[0] + 'Z');
  const n = /(?<![\d.])(\d{13}|\d{10})(?!\d)/.exec(text); return n ? Number(n[1]) * (n[1].length === 10 ? 1000 : 1) : null;
}

/**
 * The clock of one run. source: the settings of Sources ({ api, clock }); mark: the marker file, for a clock moved by a request.
 * -> { kind, global, offset, header, headers(), move(to), shown(), back() }
 */
function create(source, { mark = '', offset = 0, fetchImpl = fetch } = {}) {
  const c = parse(source.clock), api = source.api || {}, base = String(api.baseUrl || '').replace(/\/+$/, '');
  const state = {
    kind: c.kind, global: c.kind === 'request', header: c.kind === 'header' ? c.header : null, offset,
    headers: () => headerAt(state.header, state.offset),
    /** Moves the time: { offset, rel?, at?, time } with the time now in force. */
    async move(to, { now = Date.now() } = {}) {
      const r = resolve(to, { offset: state.offset, now });
      await state.apply(r.offset, now);
      return { ...r, time: iso(now + r.offset) };
    },
    async apply(to, now = Date.now()) {
      if (state.global) {
        if (to && mark) { fs.mkdirSync(path.dirname(mark), { recursive: true }); fs.writeFileSync(mark, JSON.stringify({ at: now, offset: to })); } // before the request: it may work without an answer
        await send(!to && c.reset ? c.reset : c.set, now + to);
        if (!to && mark) fs.rmSync(mark, { force: true });
      }
      state.offset = to;
    },
    /** The time the application shows, or null when no address shows it. */
    async shown() {
      if (!c.read) return null;
      const t = timeIn(await send(c.read, Date.now() + state.offset, state.headers()));
      if (t === null) throw new Error(`The answer of ${c.read.path} shows no time.`);
      return t;
    },
    back: () => state.apply(0),
    /** The beginning of a run or of its replay: the real time, or the time the tester chose for it. */
    async start(at = '') { const now = Date.now(); await state.apply(at ? resolve(at, { now }).offset : 0, now); return state.offset ? iso(now + state.offset) : ''; },
  };
  async function send(q, at, headers = {}) {
    if (!base) throw new Error('No base address of the test environment.');
    const url = base + fill(q.path, at);
    if (require('./hosted').HOSTED) await require('./net-guard').assertPublicUrl(url);
    const res = await fetchImpl(url, { method: q.method, headers: { Accept: 'application/json', ...(api.authValue ? { [api.authHeader || 'Authorization']: api.authValue } : {}), ...(q.body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: q.body ? fill(q.body, at) : undefined, signal: AbortSignal.timeout(15000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${q.method} ${q.path} answered HTTP ${res.status}${text ? ': ' + text.replace(/\s+/g, ' ').slice(0, 160) : ''}`);
    return text;
  }
  return state;
}
const usable = (source) => { try { return !!parse(source && source.clock).kind; } catch (_) { return false; } };
/** Does moving the time change it for everybody on the environment? */
const isGlobal = (source) => { try { return parse(source && source.clock).kind === 'request'; } catch (_) { return false; } };

/** Moves the time by a day, looks whether the application shows it, and sets it back. */
async function check(source, { mark = '', fetchImpl = fetch } = {}) {
  const c = create(source, { mark, fetchImpl }), near = (t, off) => Math.abs(t - Date.now() - off) < 5 * 6e4, DAY = 864e5, says = (t) => iso(t).replace('T', ' ').replace('Z', ' UTC');
  if (!c.kind) return null;
  let moved = false;
  try {
    const before = await c.shown();
    if (before !== null && !near(before, 0)) throw new Error(`Before the check the application already shows ${says(before)}, not the real time.`);
    moved = true; await c.move('+1d');
    const t = await c.shown();
    if (t === null) return { ok: true, message: c.global ? 'The request was accepted. Add an address that shows the time to be sure that the application follows it.' : 'The header is sent from now on. Add an address that shows the time to be sure that the application follows it.' };
    if (!near(t, DAY)) throw new Error(near(t, 0) ? 'The application does not follow: it still shows the real time.' : `The application shows ${says(t)} instead of tomorrow.`);
    await c.back(); moved = false;
    const after = await c.shown();
    if (after === null || !near(after, 0)) throw new Error(`The time was moved, but it did not come back: the application shows ${after === null ? 'nothing' : says(after)}.`);
    return { ok: true, message: 'The application follows: it showed tomorrow, and the real time again after it.' };
  } catch (e) { return { ok: false, message: String((e && e.message) || e).slice(0, 300) }; } finally { if (moved) await c.back().catch(() => {}); }
}

/** Sets the time back when a marker says that it was left moved. '' or why it did not work. */
async function restore(source, mark, { fetchImpl = fetch } = {}) {
  if (!mark || !fs.existsSync(mark)) return '';
  try { const c = create(source, { mark, fetchImpl }); if (!c.global) { fs.rmSync(mark, { force: true }); return ''; } await c.back(); return ''; } catch (e) { return String((e && e.message) || e).slice(0, 200); }
}
/** Moves the clock of a test browser along: pages that are open, and those it opens later. */
const browser = (ctx, offset) => ctx.clock.setSystemTime(Date.now() + offset);

/** The clock kept in a file of the run: the browser server reads there what the proxy of the browser tools has moved. */
const save = (file, o) => { const t = `${file}.new`; fs.writeFileSync(t, JSON.stringify(o), { mode: 0o600 }); fs.renameSync(t, file); };
const load = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
function fromFile(file) {
  const now = () => { try { return load(file); } catch (_) { return { offset: 0, header: null }; } };
  return { get offset() { return now().offset || 0; }, headers: () => { const s = now(); return headerAt(s.header, s.offset || 0); } };
}

/**
 * Runs fn(clock) with the time under control, for a replay without a run of its own (the retest of a defect), and sets it
 * back. fn(null) when the steps never touched the time. lock: the environment lock, or null when the caller holds it.
 */
async function during({ source, mark, at = '', moves = false, lock = null, label = 'Retest', fetchImpl = fetch }, fn) {
  if (!at && !moves) return fn(null);
  const c = create(source, { mark, fetchImpl }), release = c.global && lock ? await lock.acquire(label) : null;
  try {
    const why = await restore(source, mark, { fetchImpl }); if (why) throw new Error('the time of the application could not be set back: ' + why);
    await c.start(at);
    return await fn(c);
  } finally { try { await restore(source, mark, { fetchImpl }); } finally { if (release) release(); } }
}
const markFile = (dataDir) => path.join(dataDir, 'clock-moved.json');

const DATED = /(expir|valid_?(un)?til|valid_?(from|to)\b|due(_|-)?(date|at|on)?$|deadline|trial|renew|remind|overdue|schedule|starts?_?(at|on|date)|ends?_?(at|on|date)|retention|cancel(l)?able|_until$|Until$)/i;
/** The fields of the specification that a rule about time may stand behind: ["POST /trials: trial_ends_at"]. */
function datedFields(endpoints, most = 15) {
  const out = [];
  for (const e of endpoints || []) {
    const names = new Set((e.params || []).map((p) => p.name));
    const walk = (v, d) => { if (v && typeof v === 'object' && d < 5) for (const [k, x] of Object.entries(v)) { if (!Array.isArray(v)) names.add(k.replace(/\?$/, '')); walk(x, d + 1); } };
    walk(e.body, 0);
    const hit = [...names].filter((n) => DATED.test(n)); if (hit.length) out.push(`${e.method} ${e.path}: ${hit.slice(0, 4).join(', ')}`);
    if (out.length >= most) break;
  }
  return out;
}

/** The tool of the agents: the same in the API server and in the browser proxy. */
const TOOL = {
  name: 'time_set',
  description: 'Moves the time of the application, to check rules that depend on a date without waiting: an end of a trial, a code that expires, a due date. It stays moved until the next call and is set back when the run ends.',
  inputSchema: { type: 'object', properties: { to: { type: 'string', description: '"+31d", "+2h", "-1d" from the time in force, an exact time such as "2027-01-31T23:59:00Z", or "now" for the real time' } }, required: ['to'] },
};

/** The start time a tester typed for a run, checked: '' for the real time. browserOnly: a browser can be moved without the application. */
function wanted(at, source, { browserOnly = false } = {}) {
  const s = String(at == null ? '' : at).trim();
  if (!s || /^now$/i.test(s)) return '';
  try { resolve(s); } catch (e) { throw Object.assign(new Error('Date and time: ' + e.message), { status: 400 }); }
  if (!browserOnly && !usable(source)) throw Object.assign(new Error('The time of the application cannot be moved yet: set it under Sources, Time of the application.'), { status: 400 });
  return s.slice(0, 40);
}
/** For the test written from a run that worked at another time. */
const forTest = (at, moves) => (at || moves.length ? `TIME: the run worked at another time${at ? `; it started at "${at}"` : ''}${moves.length ? `; it moved the time, in this order: ${moves.join(', ')}` : ''}. "+31d" counts from the time in force. A test that runs at the real time does not see the same. Move the time in the test the way the application allows it (see TIME OF THE APPLICATION in the settings below), in a browser test also with page.clock.setSystemTime, and set it back in the teardown.` : '');
/** The settings as text for a test: how to set the time and how to set it back. */
const howTo = (source) => { const c = (source && source.clock) || {}; return c.set ? `TIME OF THE APPLICATION: set with ${c.set}${c.reset ? `; set back with ${c.reset}` : ''}.` : 'TIME OF THE APPLICATION: only the browser can be moved.'; };

/** What an agent is told about the time. at: the time the run starts at. tool: the name of the tool, '' when there is none. */
function brief({ tool = '', time = '', fields = [], ui = false }) {
  if (!tool && !time) return '';
  const L = [];
  if (time) L.push(`This run works at another time: ${ui && !tool ? 'the browser' : 'the application'} started at ${time} (UTC), and time goes on from there. Judge every date against that time, not against today.${ui && !tool ? ' Only the browser was moved: a date the server works out is still the real one, so a difference between the two is not a finding.' : ''}`);
  if (tool) L.push(`You can move the time of the application with ${tool}: "+31d" from the time in force, an exact time ("2027-01-31T23:59:00Z"), or "now". Use it when a rule of the task depends on time (an end of validity, a trial, a due date, a reminder, a limit per day or month) instead of listing the rule as not checked${ui ? ' or as [UI cannot]' : ''}. Create the record first, read the date the application gave it, then check just before that date, exactly on it and just after it. Where it matters, also the end of a month, 29 February and midnight in the time zone of the user. A sign-in can expire too: when a moved time answers 401 or shows the sign-in page, sign in again and go on. Work done by a scheduled job may not follow the moved time: say so instead of reporting a defect. ${ui ? 'Reload the page after a move.' : 'A move is a numbered call: cite it next to the call that proves the result.'}`);
  if (tool && fields.length) L.push(`Fields of the specification that look like such dates: ${fields.join('; ')}.`);
  return 'TIME OF THE APPLICATION: ' + L.join('\n');
}

module.exports = { TOOL, brief, browser, check, create, datedFields, during, forTest, fromFile, headerAt, howTo, isGlobal, iso, load, markFile, parse, resolve, restore, save, timeIn, usable, wanted };
