# Plan: clear the deferred list (2026-12-18)

Source: `_bmad-output/deferred-work.md`, seven entries. The user asked to do them all.

| # | Entry | Change |
|---|---|---|
| 1 | Retry drops the failed run's cost from the budget | `act('retry')` keeps the cost of the replaced stage or step in `priorUsd`; `refresh` adds it to the case cost; the row shows "earlier tries $x" |
| 2 | Draft steps not in the cost estimate | `estimate.forFullTest` takes `steps` (agent, slot): agent steps add their agent's cost; steps beside the tracks count in the parallel part for time. The form sends them when the draft box is ticked and refreshes the estimate when it changes. `GET /api/fulltest` gives each step its agent |
| 3 | "Alongside" a base phase runs after it | Kept by design (a step reads the phase's report). Said on the System map: a step placed alongside a phase runs right after it, except beside the tracks, where it runs at the same time |
| 4 | Mock run knows only "defect" for a track | New track outcomes: API "breaks before it ends"; UI "breaks" and "runs only part of the steps"; new switch "the whitebox agent is available". Confirm waits for a broken or partial run as the pipeline does; nothing broken is filed |
| 5 | `spanCols` computed twice | The client uses `spanCols` from the server when present |
| 6 | Unsalted signature of the last model test | HMAC-SHA256 with a random per-install salt kept in llm.json; a mark from before the salt is still compared with the old plain hash until the next test |
| 7 | CI push rule cannot pick Test analysis | Already done in d6380f8 (rules carry `checks.analysis`, tests cover it): entry removed |

Tests: estimate (steps add cost; execute-slot steps parallel), pipeline-steps (retry keeps cost), process-sim (broken, partial, whitebox agent), llm sig (salted, stable), process-draft unchanged.

## Review triage

Quick review by a general-purpose subagent of the diff: no high findings; retry cost, rerun, salt keeping and escaping checked and found right.

| # | Finding | Decision |
|---|---|---|
| 1 | Mock run wrote autotests from a partial UI run; the real pipeline accepts only a UI run that passed in full | Patched: UI autotests only from `ui: 'pass'`; test added |
| 2 | A retry lost the "cost unknown" mark of the earlier try | Patched: `priorUnknown` keeps the total marked not exact |
| 3 | A quick retry could freeze a cost written to the run late | Patched: `refresh` before the stage is replaced |
| 4 | The estimate counted steps whose agent is not installed (skipped for free in a test) | Patched: the server drops unknown or unavailable agents and unknown slots |
| 5 | A reused stage showed "earlier tries" beside "its cost is not counted here" | Patched: hidden for reused stages and steps |
| 6 | A refused key marked before the salt stopped blocking runs | Patched: a mark without a salt is compared with the old plain hash until the next test |
