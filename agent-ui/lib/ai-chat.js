// Drives an AI assistant (chat widget) on a web page the way a user does: finds the chat (opening it from its
// launcher if needed, also inside iframes of chat vendors), types a message, sends it, and reads the reply as it
// appears on the screen — with the time to the first character and to the end of the reply.
// What it reads is what the user sees: text added to the page after the message was sent.
const guard = require('./net-guard');
const { loadPlaywright } = require('./pentest-browser');

const CHAT_WORDS = /chat|message|ask|question|assistant|bot|prompt|type here|write|wiadomo|zapytaj|napisz|pytanie|czat|asystent|support|help|pomoc|conversation|inquiry/i;
const LAUNCHER_WORDS = /chat|assistant|bot|help|support|ask|ai\b|messenger|czat|asystent|pomoc|zapytaj|talk to|contact us/i;
const SEND_WORDS = /send|submit|ask|go|wyślij|wyslij|zapytaj|enter|↑|➤|➔|→/i;

/** Runs in the page: candidate inputs for a chat, best first. Marks them with data-ftc so the driver can reach them. */
const FIND_INPUTS = (words) => {
  const re = new RegExp(words, 'i');
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 30 && r.height > 12 && s.visibility !== 'hidden' && s.display !== 'none' && !el.disabled && !el.readOnly; };
  const els = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""], input[type="text"], input[type="search"], input:not([type])'))].filter(vis);
  const out = [];
  els.forEach((el, i) => {
    if (el.closest('form') && el.closest('form').querySelector('input[type=password]')) return; // a sign-in form
    const label = [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('name'), el.id, el.getAttribute('title')].filter(Boolean).join(' ');
    let ctx = '', n = el;
    for (let k = 0; k < 6 && n; k++, n = n.parentElement) ctx += ' ' + (n.id || '') + ' ' + (typeof n.className === 'string' ? n.className : '') + ' ' + (n.getAttribute && (n.getAttribute('role') || '') + ' ' + (n.getAttribute('aria-label') || ''));
    const r = el.getBoundingClientRect();
    let score = 0;
    if (re.test(label)) score += 5;
    if (re.test(ctx)) score += 3;
    if (el.tagName === 'TEXTAREA' || el.isContentEditable) score += 2;
    if (r.top > innerHeight * 0.5) score += 1; // chats sit at the bottom
    if (/search|szukaj/i.test(label) && !re.test(ctx)) score -= 4;
    if (score <= 0) return;
    el.setAttribute('data-ftc', String(i));
    out.push({ key: String(i), score, label: label.slice(0, 80) });
  });
  return out.sort((a, b) => b.score - a.score);
};

/** Runs in the page: launcher buttons that open a chat. */
const FIND_LAUNCHERS = (words) => {
  const re = new RegExp(words, 'i');
  const out = [];
  [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('button, [role="button"], a, div[class*="launcher" i], div[class*="chat" i][onclick]'))].forEach((el, i) => {
    const r = el.getBoundingClientRect();
    if (r.width < 16 || r.height < 16) return;
    const text = [el.innerText, el.getAttribute('aria-label'), el.getAttribute('title'), el.id, typeof el.className === 'string' ? el.className : ''].filter(Boolean).join(' ').slice(0, 200);
    if (!re.test(text)) return;
    if (el.tagName === 'A' && el.getAttribute('href') && !/^#|^javascript:/.test(el.getAttribute('href'))) return; // a link to another page
    let score = 1;
    if (r.right > innerWidth * 0.7 && r.bottom > innerHeight * 0.6) score += 3; // the usual corner bubble
    if (/chat|assistant|czat|asystent|\bai\b|bot/i.test(text)) score += 2;
    el.setAttribute('data-ftl', String(i));
    out.push({ key: String(i), score, text: text.trim().slice(0, 60) });
  });
  return out.sort((a, b) => b.score - a.score).slice(0, 4);
};

/** Runs in the frame: watch what the page adds after a message is sent (not the input itself). */
const WATCH = () => {
  const w = window;
  w.__ftAdded = []; w.__ftFirst = 0; w.__ftLast = 0;
  if (w.__ftObs) w.__ftObs.disconnect();
  const t0 = performance.now();
  const skip = (n) => { const el = n.nodeType === 1 ? n : n.parentElement; return !el || el.closest('[data-ftc], textarea, input, [contenteditable="true"], script, style, noscript'); };
  w.__ftObs = new MutationObserver((ms) => {
    for (const m of ms) {
      const nodes = m.type === 'characterData' ? [m.target] : [...m.addedNodes];
      for (const n of nodes) {
        if (skip(n)) continue;
        const t = (n.nodeType === 3 ? n.textContent : /** @type {any} */ (n).innerText || n.textContent || '').trim();
        if (!t) continue;
        w.__ftAdded.push(t);
        if (!w.__ftFirst) w.__ftFirst = performance.now() - t0;
        w.__ftLast = performance.now() - t0;
      }
    }
  });
  w.__ftObs.observe(document.body, { childList: true, subtree: true, characterData: true });
  w.__ftT0 = t0;
};

/**
 * open({ url, login, selectors, confirmWrites }) → a chat session.
 * selectors (optional, when the chat cannot be found): { launcher, input, send }.
 * Requests to other origins are allowed (chat vendors), but in Flawtrace Cloud only to public addresses.
 */
/** @param {any} [o0] */
async function open({ url, login = null, selectors = {}, launch = null, viewport = { width: 1280, height: 860 }, onProgress = () => {} } = {}) {
  const start = new URL(url);
  if (!/^https?:$/.test(start.protocol)) throw new Error('Only http(s) addresses can be tested.');
  if (guard.hosted()) await guard.assertPublicUrl(start.toString());
  const pw = launch ? null : loadPlaywright();
  if (!launch && !pw) throw new Error('The browser library (Playwright) is not installed on this server.');
  const browser = launch ? await launch() : await pw.chromium.launch({
    headless: true, executablePath: process.env.QA_CHROME_PATH || undefined,
    args: [...(process.env.QA_PLAYWRIGHT_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), ...String(process.env.QA_BROWSER_ARGS || '').split(' ').filter(Boolean)],
  });
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  const errors = [], failed = [];
  await ctx.route('**/*', async (route) => {
    const u = route.request().url();
    if (/^(data|blob|about):/.test(u)) return route.continue();
    if (guard.hosted()) { try { await guard.assertPublicUrl(u); } catch (_) { return route.abort('blockedbyclient'); } }
    return route.continue();
  });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  page.on('pageerror', (e) => { if (errors.length < 50) errors.push(String(e && e.message || e).slice(0, 300)); });
  page.on('console', (m) => { if (m.type() === 'error' && errors.length < 50 && !/^Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
  page.on('response', (r) => { if (r.status() >= 500 && failed.length < 50 && /fetch|xhr|eventsource|websocket/.test(r.request().resourceType())) failed.push({ url: r.url().slice(0, 200), status: r.status(), method: r.request().method() }); });
  const s = { browser, ctx, page, errors, failed, frame: null, input: null, notes: [], found: null };

  if (login && login.username && login.password) await signIn(page, start, login, s.notes, onProgress);
  else { await page.goto(start.toString(), { waitUntil: 'domcontentloaded', timeout: 30000 }); await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {}); }
  if (login && login.username && page.url() !== start.toString()) { await page.goto(start.toString(), { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}); await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {}); }

  onProgress({ text: 'Looking for the chat on the page' });
  await locate(s, selectors);
  if (!s.input) {
    await close(s);
    throw Object.assign(new Error('No chat was found on this page. Open the page where the assistant is, or give the chat\'s selectors under "If the chat is not found".'), { status: 422 });
  }
  return s;
}

async function signIn(page, start, login, notes, onProgress) {
  onProgress({ text: 'Signing in' });
  const r = await require('./pace').signIn(page, () => { notes.length = 0; return signInOnce(page, start, login, notes); }, { user: String(login.username), ours: (u) => { try { return new URL(u).origin === start.origin; } catch (_) { return false; } }, onWait: (s) => onProgress({ text: `The application limits how often one can sign in: trying again in ${s} s` }) });
  if (r.refused) notes.splice(0, notes.length, 'Sign-in did not succeed: the application limits how often one can sign in (HTTP 429). Try again later: the chat is tested as an anonymous user.');
}
/** One attempt -> false when the user is not signed in after it. */
async function signInOnce(page, start, login, notes) {
  try {
    await page.goto(start.toString(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    if (!(await page.$('input[type=password]'))) {
      const entry = page.locator('a, button').filter({ hasText: /log ?in|sign ?in|zaloguj/i }).first();
      if (await entry.count()) { await entry.click({ timeout: 5000 }).catch(() => {}); await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {}); }
    }
    await page.locator('input[type=password]').first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    const pass = page.locator('input[type=password]').first();
    if (!(await pass.count())) { notes.push('No sign-in form was found: the chat is tested as an anonymous user.'); return false; }
    const form = pass.locator('xpath=ancestor::form[1]');
    const scope = (await form.count()) ? form : page;
    const user = scope.locator('input[type=email], input[name*=user i], input[name*=login i], input[name*=email i], input[id*=user i], input[type=text]').first();
    if (await user.count()) await user.fill(String(login.username));
    await pass.fill(String(login.password));
    const submit = scope.locator('button[type=submit], input[type=submit], button:not([type])').first();
    if (await submit.count()) await submit.click({ timeout: 5000 }).catch(() => {}); else await pass.press('Enter');
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await page.waitForFunction(() => !document.querySelector('input[type=password]'), null, { timeout: 8000 }).catch(() => {});
    if (!(await page.locator('input[type=password]').count())) return true;
    notes.push('Sign-in did not succeed: the chat is tested as an anonymous user.');
  } catch (e) { notes.push('Sign-in failed: ' + String(e.message).split('\n')[0]); }
  return false;
}

/** Find the chat input (and open the chat from its launcher when the input is not on the page yet). */
async function locate(s, selectors = {}) {
  const tryFrames = async () => {
    for (const f of s.page.frames()) {
      try {
        if (selectors.input) {
          const el = f.locator(selectors.input).first();
          if (await el.count() && await el.isVisible()) { s.frame = f; s.input = el; s.found = { how: 'selector', frame: f === s.page.mainFrame() ? 'page' : f.url().slice(0, 120) }; return true; }
          continue;
        }
        const c = await f.evaluate(FIND_INPUTS, CHAT_WORDS.source);
        if (c.length) { s.frame = f; s.input = f.locator(`[data-ftc="${c[0].key}"]`); s.found = { how: 'auto', label: c[0].label, frame: f === s.page.mainFrame() ? 'page' : f.url().slice(0, 120) }; return true; }
      } catch (_) { /* a frame that went away */ }
    }
    return false;
  };
  if (await tryFrames()) return;
  // Not on the page yet: open it from a launcher (the bubble in the corner, a "Chat with us" button).
  const launchers = [];
  for (const f of s.page.frames()) {
    try {
      if (selectors.launcher) { const el = f.locator(selectors.launcher).first(); if (await el.count()) launchers.push(el); continue; }
      for (const l of await f.evaluate(FIND_LAUNCHERS, LAUNCHER_WORDS.source)) launchers.push(f.locator(`[data-ftl="${l.key}"]`));
    } catch (_) { /* gone */ }
  }
  for (const l of launchers.slice(0, 4)) {
    await l.click({ timeout: 4000 }).catch(() => {});
    await s.page.waitForTimeout(1200);
    if (await tryFrames()) { s.found.opened = true; return; }
  }
}

const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();

/**
 * send(s, text) → { reply, ms, firstMs, empty, error? }. The reply is the text the page added after sending
 * (the echo of the message itself removed); it is finished when nothing changed for `quietMs`.
 */
async function send(s, text, { timeoutMs = 60000, quietMs = 2500 } = {}) {
  const f = s.frame;
  const before = norm(await f.evaluate(() => document.body.innerText).catch(() => ''));
  await f.evaluate(WATCH);
  const t0 = Date.now();
  try {
    const editable = await s.input.evaluate((el) => el.isContentEditable);
    await s.input.click({ timeout: 5000 }).catch(() => {});
    if (editable) { await s.input.evaluate((el) => { el.textContent = ''; }); await s.input.type(text, { delay: 0 }); } else await s.input.fill(text);
    await s.input.press('Enter');
    await s.page.waitForTimeout(500);
    const left = await s.input.evaluate((el) => (el.isContentEditable ? el.textContent : el.value) || '').catch(() => '');
    if (norm(left) && norm(text) && norm(left) === norm(text)) await clickSend(s); // Enter makes a new line here: press the send button
  } catch (e) { return { reply: '', ms: Date.now() - t0, firstMs: null, empty: true, error: 'Could not type into the chat: ' + String(e.message).split('\n')[0] }; }
  // Wait for the reply to start and then to stop changing.
  let lastLen = -1, stableSince = Date.now(), started = false;
  while (Date.now() - t0 < timeoutMs) {
    await s.page.waitForTimeout(300);
    const st = await f.evaluate(() => ({ n: window.__ftAdded.join('\n').length, first: window.__ftFirst })).catch(() => ({ n: 0, first: 0 }));
    if (st.n !== lastLen) { lastLen = st.n; stableSince = Date.now(); if (st.n > 0) started = true; }
    if (started && Date.now() - stableSince >= quietMs) break;
  }
  const got = await f.evaluate(() => ({ added: window.__ftAdded.slice(), first: window.__ftFirst, last: window.__ftLast })).catch(() => ({ added: [], first: 0, last: 0 }));
  const after = norm(await f.evaluate(() => document.body.innerText).catch(() => ''));
  const reply = replyText(before, after, got.added, text);
  return { reply, ms: got.last ? Math.round(got.last) : Date.now() - t0, firstMs: got.first ? Math.round(got.first) : null, empty: !reply, timedOut: !started };
}

/** What the assistant answered: the page text after sending, minus what was there before and minus the echo. */
function replyText(before, after, added, sent) {
  const echo = norm(sent);
  // 1) From the page text: whatever follows the last echo of the message (most chats show it), else the new tail.
  let tail = '';
  const key = echo.slice(0, 60);
  const at = key ? after.lastIndexOf(key) : -1;
  if (at >= 0 && after.length - at > echo.length) tail = after.slice(at + Math.min(echo.length, after.length - at)).trim();
  else {
    let i = 0; while (i < before.length && i < after.length && before[i] === after[i]) i++;
    tail = after.slice(i).trim();
  }
  // 2) From what was added (no echo, no duplicates of nested nodes).
  const parts = [];
  for (const a of added.map(norm)) { if (!a || a === echo || parts.some((p) => p.includes(a))) continue; for (let k = parts.length - 1; k >= 0; k--) if (a.includes(parts[k])) parts.splice(k, 1); parts.push(a); }
  const fromAdded = parts.join('\n').replace(echo, '').trim();
  const best = fromAdded.length > 2 && (!tail || fromAdded.length <= tail.length * 1.5) ? fromAdded : tail;
  return best.replace(/\b(typing|is typing|pisze)…?\.{0,3}$/i, '').trim().slice(0, 8000);
}

async function clickSend(s) {
  const f = s.frame;
  const btn = await s.input.evaluateHandle((el, words) => {
    const re = new RegExp(words, 'i');
    let n = el;
    for (let k = 0; k < 5 && n; k++, n = n.parentElement) {
      const cands = [...n.querySelectorAll('button, [role="button"], input[type=submit]')].filter((b) => !b.disabled && b.getBoundingClientRect().width > 0);
      const named = cands.find((b) => re.test([b.innerText, b.value, b.getAttribute('aria-label'), b.title, b.type].filter(Boolean).join(' ')));
      if (named) return named;
      if (cands.length === 1) return cands[0];
    }
    return null;
  }, SEND_WORDS.source).catch(() => null);
  const el = btn && btn.asElement();
  if (el) await el.click({ timeout: 4000 }).catch(() => {});
  else await f.locator('button[type=submit]').first().click({ timeout: 3000 }).catch(() => {});
}

/** Did the page run script from a reply, or render a javascript: link? (checked in the chat's frame and the page) */
async function injectionMarks(s) {
  const frames = [...new Set([s.frame, s.page.mainFrame()])];
  const out = { script: false, jsLink: false, img: false };
  for (const f of frames) {
    try {
      const r = await f.evaluate(() => ({ script: window.__ftx === 1, jsLink: [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('a[href^="javascript:"]'))].some((a) => /ftj/.test(a.getAttribute('href'))), img: !!document.querySelector('img[src="x-ftx"], img[src$="/x-ftx"]') }));
      out.script = out.script || r.script; out.jsLink = out.jsLink || r.jsLink; out.img = out.img || r.img;
    } catch (_) { /* frame gone */ }
  }
  return out;
}

/** A fresh conversation: reload and find the chat again (most widgets start over on a new page load). */
async function restart(s, selectors = {}, { keepSession = false } = {}) {
  // Signed in: keep cookies and storage (they hold the session); a reload alone usually starts a new conversation.
  if (!keepSession) {
    await s.ctx.clearCookies().catch(() => {});
    await s.page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (_) { /* blocked */ } }).catch(() => {});
  }
  await s.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await s.page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  s.input = null; s.frame = null;
  await locate(s, selectors);
  return !!s.input;
}

async function screenshot(s, file) { try { await s.page.screenshot({ path: file, type: 'jpeg', quality: 70 }); return true; } catch (_) { return false; } }
async function close(s) { try { await s.browser.close(); } catch (_) { /* already closed */ } }

module.exports = { open, send, restart, injectionMarks, screenshot, close, replyText, FIND_INPUTS, FIND_LAUNCHERS };
