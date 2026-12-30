// UI Tests: is a FAIL real? The app replays the run without a model and looks for the evidence again.
// The browser answers each action of the agent with the Playwright code it ran; the proxy writes that code on the
// action's line of the navigation log (lib/ui-nav.js). After the report, when it has FAIL lines, the same actions run
// again in a fresh browser (the pre-flight session, the same viewport), and after each one the page is read.
// A FAIL line quotes what the page showed; the quotes the browser really returned in the run are its evidence. Where and
// when they were on the page counts too (lib/ui-shown.js): a name in the field it was typed into was not saved yet.
//   reproduced      every piece of evidence is on the page again: the defect does not depend on timing or luck
//   not reproduced  some evidence did not come back: a flaky or timing-dependent result, OR data the first run left
//                   behind (an account that now "already exists"); shown to the tester, nothing is hidden or changed
//   not reached     the replay stopped before the end and the evidence had not come up: it cannot judge the line
//   no evidence     the line quotes nothing the browser showed: the replay cannot judge it
// Data: the run put its tag (lib/uitest.dataTag) into every value it created; the replay types a fresh tag instead, so
// it does not run into the data the run left ("already exists"), and reads it back as the run's tag before comparing.
// A row of a list is found again by what it says, never by its place alone (lib/ui-row.js): another record may stand there.
// The code is never evaluated: it is parsed into a short list of allowed Playwright calls with literal arguments
// (strings, numbers, { name: 'x', exact: true }). Anything else stops the replay at that step, and only the page under
// test is reachable. QA_UI_CONFIRM=0 turns it off.
const { sameSite } = require('./ui-site');
const { aim, byPlace } = require('./ui-row');

const LOCATORS = new Set(['getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTestId', 'getByTitle', 'getByAltText', 'locator', 'first', 'last', 'nth', 'filter', 'contentFrame']);
const ACTIONS = new Set(['click', 'dblclick', 'fill', 'press', 'pressSequentially', 'type', 'check', 'uncheck', 'setChecked', 'selectOption', 'hover', 'clear', 'focus', 'blur', 'tap']);
const PAGE = new Set(['goto', 'goBack', 'goForward', 'reload', 'setViewportSize']);

/** Literal JS values: 'str', "str", `str` (no ${}), numbers, true/false/null, [..], { key: value }. Throws on anything else. */
function literals(src) {
  let i = 0;
  const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
  const str = () => {
    const q = src[i++];
    let out = '';
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\') { const c = src[++i]; out += c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c; i++; continue; }
      if (q === '`' && src[i] === '$' && src[i + 1] === '{') throw new Error('template expression');
      out += src[i++];
    }
    if (src[i] !== q) throw new Error('unterminated string');
    i++;
    return out;
  };
  const value = () => {
    ws();
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') return str();
    if (c === '{') {
      i++; const o = {};
      for (;;) {
        ws(); if (src[i] === '}') { i++; return o; }
        const k = src[i] === "'" || src[i] === '"' ? str() : (src.slice(i).match(/^[A-Za-z_]\w*/) || [''])[0];
        if (!k) throw new Error('object key');
        if (!(src[i] === "'" || src[i] === '"')) i += k.length;
        ws(); if (src[i++] !== ':') throw new Error('expected :');
        o[k] = value(); ws();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === '}') { i++; return o; }
        throw new Error('object');
      }
    }
    if (c === '[') {
      i++; const a = [];
      for (;;) { ws(); if (src[i] === ']') { i++; return a; } a.push(value()); ws(); if (src[i] === ',') i++; else if (src[i] === ']') { i++; return a; } else throw new Error('array'); }
    }
    const m = src.slice(i).match(/^(-?\d+(?:\.\d+)?|true|false|null)\b/);
    if (!m) throw new Error('not a literal: ' + src.slice(i, i + 20));
    i += m[0].length;
    return JSON.parse(m[0]);
  };
  const args = [];
  ws();
  while (i < src.length) { args.push(value()); ws(); if (src[i] === ',') i++; ws(); }
  return args;
}

/** How deep the brackets of a piece of code are still open, outside its strings. */
function opened(src) {
  let depth = 0, q = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
    if (c === "'" || c === '"' || c === '`') q = c; else if (/[([{]/.test(c)) depth++; else if (/[)\]}]/.test(c)) depth--;
  }
  return depth;
}
/** The calls in the code of one action: one that is written over several lines ("click({ button: 'right' })") is one, a comment ("// Press Enter") is none. */
function codeLines(code) {
  const out = []; let part = '';
  for (const line of String(code || '').split('\n').map((x) => x.trim())) {
    if (!line || (!part && line.startsWith('//'))) continue;
    part = part ? `${part} ${line}` : line;
    if (opened(part) <= 0) { out.push(part); part = ''; }
  }
  return part ? [...out, part] : out;
}

/** Splits "a(...).b(...)" into calls, respecting strings and nesting. */
function calls(expr) {
  const out = [];
  let i = 0;
  while (i < expr.length) {
    if (expr[i] === '.') { i++; continue; }
    const name = (expr.slice(i).match(/^[A-Za-z_]\w*/) || [''])[0];
    if (!name) throw new Error('unexpected ' + expr.slice(i, i + 10));
    i += name.length;
    if (expr[i] !== '(') { out.push({ name, prop: true }); continue; }
    let depth = 0, j = i, q = '';
    for (; j < expr.length; j++) {
      const c = expr[j];
      if (q) { if (c === '\\') j++; else if (c === q) q = ''; continue; }
      if (c === "'" || c === '"' || c === '`') q = c;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) break;
    }
    const inside = expr.slice(i + 1, j);
    out.push(name === 'dragTo' && /^page\./.test(inside) ? { name, args: [], to: calls(inside.slice(5)) } : { name, args: literals(inside) });
    i = j + 1;
  }
  return out;
}

/** One line of recorded code as a step, or throws when it is not a plain Playwright call the replay allows. */
function parseLine(line) {
  const m = String(line).trim().match(/^await\s+page\.(.+?);?$/);
  if (!m) throw new Error('not a page call');
  const chain = calls(m[1]);
  if (chain[0].name === 'keyboard' && chain[0].prop && chain.length === 2 && ['press', 'type', 'insertText'].includes(chain[1].name)) return { kind: 'keyboard', call: chain[1] };
  if (chain.length === 1 && PAGE.has(chain[0].name)) return { kind: 'page', call: chain[0] };
  const last = chain[chain.length - 1], where = [...chain.slice(0, -1), ...(last.to || [])];
  if (!(ACTIONS.has(last.name) || last.to) || where.some((c) => c.prop || !LOCATORS.has(c.name))) throw new Error('not allowed: ' + chain.map((c) => c.name).join('.'));
  // What stands at a place of a list now may be another record (lib/ui-row.js), and a drag has two of them.
  if (last.to && (byPlace(chain.slice(0, -1)) || byPlace(last.to))) throw new Error('a drag that names a place of a list');
  return { kind: 'locator', chain: chain.slice(0, -1), call: last };
}

/** The recorded code of a run as steps. Stops at the first line it cannot replay. act: the action a step belongs to, by number. */
function stepsOf(navLines) {
  /** @type {any[]} */
  const steps = [], { isStep } = require('./ui-shown');
  let act = 0;
  // who: the user who acted, in a run with several users (lib/ui-users.js).
  for (const l of navLines || []) {
    if (!isStep(l)) { if (l.kind !== 'action' || l.error || l.refused) continue; return { steps, stop: `step ${steps.length + 1} (${l.tool}) recorded no code` }; }
    act++;
    const who = l.user ? { who: l.user } : {};
    // An e-mail the run read (lib/mail-inbox.js): the replay waits for the same e-mail to its own address and uses its
    // links and codes where the run used the old ones.
    if (l.kind === 'mail') { steps.push({ kind: 'mail', act, to: l.to, subject: l.subject || '', links: l.links || [], codes: l.codes || [], source: `${l.tool} ${l.to}`, target: l.tool }); continue; }
    // The run moved the time of the application (lib/clock.js): the replay does the same.
    if (l.kind === 'time') { steps.push({ kind: 'time', act, to: l.to, source: `time_set ${l.to}`, target: 'time_set' }); continue; }
    // A question of the browser itself ("Delete this task?"): it gets the same answer.
    if (!l.code) { steps.push({ kind: 'dialog', act, accept: !!l.answer.accept, text: l.answer.text, source: `${l.answer.accept ? 'accept' : 'dismiss'} the question of the browser`, target: l.tool, ...who }); continue; }
    const lines = codeLines(l.code), rows = Array.isArray(l.rows) ? l.rows : [];
    for (const [i, line] of lines.entries()) {
      const row = rows.length === lines.length ? rows[i] : rows.length === 1 ? rows[0] : null; // the row it acted in
      try { steps.push({ ...parseLine(line), act, source: line, target: l.target || l.tool, ...who, ...(row && Array.isArray(row.says) ? { row } : {}) }); } catch (e) { return { steps, stop: `"${line.slice(0, 80)}" cannot be replayed (${e.message})` }; }
    }
  }
  return { steps, stop: '' };
}

const SECRET = /<secret>(\w+)<\/secret>/g;
const withSecrets = (v, secrets) => (typeof v === 'string' ? v.replace(SECRET, (all, k) => (k in secrets ? secrets[k] : all)) : v);
/** The run's tag swapped for the replay's own, in every string argument (typed values, addresses, locator names). */
const retag = (v, tags) => (tags && typeof v === 'string' ? v.split(tags.run).join(tags.replay) : v && typeof v === 'object' && !Array.isArray(v) && tags ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, retag(x, tags)])) : v);

async function runStep(page, step, { origin, secrets, timeout, tags, mail = null, subs = new Map(), mailSeen = new Set(), own = null }) {
  if (step.kind === 'mail') {
    if (!mail) throw new Error('the run read an e-mail and no test mail inbox is set up for the replay');
    const to = retag(step.to, tags);
    const m = await /** @type {any} */ (require('./mail-inbox')).waitFor(mail, { to, subject: step.subject, timeoutMs: 30000, skip: mailSeen });
    if (!m) throw new Error(`no e-mail to ${to} arrived in 30 s`);
    mailSeen.add(m.id);
    // The n-th link and code of the new e-mail stand for the n-th of the run's e-mail.
    step.links.forEach((old, i) => { if (m.links[i]) subs.set(old, m.links[i]); });
    step.codes.forEach((old, i) => { if (m.codes[i]) subs.set(old, m.codes[i]); });
    return m;
  }
  const swap = (v) => (typeof v === 'string' && subs.has(v) ? subs.get(v) : v);
  const args = step.call.args.map((a) => retag(withSecrets(swap(a), secrets), tags));
  if (step.kind === 'page') {
    if (step.call.name === 'setViewportSize') return page.setViewportSize(args[0]);
    if (step.call.name === 'goto' && !sameSite(new URL(args[0], origin).href, origin)) throw new Error('another site');
    return page[step.call.name](...(step.call.name === 'goto' ? [new URL(args[0], origin).href, { timeout: 30000 }] : [{ timeout: 30000 }]));
  }
  if (step.kind === 'keyboard') return page.keyboard[step.call.name](...args);
  const build = (chain) => { let loc = page; for (const c of chain) loc = loc[c.name](...c.args.map((a) => retag(withSecrets(a, secrets), tags))); return loc; };
  if (step.call.to) return build(step.chain).dragTo(build(step.call.to), { timeout });
  // These take their options alone: click({ button: 'right' }).
  const name = step.call.name, opts = ['click', 'dblclick', 'check', 'uncheck', 'hover', 'tap', 'clear', 'focus', 'blur'].includes(name) ? [{ ...args.splice(0)[0], timeout }] : [];
  const has = (t) => !!tags && t.toLowerCase().includes(tags.run.toLowerCase()), now = (t) => { const x = withSecrets(t, secrets); return tags ? x.replace(new RegExp(tags.run, 'gi'), tags.replay) : x; };
  const here = (list) => (list || []).map(now).filter((t) => !/<secret>/.test(t));
  const where = { row: step.row && { ...step.row, says: here(step.row.says), fields: here(step.row.fields), holds: here(step.row.holds) }, tag: tags ? tags.replay : '', acts: !/^(hover|focus|blur)$/.test(name) };
  const on = (el) => (name === 'clear' ? el.fill('') : name === 'blur' ? el.evaluate((x) => x.blur()) : el[name === 'pressSequentially' ? 'type' : name](...args, ...(name === 'focus' ? [] : opts)));
  for (const t0 = Date.now(); ;) {
    // A list that is still being drawn has a moment to show the row, and an element drawn anew meanwhile is looked for again.
    try {
      const to = await aim(step.chain, build, where);
      if (own && ((to && to.mine) || has(JSON.stringify(step.chain)))) own.sure();
      return await (to ? on(to.el) : build(step.chain)[name](...args, ...opts));
    } catch (e) {
      const more = e.look ? (e.look === 'none' ? timeout : Math.min(timeout, 3000)) : /not attached to the DOM/i.test(String(e.message)) ? 1000 : 0;
      if (Date.now() - t0 >= more) throw e;
      await page.waitForTimeout(200);
    }
  }
}

const EDITORS = '[contenteditable=""], [contenteditable=true], [contenteditable=plaintext-only]';
/** What a page shows now, for lib/ui-shown.js reader(). In the mode for agents the snapshot also shows what is in a frame. */
async function lookAt(page) {
  const body = page.locator('body');
  const drawn = await body.evaluate((el, editors) => ({ text: el.innerText, editors: [...el.querySelectorAll(editors)].map((x) => x.innerText) }), EDITORS, { timeout: 3000 }).catch(() => ({ text: '', editors: [] }));
  const snapshot = await body.ariaSnapshot({ mode: 'ai', timeout: 3000 }).catch(() => body.ariaSnapshot({ timeout: 3000 })).catch(() => '');
  return { ...drawn, snapshot, url: page.url(), title: await page.title().catch(() => '') };
}

const WAIT = 6000, WAITS = 30000; // how long a page gets to show what is expected of it: after one action, and all of them
/**
 * Replays the recorded actions. Returns { ran, of, stop, pages, texts, who }: pages are what the page showed after each
 * action (lib/ui-shown.js), texts the same as plain texts (two per page), and who the user of each ('' with one user);
 * when says how often the time had been moved at each text, nth after how many actions it was read.
 * opts.launch: () => browser (tests); otherwise Playwright from the server.
 * opts.users: [{ label, storageFile }] of a run with several users, the first one first. Each gets a session of its own
 * in the same browser, and every step runs in the session of the user who did it.
 * opts.leave: the sessions stay in their files as they are at the end, for a browser that only looks at the pages.
 * opts.allow: ids of the data prepared for the replay. It deletes only those and what it made itself (lib/ui-own.js).
 * opts.expect: what should be on the page after which action (lib/ui-shown.js expectations): it is waited for.
 * trouble in the result: how the application itself failed on the way ("HTTP 500 to POST /api/orders").
 */
async function replay({ url, navLines, secrets = {}, storageFile = '', device = '', launch = null, deadlineMs = 90000, timeout = 8000, tag = '', mail = null, visual = null, access = null, users = [], time = null, at = '', allow = [], leave = false, expect = null }) {
  const tags = tag && tag.length >= 4 ? { run: tag, replay: 'fr' + require('crypto').randomBytes(3).toString('hex') } : null;
  const origin = new URL(url).origin;
  const { steps, stop } = stepsOf(navLines), shown = require('./ui-shown');
  /** @type {any} */
  const out = { ran: 0, of: steps.length, stop, pages: [], typed: [], texts: [], who: [], when: [], nth: [], trouble: [] };
  if (!steps.length) return out;
  const { same } = require('./ui-users');
  const stranger = steps.find((s) => s.who && !users.some((u) => same(u.label, s.who)));
  if (stranger) return { ...out, stop: `the run acted as "${stranger.who}", and the replay was given no such user` };
  const guard = require('./net-guard');
  if (require('./hosted').HOSTED) await guard.assertPublicUrl(url);
  const pw = launch ? null : require('./pentest-browser').loadPlaywright();
  if (!launch && !pw) return { ...out, stop: 'the browser library (Playwright) is not installed on this server' };
  // The same rules as in the agent's browser (lib/ui-net.js): the site loads what it needs, the tab stays on it.
  const context = require('./ui-context');
  if (time && (at || steps.some((s) => s.kind === 'time'))) await time.start(at); // the time the run started at
  const own = require('./ui-own').create({ url, allow, steps, tag: tags ? tags.replay : '', signedIn: !!storageFile });
  const first = await context.open({ url, access, launch, pw, device, storageFile, time, own });
  const { browser } = first, contexts = [first.ctx];
  const t0 = Date.now(), pages = new Map(); // user -> the page, its settle() and its session file, opened when the user first acts
  // A page of one user and how to wait until it is quiet.
  const watched = (page) => {
    // Requests in flight: after a click a page often sends a fetch whose answer changes the text, and the load state
    // ("networkidle") was reached long before, so it does not wait for it. settle() does.
    // Counted one by one: a request that a navigation cut off never reports its end, and one that stays open (a stream, a
    // long poll) is no answer to wait for. Either kept a plain counter above zero, so each later step waited its whole limit.
    const open = new Map();
    let lastNet = Date.now(), leaving = false;
    page.on('request', (q) => {
      if (/^(eventsource|websocket|ping|media)$/.test(q.resourceType())) return;
      try { if (q.isNavigationRequest() && q.frame() === page.mainFrame()) leaving = true; } catch (_) { /* a frame that is gone */ }
      open.set(q, Date.now()); lastNet = Date.now();
    });
    const done = (q) => { if (open.delete(q)) lastNet = Date.now(); };
    page.on('requestfinished', done); page.on('requestfailed', done);
    // A new document: what the old one was still loading is over. (An address change inside a single-page app is not one.)
    page.on('framenavigated', (f) => { if (f === page.mainFrame() && leaving) { leaving = false; open.clear(); } });
    const busy = () => { const t = Date.now(); for (const at of open.values()) if (t - at < 3000) return true; return false; };
    const settle = async (maxMs = 3000) => {
      const end = Date.now() + maxMs;
      await new Promise((r) => setTimeout(r, 50));
      while (Date.now() < end && (busy() || Date.now() - lastNet < 300)) await new Promise((r) => setTimeout(r, 50));
    };
    // The questions of the browser itself get the answers of the run; one that did not come up there is refused.
    const w = { page, settle, read: shown.reader(), answers: [], asked: [], act: 0 };
    page.on('dialog', (d) => {
      const leaves = d.type() === 'beforeunload', a = leaves ? null : w.answers.shift();
      if (!leaves) w.asked.push(d.message());
      (a ? a.accept : leaves) ? d.accept(a && a.text !== undefined ? retag(withSecrets(String(a.text), secrets), tags) : undefined).catch(() => {}) : d.dismiss().catch(() => {});
    });
    return w;
  };
  try {
    const pageOf = async (who) => {
      const u = users.find((x) => same(x.label, who)) || users[0] || { label: '' };
      if (!pages.has(u.label)) {
        const s = u === users[0] || !users.length ? first : await context.session({ browser, url, access, pw, device, storageFile: u.storageFile || '', time, own });
        if (s !== first) contexts.push(s.ctx);
        const w = watched(s.page);
        await w.page.goto(url, { timeout: 30000 }).catch(() => {});
        pages.set(u.label, Object.assign(w, { file: s === first ? storageFile : u.storageFile || '', who: users.length > 1 ? u.label : '' }));
      }
      return pages.get(u.label);
    };
    await pageOf('');
    // The test inbox of the replay: only mail that arrives from now on.
    const inbox = mail ? { ...mail, since: Date.now() } : null;
    const subs = new Map(), mailSeen = new Set();
    let moved = 0, waited = 0; // moved: how often the time was moved so far
    // Read back as the run's tag, so the evidence of the run can be found in it.
    // (also in capitals: a page may show "ANNA_FR1A2B3C").
    const back = (t) => (tags ? t.split(tags.replay).join(tags.run).split(tags.replay.toUpperCase()).join(tags.run.toUpperCase()) : t);
    let last = null;
    /** One page of the story. A page that did not change since is not written down twice. */
    const add = (p, step, who) => {
      const page = { ...p, act: step.act, who, when: moved, nth: out.ran, sure: true };
      if (last && last.act === step.act && last.nth === out.ran && last.who === who && last.raw.join() === p.raw.join()) return last;
      out.pages.push(page); last = page;
      for (const t of p.raw) { out.texts.push(t); out.who.push(who); out.when.push(moved); out.nth.push(out.ran); }
      return page;
    };
    const plain = (t) => ({ ...shown.story([t]).pages[0], raw: [t] });
    const look = async (w, step) => { const x = await lookAt(w.page); return add(w.read.read({ ...x, text: back(x.text), snapshot: back(x.snapshot), title: back(x.title), url: back(x.url), editors: x.editors.map(back) }), step, w.who); };
    for (const [i, step] of steps.entries()) {
      if (Date.now() - t0 - waited > deadlineMs) { out.stop = 'the replay took too long'; break; }
      if (step.kind === 'time') {
        try { if (!time) throw new Error('the run moved the time of the application, which is no longer set under Sources'); await time.move(step.to); for (const c of contexts) await require('./clock').browser(c, time.offset); } catch (e) { out.stop = `the time could not be moved to ${step.to}: ${String(e && e.message || e).slice(0, 160)}`; break; }
        out.ran++; moved++; continue;
      }
      const w = await pageOf(step.who), { page, settle } = w;
      let got; own.step(step.kind === 'page');
      if (step.kind !== 'dialog') { w.asked.length = 0; w.answers = []; for (let k = i + 1; k < steps.length && steps[k].kind === 'dialog' && steps[k].who === step.who; k++) w.answers.push(steps[k]); }
      try {
        if (step.kind === 'dialog') {
          for (const end = Date.now() + timeout; !w.asked.length && Date.now() < end;) await page.waitForTimeout(100);
          if (!w.asked.length) throw new Error('the page asked nothing this time');
          got = w.asked.shift();
        } else got = await runStep(page, step, { origin, secrets, timeout, tags, mail: inbox, subs, mailSeen, own });
      } catch (e) { out.stop = own.held() || `"${step.source.slice(0, 80)}" failed in the replay: ${String(e && e.message || e).split('\n')[0].slice(0, 120)}`; break; }
      if (own.held()) { out.stop = own.held(); break; }
      out.ran++;
      if (step.kind === 'mail') { add(plain(back(`${got.subject}\n${got.text}`)), step, ''); continue; } // the e-mail is evidence too
      if (step.kind === 'dialog') add(plain(back(got)), { act: w.act }, w.who); // and so is a question of the browser, which came before its answer
      else { const did = shown.didOf(step), typed = did.typed.map((v) => back(retag(withSecrets(subs.has(v) ? subs.get(v) : v, secrets), tags))); w.read.did({ ...did, typed }); out.typed.push(...typed); }
      w.act = step.act;
      const next = steps[i + 1];
      if (w.asked.length && next && next.kind === 'dialog' && next.who === step.who) continue; // what comes now is the work of the answer
      await page.waitForLoadState('load', { timeout: 3000 }).catch(() => {}); // the network itself: settle()
      await settle();
      if (own.held()) { out.ran--; out.stop = own.held(); break; } // what the page says now is about the request that was held back
      let now = await look(w, step);
      // The page is quiet, but what it should show may still come (or go), and nothing says when: it gets a moment.
      if (expect && !(next && next.act === step.act)) {
        const from = Date.now(), most = Math.min(WAIT, WAITS - waited);
        while (!expect.met(step.act, now) && Date.now() - from < most) { await page.waitForTimeout(250); now = await look(w, step); }
        expect.over(step.act, now); waited += Date.now() - from;
        if (own.held()) { out.ran--; out.stop = own.held(); break; }
      }
      if (visual) await visual.after(page, w.who); // checkpoints of the visual check (lib/ui-visual.js)
    }
    if (visual) await visual.end();
    if (leave) for (const p of pages.values()) if (p.file) await require('./ui-session').save(p.file, p.page, url).catch(() => {});
  } finally { out.trouble = own.trouble(); await browser.close().catch(() => {}); }
  return out;
}

/**
 * The verdict per FAIL line: what it quotes that the run's browser showed, and whether the replay showed it again.
 * now: the result of the replay (or its texts alone); was: the story of the run (lib/ui-shown.js ofRun). A result also
 * holds what a later retest compares: after which action a text was shown, what was missing, the states of controls.
 */
function judge(report, seen, now, { stopped = false, who = [], when = [], nth = [], was = null } = {}) {
  const shown = require('./ui-shown');
  const st = shown.story(now, { who, when, nth }), run = was || shown.story([]), all = shown.seenPage(seen, [...run.typed, ...st.typed]);
  return shown.linesOf(report, 'FAIL').map(({ line, ref }) => ({ ref, ...shown.failed(line, st, run, all, { stopped }) }));
}

const hasFail = (report) => /^\s*\[[sa]\d+\]\s*FAIL\b/im.test(String(report || ''));
/** The whole check: replay when the report has FAIL lines, then a verdict per line. Never throws. */
/** @param {any} o0 */
async function confirm({ report, seen, navLines, url, secrets, storageFile, device, launch, tag = '', mail = null, access = null, users = [], time = null, at = '', leave = false, was = null }) {
  if (!hasFail(report)) return null;
  const t0 = Date.now(), shown = require('./ui-shown');
  try {
    const run = was || shown.ofRun(navLines, '', secrets);
    const r = await replay({ url, navLines, secrets, storageFile, device, launch, tag, mail, access, users, time, at, leave, expect: shown.expectFails(report, run, shown.seenPage(seen, run.typed)) });
    const fails = judge(report, seen, r, { stopped: !!r.stop || r.ran < r.of, was: run });
    return { ran: r.ran, of: r.of, stop: r.stop || '', seconds: Math.round((Date.now() - t0) / 1000), ...(r.trouble && r.trouble.length ? { trouble: r.trouble.slice(0, 10) } : {}), fails, reproduced: fails.filter((f) => f.result === 'reproduced').length, notReproduced: fails.filter((f) => f.result === 'not reproduced').length, notReached: fails.filter((f) => f.result === 'not reached').length };
  } catch (e) { return { ran: 0, of: 0, stop: String(e && e.message || e).slice(0, 200), fails: [], reproduced: 0, notReproduced: 0, notReached: 0, seconds: Math.round((Date.now() - t0) / 1000) }; }
}

/** One line for the run log. */
function text(c) {
  if (!c) return '';
  const parts = [`Replay without the model: ${c.ran} of ${c.of} action(s) in ${c.seconds} s`];
  if (c.fails.length) parts.push(`${c.reproduced} FAIL line(s) reproduced${c.notReproduced ? `, ${c.notReproduced} not reproduced (flaky, timing, or data left by the first run)` : ''}${c.notReached ? `, ${c.notReached} not reached (the replay stopped first)` : ''}`);
  if (c.stop) parts.push(`stopped: ${c.stop}`);
  return parts.join('; ');
}

module.exports = { codeLines, confirm, hasFail, judge, literals, parseLine, replay, stepsOf, text };
