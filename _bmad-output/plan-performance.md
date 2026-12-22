# Performance test: how many users the API holds

Status: done (2026-12-22)

## Goal
Answer three questions about the test environment without a model: how fast it answers, up to how many users at once it
keeps to the goal, and whether it got slower than last time.

## Design
- `lib/load-worker.js`, a process of its own: the load does not slow the app down and the app does not distort the times.
  It gets the plan (with the authorization) on stdin, never on the command line.
- Steps instead of one number: 1 user, then up to the chosen maximum, the same time on each. The result is "keeps to the
  goal up to N users" and the times of every step.
- Goal: 95 % of answers within X ms, at most Y % of errors. A warm-up before the first step is not counted.
- It only reads: GET requests to the API of Sources. Fixed upper limits of users and time. It stops by itself when the
  environment stops answering. It holds the environment lock, so no other run is measured or disturbed.
- The measuring process watches its own delay: when this computer was too busy, the result says so.
- Compared with the last finished run of the same plan: slower only when the change is larger than both 20 % and 20 ms.
- Not in Flawtrace Cloud: a shared server must not send load to an address a customer typed.

## Not now
- Writing requests, scenarios of several steps, a run after each push.
