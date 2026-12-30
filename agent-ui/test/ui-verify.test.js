const test = require('node:test');
const assert = require('node:assert');
const v = require('../lib/ui-verify');
const F = require('../lib/findings');

const REPORT = [
  '## Steps',
  '[s1] PASS — setup: removed the leftover row "Desk lamp" → "Your cart is empty."',
  '[s2] FAIL — applied "SAVE10" → "Discount (SAVE10): -14 PLN"',
  '## Checks',
  '[a1] FAIL — the discount is 13.00; the page showed "-14 PLN" (after s2)',
  '[a2] FAIL — the page shows a green banner; it showed "Code applied: SAVE10" (after s2)',
  '## Findings',
  '1. The SAVE10 discount amount is wrong (s2, a1)',
  '   - 14 instead of 13.00',
  '2. The confirmation is not a green banner (a2)',
  '   - Shown as plain text.',
  '',
  '3. Unclear: the cart page has no button to remove a code',
  '--- KONIEC TREŚCI ---',
].join('\n');

test('verifier: findings are listed with their FAIL lines, the setup steps go along', () => {
  const items = v.list(REPORT);
  assert.equal(items.length, 3);
  assert.match(items[0].lines.join('\n'), /\[a1\] FAIL/);
  const inp = v.input('Apply SAVE10: 10% off the subtotal.', REPORT, items);
  assert.match(inp, /SETUP STEPS OF THE RUN:\n\[s1\] PASS — setup/);
  assert.match(inp, /FINDING 2:[\s\S]*Its FAIL lines:\n\[a2\]/);
});

test('verifier: a missing or misspelt verdict stays a DEFECT', () => {
  const p = v.parse('Here: {"items":[{"n":2,"verdict":"not required","reason":"no banner in the scenario"},{"n":3,"verdict":"maybe"}]}', 3);
  assert.deepEqual(p.map((x) => x.verdict), ['DEFECT', 'NOT_REQUIRED', 'DEFECT']);
  assert.deepEqual(v.parse('no json', 2).map((x) => x.verdict), ['DEFECT', 'DEFECT']);
  assert.deepEqual(p.map((x) => !!x.open), [true, false, true], 'and is marked: nobody judged it');
});

test('verifier: a finding without a verdict is not told as confirmed', async () => {
  const say = async (text) => v.summary(await v.verify({ goal: 'g', report: REPORT, complete: async () => ({ text }) }));
  assert.equal(await say('{"items":[]}'), 'Verifier: the answer had no verdict, so the 3 finding(s) stay as the agent wrote them, unreviewed.');
  assert.equal(await say('{"items":[{"n":1,"verdict":"DEFECT"},{"n":2,"verdict":"NOT_REQUIRED"}]}'), 'Verifier: 1 of 3 finding(s) confirmed against the scenario; doubted: 2. not required; not judged: 3.');
  assert.equal(await say('{"items":[{"n":1,"verdict":"DEFECT"},{"n":2,"verdict":"DEFECT"},{"n":3,"verdict":"DUPLICATE","of":1}]}'), 'Verifier: 2 of 3 finding(s) confirmed against the scenario; same cause joined: 3 into 1.');
  const r = await v.verify({ goal: 'g', report: REPORT, complete: async () => ({ text: '{"items":[{"n":1,"verdict":"DEFECT"}]}' }) });
  assert.deepEqual(r.verdicts.map((x) => x.refs), [undefined, ['a2'], v.list(REPORT)[2].refs], 'it is known by its failed lines, for the test without a person');
});

test('verifier: a doubted finding gets a Verifier line inside its own item; the grouping of FAIL lines does not change', async () => {
  const r = await v.verify({ goal: 'Apply SAVE10: 10% off the subtotal.', report: REPORT, complete: async () => ({ text: '{"items":[{"n":1,"verdict":"DEFECT"},{"n":2,"verdict":"NOT_REQUIRED","reason":"no banner in the scenario"},{"n":3,"verdict":"NOT_REQUIRED"}]}', costUsd: 0.02 }) });
  assert.equal(r.doubted, 2);
  assert.match(r.report, /2\. The confirmation is not a green banner \(a2\)\n   - Shown as plain text\.\n   - Verifier: the scenario does not ask for this \(no banner in the scenario\)\.\n\n3\./);
  assert.match(r.report, /3\. Unclear: the cart page has no button to remove a code\n   - Verifier: the scenario does not ask for this\.\n--- KONIEC/);
  assert.doesNotMatch(r.report.split('2. The confirmation')[0], /Verifier/, 'the confirmed finding is untouched');
  const before = F.uiItems(REPORT).map((i) => [i.id, (i.members || []).map((m) => m.ref)]);
  const after = F.uiItems(r.report).map((i) => [i.id, (i.members || []).map((m) => m.ref)]);
  assert.deepEqual(after, before);
  assert.ok(v.doubted(F.uiItems(r.report)[1].text));
  assert.ok(!v.doubted(F.uiItems(r.report)[0].text));
});

test('verifier: a DUPLICATE is joined to the earlier finding with its FAIL lines; a bad pointer stays a DEFECT', async () => {
  const p = v.parse('{"items":[{"n":2,"verdict":"DUPLICATE","of":1},{"n":3,"verdict":"DUPLICATE","of":3}]}', 3);
  assert.deepEqual(p.map((x) => [x.verdict, x.of]), [['DEFECT', undefined], ['DUPLICATE', 1], ['DEFECT', undefined]]);
  const rep = [
    '## Steps', '[s1] FAIL — "-14 PLN"', '[s2] FAIL — "-28 PLN"', '## Checks', '[a1] FAIL — "-14 PLN" (after s1)', '[a2] FAIL — "-28 PLN" (after s2)', '[a3] FAIL — "Code applied: NOPE1"',
    '## Findings',
    '### Part 1', // not a finding: parts headings are not numbered
    '1. The discount amount is wrong (s1, a1)', '   - 14 instead of 13', '',
    '2. Rejected codes are shown as applied (a3)', '',
    '3. SAVE10 takes off 14 PLN instead of 13 PLN (s2, a2)', '   - seen in part 3',
    '--- KONIEC TREŚCI ---'].join('\n');
  const r = await v.verify({ goal: 'g', report: rep, complete: async () => ({ text: '{"items":[{"n":3,"verdict":"DUPLICATE","of":1}]}' }) });
  assert.equal(r.duplicates, 1);
  assert.equal(r.doubted, 0);
  const fi = r.report.split('## Findings')[1];
  assert.match(fi, /1\. The discount amount is wrong \(s1, a1, s2, a2\)\n   - 14 instead of 13\n   - Same cause, seen again: SAVE10 takes off 14 PLN instead of 13 PLN \(s2, a2\)\n     - seen in part 3\n2\. Rejected codes are shown as applied \(a3\)/);
  assert.match(fi, /--- KONIEC TREŚCI ---$/);
  const items = F.uiItems(r.report);
  assert.equal(items.length, 2, 'every FAIL line still belongs to a finding');
  assert.deepEqual(items[0].members.map((m) => m.ref).sort(), ['a1', 'a2', 's1', 's2']);
});

test('verifier: nothing to review, or switched off', async () => {
  let called = 0;
  const complete = async () => { called++; return { text: '{}' }; };
  assert.equal(await v.verify({ goal: 'g', report: '## Steps\n[s1] PASS — x\n## Findings\nNone', complete }), null);
  process.env.QA_UI_VERIFY = '0';
  assert.equal(await v.verify({ goal: 'g', report: REPORT, complete }), null);
  delete process.env.QA_UI_VERIFY;
  assert.equal(called, 0);
});

// Live benchmark 20261217-070256, BENCH-1: the scenario (UI task + design, 6832 characters) was cut at 6000, inside the
// check of the header name, and the verifier called the real defect R7 "not asked for". The whole scenario goes now.
test('the verifier sees the whole scenario of a Full test UI run', () => {
  const fs = require('fs'); const path = require('path');
  const { uiProcedure } = require('../lib/pipeline');
  const design = fs.readFileSync(path.join(__dirname, 'fixtures', 'eval-calibration', '20261217-070256', 'BENCH-1', 'design.md'), 'utf8');
  const goal = uiProcedure(design);
  assert.ok(goal.length > 6000, 'the real scenario is longer than the old cut');
  const text = require('../lib/ui-verify').input(goal, '## Findings\n1. The header shows the email instead of the name.\n', [{ n: 1, text: 'The header shows the email instead of the name.', lines: [] }]);
  assert.ok(text.includes('today it shows the email) (src: BENCH-1; public/app.js:18)'), 'the header check is whole');
  assert.ok(text.includes(design.trim().split('\n').pop().trim()), 'the last line of the design is there too');
  const long = 'x\n'.repeat(20000);
  assert.match(require('../lib/ui-verify').input(long, '', []), /The scenario is cut here/, 'a cut beyond the limit is said');
});
