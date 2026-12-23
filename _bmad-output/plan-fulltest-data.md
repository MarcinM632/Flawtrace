# Full test with prepared data

Goal: a Full test creates a chosen data set before its execution and deletes it when the test ends.

- Choice: a select in the options of the form, only when data sets exist and API or UI is picked. Kept in the browser.
- Before the execution, after the environment check: the set is created. Failure pauses the test (retry, continue without, stop). A busy environment is waited for.
- The records belong to one test: other runs are not told about them.
- Deleted when the test is over (confirmed, stopped), not after the tracks: the tester checks the failures while the records exist. A restart of the app does not lose the clean-up. What stays is listed on Test data.
- A confirmed defect keeps the set. Its retest creates the data again, carries the new ids and dates into the recorded calls and browser actions, and deletes it.
- A retest that asks for a record that no longer exists is inconclusive, not "fixed".
- An accepted UI run on prepared data is no baseline: its records are gone.

Status: done. Tests: test/fulltest-data.test.js.
