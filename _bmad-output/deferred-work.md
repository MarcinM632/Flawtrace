Open items below.

## From plan-agent-verification.md (2026-12-18)
- CLI agents also see user-level skills (~/.claude/skills): try `--setting-sources project,local` on a real CLI and
  check that login and model settings still work before switching it on.
- Scorers for design, planning, analysis, implementation, completion, qamcp, pentest and autotest against the
  benchmark's seeded defects, calibrated on live reports (needs the live runs the user approves).
- Release-watch e2e; Azure filing e2e.

## From plan-agent-calibration.md (2026-12-19)
- Calibrated on live reports: static, whitebox, design, api (execution), ui (uitest). Still to calibrate once the user
  runs the paid benchmark locally: planning, analysis, implementation, completion, qamcp, pentest, svc, mcp, autotest,
  verifier.
- Static agent misses S3 (name limits) in both live runs: check its skill checklist after more runs.
- The last valid day (W2): the app can move the time since 2026-12-23; the benchmark's shop has no clock of its own yet.
- The design agent left the lower-case code (W4) as an open question in one run, not a check.
- Planning: read the first live `static=planning` report by hand and freeze it like the Static runs (the scorer now
  reads its layout, only a format test so far). Same for `static=analysis` (layout read since 2026-12-19, format test only).
- Implementation: read the first live `design=implementation` report by hand and freeze it (procedure steps are read as
  design checks since 2026-12-19, format test only). Its UI misses are scope, not quality.
- Completion: read the first live `--completion` entry by hand against its phase reports and freeze the reading
  (scorer and run exist since 2026-12-19, tested on the fake agent and a real API report only).
- Verifier: after the next live run, read `correctionLost` (seeded defects dropped after the report check) and the UI
  doubts; both must stay 0. The 6000-character cuts that caused the one known doubt are fixed (2026-12-19).
- Autotest: run the first live `npm run eval -- --only BENCH-1 --phases design --autotest` and read the
  catches/wrong/weak split by hand; "wrong" must be 0. W2 and the UI defects (Playwright) are not covered yet (2026-12-20).

## From plan-ui-real-sites.md (2026-12-22)
- Real Cloudflare: check both ways (a window opened by hand, a service token) on a site the user runs, from the user's
  computer; the development container reaches no such site.
- The generated Playwright tests save the login with `storageState`, which leaves out `sessionStorage` (the runs of the
  app carry it since 2026-12-22): the test writer needs one sentence for such an application, checked on a live run.
- A live UI benchmark run after this change, to see how many FAIL lines are now reproduced (BENCH-3 had 4 of 22).

## From plan-ui-several-users.md (2026-12-22)
- First live run of the desk benchmark, `npm run eval -- --only BENCH-4,BENCH-5` (it exists since 2026-12-22, proved
  without a model): calibrate the patterns of A1-A10, S8, S9 on the real reports, then accept a baseline of its own.

## From plan-performance.md (2026-12-22)
- Performance scenarios (they exist since 2026-12-23): several scenarios with shares, files as test data, a draft from a QA MCP run.
- Performance after each push (exists since 2026-12-23): skip it when a push changes only documentation; a trend of the speed over pushes.

## From plan-test-data.md (2026-12-22)
- Records left by UI tests and autotests: their requests are not logged by the app.
- Data sets sent as several users (one authorization per user), for records only another role can make.
- Undoing changes of records that existed before; data over SQL.
- A first live QA MCP run with prepared data: check that the agent uses the records and deletes none of them.

## Z dokładnego przebiegu na wielu źródłach (2026-12-23)

- Odpowiedzi `/api/tools` (3,7 MB) i `/api/sources/app-model` (1,4 MB) przy 3,5 tys. operacji idą w całości; lokalnie bez znaczenia, przez sieć warto stronicować.

## From plan-app-inside.md (2026-12-23)
- The UI agent has no database tools: it works through the browser server only. A second server for it changes its prompt and cost, so it needs a measured run first.
- SQL Server, Oracle and MongoDB; logs of Kubernetes pods and of log services (Loki, CloudWatch).
- technique_run_items could check the stored row itself after each accepted item.
- A first live QA MCP run with a database: check how many statements the agent spends and whether it reports only real differences.

## From plan-time.md (2026-12-23)
- Autotests written from a run that moved the time: the writer is told how, but no live run has proved the generated test.
- Pentest and Quick test do not move the time.
- A first live UI Tests run with the time of the application: check that the agent moves it only where the task needs a date.

## From plan-unattended.md (2026-12-26)
- The trust figure of the real agents: `npm run eval:trust` (paid) has never been run. Until then nothing proves the 2 %.
- Unattended pentest runs: the engine waits its turn and says what it missed, but nothing starts it by itself.
- Quick test in the daily run of a push rule (today it starts Full tests only).

## From plan-full-test-vikunja.md (2026-12-30)
- Records made through the page (a UI run, its replay) are not listed under Test data; only their tag (`ft…`, `fr…`) tells them.
- Agents on ACP are not asked again for a missing report, nor after the time limit.
- The same defect found through the API and on the page stays two results when the words differ.
- A repeat without a model stops at an uploaded file, at code the agent ran on the page and at a new tab. The agent has no files to upload at all, so uploads cannot be tested.
- The accessibility check and the page reader stop every POST, so an application that reads through GraphQL shows them little.
- A short goal with the word "password" is taken for a sign-in scenario (`aboutLogin`).
- What is typed into a rich text editor without the role of a text box counts as shown by the application.
- A message that repeats the name of a deleted record ("X was deleted") keeps an accepted scenario from passing without the agent.
- Quick test, forms: an application that sends a form through GraphQL answers 200 also for a refused value; not tried on such an application.
- Quick test, forms: fields without a `<form>` element are read (they go to the design of UI tests) but not sent.
- The sign-in of the AI chat test looks only for a submit button (`lib/ai-chat.js`); Quick test also finds a plain one.
- CI/CD: no pipeline is offered for the tests that Quick test exports (`quicktest/`).
- `knowledge/lessons` is shared by all applications tested with one installation, so an agent can read a lesson of another application.
- Errors from the log of the application are shown to both tracks of a Full test, also when only one of them caused them.
- After a retest without a clear answer, the badge of a result keeps the last clear one.
- Records made by the replay of a page test stay when the replay stops before its clean-up step.
- A limit that is itself under test and refuses too early is reported as the pace limit of the application.
- The Autotests screen opens the Python tab also for a run with TypeScript tests.
