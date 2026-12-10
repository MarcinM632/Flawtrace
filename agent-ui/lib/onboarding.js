// Onboarding: turns the connected sources into product knowledge the agents start from.
//
//   1. Scan     (no model)  Confluence pages, Jira issues, repository docs and structure, the API model, the team's own
//                           knowledge files and past runs are read into numbered documents [S1], [S2], ...
//   2. Extract  (model)     Batches of documents -> short facts, each with the ids of the documents it comes from.
//                           A fact without a valid id is dropped, so nothing enters the knowledge base unsourced.
//   3. Write    (model)     One Markdown file per topic (overview, glossary, business rules, test flows, known defects,
//                           risk areas), built only from the facts, with [S] citations checked against the scan.
//   4. Digest   (model)     A short briefing that every agent gets at the start of every run.
//
//   0. Map      (no model)  The service map is read from the code and the API specifications (lib/service-map.js): which
//                           services exist, UI or API, their screens, endpoints, entities, statuses and who calls whom.
//                           Every scanned document is tagged with the service it belongs to.
//
// Grounding: a fact or a written line that names something (an identifier, a status, a number, a path, a quoted name)
// must find that name in the documents it cites or in the code's own vocabulary; otherwise it is dropped. Every fact
// belongs to one service (or to none: "shared"), so the rules of one service never end up under another one.
//
// Output lives in <knowledge folder>/product/ and is read by the agents through the same knowledge tools as the rest of
// the knowledge base. A file the user edited by hand (its generated marker removed) is never overwritten: the new draft
// is saved beside it as <name>.new.md. Nothing is invented by code; the model only restates what the sources say.
const fs = require('fs');
const path = require('path');

const MARK = '<!-- flawtrace:generated -->';
const PER_DOC = 7000;
const DEPTH = { quick: { chars: 120000, docs: 40, jira: 30, batch: 14000 }, standard: { chars: 250000, docs: 90, jira: 70, batch: 14000 }, deep: { chars: 500000, docs: 200, jira: 160, batch: 14000 } };
const SHIPPED = new Set(['README.md', 'test-process.md', 'test-techniques.md', 'performance-testing.md']);
const TYPES = ['purpose', 'module', 'screen', 'actor', 'term', 'rule', 'flow', 'integration', 'defect', 'risk', 'env'];
const LAYERS = ['ui', 'api', 'both', ''];
const SHARED = 'shared';
const sm = require('./service-map');

// What each generated file is and which facts feed it.
const OUTPUTS = [
  { file: 'product/overview.md', title: 'Product overview', types: ['purpose', 'actor', 'env'], ask: 'why the product exists and what problem it solves for whom (start with this), who uses it (actors and roles, and what each may do), environments and external systems. Then one short section per service: what it is for.' },
  { file: 'product/architecture.md', title: 'Services and how they work together', types: ['module', 'integration'], ask: 'one "## <service>" section per service: what it is responsible for and what it is not. Then "## Between services": each dependency as "A -> B: what A uses B for, what data passes, what happens when B fails". Only what the facts state; the service map is in services/map.md.' },
  { file: 'product/ui.md', title: 'Screens', types: ['screen'], ask: 'the screens of the user interface, grouped by service: the route or screen name, what the user sees and can do there, the validations and messages shown, and which service or endpoint it uses.' },
  { file: 'product/glossary.md', title: 'Glossary', types: ['term'], ask: 'a glossary: the term exactly as the product writes it, what it means here, the service it belongs to, and other names for the same thing (synonyms, translations, field or enum names). When a term means different things in two services, give both meanings, each with its service. Alphabetical bullets "**term** (service) - meaning".' },
  { file: 'product/business-rules.md', title: 'Business rules', types: ['rule'], ask: 'the business rules, limits, thresholds, validations, statuses and state transitions. Keep exact numbers, field names and status names. Where two sources disagree, list both under "## Conflicts".' },
  { file: 'product/test-flows.md', title: 'Key flows and test data', types: ['flow', 'env'], ask: 'the main flows. For each: name, whether it runs in the UI (name the screens) or the API (name the endpoints) or both, preconditions, steps in order, expected result, test data or accounts to use. Only what the sources state.' },
  { file: 'product/known-defects.md', title: 'Known defects and fragile areas', types: ['defect', 'risk'], ask: 'recurring defect patterns, past defects worth re-checking and the areas that break often. For each: what went wrong, where, and what to re-check when this area changes.' },
];

const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/* ------------------------------------------------------------ pure helpers ------------------------------------------------------------ */

/** Groups documents into batches that fit the size limit; a document never gets split. */
function batches(docs, limit) {
  const out = []; let cur = []; let n = 0;
  for (const d of docs) {
    const len = d.text.length + d.title.length + 40;
    if (cur.length && n + len > limit) { out.push(cur); cur = []; n = 0; }
    cur.push(d); n += len;
  }
  if (cur.length) out.push(cur);
  return out;
}

const docBlock = (d) => `### [${d.id}] ${d.kind}: ${d.title}${d.ref ? ' (' + d.ref + ')' : ''}${d.service ? ' {service: ' + d.service + '}' : ''}\n${d.text}`;

/* ------------------------------------------------------------ grounding ------------------------------------------------------------ */

const NUMWORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, jeden: 1, jedna: 1, dwa: 2, dwie: 2, trzy: 3, cztery: 4, pięć: 5, sześć: 6, siedem: 7, osiem: 8, dziewięć: 9, dziesięć: 10 };
const PLAIN_CAPS = new Set(['API', 'UI', 'URL', 'ID', 'IDS', 'HTTP', 'HTTPS', 'JSON', 'XML', 'SQL', 'CSV', 'PDF', 'REST', 'CRUD', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'NOT', 'MUST', 'ONLY', 'NO', 'OR', 'AND', 'IF', 'ALL', 'NIE', 'TYLKO', 'QA', 'OK', 'UX', 'BE', 'FE', 'E2E', 'SLA', 'FAQ', 'TBD', 'N/A', 'NA', 'PL', 'EN', 'UTC', 'CET', 'USD', 'EUR', 'PLN']);
const squash = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The names a statement relies on: identifiers, quoted names, paths and numbers. Plain words are not checked. */
function anchors(text) {
  const t = String(text || '').replace(/\[S\d+\]/g, ' ').replace(/\*\*/g, '').replace(/^\s*(?:\d+[.)]|[-*])\s+/gm, '');
  const out = new Set();
  for (const m of t.matchAll(/`([^`\n]{1,80})`/g)) out.add(m[1].trim());
  for (const m of t.matchAll(/["„“”]([^"„“”\n]{2,60})["“”]/g)) out.add(m[1].trim());
  const bare = t.replace(/`[^`\n]*`/g, ' ').replace(/["„“”][^"„“”\n]*["“”]/g, ' ');
  for (const m of bare.matchAll(/(?<![\p{L}\p{N}_./-])((?:[a-z]+[a-z0-9]*[A-Z][A-Za-z0-9]*)|(?:[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*)|(?:[A-Za-z][a-z0-9]*_[A-Za-z0-9_]+)|(?:[A-Z][A-Z0-9]{1,15}(?:[-_][A-Z0-9]+)*))(?![\p{L}\p{N}_])/gu)) if (!PLAIN_CAPS.has(m[1])) out.add(m[1]);
  for (const m of bare.matchAll(/(?<![\w/])(\/[A-Za-z][\w\-/{}:.*$]*)/g)) out.add(m[1]);
  for (const m of bare.matchAll(/(?<![\p{L}\p{N}_.,])(\d+(?:[.,]\d+)*)(?![\p{L}\p{N}_])/gu)) out.add(m[1]);
  return [...out].filter((a) => a.length >= 1);
}

/** Does every anchor of the statement appear in the source text (or in the code's own vocabulary)? */
function grounded(text, hay, known) {
  const anc = anchors(text);
  if (!anc.length) return { ok: true, missing: [] };
  const low = String(hay || '').toLowerCase(), sq = squash(hay);
  const missing = anc.filter((a) => {
    const al = a.toLowerCase();
    if (low.includes(al) || (squash(a).length >= 2 && sq.includes(squash(a)))) return false;
    if (known && (known.has(al) || known.has(sm.normPath(a)))) return false;
    if (/^\d+$/.test(a)) { const n = Number(a); if (Object.entries(NUMWORD).some(([w, v]) => v === n && new RegExp('(^|[^\\p{L}])' + w + '([^\\p{L}]|$)', 'u').test(low))) return false; }
    if (a.startsWith('/')) { const parts = a.split('/').filter((x) => x && !/[{}:*$]/.test(x)); return !parts.length || !parts.every((p) => low.includes(p.toLowerCase())); }
    return true;
  });
  return { ok: !missing.length, missing };
}

/** Reads the model's answer into facts. Tolerates code fences and text around the JSON.
 *  ctx (optional): { docsById, services:Set, known:Set } adds the service of each fact and the grounding check. */
function parseFacts(text, validIds, ctx = null) {
  let t = String(text || '').replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return { facts: [], dropped: 0, bad: true };
  let j; try { j = JSON.parse(t.slice(a, b + 1)); } catch (_) { return { facts: [], dropped: 0, bad: true }; }
  const out = []; let dropped = 0, ungrounded = 0, reassigned = 0;
  const rejected = [];
  for (const f of Array.isArray(j.facts) ? j.facts : []) {
    const type = TYPES.includes(f && f.type) ? f.type : '';
    const text1 = clip(String(f && f.text || '').replace(/\s+/g, ' ').trim(), 500);
    const src = [...new Set((Array.isArray(f && f.src) ? f.src : [f && f.src]).map((x) => String(x || '').replace(/[\[\]\s]/g, '')).filter((x) => validIds.has(x)))];
    if (!type || text1.length < 8 || !src.length) { dropped++; continue; }
    const fact = { type, text: text1, src };
    if (ctx) {
      const docs = src.map((id) => ctx.docsById.get(id)).filter(Boolean);
      const hay = docs.map((d) => d.title + '\n' + d.text).join('\n');
      const term = type === 'term' ? String(f.term || '').trim() : '';
      const g = grounded(text1 + (term ? ' `' + term + '`' : ''), hay, ctx.known);
      if (!g.ok) { ungrounded++; rejected.push({ ...fact, why: 'not in the cited sources: ' + g.missing.slice(0, 4).join(', ') }); continue; }
      if (term) fact.term = clip(term, 80);
      fact.layer = LAYERS.includes(f.layer) ? f.layer : '';
      // The service: one the map knows (full or short name). A fact taken only from one service's documents belongs to
      // that service, unless it is about how two services work together.
      const want = String(f.service || '').trim().toLowerCase();
      let svc = [...ctx.services].find((s) => s.toLowerCase() === want || s.split('/').pop().toLowerCase() === want) || SHARED;
      if (ctx.alias && ctx.alias.has(svc)) svc = ctx.alias.get(svc);
      const own = [...new Set(docs.map((d) => d.service).filter(Boolean))];
      if (own.length === 1 && svc !== own[0] && type !== 'integration' && !(svc !== SHARED && text1.toLowerCase().includes(svc.split('/').pop().toLowerCase()))) { if (svc !== SHARED) reassigned++; svc = own[0]; }
      fact.service = svc;
    }
    out.push(fact);
  }
  return { facts: out, dropped, bad: false, ungrounded, reassigned, rejected };
}

/** Same statement from two batches: keep one, with the union of sources. */
function dedupe(facts) {
  const m = new Map();
  for (const f of facts) {
    const k = f.type + '|' + (f.service || '') + '|' + norm(f.text);
    const have = m.get(k);
    if (have) have.src = [...new Set([...have.src, ...f.src])]; else m.set(k, { ...f, src: [...f.src] });
  }
  return [...m.values()];
}

/** Checks the citations of a generated document against the scan: unknown ids are removed, and a content line that
 *  cites nothing real is dropped. Returns the cleaned text and what was removed. */
function checkCitations(md, validIds, docsById = null, known = null) {
  let removed = 0, unsourced = 0, ungrounded = 0;
  const cited = new Set();
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n').map((line) => {
    if (/^\s*(#|>|\||```|---)/.test(line) || !line.trim()) return line;
    const ids = [...line.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]);
    let l = line;
    for (const id of ids) if (!validIds.has(id)) { l = l.split('[' + id + ']').join(''); removed++; }
    const good = ids.filter((id) => validIds.has(id));
    if (/^\s*([-*]|\d+\.)\s+\S/.test(l) && !good.length) { unsourced++; return null; }
    if (docsById && good.length) {
      const hay = good.map((id) => { const d = docsById.get(id); return d ? d.title + '\n' + d.text : ''; }).join('\n');
      if (!grounded(l, hay, known).ok) { ungrounded++; return null; }
    }
    good.forEach((id) => cited.add(id));
    return l.replace(/[ \t]+$/g, '');
  }).filter((l) => l !== null);
  return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), removed, unsourced, ungrounded, cited };
}

/** The list of the documents a file cites, so every statement can be traced back. */
function sourcesIndex(cited, docsById) {
  const rows = [...cited].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).map((id) => docsById.get(id)).filter(Boolean)
    .map((d) => `- [${d.id}] ${d.kind}: ${d.title}${d.ref ? ' - ' + d.ref : ''}`);
  return rows.length ? '\n\n## Sources\n\n' + rows.join('\n') : '';
}

const header = (title, ctx) => `${MARK}\n# ${title}\n\n> Generated by Flawtrace onboarding on ${ctx.date} from ${ctx.docs} source documents. Every statement cites its source as [S#]; the list is at the end. Edit freely: remove the first line of this file and Flawtrace will keep your version when it runs again.\n\n`;

/* ------------------------------------------------------------ prompts ------------------------------------------------------------ */

const LANG = (l) => (l && l !== 'auto' ? `Write in ${l}.` : 'Write in the language of the source documents; keep names, field names, statuses and numbers exactly as they appear.');

const servicesText = (names) => (names.length ? `\nThe product is made of these services (read from the code; a document heading may name its service as {service: ...}):\n${names.map((n) => '- ' + n).join('\n')}\n` : '\nNo service map is available: use "service":"shared".\n');

const EXTRACT_SYSTEM = (lang, services = []) => `You build a product knowledge base for software testers from source documents (specifications, tickets, code, earlier test reports).
Extract ONLY what the documents state. Never use general knowledge, never guess, never fill gaps. If a document says nothing useful, return no facts for it.
${servicesText(services)}
Answer with ONE JSON object and nothing else: {"facts":[{"type":"<type>","text":"<one self-contained statement>","src":["S1","S4"],"service":"<service name or shared>","layer":"ui|api|both|","term":"<only for type term: the word exactly as written in the source>"}]}
Types: purpose (why the product or a service exists, what problem it solves and for whom), module (a part of the product and what it is responsible for), screen (a screen or page of the UI: what the user sees and can do there), actor (a user role or external system and what it may do), term (a word or name and what it means here), rule (a business rule, limit, threshold, validation, status or transition, with the exact values), flow (a user or API flow: steps, preconditions, expected result), integration (how one service uses another: which calls, which data, what happens on failure), defect (a defect or failed check from the past: what went wrong and where), risk (an area that is fragile, complex or often changed), env (an environment, account, test-data or configuration fact).
Rules:
- One statement per fact. "src" lists the ids of the documents the statement comes from (the [S..] in the headings) and must not be empty. At most 30 facts.
- Copy names exactly: identifiers, field names, status and enum values, endpoints, routes, numbers. Put such names in backticks. Never translate, shorten or invent a name; a name that is not in the cited documents makes the fact invalid.
- "service" is the service the statement is about, spelled as listed above; "shared" when it is about the whole product or no listed service. Never attach a rule of one service to another one. A statement about two services working together is an "integration" fact.
- "layer": ui when it is about screens, api when about endpoints or backend behaviour, both, or empty.
- Skip marketing text and anything that is not about how the product behaves or why it exists. ${lang}`;

const WRITE_SYSTEM = (title, ask, lang) => `You write one document of a QA knowledge base: "${title}".
Write ${ask}
Each fact below starts with its service and layer, like [service: orders | layer: api]. Unless the task above says otherwise, group the document by service: one "## <service>" heading per service, and "## Whole product" for facts marked shared. Never move a fact to another service and never merge the rules of two services.
Use ONLY the facts given below. Do not add anything that is not in them and do not repeat the same fact twice. Every bullet or sentence ends with the ids of its sources exactly as given, like [S3] or [S3][S8]. Keep every name, status, number, endpoint and route exactly as written in the facts, in backticks. Use Markdown. No introduction, no closing remarks, no advice that is not a fact. ${lang}`;

const SERVICE_SYSTEM = (name, kind, lang) => `You write the knowledge file of ONE service of the product: "${name}" (${kind}). A tester reads it before testing this service.
Sections, each only when facts exist for it: "## Purpose" (why it exists and for whom), "## Screens" (UI) or "## Endpoints and behaviour" (API), "## Business rules", "## Flows", "## Terms", "## Works with other services", "## Risks".
Use ONLY the facts below; they all belong to this service, except integration facts, which say how it works with another one. Do not add anything else. Every bullet ends with its source ids exactly as given, like [S3]. Keep names, statuses, numbers, endpoints and routes exactly as written, in backticks. No introduction, no closing remarks. ${lang}`;

const VERIFY_SYSTEM = `You check statements of a knowledge base against the source excerpts they cite. For each numbered statement decide only from its excerpts:
"yes" - the excerpts state it (in other words is fine);
"partly" - the excerpts support part of it, the rest is not there;
"no" - the excerpts do not state it, or say something different (another number, status, service or condition).
Never use general knowledge. Answer with ONE JSON object and nothing else: {"v":[{"i":1,"a":"yes"},{"i":2,"a":"no"}]}`;

/** The part of a source that best matches a statement: windows of the text scored by shared words. */
function excerpt(text, statement, size = 700) {
  const t = String(text || '');
  if (t.length <= size) return t;
  const words = new Set(norm(statement).split(' ').filter((w) => w.length > 2));
  let best = 0, bestScore = -1;
  for (let i = 0; i < t.length; i += Math.floor(size / 2)) {
    const win = norm(t.slice(i, i + size)).split(' ');
    const score = win.reduce((n, w) => n + (words.has(w) ? 1 : 0), 0);
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return (best ? '…' : '') + t.slice(best, best + size) + (best + size < t.length ? '…' : '');
}

const DIGEST_SYSTEM = (lang) => `You write a briefing for a software tester who starts work on this product today and has two minutes to read it.
Use ONLY the text below. At most 1800 characters. Cover: what the product is for and for whom, its services (name each exactly as written and say in a few words what it does and which other services it uses), the most important business rules with exact values and the service each belongs to, the riskiest areas, and one line on what is still unknown. Plain sentences or short bullets, no headings, no source ids. ${lang}`;

/* ------------------------------------------------------------ the engine ------------------------------------------------------------ */

/**
 * deps: { sources, llm, knowledgeDir, dataDir, runs(): [{meta, events}], now? }
 * sources: the lib/sources.js API; llm: { complete(system, input, opts) -> { text, costUsd? }, current() }
 */
// Incremental refresh: what an earlier run learned is kept per document (by a hash of its text), so a second run sends
// only new or changed documents to the model, re-checks only new facts and rewrites only files whose input changed.
const CACHE_V = 2; // 2: a document's hash includes the service it is filed under (explicit mapping)
const sha = (t) => require('crypto').createHash('sha1').update(String(t)).digest('hex').slice(0, 16);
/** A fact's identity across runs: its service and its words. */
const factId = (f) => sha((f.service || '') + '|' + String(f.text || '').trim());
const docKey = (d) => `${d.kind}|${d.ref || d.title}`;

/** Gives each document the [S] id it had in the earlier run, so citations in unchanged files stay true. */
function stableIds(docs, prevIds) {
  const used = new Set(); let max = 0;
  for (const id of Object.values(prevIds || {})) { const n = Number(String(id).slice(1)); if (n > max) max = n; }
  const out = docs.map((d) => { const was = prevIds && prevIds[docKey(d)]; if (was && !used.has(was)) { used.add(was); return { ...d, id: was }; } return { ...d, id: null }; });
  for (const d of out) if (!d.id) { do { max++; } while (used.has('S' + max)); d.id = 'S' + max; used.add(d.id); }
  return out;
}

function create(deps) {
  const now = deps.now || Date.now;
  const stateFile = path.join(deps.dataDir, 'onboarding.json');
  const workDir = path.join(deps.dataDir, 'onboarding');
  let st = load();
  let cancel = false;
  let running = null;

  function load() {
    try { const s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (s.status === 'running') { s.status = 'failed'; s.error = 'Interrupted by a restart.'; } return s; } catch (_) { return { status: 'idle', steps: [], log: [] }; }
  }
  const persist = () => { try { fs.mkdirSync(deps.dataDir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(st)); } catch (_) { /* kept in memory */ } };
  const log = (m) => { st.log.push(new Date(now()).toISOString().slice(11, 19) + ' ' + m); if (st.log.length > 200) st.log.shift(); persist(); };
  const step = (key, status, note) => { const s = st.steps.find((x) => x.key === key); if (s) { s.status = status; if (note !== undefined) s.note = note; } persist(); };
  const stopIfCancelled = () => { if (cancel) throw Object.assign(new Error('Stopped by you.'), { cancelled: true }); };
  const kdir = () => deps.knowledgeDir();

  /* ---- 1. scan ---- */
  async function scan(opts, lim) {
    const docs = [];
    const budget = { chars: 0 };
    const add = (kind, title, ref, text) => {
      const t = clip(String(text || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), PER_DOC);
      if (t.length < 80 || budget.chars + t.length > lim.chars || docs.length >= lim.docs + lim.jira + 60) return false;
      budget.chars += t.length; docs.push({ id: 'S' + (docs.length + 1), kind, title: clip(title, 160), ref: ref || '', text: t }); return true;
    };
    const src = deps.sources, s = src.status();
    const counts = {};
    const count = (k) => { counts[k] = (counts[k] || 0) + 1; };

    // The service map first: it is read from the code, so it is the most reliable document of all, and every other
    // document is tagged with the service it is about.
    const map = buildMap();
    if (map.services.length) {
      saveMap(map);
      log(`Service map: ${map.services.length} service(s), ${map.edges.length} dependenc${map.edges.length === 1 ? 'y' : 'ies'}`);
      const md = sm.renderMarkdown(map, { limit: 25 });
      if (add('architecture', 'Service map read from the code', 'services/map.md', md)) count('map');
    }
    const tag = (svc) => { const d = docs[docs.length - 1]; if (d && svc) d.service = svc; };
    const dated = (t) => { const d = docs[docs.length - 1], ms = typeof t === 'number' ? t : Date.parse(t || ''); if (d && ms > 0) d.updated = ms; };
    // The team's own mapping (Onboarding → Services) wins over a guess from the text: Jira components and labels,
    // Confluence page titles and knowledge folders, each to one service of the map.
    const mapping = readMapping(map);
    const mapped = (names) => { for (const n of names) { const svc = mapping[String(n || '').trim().toLowerCase()]; if (svc) return svc; } return ''; };
    const guess = (text, names = []) => mapped(names) || sm.serviceOf(text, map);

    // Documents the team wrote: first, because they are the most reliable.
    for (const f of src.knowledgeFiles().files) {
      const base = path.basename(f.path);
      if (f.path.startsWith('product/') || f.path.startsWith('lessons/') || (SHIPPED.has(base) && !f.path.includes('/'))) continue;
      if (!/\.(md|txt|feature|ya?ml|csv|json)$/i.test(f.path) || f.size > 400000) continue;
      try { const t = fs.readFileSync(path.join(kdir(), f.path), 'utf8'); if (add('knowledge', f.path, f.path, t)) { count('knowledge'); try { dated(fs.statSync(path.join(kdir(), f.path)).mtimeMs); } catch (_) { /* no date */ } tag(guess(f.path + ' ' + t.slice(0, 600), [f.path.split('/')[0], f.path.split('/').slice(0, -1).join('/')])); } } catch (_) { /* unreadable */ }
    }
    stopIfCancelled();

    if (s.confluence && src.confluenceList) {
      try {
        const pages = await src.confluenceList(Math.min(lim.docs, 120));
        log(`Confluence: ${pages.length} page(s) found`);
        await pool(pages, 4, async (p) => {
          stopIfCancelled();
          try { const full = await src.confluencePage(p.id); if (add('confluence', full.title, full.url, full.text)) { count('confluence'); dated(p.updated); tag(guess(full.title, [full.title, full.space, p.space]) || guess(String(full.text).slice(0, 800))); } } catch (e) { log(`Confluence page ${p.id} skipped: ${clip(e.message, 80)}`); }
        });
      } catch (e) { log('Confluence skipped: ' + clip(e.message, 140)); }
    }
    stopIfCancelled();

    if (s.jira) {
      try {
        const keys = src.jiraProjectKeys();
        const clause = src.projectClause ? src.projectClause(keys) : '';
        const fields = ['summary', 'description', 'issuetype', 'status', 'components', 'labels', 'comment', 'resolution', 'updated'];
        /** @type {Array<[string, number]>} */
        const groups = [['Bug', Math.ceil(lim.jira * 0.5)], ['Epic', Math.ceil(lim.jira * 0.15)], ['Story', Math.ceil(lim.jira * 0.35)]];
        for (const [type, n] of groups) {
          stopIfCancelled();
          const q = src.jql(clause, `issuetype = ${type}`, 'ORDER BY updated DESC');
          const list = await src.jiraSearchAll(q, fields, n);
          log(`Jira ${type}: ${list.length} issue(s)`);
          for (const i of list) {
            const f = i.fields || {};
            const comments = ((f.comment && f.comment.comments) || []).slice(-4).map((c) => '- ' + clip(src.adfText(c.body).replace(/\s+/g, ' ').trim(), 400)).join('\n');
            const text = [`${i.key} [${type}] status: ${(f.status && f.status.name) || ''}${f.resolution ? ' (' + f.resolution.name + ')' : ''}`,
              (f.components || []).length ? 'Components: ' + f.components.map((c) => c.name).join(', ') : '', (f.labels || []).length ? 'Labels: ' + f.labels.join(', ') : '',
              clip(src.adfText(f.description).trim(), 2500), comments ? 'Comments:\n' + comments : ''].filter(Boolean).join('\n');
            if (add('jira-' + type.toLowerCase(), `${i.key} ${f.summary || ''}`, i.key, text)) { count('jira'); dated(f.updated); tag(mapped([...(f.components || []).map((c) => c.name), ...(f.labels || [])]) || guess((f.components || []).map((c) => c.name).join(' ')) || guess(`${f.summary || ''} ${(f.labels || []).join(' ')}`)); }
          }
        }
      } catch (e) { log('Jira skipped: ' + clip(e.message, 140)); }
    }
    stopIfCancelled();

    for (const r of src.repoList().filter((x) => x.ready)) {
      try { for (const d of repoDocs(r)) if (add('repo', `${r.name}: ${d.title}`, `${r.name}/${d.title}`, d.text)) { count('repo'); tag(serviceOfFile(map, r.name, d.title)); } } catch (e) { log(`Repository ${r.name} skipped: ${clip(e.message, 100)}`); }
    }
    if (s.api) { try { if (add('api', 'API model of the test environment', '', src.appModel().markdown)) { count('api'); const a = map.services.find((x) => x.name === 'api'); tag(a ? (a.sameAs || 'api') : ''); } } catch (_) { /* no model */ } }

    // Earlier runs: what the agents reported before, so the next ones start from it.
    try {
      const done = (deps.runs() || []).map((r) => r.meta).filter((m) => m && m.status === 'done' && m.report && !/PRZERWANO/i.test(m.reportStatus || '')).sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0)).slice(0, 25);
      for (const m of done) if (add('run', `${m.agent} run: ${clip(m.ticket, 80)}`, m.id, `Agent: ${m.agent}\nTask: ${m.ticket}\nStatus: ${m.reportStatus || ''}\n${clip(m.report, 3500)}`)) count('run');
    } catch (_) { /* no runs */ }
    return { docs, counts, chars: budget.chars, map };
  }

  /** The service map from the connected repositories and the imported API (no model, no network). */
  function buildMap() {
    const src = deps.sources;
    try {
      const repos = (src.repoList ? src.repoList() : []).filter((x) => x.ready).map((r) => ({ name: r.name, path: r.path }));
      let api = null;
      if (src.status().api && src.catalogue) { const c = src.catalogue(); api = { title: (c.specs || []).map((x) => x.title || x.source).filter(Boolean).join(', '), endpoints: c.endpoints || [] }; }
      return sm.build({ repos, api, specsDir: src.SPECS_DIR || '' });
    } catch (e) { log('Service map skipped: ' + clip(e.message, 120)); return { services: [], edges: [], shared: [], vocabulary: [] }; }
  }
  /* ---- people check the facts: "true" or "wrong"; wrong ones are left out of every later run ---- */
  const reviewsFile = () => path.join(kdir(), 'services', 'fact-reviews.json');
  function readReviews() { try { return JSON.parse(fs.readFileSync(reviewsFile(), 'utf8')) || {}; } catch (_) { return {}; } }
  function lastFacts() { try { return JSON.parse(fs.readFileSync(path.join(workDir, 'facts.json'), 'utf8')) || []; } catch (_) { return []; } }
  function reviewStats(reviews = readReviews()) {
    const all = Object.values(reviews), ok = all.filter((r) => r.verdict === 'true').length;
    return { reviewed: all.length, true: ok, wrong: all.length - ok, share: all.length ? Math.round((ok / all.length) * 100) / 100 : null };
  }
  /** The facts of the last run, with what people said of each. Not yet reviewed first, then by service. */
  function factsList({ service = '', q = '', state = '', offset = 0, limit = 50 } = {}) {
    const reviews = readReviews(), needle = String(q).trim().toLowerCase();
    let list = lastFacts().map((f) => ({ id: factId(f), type: f.type, text: f.text, service: f.service || '', src: f.src || [], checked: f.checked || '', review: (reviews[factId(f)] || {}).verdict || '' }));
    if (service) list = list.filter((f) => f.service === service);
    if (needle) list = list.filter((f) => f.text.toLowerCase().includes(needle));
    if (state === 'open') list = list.filter((f) => !f.review); else if (state) list = list.filter((f) => f.review === state);
    list.sort((a, b) => (Number(!!a.review) - Number(!!b.review)) || a.service.localeCompare(b.service));
    const o = Math.max(0, Number(offset) || 0), n = Math.min(200, Math.max(1, Number(limit) || 50));
    return { total: list.length, facts: list.slice(o, o + n), services: [...new Set(lastFacts().map((f) => f.service || ''))].filter(Boolean).sort(), stats: reviewStats(reviews) };
  }
  /** verdict: 'true', 'wrong' or '' (forget the review). Kept in the knowledge folder, beside the map, for the whole team. */
  function reviewFact(id, verdict) {
    if (!['true', 'wrong', ''].includes(verdict)) throw Object.assign(new Error('The verdict is true, wrong or empty.'), { status: 400 });
    const f = lastFacts().find((x) => factId(x) === id);
    const reviews = readReviews();
    if (!f && !reviews[id]) throw Object.assign(new Error('No such fact in the last run.'), { status: 404 });
    if (verdict) reviews[id] = { verdict, text: f ? f.text : reviews[id].text, service: f ? f.service || '' : reviews[id].service, at: now() };
    else delete reviews[id];
    fs.mkdirSync(path.dirname(reviewsFile()), { recursive: true });
    fs.writeFileSync(reviewsFile(), JSON.stringify(reviews, null, 2));
    return { id, review: verdict, stats: reviewStats(reviews) };
  }

  /** The team's mapping of names to services: { "Payments": "billing-api" }, kept beside the map in the knowledge folder. */
  const mappingFile = () => path.join(kdir(), 'services', 'mapping.json');
  function readMapping(map) {
    let raw = {}; try { raw = JSON.parse(fs.readFileSync(mappingFile(), 'utf8')) || {}; } catch (_) { return {}; }
    const known = new Set(((map && map.services) || []).map((x) => x.name));
    const out = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && (!map || known.has(v))) out[String(k).trim().toLowerCase()] = v;
    return out;
  }
  function mappingView() {
    let raw = {}; try { raw = JSON.parse(fs.readFileSync(mappingFile(), 'utf8')) || {}; } catch (_) { /* none yet */ }
    let services = []; try { services = (JSON.parse(fs.readFileSync(path.join(kdir(), 'services', 'map.json'), 'utf8')).services || []).filter((x) => !x.sameAs).map((x) => x.name); } catch (_) { /* no map yet */ }
    return { mapping: raw, services };
  }
  /** Replaces the mapping. Every target must be a service of the map; names are kept as typed, matched without case. */
  function saveMapping(obj) {
    const { services } = mappingView();
    if (!services.length) throw Object.assign(new Error('Build product knowledge first: the services come from the code.'), { status: 409 });
    const out = {};
    for (const [k, v] of Object.entries(obj && typeof obj === 'object' ? obj : {})) {
      const name = String(k).trim().slice(0, 120), svc = String(v || '').trim();
      if (!name || !svc) continue;
      if (!services.includes(svc)) throw Object.assign(new Error(`"${svc}" is not a service of the map.`), { status: 400 });
      out[name] = svc;
    }
    if (Object.keys(out).length > 500) throw Object.assign(new Error('At most 500 names.'), { status: 400 });
    fs.mkdirSync(path.dirname(mappingFile()), { recursive: true });
    fs.writeFileSync(mappingFile(), JSON.stringify(out, null, 2));
    return mappingView();
  }
  function saveMap(map) {
    try {
      const dir = path.join(kdir(), 'services'); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(map));
      fs.writeFileSync(path.join(dir, 'map.md'), sm.renderMarkdown(map));
    } catch (_) { /* best-effort */ }
  }

  /** README, docs and a short map of a repository: enough to name modules, not to read the code. */
  function repoDocs(r) {
    const out = [];
    const root = r.path;
    const skip = new Set(['node_modules', '.git', 'dist', 'build', 'target', '.next', 'vendor', '__pycache__', '.venv', 'venv', 'coverage', '.idea', '.gradle']);
    const tree = [];
    const walk = (d, depth) => {
      let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
      for (const e of list.sort((a, b) => a.name.localeCompare(b.name))) {
        if (skip.has(e.name) || e.name.startsWith('.')) continue;
        const rel = path.relative(root, path.join(d, e.name)).split(path.sep).join('/');
        if (e.isDirectory()) { tree.push(rel + '/'); if (depth < 3) walk(path.join(d, e.name), depth + 1); }
        else if (depth <= 2) tree.push(rel);
        if (tree.length >= 220) return;
      }
    };
    walk(root, 0);
    if (tree.length) out.push({ title: 'structure', text: 'Files and folders (top levels):\n' + tree.join('\n') });
    const docsFound = tree.filter((p) => /(^|\/)(readme|changelog|contributing|architecture)[^/]*\.(md|txt|rst)$/i.test(p) || /^docs?\/.+\.(md|rst|txt)$/i.test(p)).slice(0, 8);
    for (const p of docsFound) { try { out.push({ title: p, text: fs.readFileSync(path.join(root, p), 'utf8') }); } catch (_) { /* unreadable */ } }
    // Code that carries business logic: controllers and routes (the API), services and domain models (the rules), and the
    // screens and their forms (the UI). Read more of the deeper tree for these, a bounded number of files each.
    const deep = []; const walk2 = (d, depth) => {
      let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
      for (const e of list) { if (skip.has(e.name) || e.name.startsWith('.')) continue; const p = path.join(d, e.name); if (e.isDirectory()) { if (depth < 7) walk2(p, depth + 1); } else deep.push(path.relative(root, p).split(path.sep).join('/')); if (deep.length > 6000) return; }
    };
    walk2(root, 0);
    const notTest = (p) => !/(^|\/)(__tests__|tests?|spec|e2e|mocks?|fixtures?)(\/|$)|\.(test|spec|stories)\./i.test(p);
    const pick = (re, n) => deep.filter((p) => notTest(p) && re.test(p)).slice(0, n);
    /** @type {Array<[RegExp, number, number]>} */
    const groups = [
      [/(controller|router|routes?|handler|resolver|endpoint)[^/]*\.(js|ts|py|kt|java|go|cs|rb|php)$/i, 10, 120],
      [/(^|\/)(services?|domain|usecases?|use-cases|policies|rules|validators?|workflows?)\/[^/]+\.(js|ts|py|kt|java|go|cs|rb|php)$|(service|policy|validator|rules?)\.(js|ts|py|kt|java|go|cs|rb|php)$/i, 12, 160],
      [/(^|\/)(models?|entit(y|ies)|schemas?)\/[^/]+\.(js|ts|py|kt|java|go|cs|rb|php)$|\.prisma$/i, 8, 120],
      [/(^|\/)(pages|views|screens|routes|app)\/.+\.(jsx|tsx|vue|svelte)$|(page|view|screen|form)\.(jsx|tsx|vue|svelte)$/i, 12, 120],
      [/(^|\/)(i18n|locales?|lang|translations?)\/.+\.(json|ya?ml|po)$/i, 3, 200],
    ];
    const taken = new Set();
    for (const [re, n, lines] of groups) for (const p of pick(re, n)) { if (taken.has(p)) continue; taken.add(p); try { out.push({ title: p, text: fs.readFileSync(path.join(root, p), 'utf8').split('\n').slice(0, lines).join('\n') }); } catch (_) { /* unreadable */ } }
    return out;
  }

  /* ---- 2 and 3: the model steps ---- */
  async function ask(system, input, label) {
    stopIfCancelled();
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await deps.llm.complete(system, input, { timeoutMs: 300000 });
        if (r && r.costUsd) st.costUsd = (st.costUsd || 0) + r.costUsd;
        st.calls = (st.calls || 0) + 1; persist();
        return String((r && r.text) || '');
      } catch (e) { lastErr = e; if (cancel) throw e; log(`${label}: ${clip(e.message, 120)}${attempt ? '' : ', trying again'}`); }
    }
    throw lastErr;
  }

  async function extract(docs, lim, lang, map) {
    const valid = new Set(docs.map((d) => d.id));
    const ctx = { docsById: new Map(docs.map((d) => [d.id, d])), services: new Set((map.services || []).map((x) => x.name)), known: sm.knownNames(map), alias: new Map((map.services || []).filter((x) => x.sameAs).map((x) => [x.name, x.sameAs])) };
    const names = (map.services || []).map((x) => `${x.name} (${sm.KIND_LABEL[x.kind] || x.kind})${x.sameAs ? ' = ' + x.sameAs : ''}`);
    const all = []; let dropped = 0, failed = 0, ungrounded = 0, reassigned = 0; const rejected = [];
    const groups = batches(docs, lim.batch);
    let done = 0;
    await pool(groups, 2, async (g, i) => {
      try {
        const out = await ask(EXTRACT_SYSTEM(lang, names), g.map(docBlock).join('\n\n'), `Batch ${i + 1}`);
        const p = parseFacts(out, valid, ctx);
        if (p.bad) { failed++; log(`Batch ${i + 1}: the answer was not readable, skipped`); } else { all.push(...p.facts); dropped += p.dropped; ungrounded += p.ungrounded; reassigned += p.reassigned; rejected.push(...p.rejected); }
      } catch (e) { if (e.cancelled) throw e; failed++; log(`Batch ${i + 1} failed: ${clip(e.message, 120)}`); }
      step('extract', 'running', `${++done} of ${groups.length} batches`);
    });
    if (failed === groups.length && groups.length) throw new Error('The AI did not answer any batch. Check the AI provider under Settings and try again.');
    return { facts: dedupe(all), dropped, failed, batches: groups.length, ungrounded, reassigned, rejected };
  }

  /** Second check, by meaning: each fact with the excerpts it cites, judged yes / partly / no. "no" is dropped. An
   *  answer that cannot be read keeps the facts of its batch (the check removes, it never decides alone that all is well). */
  async function verify(facts, docs) {
    const byId = new Map(docs.map((d) => [d.id, d]));
    const groups = []; for (let i = 0; i < facts.length; i += 25) groups.push(facts.slice(i, i + 25));
    const verdict = new Map(); let failed = 0, done = 0;
    await pool(groups, 2, async (g, gi) => {
      const input = g.map((f, k) => `${k + 1}. ${f.text}${f.term ? ` (term: ${f.term})` : ''}\n${f.src.slice(0, 2).map((id) => { const d = byId.get(id); return d ? `   [${id}] ${clip(excerpt(d.text, f.text + ' ' + (f.term || '')), 900).replace(/\n+/g, ' ')}` : ''; }).filter(Boolean).join('\n')}`).join('\n\n');
      try {
        const out = await ask(VERIFY_SYSTEM, input, `Check ${gi + 1}`);
        const t = out.replace(/```(?:json)?/gi, ''); const a = t.indexOf('{'), b = t.lastIndexOf('}');
        const j = JSON.parse(t.slice(a, b + 1));
        for (const v of Array.isArray(j.v) ? j.v : []) { const f = g[Number(v.i) - 1]; if (f && ['yes', 'partly', 'no'].includes(v.a)) verdict.set(f, v.a); }
      } catch (e) { if (e.cancelled) throw e; failed++; }
      step('verify', 'running', `${++done} of ${groups.length} batches`);
    });
    const kept = facts.filter((f) => verdict.get(f) !== 'no');
    const refuted = facts.filter((f) => verdict.get(f) === 'no').map((f) => ({ ...f, why: 'the cited sources do not say this' }));
    for (const f of kept) if (verdict.has(f)) f.checked = verdict.get(f);
    return { facts: kept, refuted, yes: [...verdict.values()].filter((x) => x === 'yes').length, partly: [...verdict.values()].filter((x) => x === 'partly').length, judged: verdict.size, failed, batches: groups.length };
  }

  function writeFile(rel, content) {
    const target = path.join(kdir(), rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    let existing = null; try { existing = fs.readFileSync(target, 'utf8'); } catch (_) { /* new file */ }
    // The user took the marker off: this version is theirs. The new draft goes beside it.
    const dest = existing != null && !existing.startsWith(MARK) ? target.replace(/\.md$/, '.new.md') : target;
    fs.writeFileSync(dest, content);
    return { path: path.relative(kdir(), dest).split(path.sep).join('/'), kept: dest !== target };
  }

  /** A generated file still on disk as written (its marker in place): an unchanged input need not be written again. */
  const stillOurs = (rel) => { try { return fs.readFileSync(path.join(kdir(), rel), 'utf8').startsWith(MARK); } catch (_) { return false; } };

  async function writeAll(docs, facts, lang, map, cache = {}) {
    const byId = new Map(docs.map((d) => [d.id, d]));
    const valid = new Set(byId.keys());
    const known = sm.knownNames(map);
    const ctx = { date: new Date(now()).toISOString().slice(0, 10), docs: docs.length };
    /** @type {any} */
    const written = [];
    const line = (f) => `- [service: ${f.service || SHARED}${f.layer ? ' | layer: ' + f.layer : ''}] ${f.text}${f.term ? ` (term: \`${f.term}\`)` : ''} ${f.src.map((x) => '[' + x + ']').join('')}`;
    /** @type {any[]} */
    const jobs = OUTPUTS.filter((o) => facts.some((f) => o.types.includes(f.type))).map((o) => ({ ...o, system: WRITE_SYSTEM(o.title, o.ask, lang), facts: facts.filter((f) => o.types.includes(f.type)) }));
    // One file per service with everything known about it, so a tester (and an agent) never has to separate them.
    for (const s of servicesToWrite(map, facts)) {
      const own = facts.filter((f) => f.service === s.name || (f.type === 'integration' && norm(f.text).includes(norm(s.name.split('/').pop()))));
      jobs.push({ file: `product/service-${sm.core(s.name) || slugOf(s.name)}.md`, title: `Service: ${s.name}`, system: SERVICE_SYSTEM(s.name, sm.KIND_LABEL[s.kind] || s.kind, lang), facts: own, service: s.name });
    }
    let n = 0; let ungrounded = 0;
    for (const o of jobs) {
      stopIfCancelled();
      const input = o.facts.map(line).join('\n');
      const h = sha(o.system + '\n' + input);
      if (cache.next) cache.next[o.file] = h;
      if (cache.prev && cache.prev[o.file] === h && stillOurs(o.file)) { n++; written.push({ title: o.title, path: o.file, facts: o.facts.length, kept: false, service: o.service || '', unchanged: true }); continue; }
      step('write', 'running', `${o.title} (${++n} of ${jobs.length})`);
      try {
        const md = await ask(o.system, clip(input, 60000), o.title);
        const c = checkCitations(md, valid, byId, known);
        if (c.text.length < 40) { log(`${o.title}: nothing usable came back`); continue; }
        ungrounded += c.ungrounded;
        if (c.removed || c.unsourced || c.ungrounded) log(`${o.title}: removed ${c.removed} unknown source id(s), ${c.unsourced} unsourced line(s), ${c.ungrounded} line(s) naming something its sources do not`);
        const w = writeFile(o.file, header(o.title, ctx) + c.text + sourcesIndex(c.cited, byId) + '\n');
        if (w.kept && cache.next) delete cache.next[o.file];
        written.push({ title: o.title, path: w.path, facts: o.facts.length, kept: w.kept, service: o.service || '' });
      } catch (e) { if (e.cancelled) throw e; log(`${o.title} failed: ${clip(e.message, 120)}`); }
    }
    written.ungrounded = ungrounded;
    return written;
  }

  /** What is known and what is not, per service: written without a model, so an agent knows where the gaps are. */
  function writeGaps(map, facts, ctx) {
    const rows = coverage(map, facts);
    if (!rows.length) return null;
    const lines = rows.map((r) => {
      const miss = r.missing.length ? `nothing found about ${r.missing.join(', ')}. For these, an expected result is an open question, not an assumption.` : 'every part covered.';
      return `- **${r.service}** (${r.kind}): ${r.facts} fact(s). ${miss}`;
    });
    const w = writeFile('product/gaps.md', `${MARK}\n# What the sources do not say\n\n> Generated by Flawtrace onboarding on ${ctx.date}. Per service: which parts of its purpose, rules, flows and terms no source covers.\n\n${lines.join('\n')}\n`);
    return { title: 'What the sources do not say', path: w.path, kept: w.kept };
  }

  async function digest(written, lang, map, cache = {}) {
    const parts = [];
    const svc = sm.briefLines(map);
    if (svc.length) parts.push('Services (read from the code):\n' + svc.map((x) => '- ' + x).join('\n'));
    for (const w of written) { try { parts.push(fs.readFileSync(path.join(kdir(), w.path), 'utf8').replace(/<!--[\s\S]*?-->/g, '').split('\n## Sources')[0]); } catch (_) { /* skip */ } }
    if (!parts.length) return null;
    const h = sha(DIGEST_SYSTEM(lang) + parts.join('\n\n'));
    if (cache.next) cache.next['product/digest.md'] = h;
    if (cache.prev && cache.prev['product/digest.md'] === h && stillOurs('product/digest.md')) return { title: 'Briefing for every agent', path: 'product/digest.md', kept: false, unchanged: true };
    const text = clip(await ask(DIGEST_SYSTEM(lang), clip(parts.join('\n\n'), 30000), 'Digest'), 1800).replace(/\[S\d+\]/g, '');
    const w = writeFile('product/digest.md', `${MARK}\n${text}\n`);
    return { title: 'Briefing for every agent', path: w.path, kept: w.kept };
  }

  /* ---- the run ---- */
  async function run(opts) {
    const lim = DEPTH[opts.depth] || DEPTH.standard;
    const lang = LANG(opts.language);
    try {
      step('scan', 'running');
      const sc = await scan(opts, lim);
      fs.mkdirSync(workDir, { recursive: true });
      try { fs.writeFileSync(path.join(workDir, 'corpus.json'), JSON.stringify(sc.docs)); } catch (_) { /* optional */ }
      st.scan = { docs: sc.docs.length, chars: sc.chars, counts: sc.counts };
      const calls = batches(sc.docs, lim.batch).length + Math.ceil(lim.docs * 2.2 / 25) + OUTPUTS.length + Math.min(MAX_SERVICE_FILES, sc.map.services.length) + 1;
      st.map = { services: sc.map.services.length, edges: sc.map.edges.length, names: sc.map.services.map((x) => ({ name: x.name, kind: x.kind, screens: x.uiRoutes.length, endpoints: x.endpoints.length })) };
      st.scan.estimatedCalls = calls;
      step('scan', 'done', `${sc.docs.length} documents (${Object.entries(sc.counts).map(([k, v]) => v + ' ' + k).join(', ') || 'none'})`);
      if (!sc.docs.length) throw new Error('The scan found nothing to learn from. Connect Jira, Confluence or a repository under Sources, or add documents to the knowledge folder.');
      if (opts.scanOnly) { st.status = 'done'; st.finishedAt = now(); st.scanOnly = true; log(`Scan only: about ${calls} model calls would be needed.`); persist(); return; }

      // What the earlier run already knows. A change of language, services or the extraction prompt starts over.
      const sig = sha(EXTRACT_SYSTEM(lang, (sc.map.services || []).map((x) => x.name).sort()));
      let prev = null;
      if (!opts.full) { try { prev = JSON.parse(fs.readFileSync(path.join(workDir, 'cache.json'), 'utf8')); } catch (_) { prev = null; } }
      if (prev && (prev.v !== CACHE_V || prev.sig !== sig)) { log('The language, the services or the extraction changed since the last run: everything is read again.'); prev = null; }
      if (prev) { sc.docs = stableIds(sc.docs, Object.fromEntries(Object.entries(prev.docs || {}).map(([k, v]) => [k, v.id]))); try { fs.writeFileSync(path.join(workDir, 'corpus.json'), JSON.stringify(sc.docs)); } catch (_) { /* optional */ } }
      const keyOf = new Map(sc.docs.map((d) => [d.id, docKey(d)]));
      const idOf = new Map(sc.docs.map((d) => [docKey(d), d.id]));
      const hashOf = new Map(sc.docs.map((d) => [docKey(d), sha((d.service || '') + '\n' + d.text)])); // a document filed under another service is read again
      let reused = [], fresh = sc.docs;
      if (prev) {
        const same = (k) => prev.docs[k] && prev.docs[k].hash === hashOf.get(k);
        fresh = sc.docs.filter((d) => !same(docKey(d)));
        reused = (prev.facts || []).filter((f) => (f.srcKeys || []).length && f.srcKeys.every((k) => idOf.has(k) && same(k))).map(({ srcKeys, ...f }) => ({ ...f, src: srcKeys.map((k) => idOf.get(k)) }));
        st.incremental = { changed: fresh.length, unchanged: sc.docs.length - fresh.length, reusedFacts: reused.length, removed: Object.keys(prev.docs).filter((k) => !idOf.has(k)).length };
        log(`Incremental: ${fresh.length} new or changed document(s), ${sc.docs.length - fresh.length} unchanged (${reused.length} fact(s) kept), ${st.incremental.removed} gone.`);
      }

      step('extract', 'running');
      const ex = fresh.length ? await extract(fresh, lim, lang, sc.map) : { facts: [], dropped: 0, ungrounded: 0, reassigned: 0, failed: 0, rejected: [] };
      const newFacts = ex.facts;
      ex.facts = dedupe([...reused, ...newFacts]);
      st.facts = { count: ex.facts.length, dropped: ex.dropped, ungrounded: ex.ungrounded, reassigned: ex.reassigned, failedBatches: ex.failed };
      try { fs.writeFileSync(path.join(workDir, 'facts.json'), JSON.stringify(ex.facts)); fs.writeFileSync(path.join(workDir, 'rejected.json'), JSON.stringify(ex.rejected)); } catch (_) { /* optional */ }
      step('extract', 'done', `${prev ? `${newFacts.length} new from ${fresh.length} changed document(s), ${reused.length} kept; ` : ''}${ex.facts.length} facts${ex.dropped ? `, ${ex.dropped} without a source` : ''}${ex.ungrounded ? `, ${ex.ungrounded} naming something the sources do not` : ''}${ex.reassigned ? `, ${ex.reassigned} moved to their own service` : ''}${ex.failed ? `, ${ex.failed} batch(es) failed` : ''}`);
      if (!ex.facts.length) throw new Error('No facts could be taken from the sources. Try a different AI provider or a smaller scope.');

      if (opts.verify !== false) {
        step('verify', 'running');
        // Facts kept from the earlier run were checked then: only the new ones are judged now.
        const toCheck = ex.facts.filter((f) => !f.checked);
        const vf = await verify(toCheck, sc.docs);
        const out = new Set(vf.refuted.map((f) => f.text));
        vf.facts = ex.facts.filter((f) => f.checked || !out.has(f.text));
        for (const f of toCheck) if (!f.checked) f.checked = 'unread'; // the AI gave no readable verdict: not asked again next time
        ex.facts = vf.facts;
        st.facts.count = vf.facts.length; st.facts.refuted = vf.refuted.length; st.facts.verified = vf.judged ? Math.round(((vf.yes + vf.partly) / vf.judged) * 100) / 100 : null;
        try { fs.writeFileSync(path.join(workDir, 'facts.json'), JSON.stringify(ex.facts)); fs.writeFileSync(path.join(workDir, 'rejected.json'), JSON.stringify([...ex.rejected, ...vf.refuted])); } catch (_) { /* optional */ }
        step('verify', 'done', vf.judged ? `${vf.yes} confirmed, ${vf.partly} in part, ${vf.refuted.length} removed as not what the source says${vf.failed ? `, ${vf.failed} batch(es) not checked` : ''}` : 'not checked: the AI gave no readable answer');
        if (!ex.facts.length) throw new Error('No fact passed the check against its sources.');
      }

      // What people marked wrong (Onboarding → Check facts) never comes back, however often the sources are read again.
      const wrong = new Set(Object.entries(readReviews()).filter(([, r]) => r.verdict === 'wrong').map(([id]) => id));
      if (wrong.size) {
        const before = ex.facts.length;
        ex.facts = ex.facts.filter((f) => !wrong.has(factId(f)));
        st.facts.byPeople = before - ex.facts.length; st.facts.count = ex.facts.length;
        if (st.facts.byPeople) { log(`${st.facts.byPeople} fact(s) marked wrong by people left out.`); try { fs.writeFileSync(path.join(workDir, 'facts.json'), JSON.stringify(ex.facts)); } catch (_) { /* optional */ } }
      }

      step('write', 'running');
      const outHashes = {};
      /** @type {any} */
      const written = await writeAll(sc.docs, ex.facts, lang, sc.map, { prev: prev && prev.outputs, next: outHashes });
      if (!written.length) throw new Error('No document could be written. Check the AI provider under Settings.');
      const gaps = writeGaps(sc.map, ex.facts, { date: new Date(now()).toISOString().slice(0, 10) });
      if (gaps) written.push(gaps);
      st.quality = { ungroundedLines: written.ungrounded || 0, coverage: coverage(sc.map, ex.facts, sc.docs) };
      step('write', 'done', `${written.length} document(s)${written.ungrounded ? `, ${written.ungrounded} unsupported line(s) removed` : ''}`);

      step('digest', 'running');
      let d = null; try { d = await digest(written, lang, sc.map, { prev: prev && prev.outputs, next: outHashes }); } catch (e) { if (e.cancelled) throw e; log('Briefing skipped: ' + clip(e.message, 120)); }
      if (d) written.push(d);
      step('digest', d ? 'done' : 'failed', d ? '' : 'skipped');

      try {
        fs.writeFileSync(path.join(workDir, 'cache.json'), JSON.stringify({ v: CACHE_V, sig, at: now(),
          docs: Object.fromEntries(sc.docs.map((x) => [docKey(x), { id: x.id, hash: hashOf.get(docKey(x)) }])),
          facts: ex.facts.map((f) => ({ ...f, srcKeys: f.src.map((id) => keyOf.get(id)).filter(Boolean) })), outputs: outHashes }));
      } catch (_) { /* the next run is a full one */ }
      st.outputs = written; st.status = 'done'; st.finishedAt = now(); st.finishedBy = 'completed'; log('Finished.');
    } catch (e) {
      st.status = e.cancelled ? 'cancelled' : 'failed'; st.error = e.cancelled ? '' : clip(e.message, 300); st.finishedAt = now();
      for (const s of st.steps) if (s.status === 'running') s.status = e.cancelled ? 'cancelled' : 'failed';
      log(e.cancelled ? 'Stopped.' : 'Failed: ' + st.error);
    } finally { running = null; persist(); }
  }

  function start(opts = {}) {
    if (running) throw Object.assign(new Error('Onboarding is already running.'), { status: 409 });
    cancel = false;
    st = { status: 'running', startedAt: now(), finishedAt: 0, costUsd: 0, calls: 0, error: '', log: [], outputs: st.outputs || [], options: { depth: DEPTH[opts.depth] ? opts.depth : 'standard', language: String(opts.language || 'auto').slice(0, 40), scanOnly: !!opts.scanOnly, verify: opts.verify !== false, full: !!opts.full },
      steps: [['scan', 'Read the sources'], ['extract', 'Take out facts'], ...(opts.verify === false ? [] : [['verify', 'Check facts against their sources']]), ['write', 'Write the knowledge files'], ['digest', 'Write the briefing']].map(([key, label]) => ({ key, label, status: 'pending', note: '' })) };
    if (opts.scanOnly) st.steps = st.steps.slice(0, 1);
    persist();
    running = run({ depth: st.options.depth, language: st.options.language, scanOnly: !!opts.scanOnly, verify: opts.verify !== false, full: !!opts.full });
    return view();
  }

  function stop() { if (!running) throw Object.assign(new Error('Nothing is running.'), { status: 409 }); cancel = true; return view(); }

  /** Generated and hand-kept files in product/ and lessons/, for the UI. */
  function files() {
    const out = [];
    for (const sub of ['product', 'lessons']) {
      let list = []; try { list = fs.readdirSync(path.join(kdir(), sub)); } catch (_) { continue; }
      for (const n of list.filter((x) => /\.md$/.test(x))) {
        const p = path.join(kdir(), sub, n);
        let head = ''; try { head = fs.readFileSync(p, 'utf8').slice(0, 60); } catch (_) { /* skip */ }
        out.push({ path: sub + '/' + n, bytes: fs.statSync(p).size, generated: head.startsWith(MARK), modified: fs.statSync(p).mtimeMs });
      }
    }
    try { const p = path.join(kdir(), 'services', 'map.md'); const stt = fs.statSync(p); out.unshift({ path: 'services/map.md', bytes: stt.size, generated: true, modified: stt.mtimeMs }); } catch (_) { /* no map yet */ }
    return out;
  }
  function readFile(rel) {
    const r = String(rel || '');
    if (!/^(product|lessons)\/[\w.-]+\.md$/.test(r) && r !== 'services/map.md') throw Object.assign(new Error('Not an onboarding file.'), { status: 400 });
    try { return fs.readFileSync(path.join(kdir(), r), 'utf8'); } catch (_) { throw Object.assign(new Error('Not found'), { status: 404 }); }
  }

  function view() {
    const s = deps.sources.status();
    // Only the team's own documents count: the files shipped with the app and the generated ones are not a source.
    const own = deps.sources.knowledgeFiles().files.filter((f) => !/^(product|lessons)\//.test(f.path) && !(SHIPPED.has(path.basename(f.path)) && !f.path.includes('/'))).length;
    return { ...st, running: !!running, files: files(), sources: { jira: s.jira, confluence: s.confluence, repos: s.repos, api: s.api, knowledge: own }, reviews: reviewStats(), llm: deps.llm.current ? deps.llm.current().id : '' };
  }

  return { start, stop, view, readFile, files, scan, buildMap, mappingView, saveMapping, factsList, reviewFact, _state: () => st, whenDone: () => running };
}

const MAX_SERVICE_FILES = 10;
const slugOf = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);

/** Services worth a file of their own: the ones with at least three facts, the busiest first. */
function servicesToWrite(map, facts) {
  return ((map && map.services) || []).map((s) => ({ ...s, n: facts.filter((f) => f.service === s.name).length })).filter((s) => s.n >= 3).sort((a, b) => b.n - a.n).slice(0, MAX_SERVICE_FILES);
}

/** Per service: how many facts, and which of purpose, rules, flows, terms (and screens for a UI) no fact covers. */
/** docs (optional): the documents read, for the date of the newest one about each service. */
function coverage(map, facts, docs = []) {
  const newest = (names) => docs.filter((d) => names.includes(d.service) && d.updated).reduce((m, d) => Math.max(m, d.updated), 0) || null;
  const rows = [];
  const want = (kind) => ['purpose', 'rule', 'flow', 'term'].concat(/ui/.test(kind) ? ['screen'] : []);
  const label = { purpose: 'its purpose', rule: 'business rules', flow: 'flows', term: 'terms', screen: 'screens' };
  for (const s of ((map && map.services) || []).filter((x) => !x.sameAs)) {
    const mine = facts.filter((f) => f.service === s.name);
    const alias = ((map.services || []).find((x) => x.sameAs === s.name) || {}).name;
    const all = mine.concat(alias ? facts.filter((f) => f.service === alias) : []);
    rows.push({ service: s.name, kind: sm.KIND_LABEL[s.kind] || s.kind, facts: all.length, newest: newest([s.name, alias].filter(Boolean)), missing: want(s.kind).filter((t) => !all.some((f) => f.type === t)).map((t) => label[t]) });
  }
  if (facts.some((f) => f.service === SHARED)) {
    const sh = facts.filter((f) => f.service === SHARED || !f.service);
    rows.push({ service: 'whole product', kind: 'shared', facts: sh.length, missing: ['purpose'].filter((t) => !facts.some((f) => f.type === t)).map(() => 'what the product is for') });
  }
  return rows;
}

/** Which service a repository file belongs to: the package of a monorepo whose folder holds it, else the repository. */
function serviceOfFile(map, repo, file) {
  const own = ((map && map.services) || []).filter((s) => s.repo === repo);
  if (own.length === 1) return own[0].name;
  const hit = own.filter((s) => s.path && s.path !== '.' && (file === s.path || String(file).startsWith(s.path + '/'))).sort((a, b) => b.path.length - a.path.length)[0];
  return hit ? hit.name : '';
}

/** Runs fn over items with at most n at a time. */
async function pool(items, n, fn) {
  let i = 0; let err = null;
  const worker = async () => { while (i < items.length && !err) { const k = i++; try { await fn(items[k], k); } catch (e) { err = e; } } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  if (err) throw err;
}

module.exports = { excerpt, VERIFY_SYSTEM, create, batches, parseFacts, dedupe, checkCitations, sourcesIndex, docBlock, anchors, grounded, coverage, servicesToWrite, serviceOfFile, OUTPUTS, MARK, TYPES, DEPTH };
