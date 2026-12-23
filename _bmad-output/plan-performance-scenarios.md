# Performance: scenarios and requests that write (2026-12-23)

Goal: load the environment the way people use it (sign in, search, order), not one path at a time, and leave nothing behind.

## Design
- A scenario is a list of steps (name, request, path, body). Every user goes through it again and again with a pause
  between steps. A step marked "once" runs when the user starts: the sign-in.
- Placeholders as in test data: `{{step}}` (id of the record a step made or found), `{{step.field}}` (a value of its
  answer, such as a token), `{{unique}}`, `{{n}}`, `{{now}}`, `{{today+3}}`; `{{user}}` and `{{password}}` of the
  account of the user. Accounts are kept in memory for the run only, never in a file.
- Each user has its own cookies and, when the scenario says so, its own Authorization.
- One pass before the load. A step that fails there ends the test with the answer of the server: a broken scenario is not
  worth loading.
- The time of a user goes on across the steps of the load; between two steps all open requests are waited for, so slow
  ones are not lost from the result.

## Writes
- A request that changes a record must change one the scenario made; DELETE always. Existing data stays as it is.
- Every created record goes on the list of the Test data page while the test runs, and is deleted after it, also after
  Stop or an error; first by the user who made it, the rest with the authorization of Sources. When the app ends in the
  middle, the measuring process deletes them itself; the list stays, with its Delete button.
- What the API cannot delete is said before the start and needs a yes. At most 5000 records in one test.
- A request that creates and got no answer may have left a record nobody knows: the result says how many.
- Not on an environment marked read only.

## Not now
- A run after each push; several scenarios with shares; files as test data.
