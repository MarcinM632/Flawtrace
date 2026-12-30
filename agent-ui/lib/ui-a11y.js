// UI Tests: accessibility of the pages the agent visited, checked by the app after the run, without the model and
// outside the step budget. The same input always gives the same result, so it is a check, not an opinion: the agent
// is not asked about it and it never changes the report or its status. It is shown next to the report.
//
// Engine: axe-core when it is installed on the server (npm i axe-core, or QA_AXE_PATH to its axe.min.js), otherwise the
// built-in rules below (WCAG 2.x A/AA checks that need no interpretation). The browser is read-only: requests to other
// sites and writes (POST, PUT, PATCH, DELETE) are refused, so loading a page again creates no data.
const fs = require('fs');

const MAX_PAGES = 8;

/** The pages the agent was on (from the navigation log), on the site under test, at most MAX_PAGES, start page first. */
function pagesOf(navLines, url) {
  const origin = new URL(url).origin;
  const { pageKey } = require('./ui-nav');
  const out = [];
  const seen = new Set();
  const add = (u) => {
    let x;
    try { x = new URL(u); } catch (_) { return; }
    if (x.origin !== origin) return;
    const k = pageKey(x.href);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(x.href.split('#')[0] + (x.hash && x.hash.startsWith('#/') ? x.hash : ''));
  };
  add(url);
  for (const l of navLines || []) {
    if (l.from) add(l.from);
    if (l.url && l.tool === 'browser_navigate' && !l.error && !l.refused) add(l.url);
  }
  return out.slice(0, MAX_PAGES);
}

/** The source of axe-core, when the server has it; '' otherwise. */
function axeSource() {
  const tries = [process.env.QA_AXE_PATH || ''];
  try { tries.push(require.resolve('axe-core/axe.min.js')); } catch (_) { /* not installed */ }
  for (const t of tries) if (t && fs.existsSync(t)) try { return fs.readFileSync(t, 'utf8'); } catch (_) { /* unreadable */ }
  return '';
}

// Runs in the page. Built-in rules: each one a WCAG criterion that can be checked from the DOM and computed styles.
/* istanbul ignore next */
function builtinCheck() {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const cssPath = (el) => {
    if (el.id && /** @type {NodeListOf<any>} */ (document.querySelectorAll('#' + CSS.escape(el.id))).length === 1) return '#' + CSS.escape(el.id);
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 4; e = e.parentElement) {
      let s = e.tagName.toLowerCase();
      if (e.id && /** @type {NodeListOf<any>} */ (document.querySelectorAll('#' + CSS.escape(e.id))).length === 1) { parts.unshift('#' + CSS.escape(e.id)); break; }
      const sib = e.parentElement ? [...e.parentElement.children].filter((x) => x.tagName === e.tagName) : [];
      if (sib.length > 1) s += `:nth-of-type(${sib.indexOf(e) + 1})`;
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const name = (el) => (el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => { const x = id && document.getElementById(id); return x ? x.textContent : ''; }).join(' ') || el.innerText || el.textContent || el.title || [...el.querySelectorAll('img[alt]')].map((i) => i.alt).join(' ') || '').trim();
  const out = [];
  const add = (rule, wcag, impact, el, detail) => out.push({ rule, wcag, impact, target: el ? cssPath(el) : 'html', detail: detail.slice(0, 200) });

  if (!document.documentElement.getAttribute('lang')) add('html-lang', '3.1.1', 'serious', null, 'the page has no lang attribute');
  if (!document.title.trim()) add('document-title', '2.4.2', 'serious', null, 'the page has no title');
  for (const img of /** @type {NodeListOf<any>} */ (document.querySelectorAll('img'))) if (vis(img) && !img.hasAttribute('alt') && img.getAttribute('role') !== 'presentation') add('image-alt', '1.1.1', 'critical', img, `image ${(img.getAttribute('src') || '').slice(0, 80)} has no alt text`);
  for (const el of /** @type {NodeListOf<any>} */ (document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea'))) {
    if (!vis(el)) continue;
    if (!(el.labels && el.labels.length) && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.title) add('label', '1.3.1 / 4.1.2', 'critical', el, `field "${el.name || el.id || el.placeholder || el.type}" has no label (a placeholder is not a label)`);
  }
  for (const b of /** @type {NodeListOf<any>} */ (document.querySelectorAll('button, [role=button], input[type=submit], input[type=button]'))) {
    if (!vis(b)) continue;
    if (!(b.tagName === 'INPUT' ? b.value || b.getAttribute('aria-label') : name(b))) add('button-name', '4.1.2', 'critical', b, 'a button has no accessible name');
  }
  for (const a of /** @type {NodeListOf<any>} */ (document.querySelectorAll('a[href]'))) if (vis(a) && !name(a)) add('link-name', '2.4.4 / 4.1.2', 'serious', a, `a link to ${a.getAttribute('href').slice(0, 80)} has no text`);
  // An id that a label or an ARIA reference points at must be unique, or the reference reaches the wrong element.
  const refs = new Set();
  for (const el of /** @type {NodeListOf<any>} */ (document.querySelectorAll('label[for], [aria-labelledby], [aria-describedby], [aria-controls]'))) for (const v of [el.getAttribute('for'), el.getAttribute('aria-labelledby'), el.getAttribute('aria-describedby'), el.getAttribute('aria-controls')]) for (const id of String(v || '').split(/\s+/)) if (id) refs.add(id);
  for (const id of refs) { const n = /** @type {NodeListOf<any>} */ (document.querySelectorAll('#' + CSS.escape(id))).length; if (n > 1) add('duplicate-id-aria', '4.1.2', 'serious', document.getElementById(id), `id "${id}" is used ${n} times and a label or ARIA reference points at it`); }
  // Headings: a skipped level (h1 then h3) breaks the outline screen-reader users move by.
  let last = 0;
  for (const h of /** @type {NodeListOf<any>} */ (document.querySelectorAll('h1, h2, h3, h4, h5, h6'))) {
    if (!vis(h)) continue;
    const lv = +h.tagName[1];
    if (last && lv > last + 1) add('heading-order', '1.3.1', 'moderate', h, `heading level ${lv} after level ${last} ("${(h.textContent || '').trim().slice(0, 40)}")`);
    last = lv;
  }
  // Contrast of text (1.4.3): text colour against the first solid background behind it. Skipped where a background
  // image, a gradient or transparency makes the background unknown.
  const rgb = (c) => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const bgOf = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage && s.backgroundImage !== 'none') return null;
      if (Number(s.opacity) < 1) return null;
      const c = rgb(s.backgroundColor);
      if (c && c.a === 1) return c;
      if (c && c.a > 0) return null;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  let contrast = 0;
  for (const el of /** @type {NodeListOf<any>} */ (document.querySelectorAll('body *'))) {
    if (contrast >= 20) break;
    if (!['P', 'SPAN', 'A', 'LI', 'TD', 'TH', 'LABEL', 'BUTTON', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'DIV', 'SMALL', 'STRONG', 'EM', 'B', 'I', 'DT', 'DD', 'LEGEND', 'CAPTION'].includes(el.tagName)) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1) || !vis(el)) continue;
    if (el.closest('[aria-hidden=true]') || el.disabled || el.closest('button:disabled, fieldset:disabled')) continue;
    const s = getComputedStyle(el);
    const fg = rgb(s.color);
    const bg = bgOf(el);
    if (!fg || !bg || fg.a < 1) continue;
    const l1 = lum(fg), l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const px = parseFloat(s.fontSize), bold = Number(s.fontWeight) >= 700 || s.fontWeight === 'bold';
    const need = px >= 24 || (bold && px >= 18.66) ? 3 : 4.5;
    if (ratio < need) { contrast++; add('color-contrast', '1.4.3', 'serious', el, `text "${[...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim().slice(0, 40)}" has contrast ${ratio.toFixed(2)}:1 (needs ${need}:1)`); }
  }
  return out;
}

const IMPACT = { critical: 0, serious: 1, moderate: 2, minor: 3 };

/** The issues of all pages, one entry per rule and element kind, with the pages it was seen on. */
function merge(perPage) {
  const by = new Map();
  for (const { path: p, issues } of perPage) for (const i of issues) {
    const k = i.rule + '|' + i.detail;
    if (!by.has(k)) by.set(k, { rule: i.rule, wcag: i.wcag, impact: i.impact, detail: i.detail, targets: [], pages: [] });
    const e = by.get(k);
    if (!e.pages.includes(p)) e.pages.push(p);
    if (e.targets.length < 3 && !e.targets.includes(i.target)) e.targets.push(i.target);
  }
  return [...by.values()].sort((a, b) => (IMPACT[a.impact] ?? 9) - (IMPACT[b.impact] ?? 9) || a.rule.localeCompare(b.rule));
}

/**
 * Checks the visited pages. Returns null when there is nothing to check, otherwise
 * { engine, pages: [{ path, issues }], issues: [merged], seconds, stop }.
 */
async function check({ url, navLines, storageFile = '', device = '', launch = null, deadlineMs = 60000, access = null, users = [], time = null }) {
  // Several users (lib/ui-users.js): the pages each one visited, opened in that user's session. A page two users saw is
  // checked for both: it can show them different things.
  const { same } = require('./ui-users');
  const several = users.length > 1;
  const list = several
    ? users.filter((u) => (navLines || []).some((l) => same(l.user, u.label))).map((u) => pagesOf((navLines || []).filter((l) => same(l.user, u.label)), url).map((page, i) => ({ page, user: u, i }))).flat().sort((a, b) => a.i - b.i).slice(0, MAX_PAGES)
    : pagesOf(navLines, url).map((page) => ({ page, user: null }));
  if (!list.length) return null;
  const t0 = Date.now();
  const axe = axeSource();
  const out = { engine: axe ? 'axe-core' : 'built-in WCAG rules', pages: [], issues: [], seconds: 0, stop: '' };
  const pw = launch ? null : require('./pentest-browser').loadPlaywright();
  if (!launch && !pw) return { ...out, stop: 'the browser library (Playwright) is not installed on this server' };
  if (require('./hosted').HOSTED) await require('./net-guard').assertPublicUrl(url);
  const context = require('./ui-context');
  const { settled } = require('./page-settle');
  const first = await context.open({ url, access, launch, pw, device, storageFile, time });
  const { browser } = first;
  try {
    const readOnly = (s) => s.ctx.route('**/*', (route) => {
      const req = route.request();
      // Styles, fonts and scripts come from other hosts too: without them the colours and texts are not the user's.
      if (!/^(GET|HEAD|OPTIONS)$/.test(req.method()) && !require('./explorer').alive(req.url())) return route.abort(); // a refresh of the session may go out
      return route.continue();
    });
    await readOnly(first);
    /** @type {Map<string, any>} */
    const sessions = new Map([[several ? users[0].label : '', first]]);
    const pageOf = async (user) => {
      const label = user ? user.label : '';
      if (!sessions.has(label)) { const s = await context.session({ browser, url, access, pw, device, storageFile: user.storageFile || '', time }); await readOnly(s); sessions.set(label, s); }
      return sessions.get(label).page;
    };
    for (const { page: u, user } of list) {
      if (Date.now() - t0 > deadlineMs) { out.stop = `stopped after ${out.pages.length} page(s): the check took too long`; break; }
      const p = (() => { const x = new URL(u); return x.pathname + x.search + (x.hash.startsWith('#/') ? x.hash : '') + (user ? ` (${user.label})` : ''); })();
      try {
        const page = await pageOf(user);
        await page.goto(u, { timeout: 20000 });
        await settled(page, 4000);
        let issues;
        if (axe) {
          await page.addScriptTag({ content: axe });
          const res = await page.evaluate(async () => /** @type {any} */ (window).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] }));
          issues = res.violations.flatMap((v) => v.nodes.slice(0, 5).map((n) => ({ rule: v.id, wcag: v.tags.filter((t) => /^wcag\d{3,}$/.test(t)).map((t) => { const d = t.slice(4); return `${d[0]}.${d[1]}.${d.slice(2)}`; }).join(' / ') || v.tags.join(' '), impact: v.impact || 'moderate', target: String(n.target && n.target[0] || '').slice(0, 200), detail: v.help.slice(0, 200) })));
        } else issues = await page.evaluate(builtinCheck);
        out.pages.push({ path: p, issues });
      } catch (e) { out.pages.push({ path: p, issues: [], error: String(e && e.message || e).split('\n')[0].slice(0, 160) }); }
    }
  } finally { await browser.close().catch(() => {}); }
  out.issues = merge(out.pages);
  out.seconds = Math.round((Date.now() - t0) / 1000);
  return out;
}

/** One line for the run log. */
function text(a) {
  if (!a) return '';
  const checked = a.pages.filter((p) => !p.error).length;
  const crit = a.issues.filter((i) => i.impact === 'critical' || i.impact === 'serious').length;
  return `Accessibility (${a.engine}, no model): ${checked} page(s) checked, ${a.issues.length ? `${a.issues.length} issue(s)${crit ? `, ${crit} critical or serious` : ''}` : 'no issues'}${a.stop ? '; ' + a.stop : ''}`;
}

module.exports = { MAX_PAGES, axeSource, builtinCheck, check, merge, pagesOf, text };
