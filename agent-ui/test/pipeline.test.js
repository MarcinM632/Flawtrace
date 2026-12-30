// Full tests: the server-side orchestrator, driven with fake runs (no agents, no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pl = require('../lib/pipeline');
const rf = require('../lib/report-format');

const STATIC = fs.readFileSync(path.join(__dirname, 'fixtures', 'static-sample-good.txt'), 'utf8');
const STATIC_CODE = STATIC.replace('(static: base branch develop)', '(whitebox: branch feature/DEMO-101)');
const STATIC_BLOCKED = STATIC.replace('NEEDS REWORK', 'BLOCKED').replace('[Interface] [Critical]', '[Impossible] [Critical]');
const WHITEBOX = 'DEMO-101\nwhitebox: 3 | diff: 40 | mode: whitebox | repos: 2 | contacts: 4 | callers: 9\n1. Off by one\nCo się dzieje: rejects only above\nPowinno być: reject at the limit\nDowód: LimitService.kt:41\nIntegracje: event customerLimit read in LimitCache.kt:8\nPoza zmianą: 9 callers checked\nSprawdzone i czyste: x\n';
const DESIGN = 'TEST DESIGN — DEMO-101\n## 1. Order at the limit [Boundary Value Analysis]\n- Place order with 5 open => rejected (src: LimitService.kt:41)\n## 2. Limit visible on the screen [Use case]\n- Open the rule page => shows maxOpenOrders (src: DEMO-101)\n';
const API_FAIL = '**BŁĄD** — one check failed\nReplikacja:\n1. Read the rule\nBłędy:\n1. Gdzie: `manager_read_check` krok 2\nOczekiwano: rejected\nOtrzymano: allowed\n';
const UI_FAIL = '## Steps\n[s1] PASS — open the page → ok\n## Checks\n[a1] FAIL — the field maxOpenOrders is visible (after s1)\n## Findings\nThe field is missing.';
const UI_OK = '## Steps\n[s1] PASS — open → ok\n## Checks\n[a1] PASS — the title is visible (after s1)\n## Findings\nNone';

function rig(over = {}) {
  const runs = new Map(); const started = []; let n = 0; const cancelled = [];
  const avail = { static: true, design: true, core: true, svc: true, mcp: true, execution: true, uitest: true, autotest: true, ...(over.avail || {}) };
  const AGENTS = Object.fromEntries(Object.keys(avail).map((k) => [k, { key: k }]));
  const deps = {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'qa-pl-')), runs, AGENTS, agentAvailable: (a) => avail[a.key],
    startRun: (agent, ticket, notes, extra) => {
      const id = 'r' + (++n); started.push({ id, agent, ticket, notes, extra });
      runs.set(id, { meta: { id, agent, ticket, status: 'running', report: null, reportStatus: null, costUsd: 0, url: (extra || {}).url }, events: [] }); return runs.get(id).meta;
    },
    autotestsFromRun: async (src, note, layer) => { deps.atCalls.push({ id: src.meta.id, note, layer }); return { id: 'at-' + layer }; }, atCalls: [],
    persistRun: () => {}, parseAnalysis: rf.parseAnalysis, parseDesign: rf.parseDesign, parseReport: rf.parseReport,
    uiTest: { acceptBlocker: (m) => (/^VERIFIED/.test(m.reportStatus || '') ? '' : `The status is ${m.reportStatus}, not VERIFIED.`), buildFlow: () => 'flow' },
    cancelRun: (r) => { cancelled.push(r.meta.id); r.meta.status = 'cancelled'; },
    sources: { confluencePublishTarget: () => over.target || { ready: true, space: 'QA' }, confluencePublish: async ({ title }) => ({ id: '9', url: 'https://c/wiki/9', created: true, title }) },
  };
  const P = pl.create(deps);
  const finish = (id, report, status = 'x', cost = 0.1, st = 'done') => { const m = runs.get(id).meta; m.status = st; m.report = report; m.reportStatus = status; m.costUsd = cost; m.finishedAt = Date.now(); };
  return { P, runs, started, finish, deps, cancelled };
}
const lastOf = (t, agent) => t.started.filter((s) => s.agent === agent).pop();
const dataText = (s, name) => { const f = (s.extra.dataFiles || []).find((x) => x.name === name); return f ? f.buffer.toString('utf8') : null; };

test('readers: verdict, code change, digests and results', () => {
  assert.equal(pl.staticVerdict(STATIC), 'NEEDS REWORK');
  assert.equal(pl.codeChangeFound(STATIC), false); assert.equal(pl.codeChangeFound(STATIC_CODE), true);
  assert.equal(pl.staticFindingCount(STATIC), 2);
  const d = pl.staticDigest(STATIC, { requirements: true });
  assert.match(d, /Verdict: NEEDS REWORK/); assert.match(d, /## Requirements/); assert.match(d, /Scenarios that did not match/); assert.match(d, /Open questions/);
  assert.doesNotMatch(pl.staticDigest(STATIC), /## Requirements/); assert.ok(pl.staticDigest(STATIC, { cap: 300 }).length <= 300);
  assert.match(pl.whiteboxDigest(WHITEBOX, rf.parseAnalysis), /1\. Off by one[\s\S]*Integrations: event customerLimit/);
  const a = pl.apiItems(API_FAIL, 'BŁĄD', rf.parseReport);
  assert.equal(a.length, 1); assert.match(a[0].detail, /expected: rejected \| got: allowed/);
  assert.deepEqual(pl.uiItems(UI_FAIL).map((i) => i.id), ['ui:a1']); assert.deepEqual(pl.uiItems(UI_OK), []);
  assert.ok(pl.apiProcedure('x'.repeat(20000)).length <= 8000);
  assert.match(pl.uiProcedure('d'), /autotest-x-ui01/, 'the tracks run together and must not create the same accounts');
  assert.match(pl.apiProcedure('d'), /autotest-x-api01/);
  assert.match(pl.uiProcedure('d'), /also when the design writes it as an endpoint call/);
  // A long design reaches the UI planner whole (it is split into parts); without the split it is cut as before.
  const long = 'x'.repeat(15000) + 'LAST CHECK';
  const prev = process.env.QA_UI_SPLIT;
  delete process.env.QA_UI_SPLIT;
  assert.match(pl.uiProcedure(long), /LAST CHECK$/);
  process.env.QA_UI_SPLIT = '0';
  assert.ok(pl.uiProcedure(long).length <= 8000);
  if (prev === undefined) delete process.env.QA_UI_SPLIT; else process.env.QA_UI_SPLIT = prev;
});

test('full flow: static -> whitebox -> design -> API and UI in parallel -> confirm -> autotests -> documentation', async () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', 'details of the task', { ui: true, url: 'https://app.example.com/login', username: 'qa', password: 'pw' });
  assert.equal(t.started.length, 1); assert.equal(t.started[0].agent, 'static');
  assert.match(dataText(t.started[0], 'task.md'), /details of the task/);
  assert.equal(v.stages.api.status, 'pending'); assert.equal(v.stages.ui.status, 'pending');

  t.P.tick(); assert.equal(t.started.length, 1, 'nothing starts while Static runs');
  t.finish('r1', STATIC_CODE, 'STATIC OK', 0.4); t.P.tick();
  const wb = lastOf(t, 'core'); assert.ok(wb, 'the change is in the code, so Whitebox runs');
  assert.match(dataText(wb, 'static-review.md'), /Verdict: NEEDS REWORK/);

  t.finish(wb.id, WHITEBOX, 'RAPORT OK', 0.5); t.P.tick();
  const ds = lastOf(t, 'design');
  assert.match(dataText(ds, 'static-review.md'), /## Requirements/);
  assert.match(dataText(ds, 'whitebox-findings.md'), /Off by one/);

  t.finish(ds.id, DESIGN, 'PROJEKT OK', 0.6); t.P.tick();
  const api = lastOf(t, 'execution'), ui = lastOf(t, 'uitest');
  assert.ok(api && ui, 'both tracks start in the same step');
  assert.match(api.ticket, /ONLY the checks that can be verified with endpoints[\s\S]*TEST DESIGN/);
  assert.match(ui.ticket, /only the checks .* web interface/);
  assert.deepEqual([api.extra.title, ui.extra.title], ['DEMO-101', 'DEMO-101'], 'the request is an instruction for the agent; on the lists the run has the name of its task');
  assert.deepEqual(ui.extra.credentials, { username: 'qa', password: 'pw' }); assert.equal(ui.extra.url, 'https://app.example.com/login');

  t.runs.get(api.id).events.push({ type: 'endpoint', text: 'manager_read_check' });
  t.finish(api.id, API_FAIL, 'BŁĄD', 0.3); t.P.tick(); assert.equal(t.P.get(t.P.list()[0].id).status, 'running', 'waits for the UI track');
  t.finish(ui.id, UI_FAIL, 'FAILED', 0.2); t.P.tick();
  const id = t.P.list()[0].id; let c = t.P.view(t.P.get(id));
  assert.equal(c.status, 'waiting'); assert.equal(c.confirm.items.length, 2);
  assert.equal(c.costUsd, 2.0);
  await assert.rejects(() => t.P.autotests(id, 'api'), /Confirm the results first/);

  c = t.P.act(id, 'confirm', { decisions: { 'api:1': 'defect', 'ui:a1': 'not-defect' }, note: 'checked by hand' });
  assert.equal(c.status, 'done'); assert.deepEqual(c.confirm.items.map((i) => i.decision), ['defect', 'not-defect']);
  assert.equal(t.started.length, 5, 'one run per stage, nothing repeated');

  await t.P.autotests(id, 'api'); await new Promise((r) => setImmediate(r));
  assert.equal(t.deps.atCalls.length, 1); assert.match(t.deps.atCalls[0].note, /Defects confirmed[\s\S]*manager_read_check|Defects confirmed/);
  assert.equal(t.P.get(id).autotests.api.state, 'started');
  await assert.rejects(() => t.P.autotests(id, 'ui'), /fully passed run/);

  const d = t.P.docsDraft(id);
  assert.match(d.markdown, /# Full test: DEMO-101/); assert.match(d.markdown, /Defect: \[API\]/); assert.match(d.markdown, /Not a defect: \[UI\]/); assert.match(d.html, /<h2>Task review/);
  // A defect of the page has no detail of its own: the document says what its checks showed.
  const seen = t.P.get(id).confirm.items[1]; Object.assign(seen, { decision: 'defect', title: 'A short password is accepted', members: [{ ref: 'a1', text: 'the list shows the new link (after s3)' }] });
  assert.ok(t.P.docsDraft(id).markdown.includes('Defect: [UI] A short password is accepted (the list shows the new link (after s3))')); seen.decision = 'not-defect';
  const pub = await t.P.publish(id); assert.equal(pub.url, 'https://c/wiki/9'); assert.equal(t.P.get(id).docs.id, '9');

  // How the writing ended is told in words, and the tests can be written again only when nothing of them is left to save.
  const at = (meta) => { t.runs.set('at-api', { meta: { id: 'at-api', agent: 'autotest', status: 'done', files: [{ path: 'tests/a/test_a.py' }], ...meta }, events: [] }); return t.P.view(t.P.get(id)).autotests.api.result; };
  const blocked = (why) => assert.rejects(() => t.P.autotests(id, 'api'), why);
  assert.equal(at({ status: 'running' }).busy, true); await blocked(/already being written/);
  const known = { state: 'defect', failing: ['tests/a/test_a.py::t[1]', 'tests/a/test_a.py::t[7]'] }, pending = { state: 'pending' };
  assert.match(at({ staging: pending, verify: { state: 'passed' } }).text, /every test passed twice\. Not saved yet/); await blocked(/already written \(Verified/);
  assert.match(at({ staging: pending, verify: known }).text, /^2 tests fail because of a possible defect, the others pass\. Not saved yet/); await blocked(/Open the run to decide/);
  assert.match(at({ staging: { state: 'saved', known: known.failing }, verify: known }).text, /^Saved to autotests\/, 2 tests wait in quarantine until the defect is fixed/); await blocked(/already written/);
  assert.match(t.P.docsDraft(id).markdown, /API: Saved to autotests\/, 2 tests wait in quarantine until the defect is fixed \(run at-api\)/);
  assert.equal(at({ stack: 'ts-playwright', staging: pending, testRun: { state: 'failed' } }).text, 'Written, they fail on the page. Not saved yet'); await blocked(/already written/);
  for (const [meta, says] of [[{ status: 'failed', error: 'limit reached' }, /Not written: limit reached/], [{ status: 'cancelled' }, /Cancelled/], [{ files: [] }, /wrote no tests/], [{ staging: { state: 'discarded' }, verify: known }, /Discarded/],
    [{ staging: pending, verify: { state: 'flaky', summary: '1 test failed, then passed' } }, /Not verified: 1 test failed, then passed/], [{ staging: pending, verify: { state: 'defect' } }, /fail because of a possible defect/]]) {
    const r = at(meta); assert.match(r.text, says); assert.equal(r.again, true, r.text);
  }
  await t.P.autotests(id, 'api'); await new Promise((r) => setImmediate(r));
  assert.equal(t.deps.atCalls.length, 2, 'written once more');
});

test('gate: a BLOCKED review pauses the case; continue goes on; no change in code means no Whitebox', () => {
  const t = rig();
  t.P.createCase('A task without a ticket key', '', {});
  t.finish('r1', STATIC_BLOCKED, 'STATIC OK'); t.P.tick();
  let c = t.P.view(t.P.get(t.P.list()[0].id));
  assert.equal(c.status, 'paused'); assert.deepEqual(c.pause.actions, ['continue', 'stop']); assert.equal(t.started.length, 1);
  c = t.P.act(c.id, 'continue');
  assert.equal(c.stages.whitebox.status, 'skipped'); assert.equal(t.started.length, 2); assert.equal(t.started[1].agent, 'design', 'no change in the code: straight to the design');
});

test('nothing to run: no environment and no page address means the case ends after the design', () => {
  const t = rig({ avail: { execution: false } });
  const v = t.P.createCase('DEMO-1', '', { ui: false });
  assert.match(v.stages.api.note, /no test environment/); assert.equal(v.stages.ui.status, 'skipped');
  t.finish('r1', STATIC, 'x'); t.P.tick(); t.finish('r2', DESIGN, 'x'); t.P.tick();
  const c = t.P.view(t.P.get(v.id)); assert.equal(c.status, 'done'); assert.equal(c.confirm.auto, true); assert.equal(t.started.length, 2);
});

test('a clean execution needs no confirmation and the whitebox can be switched off', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-2', '', { whitebox: 'skip', ui: true, url: 'https://x.example.com' });
  t.finish('r1', STATIC_CODE, 'x'); t.P.tick(); assert.equal(lastOf(t, 'core'), undefined); t.finish('r2', DESIGN, 'x'); t.P.tick();
  t.finish(lastOf(t, 'execution').id, '**SUKCES** — all good\nReplikacja:\n1. read\n', 'SUKCES'); t.finish(lastOf(t, 'uitest').id, UI_OK, 'VERIFIED'); t.P.tick();
  const c = t.P.view(t.P.get(v.id)); assert.equal(c.status, 'done'); assert.equal(c.confirm.auto, true);
});

test('budget pauses before the next phase; continue allows the next step', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-3', '', { budgetUsd: 1 });
  t.finish('r1', STATIC, 'x', 1.5); t.P.tick();
  let c = t.P.view(t.P.get(v.id)); assert.equal(c.status, 'paused'); assert.match(c.pause.reason, /budget/); assert.equal(t.started.length, 1);
  c = t.P.act(v.id, 'continue'); assert.equal(c.status, 'running'); assert.equal(t.started.length, 2);
});

test('a failed run pauses with retry; retry starts one new run for that stage only; stop cancels what runs', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-4', '', {});
  t.finish('r1', null, null, 0, 'failed'); t.P.tick();
  let c = t.P.view(t.P.get(v.id)); assert.equal(c.status, 'paused'); assert.deepEqual(c.pause.actions, ['retry', 'stop']);
  c = t.P.act(v.id, 'retry'); assert.equal(t.started.length, 2); assert.equal(t.started[1].agent, 'static');
  c = t.P.act(v.id, 'stop'); assert.equal(c.status, 'cancelled'); assert.deepEqual(t.cancelled, ['r2']);
  assert.throws(() => t.P.act(v.id, 'continue'), /Nothing is waiting/);
});

test('state survives a restart; a lost run is reported, not waited for', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-5', '', {});
  const again = pl.create({ ...t.deps, runs: new Map() }); again.load();
  again.tick();
  const c = again.view(again.get(v.id));
  assert.equal(c.status, 'paused'); assert.match(c.stages.static.note, /lost/);
});

test('validation: short task, bad page address', () => {
  const t = rig();
  assert.throws(() => t.P.createCase('ab'), /at least 3/);
  assert.throws(() => t.P.createCase('DEMO-6', '', { ui: true, url: 'ftp://x' }), /http\(s\)/);
  assert.throws(() => t.P.createCase('DEMO-6', '', { ui: true, url: 'https://u:p@x.com' }), /without a user name/);
  assert.throws(() => rig({ avail: { static: false } }).P.createCase('DEMO-6'), /Static cannot run/);
});

test('phase selection: only the chosen phases run, the rest are "not selected"', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-7', '', { stages: { static: true, whitebox: false, design: false, api: false, ui: false } });
  assert.equal(v.stages.design.status, 'skipped'); assert.equal(v.stages.api.status, 'skipped');
  t.finish('r1', STATIC, 'x'); t.P.tick();
  const c = t.P.view(t.P.get(v.id)); assert.equal(c.status, 'done'); assert.equal(t.started.length, 1);
});

test('phase selection: execution alone runs from the task text, with no static review and no design', () => {
  const t = rig();
  const v = t.P.createCase('Check the order limit', 'details', { stages: { static: false, whitebox: false, design: false, api: true, ui: false } });
  assert.equal(v.stages.static.status, 'skipped');
  const ex = lastOf(t, 'execution'); assert.ok(ex, 'the API track starts at once');
  assert.match(ex.ticket, /Check the order limit/); assert.match(ex.ticket, /no test design was selected/);
  assert.equal(t.started.filter((s) => s.agent === 'static' || s.agent === 'design').length, 0);
});

test('phase selection: design without a static review still gets the task; nothing selected is refused', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-8', 'more', { stages: { static: false, whitebox: false, design: true, api: false, ui: false } });
  const d = lastOf(t, 'design'); assert.ok(d); assert.equal(dataText(d, 'static-review.md'), null); assert.match(dataText(d, 'task.md') || '', /more/);
  assert.throws(() => t.P.createCase('DEMO-9', '', { stages: { static: false, whitebox: false, design: false, api: false, ui: false } }), /at least one/);
  assert.ok(v.id);
});

test('handoff: another agent in the review phase still gates and feeds the design; a long design reaches the API track whole', () => {
  const t = rig({ avail: { planning: true, analysis: true } });
  const PLAN = 'NOTICKET-0 — limit\nRepo/mode: shop (whitebox: branch feature/x)\n\n## Risks\n- [product] P1 limit off by one | likelihood: high\n\n## Verdict\nSTATUS: WYMAGA POPRAWY — P1\n\n## Validation\nvalidator ok\n';
  t.P.createCase('DEMO-7', '', { agents: { static: 'planning', whitebox: 'analysis' } });
  assert.equal(t.started[0].agent, 'planning');
  t.finish('r1', PLAN, 'x'); t.P.tick();
  const c = t.P.get(t.P.list()[0].id);
  assert.equal(c.static.verdict, 'NEEDS REWORK'); assert.equal(c.static.findings, 1); assert.equal(c.static.codeChange, true);
  const wb = lastOf(t, 'analysis'); assert.ok(wb, 'the chosen agent runs the whitebox phase');
  assert.match(dataText(wb, 'static-review.md'), /P1 limit off by one/);
  assert.doesNotMatch(dataText(wb, 'static-review.md'), /validator ok/);
  t.finish(wb.id, 'NOTICKET-0\n\n## Strategy\nRisk based: the limit rule', 'x'); t.P.tick();
  const ds = lastOf(t, 'design');
  assert.match(dataText(ds, 'whitebox-findings.md'), /Risk based: the limit rule/);
  const LONG = DESIGN + Array.from({ length: 250 }, (_, i) => `## ${i + 3}. Case ${i + 3}\n- Step => result ${i + 3} (src: DEMO-7)\n`).join('');
  t.finish(ds.id, LONG, 'PROJEKT OK'); t.P.tick();
  const api = lastOf(t, 'execution');
  assert.match(api.ticket, /attached file test-design\.md/);
  assert.match(dataText(api, 'test-design.md'), /Case 252/);
});

test('the case file is written only when the case changed', () => {
  const t = rig();
  t.P.createCase('DEMO-8', '', {});
  const id = t.P.list()[0].id; const f = path.join(t.deps.dir, id + '.json');
  const before = fs.statSync(f).mtimeMs; const at = t.P.get(id).updatedAt;
  for (let i = 0; i < 5; i++) t.P.tick();
  assert.equal(t.P.get(id).updatedAt, at); assert.equal(fs.statSync(f).mtimeMs, before);
  t.finish('r1', STATIC, 'x'); t.P.tick();
  assert.notEqual(fs.readFileSync(f, 'utf8'), '');
  assert.match(fs.readFileSync(f, 'utf8'), /"static":\{"verdict"/);
});

test('a stage whose run waits for a slot shows it as queued, and stops when the run starts', () => {
  const t = rig();
  t.P.createCase('DEMO-9', '', {});
  const id = t.P.list()[0].id;
  t.runs.get('r1').meta.queued = { reason: 'slot', place: 2, limit: 3 };
  t.P.tick(); assert.deepEqual(t.P.view(t.P.get(id)).stages.static.queued, { reason: 'slot', place: 2, limit: 3 });
  delete t.runs.get('r1').meta.queued;
  t.P.tick(); assert.equal(t.P.view(t.P.get(id)).stages.static.queued, undefined);
});

test('a status change of a case is told once to onStatus (notifications); loading from disk says nothing', () => {
  const t = rig();
  const seen = [];
  t.deps.onStatus = (c, prev) => seen.push(`${prev}>${c.status}`);
  t.P.createCase('DEMO-9', '', { ui: false });
  t.P.tick();
  t.finish('r1', '', 'x', 0, 'failed'); t.P.tick(); t.P.tick();
  assert.deepEqual(seen, ['running>paused']);
  const again = pl.create({ ...t.deps, onStatus: () => seen.push('restart') });
  again.start(60000); again.tick();
  assert.deepEqual(seen, ['running>paused']);
});

test('run again from a phase: the earlier phases keep their runs and cost nothing; the chosen phase and those after it run anew', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', 'details', {});
  t.finish('r1', STATIC_CODE, 'STATIC OK', 0.4); t.P.tick();
  const wb = lastOf(t, 'core'); t.finish(wb.id, WHITEBOX, 'RAPORT OK', 0.5); t.P.tick();
  const ds = lastOf(t, 'design'); t.finish(ds.id, DESIGN, 'DESIGN OK', 0.3); t.P.tick();
  const api = lastOf(t, 'execution'); t.finish(api.id, API_FAIL, 'BŁĄD', 0.2); t.P.tick();
  assert.equal(t.P.view(t.P.get(v.id)).status, 'waiting');

  const before = t.started.length;
  const n = t.P.rerun(v.id, 'execute');
  assert.notEqual(n.id, v.id, 'a new test, the earlier one stays as it was');
  assert.equal(t.started.length, before + 1, 'only the execution runs again');
  assert.equal(t.started[t.started.length - 1].agent, 'execution');
  assert.equal(n.stages.design.runId, ds.id); assert.equal(n.stages.design.reused, v.id); assert.equal(n.stages.static.reused, v.id);
  assert.equal(n.costUsd, 0, 'the kept phases were paid for in the earlier test');
  assert.deepEqual(n.options.rerunOf, { id: v.id, from: 'execute' });
  assert.equal(t.P.view(t.P.get(v.id)).status, 'waiting');

  assert.throws(() => t.P.rerun(n.id, 'design'), /still running/);
  t.P.act(n.id, 'stop');
  const w = t.P.rerun(n.id, 'whitebox');
  assert.equal(t.started[t.started.length - 1].agent, 'core', 'whitebox runs again, from the kept static review');
  assert.equal(w.stages.static.runId, 'r1'); assert.equal(w.stages.design.status, 'pending');
  assert.throws(() => t.P.rerun(v.id, 'nope'), /Choose the phase/);

  const x = t.P.createCase('DEMO-102', '', {}); t.P.act(x.id, 'stop');
  assert.throws(() => t.P.rerun(x.id, 'design'), /Static review did not finish/);
  assert.equal(t.P.rerun(x.id, 'static').stages.static.status, 'running');
});

test('Test analysis: off by default; selected, it runs after the whitebox and its report reaches the design; when it fails, the design goes on', () => {
  const off = rig();
  const v0 = off.P.createCase('DEMO-101', '', {});
  assert.equal(v0.stages.analysis.status, 'skipped'); assert.equal(v0.stages.analysis.note, 'not selected');

  const t = rig({ avail: { analysis: true } });
  const v = t.P.createCase('DEMO-101', 'details', { stages: { static: true, whitebox: true, analysis: true, design: true, api: true } });
  assert.equal(v.stages.analysis.status, 'pending');
  t.finish('r1', STATIC_CODE, 'STATIC OK', 0.4); t.P.tick();
  const wb = lastOf(t, 'core'); t.finish(wb.id, WHITEBOX, 'RAPORT OK', 0.5); t.P.tick();
  const an = lastOf(t, 'analysis'); assert.ok(an, 'the analysis runs after the whitebox');
  assert.equal(lastOf(t, 'design'), undefined, 'the design waits for the analysis');
  assert.match(dataText(an, 'static-review.md'), /## Requirements/);
  assert.match(dataText(an, 'whitebox-findings.md'), /Off by one/);
  t.finish(an.id, 'STRATEGY: risk based\nTC1 [P1] order at the limit is rejected\nCOVERAGE: TC1 covers R1', 'STATUS: SUKCES', 0.3); t.P.tick();
  const ds = lastOf(t, 'design');
  assert.match(dataText(ds, 'test-analysis.md'), /# Test analysis[\s\S]*TC1 \[P1\] order at the limit/);
  assert.equal(t.P.view(t.P.get(v.id)).stages.analysis.status, 'done');

  // A failed analysis does not stop the test.
  const f = rig({ avail: { analysis: true } });
  const w = f.P.createCase('DEMO-102', '', { stages: { static: true, whitebox: false, analysis: true, design: true, api: false } });
  f.finish('r1', STATIC, 'STATIC OK'); f.P.tick();
  const fa = lastOf(f, 'analysis'); f.finish(fa.id, '', 'x', 0.1, 'failed'); f.P.tick();
  const fd = lastOf(f, 'design'); assert.ok(fd, 'the design starts without the analysis');
  assert.equal(dataText(fd, 'test-analysis.md'), null);
  assert.match(f.P.view(f.P.get(w.id)).stages.analysis.note, /design goes on without it/);

  // Not available: skipped with the reason, the design runs.
  const n = rig();
  const x = n.P.createCase('DEMO-103', '', { stages: { static: true, whitebox: false, analysis: true, design: true, api: false } });
  n.finish('r1', STATIC, 'STATIC OK'); n.P.tick();
  assert.equal(n.P.view(n.P.get(x.id)).stages.analysis.status, 'skipped'); assert.ok(lastOf(n, 'design'));
});

test('a case saved before Test analysis existed loads with it as "not selected"', () => {
  const t = rig();
  const v = t.P.createCase('DEMO-101', '', {});
  const file = path.join(t.deps.dir, v.id + '.json');
  const c = JSON.parse(fs.readFileSync(file, 'utf8')); delete c.stages.analysis; fs.writeFileSync(file, JSON.stringify(c));
  const P2 = pl.create({ ...t.deps }); P2.load();
  assert.equal(P2.view(P2.get(v.id)).stages.analysis.status, 'skipped');
  assert.doesNotThrow(() => P2.list());
});

test('run again from Test analysis runs it even when the earlier test had not selected it', () => {
  const t = rig({ avail: { analysis: true } });
  const v = t.P.createCase('DEMO-104', '', { stages: { static: true, whitebox: false, design: true, api: false } });
  t.finish('r1', STATIC, 'STATIC OK'); t.P.tick();
  t.finish(lastOf(t, 'design').id, DESIGN, 'PROJEKT OK'); t.P.tick();
  assert.equal(t.P.view(t.P.get(v.id)).status, 'done');
  const n = t.P.rerun(v.id, 'analysis');
  assert.equal(n.stages.static.reused, v.id);
  assert.ok(lastOf(t, 'analysis'), 'the analysis runs');
  assert.match(pl.analysisDigest('x'.repeat(20000) + 'COVERAGE MATRIX'), /COVERAGE MATRIX/, 'the end of a long analysis reaches the design');
});

test('several users: names for the design and the UI run, no login on disk, a lost login pauses the test instead of testing as a visitor', () => {
  const t = rig();
  const body = { stages: { static: false, whitebox: false, design: true, api: false, ui: true }, url: 'https://app.example.com/', username: 'anna', password: 'Secret-a', userLabel: 'employee', users: [{ label: 'manager', username: 'marek', password: 'Secret-m' }, { label: 'guest' }] };
  assert.throws(() => t.P.createCase('DEMO-20', '', { ...body, users: [{ label: 'Employee' }] }), (e) => e.status === 400 && /Two users/.test(e.message));
  const v = t.P.createCase('DEMO-20', '', body);
  assert.deepEqual([v.options.users, v.options.signIn, v.hasLogin, v.needsLogin], [['employee', 'manager', 'guest'], true, true, false]);
  const d = lastOf(t, 'design');
  assert.match(d.notes, /employee, manager, guest \(a visitor, not signed in\)/);
  assert.doesNotMatch(d.notes, /anna|Secret/);
  t.finish(d.id, DESIGN); t.P.tick();
  const ui = lastOf(t, 'uitest');
  assert.deepEqual(ui.extra.credentials.others.map((u) => u.label), ['manager', 'guest']);
  assert.doesNotMatch(fs.readFileSync(path.join(t.deps.dir, v.id + '.json'), 'utf8'), /Secret|marek/);
  t.finish(ui.id, UI_OK, 'VERIFIED'); t.P.tick();

  // The app restarts: the case is read from disk, the logins are gone.
  const after = pl.create(t.deps); after.start(1e9); after.stopTimer();
  assert.equal(after.view(after.get(v.id)).needsLogin, true);
  const again = after.rerun(v.id, 'execute');
  assert.deepEqual([again.status, again.pause.stage], ['paused', 'login']);
  const n = t.started.length;
  assert.throws(() => after.act(again.id, 'retry', { users: [{ label: 'x', username: 'only' }] }), /both a user name and a password/);
  const { stages, url, ...login } = body;
  assert.equal(after.act(again.id, 'retry', login).status, 'running');
  assert.equal(t.started.length, n + 1);
  assert.deepEqual(lastOf(t, 'uitest').extra.credentials.others.map((u) => u.username), ['marek', '']);
  // Or go on without them, knowingly.
  const third = pl.create(t.deps); third.start(1e9); third.stopTimer();
  const c3 = third.rerun(v.id, 'execute');
  third.act(c3.id, 'continue');
  assert.equal(lastOf(t, 'uitest').extra.credentials, undefined);
});
