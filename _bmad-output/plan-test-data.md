# Test data: prepare it before the tests, delete it after them

Status: done (2026-12-22)

## Goal
A tester prepares the records a test needs with one click and deletes them with one click, without a model and without
writing a script. What the QA MCP agent created and did not delete is found and can be deleted too.

## Design
- A data set is a list of requests of the imported specification: name, method, path, how many times, JSON body.
  Placeholders link them: `{{customers}}` (id of a record made by an earlier step, in turn), `{{unique}}`, `{{n}}`,
  `{{today+3}}`, `{{now}}`.
- The set is drafted from the specification: chosen resources, what they need first, required fields with valid values,
  references filled with the ids of the records made before (`lib/test-data-plan.js`, on top of `lib/app-model.js`).
  The tester sees and edits every request before it is sent.
- Every created record is written to disk at once, with the path that deletes it. Cleaning goes in reverse order, tries
  what failed a second time, reads each record afterwards and says what stayed and why.
- A set that fails half way is undone at once.
- Leftovers of QA MCP runs come from the call log: created with an answer 2xx, not deleted, not seen before in a list.

## Safety
- Only records in the list are ever deleted, only at the address where they were made.
- A step that is not a creation must address a record of the same set, so a set never changes someone else's data.
- An id from an answer goes into a path only encoded, and never when it is made of dots (`..` would address the list).
- Read-only environments are refused; the environment lock is held; limits: 20 steps, 100 per step, 300 in all.

## Use of the data
- QA MCP and UI runs are told which records are ready. Performance suggests paths with their real ids.

## Not now
- Preparing and cleaning by itself around a Full test, undoing changes of existing records, data over SQL, leftovers of
  UI tests and autotests (their requests are not logged).
