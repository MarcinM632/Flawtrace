---
title: 'Full test absorbs Test Flow: an optional Test analysis phase, Test Flow out of the menu'
type: feature
ticket: ''
created: '2026-12-16'
status: in-progress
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
