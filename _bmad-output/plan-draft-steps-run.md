# Plan: draft steps that run in Full test

Request (2026-12-18): "Kroki uruchamialne": the steps a user adds to the process draft on the System map should
really run in a Full test, not only in the mock run.

## What runs, what stays a design

A draft step runs in Full test when it can be done by something that exists:

- an agent step or an automatic check with an existing agent (not UI Tests, not Autotests: those take a page or a
  run as input, not a step's instructions; not the verifier, which already checks every report);
- a decision step ("Your decision"): the test pauses for you, with your gate as the question.

It stays a design, and the board and the editor say why, when:

- it is a result step (nothing writes it yet);
- it is an automatic check run "by the app, no model" (that needs code);
- it names a new agent (it needs its own folder and instructions first);
- its agent is not available here (the agent's own reason).

## Where a step runs (slot)

The board's order becomes a slot in the pipeline: the nearest base step at or before the step's column.

| Base step       | Slot      | When the step runs                                        |
|-----------------|-----------|-----------------------------------------------------------|
| Sources         | start     | before Static review                                      |
| Static review   | static    | after the review (and after a BLOCKED decision)           |
| Whitebox        | whitebox  | after the whitebox                                        |
| Test analysis   | analysis  | after the analysis                                        |
| Test design     | design    | after the design, before the environment check            |
| Env / API / UI  | execute   | alongside the API and UI tracks                           |
| Confirm, outputs| confirm   | after you confirm                                         |

Steps of one slot run one after another in board order, except the execute slot, whose agent steps start together
with the tracks. A taken-out base step still counts as a place.

## How a step runs

- Agent: `startRun(agent, ticket, notes)`: the notes carry the step (name, what it does, what it gets and hands on,
  the skills to use) and ask for a last line `STEP RESULT: PASS` or `STEP RESULT: FAIL - reason`. Data files: the
  task, the static digest, and the test design once it exists. Its cost counts in the case like any phase.
- FAIL: when the step "stops the test", the case pauses with retry / continue / stop; otherwise it goes to
  confirmation as an item of layer STEP. A broken run (failed, cancelled) does the same. No result line: done, with
  a note to read the report (never a guessed pass or fail).
- Decision: the case pauses (`pause.stage = 'step:<id>'`, continue / stop).
- After confirm: steps of the confirm slot run once you have confirmed; a failure there is shown on the step.
- Rerun: steps of the kept phases are kept too; the rest run again.
- Confirmed STEP items are kept in the case and the lessons, but not filed in the Bug registry: its retest replays
  API calls or UI steps, which a step does not have (deferred).

## Where the user turns it on

Full test form: "Add the N runnable steps of my System map draft", off by default, with the names. The steps are
copied into the case when it starts (a later draft change does not change a running test). The board marks each
proposed step "Runs in Full test" or "Design only" with the reason.

## Tests

- process-draft: runnable() slots and reasons.
- pipeline: a step in each slot runs in order and its cost counts; FAIL goes to confirm; stopsOnFail pauses and
  retry/continue work; a decision pauses and continue goes on; execute-slot steps run alongside the tracks; confirm-slot
  steps run after confirm; rerun keeps steps of kept phases; stop cancels a running step.
- defects.fromCase skips STEP items.

## Review triage

Quick review by a general-purpose subagent of the uncommitted diff (7 findings, none high).

| # | Finding | Decision |
|---|---|---|
| 1 | Continue on any pause whose reason mentions "budget" raised the budget, so a step named "Budget approval" or a FAIL reason could add spending | Patched: budget pauses share one reason constant (`BUDGET_MSG`) and only that raises the budget; test added |
| 2 | Rerun reused a step that was stopped, skipped or failed without your Continue | Patched: rerun keeps a step only when it is done, or failed and you went on; test added |
| 3 | A stops-the-test step with no STEP RESULT line, or whose agent became unavailable, let the test go on silently | Patched: unclear and skipped results of such a step pause the test (retry, continue, stop); tests changed and added |
| 4 | Step rows reached agent accuracy, the "Confirmed defects" metric, the lessons file and the documentation's defect list | Patched: accuracy, metric-builder, lessons and the documentation skip `layer:'step'` |
| 5 | Retrying a step drops the failed run's cost from the budget count | Deferred (same as base phases' retry today) |
| 6 | Rerun allowed while a run of the paused case still ran | Patched: rerun refuses while any phase or step runs; test added |
| 7 | Confirm announced "done" before the steps after the confirmation ran | Patched: the case stays running until those steps are through |

Minor notes kept as they are: `**STEP RESULT**:` in bold falls back to unclear (the note says to read the report); GET /api/fulltest rebuilds the System map per poll (cheap, no model call).
