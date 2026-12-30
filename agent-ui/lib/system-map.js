// The System map tab: one picture of how a task is tested here, read from the code and this install at request time.
// The flow is the Full test pipeline (lib/pipeline.js) with the agent each phase runs by default and the agents that
// may take its place (lib/agent-routes.js); the agents and their skills come from lib/agents.js and the agent folders;
// sources, the verifier and the last runs come from this install. Nothing here is drawn by hand except the words that
// explain a step; test/system-map.test.js fails when the pipeline gains a phase this map does not show.
const fs = require('fs');
const path = require('path');

const firstHeading = (md) => { const m = /^#\s+(.+)$/m.exec(md || ''); return m ? m[1].trim() : ''; };
const frontDesc = (md) => { const m = /^---[\s\S]*?\bdescription:\s*(.+)$/m.exec(md || ''); return m ? m[1].trim().replace(/^["']|["']$/g, '') : ''; };
const firstSentence = (s) => { const t = String(s || '').trim(); const m = /^(.+?[.!?])(\s|$)/.exec(t); return m ? m[1] : t; };

/** Skills in <dir>/<name>/SKILL.md, sorted by name. */
function readSkills(dir, from) {
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch (_) { return []; }
  const out = [];
  for (const n of names) {
    let md = ''; try { md = fs.readFileSync(path.join(dir, n, 'SKILL.md'), 'utf8'); } catch (_) { continue; }
    out.push({ name: n, title: firstHeading(md) || n, description: firstSentence(frontDesc(md)), from });
  }
  return out;
}

// The shared skill library each mode loads into its prompt (lib/prompts.js, lib/uitest.js). Analysis agents keep a
// copy of the whitebox skills in their own folder, so they are read from there.
const SHARED_SKILLS = { qamcp: 'qamcp-skills', execution: 'qamcp-skills', pentest: 'pentest-skills', uitest: 'uitest-skills', autotest: 'autotest-skills' };
/** The skills each of those modes really gets: the same name lists the prompt builders use, so the map cannot claim more. */
function modeSkillNames() {
  const p = require('./prompts');
  return {
    qamcp: p.QAMCP_SKILLS_COMMON, execution: [...p.QAMCP_SKILLS_COMMON, 'procedure-execution'],
    pentest: p.PENTEST_SKILL_NAMES, autotest: p.AUTOTEST_SKILL_NAMES, uitest: require('./uitest').SKILL_NAMES,
  };
}

// Role of each agent, in a word a newcomer understands, and the group it is shown in.
const ROLE = {
  static: ['review', 'Reviews the task itself against the code and the specification: gaps, contradictions, requirements that cannot work.'],
  core: ['review', 'Whitebox: follows the change through the code, its integrations and what it breaks outside.'],
  svc: ['review', 'Whitebox for the second Jira project.'],
  mcp: ['review', 'Whitebox for the third Jira project.'],
  analysis: ['design', 'Chooses the test strategy, the test conditions with priority and the coverage matrix that aim the design.'],
  design: ['design', 'Designs the blackbox checks: business cases, boundaries, expected results with their source.'],
  execution: ['execution', 'Runs the designed checks against the test environment through its API, citing every call.'],
  qamcp: ['execution', 'Runs any test process written in plain words against the test environment.'],
  uitest: ['execution', 'Goes through the page in its own browser, signed in if needed, step by step with screenshots.'],
  pentest: ['execution', 'Security test of the environment: OWASP WSTG, API Security Top 10 and CWE Top 25, inside the stated limits.'],
  autotest: ['automation', 'Turns confirmed checks into pytest and Playwright tests in the autotest repository and runs the packs.'],
  planning: ['test flow', 'Risks, entry and exit criteria. Can stand in for the Static review.'],
  implementation: ['test flow', 'Merges designed checks into one procedure with priorities. Can stand in for Test design.'],
  completion: ['test flow', 'Explains how a finished task really works, with the known defects of its area.'],
};
const GROUPS = [
  ['review', 'Review the task and the code'],
  ['design', 'Design the tests'],
  ['execution', 'Run the tests'],
  ['automation', 'Keep them as automated tests'],
  ['quality', 'Check the reports'],
  ['test flow', 'Test Flow agents (stand-ins for a phase)'],
];

/**
 * The flow of one Full test, in columns (0-7). `phase` ties a node to a pipeline stage (and so to its default agent and
 * stand-ins). `gate` is written on the connector into the node. `stage` names the band above its column. `canOff`: the
 * user may choose not to run it (the phases picked in Full test, and the two outputs made on request), so a process
 * draft may take it out.
 */
const FLOW = [
  { col: 0, stage: 'Prepare', id: 'sources', name: 'Sources and knowledge', kind: 'input',
    what: 'Every agent starts here (step 0): the knowledge base per service, the ticket, Confluence, the code and the API contracts connected under Sources.',
    gets: 'What you connected under Sources, and the knowledge base built from it.',
    gives: 'The context every phase reads before it does anything.' },
  { col: 1, stage: 'Review', canOff: true, id: 'static', phase: 'static', name: 'Static review', kind: 'agent',
    what: 'Is the task consistent, possible and complete? Checked against the existing code and the specification, before any test is run.',
    gets: 'The ticket or the task text, and the sources.',
    gives: 'A verdict (TASK OK, NEEDS REWORK or BLOCKED), numbered findings, scenarios that did not match and open questions. The next phases get a short digest of it.',
    gate: 'BLOCKED stops the test until you decide' },
  { col: 2, stage: 'Review', canOff: true, id: 'whitebox', phase: 'whitebox', name: 'Whitebox', kind: 'agent', optional: true,
    what: 'Follows the change through the code: what it touches, its integrations and what it breaks outside.',
    gets: 'The task and the static digest.',
    gives: 'The change in the code, its integrations and the risks it creates outside. A failed whitebox does not stop the test.',
    gate: 'Only when the change is already in the code' },
  { col: 3, stage: 'Design', canOff: true, id: 'analysis', phase: 'analysis', name: 'Test analysis', kind: 'agent', optional: true,
    what: 'Chooses the test strategy, the test conditions with priority and the coverage matrix.',
    gets: 'The static and whitebox digests and the task.',
    gives: 'test-analysis.md, which aims the design. A failed analysis does not stop the test.' },
  { col: 4, stage: 'Design', canOff: true, id: 'design', phase: 'design', name: 'Test design', kind: 'agent',
    what: 'Designs the blackbox checks: business cases, boundaries and expected results with their source.',
    gets: 'Everything above, as digests, not whole reports.',
    gives: 'Checks split into what an endpoint can verify and what is visible on the page.' },
  { col: 5, stage: 'Run', id: 'env', name: 'Environment check', kind: 'system', track: 'Execution',
    what: 'Is the environment up, do the sign-in and the key work, is the right version deployed? Seconds, no model.',
    gets: 'The test environment connected under Sources, and the page address for a UI test.',
    gives: 'Go, or a pause with the reason (you can wait for a deploy).' },
  { col: 5, stage: 'Run', canOff: true, id: 'api', phase: 'api', name: 'API track', kind: 'agent', track: 'Execution',
    what: 'Runs the checks an endpoint can verify against the test environment, once.',
    gets: 'The API part of the design as a procedure.',
    gives: 'Each check passed or failed, every claim citing the call that proves it.',
    gate: 'Environment first, then both tracks at once' },
  { col: 5, stage: 'Run', canOff: true, id: 'ui', phase: 'ui', name: 'UI track', kind: 'agent', track: 'Execution',
    what: 'Runs the checks that are visible on the page, in a real browser, once.',
    gets: 'The UI part of the design and the page address.',
    gives: 'Steps with screenshots. A fully passed run can become a Playwright test.' },
  // Not a step in the line: it runs after every agent report, from the review to the execution (span: from the column of
  // the first step to the column of the second, wherever a draft moves them).
  { col: null, span: ['static', 'api'], id: 'verifier', name: 'Verifier', kind: 'quality',
    what: 'A second, independent agent checks every report against its sources: each reference, no words of its own, plain sentences. UI reports are checked by the app against the browser output instead.',
    gets: 'Each finished report and its evidence.',
    gives: 'Corrections the first agent must make before the report counts.' },
  { col: 6, stage: 'Check', id: 'confirm', name: 'You confirm', kind: 'human',
    what: 'When a track found something or failed, you mark each result as confirmed or not, and nothing after this runs on results you did not confirm. When everything passed, this step closes by itself.',
    gets: 'The results of both tracks with their evidence.',
    gives: 'Confirmed defects and confirmed passing checks.',
    gate: 'Waits for you when anything failed' },
  { col: 7, stage: 'After', id: 'defects', name: 'Bug registry', kind: 'output', tab: 'bugs',
    what: 'Confirmed defects go to the bug registry, and to Jira when you ask. They feed Risk and Process metrics.',
    gets: 'Confirmed defects.', gives: 'Where defects cluster, per service and per change.' },
  { col: 7, stage: 'After', canOff: true, id: 'autotests', name: 'Autotests', kind: 'output', agent: 'autotest', tab: 'autotest',
    what: 'On request, the confirmed runs become pytest and Playwright tests in the autotest repository.',
    gets: 'Confirmed runs.', gives: 'Regression tests that run without a model.' },
  { col: 7, stage: 'After', canOff: true, id: 'docs', name: 'Documentation', kind: 'output',
    what: 'A documentation draft built from the data without a model call, published to Confluence when you ask.',
    gets: 'The whole case.', gives: 'A page that says what was tested and what was found.' },
];

/** The kinds of testing this setup does, who does it, what proves it and what it becomes. */
const TESTING = [
  { type: 'Static testing', level: 'Before any code runs', who: ['static', 'planning'], proof: 'Quotes from the task, the specification and file:line in the code', becomes: 'Findings and open questions on the ticket' },
  { type: 'Whitebox (structure-based)', level: 'Component and integration', who: ['core', 'svc', 'mcp'], proof: 'file:line of the changed code and its callers', becomes: 'Risks that aim the design' },
  { type: 'Test analysis', level: 'Strategy', who: ['analysis'], proof: 'ISTQB library sections and the coverage matrix', becomes: 'Test conditions with priority' },
  { type: 'Blackbox test design', level: 'System', who: ['design', 'implementation'], proof: 'The requirement each expected result comes from', becomes: 'Checks for the API and UI tracks' },
  { type: 'API functional testing', level: 'System, on the live environment', who: ['execution', 'qamcp'], proof: 'The call log: each claim cites a call [cN]', becomes: 'Passed or failed checks, defects' },
  { type: 'UI testing', level: 'System, through the interface', who: ['uitest'], proof: 'Steps s1, s2… with screenshots', becomes: 'A Playwright test when fully passed' },
  { type: 'Security testing', level: 'System, inside stated limits', who: ['pentest'], proof: 'Call citations and a retest before anything is reported', becomes: 'Security findings' },
  { type: 'Regression automation', level: 'Every push', who: ['autotest'], proof: 'The test run itself, no model', becomes: 'Smoke and System packs in CI' },
  { type: 'Report verification', level: 'Every report', who: ['verifier'], proof: 'Each reference checked against its source', becomes: 'Corrections before a report counts' },
];

/** The last run of each agent key, from run metas. */
function lastRuns(metas) {
  const out = {};
  for (const m of metas || []) {
    if (!m || !m.agent) continue;
    const t = m.finishedAt || m.startedAt || 0;
    if (!out[m.agent] || t > out[m.agent].at) out[m.agent] = { at: t, status: m.status, costUsd: m.costUsd == null ? null : m.costUsd };
  }
  const count = {};
  for (const m of metas || []) if (m && m.agent) count[m.agent] = (count[m.agent] || 0) + 1;
  for (const k of Object.keys(out)) out[k].runs = count[k];
  return out;
}

function build({ agentsLib, used = (_k) => true, agentsRoot, phases, stageKeys, runMetas = [], sources = {}, verifierOn = true, fullTests = [], skillNames = modeSkillNames(), envCheckOn = process.env.QA_FT_ENV_CHECK !== '0' }) {
  const { AGENTS, agentAvailable, agentReason, agentDir } = agentsLib;
  const last = lastRuns(runMetas);
  const rel = (abs) => path.relative(path.dirname(agentsRoot), abs).split(path.sep).join('/');

  const agentView = (key, a) => {
    let dir = ''; try { dir = agentDir(a); } catch (_) { /* none */ }
    const own = dir && !a.absDir ? readSkills(path.join(dir, '.claude', 'skills'), 'own') : [];
    const grp = SHARED_SKILLS[a.mode];
    const names = skillNames[a.mode];
    const shared = grp ? readSkills(path.join(agentsRoot, '_shared', grp), grp).filter((k) => !names || names.includes(k.name)) : [];
    const instr = a.mode === 'autotest' ? 'README.md of the autotest repository'
      : a.absDir ? 'Prompt built by the app' + (grp ? ' from ' + grp : '')
      : rel(path.join(dir, 'CLAUDE.md'));
    const [group, role] = ROLE[key] || ['execution', ''];
    let available = false; let reason = '';
    try { available = !!agentAvailable(a); reason = available ? '' : agentReason(a); } catch (e) { reason = e.message; }
    return { key, label: a.label, group, role, available, reason, instructions: instr, skills: [...own, ...shared], last: last[key] || null };
  };
  // A product agent without a Jira project of its own is shown only when it has runs.
  const agents = Object.entries(AGENTS).filter(([k]) => used(k) || last[k]).map(([k, a]) => agentView(k, a));

  // The verifier is not a tab and not in AGENTS: it runs after each report (lib/run-agent.js, lib/verifier.js).
  const vDir = path.join(agentsRoot, 'claudeAgentVerifier');
  const vHas = fs.existsSync(path.join(vDir, 'CLAUDE.md'));
  agents.push({
    key: 'verifier', label: 'Verifier', group: 'quality',
    role: 'A second agent that checks every report against its sources before it counts.',
    available: verifierOn && vHas, reason: !vHas ? 'No CLAUDE.md in ' + rel(vDir) + '.' : verifierOn ? '' : 'Turned off (QA_VERIFIER=0).',
    instructions: rel(path.join(vDir, 'CLAUDE.md')), skills: readSkills(path.join(vDir, '.claude', 'skills'), 'own'), last: null,
  });
  const byKey = Object.fromEntries(agents.map((a) => [a.key, a]));

  const flow = FLOW.map((n) => {
    const node = /** @type {any} */ ({ ...n });
    if (n.phase && phases[n.phase]) {
      const ph = phases[n.phase];
      node.agents = ph.def ? [ph.def] : ['core', 'svc', 'mcp'].filter((k) => byKey[k]);
      node.standIns = ph.allowed.filter((k) => !node.agents.includes(k) && byKey[k]);
    } else if (n.agent) node.agents = [n.agent];
    else if (n.id === 'verifier') node.agents = ['verifier'];
    else node.agents = [];
    const ags = node.agents.map((k) => byKey[k]).filter(Boolean);
    if (n.id === 'sources') {
      const s = /** @type {any} */ (sources);
      node.ready = !!(s.jira || s.confluence || s.repos || s.endpoints || s.knowledge);
      node.reason = node.ready ? '' : 'Nothing connected yet';
    } else if (n.id === 'env') {
      // It checks the API environment and, for a UI test, the page address; QA_FT_ENV_CHECK=0 turns it off.
      node.ready = envCheckOn; node.reason = envCheckOn ? '' : 'Turned off (QA_FT_ENV_CHECK=0)';
    } else if (ags.length) {
      node.ready = ags.some((a) => a.available);
      node.reason = node.ready ? '' : (ags[0].reason || 'Not available');
    } else node.ready = true;
    // The three whitebox agents carry the same skills: count each skill once.
    node.skills = new Set(ags.flatMap((a) => a.skills.map((k) => k.from + '/' + k.name))).size;
    return node;
  });

  const foundation = [];
  const brief = path.join(agentsRoot, '_shared', 'domain-rules', 'brief.md');
  if (fs.existsSync(brief)) foundation.push({ name: 'Business-sense gate', detail: 'Added to the prompt of every agent: does the result make sense for the business?', path: rel(brief) });
  let istqb = []; try { istqb = fs.readdirSync(path.join(agentsRoot, '_shared', 'istqb-library')).filter((f) => /\.md$/i.test(f)).sort(); } catch (_) { /* none */ }
  if (istqb.length) foundation.push({ name: 'ISTQB library', detail: istqb.length + ' files the agents quote instead of their own memory: ' + istqb.map((f) => f.replace(/\.md$/i, '')).join(', ') + '.', path: rel(path.join(agentsRoot, '_shared', 'istqb-library')) });
  foundation.push({ name: 'Knowledge base per service', detail: 'What each application does and its rules, built from your sources, separately for each service.', tab: 'structure' });
  foundation.push({ name: 'Lessons from runs', detail: 'What earlier runs learnt about this product, read by the next runs.', tab: 'structure' });

  const testing = TESTING.map((t) => ({ ...t, who: t.who.filter((k) => byKey[k]).map((k) => ({ key: k, label: byKey[k].label, available: byKey[k].available })) }));

  const s = /** @type {any} */ (sources);
  const realTests = fullTests.filter((c) => !c.sample);
  const loop = [
    { id: 'ticket', name: 'Ticket', detail: 'The task in Jira, or its text.', on: !!s.jira, off: 'Jira not connected: paste the task text instead', tab: 'sources' },
    { id: 'code', name: 'Change in the code', detail: 'The repository the whitebox reads.', on: !!s.repos, off: 'No repository connected', tab: 'sources' },
    { id: 'ci', name: 'CI/CD', detail: 'Checks every push and pull request before it is merged.', tab: 'cicd' },
    { id: 'full', name: 'Full test', detail: 'The flow above, for the task.', tab: 'fulltest' },
    { id: 'bugs', name: 'Bug registry', detail: 'Confirmed defects, and Jira on request.', tab: 'bugs' },
    { id: 'metrics', name: 'Risk and process metrics', detail: 'Where it breaks and how well testing works.', tab: 'process' },
    { id: 'release', name: 'Release monitoring', detail: 'Release progress from Jira.', on: !!s.jira, off: 'Needs Jira', tab: 'tfmonitor' },
  ];

  const skillCount = new Set(agents.flatMap((a) => a.skills.map((k) => k.from + '/' + k.name))).size;
  return {
    summary: {
      agents: agents.length, ready: agents.filter((a) => a.available).length, skills: skillCount,
      sources: ['jira', 'confluence'].filter((k) => s[k]).length + (s.repos ? 1 : 0) + (s.api ? 1 : 0),
      fullTests: realTests.length, lastFullTest: realTests.reduce((t, c) => Math.max(t, c.createdAt || 0), 0) || null,
    },
    stageKeys, flow, agents, groups: GROUPS.map(([id, title]) => ({ id, title })), foundation, testing, loop,
    sources: { jira: !!s.jira, confluence: !!s.confluence, repos: s.repos || 0, endpoints: s.endpoints || 0, knowledge: s.knowledge || 0, api: !!s.api },
  };
}

module.exports = { build, FLOW, TESTING, ROLE, GROUPS, SHARED_SKILLS, readSkills, lastRuns, modeSkillNames };
