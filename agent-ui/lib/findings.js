// What the tester has to decide about after a Full test: one item per problem, the surest ones first.
//
// Pure, no model. Nothing is ever dropped: a failed line is either an item of its own or listed inside the item of its
// cause. Results of different layers are never merged (a wrong merge would hide a defect, and autotests are written per
// layer); the ones that look like the same problem are only pointed at each other.

/* ---------------------------------------------- UI: failed lines grouped by cause ---------------------------------------------- */

const FAIL = /^\s*\[([sa]\d+)\]\s*FAIL\b[\s—:-]*(.*)$/i;
const CLOSING = /^--- KONIEC TREŚCI ---[\s\S]*$/m;
const HEAD = /^(?:#{3,4}\s*)?(?:\*\*)?(\d+)[.)]\s+(.*)$/;
const plain = (s) => String(s || '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();

/** "a28-a30, s4" -> ['a28', 'a29', 'a30', 's4'] */
function refs(text) {
  const out = [];
  for (const m of String(text).matchAll(/\b([as])(\d+)\b(?:\s*[-–—]\s*([as])?(\d+)\b)?/g)) {
    const from = +m[2], to = m[4] && (!m[3] || m[3] === m[1]) ? +m[4] : from;
    if (to >= from && to - from <= 60) for (let i = from; i <= to; i++) out.push(m[1] + i);
    else out.push(m[1] + m[2]);
  }
  return [...new Set(out)];
}

/** The numbered findings of a UI report: the headline without its references, the lines it names, and the whole text. */
function uiFindings(report) {
  const sec = (String(report || '').replace(CLOSING, '').split(/^##\s*Findings\b[^\n]*\n/im)[1] || '').split(/^##\s/m)[0];
  const out = [];
  let cur = null, over = false;
  for (const line of sec.split('\n')) {
    const h = line.match(HEAD);
    if (over) break;
    if (h) {
      const head = plain(h[2]);
      const tail = head.match(/\s*\(([^()]*\b[as]\d+\b[^()]*)\)\s*[.:]?$/);
      // Also a group that holds only line references anywhere in the headline: "1. (a6, a7) Rejected codes ...".
      const only = /\s*\(((?:\s*(?:,|;|and|&|[–—-]|[as]\d+))+)\s*\)/gi;
      const title = tail ? head.slice(0, tail.index) : head;
      const inner = [...title.matchAll(only)].map((m) => m[1]).join(',');
      cur = { title: title.replace(only, '').trim(), refs: refs((tail ? tail[1] : '') + ',' + inner), text: line };
      out.push(cur);
    } else if (/^\*\*[^*]+\*\*:?\s*$/.test(line) || /^#/.test(line)) over = out.length > 0; // the list has ended: "**Notes**", "**SKIPPED (API)**"
    else if (cur && line.trim()) cur.text += '\n' + line;
  }
  return out;
}

const CUT = (s, n) => String(s).slice(0, n);

/** Failed lines of a UI report as items. A line no finding explains stays an item of its own. */
/** "Screenshot: fail-<n>.jpeg" at the end of a FAIL line: the failure screenshot the agent saved (lib/ui-budget.js). */
const SHOT = /\s*\(?\bScreenshot:\s*fail-0*(\d{1,4})\.(?:jpe?g|png)\)?\.?/gi;
function uiItems(report, clip = CUT) {
  const fails = new Map();
  const shots = new Map(); // ref -> file names
  for (const l of String(report || '').split('\n')) {
    const m = l.match(FAIL);
    if (!m) continue;
    const ref0 = m[1].toLowerCase();
    for (const x of (m[2] || '').matchAll(SHOT)) shots.set(ref0, [...(shots.get(ref0) || []), `fail-${Number(x[1])}.jpeg`]);
    m[2] = (m[2] || '').replace(SHOT, '');
    const ref = ref0, text = (m[2] || m[1]).trim(), had = fails.get(ref);
    fails.set(ref, { ref, text: had ? had.text + ' / ' + text : text }); // a number used twice: both texts stay
  }
  if (!fails.size) return [];
  const shotsOf = (refs) => { const s = [...new Set(refs.flatMap((r) => shots.get(r) || []))]; return s.length ? { shots: s } : {}; };
  const groups = uiFindings(report).map((f) => ({ ...f, members: f.refs.filter((r) => fails.has(r)) })).filter((g) => g.title && g.members.length);
  const of = (ref) => groups.filter((g) => g.members.includes(ref));
  // A failed step belongs to the causes of its failed checks, but only when every one of those checks is explained.
  for (const ref of fails.keys()) {
    if (ref[0] !== 's' || of(ref).length) continue;
    const checks = [...fails.values()].filter((f) => f.ref[0] === 'a' && new RegExp('\\(after ' + ref + '\\)', 'i').test(f.text)).map((f) => f.ref);
    if (checks.length && checks.every((c) => of(c).length)) for (const g of groups) if (checks.some((c) => g.members.includes(c))) g.members.push(ref);
  }
  const ids = new Set();
  /** @type {any[]} */
  const out = groups.map((g) => {
    let id = 'ui:' + (g.members.find((m) => !ids.has('ui:' + m)) || g.members[0]);
    for (let n = 2; ids.has(id); n++) id = 'ui:' + g.members[0] + '-' + n;
    ids.add(id);
    return { id, layer: 'ui', title: clip(g.title, 160), detail: '', text: clip(g.text, 1500), members: g.members.map((r) => ({ ref: r, text: clip(fails.get(r).text, 300) })), ...shotsOf(g.members) };
  });
  for (const f of fails.values()) if (!of(f.ref).length) out.push({ id: 'ui:' + f.ref, layer: 'ui', title: clip(f.text, 160), detail: '', text: clip(f.text, 1500), ...shotsOf([f.ref]) });
  return out;
}

/* ---------------------------------------------- confidence and severity ---------------------------------------------- */

const SEV = ['critical', 'high', 'medium', 'low'];
// Agents write it in front ("High: …", "[Major] …") or at the end: "… (HIGH)", "… (money, high priority)". A plain
// "(low)" at the end may be a word of the product, so there it takes capitals or the word priority, severity or risk.
const SEV_FIRST = /^\W*(critical|high|major|medium|minor|low)\b(?:\s*[:\]]|\s+[—–-]\s)/i;
const SEV_LAST = /(\(|,\s*)(?:(CRITICAL|HIGH|MAJOR|MEDIUM|MINOR|LOW)|([Cc]ritical|[Hh]igh|[Mm]ajor|[Mm]edium|[Mm]inor|[Ll]ow)[ -](?:priority|severity|risk))\)\s*\.?\s*$/;
function severityOf(title) {
  const t = String(title || ''), first = t.match(SEV_FIRST), last = first ? null : t.match(SEV_LAST);
  const s = first ? first[1].toLowerCase() : last ? (last[2] || last[3]).toLowerCase() : '';
  return s === 'major' ? 'high' : s === 'minor' ? 'low' : s;
}

/**
 * The same for a page finding: from the replay of its failed lines (meta.confirm, lib/ui-confirm.js) and from the second
 * agent, not from what the report claims.
 */
function uiConfidence(item, meta) {
  const refs = new Set([...(item.members || []).map((m) => m.ref), String(item.id).replace(/^ui:/, '').replace(/-\d+$/, '')]);
  const results = new Set(((meta && meta.confirm && meta.confirm.fails) || []).filter((f) => refs.has(f.ref)).map((f) => f.result));
  if (/^\s*Verifier:/m.test(item.text || '')) return { confidence: 'check', why: 'The second agent doubts it.' };
  if (results.has('not reproduced')) return { confidence: 'check', why: 'It did not happen again when the app repeated the steps.' };
  if (results.has('reproduced')) return { confidence: 'confirmed', why: 'The app repeated the steps and the page showed the same.' };
  return { confidence: 'likely', why: results.has('no evidence') ? 'The failure quotes no text that the page showed, so a repeat could not check it.' : results.has('not reached') ? 'The repeat of the steps did not get this far.' : 'The steps were not repeated.' };
}

/** The title without its severity (shown beside it) and the detail without the agent's internal Polish phrase. */
function titleOf(title) {
  const t = String(title || '');
  if (!severityOf(t)) return t;
  if (!SEV_FIRST.test(t)) return t.replace(SEV_LAST, (_, before) => (before === '(' ? '' : ')')).trim();
  const rest = t.replace(/^\W*\w+\b(?:\s*[:\]]|\s+[—–-]\s)\W*?(?=[\p{L}\p{N}\x22\x27`]|$)/u, '').trim();
  return rest ? rest[0].toUpperCase() + rest.slice(1) : t;
}
const english = (s) => String(s || '').replace(/potwierdzon[eya] retestem/gi, 'confirmed by a retest').replace(/wyliczone:/gi, 'computed:');

/**
 * How far an API error can be trusted, from the run's own call log and not from what the agent claims:
 * confirmed = a retest it names was really made, against the same endpoint, and answered with the same status;
 * check = nothing in the log supports it, or the agent itself does not call it a product defect; likely = the rest.
 */
function apiConfidence(e, calls) {
  if (e.kind && !/PRODU[KC]T/i.test(e.kind)) return { confidence: 'check', why: 'The agent does not call it a product defect.' };
  if (!calls) return { confidence: 'likely', why: '' };
  const text = [e.actual, e.expected, e.step].join(' ');
  const cited = [...new Set(text.match(/\bc\d+\b/g) || [])].filter((r) => calls[r]);
  if (!cited.length) return { confidence: 'check', why: 'It cites no call of this run.' };
  if (cited.every((r) => (calls[r].response || {}).status === 429 && !(calls[r].args || {}).return_429)) return { confidence: 'check', why: 'The application only limited the pace of the test (429, too many requests).' };
  const again = new Set([...text.matchAll(/retest\w*\s*((?:\[?c\d+\]?[\s,]*)+)/gi)].flatMap((m) => m[1].match(/c\d+/g)));
  const status = (r) => (calls[r].response || {}).status;
  const same = cited.some((r) => again.has(r) && status(r) != null && cited.some((o) => !again.has(o) && calls[o].endpoint === calls[r].endpoint && status(o) === status(r)));
  return same ? { confidence: 'confirmed', why: 'The call was repeated and returned the same status.' } : { confidence: 'likely', why: 'No matching repeat of the call in the log.' };
}

/* ---------------------------------------------- the same problem in another phase ---------------------------------------------- */

const STOP = new Set(('the a an and or of in on at to is are was were be it its that this with for not no as by from after before than instead should must does did has have had '
  + 'expected got seen response returns returned shows showed page task code src body status existing behaviour current only still any all one two').split(' '));
const words = (s) => new Set(plain(s).toLowerCase().replace(/\b[acs]\d+\b/g, ' ').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/(?:ies|es|s|ed|ing)$/, '') || w));

/** Pairs of texts that are each other's closest and clearly stand out: [[i, j, score]]. */
function pairs(a, b, { min = 0.2, lead = 1.2 } = {}) {
  const A = a.map(words), B = b.map(words), all = [...A, ...B];
  const idf = (w) => Math.log((all.length + 1) / (1 + all.filter((s) => s.has(w)).length)) + 0.1;
  const norm = (s) => Math.sqrt([...s].reduce((n, w) => n + idf(w) ** 2, 0)) || 1;
  const sim = A.map((x) => B.map((y) => [...x].filter((w) => y.has(w)).reduce((n, w) => n + idf(w) ** 2, 0) / (norm(x) * norm(y))));
  const out = [];
  sim.forEach((row, i) => row.forEach((s, j) => {
    const rest = [...row.filter((_, k) => k !== j), ...sim.map((r) => r[j]).filter((_, k) => k !== i)];
    if (s >= min && rest.every((r) => s >= r * lead)) out.push([i, j, s]);
  }));
  return out;
}

const RANK = { confirmed: 0, likely: 1, check: 2 };
const rank = (c) => (c in RANK ? RANK[c] : 1);
const sevRank = (s) => (s ? SEV.indexOf(s) : 1.5); // unknown: between high and medium

/**
 * Links and order. items: API and UI items (with `text`); statics: the findings of the review, from staticTexts().
 * Adds `also: [{ id?, title }]` and returns the items, surest and most serious first. `text` is dropped from the result.
 */
function review(items, statics = []) {
  const list = items.map((i) => ({ ...i, also: [] }));
  const full = (x) => x.title + ' ' + (x.text || '');
  const api = list.filter((i) => i.layer === 'api'), ui = list.filter((i) => i.layer === 'ui');
  for (const [i, j] of pairs(api.map(full), ui.map(full))) {
    api[i].also.push({ id: ui[j].id, title: 'UI: ' + ui[j].title });
    ui[j].also.push({ id: api[i].id, title: 'API: ' + api[i].title });
  }
  for (const side of [api, ui]) for (const [i, j] of pairs(side.map(full), statics.map(full))) side[i].also.push({ title: statics[j].ref + ': ' + statics[j].title });
  list.sort((x, y) => rank(x.confidence) - rank(y.confidence) || sevRank(x.severity) - sevRank(y.severity));
  return list.map(({ text, also, ...i }) => (also.length ? { ...i, also } : i));
}

/** The numbered findings of a Static review. */
function staticTexts(report) {
  const sec = (String(report || '').split(/^## Findings[^\n]*\n/m)[1] || '').split(/^## /m)[0];
  return sec.split(/^(?=\d+\. \[)/m).map((t) => t.match(/^(\d+)\. (?:\[[^\]]*\]\s*)*([^\n]*)/)).filter(Boolean).map((m) => ({ ref: 'Static #' + m[1], title: m[2].trim(), text: m.input }));
}

module.exports = { refs, uiFindings, uiItems, apiConfidence, uiConfidence, severityOf, titleOf, english, pairs, review, staticTexts };
