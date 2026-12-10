// @ts-check
// Scenariusze dla agenta UI Tests podpowiedziane z wyniku Quick test — bez modelu, z tego, co eksplorator naprawdę
// zobaczył. Jeden ciąg: adres → zwiedzanie → podpowiedziane scenariusze → jeden klik i agent UI je wykonuje (z
// odtworzeniem krok po kroku i, po zaliczeniu, testem Playwright).
// Rodzaje: menu (każda strona się otwiera), formularz (poprawne wysłanie + granice, które pękły), lista → szczegóły,
// potwierdzenie defektu (agent sprawdza go niezależnie i daje dowód). Każdy cel to zwykłe zdania, do edycji.
const tech = require('./test-techniques');

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const h1 = (p) => (p && (p.headings || []).find((h) => h.level === 1) || (p && p.headings && p.headings[0]) || {}).text || '';

function fieldPhrase(f) {
  if (f.enum && f.enum.length) return `${f.name}: ${f.enum[0]}`;
  if (f.type === 'boolean') return `${f.name}: checked`;
  if (f.type === 'integer' || f.type === 'number') { const v = tech.validValue(f); return `${f.name}: ${v}`; }
  if (f.format === 'email') return `${f.name}: a new e-mail address`;
  return `${f.name}: a valid value${f.maxLength ? ` (up to ${f.maxLength} characters)` : ''}`;
}

/** @returns {Array<{id, kind, title, goal, url}>} najwyżej `max` scenariuszy, najważniejsze najpierw. */
function scenarios(job, { max = 8 } = {}) {
  const map = job && job.map;
  if (!map || !(map.pages || []).length) return [];
  const origin = map.origin;
  const out = [];
  const add = (s) => { if (s.goal.length >= 10 && !out.some((x) => x.goal === s.goal)) out.push({ id: `S${out.length + 1}`, ...s }); };
  const pageBy = (route) => map.pages.find((p) => p.route === route);
  const urlOf = (route) => { const p = pageBy(route); return p ? p.url : origin + route; };

  // 1. Defekty Critical/Major (poza formularzami — te mają własny scenariusz): agent potwierdza je niezależnie.
  for (const f of (job.findings || []).filter((x) => (x.severity === 'Critical' || x.severity === 'Major') && ['js-error', 'server-error', 'broken-link'].includes(x.kind))) {
    if (f.kind === 'broken-link') {
      const m = f.title.match(/Link "([^"]+)" on (\S+) leads to (\d+)/);
      if (m) add({ kind: 'defect', title: `Confirm: link "${m[1]}" is broken`, url: urlOf(m[2]), goal: `Open ${m[2]} and click the link "${m[1]}". The page it opens must load its content, not an error page (Flawtrace saw ${m[3]}).` });
      continue;
    }
    const route = f.kind === 'server-error' ? ((f.detail || '').match(/Called by (\S+?)[,;]/) || [])[1] : f.where;
    if (!route || !pageBy(route.split(',')[0])) continue;
    const r = route.split(',')[0];
    const p = pageBy(r);
    const saw = f.kind === 'server-error' ? f.title : (f.detail || f.title);
    add({ kind: 'defect', title: `Confirm: ${clip(f.title, 70)}`, url: p.url, goal: `Open ${r}${h1(p) ? ` (the "${h1(p)}" page)` : ''}. The page must show its content with no error message and nothing left loading. Flawtrace saw: ${clip(saw, 160)}.` });
  }

  // 2. Formularze: poprawne wysłanie i — gdy test formularza coś znalazł — wartości, które pękły.
  const res = (job.forms && job.forms.forms) || [];
  for (const fm of map.forms || []) {
    const fields = tech.formFields(fm.html || '');
    if (!fields.length) continue;
    const r = res.find((x) => x.name === fm.name);
    const broke = r ? r.items.filter((x) => x.verdict === 'fail').slice(0, 3) : [];
    const valid = `Open ${fm.page}. Fill the form with valid data (${fields.slice(0, 6).map(fieldPhrase).join('; ')}) and press "${(fm.submit && fm.submit.text) || 'Submit'}". The page must confirm it was saved and show no error.`;
    const extra = broke.map((it) => it.expect === 'reject'
      ? ` Then fill it again with ${it.field} = ${it.value === '(empty)' ? 'empty' : JSON.stringify(it.value)} (everything else valid) and submit: the form must refuse it with a message, and nothing may be saved.`
      : ` Then fill it again with ${it.field} = ${JSON.stringify(it.value)} (everything else valid) and submit: it must be accepted.`).join('');
    add({ kind: 'form', title: `Form "${fm.name}"${broke.length ? ` — valid data and ${broke.length} broken limit(s)` : ' — valid submission'}`, url: fm.url, goal: valid + extra });
  }

  // 3. Lista → szczegóły: trasa z {id} i strona-rodzic (/products → /products/{id}).
  const seenDetail = new Set();
  for (const p of map.pages.filter((x) => /\{id\}/.test(x.route))) {
    const parent = pageBy(p.route.replace(/\/\{id\}.*$/, '')) || null;
    if (!parent || seenDetail.has(p.route)) continue; // /products/1 i /products/2 to ta sama strona
    seenDetail.add(p.route);
    add({ kind: 'detail', title: `Open an item from ${parent.route}`, url: parent.url, goal: `Open ${parent.route}${h1(parent) ? ` ("${h1(parent)}")` : ''}, open the first item of the list and check that its page shows the item's details (its name${h1(p) ? `, like "${h1(p)}"` : ''}) with no error. Go back: the list must still be there.` });
  }

  // 4. Menu: każda zwiedzona strona otwiera się z nawigacji i pokazuje swój nagłówek.
  const nav = map.pages.filter((p) => p.status && p.status < 400 && !/\{id\}/.test(p.route) && h1(p)).slice(0, 6);
  if (nav.length >= 2) {
    add({ kind: 'navigation', title: 'Every page opens from the menu', url: nav[0].url, goal: `Open the start page and use the application's menu or links to reach each of these pages: ${nav.map((p) => `${p.route} (heading "${clip(h1(p), 40)}")`).join(', ')}. Each must show its heading and no error message.` });
  }
  return out.slice(0, max).map((s, i) => ({ ...s, id: `S${i + 1}` }));
}

module.exports = { scenarios };
