// Sample results of the demo shop: a Full test with no model call, which never feeds lessons, defects or accuracy.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pl = require('../lib/pipeline');
const rf = require('../lib/report-format');
const sampleCase = require('../lib/sample-case');
const acc = require('../lib/accuracy');
const { DEFECTS } = require('../eval/expected');

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sample-'));
  const calls = { lessons: 0, confirmed: 0, started: 0 };
  const deps = {
    dir, runs: new Map(), AGENTS: {}, agentAvailable: () => true,
    startRun: () => { calls.started++; throw new Error('no run may start'); },
    persistRun: () => {}, parseAnalysis: rf.parseAnalysis, parseDesign: rf.parseDesign, parseReport: rf.parseReport,
    lessons: { record: () => { calls.lessons++; } }, onConfirmed: () => { calls.confirmed++; },
    sources: { confluencePublishTarget: () => ({ ready: false }) },
  };
  const P = pl.create(deps);
  return { P, dir, calls, deps, S: sampleCase.create({ fullTests: P, dir }) };
}

test('the sample is a case waiting for confirmation, marked as a sample, and loads again after a restart', () => {
  const t = rig();
  const r = t.S.add();
  assert.equal(r.id, sampleCase.ID);
  const v = t.P.view(t.P.get(r.id));
  assert.equal(v.sample, true);
  assert.equal(v.status, 'waiting');
  assert.equal(v.confirm.status, 'waiting');
  assert.ok(v.confirm.items.length >= 5);
  assert.ok(v.confirm.items.every((i) => i.decision === ''));
  assert.equal(t.P.list()[0].sample, true);
  t.P.tick(); // a waiting case is not advanced, so no agent starts
  assert.equal(t.calls.started, 0);
  const again = pl.create({ ...t.deps, runs: new Map() }); again.load();
  assert.equal(again.get(r.id).sample, true);
  t.S.remove();
  assert.equal(t.S.has(), false);
  assert.equal(fs.existsSync(path.join(t.dir, sampleCase.ID + '.json')), false);
});

test('confirming a sample feeds no lessons and no defects, and it writes no autotests', async () => {
  const t = rig(); t.S.add();
  const v = t.P.act(sampleCase.ID, 'confirm', { decisions: { 'api:4': 'not-defect' } });
  assert.equal(v.status, 'done');
  assert.equal(v.confirm.items.find((i) => i.id === 'api:4').decision, 'not-defect');
  assert.equal(t.calls.lessons, 0);
  assert.equal(t.calls.confirmed, 0);
  await assert.rejects(t.P.autotests(sampleCase.ID, 'api'), /sample/i);
  assert.ok(t.P.docsDraft(sampleCase.ID).markdown.length > 0);
});

test('every defect in the sample is a real seeded defect of the demo shop', () => {
  const real = sampleCase.items().filter((i) => i.id !== 'api:4');
  for (const i of real) {
    const text = [i.title, i.detail].join(' ');
    const hit = DEFECTS.filter((d) => d.ticket === 'BENCH-2' && d.match.some((all) => all.every((re) => re.test(text))));
    assert.ok(hit.length, 'not a known defect: ' + i.title);
  }
});

test('the accuracy figures leave the sample out (server filter)', () => {
  const t = rig(); t.S.add();
  t.P.act(sampleCase.ID, 'confirm', { decisions: {} });
  const all = [...t.P.cases.values()];
  const withSample = acc.fromDecisions(all), without = acc.fromDecisions(all.filter((c) => !c.sample));
  assert.notDeepEqual(withSample, without);
});
