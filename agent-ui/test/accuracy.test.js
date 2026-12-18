// Accuracy from the tester's decisions and the benchmark gate; time and cost estimates from earlier runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const acc = require('../lib/accuracy');
const est = require('../lib/estimate');

const NOW = Date.UTC(2026, 11, 10, 12);
const DAY = 86400000;
const item = (layer, decision, confidence = 'likely') => ({ layer, decision, confidence });
const cs = (at, items, extra = {}) => ({ ticket: 'T', createdAt: at, confirm: { status: 'done', at, items, ...extra } });

test('precision from decisions: overall, per layer, per confidence and per week; open and clean cases are counted apart', () => {
  const a = acc.fromDecisions([
    cs(NOW - DAY, [item('api', 'defect', 'confirmed'), item('api', 'defect', 'confirmed'), item('ui', 'not-defect', 'check'), item('ui', 'defect')]),
    cs(NOW - 9 * DAY, [item('api', 'not-defect'), item('ui', 'defect', 'confirmed')]),
    cs(NOW - 2 * DAY, [], { auto: true }),
    { ticket: 'open', confirm: { status: 'waiting', items: [item('api', '')] } },
  ], { now: NOW });
  assert.equal(a.decided, 6); assert.equal(a.defects, 4); assert.equal(a.falseAlarms, 2); assert.equal(a.precision, 0.667);
  assert.equal(a.cases, 3); assert.equal(a.cleanCases, 1);
  assert.deepEqual([a.byLayer.api.precision, a.byLayer.ui.precision], [0.667, 0.667]);
  assert.equal(a.byConfidence.confirmed.precision, 1); assert.equal(a.byConfidence.check.precision, 0);
  assert.equal(a.trend.length, 8);
  assert.deepEqual(a.trend.slice(-2).map((w) => w.decided), [2, 4]);
  assert.equal(acc.fromDecisions([]).precision, null, 'nothing decided: no number, not 0%');
});

test('benchmark gate: a drop of recall or a jump of false alarms fails; other tickets are not compared', () => {
  const base = { tickets: ['BENCH-2'], recall: 0.6, falseAlarms: 2, falseAlarmsSlack: 1 };
  assert.equal(acc.gate({ tickets: ['BENCH-2'], recall: 0.57, falseAlarms: 3 }, base).ok, true);
  const bad = acc.gate({ tickets: ['BENCH-2'], recall: 0.5, falseAlarms: 5 }, base);
  assert.equal(bad.ok, false); assert.equal(bad.reasons.length, 2); assert.match(bad.reasons[0], /60% to 50%/);
  assert.equal(acc.gate({ tickets: ['BENCH-1'], recall: 0.1, falseAlarms: 9 }, base).ok, true);
  // A run that swapped agents (eval --agents) measures those agents and is never held against the baseline.
  const swap = acc.gate({ tickets: ['BENCH-2'], recall: 0.1, falseAlarms: 9, agents: { static: 'planning' } }, base);
  assert.equal(swap.ok, true);
  assert.match(swap.reasons[0], /Other agents than the baseline/);
  assert.equal(acc.gate(null, base).ok, false);
  assert.equal(acc.gate({ recall: 0.1 }, null).ok, true, 'no baseline yet: nothing to fall below');
});

test('eval-gate script: reads the history, fails on a regression, --accept writes the baseline', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-gate-'));
  const line = (o) => fs.appendFileSync(path.join(dir, 'history.jsonl'), JSON.stringify(o) + '\n');
  const run = (...a) => { try { return { code: 0, out: execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'eval-gate.js'), ...a], { env: { ...process.env, QA_EVAL_DIR: dir, GITHUB_ACTIONS: '' }, encoding: 'utf8' }) }; } catch (e) { return { code: e.status, out: String(e.stdout) }; } };
  line({ at: '2026-12-01', tickets: ['BENCH-2'], recall: 0.6, found: 6, total: 10, falseAlarms: 1 });
  assert.equal(run('--accept').code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'baseline.json'), 'utf8')).recall, 0.6);
  line({ kind: 'stability', tickets: ['BENCH-2'] });
  line({ at: '2026-12-02', tickets: ['BENCH-2'], recall: 0.4, found: 4, total: 10, falseAlarms: 1 });
  const r = run(); assert.equal(r.code, 1); assert.match(r.out, /REGRESSION: Recall fell from 60% to 40%/);
});

test('estimates: own runs give median and bad case, a new agent borrows a rough figure, a Full test adds phases and runs the tracks in parallel', () => {
  const m = (agent, cost, min, ago = 1) => ({ agent, status: 'done', costUsd: cost, startedAt: NOW - ago * DAY, finishedAt: NOW - ago * DAY + min * 60000 });
  const metas = [m('static', 0.2, 2), m('static', 0.4, 4), m('static', 0.3, 3), m('design', 0.5, 5), m('execution', 1, 10), m('uitest', 2, 20), { agent: 'static', status: 'failed', costUsd: 9, startedAt: 1, finishedAt: 2 }];
  const s = est.forAgent(metas, 'static');
  assert.equal(s.basis, 'own'); assert.equal(s.runs, 3); assert.equal(s.costUsd, 0.3); assert.equal(s.minutes, 3);
  assert.equal(est.forAgent(metas, 'pentest').basis, 'rough');
  assert.equal(est.forAgent([], 'pentest').basis, 'none'); assert.equal(est.text(est.forAgent([], 'x')), '');
  const f = est.forFullTest(metas, { phases: ['static', 'design', 'api', 'ui'] });
  assert.equal(f.basis, 'own'); assert.equal(f.costUsd, 3.8); assert.equal(f.minutes, 28, '3 + 5 + max(10, 20)');
  assert.match(est.text(f), /^~28 min, ~\$3\.8/);
  assert.equal(est.forFullTest(metas, { phases: ['static', 'whitebox'], family: 'svc' }).basis, 'rough');
  // The agent steps of the process draft: each adds its agent's figure; one beside the tracks runs at the same time.
  const d = est.forFullTest(metas, { phases: ['static', 'design', 'api', 'ui'], steps: [{ agent: 'static', slot: 'design' }, { agent: 'static', slot: 'execute' }] });
  assert.equal(d.costUsd, 4.4); assert.equal(d.minutes, 31, '3 + 5 + 3 (after the design) + max(10, 20, 3)');
});
