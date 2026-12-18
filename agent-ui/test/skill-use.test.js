// Which skills a run used (lib/skill-use.js), and that every skill an agent is given really exists.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const su = require('../lib/skill-use');
const { AGENTS, agentDir } = require('../lib/agents');
const { AGENTS_ROOT } = require('../lib/config');

test('loaded skills come from Skill calls and SKILL.md reads, the first who loaded it wins', () => {
  const events = [
    { type: 'tool', who: 'main', text: 'Skill: spec-checks' },
    { type: 'tool', who: 'sub', text: 'Read: /x/.claude/skills/expected-result-oracle/SKILL.md' },
    { type: 'tool', who: 'sub', text: 'Skill: spec-checks' },
    { type: 'tool', who: 'main', text: 'Read: /x/src/app.js' },
    { type: 'text', who: 'main', text: 'Skill: not-a-tool-call' },
  ];
  assert.deepEqual(su.loadedFrom(events), [{ name: 'spec-checks', who: 'main' }, { name: 'expected-result-oracle', who: 'sub' }]);
});

test('a folder agent: every skill with a SKILL.md is expected, the conditional one is optional', () => {
  const a = AGENTS.design;
  const s = su.summary({ mode: a.mode, ownFolder: true, cwd: agentDir(a), events: [{ type: 'tool', who: 'main', text: 'Skill: spec-checks' }] });
  assert.deepEqual(s.expected, ['business-case-design', 'expected-result-oracle', 'spec-checks']);
  assert.deepEqual(s.optional, ['technique-coverage', 'whitebox-handoff']);
  assert.deepEqual(s.missing, ['business-case-design', 'expected-result-oracle']);
  assert.match(su.describe(s), /Skills loaded: 1 of 3; not loaded: business-case-design/);
});

test('every folder agent has skills to load, and its script-only folders are not counted', () => {
  for (const [key, a] of Object.entries(AGENTS)) {
    if (a.absDir) continue;
    const names = su.folderSkills(path.join(agentDir(a), '.claude', 'skills')).map((s) => s.name);
    assert.ok(names.length >= 3, key + ' has its skills: ' + names.join(', '));
    for (const n of ['raport-qa', 'static-review', 'test-design', 'test-planning', 'test-strategy', 'test-implementation', 'test-completion']) assert.ok(!names.includes(n), key + ': ' + n + ' is a validator, not a skill');
    const s = su.summary({ mode: a.mode, ownFolder: true, cwd: agentDir(a), events: [] });
    assert.deepEqual(s.missing, s.expected, key + ': nothing loaded, everything missing');
  }
});

test('an agent with skills in the prompt: all of them exist, none is missing', () => {
  for (const mode of ['qamcp', 'execution', 'pentest', 'uitest', 'autotest']) {
    const s = su.summary({ mode, ownFolder: false, events: [] });
    assert.ok(s.inPrompt.length >= 3, mode + ': ' + s.inPrompt.join(', '));
    assert.deepEqual(s.inPromptMissing, [], mode + ' skills that are named but have no SKILL.md');
  }
  assert.equal(su.summary({ mode: undefined, ownFolder: false, events: [] }), null);
});

test('the verifier skills it pastes into its prompt exist', () => {
  const dir = path.join(AGENTS_ROOT, 'claudeAgentVerifier', '.claude', 'skills');
  for (const n of ['quote-vs-line-check', 'finding-adversary', 'report-type-profiles']) assert.ok(fs.existsSync(path.join(dir, n, 'SKILL.md')), n);
});

test('the whitebox agents hold no stale skill that the shared library no longer has', () => {
  const shared = su.folderSkills(path.join(AGENTS_ROOT, '_shared', 'whitebox-skills')).map((s) => s.name);
  for (const key of ['core', 'svc', 'mcp']) {
    const own = su.folderSkills(path.join(agentDir(AGENTS[key]), '.claude', 'skills')).map((s) => s.name);
    assert.deepEqual(own, shared, key);
  }
});

test('the Skill tool of the API loop lists the skills with what each is for', () => {
  const dir = path.join(agentDir(AGENTS.planning), '.claude', 'skills');
  const t = require('../lib/agent-tools').skillTool([dir]);
  for (const n of ['entry-exit-criteria', 'risk-assessment', 'verdict-gate']) assert.match(t.description, new RegExp('- ' + n + ': \\S'));
  assert.doesNotMatch(t.description, /test-planning/);
  assert.throws(() => t.run({ skill: 'test-planning' }), /Available: entry-exit-criteria, risk-assessment, verdict-gate/);
  assert.match(t.run({ skill: 'verdict-gate' }), /^Skill folder: /);
});
