# Plan: calibrate each agent on its live reports (2026-12-19)

## Goal
The benchmark scorer (`agent-ui/lib/eval-score.js`, `agent-ui/eval/expected.js`) is what says whether an agent is good.
Before it is trusted, every verdict it gives on real agent output must match what a person reading the same output
concludes. Calibrate agent by agent on the live reports we have, and record what cannot be calibrated yet.

## Material
Live benchmark runs of 2026-12-17 (copied to `agent-ui/test/fixtures/eval-calibration/`):
- `20261217-070256`: full run (static, whitebox, design, api, ui) on BENCH-1..3.
- `20261217-055922`: static, whitebox, design only; used as the held-out run (rules were tuned on 070256 first).

## Method
1. Score the run; list every problem the scorer could not place and every false alarm.
2. Read each one in the report and judge: a seeded defect in other words, a real problem that was not seeded, or noise.
3. Change the rules only so they agree with the reading, never to raise a number; then check the held-out run.
4. Freeze the reading in `test/eval-calibration.test.js`, so a later rule change that brings back a wrong verdict fails.

## Scorer changes
- `seen`: a quote of the defect's own code line counts as finding it from any phase (static quoting
  `FREE_SHIPPING_FROM: 300`, whitebox quoting `'Code applied: ' + code`). Counts as a problem about the defect, not as
  recall for that phase.
- `KNOWN` K1..K6: real problems the benchmark did not seed (Object.prototype names taken as codes, verified in
  `eval/shop/change/src/discounts.js:9`; a rejected second code; pageSize minimum; page beyond the last; price format
  shared with the cart; currency not defined). Counted as real, never as noise, never as recall.
- A trap is one false alarm per phase, however many times the phase repeats it (UI note + verifier line).
- Trap rules: T3 not when it is about trimming, T4 not when it names prototype names, T7 not when it is about the branch.
- New alternatives for P3, W5, W3 and `seen` for R2, W2, P1, U1 where the reports named them in other words.
- New: design coverage. `CHECKS` maps each of 23 defects a test can find to a check that would reveal it; the scorer
  reads the `- ` lines in the numbered sections of each design.

## Verdicts per agent
| Agent | Live reports | Before | After (reading = scorer) |
|---|---|---|---|
| static (claudeAgentStatic) | 2 runs | 13 problems unexplained, FA T3, T4, T7 | 6/7 own defects in both; misses S3 (name limits) in both: a real gap of the agent |
| whitebox (core) | 2 runs | K1 counted as noise | 4/4 in both; found the real unseeded bug K1 |
| design | 2 runs | no scorer | 22/23 (070256), 21/23 (055922); W2 (last valid day) not tested in both, they ask for a clock instead; W4 (lower-case code) only an open question in 055922: real gaps |
| api (execution) | 070256 | #6, #11 unexplained | 11/12; P3 and W5 now placed |
| ui (uitest) | 070256 | FA T6 twice, W3 lines unexplained | 7/7 own; one real false alarm T6 (recommendations 404) |
| planning, analysis, implementation, completion, qamcp, pentest, svc, mcp, autotest, verifier | none | - | cannot be calibrated: needs `npm run eval:agents` / `npm run eval` with a key |

Totals on 070256: 64 problems = 59 seeded + 5 known + 0 other; false alarms 1; recall 29/30 unchanged.
Held-out 055922: 35 = 30 seeded + 5 known + 0 other; false alarms 0.

## Review triage
Quick review by a general-purpose subagent, 8 findings:
- Fixed: W4 passed on any "SAVE10" line (case-insensitive flag), inflating 055922 to 22/23; now needs a lower-case code or
  letter-case words. W2 matched the word validUntil itself (now `\bvalid\b`). K1 (bare toString/prototype) and K5
  ("money" + cart) were broad enough to swallow noise; both now need their context. T7 `unless` hid any finding that cited
  code or the branch; now only a finding that the branch computes differently. Design parser: other heading levels,
  `*` bullets, wrapped lines; a design with no readable checks is reported as unread, not as 0% coverage. Each has a test.
- Accepted: `seen` counts a quote of the defect line even in a finding that clears it (rare; the quote is the buggy line).
  W5's broader alternative stays (both fixture hits were real).
- Noted: false alarms are now one per trap and phase, so history rows before 2026-12-19 count repeats; compare with care.

## Deferred
- Calibrate the agents without live reports once the user runs the paid benchmark locally.
- Static agent misses S3 in both runs: look at its skill (name limits are in the checklist?) after more runs.
- Design agent: a way to give the test a clock (W2) — a design rule or a test hook in the shop.

## Planning (2026-12-19)
No live report, so no reading to agree with. What could be checked without one: the scorer read a Planning report in
the static phase (`--agents static=planning`) with the Static layout ("## Findings"), which Planning never writes, so it
scored 0 whatever the agent found. Now `lib/eval-score.js` reads the Planning layout (CLAUDE.md "Output format", the one
validate-plan.sh enforces): conflicts of the check, product and project risks and blockers count for recall; only the
product risks are problems to read (each conflict is also a product risk, a blocker repeats a risk, a project risk claims
no defect of the task). Covered by a format test, not a calibration: the first live `static=planning` run must be read
like the others before its numbers are trusted.

## Analysis (2026-12-19)
No live report. Same problem as Planning: with `--agents static=analysis` the scorer looked for "## Findings" and scored
0. Analysis is a strategy agent; it names a problem of the task only in "Check of assumptions" (an unstated limit or
rule is an open question there), so only those lines are read. Test conditions and coverage gaps repeat the ticket's
words ("sorted by popularity") and would give recall the agent did not earn, so they are not read. Problems to read:
assumption lines that claim something is wrong or missing, not the confirmations ("impact confirmed by step 5").
Format test only. Note for reading the live run: Analysis is not built to find spec defects, so a low static score in
the swap says the phase needs the Static agent, not that Analysis is bad at its own job.

## Implementation (2026-12-19)
No live report, and it was not in the paid set at all: `npm run eval:agents` now also runs
`--only BENCH-2 --phases design --agents design=implementation` (about $1 more). Implementation may take the design
phase; its checks are the numbered steps of "## Procedure", not "- " lines in numbered sections, so the design scorer
reported it as unreadable. The scorer now falls back to the procedure steps (Setup and Cleanup are not checks).
Reading the live run: Implementation checks through the API only (a UI step ends "NOT VERIFIABLE VIA MCP"), so the
UI defects of BENCH-2 (P5, P6, P7) are expected misses of the agent's scope, not of its quality. Format test only.

## Completion (2026-12-19)
No live report, and no phase of the benchmark it could take: it writes the closing entry from the phase reports.
Measured now on what it can get wrong, staying with its sources: `npm run eval -- --completion` runs it after the phases
of each case with the ticket and the phase reports as files (the way the Test Flow hands a long report over), and
`completionScore` (lib/eval-score.js) checks the entry: each listed defect is one the run found (not a seeded defect the
run missed, not a trap), the numbers of "Stan testów" stand in the phase reports, and how many of the defects the run
found are listed (the skill lists at most 5). `npm run eval:agents` adds it to the qamcp run (about $0.5 more).
Checked end to end with the fake agent (no cost); the scorer test uses the real API report of BENCH-2 (070256).
The fake Completion report now uses the real layout (Polish labels of validate-completion.sh), it used made-up headings.

## QA MCP (2026-12-19)
No live report. Unlike the Test Flow agents, nothing was broken on the scoring side: QA MCP writes the same layout as
Execution (WYNIK / ZLECENIE / KROKI / BŁĘDY / STAN KOŃCOWY, one parser in lib/report-format.js, the same common skills),
so the API rules calibrated on Execution's live report apply to it as they are. The Full test hands it the design (a
long one whole as a file). New e2e test (fake agent): a Full test with `agents: { api: 'qamcp' }` runs QA MCP in the API
phase on the design, and the benchmark scorer finds the seeded defect in its report. Reading the live run: QA MCP has
no procedure-execution skill, so expect it to check fewer design points than Execution, not worse ones.

## svc and mcp (App B, App C) (2026-12-19)
No live report, and none needed for the scorer: App B and App C carry the instructions of App A word for word (only the
title differs), the same skills (synced from `_shared/whitebox-skills`), the same validator, and the same repositories
(the code sources are not per agent). The whitebox rules calibrated on App A's live reports (4/4 in both runs) apply as
they are. Guarded now: `test/agent-validators.test.js` also fails when the CLAUDE.md or the skill list of B or C drifts
from A. New e2e test: a Full test with `agents: { whitebox: 'svc' | 'mcp' }` runs that agent in the whitebox phase and
the scorer reads its report (the fake agent gained a "codechange" switch so the review finds the change and whitebox runs).
Note on cost: as the same agent, the paid `whitebox=svc` and `whitebox=mcp` runs measure repeatability of App A, not
two other agents. The user agreed to drop them from `npm run eval:agents`; `--repeat N` measures repeatability.

## Verifier (2026-12-19)
Read on the live reports; three faults found and fixed, one measure added.
- UI verifier (lib/ui-verify.js) cut the scenario at 6000 characters. In 070256 BENCH-1 the scenario (UI task + design)
  had 6832, the cut fell inside the header check ("today it show"), and the verifier marked the real defect R7 "not
  asked for" (the one doubt of that run, the one doubt on a seeded defect). Every check after the cut was invisible to
  it. Now the whole scenario (up to 24 000, the UI task limit); a longer one is cut at a line with a note.
- Report verifier (lib/verifier.js) cut the task the same way at 6000; the API task inlines the design up to 7000, so
  its last checks had no source for the verifier. Now whole up to 24 000, same note.
- Parser of the API report (lib/report-format.js): an error that said "KROKI: 5, 8, 9" (plural) was read as the steps
  section; in 070256 BENCH-2 that hid two of four errors (P4, P2) from the error list, glued to step 12. That list feeds
  the report view and the defects to confirm, not only the benchmark. Fixed; 070256 is now 66 problems = 61 seeded + 5
  known, 0 other (the two hidden errors are seeded).
- Scorer: P1 credited from the P3 and P4 errors ("mug" matched MUG with the i flag; "Case-insensitive A-Z order";
  the endpoint name search_products). Narrowed; P1 still found in 070256 by api and ui.
- Measure: the report before its correction is kept (`meta.reportBefore`), and the benchmark reports a seeded defect
  the phase found before the correction and not after ("LOST", history `correctionLost`): the verifier must not cost a
  real finding. Needs a live run to give numbers.

## Autotest (2026-12-20)

Problem: nothing measured whether generated tests are good. The app runs them and sends failures back to the agent,
so a weak or "fixed into the bug" test passes as easily as a good one, and the assertion count does not change.

- Oracle: `eval/shop/fixed` overlay (`buildFixed` in `eval/build-shop.js`) is the shop with every seeded defect
  fixed. `test/eval-shop-fixed.test.js` proves it: each of the 14 API checks (R1-R5, P1-P4, W1, W3-W7) is false on
  the defective shop and true on the fixed one. W2 is left out (needs the clock), the UI defects are out of scope.
- `eval/autotest-check.js <dir> [--json]` runs a pytest folder on both shops (BASE_URL/API_BASE_URL):
  - catches = fails on the defective shop, passes on the fixed one (with the defect id from the DEFECTS api rules);
  - wrong = fails on the fixed shop (asserts the bug, or is broken);
  - weak = passes on both (catches nothing seeded).
- `npm run eval -- --autotest`: after the phases the Autotests agent automates the API checks of each case's
  design; its staged tests are kept in `results/<stamp>/<ticket>/autotests` and scored in score.json and history.
- Verdict: tooling only; tested on a sample suite (1 catch P1, 1 wrong, 1 weak) and the fake agent. The first live
  `--autotest` run is the calibration.

## Prompt review without a live run (2026-12-20)

Read every unmeasured agent's CLAUDE.md, skills, validator and app override (lib/prompts.js) side by side. Fixed what
was wrong for certain; nothing was tuned on a guess.
- Autotests (the largest): the app ran generated tests with no address of the environment, and the prompt sent the
  agent to `utils/http.py`, `utils/methods/` and existing tests, none of which a fresh `autotests/` repo has. Now the
  app sets BASE_URL / API_BASE_URL from Sources for API runs and suite runs (`pytestEnv`, lib/autotest-repo.js), and
  the prompt and README say a test reads BASE_URL and the agent creates `utils/http.py` when it is missing.
- Planning: the validator rejected a criterion whose source is "Definition of Done" (the vague-word check read the
  whole line), and the skill's own example ("has been tested") broke the same rule. The verdict rule said "any risk"
  in the override and CLAUDE.md, "product risk" in the skill and validator; the priority of a service with no metrics
  was "Not enough data" in the skill and "Medium" in the override. All now say the same thing.
- Implementation: the override asked for Polish priority labels the validator rejects (a lost correction round); the
  validator found §1.1 inside §1.10 and TC1 inside TC10, so a lost design check could pass.
- Completion: a defect entry with its (src: ...) at the end, which the rules ask for, was rejected.
- QA MCP: "you have no Jira tools" contradicted "read the ticket with jira_get_issue when the block is missing".
- Analysis: nothing wrong found besides a stale comment.
Each validator fix has a regression test that fails on the old script (test/agent-validators.test.js).
