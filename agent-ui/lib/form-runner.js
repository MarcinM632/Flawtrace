// @ts-check
// Testy formularzy w prawdziwej przeglądarce z elementów EP/BVA silnika technik (lib/test-techniques.js) —
// bez żadnych źródeł: ograniczenia pól są w kodzie formularza, który znalazł eksplorator.
//
// Każdy element: otwórz stronę, wypełnij formularz poprawnymi, UNIKALNYMI wartościami (żeby "nazwa zajęta" nie
// udawała defektu), zmień jedno pole na wartość elementu, wyślij, i porównaj z wyrocznią to, co widzi użytkownik
// i co poszło do serwera:
//   wartość niepoprawna → nie może być zapisu 2xx; musi być blokada przeglądarki, komunikat błędu albo pole jej
//                         nie przyjmie (np. maxlength). Serwer odmówił (4xx), a strona mówi "Zapisano" → defekt.
//   wartość poprawna    → zapis 2xx albo komunikat sukcesu / przejście dalej; komunikat błędu → defekt.
//   5xx zawsze defekt.
// Najpierw żądanie kontrolne (wszystko poprawne): gdy samo nie przejdzie, formularz jest "blocked", nie defektowy.
// To WYSYŁA dane: uruchamiane tylko w trybie środowiska testowego, z tym samym strażnikiem adresów co eksplorator.
const guard = require('./net-guard');
const tech = require('./test-techniques');
const { loadPlaywright } = require('./pentest-browser');

const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// Prefiks przebiegu z liter a–p (bez cyfr i bez litery dopełnienia "q"): wartości "q<RUN>qqq…<numer dziesiętny>"
// są unikalne w przebiegu (numer to jedyne cyfry, zawsze na końcu) i rozróżnione między przebiegami.
const RUN = Array.from({ length: 4 }, () => 'abcdefghijklmnop'[Math.floor(Math.random() * 16)]).join('');
const ERROR_RE = /\b(error|invalid|must|required|not allowed|too (short|long|big|small|large)|at least|at most|between|failed|could not|cannot|can't|wrong|taken|niepoprawn\w*|wymagan\w*|błąd|nie można|musi)\b/i;
const SUCCESS_RE = /\b(success\w*|saved|created|thank(s| you)|welcome|done|submitted|zapisano|dziękujemy|utworzono)\b/i;
const MSG_SELECTORS = '[role=alert],[role=status],[aria-live],.error,.err,.errors,.invalid-feedback,.help-block,.alert,.toast,.notification,.message,.msg,.success,.ok';

/** Poprawna, unikalna wartość pola (n = numer wysłania). */
function uniqueValue(f, n) {
  if (f.enum && f.enum.length) return f.enum[0];
  if (f.type === 'boolean') return true;
  if (f.type === 'integer' || f.type === 'number') return tech.validValue(f);
  if (f.format === 'email') return `qa${Date.now().toString(36)}${n}@example.com`;
  if (f.format && f.format !== 'email') return tech.validValue(f);
  const min = f.minLength || 1, max = f.maxLength == null ? 30 : f.maxLength;
  // Stały prefiks przebiegu + licznik w base36: unikalne w przebiegu (brak kolizji "1"+"1x" z "11"), między przebiegami
  // rozróżnia je losowy prefiks.
  const digits = String(n);
  const want = Math.max(min, Math.min(max, Math.max(8, 1 + RUN.length + digits.length)));
  return (`q${RUN}${'q'.repeat(Math.max(0, want))}`).slice(0, Math.max(0, want - digits.length)) + digits;
}

/** Ta sama długość i ten sam rodzaj znaków, ale unikalna treść: powtórny test na tym samym środowisku nie trafi na
 * "nazwa zajęta" (409), a testowana cecha — długość — zostaje. Wartości o znaczeniu (e-mail, format, liczby) bez zmian. */
function sameLengthUnique(v, n, f = {}) {
  if (f.enum || f.format || (f.type && f.type !== 'string')) return v; // wartości z listy, e-mail, liczby — bez zmian
  if (typeof v !== 'string' || v.length < 3 || !/^[a-z0-9]+$/i.test(v)) return v;
  // Zmieniające się znaki na początku (numer, potem przebieg), żeby skrócenie do długości ich nie ucięło.
  return (`${n.toString(36)}${RUN}` + v).slice(0, v.length);
}

async function fill(page, formSel, f, value, omit) {
  const loc = page.locator(`${formSel} [name="${f.name}"]`).first();
  if (!(await loc.count())) return { ok: false, why: `field ${f.name} not found` };
  const tag = await loc.evaluate((el) => el.tagName.toLowerCase() + ':' + (el.type || ''));
  if (tag.startsWith('select')) {
    if (omit) { const has = await loc.evaluate((el) => [...el.options].some((o) => o.value === '')); if (!has) return { ok: false, prevented: true, why: 'the list has no empty choice' }; await loc.selectOption(''); return { ok: true }; }
    try { await loc.selectOption(String(value), { timeout: 2000 }); return { ok: true }; } catch (_) { return { ok: false, prevented: true, why: `"${value}" is not one of the choices` }; }
  }
  if (/checkbox/.test(tag)) { if (value) await loc.check(); else await loc.uncheck(); return { ok: true }; }
  const text = omit || value == null ? '' : String(value);
  try { await loc.fill(text, { timeout: 3000 }); } catch (_) { return { ok: false, prevented: true, why: `the field does not take "${text.slice(0, 30)}"` }; }
  const now = await loc.inputValue();
  if (now !== text) return { ok: true, prevented: true, why: `the field kept "${now.slice(0, 30)}" instead of "${text.slice(0, 30)}"` };
  return { ok: true };
}

/** Wynik jednego wysłania: zapisy (status), komunikat, blokada przeglądarki, zmiana adresu. */
async function submitAndObserve(page, form, origin) {
  const writes = [];
  const onRes = (res) => { const r = res.request(); if (WRITE.has(r.method()) && res.url().startsWith(origin)) writes.push({ method: r.method(), path: new URL(res.url()).pathname, status: res.status() }); };
  page.on('response', onRes);
  const before = page.url();
  const btn = form.submit && form.submit.selector ? page.locator(form.submit.selector).first() : page.locator(`${form.selector} button[type=submit], ${form.selector} input[type=submit], ${form.selector} button:not([type])`).first();
  if (await btn.count()) await btn.click({ timeout: 4000 }).catch(() => {}); else await page.locator(`${form.selector} input`).last().press('Enter').catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(300);
  page.off('response', onRes);
  const state = await page.evaluate(({ sel, ms }) => {
    const f = document.querySelector(sel);
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const msgs = [...document.querySelectorAll(ms)].filter(vis).map((e) => e.innerText.trim()).filter(Boolean);
    const invalid = f ? [...f.querySelectorAll('input,select,textarea')].filter((e) => !e.checkValidity()).map((e) => ({ name: e.name, message: e.validationMessage })) : [];
    return { msgs: [...new Set(msgs)].slice(0, 5), invalid, novalidate: f ? f.noValidate : false, present: !!f };
  }, { sel: form.selector, ms: MSG_SELECTORS }).catch(() => ({ msgs: [], invalid: [], novalidate: false, present: false }));
  const message = state.msgs.join(' | ');
  return {
    writes, message, url: page.url(), navigated: page.url() !== before,
    // Przeglądarka sama zablokowała wysłanie: brak zapisu, pole nieważne, a formularz bez novalidate.
    browserBlocked: !writes.length && !state.novalidate && state.invalid.length > 0,
    invalid: state.invalid,
    error: ERROR_RE.test(message), success: SUCCESS_RE.test(message) && !ERROR_RE.test(message),
  };
}

function verdict(expect, o, prevented) {
  const w2 = o.writes.some((w) => w.status >= 200 && w.status < 300);
  const w4 = o.writes.find((w) => w.status >= 400 && w.status < 500);
  const w5 = o.writes.find((w) => w.status >= 500);
  if (w5) return { verdict: 'fail', why: `the server failed: ${w5.method} ${w5.path} → ${w5.status}` };
  if (expect === 'reject') {
    // Pole nie przyjęło wartości (lista bez takiej pozycji, maxlength, pole liczbowe) — interfejs ją odrzucił; to,
    // co poszło dalej, zawierało już poprawną wartość, więc zapis tutaj nie jest defektem.
    if (prevented) return { verdict: 'pass', why: `the field does not accept it: ${prevented}` };
    if (w2) return { verdict: 'fail', why: `the form saved a value it must refuse (${o.writes.map((w) => `${w.method} ${w.path} → ${w.status}`).join(', ')})${o.message ? `; the page says "${o.message.slice(0, 80)}"` : ''}` };
    if (w4 && !o.error) return { verdict: 'fail', why: `the server refused it (${w4.method} ${w4.path} → ${w4.status}) but the page ${o.success ? `says "${o.message.slice(0, 80)}"` : 'shows no error'}` };
    if (o.browserBlocked) return { verdict: 'pass', why: `the browser blocked sending: ${o.invalid.map((x) => x.message).filter(Boolean)[0] || 'invalid field'}` };
    if (o.error) return { verdict: 'pass', why: `refused with "${o.message.slice(0, 80)}"` };
    if (o.success) return { verdict: 'fail', why: `nothing was sent, but the page says "${o.message.slice(0, 80)}"` };
    return { verdict: 'pass', why: 'nothing was saved; the page showed no message (worth a usability note)', note: 'no-message' };
  }
  if (prevented) return { verdict: 'fail', why: `a valid value could not be entered: ${prevented}` };
  if (w4) return { verdict: 'fail', why: `a valid value was refused by the server: ${w4.method} ${w4.path} → ${w4.status}${o.message ? ` ("${o.message.slice(0, 80)}")` : ''}` };
  if (o.browserBlocked) return { verdict: 'fail', why: `the browser blocked a valid value: ${o.invalid.map((x) => `${x.name}: ${x.message}`).join('; ')}` };
  if (o.error && !w2) return { verdict: 'fail', why: `a valid value was refused: "${o.message.slice(0, 80)}"` };
  if (w2 || o.success || o.navigated) return { verdict: 'pass', why: w2 ? `saved (${o.writes.map((w) => w.status).join(', ')})` : o.success ? `"${o.message.slice(0, 60)}"` : 'moved on' };
  return { verdict: 'unclear', why: 'nothing was sent and the page showed nothing' };
}

/**
 * @param {object} o { forms: [{name, page, url, selector, html, submit}], origin, login, launch, bva, maxItemsPerForm, onProgress }
 */
async function run({ forms = [], origin, launch = null, bva = 2, maxItemsPerForm = 40, onProgress = () => {}, storageState = null } = {}) {
  const pw = launch ? null : loadPlaywright();
  if (!launch && !pw) throw new Error('The browser library (Playwright) is not installed on this server.');
  const browser = launch ? await launch() : await pw.chromium.launch({ headless: true, executablePath: process.env.QA_CHROME_PATH || undefined, args: [...(process.env.QA_PLAYWRIGHT_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), ...String(process.env.QA_BROWSER_ARGS || '').split(' ').filter(Boolean)] });
  const out = { forms: [], summary: { items: 0, pass: 0, fail: 0, blocked: 0, unclear: 0 } };
  let n = 0;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', ...(storageState ? { storageState } : {}) });
    await ctx.route('**/*', async (route) => {
      const u = route.request().url();
      if (/^(data|blob|about):/.test(u)) return route.continue();
      let o; try { o = new URL(u).origin; } catch (_) { return route.abort('blockedbyclient'); }
      if (o !== origin && (route.request().isNavigationRequest() || route.request().method() !== 'GET')) return route.abort('blockedbyclient');
      if (guard.hosted()) { try { await guard.assertPublicUrl(u); } catch (_) { return route.abort('blockedbyclient'); } }
      return route.continue();
    });
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    for (const form of forms) {
      const fields = tech.formFields(form.html);
      const items = tech.formItems(form.name, form.html, { bva }).slice(0, maxItemsPerForm);
      const res = { name: form.name, page: form.page, fields: fields.map((f) => f.name), control: null, items: [] };
      out.forms.push(res);
      if (!fields.length) { res.control = { verdict: 'skip', why: 'no field with a constraint' }; continue; }
      const once = async (target, value, omit) => {
        n++;
        await page.goto(form.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        if (!(await page.locator(form.selector).count())) return { prevented: null, o: null, missing: true };
        let prevented = null;
        for (const f of fields) {
          const isTarget = target && f.name === target;
          const r = await fill(page, form.selector, f, isTarget ? sameLengthUnique(value, n, f) : uniqueValue(f, n), isTarget && omit);
          if (isTarget && (r.prevented || !r.ok)) prevented = r.why;
        }
        return { prevented, o: await submitAndObserve(page, form, origin) };
      };
      onProgress({ step: 'form', text: `Form "${form.name}": control submission` });
      const c = await once(null);
      if (c.missing) { res.control = { verdict: 'blocked', why: `the form is no longer on ${form.page}` }; continue; }
      res.control = verdict('accept', c.o, null);
      if (res.control.verdict !== 'pass') { res.control = { verdict: 'blocked', why: `a fully valid submission did not go through (${res.control.why}) — the other results would mean nothing` }; out.summary.blocked += items.length; continue; }
      for (const it of items) {
        onProgress({ step: 'form', text: `Form "${form.name}": ${it.id}` });
        const r = await once(it.field, it.value, !!it.omit);
        const v = r.missing ? { verdict: 'blocked', why: 'the form disappeared' } : verdict(it.expect, r.o, r.prevented);
        res.items.push({ id: it.id, technique: it.technique, field: it.field, label: it.label, value: it.omit ? '(empty)' : it.value, expect: it.expect, ...v, writes: r.o ? r.o.writes : [], message: r.o ? r.o.message : '' });
        out.summary.items++; out.summary[v.verdict] = (out.summary[v.verdict] || 0) + 1;
      }
    }
    await ctx.close();
  } finally { await browser.close().catch(() => {}); }
  return out;
}

module.exports = { run, verdict, uniqueValue, sameLengthUnique, ERROR_RE, SUCCESS_RE };
