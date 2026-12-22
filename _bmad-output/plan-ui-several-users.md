# UI Tests: scenarios with several users

Status: done (2026-12-22); not measured on a live model

## Problem
A UI run has one login. Approvals, roles, "A sends, B sees" and two people editing one record cannot be verified:
the agent would have to sign out and in, and it is told not to try other credentials.

## Decisions
- `lib/ui-users.js` holds everything about the users of a run: validation, names of secrets, environment names, prompt text.
  `credentials` keeps its shape; more users travel in `credentials.others`, so split, self-heal and replay carry them along.
- Up to 4 users. A user has a name in the scenario (label: "manager") and a login, or no login (a visitor).
- One MCP server for the agent. The proxy starts one Playwright MCP child per user, the second and later on first use,
  each isolated, with its own session. The tool `browser_switch_user` picks who acts. It costs no action.
- Shared per run: budget, replay pictures, log, secrets file. Per user: page, browser signals, element refs.
- A ref read in one browser is refused in another until that browser was read: the same ref names another element there.
- Every line of the navigation log names its user. The replay opens one context per user and follows the lines.
- The app signs every user in before the run. A scenario about signing in starts signed out for all, as before.
- The generated Playwright test gets `E2E_USERNAME_2` / `E2E_PASSWORD_2` and so on, one storageState per user.
- Labels are kept with the run, user names and passwords are not. One-user runs keep their prompt, tools and log unchanged.

## Out of scope (deferred-work.md)
- Several users in a Full test and in the UI autotests started by a push rule.
