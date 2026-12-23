// Z mapy aplikacji (lib/explorer.js) to, czego potrzebują istniejące silniki, gdy NIE MA źródeł:
// - specyfikacja OpenAPI z obserwowanego ruchu (ścieżki, metody, statusy, kształty JSON) → katalog specyfikacji,
//   więc silnik technik, wykonawca, Test design i narzędzia sources działają bez wgranej specyfikacji;
// - dokument bazy wiedzy serwisu (adapter "web") w tym samym kanonicznym kształcie co z Jiry, Confluence czy repo;
// - modele formularzy ({kind:'form'}) dla silnika technik ISTQB.
// Wszystko oznaczone jako zaobserwowane: to, czego aplikacja nie pokazała, nie jest dopisywane ani zgadywane.
const fs = require('fs');
const path = require('path');
const { emptyDoc } = require('./knowledge-base');

const clip = (s, n = 200) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const hostSlug = (origin) => { try { return new URL(origin).host.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase(); } catch (_) { return 'app'; } };
/** Kształt z eksploratora → schemat JSON (bez przykładów dłuższych niż krótka wartość). */
function schemaOf(sh) {
  if (!sh || typeof sh !== 'object') return {};
  if (sh.type === 'object') return { type: 'object', properties: Object.fromEntries(Object.entries(sh.properties || {}).map(([k, v]) => [k, schemaOf(v)])) };
  if (sh.type === 'array') return { type: 'array', items: schemaOf(sh.items) };
  if (sh.type === 'null') return { nullable: true };
  return { type: sh.type, ...(sh.example !== undefined ? { example: sh.example } : {}) };
}

/** OpenAPI 3 z obserwowanych wywołań. Każda operacja ma x-observed (ile razy, z których stron, jakie statusy). */
function toOpenApi(map) {
  const paths = {};
  // One specification is one server: the one most of the API answers from (the site, or its api. host).
  const hosts = {}; for (const a of map.api || []) { const o = a.origin || map.origin; hosts[o] = (hosts[o] || 0) + 1; }
  const server = Object.keys(hosts).sort((a, b) => hosts[b] - hosts[a])[0] || map.origin;
  for (const a of (map.api || []).filter((x) => (x.origin || map.origin) === server)) {
    const p = a.path;
    const item = paths[p] || (paths[p] = {});
    const params = [...p.matchAll(/\{(\w+)\}/g)].map((m, i) => ({ name: i ? `${m[1]}${i + 1}` : m[1], in: 'path', required: true, schema: { type: 'string' } }));
    // Każdy {id} musi mieć unikalną nazwę w ścieżce OpenAPI.
    let n = 0;
    const pathKey = p.replace(/\{id\}/g, () => (n++ ? `{id${n}}` : '{id}'));
    if (pathKey !== p) { delete paths[p]; paths[pathKey] = item; }
    const op = {
      operationId: `${a.method.toLowerCase()}_${pathKey.replace(/[{}]/g, '').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '')}`,
      summary: `Observed: ${a.method} ${pathKey}`,
      parameters: [...params, ...(a.query || []).map((q) => ({ name: q, in: 'query', required: false, schema: { type: 'string' } }))],
      responses: Object.fromEntries(Object.keys(a.statuses || {}).map((s) => [s, { description: `seen ${a.statuses[s]}×`, ...(a.response && String(a.response.status) === s ? { content: { 'application/json': { schema: schemaOf(a.response.schema) } } } : {}) }])),
      'x-observed': { calls: a.calls, pages: a.pages, statuses: a.statuses },
    };
    if (a.request) op.requestBody = { content: { 'application/json': { schema: schemaOf(a.request) } } };
    if (!Object.keys(op.responses).length) op.responses = { default: { description: 'not answered (blocked in safe mode)' } };
    item[a.method.toLowerCase()] = op;
  }
  // Zapisy zablokowane w trybie bezpiecznym też są wiedzą: aplikacja ma taki endpoint, choć go nie wywołaliśmy.
  for (const b of map.blockedWrites || []) {
    const item = paths[b.path] || (paths[b.path] = {});
    const m = b.method.toLowerCase();
    if (!item[m]) item[m] = { operationId: `${m}_${b.path.replace(/[{}]/g, '').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '')}`, summary: `Observed (not sent, safe mode): ${b.method} ${b.path}`, responses: { default: { description: 'not sent: writes are blocked in safe mode' } }, 'x-observed': { blocked: true } };
  }
  return {
    openapi: '3.0.3',
    info: { title: `Observed API of ${map.origin}`, version: String(map.finishedAt || new Date().toISOString()).slice(0, 10), description: 'Built by the Flawtrace explorer from the traffic of a real browser. Only what the application did is here; field limits are not known from traffic.' },
    servers: [{ url: server }],
    paths,
    'x-flawtrace-source': 'explorer',
  };
}
function saveSpec(map, specsDir) {
  const doc = toOpenApi(map);
  if (!Object.keys(doc.paths).length) return null;
  fs.mkdirSync(specsDir, { recursive: true });
  const file = path.join(specsDir, `observed-${hostSlug(map.origin)}.json`);
  fs.writeFileSync(file, JSON.stringify(doc, null, 2));
  return file;
}

/** Modele formularzy dla silnika technik: {kind:'form', id, src, html}. */
const formModels = (map) => (map.forms || []).map((f) => ({ kind: 'form', id: f.name, src: `page:${f.page}`, html: f.html, url: f.url }));

/** Dokument bazy wiedzy serwisu "web:<host>" w kanonicznym kształcie (adapter "web"). */
function kbDoc(map, findings = [], { now = Date.now() } = {}) {
  const doc = emptyDoc({ source: `web-${hostSlug(map.origin)}`, kind: 'web-app', title: `Web application ${map.origin}`, url: map.origin, now });
  const S = doc.sections;
  const pages = map.pages || [];
  const home = pages[0];
  S.overview.push({ text: clip(`${home && home.title ? home.title + ': ' : ''}web application explored from ${map.start} — ${pages.length} page(s), ${(map.api || []).length} API endpoint(s), ${(map.forms || []).length} form(s); mode: ${map.mode}${map.login ? (map.login.ok ? ', signed in' : ', sign-in failed') : ', anonymous'}.`, 400), ref: map.start });
  // Komponenty: pierwszy segment trasy (/products, /products/{id} → products).
  const groups = new Map();
  for (const p of pages) { const g = (p.route.split('/')[1] || 'home').replace(/[{}]/g, ''); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p.route); }
  for (const [g, routes] of groups) S.components.push({ name: g, detail: routes.join(', '), ref: routes[0] });
  for (const f of map.forms || []) {
    const fields = [...String(f.html).matchAll(/<(?:input|select|textarea)\b[^>]*\bname="([^"]+)"/gi)].map((m) => m[1]).filter((n) => !/csrf|token/i.test(n));
    S.capabilities.push({ name: `Form "${f.name}"`, detail: `fields: ${fields.join(', ') || '—'}${f.submit ? `; action: ${f.submit.text}` : ''}`, ref: f.page });
    S.flows.push({ name: `Fill and send "${f.name}"`, steps: [`open ${f.page}`, ...fields.map((x) => `fill ${x}`), f.submit ? `click "${f.submit.text}"` : 'submit'], ref: f.page });
  }
  for (const b of map.blockedWrites || []) S.capabilities.push({ name: `${b.method} ${b.path}`, detail: `write the application makes (seen on ${b.page}, blocked in safe mode)`, ref: b.path });
  for (const p of pages) S.surfaces.push({ value: p.route, detail: clip(`${p.title || ''}${p.headings && p.headings[0] ? ' — ' + p.headings[0].text : ''}`, 120), ref: p.url });
  for (const a of map.api || []) S.surfaces.push({ value: `${a.method} ${a.path}`, detail: `statuses ${Object.keys(a.statuses).join('/')}; from ${a.pages.join(', ')}`, ref: a.path });
  for (const a of map.api || []) {
    const props = a.response && a.response.schema && (a.response.schema.properties || (a.response.schema.items && a.response.schema.items.properties));
    if (props) S.dataModel.push({ entity: a.path.split('/').filter((x) => x && !/^\{/.test(x)).pop() || a.path, detail: Object.entries(props).map(([k, v]) => `${k}: ${v.type}`).join(', '), ref: `${a.method} ${a.path}` });
  }
  for (const f of findings) S.risks.push({ name: f.title, detail: `${f.severity} — ${clip(f.detail, 160)}`, ref: f.where });
  const heads = [...new Set(pages.flatMap((p) => (p.headings || []).map((h) => h.text)).filter((t) => t && t.length <= 40))].slice(0, 30);
  for (const h of heads) S.terms.push({ term: h, detail: 'heading in the application', ref: (pages.find((p) => (p.headings || []).some((x) => x.text === h)) || {}).url || map.start });
  for (const p of pages.slice(0, 40)) S.references.push({ name: p.title || p.route, url: p.url, ref: p.url });
  doc.notes.people = 'the application does not show its owners';
  if (!S.dataModel.length) doc.notes.dataModel = 'no JSON answers were seen';
  if (!S.risks.length) doc.notes.risks = 'the explorer found no defects';
  doc.stats = { ...map.stats };
  return doc;
}

module.exports = { toOpenApi, saveSpec, formModels, kbDoc, hostSlug, schemaOf };
