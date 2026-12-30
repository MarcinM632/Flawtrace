// Every agent through the real server, with a stand-in for the claude CLI (fixtures/fake-claude.js) and the verifier on.
// It proves, for each agent: the run starts in the right place with the right instructions, the report comes back, the
// skills the agent is told to load are recorded as loaded (and a skill it skips is recorded as missing), and the
// verifier checks the reports it is meant to check. The second test walks the whole Test Flow chain by hand-over.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');
let proc, base, dataDir, promptLog, ctl;
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch (_) { data = text; }
  return { status: res.status, data };
};

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-agents-e2e-'));
  const knowledge = path.join(dataDir, 'knowledge');
  fs.mkdirSync(knowledge);
  fs.writeFileSync(path.join(knowledge, 'how-we-test.md'), '# How we test\nBoundaries first.\n');
  fs.mkdirSync(path.join(dataDir, 'runs'));
  fs.writeFileSync(path.join(dataDir, 'bugs.json'), '[]');
  fs.writeFileSync(path.join(dataDir, 'jira-sync.json'), JSON.stringify({ lastTry: Date.now(), lastOk: Date.now(), lastComments: Date.now(), added: 0, found: 0, error: '' }));
  fs.writeFileSync(path.join(dataDir, 'sources.json'), JSON.stringify({ knowledgeDir: knowledge, repos: [], api: { baseUrl: 'http://127.0.0.1:9', authHeader: 'Authorization', authValue: '', specs: [], readOnly: true } }));
  promptLog = path.join(dataDir, 'prompts.jsonl');
  ctl = path.join(dataDir, 'fake-ctl.txt');
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  proc = spawn(process.execPath, ['server.js'], { cwd: APP, env: { ...process.env, PORT: String(port), QA_DATA_DIR: dataDir, QA_SOURCES_FILE: '', QA_API_KEY: 'k', JIRA_SYNC_MINUTES: '999999',
    QA_CLAUDE_CMD: path.join(__dirname, 'fixtures', 'fake-claude.js'), FAKE_CLAUDE_LOG: promptLog, FAKE_CLAUDE_CTL: ctl, QA_VERIFIER: '1', QA_UI_FORM_HINTS: '0', QA_UI_PREFLIGHT: '0', QA_UI_SPLIT: '0', QA_UI_VERIFY: '0', QA_OSV: '0', QA_FT_ENV_CHECK: '0', QA_MAX_PARALLEL: '20' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (code) => reject(new Error('server exited early: ' + code)));
  });
  const up = await call('POST', '/api/sources/specs/upload', { name: 'pets', text: fs.readFileSync(path.join(__dirname, 'fixtures', 'petstore.json'), 'utf8') });
  assert.equal(up.status, 200, JSON.stringify(up.data));
});
after(() => { if (proc) proc.kill(); if (process.env.KEEP_E2E) { console.log('kept ' + dataDir); return; } try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* temp */ } });

async function finished(id, ms = 60000) {
  const end = Date.now() + ms;
  let run;
  while (Date.now() < end) {
    run = (await call('GET', '/api/runs/' + id)).data;
    if (run.meta && run.meta.status !== 'running' && !run.meta.queued) return run;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('run did not finish: ' + JSON.stringify(run && run.meta && { status: run.meta.status, error: run.meta.error }));
}
const start = async (agent, ticket, extra = {}) => {
  const r = await call('POST', '/api/runs', { agent, ticket, ...extra });
  assert.equal(r.status, 201, agent + ': ' + JSON.stringify(r.data));
  return r.data.id;
};

// What each agent's report says (fixtures/fake-claude.js), so a report in the wrong agent's format is caught.
const MARK = {
  core: /update path/, svc: /update path/, mcp: /update path/, static: /15 minutes in the description/, design: /Password length \[BVA\]/,
  planning: /\[product\] P1/, analysis: /Coverage matrix/, implementation: /## Procedure/, completion: /Co to jest:/,
  qamcp: /8-character password is rejected/, execution: /8-character password is rejected/, pentest: /8-character password is rejected/,
  uitest: /\[s1\] PASS/, autotest: /writes no files/, // the stand-in writes no test, so this run must not count as done
};
const TASK = 'DEMO-1: registration with a password of at least 8 characters';

test('every agent: runs, reports in its own format, loads its skills, and the verifier checks what it should', async () => {
  const agents = (await call('GET', '/api/agents')).data;
  const keys = Object.keys(MARK);
  const listed = (Array.isArray(agents) ? agents : agents.agents || []).map((a) => a.key);
  for (const k of keys) assert.ok(listed.includes(k), 'the agent ' + k + ' is listed: ' + listed.join(', '));
  const ids = {};
  for (const k of keys) ids[k] = await start(k, TASK, k === 'uitest' ? { url: 'http://127.0.0.1:9/#/register' } : {});
  let verified = 0;
  for (const k of keys) {
    const run = await finished(ids[k]);
    const m = run.meta;
    assert.equal(m.status, k === 'autotest' ? 'failed' : 'done', k + ': ' + m.error);
    if (k === 'autotest') assert.match(m.error, /The agent wrote no tests, although its report may say so/);
    assert.match(m.report || '', MARK[k], k + ' got the report of another agent: ' + (m.report || '').slice(0, 120));
    const s = m.skills;
    if (k === 'autotest' || ['qamcp', 'execution', 'pentest', 'uitest'].includes(k)) {
      assert.ok(s && s.inPrompt.length >= 3 && !s.inPromptMissing.length, k + ' has its skills in the prompt: ' + JSON.stringify(s));
    } else {
      assert.ok(s && s.expected.length >= 3, k + ' has skills to load: ' + JSON.stringify(s));
      assert.deepEqual(s.missing, [], k + ' loaded every skill it was told to');
      assert.ok(s.loaded.every((x) => x.who === 'main'));
      const tools = run.events.filter((e) => e.type === 'tool' && /^Skill: /.test(e.text)).map((e) => e.text.slice(7));
      assert.ok(s.expected.every((n) => tools.includes(n)), k + ': the Skill calls are in the run log');
    }
    const v = m.audit && m.audit.verifier;
    if (v && !/not used for this report type/.test(v.error || '')) { assert.equal(v.ran, true, k + ': ' + v.error); verified++; }
  }
  assert.ok(verified >= 5, 'the verifier checked the reports of the analysis agents: ' + verified);
  // Each agent ran with its own instructions: the folder agents in their folder, the others with their mode's rules.
  const log = fs.readFileSync(promptLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(log.some((x) => /TRYB APLIKACJI — PENTEST/.test(x.system)), 'pentest got its rules');
  assert.ok(log.some((x) => /APP MODE: UI TESTS/.test(x.system) && /PAGE UNDER TEST/.test(x.prompt)), 'UI Tests got its rules and the page');
  assert.ok(log.some((x) => /TRYB APLIKACJI — AUTOTESTS/.test(x.system)), 'Autotests got its rules');
});

test('a skill the agent does not load is recorded as missing', async () => {
  fs.writeFileSync(ctl, 'risk-assessment');
  try {
    const run = await finished(await start('planning', TASK));
    assert.equal(run.meta.status, 'done');
    assert.deepEqual(run.meta.skills.missing, ['risk-assessment']);
  } finally { fs.writeFileSync(ctl, ''); }
});

test('Test Flow: each phase hands its report to the next, from planning to completion', async () => {
  const chain = ['planning', 'analysis', 'design', 'implementation', 'execution', 'completion'];
  let id = await start('planning', 'DEMO-2: the account locks after 5 failed sign-ins');
  for (let i = 0; i < chain.length; i++) {
    const run = await finished(id);
    assert.equal(run.meta.agent, chain[i]);
    assert.equal(run.meta.status, 'done', chain[i] + ': ' + run.meta.error);
    assert.equal(run.meta.ticket, 'DEMO-2: the account locks after 5 failed sign-ins', 'the ticket stays the same along the chain');
    if (i === chain.length - 1) {
      const end = await call('POST', `/api/runs/${id}/push`, {});
      assert.equal(end.status, 400, 'completion is the last phase');
      break;
    }
    const pushed = await call('POST', `/api/runs/${id}/push`, {});
    assert.ok([200, 201].includes(pushed.status), chain[i] + ' -> ' + JSON.stringify(pushed.data));
    const next = pushed.data.id || (pushed.data.run && pushed.data.run.id);
    assert.ok(next, JSON.stringify(pushed.data));
    const again = await call('POST', `/api/runs/${id}/push`, {});
    assert.equal(again.status, 409, 'a phase is handed over once');
    const nrun = await finished(next);
    assert.match(nrun.meta.notes, new RegExp('Phase report: ' + run.meta.label), 'the next phase got the report of ' + chain[i]);
    assert.match(nrun.meta.notes, MARK[chain[i]]);
    id = next;
  }
});

test('Test Flow: only a chain that somebody started moves on by itself; a single run does not', async () => {
  const single = await start('planning', 'DEMO-3: the account locks after 5 failed sign-ins'), chain = await start('planning', 'DEMO-4: the account locks after 5 failed sign-ins', { chain: true });
  await finished(single); await finished(chain);
  const no = await call('POST', `/api/runs/${single}/push`, { auto: true });
  assert.equal(no.status, 409); assert.match(no.data.error, /not to a Test Flow chain/);
  const yes = await call('POST', `/api/runs/${chain}/push`, { auto: true });
  assert.equal(yes.status, 201, JSON.stringify(yes.data)); assert.equal((await finished(yes.data.id)).meta.source, 'flow-auto');
  assert.equal((await call('POST', `/api/runs/${single}/push`, {})).status, 201, 'a person can still push a single run on');
});

async function waitCase(id, until, ms = 60000) {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) {
    v = (await call('GET', '/api/fulltest/' + id)).data;
    if (until(v)) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('case did not get there: ' + JSON.stringify(v && { status: v.status, pause: v.pause }));
}
const settled = (c) => ['waiting', 'done', 'paused', 'failed', 'cancelled'].includes(c.status);

// The paid check `--agents api=qamcp` (scripts/verify-agents.sh) rests on this path: the Full test hands the design to
// QA MCP in the API phase, and the benchmark scorer reads its report (same layout as Execution) for the seeded defects.
test('Full test with QA MCP in the API phase: it gets the design and the benchmark scorer reads its report', async () => {
  const created = await call('POST', '/api/fulltest', { task: TASK, stages: { static: true, whitebox: false, design: true, api: true, ui: false }, agents: { api: 'qamcp' } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const v = await waitCase(created.data.id, settled);
  assert.equal(v.stages.api.status, 'done', JSON.stringify(v.stages.api));
  const run = (await call('GET', '/api/runs/' + v.stages.api.runId)).data;
  assert.equal(run.meta.agent, 'qamcp');
  assert.match(run.meta.ticket, /8-character password|test design/i, 'the design is the work it was given');
  const { score } = require('../lib/eval-score');
  const s = score({ 'BENCH-1': { static: '', whitebox: '', api: String(run.meta.report || ''), ui: '' } }, require('../eval/expected'));
  assert.deepEqual(s.foundList.map((d) => d.id), ['R2'], 'its report is read like an Execution report');
});

// A Full test (or `npm run eval -- --agents whitebox=svc`) with App B or App C: the agent runs the whitebox phase and the
// benchmark scorer reads its report like the one of App A (same instructions and skills, test/agent-validators.test.js).
for (const agent of ['svc', 'mcp']) {
  test(`Full test with ${agent} in the whitebox phase: it runs and the benchmark scorer reads its report`, async () => {
    fs.writeFileSync(ctl, 'codechange');
    let v;
    try {
      const created = await call('POST', '/api/fulltest', { task: TASK, stages: { static: true, whitebox: true, design: false, api: false, ui: false }, agents: { whitebox: agent } });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      v = await waitCase(created.data.id, settled);
    } finally { fs.writeFileSync(ctl, ''); }
    assert.equal(v.stages.whitebox.status, 'done', JSON.stringify(v.stages.whitebox));
    const run = (await call('GET', '/api/runs/' + v.stages.whitebox.runId)).data;
    assert.equal(run.meta.agent, agent);
    const { findings } = require('../lib/eval-score');
    assert.ok(findings('whitebox', String(run.meta.report || '')).length > 0, 'the whitebox parser reads its report');
  });
}

test('a corrected report keeps its first version, so what the correction dropped can be measured', async () => {
  const id = await start('static', 'DEMO-5: the password rule');
  const run = await finished(id);
  assert.ok(run.meta.audit, 'the report was checked');
  if (run.meta.audit.corrected) assert.ok(run.meta.reportBefore && run.meta.reportBefore.length > 20, 'the first report is kept');
  else assert.equal(run.meta.reportBefore, undefined, 'nothing to keep without a correction');
});

test('Full test: run again from the design keeps the review, a confirmed defect is listed with its case', async () => {
  const created = await call('POST', '/api/fulltest', { task: TASK, stages: { static: true, whitebox: false, design: true, api: true, ui: false } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const first = await waitCase(created.data.id, settled);
  assert.equal(first.status, 'waiting', JSON.stringify(first.pause));
  const busy = await call('POST', `/api/fulltest/${first.id}/rerun`, { from: 'nowhere' });
  assert.equal(busy.status, 400, 'an unknown phase is refused');
  const again = await call('POST', `/api/fulltest/${first.id}/rerun`, { from: 'design' });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.notEqual(again.data.id, first.id, 'a rerun is a new case');
  const second = await waitCase(again.data.id, settled);
  assert.equal(second.status, 'waiting');
  assert.equal(second.stages.static.runId, first.stages.static.runId, 'the review is reused, not paid again');
  assert.notEqual(second.stages.design.runId, first.stages.design.runId, 'the design ran again');
  const item = second.confirm.items.find((i) => i.layer === 'api');
  assert.ok(item, JSON.stringify(second.confirm.items));
  const done = await call('POST', `/api/fulltest/${second.id}/confirm`, { decisions: { [item.id]: 'defect' } });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  const listed = (await call('GET', '/api/defects?case=' + second.id)).data.defects;
  assert.equal(listed.length, 1);
  assert.match(listed[0].title, /8-character password is rejected/);
  assert.equal((await call('GET', '/api/defects?case=' + first.id)).data.defects.length, 0, 'the list is per case');
});

test('Full test: stop cancels the running phase; retry and continue refuse what is not paused', async () => {
  fs.writeFileSync(ctl, 'delay=4000');
  try {
    const created = await call('POST', '/api/fulltest', { task: TASK, stages: { static: true, whitebox: false, design: true, api: false, ui: false } });
    const id = created.data.id;
    const running = await waitCase(id, (c) => c.stages.static.status === 'running', 10000);
    const runId = running.stages.static.runId;
    assert.equal((await call('POST', `/api/fulltest/${id}/retry`, {})).status, 409, 'nothing to retry while it runs');
    const stopped = await call('POST', `/api/fulltest/${id}/stop`, {});
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.status, 'cancelled');
    assert.equal(stopped.data.stages.static.status, 'cancelled');
    const run = await finished(runId);
    assert.equal(run.meta.status, 'cancelled', 'the agent run itself was stopped');
    assert.equal((await call('GET', '/api/fulltest/' + id)).data.stages.design.status === 'running', false, 'nothing starts after a stop');
  } finally { fs.writeFileSync(ctl, ''); }
});
