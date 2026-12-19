#!/usr/bin/env node
// Stands in for the claude CLI (QA_CLAUDE_CMD) in end-to-end tests. No AI: it reads the prompt from stdin, tells which
// agent it is from its working folder (agents with their own folder) or its system prompt (the others), loads the
// skills of its folder with the Skill tool the way a real agent is told to, and answers in stream-json like the real CLI.
// It also answers as the verifier (--system-prompt-file, --output-format json).
// Every prompt is appended to $FAKE_CLAUDE_LOG (when set) so a test can see what each agent was given.
// FAKE_CLAUDE_SKIP_SKILLS (or the file $FAKE_CLAUDE_CTL): skills not to load ("all" loads none), to prove a miss is seen.
// The control file may also hold delay=<ms> and "codechange" (the static review finds the change in the code).
const fs = require('fs');
const path = require('path');

const REPORTS = {
  static: `STATUS: STATIC OK
--- TREŚĆ ---
DEMO-1 static review
Repo/mode: no repository connected
## Requirements
R1 The password has at least 8 characters.
## Findings
1. [Consistency] [Major] The lock lasts 15 minutes in the description and 30 minutes in the criteria.
## Scenarios
S1 MATCH register with 8 characters
## Open questions
- What is the longest name allowed?
## Verdict
STATUS: NEEDS REWORK — finding 1 makes the lock untestable.
--- KONIEC TREŚCI ---`,
  design: `STATUS: PROJEKT OK
--- TREŚĆ ---
DEMO-1 test design
## 1. Password length [BVA]
- register with an 8-character password => 201 created (src: DEMO-1)
- register with a 7-character password => 400 rejected (src: DEMO-1)
## Summary
| 1 | BVA | 2 |
--- KONIEC TREŚCI ---`,
  execution: `STATUS: BŁĄD
--- TREŚĆ ---
WYNIK: 1 of 2 checks failed.
ZLECENIE:
- [ZROBIONO] password length
KROKI:
1. Registered with an 8-character password (status 400) [c1].
BŁĘDY:
### An 8-character password is rejected
KROK: 1
ENDPOINT: \`addPet\`
OCZEKIWANO: 201 for an 8-character password
OTRZYMANO: 400 [c1]
RODZAJ: PRODUKT
BRAMKA: the rule says at least 8, so 8 must pass.
STAN KOŃCOWY: nothing left behind.
--- KONIEC TREŚCI ---`,
  uitest: `STATUS: FAILED
--- TREŚĆ ---
## Steps
[s1] PASS — open the page → heading "Create an account"
[s2] FAIL — type a 7-character password → the form says "at least 6 characters"
## Checks
[a1] FAIL — the rule shown is 8 characters (after s2)
## Findings
- The registration form says "at least 6 characters"; the rule is 8.
--- KONIEC TREŚCI ---`,
  whitebox: `STATUS: OK
--- TREŚĆ ---
DEMO-1 — password length rule
Repo/mode: no repository connected
## Findings
1. [Major] The length check is missing on the update path; only registration enforces 8 characters.
## Check by hand
- Confirm the update path with the author.
--- KONIEC TREŚCI ---`,
  planning: `STATUS: NEEDS REWORK
--- TREŚĆ ---
DEMO-1 — password length rule
Repo/mode: no repository connected
Priority: Medium — one product risk with high impact (src: risk-metrics.md)
Sources: DEMO-1
## Static and white box check
Checked: the task text only
Impossible or contradictory assumptions: none
## Risks
- [product] P1 Short passwords pass on update → weak accounts | likelihood: medium | impact: high | exposure: medium (src: DEMO-1)
## Entry criteria
- The rule is written in the ticket — measure: one sentence with the number 8 (src: DEMO-1)
## Exit criteria
- Every boundary checked — measure: 7, 8 and 9 characters pass the check (src: DEMO-1)
## Verdict
STATUS: NEEDS REWORK — P1 has no owner
Blockers:
- B1 Decide the update path (risk P1) | ask: does update enforce 8 characters?
--- KONIEC TREŚCI ---`,
  analysis: `STATUS: OK
--- TREŚĆ ---
DEMO-1 — password length rule
## Strategy
Boundary value analysis on the length rule (src: DEMO-1).
## Test conditions
- TC1 [High] 8 characters are accepted (src: DEMO-1)
- TC2 [High] 7 characters are rejected (src: DEMO-1)
## Coverage matrix
| R1 | TC1, TC2 |
--- KONIEC TREŚCI ---`,
  implementation: `STATUS: OK
--- TREŚĆ ---
DEMO-1 — test procedure
## Procedure
1. [P1] Register with an 8-character password → 201 (src: design 1.1) — 2 min
2. [P1] Register with a 7-character password → 400 (src: design 1.2) — 2 min
## Estimate
Total: 4 min; P1: 4 min.
--- KONIEC TREŚCI ---`,
  // The layout of agents/claudeAgentTestFlowCompletion/CLAUDE.md (labels checked by validate-completion.sh).
  completion: `STATUS: OK
--- TREŚĆ ---
DEMO-1 — how the password rule works

Co to jest:
Registration checks the password before it creates the account (src: DEMO-1).

Dlaczego tak:
The rule keeps short passwords out (src: DEMO-1).

Jak to działa w praktyce:
POST /api/auth/register with "Secret1" answers 400 (src: phase report execution).

Stan testów: 3 steps, 1 failed

Znane defekty tego obszaru:
- new: A password of exactly 8 characters is rejected; the rule is at least 8 [high; confirmed]

Źródła: Jira (description + 0 comments) + phase reports used
--- KONIEC TREŚCI ---`,
  autotest: `STATUS: OK
--- TREŚĆ ---
No test written: the fake agent writes no files.
--- KONIEC TREŚCI ---`,
};
REPORTS.qamcp = REPORTS.execution;
REPORTS.pentest = REPORTS.execution;
const VERDICT = JSON.stringify({ checked: 3, findings: [] });

// The agents with a folder of their own, by the folder they run in.
const FOLDERS = { claudeAgent: 'whitebox', claudeAgentB: 'whitebox', claudeAgentMcp: 'whitebox', claudeAgentStatic: 'static', claudeAgentTestDesign: 'design',
  claudeAgentTestFlowPlanning: 'planning', claudeAgentTestFlowAnalysis: 'analysis', claudeAgentTestFlowImplementation: 'implementation', claudeAgentTestFlowCompletion: 'completion' };
// The others, by the first line of their system prompt (lib/prompts.js, lib/uitest.js).
const MODES = [[/TRYB APLIKACJI — PENTEST/, 'pentest'], [/TEST FLOW: EXECUTION/, 'execution'], [/TRYB APLIKACJI — QA MCP/, 'qamcp'],
  [/TRYB APLIKACJI — AUTOTESTS/, 'autotest'], [/APP MODE: UI TESTS/, 'uitest']];

/** Skill folders of the working folder that have a SKILL.md: the skills a real agent is told to load. */
function ownSkills() {
  const dir = path.join(process.cwd(), '.claude', 'skills');
  // The list may also come from a file ($FAKE_CLAUDE_CTL), so a test can change it between runs of one server.
  let ctl = ''; try { ctl = process.env.FAKE_CLAUDE_CTL ? fs.readFileSync(process.env.FAKE_CLAUDE_CTL, 'utf8') : ''; } catch (_) { /* no file */ }
  const skip = (String(process.env.FAKE_CLAUDE_SKIP_SKILLS || '') + ',' + ctl.replace(/delay=\d+|\bcodechange\b/g, '')).split(',').map((x) => x.trim()).filter(Boolean);
  if (skip.includes('all')) return [];
  try { return fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'SKILL.md')) && !skip.includes(n)).sort(); } catch (_) { return []; }
}

let prompt = '';
process.stdin.on('data', (c) => { prompt += c; });
// The delay may also come from the control file ("delay=3000"), so one server can have slow and quick runs.
const ctlText = () => { try { return process.env.FAKE_CLAUDE_CTL ? fs.readFileSync(process.env.FAKE_CLAUDE_CTL, 'utf8') : ''; } catch (_) { return ''; } };
const ctlDelay = () => { try { const m = /delay=(\d+)/.exec(process.env.FAKE_CLAUDE_CTL ? fs.readFileSync(process.env.FAKE_CLAUDE_CTL, 'utf8') : ''); return m ? Number(m[1]) : 0; } catch (_) { return 0; } };
process.stdin.on('end', () => setTimeout(answer, Number(process.env.FAKE_CLAUDE_DELAY_MS) || ctlDelay()));
// FAKE_CLAUDE_DELAY_MS keeps a run busy for a while, so a test can see runs wait in the queue.
function answer() {
  if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args: process.argv.slice(2), prompt, system: (() => { const a = process.argv.slice(2), i = a.indexOf('--append-system-prompt-file'); try { return i >= 0 ? fs.readFileSync(a[i + 1], 'utf8') : ''; } catch (_) { return ''; } })() }) + '\n');
  // A correction turn (--resume <session>) belongs to the phase of that session; a first turn is told by its prompt.
  const argv = process.argv.slice(2);
  const resumed = argv.includes('--resume') ? String(argv[argv.indexOf('--resume') + 1] || '').replace(/^fake-/, '') : '';
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  if (argv.includes('--system-prompt-file') && argv.includes('json')) {
    // The verifier: one JSON result, the verdict in its text.
    return out({ type: 'result', is_error: false, result: VERDICT, total_cost_usd: 0.002, num_turns: 1 });
  }
  const sysIdx = argv.indexOf('--append-system-prompt-file');
  let system = ''; try { system = sysIdx >= 0 ? fs.readFileSync(argv[sysIdx + 1], 'utf8') : ''; } catch (_) { /* none */ }
  const byMode = (MODES.find(([re]) => re.test(system)) || [])[1];
  const kind = REPORTS[resumed] ? resumed
    : FOLDERS[path.basename(process.cwd())] || byMode
    || (/Scenario to verify on the page|PAGE UNDER TEST/.test(prompt) ? 'uitest'
    : /through the qa MCP server/.test(prompt) ? 'execution'
    : /Zaprojektuj testy|static-review\.md/.test(prompt) ? 'design'
    : 'static');
  let text = REPORTS[kind];
  // "codechange" in the control file: the review finds the change of the task in the code, so a Full test runs whitebox.
  if (kind === 'static' && /\bcodechange\b/.test(ctlText())) text = text.replace('Repo/mode: no repository connected', 'Repo/mode: shop (develop), whitebox');
  out({ type: 'system', subtype: 'init', session_id: 'fake-' + kind });
  // A first turn loads the skills of the agent's folder, one Skill call each, as its CLAUDE.md tells it to.
  if (!resumed) ownSkills().forEach((name, i) => out({ type: 'assistant', session_id: 'fake-' + kind, message: { content: [{ type: 'tool_use', id: 'sk' + i, name: 'Skill', input: { skill: name } }] } }));
  out({ type: 'assistant', session_id: 'fake-' + kind, message: { content: [{ type: 'text', text }] } });
  out({ type: 'result', session_id: 'fake-' + kind, result: text, total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 10, output_tokens: 10 } });
}
