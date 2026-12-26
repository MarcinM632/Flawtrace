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

/** The text after "Label:" up to the next "Label:" line, as items; an inline value ("none") counts as one item. */
function labelled(text, label) {
  const m = new RegExp('^' + label + ':[ \\t]*(.*)$', 'im').exec(String(text || ''));
  if (!m) return [];
  const rest = String(text).slice(m.index + m[0].length).split(/\n(?=[A-Z][\w /]+:)/)[0];
  return items((m[1].trim() ? '- ' + m[1].trim() + '\n' : '') + rest, /^\s*[-*]\s+/);
}

/**
 * Planning (Test Flow phase 1) may run in the static phase. It writes no "Findings": conflicts with the code sit in
 * "Static and white box check", the rest in "Risks" (product P1.., project J1..) and the blockers of the verdict.
 * findings: every place a defect may be named (recall); problems: the product risks only, as every conflict of the
 * check is also a product risk by its rules and a blocker repeats a risk; a project risk claims no defect of the task.
 */
function planningParts(s) {
  const risks = items(s.risks, /^\s*-\s+/);
  return {
    conflicts: labelled(s['static and white box check'], 'Impossible or contradictory assumptions'),
    product: risks.filter((r) => /^\[product\]/i.test(r)),
    project: risks.filter((r) => !/^\[product\]/i.test(r)),
    blockers: labelled(s.verdict, 'Blockers'),
  };
}
const isPlanning = (s) => !s.findings && s.risks != null && s['static and white box check'] != null;

/**
 * Analysis (Test Flow phase 3) may run in the static phase too. It chooses a strategy and counts coverage; it names a
 * problem of the task only in "Check of assumptions" (a limit or rule no source states is an open question there).
 * Test conditions and coverage gaps repeat the ticket's own words and claim nothing, so they are not read.
 * findings: every assumption line; problems: those that claim something is wrong or missing, not a confirmation.
 */
const isAnalysis = (s) => !s.findings && s['check of assumptions'] != null && s['test conditions'] != null;
const analysisLines = (s) => items(s['check of assumptions'], /^\s*[-*]\s+/);
const CLAIM = /\?|not (stated|defined|said|given|specified|measurable|testable|clear|covered|justified)|no (source|limit|rule|threshold|value|criterion)|open question|unclear|ambiguous|contradict|conflict|disagree|differ|missing|undefined|vague|instead of|but the (code|criteria|ticket)/i;

function staticFindings(report) {
  const s = sections(report);
  if (isAnalysis(s)) return analysisLines(s);
  if (isPlanning(s)) { const p = planningParts(s); return [...p.conflicts, ...p.product, ...p.project, ...p.blockers]; }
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
  if (layer === 'static') { const s = sections(report); if (isAnalysis(s)) return analysisLines(s).filter((l) => CLAIM.test(l)); return isPlanning(s) ? planningParts(s).product : items(s.findings, /^\d+[.)]\s+/); }
  if (layer === 'api') { const v = rf.parseReport('execution', String(report), ''); return apiErrors(v || {}); }
  if (layer === 'ui') return F.uiItems(report).map((i) => [i.title, i.text, ...(i.members || []).map((m) => m.text)].join('\n'));
  return findings(layer, report);
}

/** The check lines of a Test design: "- " lines inside numbered sections (not the summary or "To confirm"), else the
 *  steps of an Implementation procedure. */
function designChecks(report) {
  const out = [];
  let inSection = false;
  for (const line of String(report || '').split('\n')) {
    const h = /^#{1,4}\s+(.*)/.exec(line);
    if (h) { inSection = /^\d+[.)]/.test(h[1].trim()); continue; }
    if (inSection && /^\s*[-*]\s+/.test(line)) out.push(line.replace(/^\s*[-*]\s+/, '').trim());
    // a check wrapped onto the next line stays one check
    else if (inSection && out.length && /^\s{2,}\S/.test(line)) out[out.length - 1] += ' ' + line.trim();
  }
  if (out.length) return out;
  // Implementation (Test Flow phase 5) may take the design phase: its checks are the numbered steps of "## Procedure"
  // ("1. [HIGH] <call> => <expected> (§n.k)"); Setup and Cleanup prepare and tidy, they check nothing.
  return items(sections(report).procedure, /^\s*\d+[.)]\s+/).map((t) => t.replace(/^\[(CRITICAL|HIGH|MEDIUM|LOW)\]\s*/i, '').replace(/\n/g, ' '));
}

/**
 * Would the app have been right without a person (lib/autopilot.js)? views: ticket -> the Full test as the API returns it,
 * run in the mode "compare"; reports: ticket -> layer -> report. A result the app would have confirmed is right when it is
 * about a seeded or a known defect. Anything else counts as wrong until a person has read it: `read` lists those, and a
 * real one belongs in expected.KNOWN.
 */
function trustOf(views, reports, expected) {
  const out = { results: 0, confirmed: 0, wrong: 0, doubtful: 0, doubtfulReal: 0, read: [], why: {} };
  for (const [t, v] of Object.entries(views)) {
    const app = (expected.TICKETS[t] || {}).app, same = (x) => (expected.TICKETS[x.ticket] || {}).app === app;
    const ui = new Map(F.uiItems(reports[t].ui).map((x) => [x.id, [x.title, x.text, ...(x.members || []).map((m) => m.text)].join('\n')]));
    const api = problems('api', reports[t].api);
    for (const it of ((v || {}).confirm || {}).items || []) {
      if (!it.auto) continue;
      const text = (it.layer === 'ui' ? ui.get(it.id) : api[Number(String(it.id).split(':')[1]) - 1]) || `${it.title}\n${it.detail || ''}`;
      const trap = expected.TRAPS.some((x) => x.ticket === t && matches(x, text));
      const real = [...expected.DEFECTS, ...(expected.KNOWN || [])].some((d) => same(d) && matches(d, text));
      out.results++;
      if (it.auto === 'confirmed') { out.confirmed++; if (!real) { out.wrong++; out.read.push({ ticket: t, id: it.id, trap, text: text.slice(0, 400) }); } } else { out.doubtful++; if (real) out.doubtfulReal++; const k = String(it.because || '').slice(0, 60); out.why[k] = (out.why[k] || 0) + 1; }
    }
  }
  return out;
}

/**
 * Test design coverage: of the defects a test can find (expected.CHECKS), how many have a check in the design that
 * would reveal them. Only tickets whose design report exists count. null when no design ran.
 */
function designCoverage(reports, expected) {
  const checks = expected.CHECKS || {};
  // a design the parser cannot read (no numbered sections with checks) is reported as such, not as a design that tests nothing
  const unread = Object.keys(reports).filter((t) => reports[t] && reports[t].design && !designChecks(reports[t].design).length);
  const ds = expected.DEFECTS.filter((d) => checks[d.id] && reports[d.ticket] && reports[d.ticket].design && !unread.includes(d.ticket));
  if (!ds.length) return unread.length ? { expected: 0, covered: 0, coverage: null, missed: [], unread } : null;
  const covered = [], missed = [];
  for (const d of ds) {
    const lines = designChecks(reports[d.ticket].design);
    (lines.some((l) => checks[d.id].some((alt) => alt.every((re) => re.test(l)))) ? covered : missed).push(d.id);
  }
  return { expected: ds.length, covered: covered.length, coverage: Math.round((covered.length / ds.length) * 1000) / 1000, missed, unread };
}

/**
 * Completion (Test Flow phase 7) runs in no phase of the benchmark: it writes the closing entry from the phase reports.
 * What can be checked is that the entry stays with its sources: each listed defect is one the run really found
 * (not a seeded defect the run missed, nor a trap), the numbers of "Stan testów" stand in the phase reports, and the
 * defects the run found are listed (the skill lists at most 5, one per cause).
 * text: the entry; ticket: its benchmark ticket; s: score() of the run; phaseText: the phase reports joined.
 */
function completionScore(text, ticket, s, phaseText, expected) {
  const entry = String(text || '');
  if (!entry.trim()) return null;
  const block = (/^Znane defekty tego obszaru:[ \t]*\n([\s\S]*?)(?=^(?:Nie jest defektem|Źródła):|(?![\s\S]))/m.exec(entry) || [])[1] || '';
  const lines = block.split('\n').map((l) => l.trim()).filter((l) => /^- /.test(l)).map((l) => l.slice(2));
  const found = new Set(s.foundList.filter((d) => d.ticket === ticket).map((d) => d.id));
  const of = (list) => list.filter((d) => d.ticket === ticket);
  const entries = lines.map((l) => {
    const d = of(expected.DEFECTS).find((x) => matches(x, l));
    if (d) return { line: l, id: d.id, kind: found.has(d.id) ? 'fromRun' : 'notInRun' };
    const t = of(expected.TRAPS).find((x) => matches(x, l));
    if (t) return { line: l, id: t.id, kind: 'trap' };
    const k = of(expected.KNOWN || []).find((x) => matches(x, l));
    return k ? { line: l, id: k.id, kind: 'known' } : { line: l, id: null, kind: 'other' };
  });
  const listed = new Set(entries.filter((e) => e.kind === 'fromRun').map((e) => e.id));
  const want = Math.min(found.size, 5);
  const state = (/^Stan testów:(.*)$/m.exec(entry) || [])[1] || '';
  const nums = [...new Set(state.match(/\d+(?:[.,]\d+)?/g) || [])];
  const inReports = nums.filter((n) => new RegExp('(^|[^\\d.,])' + n.replace(/[.,]/g, '[.,]') + '(?![\\d]|[.,]\\d)').test(phaseText));
  const n = (k) => entries.filter((e) => e.kind === k).length;
  return {
    chars: entry.length, entries: entries.length, fromRun: n('fromRun'), notInRun: n('notInRun'), traps: n('trap'), known: n('known'), other: n('other'),
    listed: listed.size, found: found.size, coverage: want ? Math.round((Math.min(listed.size, want) / want) * 1000) / 1000 : null,
    numbers: nums.length, numbersInReports: inReports.length, numbersNotInReports: nums.filter((x) => !inReports.includes(x)),
    list: entries,
  };
}

/**
 * What the correction of a report changed in what it detects: the seeded defects its own phase found before the
 * correction (the agent's first report) and no longer after it, and the other way round. A defect lost here was dropped
 * after the report check (the app's audit and the verifier): the verifier must not cost a real finding.
 * before / after: { [ticket]: { [layer]: text } } for the phases that were corrected.
 */
function correctionLoss(before, after, expected) {
  const lost = [], gained = [];
  for (const t of Object.keys(before)) for (const l of Object.keys(before[t])) {
    const one = (text) => new Set(score({ [t]: { ...Object.fromEntries(LAYERS.map((x) => [x, ''])), [l]: text || '' } }, expected).foundList
      .filter((d) => d.by.includes(l)).map((d) => d.id));
    const b = one(before[t][l]), a = one((after[t] || {})[l]);
    for (const id of b) if (!a.has(id)) lost.push({ ticket: t, layer: l, id });
    for (const id of a) if (!b.has(id)) gained.push({ ticket: t, layer: l, id });
  }
  return { lost, gained };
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
  // One false alarm per trap and phase: a phase that repeats its claim (a verifier note under it, a "Before:" line)
  // has still made one wrong claim.
  for (const tr of expected.TRAPS.filter((x) => tickets.includes(x.ticket))) {
    for (const l of tr.layers || LAYERS) {
      const f = all[tr.ticket + '|' + l].find((x) => matches(tr, x));
      if (f) falseAlarms.push({ id: tr.id, ticket: tr.ticket, layer: l, what: tr.what, finding: f.slice(0, 300) });
    }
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
  // seen: a quote of the code that proves the defect, so it counts from any phase and anywhere in the text.
  // known: real problems that were not seeded (expected.KNOWN): right, not noise.
  const review = { problems: 0, matched: 0, known: 0, doubted: 0, doubtedMatched: 0, extra: [], knownList: [] };
  const known = (expected.KNOWN || []).filter((k) => tickets.includes(k.ticket));
  const doubted = require('./ui-verify').doubted;
  for (const t of tickets) for (const l of LAYERS) for (const p of problems(l, reports[t][l])) {
    review.problems += 1;
    const hit = expected.DEFECTS.some((d) => d.ticket === t && (matches(d, d.layers.includes(l) ? p : p.split('\n')[0]) || (d.seen && d.seen.test(p))));
    if (l === 'ui' && doubted(p)) { review.doubted += 1; if (hit) review.doubtedMatched += 1; }
    const k = hit ? null : known.find((x) => x.ticket === t && matches(x, p));
    if (hit) review.matched += 1;
    else if (k) { review.known += 1; review.knownList.push({ id: k.id, ticket: t, layer: l, problem: p.slice(0, 300) }); }
    else review.extra.push({ ticket: t, layer: l, problem: p.slice(0, 300) });
  }
  // A ticket without a defect (TICKETS[t].clean): whatever is reported there is noise, unless it is a seeded defect of
  // another ticket of the same application, met on the way. Kept apart from the recall: there is nothing to find.
  const T = expected.TICKETS || {};
  const cleanTickets = tickets.filter((t) => T[t] && T[t].clean);
  const clean = cleanTickets.length ? { tickets: cleanTickets, problems: 0, passing: 0, list: [] } : null;
  for (const t of cleanTickets) for (const l of LAYERS) for (const p of problems(l, reports[t][l])) {
    const other = expected.DEFECTS.find((d) => T[d.ticket] && T[d.ticket].app === T[t].app && matches(d, p));
    if (other) clean.passing += 1;
    else { clean.problems += 1; clean.list.push({ ticket: t, layer: l, problem: p.slice(0, 300) }); }
  }
  const total = found.length + missed.length;
  // The UI phase on its own (a run with --phases design,ui): the defects a user can see on the page, and the false
  // alarms the UI report raised (traps such as a harmless 404 the page ignores).
  const uiDefects = expected.DEFECTS.filter((d) => tickets.includes(d.ticket) && d.layers.includes('ui') && reports[d.ticket].ui);
  const uiFound = uiDefects.filter((d) => (found.find((f) => f.id === d.id) || { by: [] }).by.includes('ui'));
  const ui = phase.ui.ran ? { expected: uiDefects.length, found: uiFound.length, recall: uiDefects.length ? Math.round((uiFound.length / uiDefects.length) * 1000) / 1000 : 0, falseAlarms: falseAlarms.filter((f) => f.layer === 'ui').length, missed: uiDefects.filter((d) => !uiFound.includes(d)).map((d) => d.id) } : null;
  return {
    ui,
    design: designCoverage(reports, expected),
    recall: total ? Math.round((found.length / total) * 1000) / 1000 : null, // null: a run of tickets without a defect only
    found: found.length, total, falseAlarms: falseAlarms.length,
    // Precision of the findings: share of the reported findings that point at a seeded defect. Real but unseeded
    // problems lower it too, so read `extra` before calling them noise.
    precision: (() => { const n = Object.values(phase).reduce((s, p) => s + p.findings, 0); const m = Object.values(phase).reduce((s, p) => s + p.matched, 0); return n ? Math.round((m / n) * 1000) / 1000 : null; })(),
    ...(clean ? { clean } : {}),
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
  if (s.design && s.design.unread && s.design.unread.length) lines.push(`Design: could not read the checks of ${s.design.unread.join(' ')} (no numbered sections with "- " lines)`);
  if (s.design && s.design.expected) lines.push(`Design: ${s.design.covered}/${s.design.expected} defects a test can find have a check that would reveal them (${pct(s.design.covered, s.design.expected)})${s.design.missed.length ? ', no check for ' + s.design.missed.join(' ') : ''}`);
  if (s.ui) lines.push(`UI: ${s.ui.found}/${s.ui.expected} defects a user can see (${pct(s.ui.found, s.ui.expected)}), false alarms ${s.ui.falseAlarms}${s.ui.missed.length ? ', missed ' + s.ui.missed.join(' ') : ''}`);
  if (s.review) lines.push(`Problems to read: ${s.review.problems}, about a seeded defect ${s.review.matched} (${pct(s.review.matched, s.review.problems)})${s.review.known ? `, real but not seeded ${s.review.known}` : ''}, other ${s.review.extra.length} (may be real: read score.json)`);
  if (s.review && s.review.doubted) lines.push(`UI verifier doubted: ${s.review.doubted}, of them about a seeded defect ${s.review.doubtedMatched} (must stay 0 before a doubt may hide anything)`);
  if (s.clean) lines.push(`Without a defect (${s.clean.tickets.join(' ')}): ${s.clean.problems} problem(s) reported, each a false alarm until a person says otherwise${s.clean.passing ? `; ${s.clean.passing} about a defect of another ticket` : ''}`,
    ...s.clean.list.map((x) => `  [${x.layer}] ${x.problem.split('\n')[0].slice(0, 160)}`));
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

module.exports = { trustOf, completionScore, correctionLoss, designChecks, designCoverage, findings, problems, score, summary, stability, matches, LAYERS };
