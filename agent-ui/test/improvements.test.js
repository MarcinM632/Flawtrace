// The improvement cycle (lib/improvements.js): only measured weaknesses, fixed actions, app-set goals, no early verdicts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const imp = require('../lib/improvements');

const DAY = 86400000;
const m = (key, value, n, extra = {}) => ({ key, label: key, unit: '%', better: 'up', value, n, previous: null, trend: null, ref: 'ITP', ...extra });
const card = (metrics) => ({ groups: [{ title: 'G', metrics }] });

test('health: target levels, too little data, relative metrics against the period before', () => {
  assert.equal(imp.health(m('ddp', 90, 10)).level, 'good');
  assert.equal(imp.health(m('ddp', 80, 10)).level, 'watch');
  assert.equal(imp.health(m('ddp', 60, 10)).level, 'problem');
  assert.equal(imp.health(m('ddp', 60, 2)).level, 'unknown', 'two observations are not enough to judge');
  assert.equal(imp.health(m('flaky', 1, 20, { better: 'down' })).level, 'good');
  assert.equal(imp.health(m('flaky', 8, 20, { better: 'down' })).level, 'problem');
  assert.equal(imp.health(m('ft_lead_time', 6, 8, { better: 'down', previous: { value: 4, n: 8 } })).level, 'problem', '50% slower than before');
  assert.equal(imp.health(m('ft_lead_time', 4.2, 8, { better: 'down', previous: { value: 4, n: 8 } })).level, 'watch');
  assert.equal(imp.health(m('ft_lead_time', 3, 8, { better: 'down', previous: { value: 4, n: 8 } })).level, 'good');
  assert.equal(imp.health(m('concentration', 80, 20, { better: null })).level, 'problem', 'a strong cluster is a focus');
  assert.equal(imp.health(m('ddp', null, 0)).level, 'unknown');
});

test('diagnosis: weakest first, with the actions of each metric, and nothing for healthy metrics', () => {
  const d = imp.diagnose(card([m('ddp', 60, 10), m('pass_rate', 90, 50), m('mutation_score', 80, 6), m('false_alarms', 40, 12, { better: 'down', trend: 'worse' })]));
  assert.deepEqual(d.map((x) => x.metric), ['false_alarms', 'ddp', 'pass_rate']);
  assert.equal(d[0].level, 'problem'); assert.equal(d[2].level, 'watch');
  assert.ok(d[1].actions.length >= 1 && d[1].actions.every((a) => a.key && a.title && a.why));
  for (const k of Object.keys(imp.TARGETS)) assert.ok(imp.ACTIONS[k] && imp.ACTIONS[k].length, 'every metric with a target has actions: ' + k);
});

test('verdict: no judgement before the check date or on too little data; target, halfway, slightly, none', () => {
  const rec = { startedAt: 0, days: 30, checkAt: 30 * DAY, better: 'up', baseline: { value: 60 }, target: 85 };
  assert.equal(imp.verdict({ ...rec, current: { value: 90, n: 10 } }, 10 * DAY).state, 'running');
  assert.equal(imp.verdict({ ...rec, current: { value: 90, n: 2 } }, 31 * DAY).state, 'waiting');
  assert.equal(imp.verdict({ ...rec, current: { value: 90, n: 2 } }, 91 * DAY).state, 'inconclusive');
  assert.equal(imp.verdict({ ...rec, current: { value: 86, n: 9 } }, 31 * DAY).state, 'improved');
  assert.equal(imp.verdict({ ...rec, current: { value: 75, n: 9 } }, 31 * DAY).state, 'partly');
  assert.equal(imp.verdict({ ...rec, current: { value: 62, n: 9 } }, 31 * DAY).state, 'slightly');
  assert.equal(imp.verdict({ ...rec, current: { value: 55, n: 9 } }, 31 * DAY).state, 'not-improved');
  const down = { ...rec, better: 'down', baseline: { value: 40 }, target: 15 };
  assert.equal(imp.verdict({ ...down, current: { value: 12, n: 9 } }, 31 * DAY).state, 'improved');
  assert.equal(imp.verdict({ ...down, current: { value: 45, n: 9 } }, 31 * DAY).state, 'not-improved');
});

test('pilots: guard rails, frozen baseline, app-set target, decisions only after the verdict', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'imp-')), 'improvements.json');
  let t = 100 * DAY;
  let value = 60;
  const store = imp.create({ file, now: () => t, measure: (key, p) => (p.from >= 100 * DAY ? { value, n: 8 } : { value: 60, n: 10 }) });
  const sc = card([m('ddp', 60, 10), m('pass_rate', 70, 50), m('mutation_score', 40, 6), m('env_availability', 50, 9), m('pass_rate_ok', 99, 9)]);

  assert.throws(() => store.start({ metric: 'mutation_score', action: 'nope', days: 30 }, sc), /offered actions/);
  assert.throws(() => store.start({ metric: 'ddp', action: 'ft-every-ticket', days: 45 }, sc), /14, 30, 60/);
  assert.throws(() => store.start({ metric: 'test_slip', action: 'fix-collection', days: 30 }, sc), /diagnosis shows as weak/);

  const r = store.start({ metric: 'ddp', action: 'ft-every-ticket', days: 30 }, sc);
  assert.equal(r.baseline.value, 60); assert.equal(r.target, 85); assert.equal(r.verdict.state, 'running');
  assert.ok(r.steps.length && r.tab === 'fulltest');
  assert.throws(() => store.start({ metric: 'ddp', action: 'escapes-to-regression', days: 30 }, sc), /already has a pilot/);
  store.start({ metric: 'pass_rate', action: 'triage-failures', days: 14 }, sc);
  store.start({ metric: 'mutation_score', action: 'kill-survivors', days: 14 }, sc);
  assert.throws(() => store.start({ metric: 'env_availability', action: 'smoke-after-deploy', days: 14 }, sc), /At most 3/);

  assert.throws(() => store.decide(r.id, { decision: 'keep' }), /Decide after the check/);
  assert.throws(() => store.decide(r.id, { decision: 'stop', reason: 'because' }), /listed reasons/);
  t = 131 * DAY; value = 62;
  assert.throws(() => store.decide(r.id, { decision: 'keep' }), /cannot become the standard/, 'slightly better is not enough to keep');
  assert.equal(store.decide(r.id, { decision: 'retry' }).status, 'replaced');
});

test('pilots: an improved metric can be kept, the record moves to the learning log and survives a restart', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'imp-')), 'improvements.json');
  let t = 100 * DAY, value = 60;
  const measure = (key, p) => (p.from >= 100 * DAY ? { value, n: 8 } : { value: 60, n: 10 });
  const store = imp.create({ file, now: () => t, measure });
  const sc = card([m('ddp', 60, 10)]);
  const r = store.start({ metric: 'ddp', action: 'ft-every-ticket', days: 14 }, sc);
  t = 115 * DAY; value = 50;
  assert.throws(() => store.decide(r.id, { decision: 'keep' }), /cannot become the standard/);
  value = 88;
  const kept = store.decide(r.id, { decision: 'keep' });
  assert.equal(kept.status, 'kept'); assert.equal(kept.result.verdict, 'improved'); assert.equal(kept.result.value, 88);
  assert.throws(() => store.decide(r.id, { decision: 'stop', reason: imp.STOP_REASONS[0] }), /already closed/);
  const again = imp.create({ file, now: () => t, measure });
  const v = again.view(sc);
  assert.equal(v.active.length, 0); assert.equal(v.history[0].id, r.id);
  assert.equal(v.limits.maxActive, 3);
  const s2 = again.start({ metric: 'ddp', action: 'escapes-to-regression', days: 30 }, sc);
  const stopped = again.decide(s2.id, { decision: 'stop', reason: imp.STOP_REASONS[1] });
  assert.equal(stopped.status, 'stopped'); assert.equal(stopped.reason, imp.STOP_REASONS[1]);
});
