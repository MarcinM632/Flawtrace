// Eksport wyniku "Quick test" jako testy Playwright (TypeScript) do repozytorium zespołu i jego CI:
// - każda odwiedzona strona: ładuje się bez błędu HTTP i bez nieobsłużonego wyjątku JS, nagłówek widoczny;
// - każdy przetestowany element formularza: to samo wypełnienie i wysłanie, ocenione tak samo jak w aplikacji
//   (lib/form-runner.js, verdict). Przypadki, które wykryły defekt, opisują POPRAWNE zachowanie — padają, dopóki defekt
//   jest, i pilnują go po poprawce (regresja).
// Skan zalogowany: testy też się logują, raz na proces (E2E_USERNAME, E2E_PASSWORD), i pilnują, że widzą stronę, a nie
// formularz logowania. Teksty w polach są inne przy każdym uruchomieniu, adres z BASE_URL.
const { ERROR_RE, MSG_SELECTORS, SUCCESS_RE, TYPED, uniqueValue, wantsUrl } = require('./form-runner');
const { SIGN_IN, USER_FIELD } = require('./explorer');
const tech = require('./test-techniques');
const q = (s) => JSON.stringify(String(s == null ? '' : s));

const address = (u) => { const x = new URL(u); return x.pathname + x.search + x.hash; };
const hasPassword = (html) => /type=["']?password/i.test(html || '');
/** A heading as the test looks for it: numbers in it change with the data. */
const heading = (t) => (/\d/.test(t) ? `/${t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/\d+/g, '\\d+')}/` : q(t));

/** The value of a field as code: fixed, or a text of the same length that differs in every run ("already taken"). */
function value(f, item) {
  const v = String(item ? item.value : uniqueValue(f, 1)), at = v.indexOf('@');
  if (f.format === 'email' && /^[a-z0-9]+@[^@]+$/i.test(v)) return `text(${v === tech.FORMAT_OK.email ? 11 : at}) + ${q(v.slice(at))}`;
  if (wantsUrl(f) && v.length > 24) return `('https://e.co/' + text(${v.length})).slice(0, ${v.length})`;
  const plain = !f.secret && !f.enum && !f.format && (!f.type || f.type === 'string');
  return plain && v.length >= 3 && /^[a-z0-9]+$/i.test(v) ? `text(${v.length})` : q(v);
}
function fill(f, item) {
  const at = `field(form, ${q(f.name)})`, empty = !!item && item.value === '(empty)';
  if (f.type === 'boolean') return `await ${at}.setChecked(${!empty && (item ? !!item.value : true)});`;
  if (f.enum) return `await ${at}.selectOption(${empty ? "''" : value(f, item)});`;
  if (empty) return `await ${at}.fill('');`;
  if (!item || item.expect !== 'accept') return `await ${at}.fill(${value(f, item)});`;
  return `const value = ${value(f, item)};\n    await ${at}.fill(value);\n    await expect(${at}, 'the field takes the value').toHaveValue(value);`;
}

/** The sign-in, as the scan did it: { at, nameFirst, elsewhere } of map.login. */
const signIn = (login, start) => `
// The Quick test was signed in, so these tests sign in too: once in each worker, as E2E_USERNAME with E2E_PASSWORD.
// The session waits next to the results (.auth), a folder Playwright empties before every run.
type Session = { state: Awaited<ReturnType<BrowserContext['storageState']>>; tab: [string, string][] };

async function signIn(page: Page) {
  const username = process.env.E2E_USERNAME, password = process.env.E2E_PASSWORD;
  if (!username || !password) throw new Error('Set E2E_USERNAME and E2E_PASSWORD, the account these tests sign in with.');
  const first = (box: Locator, css: string) => box.locator(css).locator('visible=true').first();
  const formOf = async (input: Locator) => { const form = input.locator('xpath=ancestor::form[1]'); return (await form.count()) ? form : page.locator('body'); };
  const send = async (input: Locator) => {
    const button = first(await formOf(input), 'button[type=submit], input[type=submit], button:not([type])');
    if (await button.count()) await button.click(); else await ${login.button ? `(await formOf(input)).getByRole('button', { name: ${q(login.button)} }).locator('visible=true').last().click()` : "input.press('Enter')"};
  };
  const NAME = ${q(USER_FIELD)};
  const secret = first(page.locator('body'), 'input[type=password]');${login.nameFirst ? `
  const name = first(page.locator('body'), NAME);` : ''}
  await page.goto(BASE + ${q(login.at || address(start))});
  // The form may wait behind a link or a button of the page.
  await ${login.nameFirst ? 'name' : 'secret'}.waitFor({ timeout: 5000 }).catch(() => page.locator('a, button, [role=menuitem]').filter({ hasText: ${SIGN_IN} }).locator('visible=true').first().click());
${login.nameFirst ? `  await name.fill(username);
  await send(name);
  await secret.fill(password);` : `  await secret.waitFor();
  const name = first(await formOf(secret), NAME);
  if (await name.count()) await name.fill(username);
  await secret.fill(password);`}
  await send(secret);${login.elsewhere ? `
  await page.waitForURL((u) => u.hostname === new URL(BASE).hostname);` : ''}
  await expect(secret, 'the application took the name and the password').toBeHidden({ timeout: 15000 });
  await quiet(page);
  await expect(secret, 'the application took the name and the password').toBeHidden();
}

const test = base.extend<{}, { session: Session }>({
  session: [async ({ browser }, use) => {
    const file = path.join(base.info().project.outputDir, '.auth', \`\${base.info().parallelIndex}.json\`);
    if (!fs.existsSync(file)) {
      const page = await browser.newPage({ storageState: undefined });
      await signIn(page);
      const session: Session = { state: await page.context().storageState({ indexedDB: true }), tab: await page.evaluate(() => Object.entries(sessionStorage)) };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(session), { mode: 0o600 });
      await page.close();
    }
    await use(JSON.parse(fs.readFileSync(file, 'utf8')));
  }, { scope: 'worker' }],
  storageState: ({ session }, use) => use(session.state),
  page: async ({ page, session }, use) => {
    await page.addInitScript((tab) => { for (const [k, v] of tab) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v); }, session.tab);
    await use(page);
  },
});
`;

const OPENS = (login, own) => `
/** Opens a page as a user does: no HTTP error, no uncaught JavaScript error, and its heading shows. */
async function opens(page: Page, path: string, heading?: string | RegExp${own ? ', { password = false } = {}' : ''}) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const res = await page.goto(BASE + path);
  expect(res?.status() ?? 200, 'the HTTP status').toBeLessThan(400);
  await quiet(page);
${login ? `  // An application that lost the session asks to sign in at every address.
${login.elsewhere ? `  expect(new URL(page.url()).hostname, 'the page itself, not the sign-in').toBe(new URL(BASE).hostname);\n` : ''}  ${own ? 'if (!password) ' : ''}await expect(page.locator('input[type=password]').locator('visible=true'), 'the page itself, not the sign-in form').toHaveCount(0);
` : ''}  if (heading) await expect(page.locator('h1').locator('visible=true'), 'the main heading').toContainText([heading], { useInnerText: true, ignoreCase: true });
  expect(errors, 'uncaught JavaScript errors').toEqual([]);
}
`;

const FORMS = `
/** A text of this length that differs in every run: a name must not be "already taken". */
const text = (length: number) => Array.from({ length }, (_, i) => (i && i === length - 1 ? '0123456789' : 'abcdefghijklmnopqrstuvwxyz')).map((set) => set[Math.floor(Math.random() * set.length)]).join('');

const field = (form: Locator, name: string) => form.locator([...['name', 'id', 'formcontrolname', 'data-testid', 'aria-label'].map((a) => \`[\${a}=\${JSON.stringify(name)}]\`), \`[name^="ng.form"][name$=\${JSON.stringify('.' + name)}]\`].join(', ')).first();

const MESSAGES = ${q(MSG_SELECTORS)};
const ERROR = ${ERROR_RE};
const SUCCESS = ${SUCCESS_RE};

const lines = async (page: Page) => (await page.locator('body').innerText()).split('\\n').map((x) => x.trim()).filter(Boolean);
let before = new Set<string>(); // what the page showed before the form was filled
async function openForm(page: Page, path: string, selector: string) {
  await page.goto(BASE + path);
  await quiet(page);
  const form = page.locator(selector);
  await form.waitFor();
  before = new Set(await lines(page));
  return form;
}

/** Sends the form and says what came of it: what the server answered and what the page shows. */
async function send(page: Page, form: Locator, button: string) {
  const answers: { status: number; page: boolean }[] = [], open = new Set<Request>(), opened = page.url();
  const writes = (r: Request) => r.method() !== 'GET' && r.url().startsWith(BASE);
  page.on('request', (r) => { if (writes(r)) open.add(r); });
  page.on('requestfailed', (r) => { open.delete(r); });
  page.on('response', (r) => { if (writes(r.request()) && open.delete(r.request())) answers.push({ status: r.status(), page: r.request().isNavigationRequest() }); });
  const sends = page.locator(button).first(), none = !(await sends.count()), off = !none && await sends.isDisabled();
  if (none) await form.locator(${q(TYPED)}).locator('visible=true').last().press('Enter');
  else if (!off) await sends.click();
  // A script may send it a moment after the click, and show the answer a moment after it came.
  await page.waitForTimeout(500);
  await expect.poll(() => open.size, { message: 'the server answers the form', timeout: 15000 }).toBe(0);
  await quiet(page);
  await page.waitForTimeout(300);
  const said = (await page.locator(MESSAGES).locator('visible=true').allInnerTexts()).join('\\n');
  const fresh = (await lines(page)).filter((x) => !before.has(x)), error = ERROR.test(said) || fresh.some((x) => ERROR.test(x));
  const moved = page.url() !== opened, there = (await form.count()) > 0, came = (from: number) => answers.filter((a) => a.status >= from && a.status < from + 100);
  // What the page does after a saved form is another matter: a new account waits for its confirmation before it can sign in.
  const success = SUCCESS.test(said) && !error, first = !error && (success || moved || fresh.some((x) => SUCCESS.test(x))) ? answers.findIndex((a) => a.status >= 200 && a.status < 300) : -1;
  const refused = (first < 0 ? answers : answers.slice(0, first)).find((a) => a.status >= 400 && a.status < 500);
  test.skip(refused?.status === 429, 'The application limits how often this form can be sent (HTTP 429), so the answer says nothing about the value. Raise the limit on the test environment.');
  return {
    error, moved, success, broken: answers.map((a) => a.status).filter((s) => s >= 500), refused: !!refused,
    // A classic application answers with a page: another one when it saved, the form again when it did not.
    saved: came(200).some((a) => !a.page || (!error && !there)) || (moved && !error && came(300).length > 0),
  };
}
async function refuses(page: Page, form: Locator, button: string, message?: string) {
  await page.waitForTimeout(400); // many pages check a field a moment after it was left, and nobody clicks faster than that
  const r = await send(page, form, button);
  expect(r.broken, 'server errors').toEqual([]);
  expect(r.saved, 'a value that must be refused was saved').toBe(false);
  expect(r.success, 'nothing was saved, but the page claims success').toBe(false);
  if (r.refused) expect(r.error, 'the server refused the value, and the page says so').toBe(true);
  if (message) await expect(page.getByText(message).first()).toBeVisible();
}
async function accepts(page: Page, form: Locator, button: string) {
  const sends = page.locator(button).first();
  if (await sends.count()) await expect(sends, 'the button to send works with a valid value').toBeEnabled();
  const r = await send(page, form, button);
  expect(r.broken, 'server errors').toEqual([]);
  expect(r.refused, 'the server refused a valid value').toBe(false);
  expect(r.saved || r.success || (r.moved && !r.error), 'the form with a valid value went through').toBe(true);
}
`;

function formTests(fr, form) {
  const out = [], fields = tech.formFields(form.html), path = address(form.url), folded = fr.folded || [];
  const items = fr.items.filter((x) => (x.verdict === 'pass' || x.verdict === 'fail') && fields.some((f) => f.name === x.field));
  if (!items.length) return [];
  const button = (form.submit && form.submit.selector) || ['button[type=submit]', 'input[type=submit]', 'button:not([type])'].map((b) => `${form.selector} ${b}`).join(', ');
  out.push(`test.describe(${q(`Form "${fr.name}" on ${fr.page}`)}, () => {`, `  const FORM = ${q(form.selector)}, SEND = ${q(button)};`);
  for (const it of items) {
    const f = fields.find((x) => x.name === it.field), empty = it.value === '(empty)', reject = it.expect === 'reject';
    const name = `${it.field} = ${empty ? 'empty' : JSON.stringify(it.value).slice(0, 30)} is ${reject ? 'refused' : 'accepted'}${it.verdict === 'fail' ? ' (defect found by Flawtrace)' : ''}`;
    out.push(`  test(${q(name)}, async ({ page }) => {`, `    // ${it.id}: ${String(it.why || '').replace(/\s+/g, ' ').slice(0, 160)}`, `    const form = await openForm(page, ${q(path)}, FORM);`);
    // Pole w ogóle nie przyjmuje tej wartości (lista bez takiej pozycji, maxlength, pole liczbowe): test sprawdza
    // właśnie to, zamiast wysyłać formularz z wartością, której nie da się wpisać.
    if (it.verdict === 'pass' && reject && /does not accept it/.test(it.why || '')) {
      const at = `field(form, ${q(f.name)})`, v = q(empty ? '' : it.value);
      if (f.enum) out.push(`    await expect(${at}).toBeVisible();`, `    await expect(${at}.locator(${q(`option[value=${v}]`)}), 'the list does not offer it').toHaveCount(0);`);
      else out.push(`    await ${at}.fill(${v}).catch(() => {});`, `    await expect(${at}, 'the field does not take it').not.toHaveValue(${v});`);
      out.push(`  });`);
      continue;
    }
    const twin = f.secret ? fields.filter((x) => x.secret) : []; // "repeat the password" gets the same value
    for (const ff of fields) if (!folded.includes(ff.name)) out.push('    ' + (ff === f ? fill(ff, it) : fill(ff, twin.includes(ff) ? { ...it, expect: '' } : null)));
    for (const r of fr.rest || []) out.push(r.radio ? `    await form.locator(${q(`input[type=radio][name="${r.name}"][value="${r.value}"]`)}).first().check();` : `    await field(form, ${q(r.name)}).fill(${q(r.value)});`);
    const says = it.verdict === 'pass' && it.message && ERROR_RE.test(it.message) ? it.message.split(' | ')[0] : '';
    out.push(`    await ${reject ? 'refuses' : 'accepts'}(page, form, SEND${reject && says ? `, ${q(says)}` : ''});`, `  });`);
  }
  out.push(`});`, '');
  return out;
}

function spec(job) {
  const map = job.map || { pages: [], forms: [] }, origin = map.origin || job.origin;
  const login = map.login && map.login.ok ? map.login : null;
  const withPassword = new Set([...(map.forms || []), ...(map.looseFields || [])].filter((f) => hasPassword(f.html)).map((f) => f.page));
  const pages = (map.pages || []).filter((p) => p.status && p.status < 400);
  const forms = ((job.forms && job.forms.forms) || []).flatMap((fr) => { const form = (map.forms || []).find((f) => f.name === fr.name); return form ? formTests(fr, form) : []; });
  const own = !!login && pages.some((p) => withPassword.has(p.route));
  const out = [`// Generated by Flawtrace Quick test from ${job.url} (${job.createdAt}).`, `// Run: BASE_URL=${origin}${login ? ' E2E_USERNAME=... E2E_PASSWORD=...' : ''} npx playwright test`];
  if (forms.length) out.push('// The form tests send data: run them on a test environment.');
  out.push(`import { ${login ? 'test as base' : 'test'}, expect } from '@playwright/test';`);
  const types = [...(login ? ['BrowserContext'] : []), ...(login || forms.length ? ['Locator'] : []), 'Page', ...(forms.length ? ['Request'] : [])];
  out.push(`import type { ${types.join(', ')} } from '@playwright/test';`);
  if (login) out.push(`import fs from 'fs';`, `import path from 'path';`);
  out.push('', `const BASE = (process.env.BASE_URL || ${q(origin)}).replace(/\\/+$/, '');`, '');
  out.push(`/** Waits until the page has loaded its data; 5 s at most, for a page that never stops asking. */`, `const quiet = (page: Page) => page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});`);
  out.push((login ? signIn(login, map.start || job.url) : '') + OPENS(login, own) + (forms.length ? FORMS : ''));
  out.push(`test.describe('Pages load without errors', () => {`);
  for (const p of pages) {
    const path = address(p.url), h = (p.headings || []).find((x) => x.level === 1 && !x.user && !x.named), password = own && withPassword.has(p.route);
    out.push(`  test(${q(`page ${path}`)}, ({ page }) => opens(page, ${q(path)}${h ? `, ${heading(h.text)}` : password ? ', undefined' : ''}${password ? ', { password: true }' : ''}));`);
  }
  out.push(`});`, '', ...forms);
  return out.join('\n');
}

module.exports = { spec };
