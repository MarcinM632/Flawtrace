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
  '20261217-070256': { problems: 64, seeded: 59, known: ['K1', 'K2', 'K3', 'K4', 'K5'], noise: 0, falseAlarms: ['T6:ui'], found: 29, designMissed: ['W2'] },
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

test('one false alarm per trap and phase, however often the phase repeats it', () => {
  const ui = '## Findings\n- GET /api/recommendations answers 404.\n- Verifier: the recommendations 404 is not asked for.\n';
  const s = score({ 'BENCH-2': { static: '', whitebox: '', api: '', ui } }, expected);
  assert.deepEqual(s.falseAlarmList.map((f) => f.id), ['T6']);
});
