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
const { drawn, settled, watch } = require('./page-settle');
const pace = require('./pace');

const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// Prefiks przebiegu z liter a–p (bez cyfr i bez litery dopełnienia "q"): wartości "q<RUN>qqq…<numer dziesiętny>"
// są unikalne w przebiegu (numer to jedyne cyfry, zawsze na końcu) i rozróżnione między przebiegami: run() losuje nowy,
// bo drugi test w tym samym serwerze liczy od nowa i trafiłby na nazwy pierwszego.
const prefix = () => Array.from({ length: 4 }, () => 'abcdefghijklmnop'[Math.floor(Math.random() * 16)]).join('');
let RUN = prefix();
const ERROR_RE = /\b(error|invalid|(enter|provide|not) an? valid|(not|isn't) valid|must|required|not allowed|too (short|long|big|small|large|many)|at least|at most|between|failed|could not|cannot|can't|wrong|incorrect|taken|already (exists|in use|registered|used)|(does|do) not (match|exist)|(doesn't|don't) match|niepoprawn\w*|nieprawidłow\w*|wymagan\w*|zajęt\w*|już istnieje|za (krótk|dług|du[żz])\w*|błąd|nie można|musi)\b/i;
const SUCCESS_RE = /\b(success\w*|saved|created|thank(s| you)|welcome|done|submitted|zapisano|dziękujemy|utworzono)\b/i;
/** A form that changes the password of the signed-in user: sent, it would lock the test account out. */
const changesPassword = (html) => (html.match(/type=["']?password/gi) || []).length > 1 && /\b(new|old|current|change|confirm new)[\s_-]*(your[\s_-]*)?pass(word|wd)?/i.test(html);
const CAPTCHA_RE = /captcha|cf-turnstile|arkose/i;
/** A form for a name and one password, sent with a button called "Log in". */
const signsIn = (form) => (form.html.match(/type=["']?password/gi) || []).length === 1 && /log ?in|sign ?in|zaloguj/i.test((form.submit && form.submit.text) || '');
const TYPED = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=file])'; // Enter sends a form from these
const MSG_SELECTORS = '[role=alert],[role=status],[aria-live],.error,.err,.errors,.invalid-feedback,.help-block,.alert,.toast,.notification,.message,.msg,.success,.ok';

const PASSWORD = 'Qa-Test-2026!'; // passes the usual rules: length, upper and lower case, digit, special character
/** Poprawna, unikalna wartość pola (n = numer wysłania). */
/** A plain text field that wants an address of a page by its name (type="text" name="url"). */
const wantsUrl = (f) => f.type === 'string' && !f.format && !f.enum && !f.secret && !f.pattern && /(^|[_.[-])(url|website|homepage|web_?site)\]?$/i.test(f.name || '') && (f.maxLength == null || f.maxLength >= 40);
function uniqueValue(f, n) {
  if (wantsUrl(f)) return `https://example.com/q${RUN}${n}`;
  if (f.enum && f.enum.length) return f.enum[0];
  if (f.type === 'boolean') return true;
  if (f.type === 'integer' || f.type === 'number') return tech.validValue(f);
  if (f.format === 'email') return `qa${Date.now().toString(36)}${n}@example.com`;
  if (f.format && f.format !== 'email') return tech.validValue(f);
  if (f.secret) return PASSWORD.slice(0, Math.max(f.minLength || 1, Math.min(f.maxLength == null ? 99 : f.maxLength, 99))).padEnd(f.minLength || 1, 'x');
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
  // An address can sign up once: the example gives way to a new one, a tested length keeps its length.
  if (f.format === 'email' && v === tech.FORMAT_OK.email) return uniqueValue(f, n);
  if (f.format === 'email' && /^[a-z0-9]{3,}@[^@]+$/i.test(v)) { const at = v.indexOf('@'); return (`${n.toString(36)}${RUN}` + v).slice(0, at) + v.slice(at); }
  if (f.enum || f.format || (f.type && f.type !== 'string')) return v; // wartości z listy, e-mail, liczby — bez zmian
  if (typeof v !== 'string' || v.length < 3 || !/^[a-z0-9]+$/i.test(v)) return v;
  if (wantsUrl(f) && v.length > 24) return ('https://e.co/' + `${n.toString(36)}${RUN}` + v).slice(0, v.length); // the length is tested, so it must be an address
  // Zmieniające się znaki na początku (numer, potem przebieg), żeby skrócenie do długości ich nie ucięło.
  return (`${n.toString(36)}${RUN}` + v).slice(0, v.length);
}

async function fill(page, formSel, f, value, omit, folded = new Set()) {
  const loc = page.locator(formSel).locator(tech.fieldSelector(f.name)).first();
  if (!(await loc.count())) return { ok: false, missing: true, why: `field ${f.name} not found` };
  const tag = await loc.evaluate((el) => el.tagName.toLowerCase() + ':' + (el.type || ''));
  // (A closed <details> still gives its content a size; only checkVisibility knows that it is not drawn.)
  // Not on the page now, neither the field nor its label (a folded section, a field of another choice), so nobody can set it here.
  const look = () => loc.evaluate((el) => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && e.checkVisibility(); }; return vis(el) || [...(el.labels || [])].some(vis); }).catch(() => true);
  // The first time it may only be late: looked at again after a moment.
  if (!(await look()) && (folded.has(f.name) || (await page.waitForTimeout(400), !(await look())))) { folded.add(f.name); return { ok: true, hidden: true }; }
  if (tag.startsWith('select')) {
    if (omit) { const has = await loc.evaluate((el) => [...el.options].some((o) => o.value === '')); if (!has) return { ok: false, prevented: true, why: 'the list has no empty choice' }; await loc.selectOption(''); return { ok: true }; }
    try { await loc.selectOption(String(value), { timeout: 2000 }); return { ok: true }; } catch (_) { return { ok: false, prevented: true, why: `"${value}" is not one of the choices` }; }
  }
  if (/checkbox/.test(tag)) {
    const want = !!value && !omit;
    if (await loc.isChecked().catch(() => false) === want) return { ok: true };
    // A drawn checkbox often covers the real one: then its label takes the click, as it does for a user.
    try { await loc.setChecked(want, { timeout: 2000 }); } catch (_) { await loc.evaluate((el) => { const l = el.labels && el.labels[0]; (l || el).click(); }).catch(() => {}); }
    return await loc.isChecked().catch(() => !want) === want ? { ok: true } : { ok: false, prevented: true, why: 'the checkbox does not change' };
  }
  const text = omit || value == null ? '' : String(value);
  try { await loc.fill(text, { timeout: 3000 }); } catch (_) { return { ok: false, prevented: true, why: `the field does not take "${text.slice(0, 30)}"` }; }
  const now = await loc.inputValue();
  if (now !== text) return { ok: true, prevented: true, why: `the field kept "${now.slice(0, 30)}" instead of "${text.slice(0, 30)}"` };
  return { ok: true };
}

/** Fields without a limit in the code are filled too when they are empty: the application may still need them. */
async function fillRest(page, formSel, known, n) {
  const all = page.locator(formSel).locator('input, textarea'), done = [];
  const rest = (await page.locator(formSel).evaluate((form) => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility(); }, groups = new Set(), out = [];
    [...form.querySelectorAll('input, textarea')].forEach((e, i) => {
      const t = (e.type || 'text').toLowerCase();
      if (!vis(e) || e.disabled || e.readOnly) return;
      const raw = { name: e.name, id: e.id, testid: e.getAttribute('data-testid'), aria: e.getAttribute('aria-label'), control: e.getAttribute('formcontrolname') };
      if (t === 'radio') { if (groups.has(e.name) || form.querySelector(`input[type=radio][name="${CSS.escape(e.name)}"]:checked`)) return; groups.add(e.name); out.push({ i, raw, radio: true, name: e.name, value: e.value }); return; }
      if (e.value || !/^(text|tel|number|password|textarea|)$/.test(t)) return;
      out.push({ i, raw, name: '', type: t, mode: e.inputMode || '', hint: [e.name, e.id, e.placeholder, e.getAttribute('aria-label'), e.labels && e.labels[0] && e.labels[0].innerText].join(' ') });
    });
    return out;
  }).catch(() => [])).map((f) => ({ ...f, name: f.radio ? f.name : tech.fieldName(f.raw.name) || tech.fieldId(f.raw.id) || f.raw.control || f.raw.testid || f.raw.aria || f.raw.id || '' })).filter((f) => !known.includes(f.name));
  for (const f of rest) {
    const it = all.nth(f.i);
    if (f.radio) { await it.check({ timeout: 2000 }).catch(() => {}); done.push({ name: f.name, value: f.value, radio: true }); continue; }
    const v = f.type === 'password' ? PASSWORD : f.type === 'number' || /decimal|numeric/.test(f.mode) || /amount|price|quantity|qty|total|kwota|cena|ilo[sś][cć]/i.test(f.hint) ? '10'
      : /e-?mail/i.test(f.hint) ? uniqueValue({ format: 'email' }, n) : /phone|mobile|telefon/i.test(f.hint) || f.type === 'tel' ? '+48600100200' : /zip|postal|kod poczt/i.test(f.hint) ? '00-001' : uniqueValue({ type: 'string' }, n);
    await it.fill(v, { timeout: 2000 }).catch(() => {});
    done.push({ name: f.name, value: v });
  }
  return done.filter((f) => f.name);
}

/** Wynik jednego wysłania: zapisy (status), komunikat, blokada przeglądarki, zmiana adresu. */
/** The lines a user reads on the page, to tell what a submission added. */
const linesOf = (page) => page.evaluate(() => [...new Set((document.body ? document.body.innerText : '').split('\n').map((x) => x.trim()).filter((x) => x && x.length < 200))].slice(0, 3000)).catch(() => []);
async function submitAndObserve(page, form, origin, { opened = page.url(), lines = new Set(), reject = false } = {}) {
  const writes = []; let late = null; // what an answer 429 says about when to come back
  const onRes = (res) => { const r = res.request(); if (!WRITE.has(r.method()) || !res.url().startsWith(origin)) return; if (res.status() === 429) late = res.headers(); writes.push({ method: r.method(), path: new URL(res.url()).pathname, status: res.status(), ...(r.isNavigationRequest() ? { page: true } : {}) }); };
  page.on('response', onRes);
  const before = opened;
  // Many pages check a field a moment after it was left, and nobody clicks faster than that.
  if (reject) await page.waitForTimeout(400);
  const btn = form.submit && form.submit.selector ? page.locator(form.submit.selector).first() : page.locator(`${form.selector} button[type=submit], ${form.selector} input[type=submit], ${form.selector} button:not([type])`).first();
  // Many frameworks keep the button off until every field is right: nobody can send this, and a click would only wait.
  let disabled = false;
  if (await btn.count()) for (let i = 0; i < 10; i++) { disabled = await btn.isDisabled().catch(() => false); if (!disabled) break; await page.waitForTimeout(100); }
  if (disabled) { /* nothing to click */ } else if (await btn.count()) await btn.click({ timeout: 4000 }).catch(() => {}); else await page.locator(form.selector).locator(TYPED).locator('visible=true').last().press('Enter', { timeout: 4000 }).catch(() => {});
  await settled(page, 8000);
  page.off('response', onRes);
  const state = await page.evaluate(({ sel, ms }) => {
    const f = document.querySelector(sel);
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && el.checkVisibility(); };
    const msgs = [...document.querySelectorAll(ms)].filter(vis).map((e) => e.innerText.trim()).filter(Boolean);
    const invalid = f ? [...f.querySelectorAll('input,select,textarea')].filter((e) => !e.checkValidity()).map((e) => ({ name: e.name, message: e.validationMessage })) : [];
    return { msgs: [...new Set(msgs)].slice(0, 5), invalid, novalidate: f ? f.noValidate : false, present: !!f };
  }, { sel: form.selector, ms: MSG_SELECTORS }).catch(() => ({ msgs: [], invalid: [], novalidate: false, present: false }));
  // An error can stand anywhere, in an element no list of class names knows: what is new on the page and reads like one.
  const fresh = (await linesOf(page)).filter((l) => !lines.has(l));
  if (!state.msgs.some((m) => ERROR_RE.test(m))) state.msgs.push(...fresh.filter((l) => ERROR_RE.test(l)).slice(0, 2));
  const message = state.msgs.join(' | ');
  return {
    writes, late, message, disabled, url: page.url(), navigated: page.url() !== before,
    // Przeglądarka sama zablokowała wysłanie: brak zapisu, pole nieważne, a formularz bez novalidate.
    browserBlocked: !writes.length && !state.novalidate && state.invalid.length > 0,
    invalid: state.invalid, stayed: state.present && writes.some((w) => w.page),
    error: ERROR_RE.test(message), success: SUCCESS_RE.test(message) && !ERROR_RE.test(message), thanks: fresh.some((l) => SUCCESS_RE.test(l)),
  };
}

/**
 * The answer that refused the form. What a page does after a saved form is another matter: the account was created, and
 * the sign-in that follows waits until the address is confirmed.
 */
function refusal(o) {
  const saved = !o.error && (o.success || o.thanks || o.navigated) ? o.writes.findIndex((w) => w.status >= 200 && w.status < 300) : -1;
  return o.writes.find((w, i) => w.status >= 400 && w.status < 500 && (saved < 0 || i < saved));
}
const LIMIT = 'the application limits how often this form can be sent (HTTP 429); raise the limit on the test environment to test it';

function verdict(expect, o, prevented) {
  // A classic application answers a form with a redirect: to another page when it saved, back to the form with a message when not.
  const w2 = o.writes.some((w) => w.status >= 200 && w.status < 300 && !(w.page && (o.error || o.stayed))) || (o.navigated && !o.error && o.writes.some((w) => w.status >= 300 && w.status < 400));
  const w4 = refusal(o);
  const w5 = o.writes.find((w) => w.status >= 500);
  if (w5) return { verdict: 'fail', why: `the server failed: ${w5.method} ${w5.path} → ${w5.status}` };
  if (w4 && w4.status === 429) return { verdict: 'blocked', why: LIMIT };
  if (expect === 'reject') {
    // Pole nie przyjęło wartości (lista bez takiej pozycji, maxlength, pole liczbowe) — interfejs ją odrzucił; to,
    // co poszło dalej, zawierało już poprawną wartość, więc zapis tutaj nie jest defektem.
    if (prevented) return { verdict: 'pass', why: `the field does not accept it: ${prevented}` };
    if (w2) return { verdict: 'fail', why: `the form saved a value it must refuse (${o.writes.map((w) => `${w.method} ${w.path} → ${w.status}`).join(', ')})${o.message ? `; the page says "${o.message.slice(0, 80)}"` : ''}` };
    if (w4 && !o.error) return { verdict: 'fail', why: `the server refused it (${w4.method} ${w4.path} → ${w4.status}) but the page ${o.success ? `says "${o.message.slice(0, 80)}"` : 'shows no error'}` };
    if (o.disabled) return { verdict: 'pass', why: `the button stays off${o.error ? `: "${o.message.slice(0, 80)}"` : ''}` };
    if (o.browserBlocked) return { verdict: 'pass', why: `the browser blocked sending: ${o.invalid.map((x) => x.message).filter(Boolean)[0] || 'invalid field'}` };
    if (o.error) return { verdict: 'pass', why: `refused with "${o.message.slice(0, 80)}"` };
    if (o.success) return { verdict: 'fail', why: `nothing was sent, but the page says "${o.message.slice(0, 80)}"` };
    return { verdict: 'pass', why: 'nothing was saved; the page showed no message (worth a usability note)', note: 'no-message' };
  }
  if (prevented) return { verdict: 'fail', why: `a valid value could not be entered: ${prevented}` };
  if (w4) return { verdict: 'fail', why: `a valid value was refused by the server: ${w4.method} ${w4.path} → ${w4.status}${o.message ? ` ("${o.message.slice(0, 80)}")` : ''}` };
  if (o.disabled) return { verdict: 'fail', why: `the button to send stays off with a valid value${o.error ? ` ("${o.message.slice(0, 80)}")` : ''}` };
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
  let n = 0, waits = (_s) => {};
  RUN = prefix();
  // In steps, so that a test stopped by a person does not wait to the end.
  const limited = pace.create({ wait: async (ms) => { waits(Math.round(ms / 1000)); for (let left = ms; left > 0; left -= 1000) { await new Promise((k) => setTimeout(k, Math.min(left, 1000))); onProgress({ step: 'wait' }); } } });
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
    await require('./ui-session').seed(page, storageState);
    watch(page);
    page.on('dialog', (d) => (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => {})); // "leave without saving?": yes, or the next page never opens
    for (const form of forms) {
      const fields = tech.formFields(form.html);
      const urls = new Set(fields.filter(wantsUrl).map((f) => f.name));
      // A short text is no address: refused for that, it says nothing about the length.
      const items = tech.formItems(form.name, form.html, { bva }).filter((i) => !(urls.has(i.field) && i.expect === 'accept' && String(i.value).length <= 24)).slice(0, maxItemsPerForm);
      const res = { name: form.name, page: form.page, fields: fields.map((f) => f.name), control: null, items: [], rest: [] };
      out.forms.push(res);
      if (storageState && changesPassword(form.html)) { res.control = { verdict: 'skip', why: 'it changes the password of the test account, which the other tests need' }; continue; }
      if (!fields.length) { res.control = { verdict: 'skip', why: 'no field with a constraint' }; continue; }
      try {
      const folded = new Set();
      const once = async (target, value, omit, reject) => {
        n++;
        const open = () => page.goto(form.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        // The last answer may still be moving the page on by itself: then it is opened once more.
        await open().catch(async (e) => { if (!/interrupted by another navigation|ERR_ABORTED/.test(e.message)) throw e; await settled(page, 3000); await open(); });
        await settled(page, 5000);
        if (!(await page.locator(form.selector).count())) await drawn(page);
        if (!(await page.locator(form.selector).count())) return { prevented: null, o: null, missing: true };
        const opened = page.url(); // a list that sends the form by itself moves the page on before the button is clicked
        const lines = new Set(await linesOf(page)); // before the fields are filled: a message can come while they are
        let prevented = null, lost = '';
        const same = fields.find((f) => f.name === target && f.secret); // "repeat the password" gets the same value
        for (const f of fields) {
          const isTarget = target && (f.name === target || (same && f.secret));
          const r = await fill(page, form.selector, f, isTarget ? sameLengthUnique(value, n, f) : uniqueValue(f, n), isTarget && omit, folded);
          if (r.missing) lost = r.why;
          if (r.hidden && isTarget) lost = 'this field shows only after another choice';
          if (isTarget && (r.prevented || !r.ok)) prevented = r.why;
        }
        if (folded.size) res.folded = [...folded]; // nobody sees them here, so the exported tests leave them alone too
        if (lost) return { prevented: null, o: null, missing: true, why: lost };
        res.rest = await fillRest(page, form.selector, fields.map((f) => f.name), n);
        return { prevented, o: await submitAndObserve(page, form, origin, { opened, lines, reject }) };
      };
      // A submission refused for its pace changed nothing: it waits as long as the application asks and goes again.
      const paced = async (...a) => (await limited.send(async () => { const r = await once(...a), no = r.o && refusal(r.o); return { r, status: no ? no.status : 200, headers: { get: (k) => (r.o && r.o.late && r.o.late[k]) || null } }; })).res.r;
      waits = (s) => onProgress({ step: 'form', text: `Form "${form.name}": the application limits how often it can be sent (HTTP 429), waiting ${s} s` });
      onProgress({ step: 'form', text: `Form "${form.name}": control submission` });
      const c = await paced(null);
      if (c.missing) { res.control = { verdict: 'blocked', why: c.why || `the form is no longer on ${form.page}` }; continue; }
      res.control = verdict('accept', c.o, null);
      if (res.control.verdict !== 'pass' && CAPTCHA_RE.test(form.html)) { res.control = { verdict: 'blocked', why: 'this form asks for a CAPTCHA, which is there to stop automatic tests. Turn it off on the test environment to test the form.' }; out.summary.blocked += items.length; continue; }
      if (res.control.verdict !== 'pass') { res.control = { verdict: 'blocked', why: res.control.why === LIMIT ? LIMIT : signsIn(form) ? `a sign-in form takes only a real account, so its other values cannot be tested this way (${res.control.why})` : `a fully valid submission did not go through (${res.control.why}) — the other results would mean nothing` }; out.summary.blocked += items.length; continue; }
      for (const it of items) {
        onProgress({ step: 'form', text: `Form "${form.name}": ${it.id}` });
        const r = await paced(it.field, it.value, !!it.omit, it.expect === 'reject');
        const v = r.missing ? { verdict: 'blocked', why: r.why || 'the form disappeared' } : verdict(it.expect, r.o, r.prevented);
        res.items.push({ id: it.id, technique: it.technique, field: it.field, label: it.label, value: it.omit ? '(empty)' : it.value, expect: it.expect, ...v, writes: r.o ? r.o.writes : [], message: r.o ? r.o.message : '' });
        out.summary.items++; out.summary[v.verdict] = (out.summary[v.verdict] || 0) + 1;
      }
      } catch (e) {
        // One form that cannot be used is a result of that form, never the end of the whole test.
        if (page.isClosed() || /cancelled/.test(e.message)) throw e;
        res.control = res.items.length ? res.control : { verdict: 'blocked', why: `the form could not be used: ${String(e.message).split('\n')[0].slice(0, 160)}` };
        if (!res.items.length) out.summary.blocked += items.length;
      }
    }
    await ctx.close();
  } finally { await browser.close().catch(() => {}); }
  return out;
}

module.exports = { changesPassword, run, verdict, uniqueValue, sameLengthUnique, wantsUrl, ERROR_RE, MSG_SELECTORS, SUCCESS_RE, TYPED };
