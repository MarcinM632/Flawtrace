# Plan: proof that every agent works, uses its skills, and is efficient; every flow tested

Request (2026-12-18): "sprawdzić że na pewno każdy agent dobrze działa i faktycznie używa danych mu skili, że agenci są
efektywni i skuteczni i wydajni; każdy pojedynczy flow przetestowany".

Inputs: three read-only audits (skills wiring, effectiveness measurement, flow test coverage), summarised below.

## What the audits found

- Skills reach the model in two ways: CLI agents with their own folder discover `.claude/skills` and call the Skill tool;
  qamcp / execution / pentest / uitest / autotest / verifier get the SKILL.md text pasted into the system prompt.
- On the API-key loop the 10 folder agents never get their CLAUDE.md (the step-by-step method), and the Skill tool there
  lists no skill names, so most whitebox skills cannot be reached.
- No run records which skills were used. The `Skill: <name>` events exist but nothing reads them.
- Autotest has a Skill tool with no skills of its own (it only exposes user-level skills).
- `test-scope` references do not exist; the prompts still send agents to read an empty file.
- The benchmark scores only static, core whitebox, API execution and UI. Design, planning, analysis, implementation,
  completion, qamcp, pentest, svc, mcp, autotest and the verifier are not measured. No efficiency per stage.
- E2E through the server covers only the Full test path (static, design, execution, uitest) with a fake CLI that knows
  4 report kinds; every other agent silently gets a static report. The verifier is always off in e2e.

## Workstreams

### A. Skills: wiring and proof of use (0 tokens)
1. API loop: folder agents get their CLAUDE.md in front of the system prompt.
2. API Skill tool: its description lists `name — description` of every skill with a SKILL.md; the "not found" message
   lists only real skills (not the script-only folders).
3. Autotest loses the Skill tool (CLI allowlist and BUILTIN_TOOLS).
4. `lib/skill-use.js`: expected skills per agent (folder skills with SKILL.md; design's whitebox-handoff optional),
   inlined skills per agent, and `summary(events)` -> `{expected, loaded, missing, inlined}` from `Skill:` events and
   reads of `*/SKILL.md`. Stored as `meta.skills` when a run ends.
5. Run view shows "Skills used: 3 of 4 — not loaded: x". Inlined skills shown as "in the prompt".
6. A missing inlined SKILL.md becomes a run status event and `meta.skills.inlineMissing`, not only a console warning.
7. test-scope: when the installation has no test-scope files, the file says so plainly ("skip this step").
8. Tests: every inlined skill name exists; the whitebox copies in the agents hold no skill that `_shared` lacks;
   skill-use summary unit tests; API Skill tool description.

### B. Every agent and flow through the real server (0 tokens)
1. `fake-claude.js` knows every agent: the folder agent from its working folder, the others from the system prompt.
   It loads the skills of its folder with Skill tool calls (so A4 is proved end to end) unless told not to, and answers
   the verifier.
2. `test/agents-e2e.test.js`: each agent through `POST /api/runs`; the run ends, has a report, the right report kind
   reached it, and `meta.skills.missing` is empty; a run whose fake skips the skills shows them as missing.
3. Verifier on (QA_VERIFIER=1) for one run: the verdict is recorded.
4. Test Flow hand-over (`/api/runs/:id/push`) from planning to the next phase.

### C. Effectiveness and efficiency in the benchmark (0 tokens)
1. eval score.json and history: per stage tokens, turns, cost, tool calls, skills loaded/missing, audit issues.
2. Benchmark tab shows them per stage.

### D. Live runs (cost; only after the user approves)
planning/analysis in the static slot, svc/mcp in whitebox, qamcp/pentest in the API slot, verifier precision,
completion/implementation from saved reports, autotest against the seeded shop. About $5-8 once, plus the full
benchmark (~$12).

## Not in this pass (deferred)
- `--setting-sources project,local` for CLI agents (user-level skills leak in): needs a check on a real CLI that it
  does not also drop the user's login or model settings.
- Scorers for design/planning/analysis/implementation/completion/qamcp/pentest/autotest against the benchmark keys:
  need live reports to calibrate against.
- Playwright smoke test per front-end tab; Azure filing; release watch e2e.

## Review triage
Quick review by a general-purpose subagent of the uncommitted diff:
- PATCHED: runs that never started (refused, cancelled in the queue, no key) got a red "0 of N loaded" record. The
  record is now written only when the agent produced any tool call or text; test in api-agent-run (no-key run).
- PATCHED: technique-coverage is conditional in the design CLAUDE.md ("when a section uses a technique"); now optional.
- PATCHED: eval cannot lose a round on an odd saved run (try around the figures, default arrays).
- PATCHED: subTools is summed.
- DEFERRED: the ACP path does not give a non-Claude ACP agent its folder CLAUDE.md (deferred-work.md).
- NOTED: the e2e "loads its skills" check proves the plumbing (tool event -> meta.skills -> run view), not that a real
  model loads them; that is what the live runs (D) and the per-phase "skills not loaded" figure in the benchmark show.
  edge-cases stays expected for whitebox: its CLAUDE.md requires it for every hunk with a condition.

Result: full suite 876/876 before the review fixes; affected files rerun after them, all pass; typecheck clean.

## Pass 2 (2026-12-18, "kontynuuj development jak uważasz")
Live runs blocked: no model key in the cloud container (the user runs `npm run eval:agents` and `npm run eval` locally).
0-token work done instead, from the flow-coverage audit:
- test/frontend-smoke.test.js (Playwright, in the CI browser job): all 25 tabs open with no JS error or HTTP 5xx and
  show their view; run details render the report and the skills record; a Full test case renders.
- test/release-watch.test.js: baseline on first look and on a new release, one static review per new task, a failed
  start still notifies, state saved.
- agents-e2e: Full test rerun from design reuses the review run; stop cancels the running agent run; retry refused while
  running; a confirmed defect is listed per case.
- ACP: a non-Claude agent in a folder agent gets the folder CLAUDE.md (no ACP mode uses one today; guard for later).
Result: full suite 884/884, typecheck clean.
