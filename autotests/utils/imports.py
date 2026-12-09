"""The one wildcard import every test file starts with.

A test's first line being `from utils.imports import *` keeps the top of every file identical and
short, so what a reader scans is the markers and the scenario, not twelve import lines. Only
things used by almost every test belong here; anything narrower is imported by name.
"""
import os
import time

import pytest

from utils.scenario import add_scenario_to_report
from utils.retry import retry_on_failure, wait_until

__all__ = [
    "pytest",
    "time",
    "add_scenario_to_report",
    "retry_on_failure",
    "wait_until",
    "unique_id",
]


def unique_id():
    """A stamp for names and comments that must not collide between runs, also two started in the same millisecond.

    Milliseconds first (so names sort by time and a person can tell when a leftover was made), then 4 random hex digits.
    """
    return f"{int(time.time() * 1000)}{os.urandom(2).hex()}"
