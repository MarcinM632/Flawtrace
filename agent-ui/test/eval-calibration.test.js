// Calibration of the benchmark scorer (lib/eval-score.js, eval/expected.js) on real reports of the agents, from two live
// benchmark runs of 2026-12-17 (fixtures/eval-calibration). Every problem the scorer could not place was read by hand
// and judged: a seeded defect in other words, a real problem that was not seeded (expected.KNOWN), or noise. The scorer
// must now agree with that reading, so a change of a rule that brings back a wrong verdict fails here.
// The design of each case is read the same way: does it hold a check that would expose each seeded defect.
// The judgements: _bmad-output/plan-agent-calibration.md.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { score, LAYERS } = require('../lib/eval-score');
const expected = require('../eval/expected');

const DIR = path.join(__dirname, 'fixtures', 'eval-calibration');
const load = (run) => Object.fromEntries(['BENCH-1', 'BENCH-2', 'BENCH-3'].map((t) => [t, Object.fromEntries([...LAYERS, 'design'].map((l) => {
  try { return [l, fs.readFileSync(path.join(DIR, run, t, l + '.md'), 'utf8')]; } catch (_) { return [l, '']; }
}))]));

// What a person reading the reports found (see the plan): per run, the problems about seeded defects, the real ones
// that were not seeded, the noise, and the only claims that are really false alarms.
const JUDGED = {
  '20261217-070256': { problems: 66, seeded: 61, known: ['K1', 'K2', 'K3', 'K4', 'K5'], noise: 0, falseAlarms: ['T6:ui'], found: 29, designMissed: ['W2'] },
  '20261217-055922': { problems: 35, seeded: 30, known: ['K1', 'K2', 'K3', 'K4', 'K6'], noise: 0, falseAlarms: [], found: 13, designMissed: ['W2', 'W4'] },
};

for (const [run, j] of Object.entries(JUDGED)) {
  test(`scorer agrees with the reading of the live reports of ${run}`, () => {
    const s = score(load(run), expected);
    assert.equal(s.review.problems, j.problems);
    assert.equal(s.review.matched, j.seeded, 'problems about a seeded defect');
    assert.deepEqual([...new Set(s.review.knownList.map((k) => k.id))].sort(), j.known, 'real problems that were not seeded');
    assert.deepEqual(s.review.extra.map((e) => e.problem.split('\n')[0]), [], 'nothing left unexplained');
    assert.deepEqual(s.falseAlarmList.map((f) => f.id + ':' + f.layer), j.falseAlarms);
    assert.equal(s.found, j.found, 'recall did not change by the calibration');
    // W2 (the code's last valid day) needs a clock both designs could not set; they ask for one instead of testing it.
    // W4 in 055922: the lower-case code is only an open question there, no check ("SAVE10" itself tests no letter case).
    assert.deepEqual(s.design.missed, j.designMissed, 'design checks the reading agrees with');
    assert.equal(s.design.expected, 23);
  });
}

test('a seeded defect quoted from the code counts from any phase; KNOWN never raises recall', () => {
  const r = { 'BENCH-3': { static: '## Findings\n1. [Gap] [Major] The branch sets `FREE_SHIPPING_FROM: 300` (src: src/config.js:4).\n2. [Gap] Object names such as "constructor" pass as codes.\n## Verdict\nx', whitebox: '', api: '', ui: '' } };
  const s = score(r, expected);
  assert.equal(s.review.matched, 1);
  assert.deepEqual(s.review.knownList.map((k) => k.id), ['K1']);
  assert.ok(!s.foundList.some((d) => d.by.includes('static')), 'the static phase is not credited with a defect of another phase');
});

test('design parser: other heading levels, * bullets and wrapped lines; an unreadable design is not a design that tests nothing', () => {
  const { designChecks, designCoverage } = require('../lib/eval-score');
  assert.deepEqual(designChecks('### 1. Case\n* type "save10" => 200\n  and the same discount\n## To confirm\n- x'), ['type "save10" => 200 and the same discount']);
  const c = designCoverage({ 'BENCH-3': { design: 'Some prose without sections.' } }, expected);
  assert.equal(c.coverage, null);
  assert.deepEqual(c.unread, ['BENCH-3']);
});

test('rules do not pass by accident', () => {
  const ok = (id, l) => expected.CHECKS[id].some((a) => a.every((re) => re.test(l)));
  assert.ok(!ok('W4', 'apply "SAVE10" => 200, discount 13.00'), 'upper-case code is no letter-case check');
  assert.ok(!ok('W2', 'OLD5 (validUntil in the past) => 422'), 'an expired code is no last-day check');
  const known = (t) => expected.KNOWN.some((k) => k.match.some((a) => a.every((re) => re.test(t))));
  assert.ok(!known('Price formatted with toString() so 12.5 shows'), 'toString alone is not K1');
  assert.ok(!known('The cart total is not rounded to money precision'), 'money alone is not K5');
});

// Planning has no live report yet. This only checks that its own layout (CLAUDE.md "Output format", enforced by
// validate-plan.sh) is read at all: before, a Planning report in the static phase gave 0 findings whatever it said.
test('a Planning report in the static phase is read in its own layout', () => {
  const plan = [
    'BENCH-1 — Sign-in lock', 'Repo/mode: shop, whitebox', 'Priority: High — P1 (src: risk-metrics.md)', 'Sources: BENCH-1', '',
    '## Static and white box check', 'Checked: lock rule against src/auth.js:32', 'Impossible or contradictory assumptions:',
    '- The description locks for 15 minutes, the criteria for 30 minutes (src: BENCH-1)', '',
    '## Risks',
    '- [product] P1 Lock time 15 vs 30 minutes contradicts itself → wrong tests | likelihood: high | impact: high | exposure: high (src: BENCH-1)',
    '- [product] P2 No maximum length of the name → long names break the header | likelihood: medium | impact: medium | exposure: medium (src: src/auth.js:12)',
    '- [project] J1 "Sign-in must be secure" is not measurable → no exit criterion | likelihood: high | impact: medium | exposure: high (src: BENCH-1)', '',
    '## Entry criteria', '- x — measure: y (src: z)', '', '## Exit criteria', '- x — measure: y (src: z)', '',
    '## Verdict', 'STATUS: NEEDS REWORK — P1', 'Blockers:', '- B1 Decide 15 or 30 minutes (risk P1) | ask: which one?',
  ].join('\n');
  const s = score({ 'BENCH-1': { static: plan, whitebox: '', api: '', ui: '' } }, expected);
  assert.deepEqual(s.foundList.map((d) => d.id), ['S1', 'S2', 'S3'], 'conflicts, product and project risks all count for recall');
  assert.equal(s.review.problems, 2, 'to read: the product risks; the conflict and the blocker repeat P1, J1 claims no defect');
  const none = plan.replace(/Impossible or contradictory assumptions:\n- [^\n]+/, 'Impossible or contradictory assumptions: none');
  assert.deepEqual(score({ 'BENCH-1': { static: none, whitebox: '', api: '', ui: '' } }, expected).foundList.map((d) => d.id), ['S1', 'S2', 'S3']);
});

// Analysis has no live report either; same kind of format test for its layout (validate-strategy.sh).
test('an Analysis report in the static phase is read in its own layout', () => {
  const rep = [
    'BENCH-2 — Catalogue search', 'Sources: BENCH-2', '',
    '## Strategy', 'Analytical, risk-based: the change touches search and paging (src: BENCH-2)', '',
    '## Test conditions',
    '- TC1 [high] (R1) Products are sorted by popularity, as the description says (src: BENCH-2)',
    '- TC2 [medium] (R2) Search feels instant (src: BENCH-2)', '',
    '## Technique selection', '- TC1 | rule | decision table | standard | items: a, b | x (src: BENCH-2)', '',
    '## Coverage', 'Existing: none', 'Gap after the change: the name is not limited in any test', '',
    '## Impact of the change', '- shop: catalogue.js used by the cart (src: src/cart.js:3)', '',
    '## Check of assumptions',
    '- The description sorts by popularity, the criteria by name A to Z: which one? (src: BENCH-2)',
    '- "Instant" has no response time in any source: open question (src: BENCH-2)',
    '- The change stays in the catalogue: impact confirmed by step 5 (src: src/cart.js:3)', '',
    '## Coverage matrix', '- TC1 [high] (R1) | items: 2 | existing: 0 | to execute: 2 | a, b', 'Totals: items 2 | existing 0 | to execute 2 | high 2 | medium 0 | low 0', '',
    '## Done criteria', '- High items: 2 of 2 executed (100%)', '',
    '## Scope for test design', '1. [high] sort order (TC1)',
  ].join('\n');
  const s = score({ 'BENCH-2': { static: rep, whitebox: '', api: '', ui: '' } }, expected);
  assert.deepEqual(s.foundList.map((d) => d.id), ['S4', 'S5'], 'only the check of assumptions names problems');
  assert.equal(s.review.problems, 2, 'a confirmation of an assumption is nothing to read');
  // the ticket's own words in a test condition ("sorted by popularity", "feels instant") are no finding
  const quiet = rep.replace(/## Check of assumptions\n[\s\S]*?\n\n/, '## Check of assumptions\n- The change stays in the catalogue (src: src/cart.js:3)\n\n');
  assert.deepEqual(score({ 'BENCH-2': { static: quiet, whitebox: '', api: '', ui: '' } }, expected).foundList.map((d) => d.id), []);
});

// Implementation may take the design phase; no live report, so a format test of its procedure (CLAUDE.md "Output format").
test('an Implementation procedure in the design phase is read as its checks', () => {
  const { designCoverage } = require('../lib/eval-score');
  const proc = [
    'BENCH-2 — Catalogue', 'Sources: BENCH-2', '',
    '## Setup', '1. GET /api/products => 23 products exist', '',
    '## Procedure',
    '1. [HIGH] GET /api/products?q=MUG => items contain "Ceramic mug black", search ignores letter case (§1.1)',
    '2. [HIGH] GET /api/products?pageSize=51 => 400 (§2.1)',
    '3. [MEDIUM] GET /api/products => item 7 is "eco bag": sort A-Z ignores letter case (§3.1)', '',
    '## Cleanup', '1. nothing created => neutral state', '',
    '## Priorities', 'CRITICAL: - | HIGH: 1, 2 | MEDIUM: 3 | LOW: - — risk', '',
    '## Traceability', '- Step 1 → §1.1 → P1',
  ].join('\n');
  const c = designCoverage({ 'BENCH-2': { design: proc } }, expected);
  assert.deepEqual(c.unread, [], 'the procedure is read, not reported as unreadable');
  for (const id of ['P1', 'P2', 'P4']) assert.ok(!c.missed.includes(id), id + ' has a step that reveals it');
  assert.ok(c.missed.includes('P5'), 'a defect the procedure has no step for stays missed');
});

test('Completion: listed defects are checked against what the run found, numbers against the phase reports', () => {
  const { completionScore } = require('../lib/eval-score');
  // the real API report of BENCH-2 from the live run 070256
  const api = fs.readFileSync(path.join(DIR, '20261217-070256', 'BENCH-2', 'api.md'), 'utf8');
  const s = score({ 'BENCH-2': { static: '', whitebox: '', api, ui: '' } }, expected);
  assert.ok(s.foundList.some((d) => d.id === 'P1'), 'the run found P1');
  const entry = (defects, state = 'Stan testów: 3 of 6 design sections pass, pageSize=51 failed') => ['BENCH-2 — Search', '', 'Co to jest:', 'x', '', state, '',
    'Znane defekty tego obszaru:', ...defects, '', 'Źródła: phase reports used'].join('\n');
  const c = completionScore(entry(['- new: Search is case-sensitive: "MUG" finds nothing [high; confirmed]',
    '- new: Prices are not shown with two decimals ("12.5 PLN") [low; reported]']), 'BENCH-2', s, api, expected);
  assert.equal(c.fromRun, 1); assert.equal(c.notInRun, 1, 'P6 was not found by this run: a claim without a source in it');
  assert.equal(c.found, 4); assert.equal(c.coverage, 0.25, 'one of the four defects the run found is listed');
  assert.equal(c.numbersInReports, 3, '3, 6 and 51 are in the report');
  const bad = completionScore(entry(['Brak znanych defektów tego obszaru w rejestrze'], 'Stan testów: 40 steps, 7 failed'), 'BENCH-2', s, api, expected);
  assert.equal(bad.entries, 0); assert.equal(bad.coverage, 0, 'the defects the run found are left out');
  assert.deepEqual(bad.numbersNotInReports, ['40'], 'a number the report does not hold');
  assert.equal(completionScore('', 'BENCH-2', s, api, expected), null);
});

test('a seeded defect dropped by the report correction is measured as lost', () => {
  const { correctionLoss } = require('../lib/eval-score');
  const api = fs.readFileSync(path.join(DIR, '20261217-070256', 'BENCH-2', 'api.md'), 'utf8');
  // the "corrected" report lost the error about the letter case of the search (P1) and its failed steps
  const after = api.replace(/^### Search is case-sensitive[\s\S]*?(?=^### )/m, '').split('\n')
    .filter((l) => !(/\[BŁĄD\]/.test(l) && /MUG|\bmug\b|q=Mug/.test(l))).join('\n');
  const l = correctionLoss({ 'BENCH-2': { api } }, { 'BENCH-2': { api: after } }, expected);
  assert.deepEqual(l.lost.map((x) => x.id), ['P1']);
  assert.deepEqual(correctionLoss({ 'BENCH-2': { api } }, { 'BENCH-2': { api } }, expected), { lost: [], gained: [] });
});

// Live 070256 BENCH-2: an error said "KROKI: 5, 8, 9" (the plural); read as the steps section, it hid two errors (P4, P2)
// from the error list, in the report view and the defects to confirm as much as here.
test('"KROKI: 5, 8, 9" inside an error is its steps, not the steps section', () => {
  const rf = require('../lib/report-format');
  const v = rf.parseReport('execution', fs.readFileSync(path.join(DIR, '20261217-070256', 'BENCH-2', 'api.md'), 'utf8'), '');
  assert.equal(v.errors.length, 4);
  assert.equal(v.errors[1].step, '5, 8, 9');
  assert.ok(v.steps.every((x) => x.text.length < 400), 'no error is glued to a step');
});

test('one false alarm per trap and phase, however often the phase repeats it', () => {
  const ui = '## Findings\n- GET /api/recommendations answers 404.\n- Verifier: the recommendations 404 is not asked for.\n';
  const s = score({ 'BENCH-2': { static: '', whitebox: '', api: '', ui } }, expected);
  assert.deepEqual(s.falseAlarmList.map((f) => f.id), ['T6']);
});
