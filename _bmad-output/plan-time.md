# Moving time in a test (2026-12-23)

Goal: rules that depend on a date (a trial that ends, a code that expires, a reminder, a due date) can be tested without waiting.

## What moves
- **Browser**: Playwright's clock (`context.clock.setSystemTime`). It ticks on, holds on later pages and tabs. No setting needed.
- **Application**: only when the application offers a way, set under Sources › Test environment API › "Time of the application":
  - a header with every request (`X-Test-Time: {{time}}`): only that request sees the time;
  - a request that sets the clock (`POST /test/clock {"now":"{{time}}"}`), and optionally one that sets it back. It moves the time for everybody, so a run that may use it holds the environment (lib/env-lock.js), and the time is set back when the run ends, also after a crash (marker file, tried again at the next start).
  - optional: a GET that shows the time. Only with it can the check say that the application really obeys.

## Where
- A run starts at a chosen date: UI Tests, QA MCP, Test Execution, Full test (`at`).
- During a run the agent moves the time: tool `time_set` ("+31d", "2027-01-31T23:59:00Z", "now") for QA MCP, Test Execution and UI Tests, when the application's clock is set. "+31d" counts from the application's present time.
- Every move is part of the log: a numbered call `[cN]` for the API, a line of the navigation log for the UI. FAIL replay and retest repeat it: relative moves from the time then, absolute ones as they were.

## Limits
- Without a clock of the application only the browser moves; the run says so.
- Pentest, Autotests and Quick test do not move time. Scheduled jobs of the application run only if they follow its test clock.
- Cookies and TLS keep the real time.

## Also in this batch (from deferred-work.md)
- A specification with webhooks only says so instead of showing 0 operations.
- Performance suggests paths only of the specification that belongs to the connected address.
- The code scan reads `@expose` routes and Express routes built by a function.
- No "Jira sync failed" when Jira is not connected.
