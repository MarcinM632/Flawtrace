// This month's spend against the workspace's monthly budget, and the cost of one confirmed defect (lib/spend.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/spend');

const NOW = new Date(2026, 11, 15, 12).getTime(); // 15 December
const LAST_MONTH = new Date(2026, 10, 28).getTime();
const metas = [
  { id: 'a', agent: 'static', startedAt: NOW - 864e5, costUsd: 1.25 },
  { id: 'b', agent: 'qamcp', startedAt: NOW - 3600e3, costUsd: 4 },
  { id: 'c', agent: 'qamcp', startedAt: LAST_MONTH, costUsd: 50 },
  { id: 'd', agent: 'uitest', startedAt: NOW, costUsd: 0, costUnknown: true },
];

test('the month: only runs started since the 1st, per agent, and the cost of one defect confirmed this month', () => {
  const m = S.month({ metas, defects: [{ createdAt: NOW - 1000 }, { createdAt: NOW - 2000 }, { createdAt: LAST_MONTH }], limitUsd: 10, now: NOW });
  assert.equal(m.spentUsd, 5.25); assert.equal(m.runs, 3); assert.equal(m.costUnknown, 1);
  assert.equal(m.limitUsd, 10); assert.equal(m.leftUsd, 4.75); assert.equal(m.usedPct, 53); assert.equal(m.over, false);
  assert.deepEqual(m.byAgent, [{ agent: 'qamcp', usd: 4 }, { agent: 'static', usd: 1.25 }]);
  assert.equal(m.defects, 2); assert.equal(m.perDefectUsd, 2.63);
  assert.equal(new Date(m.resetsAt).getMonth(), 0, 'it resets on the 1st of the next month');
  const none = S.month({ metas: [], now: NOW });
  assert.equal(none.leftUsd, null); assert.equal(none.perDefectUsd, null); assert.equal(none.over, false);
});

test('a run is refused once the month is used up, with the amounts and when it resets; no budget never refuses', () => {
  assert.equal(S.refusal(metas, 0, NOW), '');
  assert.equal(S.refusal(metas, 6, NOW), '');
  const no = S.refusal(metas, 5, NOW);
  assert.match(no, /monthly budget of this workspace is used up \(\$5\.25 of \$5\.00 this month\)/);
  assert.match(no, /resets on (1 January|January 1)/);
  assert.match(no, /Settings > AI provider/);
});

test('the run starter checks the monthly budget before a run starts', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'run-agent.js'), 'utf8');
  assert.match(src, /require\('\.\/spend'\)\.refusal\(/);
});
