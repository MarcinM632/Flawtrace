// What the tester decides about: failed lines grouped by cause, nothing dropped, the surest results first.
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../lib/findings');
const { apiItems } = require('../lib/pipeline');
const { parseReport } = require('../lib/report-format');
const { problems } = require('../lib/eval-score');

const UI = `## Steps
[s1] PASS — Opened the page.
[s2] FAIL — Searched "MUG" → empty list, "Page 1 of 3".
[s3] FAIL — Pressed "Next" → an error flashed.
[s4] FAIL — Opened the cart → blank.

## Checks
[a1] FAIL — "MUG" lists 8 rows. It listed 0 (after s2).
[a2] FAIL — The pager shows "Page 1 of 1". It showed "Page 1 of 3" (after s2).
[a3] FAIL — "mug" lists 8 rows. It listed 6 (after s2).
[a4] PASS — "Next" is there (after s3).
[a5] FAIL — The cart has a total (after s4).

## Findings
1. **Search is case-sensitive** (a1, a3).
   - To reproduce: search "MUG".
**2. The pager ignores the search (§2, check 4; a2)**
- **Expected:** 1 page.
**Notes**
- Console: no errors (a5).

**SKIPPED (API)**
1. Page size (a5)
`;
const refsOf = (items) => items.flatMap((i) => (i.members ? i.members.map((m) => m.ref) : [i.id.slice(3)]));

test('UI: both headline styles group the failed lines; a step goes with its checks', () => {
  const items = F.uiItems(UI.replace(/\*\*SKIPPED[\s\S]*/, ''));
  assert.deepEqual(items.map((i) => [i.title, (i.members || []).map((m) => m.ref)]), [
    ['Search is case-sensitive', ['a1', 'a3', 's2']],
    ['The pager ignores the search', ['a2', 's2']],
    ['Pressed "Next" → an error flashed.', []], // failed step with no failed check
    ['Opened the cart → blank.', []],           // its check is not explained by a finding
    ['The cart has a total (after s4).', []],
  ]);
});

test('UI: no failed line is ever lost, whatever the Findings section looks like', () => {
  const all = ['a1', 'a2', 'a3', 'a5', 's2', 's3', 's4'];
  for (const text of [UI, UI.replace(/## Findings[\s\S]*/, ''), UI.replace(/\(a1, a3\)/, '(a1-a3)'), UI.replace(/\(a1, a3\)/, '(a4, a99)'), UI.replace(/a2\)\*\*/, 'a1)**')]) {
    const items = F.uiItems(text);
    for (const r of all) assert.ok(refsOf(items).includes(r), r + ' is shown');
    assert.equal(new Set(items.map((i) => i.id)).size, items.length, 'ids are unique');
  }
  assert.deepEqual(F.uiItems('## Findings\n1. x (a1)'), []);
});

test('UI: references at the start of a headline also group the lines; unnamed FAIL lines are a report issue', () => {
  const text = UI.replace('1. **Search is case-sensitive** (a1, a3).', '1. (a1, a3) **Search is case-sensitive**');
  assert.deepEqual(F.uiFindings(text)[0], { title: 'Search is case-sensitive', refs: ['a1', 'a3'], text: '1. (a1, a3) **Search is case-sensitive**\n   - To reproduce: search "MUG".' });
  const ui = require('../lib/uitest');
  const audit = (r) => ui.auditReport(r, 'FAILED', { actions: 9, seenRecorded: false }).filter((i) => i.code === 'ui-findings-unlinked');
  assert.deepEqual(audit(UI)[0].items, ['s3', 's4', 'a5']);
  assert.deepEqual(audit(UI.replace('(a1, a3)', '(a1, a3, s3, s4, a5)')), []);
  assert.match(require('../lib/report-format').correctionPrompt('uitest', audit(UI)), /needs no browser call/);
});

test('references: lists and ranges with any dash', () => {
  assert.deepEqual(F.refs('a28–a30, s4; a7-9'), ['a28', 'a29', 'a30', 's4', 'a7', 'a8', 'a9']);
});

const call = (status, endpoint = 'login') => ({ endpoint, args: {}, response: { status, body: {} } });
const err = (actual, kind = 'PRODUKT') => ({ actual, kind });
test('API confidence comes from the call log, not from the words of the report', () => {
  const conf = (e, calls) => F.apiConfidence(e, calls).confidence;
  const said = err('404 [c1] (potwierdzone retestem [c2])');
  assert.equal(conf(said, { c1: call(404), c2: call(404) }), 'confirmed');
  assert.equal(conf(said, { c1: call(404) }), 'likely', 'the retest is not in the log');
  assert.equal(conf(said, { c1: call(404), c2: call(200) }), 'likely', 'the retest answered something else');
  assert.equal(conf(said, { c1: call(404), c2: call(404, 'cart') }), 'likely', 'the retest called something else');
  assert.equal(conf(err('404 [c1] (potwierdzone retestem [c1])'), { c1: call(404) }), 'likely', 'a call is not its own retest');
  assert.equal(conf(said, {}), 'check');
  assert.equal(conf(err('404 [c1]', 'KONFIGURACJA'), { c1: call(404) }), 'check');
  assert.equal(conf(said, null), 'likely', 'older run without a log');
});

test('severity: in front of the title or at its end, as real reports write it; a word of the product is no severity', () => {
  for (const [t, severity, title] of [
    ['High: an order above the limit is accepted', 'high', 'An order above the limit is accepted'], ['[Major] No free shipping', 'high', 'No free shipping'],
    ['A second code does not replace the first; the same code stacks (high priority)', 'high', 'A second code does not replace the first; the same code stacks'],
    ['The order ignores the discount code (money, high priority)', 'high', 'The order ignores the discount code (money)'],
    ['Registration response exposes the password hash (HIGH)', 'high', 'Registration response exposes the password hash'], ['The label is cut (minor severity).', 'low', 'The label is cut'],
    ['The stock level is shown as (low)', '', 'The stock level is shown as (low)'], ['Sorting by price (high to low)', '', 'Sorting by price (high to low)'], ['The high contrast mode is off', '', 'The high contrast mode is off'],
  ]) assert.deepEqual([F.severityOf(t), F.titleOf(t)], [severity, title], t);
});

test('a page finding is as sure as the replay of its failed lines and the second agent make it', () => {
  const item = { id: 'ui:a2', members: [{ ref: 'a2' }, { ref: 'a3' }], text: 'x' }, meta = (...r) => ({ confirm: { fails: r.map(([ref, result]) => ({ ref, result })) } });
  const conf = (i, m) => F.uiConfidence(i, m).confidence;
  assert.equal(conf(item, meta(['a2', 'reproduced'], ['a3', 'no evidence'])), 'confirmed');
  assert.equal(conf(item, meta(['a2', 'reproduced'], ['a3', 'not reproduced'])), 'check', 'one line of it did not happen again');
  assert.equal(conf({ ...item, text: 'x\n  Verifier: not in the scenario' }, meta(['a2', 'reproduced'])), 'check');
  for (const [m, why] of [[meta(['a2', 'no evidence']), /quotes no text/], [meta(['a2', 'not reached']), /did not get this far/], [meta(['a9', 'reproduced']), /were not repeated/], [{}, /were not repeated/], [null, /were not repeated/]]) {
    assert.equal(conf(item, m), 'likely'); assert.match(F.uiConfidence(item, m).why, why);
  }
  assert.equal(conf({ id: 'ui:s4-2', text: '' }, meta(['s4', 'reproduced'])), 'confirmed', 'a line that no finding names stands for itself');
});

test('order: confirmed first, then by severity, unproven last; statics and UI are linked, not merged', () => {
  const report = ['WYNIK: x', 'KROKI:', '1. [BŁĄD] x [c1].', 'BŁĘDY:',
    '### Critical: the cart total is wrong', 'OTRZYMANO: 1 [c9]', 'RODZAJ: PRODUKT',
    '### Medium: an unknown email is revealed by sign-in', 'OTRZYMANO: 404 "User not found" [c1] (potwierdzone retestem [c2])', 'RODZAJ: PRODUKT',
    '### High: registration accepts a duplicate', 'OTRZYMANO: 201 [c3]', 'RODZAJ: PRODUKT'].join('\n');
  const api = apiItems(report, 'BŁĄD', parseReport, { c1: call(404), c2: call(404), c3: call(201) });
  const ui = F.uiItems('[a1] FAIL — Sign-in with an unknown email shows "User not found" (after s1)\n[a2] FAIL — The header colour is grey');
  const st = F.staticTexts('## Findings\n1. [Gap] [Major] An unknown email returns 404 "User not found"\nx\n\n2. [Gap] [Minor] Lock duration unclear\n\n## Scenarios\n3. [Gap] no');
  assert.deepEqual(st.map((s) => s.ref), ['Static #1', 'Static #2']);
  const out = F.review([...api, ...ui], st);
  assert.deepEqual(out.map((i) => i.id), ['api:2', 'api:3', 'ui:a1', 'ui:a2', 'api:1']);
  assert.ok(out[0].also.some((a) => a.id === 'ui:a1') && out[0].also.some((a) => /^Static #1/.test(a.title)));
  assert.ok(!out.find((i) => i.id === 'ui:a2').also);
  assert.ok(out.every((i) => !('text' in i)));
});

test('titles and details read cleanly in the app', () => {
  for (const [a, b] of [['HIGH: search fails', 'Search fails'], ['[Critical] no lock', 'No lock'], ['High-priority order is lost', 'High-priority order is lost'], ['Low stock: wrong label', 'Low stock: wrong label'], ['An error', 'An error']]) assert.equal(F.titleOf(a), b);
  assert.equal(F.english('404 (potwierdzone retestem [c2])'), '404 (confirmed by a retest [c2])');
});

test('eval: a problem is counted once, not per bullet or per failed step', () => {
  assert.equal(problems('ui', UI).length, 5);
  assert.equal(problems('api', 'WYNIK: x\nKROKI:\n1. [BŁĄD] a [c1].\n2. [BŁĄD] a [c2].\nBŁĘDY:\n### One\nKROK: 1, 2\nOTRZYMANO: 4 [c1]\nRODZAJ: PRODUKT').length, 1);
});

test('UI: "Screenshot: fail-<n>.jpeg" in a FAIL line goes to the item, not into its title', () => {
  const items = F.uiItems('[s2] FAIL — Save shows nothing. Screenshot: fail-1.jpeg\n[a1] FAIL — The total says 0 (after s2) (Screenshot: fail-2.jpeg)\n[a2] FAIL — No shot here');
  assert.deepEqual(items.map((i) => [i.title, i.shots]), [['Save shows nothing.', ['fail-1.jpeg']], ['The total says 0 (after s2)', ['fail-2.jpeg']], ['No shot here', undefined]]);
});
