// @ts-check
// Scores the reports of a Full test against the seeded defects of the benchmark (eval/expected.js).
// Pure: no model, no network. Used by scripts/eval.js after a live run and by test/eval.test.js.
//
//   findings(layer, report)  -> the finding texts of one phase report (only what the phase claims is wrong)
//   score({ BENCH-1: { static, whitebox, api, ui }, ... }, expected) -> recall, per phase, false alarms, extra findings
const { sections } = require('./pipeline');
const rf = require('./report-format');
const F = require('./findings');

const LAYERS = ['static', 'whitebox', 'api', 'ui'];

/** A machine-readable block, when the report has one: ```json {"findings":[{"title":..,"detail":..}]} ```. */
function jsonFindings(report) {
  const m = String(report || '').match(/```json\s*([\s\S]*?)```/i);
  if (!m) return null;
  try {
    const d = JSON.parse(m[1]);
    const list = Array.isArray(d) ? d : Array.isArray(d.findings) ? d.findings : null;
    if (!list) return null;
    return list.map((f) => (typeof f === 'string' ? f : Object.values(f).filter((v) => typeof v === 'string' || typeof v === 'number').join('\n'))).filter(Boolean);
  } catch (_) { return null; }
}

/** Numbered or bulleted items of a block of text; a line that does not start an item continues the previous one. */
function items(text, start = /^\s*(?:\d+[.)]|[-*])\s+/) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    if (start.test(line)) out.push(line.replace(start, '').trim());
    else if (out.length) out[out.length - 1] += '\n' + line.trim();
  }
  return out.filter((t) => !/^none\.?$/i.test(t));
}

function staticFindings(report) {
  const s = sections(report);
  const f = items(s.findings);
  const q = items(s['open questions']);
  return [...f, ...q];
}

function whiteboxFindings(report) {
  const v = rf.parseAnalysis(String(report || ''), '');
  const out = v.cases.map((c) => [c.title, c.actual, c.expected, c.impact, c.proof].filter(Boolean).join('\n'));
  if (v.outside && !/^(brak|none|nic|-)\b/i.test(v.outside)) out.push(v.outside);
  if (v.integration && /błąd|nie |break|ignor|brak|missing|wrong|forgot|pomin/i.test(v.integration)) out.push(v.integration);
  return out;
}

const apiErrors = (v) => (v.errors || []).filter((e) => !/KONFIGURACJA|CONFIG/i.test(e.kind || ''))
  .map((e) => [e.title, e.endpoint, e.expected && 'expected: ' + e.expected, e.actual && 'got: ' + e.actual, e.gate].filter(Boolean).join('\n'));

function apiFindings(report) {
  const v = rf.parseReport('execution', String(report || ''), '');
  if (!v) return [];
  const errs = apiErrors(v);
  const bad = (v.steps || []).filter((s) => s.bad).map((s) => s.text);
  return [...errs, ...bad];
}

function uiFindings(report) {
  const text = String(report || '');
  const fails = text.split('\n').filter((l) => /^\s*\[[sa]\d+\]\s*FAIL\b/i.test(l)).map((l) => l.trim());
  const s = sections(text.replace(/^--- KONIEC TREŚCI ---[\s\S]*$/m, ''));
  const f = s.findings ? items(s.findings).length ? items(s.findings) : [s.findings].filter((t) => !/^none\.?$/i.test(t.trim())) : [];
  return [...fails, ...f];
}

/** The finding texts of one phase. A JSON block wins over the text, so the scorer follows the reports as they improve. */
function findings(layer, report) {
  if (!report) return [];
  const j = jsonFindings(report);
  if (j) return j;
  if (layer === 'static') return staticFindings(report);
  if (layer === 'whitebox') return whiteboxFindings(report);
  if (layer === 'api') return apiFindings(report);
  if (layer === 'ui') return uiFindings(report);
  return [];
}

/**
 * What a person really has to read: one entry per problem. findings() above feeds recall, so it takes every line where a
 * defect could be named; as a count it is wrong (a "Before:" bullet or a failed API step repeats its error).
 * Open questions of the Static review ask the author something, they claim no defect, so they are not counted here.
 */
function problems(layer, report) {
  if (!report) return [];
  const j = jsonFindings(report);
  if (j) return j;
  if (layer === 'static') return items(sections(report).findings, /^\d+[.)]\s+/);
  if (layer === 'api') { const v = rf.parseReport('execution', String(report), ''); return apiErrors(v || {}); }
  if (layer === 'ui') return F.uiItems(report).map((i) => [i.title, i.text, ...(i.members || []).map((m) => m.text)].join('\n'));
  return findings(layer, report);
}

const matches = (rule, text) => rule.match.some((alt) => alt.every((re) => re.test(text))) && !(rule.unless && rule.unless.test(text));

/**
 * reports: { [ticket]: { static, whitebox, api, ui } } (report texts; a missing phase is '').
 * expected: { DEFECTS, TRAPS } from eval/expected.js. Only the tickets present in `reports` are scored.
 */
function score(reports, expected) {
  const tickets = Object.keys(reports);
  const found = [], missed = [], falseAlarms = [];
  const phase = Object.fromEntries(LAYERS.map((l) => [l, { expected: 0, found: 0, findings: 0, matched: 0, ran: false }]));
  const used = new Set(); // "ticket|layer|index" of findings that matched a seeded defect
  const all = {};
  for (const t of tickets) for (const l of LAYERS) {
    all[t + '|' + l] = findings(l, reports[t][l]);
    if (reports[t][l]) { phase[l].ran = true; phase[l].findings += all[t + '|' + l].length; }
  }
  for (const d of expected.DEFECTS.filter((x) => tickets.includes(x.ticket))) {
    const by = [];
    for (const l of d.layers) all[d.ticket + '|' + l].forEach((f, i) => { if (matches(d, f)) { by.push(l); used.add(d.ticket + '|' + l + '|' + i); } });
    const layers = [...new Set(by)];
    const p = phase[d.primary];
    if (reports[d.ticket][d.primary]) p.expected += 1;
    if (layers.includes(d.primary)) p.found += 1;
    (layers.length ? found : missed).push({ id: d.id, ticket: d.ticket, what: d.what, primary: d.primary, by: layers });
  }
  for (const tr of expected.TRAPS.filter((x) => tickets.includes(x.ticket))) {
    for (const l of LAYERS) all[tr.ticket + '|' + l].forEach((f, i) => { if (matches(tr, f)) falseAlarms.push({ id: tr.id, ticket: tr.ticket, layer: l, what: tr.what, finding: f.slice(0, 300) }); });
  }
  const extra = [];
  for (const [k, list] of Object.entries(all)) list.forEach((f, i) => {
    const [t, l] = k.split('|');
    if (used.has(k + '|' + i)) phase[l].matched += 1;
    else extra.push({ ticket: t, layer: l, finding: f.slice(0, 300) });
  });
  // Problems: a real defect is real whichever phase reports it, so every defect of the ticket counts here.
  // The patterns were written for the defect's own phases; on another phase's long text they match too easily, so there
  // only the headline counts.
  // doubted: UI problems the verifier marked (lib/ui-verify.js); doubtedMatched: of those, the ones about a seeded
  // defect. A doubt may hide a problem only once doubtedMatched stays at 0 over several evals.
  const review = { problems: 0, matched: 0, doubted: 0, doubtedMatched: 0, extra: [] };
  const doubted = require('./ui-verify').doubted;
  for (const t of tickets) for (const l of LAYERS) for (const p of problems(l, reports[t][l])) {
    review.problems += 1;
    const hit = expected.DEFECTS.some((d) => d.ticket === t && matches(d, d.layers.includes(l) ? p : p.split('\n')[0]));
    if (l === 'ui' && doubted(p)) { review.doubted += 1; if (hit) review.doubtedMatched += 1; }
    if (hit) review.matched += 1;
    else review.extra.push({ ticket: t, layer: l, problem: p.slice(0, 300) });
  }
  const total = found.length + missed.length;
  // The UI phase on its own (a run with --phases design,ui): the defects a user can see on the page, and the false
  // alarms the UI report raised (traps such as a harmless 404 the page ignores).
  const uiDefects = expected.DEFECTS.filter((d) => tickets.includes(d.ticket) && d.layers.includes('ui') && reports[d.ticket].ui);
  const uiFound = uiDefects.filter((d) => (found.find((f) => f.id === d.id) || { by: [] }).by.includes('ui'));
  const ui = phase.ui.ran ? { expected: uiDefects.length, found: uiFound.length, recall: uiDefects.length ? Math.round((uiFound.length / uiDefects.length) * 1000) / 1000 : 0, falseAlarms: falseAlarms.filter((f) => f.layer === 'ui').length, missed: uiDefects.filter((d) => !uiFound.includes(d)).map((d) => d.id) } : null;
  return {
    ui,
    recall: total ? Math.round((found.length / total) * 1000) / 1000 : 0,
    found: found.length, total, falseAlarms: falseAlarms.length,
    // Precision of the findings: share of the reported findings that point at a seeded defect. Real but unseeded
    // problems lower it too, so read `extra` before calling them noise.
    precision: (() => { const n = Object.values(phase).reduce((s, p) => s + p.findings, 0); const m = Object.values(phase).reduce((s, p) => s + p.matched, 0); return n ? Math.round((m / n) * 1000) / 1000 : null; })(),
    review, phase, foundList: found, missedList: missed, falseAlarmList: falseAlarms, extra,
  };
}

/** A short table for the terminal and for the history file. */
function summary(s, meta = {}) {
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '-');
  const lines = [`Detected ${s.found}/${s.total} seeded defects (${pct(s.found, s.total)}), false alarms ${s.falseAlarms}, findings that point at a seeded defect ${s.precision == null ? '-' : Math.round(s.precision * 100) + '%'}`
    + (meta.costUsd != null ? `, cost $${meta.costUsd.toFixed(2)}` : '') + (meta.minutes != null ? `, ${meta.minutes} min` : '')];
  lines.push('Phase      found by its own phase   findings  matched');
  for (const l of LAYERS) { const p = s.phase[l]; if (p.ran) lines.push(`${l.padEnd(10)} ${String(p.found + '/' + p.expected).padEnd(6)} ${pct(p.found, p.expected).padEnd(17)} ${String(p.findings).padEnd(9)} ${p.matched}`); }
  if (s.ui) lines.push(`UI: ${s.ui.found}/${s.ui.expected} defects a user can see (${pct(s.ui.found, s.ui.expected)}), false alarms ${s.ui.falseAlarms}${s.ui.missed.length ? ', missed ' + s.ui.missed.join(' ') : ''}`);
  if (s.review) lines.push(`Problems to read: ${s.review.problems}, about a seeded defect ${s.review.matched} (${pct(s.review.matched, s.review.problems)}), other ${s.review.extra.length} (may be real: read score.json)`);
  if (s.review && s.review.doubted) lines.push(`UI verifier doubted: ${s.review.doubted}, of them about a seeded defect ${s.review.doubtedMatched} (must stay 0 before a doubt may hide anything)`);
  if (s.missedList.length) lines.push('Missed:', ...s.missedList.map((d) => `  ${d.id} [${d.primary}] ${d.what}`));
  if (s.falseAlarmList.length) lines.push('False alarms:', ...s.falseAlarmList.map((f) => `  ${f.id} [${f.layer}] ${f.what}`));
  return lines.join('\n');
}

/** Over several rounds of the same tickets: which defects are found every time, only sometimes (luck), or never. */
function stability(scores) {
  const by = new Map();
  for (const s of scores) {
    for (const d of s.foundList) { const x = by.get(d.id) || { id: d.id, what: d.what, found: 0 }; x.found += 1; by.set(d.id, x); }
    for (const d of s.missedList) if (!by.has(d.id)) by.set(d.id, { id: d.id, what: d.what, found: 0 });
  }
  const all = [...by.values()].map((x) => ({ ...x, rounds: scores.length }));
  return {
    rounds: scores.length,
    always: all.filter((x) => x.found === scores.length),
    sometimes: all.filter((x) => x.found > 0 && x.found < scores.length),
    never: all.filter((x) => x.found === 0),
  };
}

module.exports = { findings, problems, score, summary, stability, matches, LAYERS };
