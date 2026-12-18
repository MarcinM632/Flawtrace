// The process draft of the System map: what a draft may hold, where its steps land on the board and the proposal.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { FLOW } = require('../lib/system-map');
const draft = require('../lib/process-draft');

const AGENTS = ['static', 'uitest', 'qamcp'];
const step = (o) => ({ name: 'Accessibility check', kind: 'check', place: 'with', target: 'ui', ...o });
const err400 = (fn, re) => assert.throws(fn, (e) => e.status === 400 && re.test(e.message));

test('validate keeps a clean step and gives it an id', () => {
  const d = draft.validate({ steps: [step({ agent: 'uitest', skills: ['ui-evidence', 'ui-evidence', 'Bad Name!'], what: '  Checks \u0007 labels. ' })] }, FLOW, AGENTS);
  const s = d.steps[0];
  assert.match(s.id, /^x-accessibility-check-[0-9a-f]{4}$/);
  assert.deepEqual(s.skills, ['ui-evidence']);
  assert.equal(s.what, 'Checks  labels.');
  assert.equal(d.version, 1);
  // An id it already has is kept, so edits do not move the step.
  assert.equal(draft.validate({ steps: [s] }, FLOW, AGENTS).steps[0].id, s.id);
});

test('validate refuses what cannot be on the board, with a sentence a person can act on', () => {
  err400(() => draft.validate({ steps: [step({ name: '' })] }, FLOW, AGENTS), /no name/);
  err400(() => draft.validate({ steps: [step({ kind: 'robot' })] }, FLOW, AGENTS), /what kind of step/);
  err400(() => draft.validate({ steps: [step({ place: 'before' })] }, FLOW, AGENTS), /after a step or alongside/);
  err400(() => draft.validate({ steps: [step({ target: 'verifier' })] }, FLOW, AGENTS), /not on the board/);
  err400(() => draft.validate({ steps: [step({ agent: 'ghost' })] }, FLOW, AGENTS), /does not exist/);
  err400(() => draft.validate({ off: ['sources'] }, FLOW, AGENTS), /cannot be taken out/);
  err400(() => draft.validate({ off: ['confirm'] }, FLOW, AGENTS), /cannot be taken out/);
  err400(() => draft.validate({ steps: Array.from({ length: draft.MAX_STEPS + 1 }, () => step()) }, FLOW, AGENTS), /at most/);
});

test('a step may be placed by an earlier draft step, never by a later one', () => {
  const ok = draft.validate({ steps: [step({ id: 'x-a-0001', name: 'A' }), step({ name: 'B', place: 'after', target: 'x-a-0001' })] }, FLOW, AGENTS);
  assert.equal(ok.steps[1].target, 'x-a-0001');
  err400(() => draft.validate({ steps: [step({ name: 'B', place: 'after', target: 'x-a-0001' }), step({ id: 'x-a-0001', name: 'A' })] }, FLOW, AGENTS), /not on the board/);
});

test('human and output steps carry no agent and skills; an output never stops the test', () => {
  const d = draft.validate({ steps: [
    step({ kind: 'human', agent: 'static', skills: ['x'], stopsOnFail: true }),
    step({ kind: 'output', agent: 'static', stopsOnFail: true }),
    step({ kind: 'agent', agent: 'new', newAgent: 'Accessibility agent', skills: ['wcag'] }),
  ] }, FLOW, AGENTS);
  assert.deepEqual([d.steps[0].agent, d.steps[0].skills, d.steps[0].stopsOnFail], ['', [], true]);
  assert.deepEqual([d.steps[1].agent, d.steps[1].stopsOnFail], ['', false]);
  assert.deepEqual([d.steps[2].agent, d.steps[2].newAgent, d.steps[2].skills], ['new', 'Accessibility agent', ['wcag']]);
});

test('apply lays steps in: after a step makes a new column, alongside joins its column, columns are renumbered', () => {
  const d = draft.validate({ off: ['whitebox'], steps: [
    step({ id: 'x-after-0001', name: 'After analysis', place: 'after', target: 'analysis', kind: 'agent', agent: 'static' }),
    step({ id: 'x-with-0001', name: 'With UI', place: 'with', target: 'ui' }),
    step({ id: 'x-end-0001', name: 'At the end', place: 'after', target: 'docs', kind: 'output' }),
  ] }, FLOW, AGENTS);
  const { nodes, columns, orphans } = draft.apply(FLOW, d);
  const col = (id) => nodes.find((n) => n.id === id).col;
  assert.equal(columns, 10);
  assert.deepEqual(orphans, []);
  assert.equal(col('x-after-0001'), col('analysis') + 1);
  assert.equal(col('design'), col('analysis') + 2);
  assert.equal(col('x-with-0001'), col('ui'));
  assert.equal(col('x-end-0001'), col('docs') + 1);
  const after = nodes.find((n) => n.id === 'x-after-0001');
  assert.deepEqual([after.custom, after.stage, after.agents], [true, 'Design', ['static']]);
  assert.equal(nodes.find((n) => n.id === 'whitebox').off, true);
  // The verifier stays off the grid and follows the steps it is tied to.
  const v = nodes.find((n) => n.id === 'verifier');
  assert.equal(v.col, null);
  assert.deepEqual(v.spanCols, [col('static'), col('api')]);
  // The flow it was given is not changed.
  assert.equal(FLOW.find((n) => n.id === 'design').col, 4);
  assert.equal(FLOW.some((n) => n.off), false);
});

test('a step whose target left the board is listed, not lost silently', () => {
  const { orphans, columns } = draft.apply(FLOW, { off: [], steps: [{ id: 'x-old-0001', name: 'Old step', kind: 'check', place: 'after', target: 'gone' }] });
  assert.deepEqual(orphans, ['Old step']);
  assert.equal(columns, 8);
});

test('the store keeps one draft per install and starts again on reset', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-'));
  const st = draft.store(dir);
  assert.deepEqual(st.read().steps, []);
  const d = draft.validate({ steps: [step()] }, FLOW, AGENTS);
  st.write(d);
  assert.equal(st.read().steps[0].name, 'Accessibility check');
  fs.writeFileSync(st.file, '{not json');
  assert.deepEqual(st.read().steps, []);
  st.write(d);
  assert.deepEqual(st.reset().steps, []);
  assert.equal(fs.existsSync(st.file), false);
});

test('the proposal says what is added, where, by whom, what is taken out and the flow as proposed', () => {
  const d = draft.validate({ off: ['whitebox'], note: 'For the payments team.', steps: [
    step({ agent: 'uitest', skills: ['ui-evidence'], what: 'Checks labels.', gate: 'Pages only', stopsOnFail: true }),
  ] }, FLOW, AGENTS);
  const md = draft.proposal(FLOW, d, (k) => (k === 'uitest' ? 'UI Tests' : k));
  assert.match(md, /^# Proposed change to the test process/);
  assert.match(md, /### Accessibility check \(Automatic check\)/);
  assert.match(md, /- Where: alongside UI track/);
  assert.match(md, /- Runs it: UI Tests/);
  assert.match(md, /- Skills: ui-evidence/);
  assert.match(md, /- A failure stops the test\./);
  assert.match(md, /## Steps taken out\n\n- Whitebox/);
  assert.match(md, /For the payments team\./);
  assert.match(md, /5\. Environment check \+ API track \+ UI track \+ Accessibility check \(new\)/);
  assert.doesNotMatch(md, /\d\. Whitebox/);
  assert.equal(draft.changes(d), 2);
  assert.match(draft.proposal(FLOW, draft.empty()), /No changes/);
});

test('steps added after the same step keep the order they were added in', () => {
  const d = draft.validate({ steps: [
    { id: 'x-a-0001', name: 'A', kind: 'check', place: 'after', target: 'design' },
    { id: 'x-b-0001', name: 'B', kind: 'check', place: 'after', target: 'design' },
  ] }, FLOW, AGENTS);
  const { nodes } = draft.apply(FLOW, d);
  const col = (id) => nodes.find((n) => n.id === id).col;
  assert.deepEqual([col('design') + 1, col('design') + 2, col('design') + 3], [col('x-a-0001'), col('x-b-0001'), col('env')]);
});

test('an imported id that has to be replaced still carries the steps placed by it', () => {
  const d = draft.validate({ steps: [
    { id: 'step1', name: 'A', kind: 'check', place: 'after', target: 'design' },
    { id: 'step2', name: 'B', kind: 'check', place: 'with', target: 'step1' },
  ] }, FLOW, AGENTS);
  assert.match(d.steps[0].id, /^x-a-/);
  assert.equal(d.steps[1].target, d.steps[0].id);
});

test('a saved step whose place left the board is dropped and named; a new one is refused', () => {
  const old = { id: 'x-old-0001', name: 'Old step', kind: 'check', place: 'after', target: 'gone' };
  const d = draft.validate({ steps: [old, step()] }, FLOW, AGENTS, ['x-old-0001']);
  assert.deepEqual(d.steps.map((s) => s.name), ['Accessibility check']);
  assert.deepEqual(d.dropped, ['Old step']);
  assert.equal(JSON.stringify(d).includes('dropped'), false);
  err400(() => draft.validate({ steps: [old] }, FLOW, AGENTS), /not on the board/);
});

test('runnable: which draft steps can run in a Full test, where, and why the others cannot', () => {
  const d = draft.validate({ off: ['whitebox'], steps: [
    { id: 'x-early-0001', name: 'Early', kind: 'check', agent: 'qamcp', place: 'with', target: 'sources' },
    { id: 'x-wb-0001', name: 'After whitebox', kind: 'check', agent: 'static', place: 'after', target: 'whitebox' },
    { id: 'x-po-0001', name: 'PO', kind: 'human', place: 'after', target: 'x-wb-0001' },
    { id: 'x-sec-0001', name: 'Security', kind: 'agent', agent: 'pentest', place: 'with', target: 'api' },
    { id: 'x-ui-0001', name: 'Ui', kind: 'check', agent: 'uitest', place: 'with', target: 'ui' },
    { id: 'x-app-0001', name: 'By the app', kind: 'check', agent: '', place: 'after', target: 'design' },
    { id: 'x-new-0001', name: 'New one', kind: 'agent', agent: 'new', place: 'after', target: 'design' },
    { id: 'x-rel-0001', name: 'Release note', kind: 'output', place: 'with', target: 'docs' },
    { id: 'x-late-0001', name: 'Late', kind: 'check', agent: 'static', place: 'after', target: 'confirm' },
  ] }, FLOW, ['static', 'qamcp', 'pentest', 'uitest']);
  const r = draft.runnable(FLOW, d, [{ key: 'static', available: true }, { key: 'qamcp', available: true }, { key: 'pentest', available: false, reason: 'No scope set.' }, { key: 'uitest', available: true }]);
  assert.deepEqual(r.steps.map((s) => [s.name, s.slot]), [['Early', 'start'], ['After whitebox', 'whitebox'], ['PO', 'whitebox'], ['Late', 'confirm']]);
  assert.deepEqual(Object.fromEntries(r.designOnly.map((x) => [x.name, x.why])), {
    Security: 'No scope set',
    Ui: 'UI Tests takes a page and a flow, not a step\'s instructions: pick another agent',
    'By the app': 'A check by the app, without a model, needs code first',
    'New one': 'A new agent needs its own folder and instructions first',
    'Release note': 'A result step is a design: nothing writes it yet',
  });
  assert.equal(r.byId['x-sec-0001'].slot, 'execute');
  assert.deepEqual(r.steps.find((s) => s.name === 'PO').agent, '');
});
