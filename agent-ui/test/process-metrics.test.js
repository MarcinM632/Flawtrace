// Process improvement metrics (lib/process-metrics.js): every value from known data, and an honest "no data" otherwise.
const test = require('node:test');
const assert = require('node:assert/strict');
const pm = require('../lib/process-metrics');

const DAY = 86400000;
const NOW = Date.UTC(2026, 5, 30);
const ago = (d) => NOW - d * DAY;
const metric = (r, key) => r.groups.flatMap((g) => g.metrics).find((m) => m.key === key);

function caseOf(id, ticket, at, { staticF = 0, white = 0, items = [], cost = 1, autotests = {}, env = null, budget = 0, stages = {} } = {}) {
  const st = (k) => ({ status: 'done', startedAt: at + 60000, finishedAt: at + 60000 + 30 * 60000, runId: null, ...(stages[k] || {}) });
  return {
    id, ticket, createdAt: at, updatedAt: at + 5 * 3600000, status: 'done', costUsd: cost, options: { budgetUsd: budget },
    stages: { static: st('static'), whitebox: st('whitebox'), design: st('design'), api: st('api'), ui: { status: 'skipped' } },
    static: { findings: staticF }, whiteboxFindings: white, env,
    confirm: { status: 'done', at: at + 4 * 3600000, items }, autotests,
  };
}
const item = (layer, decision) => ({ id: Math.random().toString(36).slice(2), layer, title: 't', decision });

const DATA = {
  now: NOW,
  runs: [
    // static and dynamic runs in the current 90 days
    { id: 'r1', agent: 'static', ticket: 'SHOP-1 Cart', status: 'done', startedAt: ago(10), finishedAt: ago(10) + 600000, costUsd: 1, audit: { checked: 3, issues: [] } },
    { id: 'r2', agent: 'core', ticket: 'SHOP-1', status: 'done', startedAt: ago(10), finishedAt: ago(10) + 600000, costUsd: 1, audit: { checked: 2, issues: [{ code: 'x' }] } },
    { id: 'r3', agent: 'qamcp', ticket: 'SHOP-1', status: 'done', startedAt: ago(9), finishedAt: ago(9) + 1200000, costUsd: 4, audit: { checked: 4, issues: [] } },
    { id: 'r4', agent: 'autotest', ticket: 'SHOP-1', status: 'done', startedAt: ago(8), finishedAt: ago(8) + 600000, costUsd: 0, verify: { state: 'passed', rounds: 0 } },
    { id: 'r5', agent: 'autotest', ticket: 'SHOP-2', status: 'done', startedAt: ago(7), finishedAt: ago(7) + 600000, costUsd: 0, verify: { state: 'passed', rounds: 2 }, mutation: { state: 'done', score: 80, killed: 8, survived: 2, finishedAt: ago(7) } },
    // the previous period: a static run only
    { id: 'r0', agent: 'static', ticket: 'SHOP-0', status: 'done', startedAt: ago(120), finishedAt: ago(120) + 600000, costUsd: 1, audit: { checked: 1, issues: [{ code: 'y' }] } },
  ],
  cases: [
    caseOf('c1', 'SHOP-1 Cart', ago(10), { staticF: 2, white: 1, items: [item('api', 'defect'), item('api', 'not-defect'), item('api', 'defect')], cost: 6, autotests: { api: { state: 'started' } }, env: { status: 'ok', tries: 1, at: ago(10) }, budget: 5 }),
    caseOf('c2', 'SHOP-2 Orders', ago(20), { items: [item('api', 'defect')], cost: 2, env: { status: 'ok', tries: 2, at: ago(20) } }),
  ],
  bugs: [
    { id: 'b1', agent: 'core', service: 'cart', severity: 'krytyczny', ticket: 'SHOP-1', source: 'r3', createdAt: ago(9) },
    // reported in Jira after SHOP-1 was tested: an escape
    { id: 'b2', agent: 'core', service: 'cart', severity: 'wazny', ticket: 'SHOP-9', source: 'jira:SHOP-9', notes: 'Imported from Jira SHOP-9 (status: Open, priority: High, parent: SHOP-1).', createdAt: ago(2) },
    // a Jira comment bug on SHOP-2 before it was tested: not an escape
    { id: 'b3', agent: 'core', service: 'orders', severity: 'drobny', ticket: 'SHOP-2', source: 'jira:SHOP-2#100-1', createdAt: ago(40) },
    { id: 'b4', agent: 'core', service: 'cart', severity: 'wazny', ticket: 'SHOP-1', source: '', createdAt: ago(5) },
    { id: 'b5', agent: 'core', service: 'payments', severity: 'drobny', ticket: 'SHOP-3', source: '', createdAt: ago(5) },
  ],
  defects: [
    { id: 'd1', layer: 'api', createdAt: ago(10), retests: [{ at: ago(6), result: 'reproduces', reason: 'Jira status Done' }, { at: ago(4), result: 'not reproduced', reason: 'deploy of abc123' }] },
  ],
  suiteRuns: [
    { startedAt: ago(6), total: 4, results: { 'tests/a.py::t1': 'passed', 'tests/a.py::t2': 'failed', 'tests/a.py::t3': 'passed' } },
    { startedAt: ago(3), total: 3, results: { 'tests/a.py::t1': 'passed', 'tests/a.py::t2': 'passed', 'tests/a.py::t3': 'passed' } },
  ],
  lifecycle: [
    { key: 'SHOP-9', created: ago(30), resolved: ago(20) },
    { key: 'SHOP-8', created: ago(15), resolved: ago(11) },
    { key: 'SHOP-7', created: ago(5), resolved: null },
  ],
  label: (k) => ({ core: 'App A', static: 'Static' }[k] || k),
};

test('effectiveness: DDP counts only Jira defects reported after the ticket was tested', () => {
  const r = pm.compute(DATA, { days: 90, now: NOW });
  const ddp = metric(r, 'ddp');
  // found by testing on SHOP-1 and SHOP-2: b1, b4 (registry, not from Jira) + 3 confirmed defects in c1/c2 = 5; escaped: b2 = 1
  assert.equal(ddp.n, 6);
  assert.equal(Math.round(ddp.value), 83);
  assert.match(ddp.detail, /5 found by testing, 1 reported later/);
  assert.equal(metric(r, 'escapes').value, 0.5, '1 escape on 2 tested tickets');
});

test('effectiveness: false alarms, report audit, mutation score', () => {
  const r = pm.compute(DATA, { days: 90, now: NOW });
  assert.equal(metric(r, 'false_alarms').value, 25, '1 of 4 judged results was not a defect');
  assert.equal(Math.round(metric(r, 'report_reliability').value), 33, '1 of 3 audited reports kept an issue');
  assert.equal(metric(r, 'mutation_score').value, 80);
});

test('efficiency: static to dynamic cost, early detection, cost per finding, regression take-up, first-time autotests', () => {
  const r = pm.compute(DATA, { days: 90, now: NOW });
  assert.equal(metric(r, 'static_dynamic').value, 0.5, 'static 2 USD : dynamic 4 USD');
  const early = metric(r, 'early_detection');
  assert.equal(early.n, 6); assert.equal(Math.round(early.value), 50, 'review 2 + whitebox 1 of 6 findings');
  assert.equal(metric(r, 'cost_per_defect').value, 8 / 6);
  assert.equal(metric(r, 'regression_take_up').value, 50);
  assert.equal(metric(r, 'autotest_first_time').value, 50);
});

test('lead time, predictability and quality from the stage times, retests, suite runs and Jira', () => {
  const r = pm.compute(DATA, { days: 90, now: NOW });
  assert.equal(metric(r, 'ft_lead_time').value, 4, 'confirmed 4 h after the start');
  assert.equal(metric(r, 'defect_resolution').value, 7, 'median of 10 and 4 days');
  assert.equal(metric(r, 'fix_verified').value, 6);
  assert.equal(metric(r, 'budget_slip').value, 20, '6 USD on a 5 USD budget');
  assert.equal(Math.round(metric(r, 'test_slip').value * 10) / 10, 14.3, '1 of 7 selected tests gave no result');
  assert.equal(Math.round(metric(r, 'pass_rate').value), 83);
  assert.equal(Math.round(metric(r, 'flaky').value), 33, 't2 flipped');
  assert.equal(metric(r, 'env_availability').value, 50, 'c2 needed a second check');
  assert.equal(metric(r, 'bad_fix').value, 50, 'the Jira-done retest still reproduced, the deploy retest did not');
  assert.equal(metric(r, 'find_fix').value, 2 / 3, '3 opened, 2 closed in 90 days');
  const c = metric(r, 'concentration');
  assert.equal(c.n, 5); assert.equal(c.value, 60, 'cart is the top fifth with 3 of 5');
});

test('every metric without data says why, and the previous period gives a trend', () => {
  const empty = pm.compute({ now: NOW }, { days: 30, now: NOW });
  const all = empty.groups.flatMap((g) => g.metrics);
  assert.equal(all.length, pm.METRICS.length);
  for (const m of all) { assert.equal(m.value, null, m.key); assert.ok(m.reason && m.reason.length > 10, m.key + ' has a reason'); }
  assert.equal(empty.measured, 0);
  assert.ok(empty.gaps.some((g) => /People metrics/.test(g.label)), 'people metrics are a stated gap, not a metric');

  const r = pm.compute(DATA, { days: 90, now: NOW });
  const rel = metric(r, 'report_reliability');
  assert.equal(rel.previous.value, 100, 'the one audited report of the period before had an issue');
  assert.equal(rel.trend, 'better');
  assert.equal(metric(r, 'static_dynamic').previous.value, null, 'no dynamic run before: no ratio, so no trend');
  assert.equal(metric(r, 'static_dynamic').trend, null);
  const allTime = pm.compute(DATA, { days: 0, now: NOW });
  assert.equal(allTime.previousPeriod, null);
  assert.equal(metric(allTime, 'report_reliability').value, 50);
});

test('estimate error needs three earlier runs of the same agent', () => {
  const runs = [10, 10, 10, 15, 5].map((min, i) => ({ id: 'e' + i, agent: 'qamcp', ticket: 'x', status: 'done', startedAt: ago(50 - i), finishedAt: ago(50 - i) + min * 60000, costUsd: min / 10 }));
  const r = pm.compute({ now: NOW, runs }, { days: 90, now: NOW });
  const e = metric(r, 'duration_error');
  assert.equal(e.n, 2); assert.equal(e.value, 50, '15 and 5 min against an estimate of 10');
  assert.match(e.detail, /mean slip \+0%/);
  assert.equal(metric(r, 'cost_error').value, 50);
});
