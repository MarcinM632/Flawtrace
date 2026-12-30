// System map: the tab must show the real state, so these tests tie it to the pipeline, the agents and their folders.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const sm = require('../lib/system-map');
const { STAGE_KEYS } = require('../lib/pipeline');
const { PHASES } = require('../lib/agent-routes');
const agentsLib = require('../lib/agents');
const { AGENTS_ROOT } = require('../lib/config');

const skill = (dir, name, desc) => {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\n# ${name}\n`);
};

/** A small agents root: two agents (one with its own skills, one with a shared group), the verifier and the foundation. */
function fixture() {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'smap-')), 'agents');
  fs.mkdirSync(path.join(root, 'static'), { recursive: true });
  fs.writeFileSync(path.join(root, 'static', 'CLAUDE.md'), '# static');
  skill(path.join(root, 'static', '.claude', 'skills'), 'scenario-dry-run', 'Runs scenarios. Second sentence.');
  skill(path.join(root, '_shared', 'qamcp-skills'), 'result-triage', 'Sorts results.');
  skill(path.join(root, '_shared', 'qamcp-skills'), 'procedure-execution', 'Runs a procedure.');
  fs.mkdirSync(path.join(root, 'claudeAgentVerifier'), { recursive: true });
  fs.writeFileSync(path.join(root, 'claudeAgentVerifier', 'CLAUDE.md'), '# v');
  skill(path.join(root, 'claudeAgentVerifier', '.claude', 'skills'), 'quote-vs-line-check', 'Checks quotes.');
  fs.mkdirSync(path.join(root, '_shared', 'domain-rules'), { recursive: true });
  fs.writeFileSync(path.join(root, '_shared', 'domain-rules', 'brief.md'), 'gate');
  const AGENTS = {
    static: { label: 'Static', dir: 'static', mode: 'static' },
    execution: { label: 'Execution', absDir: root, mode: 'execution' },
    qamcp: { label: 'QA MCP', absDir: root, mode: 'qamcp' },
  };
  const lib = {
    AGENTS,
    agentDir: (a) => a.absDir || path.join(root, a.dir),
    agentAvailable: (a) => a.mode !== 'execution' && a.mode !== 'qamcp',
    agentReason: () => 'Connect the test environment API under Sources first.',
  };
  const phases = { static: { def: 'static', allowed: ['static'] }, api: { def: 'execution', allowed: ['execution'] } };
  return { root, lib, phases };
}

test('every phase of the Full test pipeline and of agent routing is on the map', () => {
  const shown = new Set(sm.FLOW.filter((n) => n.phase).map((n) => n.phase));
  for (const k of STAGE_KEYS) assert.ok(shown.has(k), `pipeline stage "${k}" is missing from the System map`);
  for (const k of Object.keys(PHASES)) assert.ok(shown.has(k), `routing phase "${k}" is missing from the System map`);
});

test('every agent has a role and a group the page knows', () => {
  const groups = new Set(sm.GROUPS.map(([id]) => id));
  for (const k of Object.keys(agentsLib.AGENTS)) {
    assert.ok(sm.ROLE[k], `agent "${k}" has no role on the System map`);
    assert.ok(groups.has(sm.ROLE[k][0]), `agent "${k}" is in an unknown group`);
  }
  for (const t of sm.TESTING) for (const w of t.who) assert.ok(agentsLib.AGENTS[w] || w === 'verifier', `testing row names unknown agent "${w}"`);
});

test('build: agents with their own and shared skills, availability, the verifier and the last run', () => {
  const { root, lib, phases } = fixture();
  const v = sm.build({
    agentsLib: lib, agentsRoot: root, phases, stageKeys: ['static', 'api'], verifierOn: true,
    runMetas: [{ agent: 'static', startedAt: 10, finishedAt: 20, status: 'done', costUsd: 0.5 }, { agent: 'static', startedAt: 30, status: 'failed' }],
    sources: { jira: true, repos: 0, api: false }, envCheckOn: false,
    fullTests: [{ createdAt: 5, sample: true }, { createdAt: 3 }],
  });
  assert.equal(v.summary.fullTests, 1, 'the sample case is not a test of yours');
  assert.equal(v.summary.lastFullTest, 3);
  const st = v.agents.find((a) => a.key === 'static');
  assert.equal(st.available, true);
  assert.deepEqual(st.skills.map((s) => [s.name, s.from, s.description]), [['scenario-dry-run', 'own', 'Runs scenarios.']]);
  assert.equal(st.instructions, 'agents/static/CLAUDE.md');
  assert.deepEqual(st.last, { at: 30, status: 'failed', costUsd: null, runs: 2 });
  const ex = v.agents.find((a) => a.key === 'execution');
  assert.equal(ex.available, false);
  assert.match(ex.reason, /Sources/);
  assert.deepEqual(ex.skills.map((s) => s.from + '/' + s.name), ['qamcp-skills/procedure-execution', 'qamcp-skills/result-triage']);
  // QA MCP is not given procedure-execution (lib/prompts.js), so the map does not show it either.
  assert.deepEqual(v.agents.find((a) => a.key === 'qamcp').skills.map((s) => s.name), ['result-triage']);
  const ver = v.agents.find((a) => a.key === 'verifier');
  assert.equal(ver.available, true);
  assert.equal(ver.skills.length, 1);
  assert.equal(v.summary.skills, 4);
  assert.equal(v.summary.ready, 2);

  const api = v.flow.find((n) => n.id === 'api');
  assert.deepEqual(api.agents, ['execution']);
  assert.equal(api.ready, false);
  const env = v.flow.find((n) => n.id === 'env');
  assert.equal(env.ready, false);
  assert.match(env.reason, /QA_FT_ENV_CHECK=0/);
  assert.equal(v.flow.find((n) => n.id === 'static').skills, 1);
  assert.equal(v.foundation[0].name, 'Business-sense gate');
  assert.equal(v.loop.find((l) => l.id === 'ticket').on, true);
  assert.equal(v.loop.find((l) => l.id === 'code').on, false);
});

test('build: an agent of a product that is not set up here is not on the map, unless it has run', () => {
  const { root, lib, phases } = fixture();
  lib.AGENTS.core = { label: 'Product 1', dir: 'static' }; lib.AGENTS.B = { label: 'Product 2', dir: 'static' };
  const map = (over) => sm.build({ agentsLib: lib, agentsRoot: root, phases, stageKeys: ['static'], verifierOn: true, runMetas: [], sources: {}, envCheckOn: false, fullTests: [], ...over }).agents.map((a) => a.key);
  assert.ok(map({ used: (k) => k === 'core' }).includes('core'));
  assert.ok(!map({ used: (k) => k === 'core' }).includes('B'));
  assert.ok(map({ used: (k) => k === 'core', runMetas: [{ agent: 'B', startedAt: 1, status: 'done' }] }).includes('B'), 'its earlier runs stay reachable');
  assert.ok(map({}).includes('B'), 'nothing known about products: all are shown');
});

test('build: the verifier reads as off when it is switched off', () => {
  const { root, lib, phases } = fixture();
  const v = sm.build({ agentsLib: lib, agentsRoot: root, phases, stageKeys: [], verifierOn: false });
  const ver = v.agents.find((a) => a.key === 'verifier');
  assert.equal(ver.available, false);
  assert.match(ver.reason, /QA_VERIFIER=0/);
});

test('build on the real agents folder: whitebox runs on the three code agents, skills counted once', () => {
  const v = sm.build({ agentsLib, agentsRoot: AGENTS_ROOT, phases: PHASES, stageKeys: STAGE_KEYS, sources: {} });
  const wb = v.flow.find((n) => n.id === 'whitebox');
  assert.deepEqual(wb.agents, ['core', 'svc', 'mcp']);
  const one = v.agents.find((a) => a.key === 'core').skills.length;
  assert.equal(wb.skills, one, 'the three whitebox agents share their skills, so they count once');
  assert.ok(v.agents.every((a) => a.role), 'every agent has a role line');
});
