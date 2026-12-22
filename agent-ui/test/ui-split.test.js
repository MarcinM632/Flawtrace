// UI Tests split (lib/ui-split.js): a long scenario is planned into parts, each verified by its own agent, joined into one report.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const split = require('../lib/ui-split');
const ui = require('../lib/uitest');
const { uiItems } = require('../lib/findings');

test('only a long scenario or one with many listed checks is split', () => {
  assert.equal(split.wantsSplit('Check that the cart shows the total'), false);
  assert.equal(split.wantsSplit('x '.repeat(1600)), true);
  assert.equal(split.wantsSplit(Array.from({ length: 15 }, (_, i) => `${i + 1}. Check rule ${i + 1}`).join('\n')), true);
});

test('the plan: JSON in prose is read, a part without text is dropped, a start on another site falls back to the page', () => {
  const p = split.parsePlan('Here:\n{"shared": false, "parts": [{"title": "Codes", "start": "/#/cart", "goal": "Apply SAVE10 and check the total 90.00"}, {"title": "Empty", "goal": ""}, {"title": "Search", "start": "https://evil.test/", "goal": "Search for lamp and check 3 results"}]}', { url: 'http://s.test/' });
  assert.equal(p.parts.length, 2);
  assert.equal(p.shared, false);
  assert.equal(p.parts[0].start, 'http://s.test/#/cart');
  assert.equal(p.parts[1].start, 'http://s.test/');
  assert.equal(split.parsePlan('{"parts": [{"title": "All", "goal": "the whole scenario text here"}]}', { url: 'http://s.test/' }), null, 'one part: no split');
  assert.equal(split.parsePlan('no json', { url: 'http://s.test/' }), null);
  assert.equal(split.parsePlan('{"parts": [{"goal": "aaaaaaaaaaaaaaaaaaaaaaa"}, {"goal": "bbbbbbbbbbbbbbbbbbbbbbbb"}]}', { url: 'http://s.test/' }).shared, true, 'shared unless the planner says otherwise');
});

const rep1 = `## Steps
[s1] PASS — clicked button "Cart" → the cart
[s2] FAIL — applied code "SAVE10" → total 100.00
## Checks
[a1] PASS — heading "Your cart" (after s1)
[a2] FAIL — total "90.00" shown (after s2)
## Findings
1. The code is not applied (s2, a2)`;
const rep2 = `## Steps
[s1] PASS — searched "lamp" → 3 rows
## Checks
[a1] FAIL — "3 results" shown (after s1)
## Not checked
- page 2 of the results (budget)
## Findings
1. The count text is missing (a1)`;

test('joined report: ids continue across parts, findings keep their lines, verdict and partial come from the parts', () => {
  const m = split.merge([
    { title: 'Codes', meta: { report: rep1, reportStatus: 'FAILED', costUsd: 0.2, nav: { actions: 5, reads: 6, checks: 2, wasted: 1, errors: 1, back: 0, pages: 2, returns: 0, seconds: 30, browserSeconds: 10, refused: { budget: 0, offsite: 0, repeat: 0 } } } },
    { title: 'Search', meta: { report: rep2, reportStatus: 'BLOCKED (partial: not every planned check was performed)', partial: 'budget used up', costUsd: 0.1 } },
  ]);
  assert.equal(m.status, 'FAILED');
  assert.match(m.report, /\[s3\] PASS — searched "lamp"/);
  assert.match(m.report, /\[a3\] FAIL — "3 results" shown \(after s3\)/);
  assert.match(m.report, /1\. The code is not applied \(s2, a2\)\n2\. The count text is missing \(a3\)/);
  assert.match(m.report, /## Not checked\n- page 2 of the results \(budget\) \(Part 2: Search\)/);
  assert.match(m.partial, /Part 2: Search: budget used up/);
  assert.equal(m.costUsd, 0.3);
  assert.equal(m.nav.actions, 5);
  // The joined report is read by the same code as one agent's report.
  assert.deepEqual(ui.parseReport(m.report), { steps: 3, checks: 3, fails: 3 });
  assert.deepEqual(ui.auditReport(m.report, m.status).map((i) => i.code), []);
  assert.deepEqual(uiItems(m.report).map((i) => i.members.map((x) => x.ref).sort().join(',')), ['a2,s2', 'a3']);
  assert.ok(ui.partialReason('no-such-dir', m.report), 'the Not checked section makes it partial');
});

test('a part without a report makes the run BLOCKED and says why; all VERIFIED parts make it VERIFIED', () => {
  const ok = '## Steps\n[s1] PASS — x → y\n## Checks\n[a1] PASS — "y" shown\n## Findings\nNone';
  assert.equal(split.merge([{ title: 'A', meta: { report: ok, reportStatus: 'VERIFIED', costUsd: 0 } }, { title: 'B', meta: { report: ok, reportStatus: 'VERIFIED', costUsd: 0 } }]).status, 'VERIFIED');
  const m = split.merge([{ title: 'A', meta: { report: ok, reportStatus: 'VERIFIED', costUsd: 0 } }, { title: 'B', meta: { error: 'model limit', costUsd: null } }]);
  assert.equal(m.status, 'BLOCKED');
  assert.match(m.report, /Part 2: B: not verified \(model limit\)/);
  assert.equal(m.costUnknown, true);
});

test('run: parts that share data run one after another, others at once; a failed planner leaves one agent', async () => {
  const mk = (shared) => {
    const log = [];
    let live = 0, maxLive = 0;
    const deps = {
      complete: async () => ({ text: JSON.stringify({ shared, parts: [{ title: 'A', goal: 'Check part A of the scenario', start: '/a' }, { title: 'B', goal: 'Check part B of the scenario' }] }), costUsd: 0.01 }),
      start: (goal, url, k, shared) => { log.push({ goal, url, k, shared }); live++; maxLive = Math.max(maxLive, live); return 'c' + k; },
      wait: async (id) => { await new Promise((r) => setTimeout(r, 20)); live--; return { finishedAt: 1, reportStatus: 'VERIFIED', costUsd: 0.1, report: '## Steps\n[s1] PASS — x\n## Checks\n[a1] PASS — "y" shown\n## Findings\nNone' }; },
      cancel: () => {}, cancelled: () => false, status: () => {},
    };
    return { deps, log, max: () => maxLive };
  };
  const seq = mk(true);
  const r1 = await split.run({ goal: 'long', url: 'http://s.test/', deps: seq.deps });
  assert.equal(seq.max(), 1);
  assert.equal(r1.status, 'VERIFIED');
  assert.equal(r1.costUsd, 0.21, 'the planner is paid too');
  assert.equal(seq.log[0].url, 'http://s.test/a');
  assert.deepEqual([seq.log[0].shared, seq.log[1].shared], [true, true], 'a part knows it shares the account, so its replay waits for the last part');
  assert.match(seq.log[1].goal, /part 2 of 2/);
  const par = mk(false);
  await split.run({ goal: 'long', url: 'http://s.test/', deps: par.deps });
  assert.equal(par.max(), 2);
  const none = await split.run({ goal: 'long', url: 'http://s.test/', deps: { ...mk(true).deps, complete: async () => { throw new Error('no provider'); } } });
  assert.equal(none, null);
});

test('handoff: a later part on the same data learns the defects already reported and what was left on the account', () => {
  const report = ['## Steps', '[s1] PASS — setup: removed the leftover row', '## Checks', '[a1] FAIL — x', '## Findings',
    '1. SAVE10 takes off 11 PLN instead of 10% of 100 PLN (s9, a14, a15)', '   - Snapshot: "-11 PLN"',
    '2. Codes stack instead of replacing each other (s11, a18)', '', 'The run left four items in the cart with SAVE10 applied.'].join('\n');
  const h = split.handoff([{ title: 'Part A', meta: { report } }]);
  assert.match(h, /ALREADY REPORTED[\s\S]*- SAVE10 takes off 11 PLN instead of 10% of 100 PLN \(Part A\)/);
  assert.match(h, /- Codes stack instead of replacing each other \(Part A\)/);
  assert.match(h, /LEFT ON THE ACCOUNT[\s\S]*four items in the cart/);
  assert.doesNotMatch(h, /setup: removed/, 'step lines are not handed over');
  assert.equal(split.handoff([{ title: 'A', meta: { report: '## Findings\nNone' } }]), '');
  assert.match(split.partGoal({ goal: 'g', title: 't' }, 2, 3, h), /part 2 of 3[\s\S]*ALREADY REPORTED/);
});

test('joined report: an "Already reported" item of a later part is joined to the earlier finding, not counted again', () => {
  const a = '## Steps\n[s1] FAIL — x\n## Checks\n[a1] FAIL — discount 11\n## Findings\n1. The SAVE10 discount amount is wrong (s1, a1).\n   - 11 instead of 10\n2. Codes stack (a1)';
  const b = '## Steps\n[s1] FAIL — y\n## Checks\n[a1] FAIL — discount 14\n## Findings\n1. Already reported: "The SAVE10 discount amount is wrong" (a1)\n   - 14 instead of 13 at 129.99\n2. Free shipping is missing (s1)';
  const m = split.merge([{ title: 'A', meta: { report: a, reportStatus: 'FAILED' } }, { title: 'B', meta: { report: b, reportStatus: 'FAILED' } }]);
  const fi = split.section(m.report, 'Findings');
  assert.match(fi, /1\. The SAVE10 discount amount is wrong[\s\S]*Seen again in Part 2: B \(a2\)\.\n\s+14 instead of 13 at 129\.99/);
  assert.match(fi, /\n3\. Free shipping is missing/);
  assert.doesNotMatch(fi, /Already reported/);
});

test('joined report: "[other part]" items are dropped, the rest keep their tag and part', () => {
  const r = '## Steps\n[s1] PASS — x\n## Checks\n[a1] PASS — "y" shown\n## Not checked\n- [other part] the order total\n- [UI cannot] the last day of the code\n## Findings\nNone';
  const m = split.merge([{ title: 'A', meta: { report: r, reportStatus: 'VERIFIED' } }]);
  const nc = split.section(m.report, 'Not checked');
  assert.doesNotMatch(nc, /other part/);
  assert.match(nc, /- \[UI cannot\] the last day of the code \(Part 1: A\)/);
});
