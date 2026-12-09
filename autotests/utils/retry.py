"""Waiting for state that lands asynchronously, never for hiding a defect.

Some state lands a moment after the call that causes it: a position appears after the order is accepted, a group change
propagates on the next refresh. Two tools for that, both with a limit:

- ``wait_until(condition, timeout, interval, message)``: polls a condition and returns its value as soon as it is truthy.
  It ends the moment the state is there, so it is faster than any fixed sleep and never shorter than needed.
- ``retry_on_failure(retries, delay)``: wraps a ``verify_*`` helper so it looks again instead of failing on the first look.

Neither is a flaky-test plaster. If a test needs a retry to pass at all, the retry is hiding a bug and belongs in the bug
registry instead. A fixed ``time.sleep`` in a test is rejected by the app before the test runs.
"""
import functools
import time


def wait_until(condition, timeout=10, interval=0.25, message="the expected state did not appear"):
    """Call ``condition()`` until it returns a truthy value and return that value.

    Raises AssertionError with ``message`` and the last value seen after ``timeout`` seconds. An exception raised by the
    condition is not swallowed: a broken call fails the test at once instead of being retried until the time is up.
    """
    deadline = time.monotonic() + timeout
    while True:
        value = condition()
        if value:
            return value
        if time.monotonic() >= deadline:
            raise AssertionError(f"{message} (waited {timeout} s, last value: {value!r})")
        time.sleep(interval)


def retry_on_failure(retries=3, delay=2):
    def decorator(func):
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            last = None
            for attempt in range(1, retries + 1):
                try:
                    return func(*args, **kwargs)
                except AssertionError as error:
                    last = error
                    if attempt < retries:
                        time.sleep(delay)
            raise AssertionError(f"Still failing after {retries} attempts: {last}") from last
        return wrapper
    return decorator
