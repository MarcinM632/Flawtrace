// Full tests with the tester's own steps from the System map draft, driven with fake runs (no agents, no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pl = require('../lib/pipeline');
const rf = require('../lib/report-format');

const STATIC = fs.readFileSync(path.join(__dirname, 'fixtures', 'static-sample-good.txt'), 'utf8');
const DESIGN = 'TEST DESIGN — DEMO-101\n## 1. Order at the limit [Boundary Value Analysis]\n- Place order with 5 open => rejected (src: LimitService.kt:41)\n';
const API_OK = '**SUKCES** — all checks passed\n';

function rig(over = {}) {
  const runs = new Map(); const started = []; let n = 0; const cancelled = [];
  const avail = { static: true, design: true, core: true, execution: true, uitest: true, autotest: true, qamcp: true, pentest: true, ...(over.avail || {}) };
  const AGENTS = Object.fromEntries(Object.keys(avail).map((k) => [k, { key: k, label: k }]));
  const deps = {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'qa-pls-')), runs, AGENTS, agentAvailable: (a) => avail[a.key],
    startRun: (agent, ticket, notes, extra) => {
      const id = 'r' + (++n); started.push({ id, agent, ticket, notes, extra });
      runs.set(id, { meta: { id, agent, ticket, status: 'running', report: null, reportStatus: null, costUsd: 0 }, events: [] }); return runs.get(id).meta;
    },
    persistRun: () => {}, parseAnalysis: rf.parseAnalysis, parseDesign: rf.parseDesign, parseReport: rf.parseReport,
    uiTest: { acceptBlocker: () => '', buildFlow: () => 'flow' },
    cancelRun: (r) => { cancelled.push(r.meta.id); r.meta.status = 'cancelled'; },
    onConfirmed: (c) => { deps.confirmed.push(c.confirm.items.map((i) => i.layer)); }, confirmed: [],
  };
  const P = pl.create(deps);
  const finish = (id, report, cost = 0.1, st = 'done') => { const m = runs.get(id).meta; m.status = st; m.report = report; m.reportStatus = 'x'; m.costUsd = cost; m.finishedAt = Date.now(); };
  return { P, started, finish, cancelled, deps };
}
const step = (o) => ({ id: 'x-' + o.name.toLowerCase().replace(/\W+/g, '-') + '-0001', kind: 'check', agent: 'qamcp', what: 'Check it.', skills: ['evidence-from-calls'], ...o });
const last = (t, agent) => t.started.filter((s) => s.agent === agent).pop();
/** Drives the base phases with passing reports until the case waits for something else. */
function drive(t, until) {
  for (let i = 0; i < 20; i++) {
    const r = t.started.find((s) => t.P.cases.values().next() && !s.done && until(s) === false);
    if (!r) break;
    r.done = true;
    t.finish(r.id, r.agent === 'static' ? STATIC : r.agent === 'design' ? DESIGN : API_OK);
    t.P.tick();
  }
}
const base = (s) => (['static', 'design', 'execution'].includes(s.agent) ? false : true);

test('cleanSteps keeps only steps something can run, whoever sent them', () => {
  const AG = { qamcp: {}, uitest: {}, autotest: {} };
  const out = pl.cleanSteps([
    step({ name: 'Ok', slot: 'design' }),
    step({ name: 'Ok', slot: 'design' }), // the same id twice
    step({ name: 'Bad slot', slot: 'later' }),
    step({ name: 'Ui', slot: 'design', agent: 'uitest' }),
    step({ name: 'Ghost', slot: 'design', agent: 'ghost' }),
    { id: 'x-po-0001', name: 'PO', kind: 'human', slot: 'confirm', agent: 'qamcp', skills: ['x'] },
    { id: 'nope', name: 'No id', kind: 'human', slot: 'start' },
    step({ name: 'Out', slot: 'design', kind: 'output' }),
  ], AG);
  assert.deepEqual(out.map((x) => x.name), ['Ok', 'PO']);
  assert.deepEqual([out[1].agent, out[1].skills], ['', []]);
  assert.deepEqual(pl.cleanSteps('x', AG), []);
});

test('stepVerdict reads the last STEP RESULT line and never guesses', () => {
  assert.deepEqual(pl.stepVerdict('a\nSTEP RESULT: FAIL - no\n**STEP RESULT:** PASS'), { result: 'pass', reason: '' });
  assert.deepEqual(pl.stepVerdict('STEP RESULT: FAIL - the contrast is 3:1'), { result: 'fail', reason: 'the contrast is 3:1' });
  assert.equal(pl.stepVerdict('All good.'), null);
  assert.match(pl.stepNotes(step({ name: 'Contract', slot: 'design' })), /"Contract"[\s\S]*Check it\.[\s\S]*evidence-from-calls[\s\S]*STEP RESULT: PASS/);
});

test('a step after the design runs before the tracks, with the design and its cost counted', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', 'details', { whitebox: 'skip', steps: [step({ name: 'Contract', slot: 'design' })] });
  assert.equal(v.steps['x-contract-0001'].status, 'pending');
  t.finish('r1', STATIC); t.P.tick();
  t.finish(last(t, 'design').id, DESIGN); t.P.tick();
  const s = last(t, 'qamcp');
  assert.ok(s, 'the step starts after the design');
  assert.equal(last(t, 'execution'), undefined, 'the tracks wait for the step');
  assert.match(s.notes, /STEP RESULT/);
  assert.ok(s.extra.dataFiles.some((f) => f.name === 'test-design.md'));
  assert.ok(s.extra.dataFiles.some((f) => f.name === 'static-review.md'));
  t.finish(s.id, 'Checked.\nSTEP RESULT: PASS', 0.25); t.P.tick();
  const c = t.P.view(t.P.get(v.id));
  assert.equal(c.steps['x-contract-0001'].status, 'done');
  assert.equal(c.steps['x-contract-0001'].note, 'Passed');
  assert.ok(last(t, 'execution'), 'then the API track starts');
  assert.ok(c.costUsd >= 0.25 + 0.1 + 0.1 - 1e-9);
});

test('a failed step goes to confirmation as a STEP result and is not filed as a bug', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', steps: [step({ name: 'Contract', slot: 'design' })] });
  t.finish('r1', STATIC); t.P.tick();
  t.finish(last(t, 'design').id, DESIGN); t.P.tick();
  t.finish(last(t, 'qamcp').id, 'STEP RESULT: FAIL - the field total is a string'); t.P.tick();
  t.finish(last(t, 'execution').id, API_OK); t.P.tick();
  const c = t.P.get(v.id);
  assert.equal(c.status, 'waiting');
  const it = c.confirm.items.find((i) => i.layer === 'step');
  assert.equal(it.title, 'Contract: failed');
  assert.match(it.detail, /the field total is a string/);
  assert.equal(c.steps['x-contract-0001'].status, 'failed');
});

test('a step that stops the test pauses it; retry runs it again, continue goes on', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', steps: [step({ name: 'Gate', slot: 'static', stopsOnFail: true })] });
  t.finish('r1', STATIC); t.P.tick();
  t.finish(last(t, 'qamcp').id, 'STEP RESULT: FAIL - not ready'); t.P.tick();
  let c = t.P.get(v.id);
  assert.equal(c.status, 'paused');
  assert.equal(c.pause.stage, 'step:x-gate-0001');
  assert.deepEqual(c.pause.actions, ['retry', 'continue', 'stop']);
  assert.equal(last(t, 'design'), undefined, 'nothing after it starts');
  t.P.act(v.id, 'retry');
  const again = last(t, 'qamcp');
  assert.notEqual(again.id, 'r2');
  t.finish(again.id, 'no verdict line'); t.P.tick();
  c = t.P.get(v.id);
  assert.equal(c.steps['x-gate-0001'].result, 'unclear', 'no line: read the report, no guessed result');
  assert.equal(t.P.get(v.id).status, 'paused', 'a step that stops the test and gives no verdict stops it too');
  assert.match(c.pause.reason, /gave no verdict/);
  t.P.act(v.id, 'continue');
  assert.ok(last(t, 'design'), 'you read the report and went on');
  // A second case: continue after the failure goes on.
  const w = t.P.createCase('DEMO-102', '', { whitebox: 'skip', steps: [step({ name: 'Gate', slot: 'static', stopsOnFail: true })] });
  const st = t.started.filter((s) => s.agent === 'static').pop();
  t.finish(st.id, STATIC); t.P.tick();
  t.finish(last(t, 'qamcp').id, 'STEP RESULT: FAIL - not ready'); t.P.tick();
  t.P.act(w.id, 'continue');
  assert.equal(t.P.get(w.id).status, 'running');
  assert.equal(t.P.get(w.id).stages.design.status, 'running');
});

test('a decision step pauses for you; continue goes on, stop ends the test', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', steps: [{ id: 'x-po-0001', name: 'PO sign-off', kind: 'human', slot: 'start', gate: 'The PO agrees to test it' }] });
  let c = t.P.get(v.id);
  assert.equal(t.started.length, 0, 'the decision comes before the review');
  assert.deepEqual([c.status, c.pause.stage, c.pause.reason, c.pause.actions], ['paused', 'step:x-po-0001', 'The PO agrees to test it', ['continue', 'stop']]);
  assert.throws(() => t.P.act(v.id, 'retry'), /Nothing to retry/);
  t.P.act(v.id, 'continue');
  c = t.P.get(v.id);
  assert.equal(c.steps['x-po-0001'].status, 'done');
  assert.equal(t.started[0].agent, 'static');
  const w = t.P.createCase('DEMO-102', '', { steps: [{ id: 'x-po-0001', name: 'PO', kind: 'human', slot: 'start' }] });
  assert.equal(t.P.get(w.id).pause.reason, 'Your decision: PO.');
  t.P.act(w.id, 'stop');
  assert.equal(t.P.get(w.id).steps['x-po-0001'].status, 'cancelled');
});

test('steps placed with the tracks run alongside them; stop cancels a running step', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', steps: [step({ name: 'Security scan', slot: 'execute', agent: 'pentest' })] });
  t.finish('r1', STATIC); t.P.tick();
  t.finish(last(t, 'design').id, DESIGN); t.P.tick();
  assert.ok(last(t, 'execution') && last(t, 'pentest'), 'both start on the same tick');
  t.finish(last(t, 'execution').id, API_OK); t.P.tick();
  assert.equal(t.P.get(v.id).status, 'running', 'the case waits for the step too');
  t.P.act(v.id, 'stop');
  assert.deepEqual(t.cancelled, [last(t, 'pentest').id]);
});

test('steps after the confirmation run once you confirm; a case with nothing to confirm runs them at once', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', steps: [step({ name: 'Contract', slot: 'design' }), step({ name: 'Release note', slot: 'confirm' })] });
  t.finish('r1', STATIC); t.P.tick();
  t.finish(last(t, 'design').id, DESIGN); t.P.tick();
  t.finish(last(t, 'qamcp').id, 'STEP RESULT: FAIL - x'); t.P.tick();
  t.finish(last(t, 'execution').id, API_OK); t.P.tick();
  assert.equal(t.P.get(v.id).status, 'waiting');
  const before = t.started.length;
  t.P.act(v.id, 'confirm', { decisions: {} });
  assert.deepEqual(t.deps.confirmed[0], ['step']);
  assert.equal(t.started.length, before + 1, 'the confirm-slot step starts after the confirmation');
  assert.equal(t.P.get(v.id).status, 'running');
  t.finish(last(t, 'qamcp').id, 'STEP RESULT: PASS'); t.P.tick();
  assert.equal(t.P.get(v.id).status, 'done');

  const w = t.P.createCase('DEMO-102', '', { whitebox: 'skip', api: false, steps: [step({ name: 'Release note', slot: 'confirm' })] });
  const st = t.started.filter((s) => s.agent === 'static').pop();
  t.finish(st.id, STATIC); t.P.tick();
  t.finish(last(t, 'design').id, DESIGN); t.P.tick();
  assert.equal(t.P.get(w.id).confirm.auto, true);
  assert.equal(t.P.get(w.id).steps['x-release-note-0001'].status, 'running');
});

test('a step whose agent is gone is skipped, not failed', () => {
  const t = rig({ avail: { qamcp: false } });
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', api: false, steps: [step({ name: 'Contract', slot: 'static' })] });
  t.finish('r1', STATIC); t.P.tick();
  const c = t.P.get(v.id);
  assert.equal(c.steps['x-contract-0001'].status, 'skipped');
  assert.equal(c.stages.design.status, 'running');
});

test('a rerun keeps the steps of the kept phases and runs the others again', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', api: false, steps: [step({ name: 'Early', slot: 'static' }), step({ name: 'Late', slot: 'design' })] });
  t.finish('r1', STATIC); t.P.tick();
  t.finish(last(t, 'qamcp').id, 'STEP RESULT: PASS'); t.P.tick();
  t.finish(last(t, 'design').id, DESIGN); t.P.tick();
  t.finish(last(t, 'qamcp').id, 'STEP RESULT: PASS'); t.P.tick();
  assert.equal(t.P.get(v.id).status, 'done');
  const r = t.P.rerun(v.id, 'design');
  assert.equal(r.steps['x-early-0001'].reused, v.id);
  assert.equal(r.steps['x-late-0001'].status, 'pending');
  assert.equal(r.options.steps.length, 2);
});

test('an old case without steps still loads and advances', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', api: false });
  assert.deepEqual(v.steps, {});
  const c = t.P.get(v.id); delete c.steps; delete c.options.steps;
  t.finish('r1', STATIC); t.P.tick();
  assert.equal(t.P.get(v.id).stages.design.status, 'running');
});

test('review fixes: a step named Budget does not raise the budget; a rerun runs a stopped step again; a live run blocks a rerun', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', budgetUsd: 5, steps: [{ id: 'x-bud-0001', name: 'Budget approval', kind: 'human', slot: 'start' }] });
  t.P.act(v.id, 'continue');
  assert.equal(t.P.get(v.id).ack.budget, 0, 'only a real budget pause raises the budget');
  // A step stopped while it ran is not reused by a rerun.
  const w = t.P.createCase('DEMO-102', '', { whitebox: 'skip', steps: [step({ name: 'Gate', slot: 'static', stopsOnFail: true })] });
  const st = t.started.filter((s) => s.agent === 'static').pop();
  t.finish(st.id, STATIC); t.P.tick();
  assert.equal(t.P.get(w.id).steps['x-gate-0001'].status, 'running');
  assert.throws(() => t.P.rerun(w.id, 'design'), /still running/);
  t.P.act(w.id, 'stop');
  const r = t.P.rerun(w.id, 'design');
  assert.equal(r.steps['x-gate-0001'].reused, undefined, 'the stopped step runs again');
});

test('review fixes: a step that stops the test and whose agent is gone pauses it', () => {
  const t = rig({ avail: { qamcp: false } });
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', steps: [step({ name: 'Gate', slot: 'static', stopsOnFail: true })] });
  t.finish('r1', STATIC); t.P.tick();
  const c = t.P.get(v.id);
  assert.equal(c.status, 'paused');
  assert.match(c.pause.reason, /did not run/);
});

test('a retry keeps what the earlier try cost, so the budget still counts it', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', { whitebox: 'skip', steps: [step({ name: 'Gate', slot: 'static', stopsOnFail: true })] });
  t.finish('r1', STATIC, 0.5); t.P.tick();
  t.finish(last(t, 'qamcp').id, 'STEP RESULT: FAIL - not ready', 0.25); t.P.tick();
  assert.equal(t.P.get(v.id).costUsd, 0.75);
  t.P.act(v.id, 'retry');
  const c = t.P.get(v.id);
  assert.equal(c.steps['x-gate-0001'].priorUsd, 0.25);
  t.finish(last(t, 'qamcp').id, 'STEP RESULT: PASS', 0.25); t.P.tick();
  assert.equal(t.P.get(v.id).costUsd, 1, 'both tries of the step count');
});
