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

// Tekst przycisku/linku, którego eksplorator nigdy nie kliknie sam (szkoda, wylogowanie, płatność, wysłanie).
const DESTRUCTIVE = /\b(delete|remove|destroy|erase|drop|purge|deactivate|close account|cancel (subscription|order|account)|unsubscribe|log ?out|sign ?out|wyloguj|usuń|usun|skasuj|pay|buy|purchase|checkout|order now|place order|zapłać|kup|zamów|submit|send|wyślij|confirm|zatwierdź|transfer|withdraw|reset)\b/i;
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** /orders/42/items/3fa8… → /orders/{id}/items/{id} (szablon ścieżki strony i API). */
const template = (p) => String(p).split('?')[0].split('/').map((s) => (/^\d+$/.test(s) || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(s) || /^[0-9a-f]{24}$/i.test(s) ? '{id}' : s)).join('/') || '/';
/** Kształt wartości JSON (typy, bez danych): do specyfikacji z obserwacji. */
function shape(v, depth = 0) {
  if (v === null) return { type: 'null' };
  if (Array.isArray(v)) return { type: 'array', items: v.length && depth < 4 ? shape(v[0], depth + 1) : {} };
  if (typeof v === 'object') {
    if (depth >= 4) return { type: 'object' };
    const props = {};
    for (const [k, x] of Object.entries(v).slice(0, 60)) props[k] = shape(x, depth + 1);
    return { type: 'object', properties: props };
  }
  if (typeof v === 'number') return { type: Number.isInteger(v) ? 'integer' : 'number', example: v };
  if (typeof v === 'boolean') return { type: 'boolean' };
  return { type: 'string', ...(String(v).length <= 60 ? { example: v } : {}) };
}
const normUrl = (u) => { const x = new URL(u); x.hash = /^#\//.test(x.hash) ? x.hash : ''; return x.toString(); };

/** Wszystko, co strona pokazuje, odczytane w przeglądarce (nagłówki, linki, kandydaci do kliknięcia, formularze, a11y). */
const PAGE_SCAN = () => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const text = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const cssPath = (el) => {
    if (el.id) return `#${CSS.escape(el.id)}`;
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 5; e = e.parentElement) {
      let s = e.tagName.toLowerCase();
      if (e.id) { parts.unshift(`#${CSS.escape(e.id)}`); break; }
      const sib = e.parentElement ? [...e.parentElement.children].filter((x) => x.tagName === e.tagName) : [];
      if (sib.length > 1) s += `:nth-of-type(${sib.indexOf(e) + 1})`;
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const links = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('a[href]'))].filter(vis).map((a) => ({ href: a.href, text: text(a), spa: a.hasAttribute('data-link') || !!a.getAttribute('href').match(/^\/|^#\//) }));
  const clickables = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('button, [role=button], [role=tab], [role=menuitem], [data-go], [onclick]'))]
    .filter((el) => vis(el) && !el.closest('form') && !el.disabled && el.type !== 'submit').slice(0, 40)
    .map((el) => ({ selector: cssPath(el), text: text(el) }));
  const forms = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('form'))].filter(vis).map((f, i) => ({
    name: f.getAttribute('name') || f.id || (f.querySelector('h1,h2,legend,button[type=submit],button:not([type])') ? text(f.querySelector('h1,h2,legend,button[type=submit],button:not([type])')) : '') || `form-${i + 1}`,
    selector: cssPath(f), html: f.outerHTML.slice(0, 20000), novalidate: f.noValidate,
    submit: (() => { const b = f.querySelector('button[type=submit], input[type=submit], button:not([type])'); return b ? { selector: cssPath(b), text: text(b) } : null; })(),
  }));
  // Fields outside any <form> (many single-page apps send them from a click handler): one group per page, for their constraints.
  const loose = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea'))].filter((el) => vis(el) && !el.closest('form'));
  const looseHtml = loose.map((el) => el.outerHTML).join('\n').slice(0, 20000);
  // Dostępność (podstawy WCAG, sprawdzalne bez interpretacji): obrazek bez alt, pole bez etykiety, przycisk bez nazwy, brak lang.
  const a11y = [];
  for (const img of /** @type {NodeListOf<any>} */ (document.querySelectorAll('img'))) if (vis(img) && !img.hasAttribute('alt')) a11y.push({ rule: 'img-alt', wcag: '1.1.1', target: cssPath(img), detail: `image ${img.getAttribute('src') || ''} has no alt text` });
  for (const el of /** @type {NodeListOf<any>} */ (document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea'))) {
    if (!vis(el)) continue;
    const labelled = el.labels && el.labels.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.title;
    if (!labelled) a11y.push({ rule: 'label', wcag: '1.3.1 / 4.1.2', target: cssPath(el), detail: `field "${el.name || el.id || el.placeholder || el.type}" has no label (a placeholder is not a label)` });
  }
  for (const b of /** @type {NodeListOf<any>} */ (document.querySelectorAll('button, [role=button]'))) if (vis(b) && !text(b)) a11y.push({ rule: 'button-name', wcag: '4.1.2', target: cssPath(b), detail: 'button has no accessible name' });
  if (!document.documentElement.getAttribute('lang')) a11y.push({ rule: 'html-lang', wcag: '3.1.1', target: 'html', detail: 'the page has no lang attribute' });
  // An AI assistant / chat on the page (for the AI assistant test): a chat input, a chat bubble, or a chat vendor.
  const chatRe = /chat|assistant|czat|asystent|\bbot\b|ask (us|ai|anything)|zapytaj/i;
  let chat = null;
  const chatInput = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('textarea, [contenteditable="true"], input[type=text], input:not([type])'))].find((el) => vis(el) && chatRe.test([el.placeholder, el.getAttribute('aria-label'), el.closest('[class*=chat i],[id*=chat i],[class*=assistant i],[aria-label*=chat i]') ? 'chat' : ''].join(' ')));
  if (chatInput) chat = { how: 'input', hint: (chatInput.getAttribute('placeholder') || chatInput.getAttribute('aria-label') || 'chat field').slice(0, 60) };
  if (!chat) { const b = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('button, [role=button]'))].find((el) => vis(el) && chatRe.test([el.getAttribute('aria-label'), el.title, el.id, typeof el.className === 'string' ? el.className : ''].join(' '))); if (b) chat = { how: 'button', hint: (b.getAttribute('aria-label') || b.title || text(b) || 'chat button').slice(0, 60) }; }
  if (!chat) { const v = [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('iframe[src], script[src]'))].map((x) => x.src).find((src) => /intercom|drift\.com|crisp\.chat|tawk\.to|zopim|zendesk|hs-scripts|hubspot.*conversations|livechatinc|tidio|botpress|voiceflow|chatbase|ada\.support|kommunicate|landbot/i.test(src)); if (v) chat = { how: 'vendor', hint: new URL(v).hostname }; }
  return {
    title: document.title, url: location.href, chat,
    headings: [.../** @type {NodeListOf<any>} */ (document.querySelectorAll('h1,h2,h3'))].filter(vis).map((h) => ({ level: +h.tagName[1], text: text(h) })).slice(0, 30),
    links, clickables, forms, looseHtml, a11y,
    text: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 1500),
  };
};

/**
 * @param {object} o
 *   url            adres startowy (pochodzenie = zakres)
 *   login          { username, password } — opcjonalnie; eksplorator sam znajdzie formularz logowania
 *   allowWrites    false (domyślnie): tryb bezpieczny, żadne POST/PUT/PATCH/DELETE nie wychodzi poza logowaniem
 *   maxPages, maxClicksPerPage, timeoutMs, screenshotDir, onProgress, launch (dla testów)
 * @returns {Promise<object>} mapa aplikacji
 */
async function explore({ url, login = null, allowWrites = false, maxPages = 25, maxClicksPerPage = 8, timeoutMs = 4 * 60000, screenshotDir = '', onProgress = () => {}, launch = null } = {}) {
  const start = new URL(url);
  if (!/^https?:$/.test(start.protocol)) throw new Error('Only http(s) addresses can be explored.');
  if (guard.hosted()) await guard.assertPublicUrl(start.toString());
  const origin = start.origin;
  const t0 = Date.now();
  /** @type {any} */
  const map = {
    origin, start: start.toString(), startedAt: new Date(t0).toISOString(), mode: allowWrites ? 'test-environment' : 'safe',
    pages: [], api: {}, forms: [], looseFields: [], console: [], pageErrors: [], failed: [], blockedWrites: [], skippedClicks: [], external: new Set(),
    login: login ? { tried: true, ok: false } : null, notes: [], stats: {},
  };
  const pw = launch ? null : loadPlaywright();
  if (!launch && !pw) throw new Error('The browser library (Playwright) is not installed on this server.');
  const browser = launch ? await launch() : await pw.chromium.launch({
    headless: true, executablePath: process.env.QA_CHROME_PATH || undefined,
    args: [...(process.env.QA_PLAYWRIGHT_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), ...String(process.env.QA_BROWSER_ARGS || '').split(' ').filter(Boolean)],
  });
  let phase = 'explore';
  const deadline = () => Date.now() - t0 > timeoutMs;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', ignoreHTTPSErrors: false });
    let current = '';
    await ctx.route('**/*', async (route) => {
      const req = route.request();
      const u = req.url();
      if (/^(data|blob|about):/.test(u)) return route.continue();
      let o;
      try { o = new URL(u).origin; } catch (_) { return route.abort('blockedbyclient'); }
      if (o !== origin) {
        map.external.add(o);
        // Obce pochodzenie: tylko zasoby GET (czcionki, CDN) — nigdy nawigacja i nigdy zapis.
        if (req.isNavigationRequest() || req.method() !== 'GET') return route.abort('blockedbyclient');
      }
      if (WRITE.has(req.method()) && !allowWrites && phase !== 'login') {
        let pg = current || phase;
        try { const fu = new URL(req.frame().url()); if (fu.origin === origin) pg = template(fu.pathname) + (/^#\//.test(fu.hash) ? fu.hash : ''); } catch (_) { /* bez ramki */ }
        map.blockedWrites.push({ method: req.method(), path: template(new URL(u).pathname), page: pg });
        return route.abort('blockedbyclient');
      }
      if (guard.hosted()) { try { await guard.assertPublicUrl(u); } catch (e) { return route.abort('blockedbyclient'); } }
      return route.continue();
    });
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    // Błąd należy do strony, na której przeglądarka JEST w chwili błędu (kliknięcie mogło już przejść na inną trasę SPA).
    const here = () => { try { const x = new URL(page.url()); return template(x.pathname) + (/^#\//.test(x.hash) ? x.hash : ''); } catch (_) { return current; } };
    const seenErr = new Set();
    page.on('console', (m) => {
      if (m.type() !== 'error' || map.console.length >= 200) return;
      const e = { page: here(), text: m.text().slice(0, 300) };
      // Błąd ładowania zasobu (404/500) już jest w map.failed z adresem — w konsoli to duplikat.
      if (/^Failed to load resource/i.test(e.text)) return;
      const k = e.page + e.text; if (seenErr.has(k)) return; seenErr.add(k);
      map.console.push(e);
    });
    page.on('pageerror', (err) => {
      if (map.pageErrors.length >= 100) return;
      const e = { page: here(), text: String(err && err.message || err).slice(0, 300), stack: String(err && err.stack || '').split('\n').slice(0, 3).join(' | ').slice(0, 400) };
      // Odrzucony fetch, który SAMI zablokowaliśmy w trybie bezpiecznym, to nie defekt aplikacji.
      if (/failed to fetch|networkerror when attempting to fetch|load failed|err_blocked_by_client/i.test(e.text) && map.blockedWrites.some((b) => b.page === e.page)) return;
      const k = 'x' + e.page + e.text; if (seenErr.has(k)) return; seenErr.add(k);
      map.pageErrors.push(e);
    });
    page.on('requestfailed', (r) => { const f = r.failure(); if (f && !/blocked_?by_?client|ERR_ABORTED/i.test(f.errorText) && r.url().startsWith(origin)) map.failed.push({ page: current, url: r.url(), method: r.method(), error: f.errorText }); });
    page.on('response', async (res) => {
      try {
        const req = res.request();
        const u = new URL(res.url());
        if (u.origin !== origin) return;
        const type = req.resourceType();
        if (type === 'document' && res.status() >= 400) map.failed.push({ page: current, url: res.url(), method: req.method(), status: res.status(), kind: 'document', from: map.lastFrom && map.lastFrom[normUrl(res.url())] });
        if (type !== 'fetch' && type !== 'xhr') {
          if (res.status() >= 400 && /image|script|stylesheet|font/.test(type)) map.failed.push({ page: current, url: res.url(), method: req.method(), status: res.status(), kind: type });
          return;
        }
        const key = `${req.method()} ${template(u.pathname)}`;
        const e = map.api[key] || (map.api[key] = { method: req.method(), path: template(u.pathname), calls: 0, statuses: {}, pages: [], query: [], request: null, response: null, ms: [] });
        e.calls++;
        e.statuses[res.status()] = (e.statuses[res.status()] || 0) + 1;
        if (current && !e.pages.includes(current) && e.pages.length < 10) e.pages.push(current);
        for (const k of u.searchParams.keys()) if (!e.query.includes(k)) e.query.push(k);
        const timing = req.timing();
        if (timing && timing.responseEnd > 0 && e.ms.length < 20) e.ms.push(Math.round(timing.responseEnd));
        const body = req.postData();
        if (body && !e.request) { try { e.request = shape(JSON.parse(body)); } catch (_) { /* nie JSON */ } }
        if (/json/i.test(res.headers()['content-type'] || '') && (!e.response || (res.status() < 300 && e.response.status >= 300))) {
          const txt = await res.text().catch(() => '');
          if (txt.length < 2e5) { try { e.response = { status: res.status(), schema: shape(JSON.parse(txt)) }; } catch (_) { /* nie JSON */ } }
        }
      } catch (_) { /* odpowiedź zamknięta — pomijamy */ }
    });

    /* ---- logowanie (opcjonalne) ---- */
    if (login && login.username && login.password) {
      phase = 'login';
      onProgress({ step: 'login', text: 'Signing in' });
      try {
        await page.goto(start.toString(), { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        if (!(await page.$('input[type=password]'))) {
          const entry = page.locator('a, button').filter({ hasText: /log ?in|sign ?in|zaloguj/i }).first();
          if (await entry.count()) { await entry.click({ timeout: 5000 }).catch(() => {}); await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {}); }
        }
        // An SPA draws the form after the route change, a moment after the click: wait for the field, not for the network.
        await page.locator('input[type=password]').first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
        const pass = page.locator('input[type=password]').first();
        if (await pass.count()) {
          const form = pass.locator('xpath=ancestor::form[1]');
          const scope = (await form.count()) ? form : page;
          const user = scope.locator('input[type=email], input[name*=user i], input[name*=login i], input[name*=email i], input[id*=user i], input[type=text]').first();
          if (await user.count()) await user.fill(String(login.username));
          await pass.fill(String(login.password));
          const before = page.url();
          const submit = scope.locator('button[type=submit], input[type=submit], button:not([type])').first();
          if (await submit.count()) await submit.click({ timeout: 5000 }).catch(() => {}); else await pass.press('Enter');
          await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
          // Signed in = the page left the form (another address, or the password field is gone); an SPA does it after its own call.
          await page.waitForFunction((b) => location.href !== b || !document.querySelector('input[type=password]'), before, { timeout: 8000 }).catch(() => {});
          const still = await page.locator('input[type=password]').count();
          map.login.ok = !still || page.url() !== before;
          if (!map.login.ok) map.notes.push('Sign-in did not succeed (the password field is still on the page): the map shows what an anonymous user sees.');
        } else map.notes.push('No sign-in form was found from the start page: the map shows what an anonymous user sees.');
      } catch (e) { map.notes.push('Sign-in failed: ' + String(e.message).split('\n')[0]); }
      phase = 'explore';
    }

    /* ---- zwiedzanie: BFS po adresach tego samego pochodzenia ---- */
    const skip = (pg, text, why) => { if (!map.skippedClicks.some((x) => x.text === text)) map.skippedClicks.push({ page: pg, text, why }); };
    const queue = [normUrl(start.toString())];
    const seen = new Set();
    const tplSeen = new Map(); // szablon trasy → ile stron o tym szablonie odwiedzono (/products/1, /products/2 … to ta sama strona)
    const enqueue = (u, from) => {
      let x; try { x = new URL(u, from); } catch (_) { return; }
      if (x.origin !== origin) { map.external.add(x.origin); return; }
      if (!/^https?:$/.test(x.protocol)) return;
      const n = normUrl(x.toString());
      if (seen.has(n) || queue.includes(n)) return;
      queue.push(n);
    };
    while (queue.length && map.pages.length < maxPages && !deadline()) {
      const u = queue.shift();
      if (seen.has(u)) continue;
      seen.add(u);
      const tpl = template(new URL(u).pathname) + (new URL(u).hash || '');
      if ((tplSeen.get(tpl) || 0) >= 2) continue; // trzecia /products/{id} nic nowego nie powie
      tplSeen.set(tpl, (tplSeen.get(tpl) || 0) + 1);
      current = tpl;
      onProgress({ step: 'page', text: `Visiting ${tpl}`, pages: map.pages.length, queued: queue.length });
      const t = Date.now();
      let status = 0;
      try {
        const res = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 20000 });
        status = res ? res.status() : 0;
        await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
      } catch (e) { map.pages.push({ url: u, route: tpl, status: 0, error: String(e.message).split('\n')[0] }); continue; }
      const loadMs = Date.now() - t;
      if (new URL(page.url()).origin !== origin) { map.notes.push(`${tpl} redirected outside the application`); continue; }
      let scan;
      try { scan = await page.evaluate(PAGE_SCAN); } catch (e) { map.pages.push({ url: u, route: tpl, status, error: 'could not read the page: ' + String(e.message).split('\n')[0] }); continue; }
      let shot = '';
      if (screenshotDir) {
        try { fs.mkdirSync(screenshotDir, { recursive: true }); shot = `p${map.pages.length + 1}.jpg`; await page.screenshot({ path: path.join(screenshotDir, shot), type: 'jpeg', quality: 55 }); } catch (_) { shot = ''; }
      }
      const pg = { url: u, route: tpl, status, title: scan.title, headings: scan.headings, loadMs, a11y: scan.a11y, forms: scan.forms.map((f) => f.name), links: scan.links.length, text: scan.text, screenshot: shot, chat: scan.chat || null, reachedBy: map.lastFrom && map.lastFrom[u] ? [map.lastFrom[u]] : [] };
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
      let clicks = 0;
      for (const c of scan.clickables) {
        if (clicks >= maxClicksPerPage || deadline()) break;
        if (!c.text || DESTRUCTIVE.test(c.text)) { if (c.text) skip(tpl, c.text, 'looks destructive'); continue; }
        clicks++;
        try {
          const before = page.url();
          await page.click(c.selector, { timeout: 3000 });
          await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
          const after = page.url();
          if (after !== before) {
            // How a user gets there: the page and the button (the UI Tests agent reads it from its site map).
            try { const n = normUrl(after); map.lastFrom = map.lastFrom || {}; if (!map.lastFrom[n]) map.lastFrom[n] = { page: tpl, text: c.text, click: true }; } catch (_) { /* bad address */ }
            enqueue(after, before);
            await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 20000 });
            await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
          }
        } catch (_) { /* element zniknął albo zasłonięty — następny */ }
      }
    }
    if (queue.length && map.pages.length >= maxPages) map.notes.push(`Stopped at ${maxPages} pages; ${queue.length} more address(es) were found but not visited.`);
    if (deadline()) map.notes.push('Stopped at the time limit.');
    // Sesja po zalogowaniu dla testów formularzy — tylko w pamięci, pole nienumerowalne: JSON.stringify jej nie zapisze.
    if (map.login && map.login.ok) Object.defineProperty(map, 'storageState', { value: await ctx.storageState().catch(() => null), enumerable: false });
    await ctx.close();
  } finally { await browser.close().catch(() => {}); }
  map.external = [...map.external];
  delete map.lastFrom;
  map.api = Object.values(map.api).sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method));
  map.finishedAt = new Date().toISOString();
  map.stats = { pages: map.pages.length, api: map.api.length, forms: map.forms.length, consoleErrors: map.console.length, pageErrors: map.pageErrors.length, blockedWrites: map.blockedWrites.length, ms: Date.now() - t0 };
  return map;
}

module.exports = { explore, template, shape, DESTRUCTIVE, PAGE_SCAN };
