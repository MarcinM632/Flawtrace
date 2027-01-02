// Eksplorator aplikacji webowej "tylko adres": prawdziwa przeglądarka (Playwright) poznaje aplikację bez żadnych
// źródeł — bez Jiry, Confluence, repozytorium i specyfikacji. Odwiedza strony tego samego pochodzenia (także trasy
// SPA, które pojawiają się dopiero po kliknięciu), zapisuje nagłówki, linki, formularze z ich ograniczeniami,
// wywołania API (metoda, szablon ścieżki, status, kształt JSON), błędy konsoli i wyjątki, czasy ładowania, zrzuty.
//
// Bezpieczeństwo (nadrzędne):
// - Tryb bezpieczny (domyślny): przeglądarka NIE MOŻE niczego zapisać — każde żądanie POST/PUT/PATCH/DELETE jest
//   przerywane, zanim wyjdzie (poza samym logowaniem). Kliknięcia omijają przyciski niszczące i wylogowanie.
// - Tylko to samo pochodzenie co adres startowy; obce adresy: zasoby (GET) tak, nawigacja nie.
// - W chmurze każdy adres przechodzi przez strażnika SSRF (net-guard), tak jak fetch.
// Wynik to mapa aplikacji (pure JSON). Defekty liczy z niej osobno lib/explore-findings.js.
const fs = require('fs');
const path = require('path');
const guard = require('./net-guard');
const { loadPlaywright } = require('./pentest-browser');
const siteLib = require('./ui-site');
const { LIVE, drawn, settled, shown, watch } = require('./page-settle');
const uiSession = require('./ui-session');

// Tekst przycisku/linku, którego eksplorator nigdy nie kliknie sam (szkoda, wylogowanie, płatność, wysłanie).
const DESTRUCTIVE = /\b(delete|remove|destroy|erase|drop|purge|deactivate|close account|cancel (subscription|order|account)|unsubscribe|log ?out|sign ?out|wyloguj|usuń|usun|skasuj|pay|buy|purchase|checkout|order now|place order|zapłać|kup|zamów|submit|send|wyślij|confirm|zatwierdź|transfer|withdraw|reset)\b/i;
const OUR_BLOCK = /failed to fetch|networkerror when attempting to fetch|network ?error|load failed|request failed|err_blocked_by_client|\bxhr post error/i;
// Service workers are off in the test (they would hide the traffic), so a page that registers one complains about it.
const OUR_WORKER = /service ?worker/i;
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** /orders/42/items/3fa8… → /orders/{id}/items/{id} (szablon ścieżki strony i API). */
const template = (p) => String(p).split('?')[0].split('/').map((s) => (/^\d+$/.test(s) || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(s) || /^[0-9a-f]{24}$/i.test(s) ? '{id}' : s)).join('/') || '/';
// Writes that keep the user signed in or the page connected. Stopped, they would sign the user out or show "connection
// lost", and the safe mode would report its own damage as a defect of the application.
const KEEPS_ALIVE = /(^|[/_.-])(renew|refresh|refresh[_-]?tokens?|tokens?[/_-]refresh|keep-?alive|heartbeat|ping)\/?$/i;
const alive = (u) => LIVE.test(u) || KEEPS_ALIVE.test(new URL(u).pathname);
/** The part of a query that chooses the page: ?controller=board&action=show, ?c=config, ?page=users. Records and filters are not. */
const ROUTE_KEY = /^(c|a|m|controller|action|module|page|view|route|section|tab|do|task|option|plugin|p)$/i;
function routeQuery(search) {
  const q = [...new URLSearchParams(search)].filter(([k, v]) => ROUTE_KEY.test(k) && /^[a-z][\w./-]{0,40}$/i.test(v));
  return q.length ? '?' + q.map(([k, v]) => `${k}=${v}`).join('&') : '';
}
const { SECRET_FIELD } = require('./secrets');
/** Kształt wartości JSON (typy, bez danych): do specyfikacji z obserwacji. bare: bez przykładów (ruch logowania). */
function shape(v, depth = 0, bare = false) {
  if (v === null) return { type: 'null' };
  if (Array.isArray(v)) return { type: 'array', items: v.length && depth < 4 ? shape(v[0], depth + 1, bare) : {} };
  if (typeof v === 'object') {
    if (depth >= 4) return { type: 'object' };
    const props = {};
    for (const [k, x] of Object.entries(v).slice(0, 60)) props[k] = shape(x, depth + 1, bare || SECRET_FIELD.test(k));
    return { type: 'object', properties: props };
  }
  if (typeof v === 'number') return { type: Number.isInteger(v) ? 'integer' : 'number', ...(bare ? {} : { example: v }) };
  if (typeof v === 'boolean') return { type: 'boolean' };
  return { type: 'string', ...(!bare && String(v).length <= 60 ? { example: v } : {}) };
}
const normUrl = (u) => { const x = new URL(u); x.hash = /^#\/./.test(x.hash) ? x.hash : ''; return x.toString(); };

/** Wszystko, co strona pokazuje, odczytane w przeglądarce (nagłówki, linki, kandydaci do kliknięcia, formularze, a11y). */
const PAGE_SCAN = () => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && el.checkVisibility(); };
  // The name of a font icon is text too, and it sticks to the label: "exit_to_appLogout" is "Logout".
  const plain = (t) => String(t || '').replace(/\b[a-z]+(_[a-z0-9]+)+(?![a-z0-9_])/g, ' ').replace(/\s+/g, ' ').trim();
  const text = (el) => ([el.innerText || el.value, el.getAttribute('aria-label'), el.title].map(plain).find(Boolean) || String(el.innerText || '').replace(/\s+/g, ' ').trim()).slice(0, 80);
  const idOf = (el) => el.getAttribute('id') || ''; // form.id is the field, when a form has a field named "id"
  const cssPath = (el) => {
    if (idOf(el)) return `#${CSS.escape(idOf(el))}`;
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 5; e = e.parentElement) {
      let s = e.tagName.toLowerCase();
      if (idOf(e)) { parts.unshift(`#${CSS.escape(idOf(e))}`); break; }
      const sib = e.parentElement ? [...e.parentElement.children].filter((x) => x.tagName === e.tagName) : [];
      if (sib.length > 1) s += `:nth-of-type(${sib.indexOf(e) + 1})`;
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const links = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('a[href]'))].filter(vis).map((a) => ({ href: a.href, text: text(a), spa: a.hasAttribute('data-link') || !!a.getAttribute('href').match(/^\/|^#\//) }));
  // A page inside a frame is read as a page of its own (the caller keeps only the site's own addresses).
  for (const f of /** @type {NodeListOf<any>} */ (document.querySelectorAll('iframe[src]'))) if (vis(f) && /^https?:/.test(f.src)) links.push({ href: f.src, text: f.title || 'frame', spa: false });
  const html = /html/.test(document.contentType);
  const blank = html && !(document.body && document.body.innerText || '').trim() && ![...document.querySelectorAll('img, svg, canvas, video, iframe, input, button, select, textarea, object, embed')].some(vis);
  // Przyciski do klikania: poza formularzem (przyciski w formularzu obsługuje form-runner). NIE odrzucamy po
  // type="submit", bo Angular/React Material domyślnie nadaje przyciskom type="submit" także poza formularzem
  // (hamburger, pasek narzędzi, karty) — odrzucenie ich uziemiało eksplorację SPA na stronie startowej.
  const clickables = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('button, [role=button], [role=tab], [role=menuitem], [data-go], [onclick]'))]
    .filter((el) => vis(el) && !el.closest('form') && !el.disabled).slice(0, 40)
    .map((el) => ({ selector: cssPath(el), text: text(el) }));
  // The button that sends a form. Many single-page apps give theirs type="button" and send from its click.
  const sender = (f) => {
    const own = [...f.querySelectorAll('button, input'), ...(idOf(f) ? document.querySelectorAll(`[form="${CSS.escape(idOf(f))}"]`) : [])].filter((e) => e.type === 'submit');
    if (own.length) return own.find(vis) || own[0];
    const shown = [...f.querySelectorAll('button, input[type=button], [role=button]')].filter((b) => vis(b) && String(b.innerText || b.value || '').trim()
      && !/cancel|back|reset|clear|close|show|hide|remove|delete|forgot|anuluj|wstecz|wyczy|zamknij|poka|ukryj|usu/i.test(text(b)));
    return shown.filter((b) => /log ?in|sign ?(in|up)|regist|creat|save|send|submit|continue|next|confirm|search|update|apply|join|subscribe|zaloguj|zarejestr|utw|zapisz|wy.lij|dalej|potwierd|szukaj/i.test(text(b))).pop() || shown.pop() || null;
  };
  const forms = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('form'))].filter(vis).map((f, i) => ({
    name: f.getAttribute('name') || idOf(f) || [f.querySelector('h1,h2,legend'), sender(f)].filter(Boolean).map(text)[0] || `form-${i + 1}`,
    selector: cssPath(f), html: f.outerHTML.slice(0, 20000), novalidate: f.noValidate,
    submit: (() => { const b = sender(f); return b ? { selector: cssPath(b), text: text(b) } : null; })(),
  }));
  // Fields outside any <form> (many single-page apps send them from a click handler): one group per page, for their constraints.
  const loose = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea'))].filter((el) => vis(el) && !el.closest('form'));
  const looseHtml = loose.map((el) => el.outerHTML).join('\n').slice(0, 20000);
  // Dostępność (podstawy WCAG, sprawdzalne bez interpretacji): obrazek bez alt, pole bez etykiety, przycisk bez nazwy, brak lang.
  const a11y = [];
  for (const img of /** @type {NodeListOf<any>} */ (document.querySelectorAll('img'))) if (vis(img) && !img.hasAttribute('alt')) a11y.push({ rule: 'img-alt', wcag: '1.1.1', target: cssPath(img), detail: `image ${img.getAttribute('src') || ''} has no alt text` });
  for (const el of /** @type {NodeListOf<any>} */ (document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea'))) {
    // A collapsed field (a search that opens on a click) has a size but nobody sees it. A custom checkbox hides only itself.
    if (!vis(el) || (el.parentElement && el.parentElement.checkVisibility && !el.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) continue;
    const labelled = el.labels && el.labels.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.title;
    if (!labelled) a11y.push({ rule: 'label', wcag: '1.3.1 / 4.1.2', target: cssPath(el), detail: `field "${el.name || el.id || el.placeholder || el.type}" has no label (a placeholder is not a label)` });
  }
  // A picture with a text alternative names its button too, and so does another element or a label.
  const named = (b) => !!(b.labels && b.labels.length) || [...b.querySelectorAll('img[alt], svg > title, [aria-label], [title]')].some((x) => (x.getAttribute('alt') || x.getAttribute('aria-label') || x.getAttribute('title') || (x.tagName.toLowerCase() === 'title' ? x.textContent : '') || '').trim())
    || (b.getAttribute('aria-labelledby') || '').split(/\s+/).some((id) => id && document.getElementById(id) && document.getElementById(id).textContent.trim());
  for (const b of /** @type {NodeListOf<any>} */ (document.querySelectorAll('button, [role=button]'))) if (vis(b) && !text(b) && !named(b)) a11y.push({ rule: 'button-name', wcag: '4.1.2', target: cssPath(b), detail: 'button has no accessible name' });
  if (html && !blank && !document.documentElement.getAttribute('lang')) a11y.push({ rule: 'html-lang', wcag: '3.1.1', target: 'html', detail: 'the page has no lang attribute' });
  // An AI assistant / chat on the page (for the AI assistant test): a chat input, a chat bubble, or a chat vendor.
  const chatRe = /chat|assistant|czat|asystent|\bbot\b|ask (us|ai|anything)|zapytaj/i;
  let chat = null;
  const chatInput = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('textarea, [contenteditable="true"], input[type=text], input:not([type])'))].find((el) => vis(el) && chatRe.test([el.placeholder, el.getAttribute('aria-label'), el.closest('[class*=chat i],[id*=chat i],[class*=assistant i],[aria-label*=chat i]') ? 'chat' : ''].join(' ')));
  if (chatInput) chat = { how: 'input', hint: (chatInput.getAttribute('placeholder') || chatInput.getAttribute('aria-label') || 'chat field').slice(0, 60) };
  if (!chat) { const b = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('button, [role=button]'))].find((el) => vis(el) && chatRe.test([el.getAttribute('aria-label'), el.title, el.id, typeof el.className === 'string' ? el.className : ''].join(' '))); if (b) chat = { how: 'button', hint: (b.getAttribute('aria-label') || b.title || text(b) || 'chat button').slice(0, 60) }; }
  if (!chat) { const v = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('iframe[src], script[src]'))].map((x) => x.src).find((src) => /intercom|drift\.com|crisp\.chat|tawk\.to|zopim|zendesk|hs-scripts|hubspot.*conversations|livechatinc|tidio|botpress|voiceflow|chatbase|ada\.support|kommunicate|landbot/i.test(src)); if (v) chat = { how: 'vendor', hint: new URL(v).hostname }; }
  // An address can open a window over a page ("Share this project" over the list of tasks): its headings say what the page is.
  const open = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]'))].filter((d) => d.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !d.closest('[aria-hidden=true]')
    && [d, ...d.querySelectorAll('h1, h2, h3, button, input')].some(vis) && !/cookie|consent|gdpr|ciasteczk/i.test((d.innerText || '').slice(0, 400))).pop();
  const headings = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('h1,h2,h3'))].filter(vis).map((h) => ({ level: +h.tagName[1], text: text(h), ...(open && open.contains(h) ? { window: true } : {}),
    ...(String(h.innerText || '').replace(/\s+/g, ' ').includes(text(h)) ? {} : { named: true }) })); // a label, or a text with the name of an icon inside: not what the page shows
  if (open && !headings.some((h) => h.window)) { const by = open.getAttribute('aria-labelledby'), t = open.getAttribute('aria-label') || (by && document.getElementById(by) || {}).innerText || ''; if (t.trim()) headings.push({ level: 2, text: t.replace(/\s+/g, ' ').trim().slice(0, 80), window: true }); }
  return {
    title: document.title, url: location.href, chat,
    headings: [...headings.filter((h) => h.window), ...headings.filter((h) => !h.window)].slice(0, 30),
    links, clickables, forms, looseHtml, a11y, blank,
    text: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 1500),
  };
};

/** What a click showed without changing the address: the links on the page now and the items of an open menu. */
const REVEALED = () => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.checkVisibility(); };
  const text = (el) => (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return {
    links: [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('a[href]'))].filter(vis).map((a) => ({ href: a.href, text: text(a) })),
    items: [...document.querySelectorAll('[role=menuitem]:not([href])')].filter(vis).map(text),
  };
};
/** Marks the visible menu item with this text for the next click; false when the menu is closed. */
const MARK_ITEM = (wanted) => {
  document.querySelectorAll('[data-ft-item]').forEach((e) => e.removeAttribute('data-ft-item'));
  const it = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('[role=menuitem]'))].find((e) => e.getBoundingClientRect().width > 0 && (e.innerText || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80) === wanted);
  if (it) it.setAttribute('data-ft-item', '1');
  return !!it;
};

/** Is this the page of a bot protection? A check that clears by itself in a few seconds is waited for. */
async function wallOf(page, res, waitMs = 8000) {
  const { detect, IN_PAGE } = require('./bot-wall');
  const first = { status: res ? res.status() : 0, headers: res ? res.headers() : {} };
  const now = async (r) => detect({ ...r, ...(await page.evaluate(IN_PAGE).catch(() => ({}))) });
  let wall = await now(first);
  let last = first;
  page.on('response', (r) => { try { if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) last = { status: r.status(), headers: r.headers() }; } catch (_) { /* closed */ } });
  for (const end = Date.now() + waitMs; wall && Date.now() < end;) { await page.waitForTimeout(500); wall = await now(last); }
  return wall;
}

const USER_FIELD = 'input[type=email], input[autocomplete=username], input[name*=user i], input[name*=login i], input[name*=email i], input[id*=user i], input[id*=email i], input[type=text]';
const CODE_FIELD = 'input[autocomplete=one-time-code], input[name*=otp i], input[name*=code i][inputmode=numeric], input[id*=otp i], input[name*=totp i]';
const SIGN_IN = /log ?in|sign ?in|zaloguj/i;
const ACCOUNT_MENU = /account|profile|\buser\b|konto|profil/i;
/**
 * Signs in as a user does: finds the form (a link leads to it when the start page has none), fills it and waits until
 * the page is past it. With `site` also a form on another domain, and one that asks for the name first and the password next.
 */
async function signIn(page, { start, login, map, site }) {
  const settle = (ms) => settled(page, ms);
  const seen = (sel) => page.locator(sel).locator('visible=true');
  let link = ''; // where the link to the form leads
  // How to get to the form again: the tests exported from the scan sign in the same way (lib/quicktest-export.js).
  const found = (nameFirst) => {
    const here = new URL(page.url()), app = map.origin, to = link && new URL(link).origin === app ? new URL(link) : null, at = here.origin === app ? here : to;
    Object.assign(map.login, { at: at ? at.pathname + at.search + at.hash : '', nameFirst, elsewhere: here.origin !== app });
  };
  const submitOf = (scope) => scope.locator('button[type=submit], input[type=submit], button:not([type])').locator('visible=true').first();
  /** No button that sends: Enter does it. When nothing happens, the script waits for a click on a button named like the action. */
  const pressOrClick = async (scope, input) => {
    let sent = false; const at = page.url(), see = (r) => { if (r.method() !== 'GET') sent = true; };
    page.on('request', see);
    await input.press('Enter'); await page.waitForTimeout(700);
    page.off('request', see);
    if (sent || page.url() !== at || !(await input.isVisible().catch(() => false))) return;
    const button = scope.getByRole('button', { name: SIGN_IN }).locator('visible=true').last();
    if (!(await button.count())) return;
    map.login.button = ((await button.innerText().catch(() => '')) || (await button.getAttribute('aria-label').catch(() => '')) || '').replace(/\s+/g, ' ').trim();
    await button.click({ timeout: 5000 }).catch(() => {});
  };
  await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await settle(5000);
  if (!(await page.$('input[type=password]')) && !(site && siteLib.looksLikeSignIn(page.url()) && await seen(USER_FIELD).count())) {
    if (site) await dismissOverlays(page);
    const entry = page.locator('a, button, [role=menuitem]').filter({ hasText: SIGN_IN }).locator('visible=true').first();
    // The way to the form is often inside a menu (Account -> Log in): open the likely ones until it shows.
    for (const name of [ACCOUNT_MENU, /menu|sidenav/i]) for (let i = 0; i < 2 && !(await entry.count()); i++) {
      const opener = page.getByRole('button', { name }).nth(i);
      if (!(await opener.count())) break;
      const at = page.url();
      await opener.click({ timeout: 3000 }).catch(() => {});
      await settle(1500);
      if (await entry.count() || await page.$('input[type=password]')) break;
      if (page.url() !== at) { await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 20000 }); await settle(3000); } else await page.keyboard.press('Escape').catch(() => {});
    }
    if (await entry.count()) { link = await entry.evaluate((el) => el.href || '').catch(() => ''); await entry.click({ timeout: 5000 }).catch(() => {}); await settle(5000); }
  }
  // An SPA draws the form after the route change, a moment after the click: wait for the field, not for the network.
  await page.locator(site ? 'input[type=password], input[type=email], input[autocomplete=username]' : 'input[type=password]').first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (site && !(await seen('input[type=password]').count()) && await seen(USER_FIELD).count()) {
    // Name first, password on the next screen (Google, Microsoft, Okta, Auth0 …).
    found(true);
    const user = seen(USER_FIELD).first();
    await user.fill(String(login.username));
    const form = user.locator('xpath=ancestor::form[1]');
    const next = submitOf((await form.count()) ? form : page);
    if (await next.count()) await next.click({ timeout: 5000 }).catch(() => {}); else await user.press('Enter');
    await seen('input[type=password]').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  }
  const pass = site ? seen('input[type=password]').first() : page.locator('input[type=password]').first();
  if (!(await pass.count())) { map.notes.push('No sign-in form was found from the start page: the map shows what an anonymous user sees.'); return; }
  if (!map.login.nameFirst) found(false);
  const form = pass.locator('xpath=ancestor::form[1]');
  const scope = (await form.count()) ? form : page;
  const user = site ? scope.locator(USER_FIELD).locator('visible=true').first() : scope.locator(USER_FIELD).first();
  if (await user.count()) await user.fill(String(login.username));
  await pass.fill(String(login.password));
  const before = page.url();
  const submit = submitOf(scope);
  if (await submit.count()) await submit.click({ timeout: 5000 }).catch(() => {}); else await pressOrClick(scope, pass);
  await settle(8000);
  // Signed in = the page left the form (another address, or the password field is gone); an SPA does it after its own call.
  await page.waitForFunction((b) => location.href !== b || !document.querySelector('input[type=password]'), before, { timeout: 8000 }).catch(() => {});
  if (!site) {
    const still = await page.locator('input[type=password]').count();
    map.login.ok = !still || page.url() !== before;
    if (!map.login.ok) map.notes.push('Sign-in did not succeed (the password field is still on the page): the map shows what an anonymous user sees.');
    return;
  }
  // On a real site the address changes also after a wrong password, and a sign-in on another domain needs a moment to come back.
  for (const end = Date.now() + 8000; Date.now() < end && !siteLib.sameSite(page.url(), start) && !(await seen('input[type=password]').count()) && !(await seen(CODE_FIELD).count());) await page.waitForTimeout(300);
  await settle(3000);
  const code = await seen(CODE_FIELD).count() > 0;
  const back = siteLib.sameSite(page.url(), start);
  const still = await seen('input[type=password]').count() > 0;
  map.login.ok = back && !still && !code;
  if (map.login.ok) return;
  if (code) { map.login.code = true; map.notes.push('Sign-in stopped at a one-time code, which only a person can enter: the map shows what an anonymous user sees.'); } else map.notes.push(still ? 'Sign-in did not succeed (the password field is still on the page): the map shows what an anonymous user sees.' : `Sign-in did not come back to the site (it stopped at ${new URL(page.url()).origin}): the map shows what an anonymous user sees.`);
}

/** Closes a cookie banner that lies over the page, with the choice that accepts the least. */
async function closeConsent(page) {
  for (const re of [/^(only (necessary|essential|required)|necessary only|reject( all)?|decline( all)?|refuse( all)?|tylko niezb[eę]dne|odrzu[cć]( wszystkie)?|odmawiam)\b/i, /^(accept( all)?|i agree|agree|got it|ok|akceptuj[eę]?( wszystkie)?|zgadzam si[eę]|rozumiem)\b/i]) {
    const b = page.locator('[role=dialog], [role=alertdialog], [id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i]').locator('button, a[role=button], [role=button]').filter({ hasText: re }).locator('visible=true').first();
    if (await b.count()) { await b.click({ timeout: 3000 }).catch(() => {}); return true; }
  }
  return false;
}

// Zamyka okno modalne / powitalne, które leży NAD stroną (to nie baner cookie — tym zajmuje się closeConsent), ale tylko
// przyciskiem, który je zamyka. Nigdy akcją niszczącą ani znaczącą (strażnik DESTRUCTIVE), więc okno powitalne przestaje
// blokować kliknięcia, których eksplorator potrzebuje, a „Delete”, „Log out”, „Buy”, „Subscribe” zostają nietknięte.
// Całe brzmienie, nie początek: „Close” zamyka okno, ale „Close account” albo „Close issue” już coś robi. „Continue”
// i „Get started” prowadzą dalej, więc ich tu nie ma.
const MODAL_CLOSE = '^((close|dismiss|zamknij)( (this|the|welcome|cookie|okno|baner))*( (banner|dialog|window|popup|modal|message|notification|tour|okno|baner))?|got it|no,? th(anks|ank you)|skip( for now| tour)?|maybe later|not now|ok(ay)?|pomi[nń]|rozumiem|p[oó][zź]niej|nie teraz)[.!]?$';
// Nakładkę rozpoznajemy po geometrii, nie po klasie: element nad środkiem strony, który leży na niej (fixed/absolute,
// z-index) i zakrywa większość widoku. To działa niezależnie od frameworka (div bez klasy, mat-dialog, React-portal).
// Zamykamy go tylko kontrolką zamykającą (tekst „Dismiss/Close/…” albo aria-label/title „close/dismiss”, też „×”),
// nigdy akcją niszczącą (DESTRUCTIVE) ani znaczącą — jeśli takiej kontrolki nie ma, nie dotykamy niczego.
async function closeModal(page) {
  const sel = await page.evaluate(({ closeWords, destr }) => {
    const vw = innerWidth, vh = innerHeight;
    const at = document.elementFromPoint(Math.round(vw / 2), Math.round(vh / 2));
    if (!at) return null;
    let overlay = null;
    for (let e = at; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      const s = getComputedStyle(e), r = e.getBoundingClientRect();
      const floats = s.position === 'fixed' || (s.position === 'absolute' && (parseInt(s.zIndex, 10) || 0) >= 1);
      if (floats && r.width >= vw * 0.6 && r.height >= vh * 0.6) overlay = e;
    }
    if (!overlay) return null; // środek strony to treść aplikacji, nie nakładka — nic nie robimy
    const closeRe = new RegExp(closeWords, 'i'), destrRe = new RegExp(destr, 'i');
    // Ikony fontowe są tekstem („visibility_off Dismiss”): słowa z podkreśleniem to nazwy ikon, nie napis.
    const clean = (t) => String(t || '').replace(/\b[a-z]+(_[a-z0-9]+)+\b/g, ' ').replace(/\s+/g, ' ').trim();
    const names = (b) => [clean(b.innerText || b.value), clean(b.getAttribute('aria-label')), clean(b.title)];
    const cand = [...overlay.querySelectorAll('button, a, [role=button]')].filter((b) => {
      const r = b.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false;
      // The button of a window lies on top; one of the page behind it does not ("Close search" under an open side panel).
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !top || b.contains(top) || top.contains(b);
    });
    const pick = cand.find((b) => names(b).some((n) => closeRe.test(n)) && !names(b).some((n) => destrRe.test(n)));
    if (!pick) return null;
    pick.setAttribute('data-ft-close', '1');
    return '[data-ft-close="1"]';
  }, { closeWords: MODAL_CLOSE, destr: DESTRUCTIVE.source }).catch(() => null);
  if (!sel) return false;
  await page.click(sel, { timeout: 3000 }).catch(() => {});
  await page.evaluate(() => { const e = document.querySelector('[data-ft-close="1"]'); if (e) e.removeAttribute('data-ft-close'); }).catch(() => {});
  return true;
}

/** Zamyka to, co leży na stronie, zanim eksplorator ją odczyta i klika: baner cookie i/lub okno powitalne/modalne. */
/** Runs in the page: is something else lying on this element, or is it gone? A click there would only wait for its time limit. */
const COVERED = (sel) => {
  let el; try { el = document.querySelector(sel); } catch (_) { return false; } // a selector only the browser library knows
  if (!el) return true;
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect(); if (!r.width || !r.height) return true;
  const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return !!top && !el.contains(top) && !top.contains(el);
};
/** Does this page ask to sign in: a form with one password and a button that says so? */
const signInShown = (scan) => scan.forms.some((f) => (f.html.match(/type=["']?password/gi) || []).length === 1 && /\b(log ?in|sign ?in|zaloguj)\b/i.test(`${f.submit ? f.submit.text : ''} ${f.html.replace(/<[^>]*>/g, ' ')} ${(f.html.match(/value=["'][^"']*/gi) || []).join(' ')}`) && !changesOrAdds.test(f.html));
const changesOrAdds = /new.?password|current.?password|confirm|register|sign ?up/i;
async function dismissOverlays(page) {
  let any = false;
  try { if (await closeConsent(page)) any = true; } catch (_) { /* brak banera */ }
  try { if (await closeModal(page)) any = true; } catch (_) { /* brak okna */ }
  if (any) await page.waitForTimeout(500); // the window fades out, and until then the page under it is hidden from a user
  return any;
}

/**
 * @param {object} o
 *   url            adres startowy (pochodzenie = zakres)
 *   login          { username, password } — opcjonalnie; eksplorator sam znajdzie formularz logowania
 *   allowWrites    false (domyślnie): tryb bezpieczny, żadne POST/PUT/PATCH/DELETE nie wychodzi poza logowaniem
 *   site           UI Tests on a real site (lib/ui-access.js): { headers, endpoint, storageState, probe }. The site is then
 *                  the whole domain (example.com, www., api.), the sign-in may live on another domain, a bot check is
 *                  reported as map.wall, and storageState starts the browser with a saved session.
 *   maxPages, maxClicksPerPage, timeoutMs, screenshotDir, onProgress, launch (dla testów)
 * @returns {Promise<object>} mapa aplikacji
 */
async function explore({ url, login = null, allowWrites = false, maxPages = 25, maxClicksPerPage = 8, timeoutMs = 4 * 60000, screenshotDir = '', onProgress = () => {}, launch = null, site = null } = {}) {
  const start = new URL(url);
  if (!/^https?:$/.test(start.protocol)) throw new Error('Only http(s) addresses can be explored.');
  if (guard.hosted()) await guard.assertPublicUrl(start.toString());
  let origin = start.origin; // with `site` it follows a redirect inside the site (example.com -> www.example.com)
  const own = (u, o) => o === origin || (!!site && siteLib.sameSite(u, start.href));
  const t0 = Date.now();
  /** @type {any} */
  const map = {
    origin, start: start.toString(), startedAt: new Date(t0).toISOString(), mode: allowWrites ? 'test-environment' : 'safe',
    pages: [], api: {}, forms: [], looseFields: [], console: [], pageErrors: [], failed: [], blockedWrites: [], skippedClicks: [], external: new Set(),
    login: login ? { tried: true, ok: false } : null, notes: [], stats: {},
  };
  const pw = launch ? null : loadPlaywright();
  if (!launch && !pw) throw new Error('The browser library (Playwright) is not installed on this server.');
  const browser = await require('./ui-context').browserFor({ launch, access: site, pw });
  let phase = 'explore';
  // A heading that greets the signed-in user ("Good morning, anna") is no fixed text of the page.
  const whose = login ? [String(login.username), String(login.username).split('@')[0]].filter((w) => w.length > 2).map((w) => w.toLowerCase()) : [];
  const greets = (h) => (whose.some((w) => h.text.toLowerCase().includes(w)) ? { ...h, user: true } : h);
  let signedInSession = [];
  let slept = 0; // ms spent waiting for the application to allow another sign-in: that is no time of the walk
  const deadline = () => Date.now() - t0 - slept > timeoutMs;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', ignoreHTTPSErrors: false, ...(site && site.storageState ? { storageState: site.storageState } : {}) });
    let current = '';
    await ctx.route('**/*', async (route) => {
      const req = route.request();
      const u = req.url();
      if (/^(data|blob|about):/.test(u)) return route.continue();
      let o;
      try { o = new URL(u).origin; } catch (_) { return route.abort('blockedbyclient'); }
      // The site's own bot check runs its script and answers it; it is no write to the application.
      const check = !!site && (/^\/cdn-cgi\/challenge-platform\//.test(new URL(u).pathname) || new URL(u).hostname === 'challenges.cloudflare.com');
      if (!own(u, o)) {
        map.external.add(o);
        // Obce pochodzenie: tylko zasoby GET (czcionki, CDN) — nigdy nawigacja i nigdy zapis. Logowanie w innej domenie
        // (SSO, usługa logowania) jest wyjątkiem, ale tylko na czas samego logowania.
        if ((req.isNavigationRequest() || req.method() !== 'GET') && !(site && phase === 'login') && !check) return route.abort('blockedbyclient');
      }
      if (WRITE.has(req.method()) && !allowWrites && phase !== 'login' && !check && !alive(u)) {
        let pg = current || phase;
        try { const fu = new URL(req.frame().url()); if (fu.origin === origin) pg = template(fu.pathname) + routeQuery(fu.search) + (/^#\//.test(fu.hash) ? fu.hash : ''); } catch (_) { /* bez ramki */ }
        map.blockedWrites.push({ method: req.method(), path: template(new URL(u).pathname), page: pg });
        return route.abort('blockedbyclient');
      }
      if (guard.hosted()) { try { await guard.assertPublicUrl(u); } catch (e) { return route.abort('blockedbyclient'); } }
      return route.continue();
    });
    const page = site ? await require('./ui-net').newPage(ctx, { url: start.href, headers: site.headers || {}, hosted: guard.hosted(), state: site.storageState, time: site.time || null }) : await ctx.newPage();
    watch(page);
    page.on('dialog', (d) => (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => {})); // "leave without saving?": yes, or the next page never opens
    // Błąd należy do strony, na której przeglądarka JEST w chwili błędu (kliknięcie mogło już przejść na inną trasę SPA).
    const here = () => { try { const x = new URL(page.url()); return template(x.pathname) + routeQuery(x.search) + (/^#\//.test(x.hash) ? x.hash : ''); } catch (_) { return current; } };
    const seenErr = new Set();
    page.on('console', (m) => {
      if (m.type() !== 'error' || map.console.length >= 200) return;
      const e = { page: here(), text: m.text().slice(0, 300) };
      // Błąd ładowania zasobu (404/500) już jest w map.failed z adresem — w konsoli to duplikat.
      if (/^Failed to load resource/i.test(e.text)) return;
      // The page complains about a write that WE stopped.
      if (OUR_WORKER.test(e.text) || (OUR_BLOCK.test(e.text) && map.blockedWrites.some((b) => b.page === e.page))) return;
      const k = e.page + e.text; if (seenErr.has(k)) return; seenErr.add(k);
      map.console.push(e);
    });
    page.on('pageerror', (err) => {
      if (map.pageErrors.length >= 100) return;
      const e = { page: here(), text: String(err && err.message || err).slice(0, 300), stack: String(err && err.stack || '').split('\n').slice(0, 3).join(' | ').slice(0, 400) };
      // Odrzucony fetch, który SAMI zablokowaliśmy w trybie bezpiecznym, to nie defekt aplikacji.
      if (OUR_WORKER.test(e.text) || (OUR_BLOCK.test(e.text) && map.blockedWrites.some((b) => b.page === e.page))) return;
      const k = 'x' + e.page + e.text; if (seenErr.has(k)) return; seenErr.add(k);
      map.pageErrors.push(e);
    });
    page.on('requestfailed', (r) => { const f = r.failure(); if (f && !/blocked_?by_?client|ERR_ABORTED/i.test(f.errorText) && r.url().startsWith(origin)) map.failed.push({ page: current, url: r.url(), method: r.method(), error: f.errorText }); });
    let probing = false;
    page.on('response', async (res) => {
      const signingIn = phase === 'login';
      try {
        const req = res.request();
        const u = new URL(res.url());
        if (!own(u.href, u.origin) || probing) return;
        const type = req.resourceType();
        if (type === 'document' && res.status() >= 400) map.failed.push({ page: current, url: res.url(), method: req.method(), status: res.status(), kind: 'document', from: map.lastFrom && map.lastFrom[normUrl(res.url())] });
        if (type !== 'fetch' && type !== 'xhr') {
          if (res.status() >= 400 && /image|script|stylesheet|font/.test(type)) map.failed.push({ page: current, url: res.url(), method: req.method(), status: res.status(), kind: type });
          return;
        }
        const other = u.origin === origin ? '' : u.origin; // the site's API may have its own host
        const key = `${req.method()} ${other}${template(u.pathname)}`;
        const e = map.api[key] || (map.api[key] = { method: req.method(), path: template(u.pathname), ...(other ? { origin: other } : {}), calls: 0, statuses: {}, pages: [], query: [], request: null, response: null, ms: [] });
        e.calls++;
        e.statuses[res.status()] = (e.statuses[res.status()] || 0) + 1;
        if (current && !e.pages.includes(current) && e.pages.length < 10) e.pages.push(current);
        for (const k of u.searchParams.keys()) if (!e.query.includes(k)) e.query.push(k);
        const timing = req.timing();
        if (timing && timing.responseEnd > 0 && e.ms.length < 20) e.ms.push(Math.round(timing.responseEnd));
        const body = req.postData();
        if (body && !e.request) { try { e.request = shape(JSON.parse(body), 0, signingIn); } catch (_) { /* nie JSON */ } }
        if (/json/i.test(res.headers()['content-type'] || '') && (!e.response || (res.status() < 300 && e.response.status >= 300))) {
          const txt = await res.text().catch(() => '');
          if (txt.length < 2e5) { try { e.response = { status: res.status(), schema: shape(JSON.parse(txt), 0, signingIn) }; } catch (_) { /* nie JSON */ } }
        }
      } catch (_) { /* odpowiedź zamknięta — pomijamy */ }
    });

    /* ---- pierwsze wejście na prawdziwą stronę: przekierowanie w obrębie witryny i kontrola antybotowa ---- */
    if (site) {
      try {
        const res = await page.goto(start.toString(), { waitUntil: 'domcontentloaded', timeout: 30000 });
        map.wall = await wallOf(page, res);
        const at = new URL(page.url());
        if (siteLib.sameSite(at.href, start.href) && at.origin !== origin) { map.notes.push(`${start.origin} answers from ${at.origin}`); origin = at.origin; map.origin = origin; map.start = at.href; }
        map.signInPage = !map.wall && (!siteLib.sameSite(at.href, start.href) || (!login && await page.locator('input[type=password]:visible').count() > 0)) ? at.origin : '';
      } catch (e) { map.notes.push('The start page did not open: ' + String(e.message).split('\n')[0].slice(0, 160)); }
      if (map.wall) { map.external = [...map.external]; map.api = []; map.finishedAt = new Date().toISOString(); return map; }
    }

    /* ---- logowanie (opcjonalne) ---- */
    /** One sign-in; an attempt the application refused for its pace (HTTP 429) is repeated when it allows it. */
    const signInPaced = async () => {
      const said = map.notes.length;
      const r = await require('./pace').signIn(page, async () => {
        map.notes.length = said; phase = 'login';
        try { await signIn(page, { start: site ? map.start : start.toString(), login, map, site: !!site }); } finally { phase = 'explore'; }
        return map.login.ok;
      }, { user: String(login.username), ours: (u) => { try { return own(u, new URL(u).origin); } catch (_) { return false; } }, onWait: (s) => { slept += s * 1000; onProgress({ step: 'login', text: `The application limits how often one can sign in: trying again in ${s} s` }); } });
      if (r.refused) { map.notes.length = said; map.notes.push(`Sign-in did not succeed: the application limits how often one can sign in (HTTP 429)${r.waited ? `, also after a wait of ${r.waited} s` : ''}. Try again later: the map shows what an anonymous user sees.`); }
      else if (r.waited && r.ok) map.notes.push(`The application limits how often one can sign in (HTTP 429): the sign-in worked after a wait of ${r.waited} s.`);
    };
    if (login && login.username && login.password) {
      onProgress({ step: 'login', text: 'Signing in' });
      try { await signInPaced(); } catch (e) { map.notes.push('Sign-in failed: ' + String(e.message).split('\n')[0]); }
      if (map.login && map.login.ok) signedInSession = await uiSession.read([page], start.href);
    }

    /* ---- zwiedzanie: BFS po adresach tego samego pochodzenia ---- */
    const skip = (pg, text, why) => { if (!map.skippedClicks.some((x) => x.text === text)) map.skippedClicks.push({ page: pg, text, why }); };
    const queue = [normUrl(site ? map.start : start.toString())];
    const seen = new Set();
    let relogins = 0;
    const clicked = new Map(); // button (place and text) -> on how many pages it was clicked
    const tplSeen = new Map(); // szablon trasy → ile stron o tym szablonie odwiedzono (/products/1, /products/2 … to ta sama strona)
    const enqueue = (u, from) => {
      let x; try { x = new URL(u, from); } catch (_) { return; }
      if (x.origin !== origin) { map.external.add(x.origin); return; }
      if (!/^https?:$/.test(x.protocol)) return;
      const n = normUrl(x.toString());
      if (seen.has(n) || queue.includes(n)) return;
      queue.push(n);
    };
    let docStatus = 200;
    while (queue.length && map.pages.length < maxPages && !deadline()) {
      const u = queue.shift();
      if (seen.has(u)) continue;
      seen.add(u);
      const tpl = template(new URL(u).pathname) + routeQuery(new URL(u).search) + (new URL(u).hash || '');
      if ((tplSeen.get(tpl) || 0) >= 2) continue; // trzecia /products/{id} nic nowego nie powie
      tplSeen.set(tpl, (tplSeen.get(tpl) || 0) + 1);
      current = tpl;
      onProgress({ step: 'page', text: `Visiting ${tpl}`, pages: map.pages.length, queued: queue.length });
      const t = Date.now();
      let status = 0, settledMs = 0, quiet = true;
      try {
        const open = () => page.goto(u, { waitUntil: 'domcontentloaded', timeout: 20000 });
        // After a page that did not open, the browser still goes to its own error page, and that stops the next one.
        const res = await open().catch(async (e) => { if (!/interrupted by another navigation/.test(e.message)) throw e; await settled(page, 1500); return open(); });
        // Only the part after # changed: the browser stays in the document it has, so its answer still counts.
        status = res ? res.status() : docStatus;
        docStatus = status;
        quiet = await settled(page, 6000);
        settledMs = Date.now() - t;
        // Something still runs in the background, but the page is there for the user: its time is not known, not 6 s.
        if (!quiet && !(await shown(page))) quiet = true;
        await drawn(page);
      } catch (e) { map.pages.push({ url: u, route: tpl, status: 0, error: String(e.message).split('\n')[0] }); continue; }
      const loadMs = quiet ? settledMs : null;
      if (new URL(page.url()).origin !== origin) { map.notes.push(`${tpl} redirected outside the application`); continue; }
      // Pierwsza strona: zamknij baner cookie i okno powitalne/modalne, zanim ją odczytamy, zrzutujemy i zaczniemy klikać.
      if (!map.pages.length) { const closed = await dismissOverlays(page); if (closed) await settled(page, 1500); }
      let scan;
      try { scan = await page.evaluate(PAGE_SCAN); } catch (e) { map.pages.push({ url: u, route: tpl, status, error: 'could not read the page: ' + String(e.message).split('\n')[0] }); continue; }
      let shot = '';
      if (screenshotDir) {
        try { fs.mkdirSync(screenshotDir, { recursive: true }); shot = `p${map.pages.length + 1}.jpg`; await page.screenshot({ path: path.join(screenshotDir, shot), type: 'jpeg', quality: 55 }); } catch (_) { shot = ''; }
      }
      // Signed out on the way (a button that did it, a short session): sign in again, or the rest would be a stranger's view.
      if (map.login && map.login.ok && relogins < 3 && signInShown(scan)) {
        relogins++;
        try {
          await signInPaced();
          await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 20000 }); await settled(page, 5000); await drawn(page); scan = await page.evaluate(PAGE_SCAN);
        } catch (_) { /* judged below */ }
        if (signInShown(scan)) { map.login.ok = false; map.notes.push(`The session ended on ${tpl} and signing in again did not help: from there the map shows what an anonymous user sees.`); }
        else if (relogins === 1) map.notes.push('The session ended during the test; the test signed in again and went on.');
      }
      const pg = { url: u, route: tpl, status, title: scan.title, headings: scan.headings.map(greets), loadMs, ...(quiet ? {} : { busy: true }), a11y: scan.a11y, forms: scan.forms.map((f) => f.name), links: scan.links.length, text: scan.text, screenshot: shot, ...(scan.blank ? { blank: true } : {}), chat: scan.chat || null, reachedBy: map.lastFrom && map.lastFrom[u] ? [map.lastFrom[u]] : [] };
      map.pages.push(pg);
      // Nazwa formularza z trasy strony ("signup"), bo id elementu bywa przypadkowe ("su", "form-1").
      const slug = tpl.replace(/\{id\}/g, 'item').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'home';
      scan.forms.forEach((f, i) => {
        const name = scan.forms.length === 1 ? slug : `${slug}-${i + 1}`;
        if (!map.forms.some((x) => x.page === tpl && x.name === name)) map.forms.push({ ...f, label: f.name, name, page: tpl, url: u });
      });
      pg.forms = scan.forms.map((f, i) => (scan.forms.length === 1 ? slug : `${slug}-${i + 1}`));
      if (scan.looseHtml && !map.looseFields.some((x) => x.page === tpl)) map.looseFields.push({ name: `${slug}-fields`, page: tpl, url: u, html: scan.looseHtml });
      for (const l of scan.links) {
        // Linki wylogowania i niszczące nie są odwiedzane (zakończyłyby sesję albo coś usunęły nawet przez GET).
        if (DESTRUCTIVE.test(l.text) || /log-?out|sign-?out|wyloguj|delete|remove/i.test(l.href)) { skip(tpl, l.text, 'sign-out or destructive link'); continue; }
        try { const n = normUrl(new URL(l.href, u).toString()); map.lastFrom = map.lastFrom || {}; if (!map.lastFrom[n]) map.lastFrom[n] = { page: tpl, text: l.text }; } catch (_) { /* zły adres */ }
        enqueue(l.href, u);
      }
      // Trasy SPA ukryte za przyciskami: kliknij bezpieczne kandydaty, zobacz, czy zmienił się adres.
      let clicks = 0, menuOpen = false;
      const todo = [...scan.clickables], known = new Set(todo.map((c) => c.text));
      const again = async () => { await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 20000 }); await settled(page, 4000); };
      /** Makes the element clickable: Escape, closing a window, and at last the page opened again. False when nothing helps. */
      const clear = async (sel) => {
        for (const fix of [() => page.waitForTimeout(300), () => page.keyboard.press('Escape').then(() => page.waitForTimeout(300)), () => dismissOverlays(page), again, () => dismissOverlays(page), null]) {
          if (!(await page.evaluate(COVERED, sel))) return true;
          if (fix) await fix();
        }
        return false;
      };
      for (let k = 0; k < todo.length; k++) {
        const c = todo[k];
        if (clicks >= maxClicksPerPage || deadline()) break;
        if (!c.text || DESTRUCTIVE.test(c.text) || /[#_-](log-?out|sign-?out|delete|remove)\b/i.test(c.selector)) { if (c.text) skip(tpl, c.text, 'looks destructive'); continue; }
        // The same button in the same place (a header, a menu) was tried on two pages: a third one says nothing new.
        const key = `${c.selector}|${c.text}`, tried = clicked.get(key) || 0;
        if (tried >= (c.via ? 1 : 2)) continue;
        clicked.set(key, tried + 1);
        if (!c.via) clicks++;
        try {
          const before = page.url();
          if (c.via) { // an item of a menu: open the menu again when it is no longer there
            if (!(await page.evaluate(MARK_ITEM, c.text))) { await page.keyboard.press('Escape'); if (!(await clear(c.via))) continue; await page.click(c.via, { timeout: 3000 }); await settled(page, 1000); }
            if (!(await page.evaluate(MARK_ITEM, c.text))) continue;
          } else if (menuOpen) { await page.keyboard.press('Escape'); menuOpen = false; }
          const target = c.via ? '[data-ft-item]' : c.selector;
          if (!c.via && !(await clear(target))) continue;
          try { await page.click(target, { timeout: 3000 }); }
          catch (err) {
            // Kliknięcie zasłonięte przez okno modalne/powitalne: zamknij je i spróbuj raz jeszcze.
            if (/intercept|outside the viewport|not stable|timeout/i.test(String((err && err.message) || '')) && await dismissOverlays(page)) { await settled(page, 800); await page.click(target, { timeout: 3000 }); }
            else throw err;
          }
          await settled(page, 3000);
          const after = page.url();
          if (after !== before) {
            // How a user gets there: the page and the button (the UI Tests agent reads it from its site map).
            try { const n = normUrl(after); map.lastFrom = map.lastFrom || {}; if (!map.lastFrom[n]) map.lastFrom[n] = { page: tpl, text: c.text, click: true }; } catch (_) { /* bad address */ }
            enqueue(after, before);
            menuOpen = false;
            await again();
            continue;
          }
          // Kliknięcie BEZ zmiany adresu mogło odsłonić menu albo panel boczny (hamburger w Angular/React). Zbieramy
          // świeżo widoczne linki i pozycje menu — bez tego eksplorator kończyłby na stronie startowej.
          const now = await page.evaluate(REVEALED);
          for (const l of now.links) {
            if (DESTRUCTIVE.test(l.text) || /log-?out|sign-?out|wyloguj|delete|remove/i.test(l.href)) continue;
            try { const n = normUrl(new URL(l.href, after).toString()); map.lastFrom = map.lastFrom || {}; if (!map.lastFrom[n]) map.lastFrom[n] = { page: tpl, text: l.text, click: true }; } catch (_) { /* zły adres */ }
            enqueue(l.href, after);
          }
          menuOpen = true;
          const items = c.via ? [] : now.items.filter((t) => t && !known.has(t)).slice(0, 8);
          items.forEach((t) => known.add(t));
          todo.splice(k + 1, 0, ...items.map((t) => ({ selector: c.selector, via: c.selector, text: t })));
        } catch (_) { /* element zniknął albo zasłonięty — następny */ }
      }
    }
    if (queue.length && map.pages.length >= maxPages) map.notes.push(`Stopped at ${maxPages} pages; ${queue.length} more address(es) were found but not visited.`);
    if (deadline()) map.notes.push('Stopped at the time limit.');
    // Some servers answer 404 for an address that their scripts then draw as a real page. What does this application show
    // for an address that surely does not exist? Only a page that looks the same is a dead link.
    if (map.pages.some((p) => p.status === 404 || p.status === 410)) try {
      probing = true;
      await page.goto(origin + '/flawtrace-no-such-page', { waitUntil: 'domcontentloaded', timeout: 15000 }); await settled(page, 4000); await drawn(page);
      const s = await page.evaluate(PAGE_SCAN); map.notFound = { title: s.title, headings: s.headings, text: s.text };
    } catch (_) { /* no comparison: 404 stays 404 */ }
    // Sesja po zalogowaniu dla testów formularzy — tylko w pamięci, pole nienumerowalne: JSON.stringify jej nie zapisze.
    if ((map.login && map.login.ok) || (site && site.storageState)) {
      const session = await uiSession.read([page], start.href);
      const value = uiSession.withSession(await ctx.storageState(site ? { indexedDB: true } : undefined).catch(() => null), session.length ? session : signedInSession);
      Object.defineProperty(map, 'storageState', { value, enumerable: false });
    }
    await ctx.close();
  } finally { await browser.close().catch(() => {}); }
  map.external = [...map.external];
  delete map.lastFrom;
  map.api = Object.values(map.api).sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method));
  map.finishedAt = new Date().toISOString();
  map.stats = { pages: map.pages.length, api: map.api.length, forms: map.forms.length, consoleErrors: map.console.length, pageErrors: map.pageErrors.length, blockedWrites: map.blockedWrites.length, ms: Date.now() - t0 };
  return map;
}

module.exports = { alive, explore, routeQuery, template, shape, DESTRUCTIVE, PAGE_SCAN, SIGN_IN, USER_FIELD };
