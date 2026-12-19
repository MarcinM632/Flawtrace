// The report validators of the agents (agents/*/.claude/skills/*/scripts/validate-*.sh) run inside every agent run.
// A report written exactly by the template of the agent's CLAUDE.md must pass, or the agent spends its correction
// rounds on a false rejection. The reports in fixtures/agent-reports follow those templates.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const AGENTS = path.join(__dirname, '..', '..', 'agents');
const FIX = path.join(__dirname, 'fixtures', 'agent-reports');
const CASES = [
  ['Planning', 'claudeAgentTestFlowPlanning/.claude/skills/test-planning/scripts/validate-plan.sh', '--plan', 'plan.txt', 'PLAN OK', /^## Entry criteria[\s\S]*?(?=^## Exit)/m],
  ['Planning (older Polish verdict)', 'claudeAgentTestFlowPlanning/.claude/skills/test-planning/scripts/validate-plan.sh', '--plan', 'plan-pl.txt', 'PLAN OK', /^## Entry criteria[\s\S]*?(?=^## Exit)/m],
  ['Analysis', 'claudeAgentTestFlowAnalysis/.claude/skills/test-strategy/scripts/validate-strategy.sh', '--report', 'analysis.txt', 'ANALIZA OK', /^Totals:.*$/m],
  ['Test design', 'claudeAgentTestDesign/.claude/skills/test-design/scripts/validate-design.sh', '--design', 'design.txt', 'PROJEKT OK', /^Bug patterns:.*$/m],
  ['Implementation', 'claudeAgentTestFlowImplementation/.claude/skills/test-implementation/scripts/validate-implementation.sh', '--report', 'implementation/implementation.txt', 'IMPLEMENTACJA OK', /^## Traceability[\s\S]*/m],
  ['Completion', 'claudeAgentTestFlowCompletion/.claude/skills/test-completion/scripts/validate-completion.sh', '--report', 'completion.txt', 'WYJAŚNIONO OK', /^Dlaczego tak:.*$/m],
  ...['claudeAgent', 'claudeAgentB', 'claudeAgentMcp'].map((a) => [`Whitebox (${a})`, a + '/.claude/skills/raport-qa/scripts/validate-report.sh', '--report', 'whitebox/report.txt', 'RAPORT OK', /^Integrations:.*$/m]),
  ['Whitebox (older Polish labels)', 'claudeAgent/.claude/skills/raport-qa/scripts/validate-report.sh', '--report', 'whitebox-pl/report.txt', 'RAPORT OK', /^Integracje:.*$/m],
];

/** The fixture in its own folder (validators read work files next to the report), optionally changed. */
function place(rel, change) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-val-'));
  const srcDir = path.dirname(path.join(FIX, rel));
  for (const f of fs.readdirSync(srcDir)) if (fs.statSync(path.join(srcDir, f)).isFile()) fs.copyFileSync(path.join(srcDir, f), path.join(dir, f));
  const file = path.join(dir, path.basename(rel));
  if (change) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(change, ''));
  return file;
}
const run = (script, flag, file) => spawnSync('bash', [path.join(AGENTS, script), flag, file], { encoding: 'utf8' });

for (const [name, script, flag, rel, ok, cut] of CASES) {
  test(`${name}: a report by the template passes; one without a required part is rejected`, () => {
    const good = run(script, flag, place(rel));
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, new RegExp(ok));
    const bad = run(script, flag, place(rel, cut));
    assert.notEqual(bad.status, 0, `${name} accepted a report with a part removed`);
    assert.match(bad.stdout, /^- /m);
  });
}

test('the three whitebox agents carry the same validator and the same shared skills', () => {
  const read = (a, p) => fs.readFileSync(path.join(AGENTS, a, p), 'utf8');
  const v = '.claude/skills/raport-qa/scripts/validate-report.sh';
  assert.equal(read('claudeAgentB', v), read('claudeAgent', v)); assert.equal(read('claudeAgentMcp', v), read('claudeAgent', v));
  for (const s of fs.readdirSync(path.join(AGENTS, '_shared', 'whitebox-skills'))) {
    const src = read('_shared', `whitebox-skills/${s}/SKILL.md`);
    for (const a of ['claudeAgent', 'claudeAgentB', 'claudeAgentMcp']) assert.equal(read(a, `.claude/skills/${s}/SKILL.md`), src, `${a}: ${s} differs from _shared (run agents/_shared/sync-whitebox-skills.sh)`);
  }
  // The instructions too, but for the title: the benchmark calibrated App A (core) on live reports, and App B / App C
  // (svc, mcp) count as calibrated only while they work by the same text.
  const body = (a) => read(a, 'CLAUDE.md').replace(/^# Analyses: App [A-Z]\n/, '');
  assert.equal(body('claudeAgentB'), body('claudeAgent'), 'App B instructions differ from App A');
  assert.equal(body('claudeAgentMcp'), body('claudeAgent'), 'App C instructions differ from App A');
  const skills = (a) => fs.readdirSync(path.join(AGENTS, a, '.claude', 'skills')).sort();
  assert.deepEqual(skills('claudeAgentB'), skills('claudeAgent')); assert.deepEqual(skills('claudeAgentMcp'), skills('claudeAgent'));
});
