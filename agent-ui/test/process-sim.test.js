// The mock run of the System map: each rule of the Full test pipeline it claims to follow is pinned here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { FLOW } = require('../lib/system-map');
const draft = require('../lib/process-draft');
const { simulate, scenarioOf, SCENARIOS, DEFAULTS } = require('../lib/process-sim');

const run = (set, nodes = FLOW) => simulate(nodes, set);
const tickOf = (r, id, status) => (r.events.find((e) => e.id === id && (!status || e.status === status)) || {}).tick;

test('everything passes: every step done, confirm closes by itself, autotests only on request', () => {
  const r = run({ preset: 'pass', pageAddress: true, analysis: true });
  for (const id of ['sources', 'static', 'whitebox', 'analysis', 'design', 'env', 'api', 'ui', 'confirm', 'docs', 'verifier']) assert.equal(r.final[id], 'done', id);
  assert.equal(r.final.autotests, 'skipped');
  assert.equal(r.final.defects, 'skipped');
  assert.equal(r.events.some((e) => e.id === 'confirm' && e.status === 'waiting'), false);
  assert.deepEqual(r.outcome, { status: 'done', text: 'Finished: everything passed.' });
  assert.equal(run({ preset: 'pass', autotests: true }).final.autotests, 'done');
  // Test analysis is picked per test, so by default it is skipped and the test goes on.
  const plain = run({ preset: 'pass' });
  assert.equal(plain.final.analysis, 'skipped');
  assert.equal(plain.final.design, 'done');
});

test('BLOCKED at the review pauses the test: nothing after it is reached', () => {
  const r = run({ preset: 'blocked' });
  assert.equal(r.final.static, 'paused');
  for (const id of ['whitebox', 'analysis', 'design', 'env', 'api', 'ui', 'confirm', 'docs']) assert.equal(r.final[id], 'notReached', id);
  // The BLOCKED report is checked too, before the pause.
  assert.equal(r.final.verifier, 'done');
  assert.match(r.events.filter((e) => e.id === 'verifier').pop().note, /^One report .* before the pause/);
  assert.equal(r.outcome.status, 'paused');
  // NEEDS REWORK does not stop it.
  assert.equal(run({ preset: 'rework' }).final.docs, 'done');
});

test('whitebox runs only when the change is in the code, and its skip does not stop the test', () => {
  const r = run({ preset: 'no-code' });
  assert.equal(r.final.whitebox, 'skipped');
  assert.equal(r.final.design, 'done');
});

test('the environment check goes before the tracks; down pauses, an old version is waited for', () => {
  const ok = run({ preset: 'pass' });
  assert.ok(tickOf(ok, 'env') < tickOf(ok, 'api'));
  const down = run({ preset: 'env-down' });
  assert.equal(down.final.env, 'paused');
  assert.equal(down.final.api, 'notReached');
  assert.equal(down.final.confirm, 'notReached');
  assert.equal(down.outcome.status, 'paused');
  // An old version pauses the test, unless the test waits for the deploy.
  const old = run({ preset: 'old-version' });
  assert.equal(old.final.env, 'paused');
  assert.equal(old.final.api, 'notReached');
  const wait = run({ preset: 'old-version-wait' });
  assert.equal(wait.final.env, 'done');
  assert.match(wait.events.find((e) => e.id === 'env').note, /waited/);
  // No track to run: nothing to check, and nothing to confirm.
  const none = run({ environment: false, pageAddress: false });
  assert.deepEqual([none.final.env, none.final.api, none.final.ui, none.final.confirm], ['skipped', 'skipped', 'skipped', 'done']);
  assert.equal(run({ environment: false, autotests: true }).final.autotests, 'skipped');
});

test('a defect waits for you at confirm and is filed when you confirm it', () => {
  const r = run({ preset: 'api-defect' });
  assert.equal(r.final.api, 'failed');
  assert.ok(tickOf(r, 'confirm', 'waiting') < tickOf(r, 'confirm', 'done'));
  assert.equal(r.final.defects, 'done');
  assert.equal(r.outcome.status, 'failed');
  const notConfirmed = run({ preset: 'api-defect', confirmDefects: false });
  assert.equal(notConfirmed.final.defects, 'skipped');
  assert.equal(notConfirmed.outcome.text, 'Finished: the failures were not confirmed.');
  const ui = run({ preset: 'ui-defect' });
  assert.equal(ui.final.ui, 'failed');
});

test('the verifier checks agent reports, not UI Tests reports, and says how many', () => {
  const r = run({ preset: 'pass', pageAddress: true, analysis: true });
  assert.match(r.events.filter((e) => e.id === 'verifier').pop().note, /^5 reports/);
  // Turned off in the install (QA_VERIFIER=0): it checks nothing.
  const off = simulate(FLOW.map((n) => (n.id === 'verifier' ? { ...n, ready: false } : n)), { preset: 'pass' });
  assert.equal(off.final.verifier, 'skipped');
  assert.equal(off.events.some((e) => e.id === 'verifier' && e.status === 'checking'), false);
  assert.ok(r.events.some((e) => e.id === 'verifier' && e.status === 'checking'));
});

test('steps taken out of a draft are skipped and do not stop anything', () => {
  const d = draft.validate({ off: ['whitebox', 'analysis', 'docs'] }, FLOW, []);
  const r = run({ preset: 'pass', analysis: true }, draft.apply(FLOW, d).nodes);
  assert.deepEqual([r.final.whitebox, r.final.analysis, r.final.docs], ['skipped', 'skipped', 'skipped']);
  assert.equal(r.final.design, 'done');
  assert.match(r.events.filter((e) => e.id === 'verifier').pop().note, /^3 reports/);
});

test('custom steps: a check passes or fails as set, a stopping one stops, a decision waits for you', () => {
  const d = draft.validate({ steps: [
    { id: 'x-a11y-0001', name: 'Accessibility', kind: 'check', place: 'with', target: 'ui' },
    { id: 'x-gate-0001', name: 'Security gate', kind: 'agent', agent: 'new', place: 'after', target: 'design', stopsOnFail: true },
    { id: 'x-po-0001', name: 'PO sign-off', kind: 'human', place: 'after', target: 'confirm' },
  ] }, FLOW, []);
  const nodes = draft.apply(FLOW, d).nodes;
  const pass = run({ preset: 'pass' }, nodes);
  assert.equal(pass.final['x-a11y-0001'], 'done');
  assert.equal(pass.final['x-po-0001'], 'done');
  assert.ok(tickOf(pass, 'x-po-0001', 'waiting') < tickOf(pass, 'x-po-0001', 'done'));
  const fail = run({ preset: 'pass', custom: { 'x-a11y-0001': 'fail' } }, nodes);
  assert.equal(fail.final['x-a11y-0001'], 'failed');
  assert.equal(fail.final.confirm, 'done');
  assert.ok(fail.events.some((e) => e.id === 'confirm' && e.status === 'waiting'));
  const stop = run({ preset: 'pass', custom: { 'x-gate-0001': 'fail' } }, nodes);
  assert.equal(stop.final['x-gate-0001'], 'failed');
  assert.equal(stop.final.api, 'notReached');
  assert.deepEqual(stop.outcome, { status: 'paused', text: 'Paused at Security gate.' });
});

test('scenarioOf: a preset sets its switches, user changes win, junk is ignored', () => {
  assert.equal(SCENARIOS.length >= 8, true);
  assert.deepEqual({ ...scenarioOf({}), preset: undefined }, { ...DEFAULTS, preset: undefined });
  const s = scenarioOf({ preset: 'env-down', api: 'defect', review: 'maybe', codeChange: 'yes', custom: { a: 'fail', b: 'boom' } });
  assert.equal(s.env, 'down');
  assert.equal(s.api, 'defect');
  assert.equal(s.review, 'ok');
  assert.equal(s.codeChange, true);
  assert.deepEqual(s.custom, { a: 'fail' });
  assert.equal(s.preset, 'env-down');
  assert.equal(scenarioOf({ preset: 'nope' }).preset, 'pass');
});

test('a draft step after confirm that fails is reported as unconfirmed, not as a confirmed defect', () => {
  const d = draft.validate({ steps: [{ id: 'x-late-0001', name: 'Late check', kind: 'check', place: 'with', target: 'docs' }] }, FLOW, []);
  const r = run({ preset: 'pass', custom: { 'x-late-0001': 'fail' } }, draft.apply(FLOW, d).nodes);
  assert.equal(r.final.confirm, 'done');
  assert.equal(r.events.some((e) => e.id === 'confirm' && e.status === 'waiting'), false);
  assert.equal(r.final.defects, 'skipped');
  assert.deepEqual(r.outcome, { status: 'failed', text: 'Finished: One step after confirmation failed, unconfirmed.' });
  const both = run({ preset: 'api-defect', custom: { 'x-late-0001': 'fail' } }, draft.apply(FLOW, d).nodes);
  assert.equal(both.outcome.text, 'Finished: one defect found and confirmed. One step after confirmation failed, unconfirmed.');
});

test('a track that breaks or runs in part makes confirm wait, files nothing, and the whitebox agent can be missing', () => {
  const b = run({ preset: 'pass', api: 'broken' });
  assert.equal(b.final.api, 'failed');
  assert.ok(b.events.some((e) => e.id === 'confirm' && e.status === 'waiting'), 'you read the broken run');
  assert.equal(b.final.defects, 'skipped', 'a broken run is no defect');
  assert.match(b.outcome.text, /did not finish/);
  assert.equal(run({ preset: 'pass', api: 'broken', autotests: true }).final.autotests, 'skipped', 'no finished run to write them from');
  const p = run({ preset: 'pass', pageAddress: true, ui: 'partial', autotests: true });
  assert.equal(p.final.ui, 'done');
  assert.ok(p.events.some((e) => e.id === 'confirm' && e.status === 'waiting'));
  assert.equal(p.final.autotests, 'done', 'from the API run');
  assert.equal(run({ preset: 'pass', environment: false, pageAddress: true, ui: 'partial', autotests: true }).final.autotests, 'skipped', 'UI autotests need a UI run that passed in full');
  const w = run({ preset: 'pass', whiteboxAgent: false });
  assert.equal(w.final.whitebox, 'skipped');
  assert.equal(w.final.design, 'done', 'the test goes on without it');
  assert.equal(scenarioOf({ api: 'partial' }).api, 'pass', 'only the UI track can run in part');
});
