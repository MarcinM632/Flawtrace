# Performance

**Advanced › Performance** answers three questions about the API in Sources, without a model and at no cost:

1. How fast does it answer?
2. Up to how many users at once does it keep to the goal?
3. Is it slower than last time?

## A test

Give the paths to load (one per line, real values instead of `{id}`), the highest number of users and the goal: 95 % of
answers within X ms, at most Y % of errors. The test goes up in steps, for 50 users: 1, 5, 10, 25, 50, the same time on
each. A user sends the next request when the answer to the last one has come. A short warm-up is not counted.

The result names the highest step that kept to the goal, and shows for each step the requests per second, the time within
which 50, 95 and 99 % of the answers came, and the errors by kind. Below it: the same per path, slowest first.

A second test with the same address, paths, users and time is compared with the last finished one. A step counts as slower
only when its 95 % time grew by more than 20 % and by more than 20 ms, and both tests had at least 40 good answers in it.

## Limits

- GET requests only, to the address in Sources, with its authorization header. At most 100 users, 60 s per step, 20 paths.
- It stops by itself when almost every request fails (no connection or HTTP 5xx).
- It holds the environment while it runs: agents and autotests wait, and it does not start while one of them works.
- The load comes from this computer, in a process of its own. When the computer was too busy to measure well, the result
  says so. The way to the server is part of every time, so compare tests made from the same place.
- Use a test environment you are allowed to load. The page does not exist in Flawtrace Cloud.
