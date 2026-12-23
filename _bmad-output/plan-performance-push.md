# A performance test after each push (2026-12-23)

Goal: a push that makes the API slower is noticed on that push, with a warning that is worth reading.

## Design
- CI/CD > the repository > What to check: pick a finished performance test (paths or a scenario). The rule keeps its
  settings and its result as the reference, so deleting the test on the Performance page changes nothing.
- The reference stays until somebody accepts another one. Compared with the previous push instead, a slowdown would be
  reported once and then be the new normal, and many small ones would never be reported.
- Same threshold as on the Performance page: 95 % of answers later by more than 20 % and 20 ms, at least 40 good answers in
  both. For every number of users, and for every path or step at the highest one.
- A slowdown or a missed goal is measured a second time at once; only what shows in both runs counts. A push that is fine
  costs one run.
- The rule says what a slowdown does: warn (the push passes, the team chat hears about it) or fail the push. A test that
  could not measure is "needs a look", as with autotests.
- It runs after the autotests of the push, with the same delay for the deploy and the same lock of the environment.

## Limits
- Only to the address in Sources; when it changes, a new reference is needed. Not in Flawtrace Cloud.
- Scenarios whose records the API cannot delete are refused: every push would leave more of them.
- Accounts of a scenario are entered in the rule and kept there as its login is (encrypted when QA_MASTER_KEY is set), never shown again.
