# autotests

Our own pytest suite against the backend under test. Tests are written from the **Autotests**
tab in the QA Manager UI: you describe a case in plain words and the agent writes the tests.
A finished agent run can also be turned into tests with its *Create autotests* button: the
flow of calls is split into several small tests.

New tests are written to a **staging copy** of this repo, run against the environment (and sent back
to the agent to fix when they fail), and only a test run that passed twice in a row can be saved
here with the **Save to repo** button. Nothing reaches this directory without that click, and nothing
is ever committed or pushed.

This repo is self-contained: thin tests, a BDD scenario, logic in named helpers below the test.
It starts as scaffolding (`conftest.py`, `pytest.ini`, `utils/retry.py`, `utils/scenario.py`,
`utils/imports.py`) and the conventions below; the tests and the HTTP client (`utils/http.py`) of your
system are added by the Autotests tab. A test reads the address of the test environment from `BASE_URL`
(`API_BASE_URL` is the same address); the app sets both to the API address from Sources when it runs the tests.
Never write the address into a test. When Sources has an authorization header for the API, the client reads it from
`API_AUTH_HEADER` (its name) and `API_AUTH_VALUE` and sends it only to `BASE_URL`; the app removes the value from what
the tests print.

## Running

```powershell
pytest                      # everything
pytest -m SMOKE             # the short environment check
pytest -m INTEGRATION       # ISTQB integration level: backend-only, two or more services
pytest -m SYSTEM            # ISTQB system level: the complete integrated system, through the real UI
```

Every test carries exactly one ISTQB level marker — `SMOKE`, `INTEGRATION` or `SYSTEM` — alongside its
own area markers (registered in `pytest.ini`). The **Autotests** tab in the QA Manager UI groups by
this level (Smoke / System / Suite runner).

## Layout

```
conftest.py          session setup; prints the scenario on failure
pytest.ini           registered markers
utils/
  imports.py         the wildcard import every test starts with
  retry.py           wait_until and retry_on_failure, for state that lands asynchronously
  pace.py            waits when the application answers 429 (too many requests), see "The pace of the suite"
  scenario.py        add_scenario_to_report
  pages/             page objects for UI tests (selectors live here, never in a test)
tests/               the tests, in a folder per area (created by the Autotests tab)
```

## How a test is written

```python
from utils.imports import *
from utils.methods.order_utils import get_order


@pytest.mark.parametrize("order_id", [1001])
def test_order_is_returned_for_an_existing_id(request, order_id):
    scenario = f"""GIVEN order {order_id} exists
        WHEN it is read through the backend
        THEN the response is that order with a numeric total"""
    add_scenario_to_report(request, scenario)

    order = get_order(order_id)

    verify_order_matches_id(order, order_id)


def verify_order_matches_id(order, order_id):
    assert str(order["id"]) == str(order_id), \
        f"Order {order['id']} was returned, expected {order_id}"
```

## Keep it simple

A test should be readable by someone who has never opened the code.

- **One test checks one thing.** A long flow becomes several small, independent tests; each prepares
  its own state. The same step repeated with different values is one test with `parametrize`.
- **The name says what is tested**, as a short English sentence (about nine words at most):
  `test_discount_code_lowers_the_order_total`, not `test_flow_3` or `test_create_order_200`.
  No endpoint names, abbreviations or numbers in it. The file is named the same way: `test_<what>.py`.
- **The scenario is three or four short lines** of `GIVEN / WHEN / THEN`, one plain sentence each, as if
  told to a colleague. No endpoint paths, field names or internal units.
- **Failure messages explain the problem in words**: "Cart holds 5 items, expected 1 item".
- **Folders are services/areas**, one short lowercase word, e.g. `orders`, `accounts`, `products`.
  Use an existing folder when one fits.

Rules the agent follows, and reviewers should hold it to:

- The test body is scenario, action calls and verify calls — nothing else. No inline HTTP calls,
  no inline asserts beyond a trivial one, no nested calls passed as arguments.
- Helpers live below the test, named `get_*` / `create_*` / `verify_*`.
- No magic values in the body: they come from `@pytest.mark.parametrize`, where a reader sees them.
- A shared helper goes in `utils/methods/`; one only this file needs stays in the file.
- `GIVEN` names the environment and the exact values; `WHEN` every step; `THEN` the expected result.

Checked by the app before a new test runs (a failure goes back to the agent, not to the environment):

- **No fixed waits.** No `time.sleep` or `page.wait_for_timeout`: wait for the state with
  `wait_until(lambda: ..., timeout=..., message="...")` from `utils.retry` (it returns as soon as the state is there) or
  `expect(...)` in a UI test.
- **A test can fail.** No `skip`/`xfail`, no `except` that swallows an assertion; clean-up goes into a fixture with `yield`
  or `try/finally`. Every test has at least one check (`assert`, `verify_*` or `expect`).
- **Scenario and level.** Every test calls `add_scenario_to_report` and carries exactly one level marker.
- **Thin tests.** No HTTP call in the body of a test.

Notes, shown to the tester but not blocking: an endpoint the QA MCP run behind the test never called, a selector in a UI
test, a name with *flow/case/step* or a number, a test longer than about 30 lines, more than six new tests, and the tests
slower than 20 s in the last run.

## The pace of the suite

Applications limit some calls, sign-ins above all (ten a minute is common), and answer 429 to the rest. That says nothing
about the behaviour a test looks at, so a call made with `requests` waits as long as the application asks, 65 s at most,
and is sent again (`utils/pace.py`, turned on in `conftest.py`). It costs time: a login that many tests share belongs in a
fixture with `scope="session"`. A test of the limit itself makes its calls inside `with refusal_at_once():` from
`utils.pace` and gets the 429.

## UI tests

UI tests drive a web app in a browser with Playwright (`pytest-playwright`). They are ordinary
pytest tests in this repo, run by the same runner, markers and verification loop; `-m UI` / `-m "not UI"` picks them.

- **Hybrid by default.** The browser does the step being tested; the backend supplies the
  expected values and does setup and cleanup. A UI test asserts that the screen agrees with the backend, so it catches
  what an API test cannot: wrong mapping, filters, dialogs, exports, disabled buttons.
- **Selectors live in page objects** in `utils/pages/`, never in tests. They use what a user sees (roles, labels, text).
- **Login once per run** through the real form; every test gets a fresh browser context from that session.
- **A failure keeps a trace and a screenshot** in `test-results/`: `playwright show-trace test-results/<test>/trace.zip`.
- **Write safely.** A test that creates something gives it a unique, clearly-marked name, makes it harmless
  (no notifications, patterns that match nothing) and deletes it in a fixture's teardown. Page-wide switches
  are never touched.

```powershell
pytest -m UI --headed --slowmo 300   # watch them run
```
