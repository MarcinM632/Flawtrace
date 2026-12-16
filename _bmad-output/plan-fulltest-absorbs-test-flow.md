---
title: 'Full test absorbs Test Flow: an optional Test analysis phase, Test Flow out of the menu'
type: feature
ticket: ''
created: '2026-12-16'
status: built
baseline_revision: 'dd29ffa'
route: oneshot
route_source: pinned
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** There are two ways to test one task: Full test and Test Flow (Planning → Analysis → Design → Implementation → Execution → Completion). A new user cannot tell them apart (critical review, point 1). Full test already covers Planning (Static review), Design, Execution and Completion (documentation and the summary). The one thing only Test Flow does is Analysis: test strategy, test conditions with priority, the coverage gap, the reach of the change, and the coverage matrix that aims the design.

**Approach:** Add an optional "Test analysis" phase to Full test, between Whitebox and Test design. It runs the Analysis agent, which can be swapped per phase like the others, on the static review, the whitebox findings and the task. Its report goes to Test design as `test-analysis.md`. It is off by default and on in the "Everything" preset. Like Whitebox, a failed analysis does not stop the test: the design goes on without it. Rerun from a phase keeps it. Old cases read as "not selected". Test Flow leaves the Advanced menu. Its view stays reachable from its old runs.

Success signal: a Full test with Test analysis selected runs static → (whitebox) → analysis → design → execution, and the design run receives `test-analysis.md`.

</frozen-after-approval>

## Implementation Notes

Pinned to oneshot: about 120 lines across `lib/pipeline.js`, `lib/agent-routes.js`, `lib/estimate.js`, `lib/case-share.js`, `lib/sample-case.js`, `public/js/24-fulltest.js` and `public/index.html`, all following the existing Whitebox pattern. The user asked for continuous work with no stop at a checkpoint.

## Verification

**Commands:**
- `node --test --import ./test/hermetic.js test/pipeline.test.js` -- expected: pass, including a new analysis test
- typecheck -- expected: no output
- `npm test` -- expected: no new failures

## Review Triage Log

Quick review: 9 findings. 8 patched, 1 deferred.
- **high, patched:** the Test Flow button still rendered, because `.nav button{display:flex}` overrides `[hidden]`. Added `.nav button[hidden]{display:none}`, checked in the browser.
- **medium, patched:** the settings text said old Test Flow runs open from Runs, which is wrong (`TAB_OF` sends them to the flow view). Added an "Earlier Test Flow runs" link under the Full test history, shown only when such runs exist, and corrected the text.
- **medium, patched:** the analysis was cut to 6000 characters, and the coverage matrix comes last. The cap is now 30 000, with a test.
- **medium, patched:** the documentation left out Test analysis. It now appears in the summary table and as its own section.
- **medium, patched:** "Push to Test design" on a run of a Full test started a paid run outside it. The server refuses a push of any `fulltest:` run, automatic or by hand, and the button is hidden. The e2e test covers both.
- **low, patched:** the Test analysis card had no availability check. The server reports `agents.analysis`, and the card is disabled with the reason.
- **low, patched:** the process-metrics breakdown left out analysis. Added.
- **low, patched:** the JSDoc order and stale comments in `lib/pipeline.js`. Fixed.
- **low, patched:** "Run again from Test analysis" on a test without it skipped the phase silently. Running again from it now selects it, with a test.
- **deferred:** CI push rules cannot select Test analysis (`lib/push-checks.js` `STAGES`). This is a new option, not a bug, so it was left for later.
