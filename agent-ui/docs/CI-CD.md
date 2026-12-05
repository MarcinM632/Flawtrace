# CI/CD: shift left with Flawtrace

## 1. Change review on every pull/merge request

The white-box tester reads **only what the pull request adds** (plus 12 lines of context) and reports, on those lines,
what does not work or is a risk: wrong conditions and boundaries, null handling, missing await, injection, missing
authorization, removed checks, broken contracts, risky branches without a test. Small input, so a review takes seconds.

Every finding the model proposes is checked against the diff before anyone sees it:
- the file must be in the change and the line must be an added line;
- the quoted code must really be on that line (a wrong line number is moved to the line where the quote is);
- a finding about removed code (a deleted check) is anchored where it was removed;
- anything else is dropped and listed as "dropped suggestions".

Next to the model, without it: secrets on added lines, and known vulnerabilities (OSV) in dependency versions the change
adds. Low-confidence findings are shown but never fail the check.

### Setup (about two minutes)
1. Flawtrace › **CI/CD** › *Create a CI token*. It is shown once; only its hash is kept.
2. Copy the pipeline file (GitHub Actions or GitLab CI) from the same page into your repository.
3. Add the token as the secret `FLAWTRACE_TOKEN` (GitHub: *Settings › Secrets and variables › Actions*;
   GitLab: *Settings › CI/CD › Variables*, masked). For an MR comment on GitLab also add `GITLAB_TOKEN`
   (project access token, `api` scope).
4. Open a pull request.

Results: annotations on the changed lines and one PR comment updated on each push (GitHub); the Code Quality widget and
an MR comment (GitLab); `flawtrace-review.md` as an artifact; the review in Flawtrace › CI/CD.

`FLAWTRACE_FAIL_ON` = `critical` (default) | `major` | `minor` | `never`. If Flawtrace cannot be reached the job warns and
passes, unless `FLAWTRACE_STRICT=1`. Pull requests from forks get no secrets, so they are skipped.

A local install must be reachable from the CI runner: set `QA_PUBLIC_URL` (e.g. a tunnel). In Flawtrace Cloud the
address is set for you; the gateway routes a CI token to its own workspace only, and the token opens `/api/ci/*` only.

## 2. Tests into the repository

CI/CD › *Tests in your repository*: provider, repository, folder (default `tests/flawtrace`), target branch and a token
with write access (stored encrypted, never written to the repo). "Send to repository" (on an autotest run, a Quick test,
or "all saved tests") creates a new branch `flawtrace/<name>-<time>` with one commit and opens a PR/MR. Nothing on an
existing branch is changed; the team reviews the tests like any other change.

## API
- `POST /api/ci/review` (Bearer CI token) `{ diff, files?, title?, description?, failOn?, blobUrl? }` → `{ id, status }`
- `GET /api/ci/review/:id` → status, `result`, `markdown`, `annotations`, `codequality`
- `GET /api/ci/script` → the CI client (`lib/flawtrace-ci.js`, no dependencies, Node 18+ and git)
