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

/** The fixture placed, then changed by fn(text) (and, for work files next to it, by the caller). */
function placeEdit(rel, fn) { const f = place(rel); fs.writeFileSync(f, fn(fs.readFileSync(f, 'utf8'))); return f; }

test('Planning: a vague word counts only in the criterion itself, not in its source or measure', () => {
  const script = CASES[0][1];
  const dod = placeEdit('plan.txt', (t) => t.replace('shows the branch commit (src: how-we-test.md)', 'shows the branch commit (src: conf:Definition of Done)'));
  const ok = run(script, '--plan', dod);
  assert.equal(ok.status, 0, ok.stdout); // the source title "Definition of Done" was a false rejection
  const vague = placeEdit('plan.txt', (t) => t.replace('A customer with five open orders exists', 'The test data is ready'));
  assert.match(run(script, '--plan', vague).stdout, /vague word/);
});

test('Implementation: a design check or condition is found by its whole id (§1.1 is not inside §1.10)', () => {
  const script = CASES[4][1];
  const f = place('implementation/implementation.txt');
  const inv = path.join(path.dirname(f), 'design-input.md');
  fs.appendFileSync(inv, '§1.10 A check no step covers\n');
  const t = fs.readFileSync(f, 'utf8');
  const first = (t.match(/§1\.1\b(?!\d)/) || [])[0];
  assert.ok(first, 'the fixture traces §1.1');
  // Every trace of §1.1 becomes §1.10: before the fix, §1.10 hid the missing §1.1.
  fs.writeFileSync(f, t.replace(/§1\.1(?!\d)/g, '§1.10'));
  assert.match(run(script, '--report', f).stdout, /missing in Traceability: §1\.1(\s|$)/);
});

test('Completion: a defect entry may end with its source', () => {
  const script = CASES[5][1];
  const f = placeEdit('completion.txt', (t) => t.replace(' (src: bug:DEMO-88). [high; confirmed]', '. [high; confirmed] (src: bug:DEMO-88)'));
  const r = run(script, '--report', f);
  assert.equal(r.status, 0, r.stdout);
});
