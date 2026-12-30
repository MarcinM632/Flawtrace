"""Session-wide setup: make the repo importable, wait out the pace limit of the application, keep evidence of UI failures,
and print the scenario when a test fails."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))

from utils.pace import wait_out_the_limit  # noqa: E402  (the line above makes it importable)


def pytest_configure(config):
    """With pytest-playwright installed, a failing UI test keeps a trace and a screenshot in test-results/.

    Set here instead of in pytest.ini: an option of a plugin that is not installed stops pytest before it collects
    anything, and the API tests need no browser. Options given on the command line win.
    """
    wait_out_the_limit()
    option = config.option
    if not hasattr(option, "tracing"):
        return
    if option.tracing in (None, "off"):
        option.tracing = "retain-on-failure"
    if getattr(option, "screenshot", None) in (None, "off"):
        option.screenshot = "only-on-failure"
    if getattr(option, "output", None) in (None, "test-results"):
        option.output = "test-results"


@pytest.hookimpl(tryfirst=True, hookwrapper=True)
def pytest_runtest_makereport(item, call):
    """Attach the BDD scenario to a failure, so the report explains itself without the source."""
    outcome = yield
    report = outcome.get_result()
    scenario = getattr(item, "scenario", None)
    if report.when == "call" and report.failed and scenario:
        report.sections.append(("Scenario", scenario))
