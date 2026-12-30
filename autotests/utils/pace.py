"""The pace of the suite: what to do when the application says there were too many requests (429).

Applications limit some calls, sign-ins above all: ten a minute is common, and a suite reaches that sooner than a person.
The answer then says nothing about the behaviour a test looks at. A refused request changed nothing, so it is safe to wait
as long as the application asks and to send it again. ``conftest.py`` turns this on for every call made with ``requests``.

A test of the limit itself needs the refusal at once:

    with refusal_at_once():
        answers = [sign_in(user) for _ in range(12)]
"""
import contextlib
import functools
import time
from email.utils import parsedate_to_datetime

LONGEST_WAIT = 65  # seconds for one wait; an application that asks for more is not waited for
_state = {"at_once": False}


@contextlib.contextmanager
def refusal_at_once():
    """Inside this block an answer 429 comes back at once: only for a test of the limit itself."""
    before = _state["at_once"]
    _state["at_once"] = True
    try:
        yield
    finally:
        _state["at_once"] = before


def seconds_asked(headers, now=None):
    """How long the answer asks to wait (Retry-After, or the time when the limit starts again); None when it does not say."""
    now = time.time() if now is None else now
    for name in ("Retry-After", "RateLimit-Reset", "X-RateLimit-Reset", "X-Rate-Limit-Reset"):
        value = str(headers.get(name) or "").strip()
        if not value:
            continue
        try:
            number = float(value)
            if number > 1e12:
                number /= 1000
            return max(0, number - now if number > 1e9 else number)
        except ValueError:
            pass
        try:
            return max(0, parsedate_to_datetime(value).timestamp() - now)
        except (TypeError, ValueError):
            continue
    return None


def wait_out_the_limit():
    """Every call made with ``requests`` waits when it is refused for its pace, twice at most."""
    try:
        import requests
    except ImportError:
        return
    send = requests.Session.send
    if getattr(send, "waits", False):
        return

    @functools.wraps(send)
    def patient_send(session, request, **kwargs):
        response = send(session, request, **kwargs)
        for attempt in (1, 2):
            if response.status_code != 429 or _state["at_once"]:
                break
            if not isinstance(request.body, (bytes, str, type(None))):
                break  # a stream was read by the first call and cannot be sent again
            asked = seconds_asked(response.headers)
            seconds = 10 * attempt if asked is None else asked + 1
            if seconds > LONGEST_WAIT:
                break
            time.sleep(seconds)
            response = send(session, request, **kwargs)
        return response

    patient_send.waits = True
    requests.Session.send = patient_send
