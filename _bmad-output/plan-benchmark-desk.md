# Benchmark: a second application with roles, approvals and a change without a defect

Status: done (2026-12-22)

## Why

The shop has one role, defects that show in one or two calls, and a defect in every ticket. It does not say how the
agents do where testing is hard: several users, several steps, a time limit. And it cannot say how much noise the flow
makes on a good change, because no ticket is free of defects.

## What

`eval/desk`: purchase requests. Employee sends, the manager of the team decides, above 1000.00 finance decides too.

- **BENCH-4** (develop): the approval itself. Static, design, API, UI with four users. 10 seeded defects of the kinds
  the shop lacks (who may act, state after several steps, a limit in days, what another user sees) and 2 in the ticket.
- **BENCH-5** (feature branch): filter by status with a total. The change is right and the ticket is complete. Every
  problem reported there is noise, or a defect of BENCH-4 seen in passing (not counted).

## Rules

- The shop and its three tickets stay as they are: `npm run eval` without `--only` runs them, so the history and the
  gate stay comparable. The desk runs with `--only BENCH-4,BENCH-5`. One run tests one application.
- Every defect is proved twice by a test: present in the application, absent in the fixed one (`desk/fixed`).
- BENCH-5 is proved right by a test of each of its criteria.
- Time: no clock to set. The seeded requests are 13, 15 and 20 days old at each start.
- No live run was made while this was written. The first one is the tester's (`npm run eval -- --only BENCH-4,BENCH-5`).
