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

test('verifier: nothing to review, or switched off', async () => {
  let called = 0;
  const complete = async () => { called++; return { text: '{}' }; };
  assert.equal(await v.verify({ goal: 'g', report: '## Steps\n[s1] PASS — x\n## Findings\nNone', complete }), null);
  process.env.QA_UI_VERIFY = '0';
  assert.equal(await v.verify({ goal: 'g', report: REPORT, complete }), null);
  delete process.env.QA_UI_VERIFY;
  assert.equal(called, 0);
});
