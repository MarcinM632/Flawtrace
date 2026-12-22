# CI/CD: shift left with Flawtrace

## Setup in one place: one wizard, one file, one secret

CI/CD › **+ Add a repository**:
1. **Repository** (`owner/name`) and the branches.
2. **What to check**: the change review, the agents, your saved autotests and **Test your AI** (the MCP servers,
   AI assistants and MCP prompt tests you already ran in Flawtrace; an MCP access token, if any, is stored encrypted).
3. **Connect** (Pipeline file, the default): *Create token* → save it as `FLAWTRACE_TOKEN` → *Copy the file* → push.

That file (`.github/workflows/flawtrace-review.yml` or a `.gitlab-ci.yml` job) does everything: the review of pull
requests, the checks of each push, and an `ai-tests` job after each push to the default branch, every night and by hand,
which runs what you chose in step 2 (`node flawtrace-ci.js ai-tests`). What runs is chosen in Flawtrace, so adding or
removing a test needs no change to the file. Nothing chosen: the job says so and passes. The Webhook alternative adds
nothing to the repository, but the AI tests do not run that way.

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

### What the review reads
- the diff with 12 lines of context;
- the **code around each change**: the enclosing function and a few lines after it, from the new version of the file;
- the **definitions of the functions the added lines call** (found with `git grep` in the checkout, with their doc
  comment), so it can check what they return, throw or expect instead of guessing — "can this be null?", "seconds or
  milliseconds?", "is this async?". Unclear names (more than four definitions) are left out. `FLAWTRACE_CONTEXT=0` turns
  this off;
- a change that only **removes** lines (a deleted check) is reviewed too.

### `.flawtrace.yml` in the repository root (optional)
```yaml
fail_on: major                 # stricter than FLAWTRACE_FAIL_ON only; it never loosens it
ignore: [docs/**, "*.generated.ts"]   # committed secrets are reported even here
critical_paths:                # here a major finding fails too
  - src/payments/**
skip_categories: [performance]
instructions: |                # house rules the reviewer follows
  Services return Result objects and never throw.
```
The file is read from the **base** of the change (the target branch, or the commit before a push), never from the change
itself, so a pull request cannot switch off its own check. A change to `.flawtrace.yml` applies once it is merged. To stop
failing builds, set `FLAWTRACE_FAIL_ON: never` in the pipeline (or "fail on" in the push rule).

When the model gives no usable answer for part of the change (an error, a timeout, the daily AI budget used up), the
verdict is **incomplete**, never pass: the job shows a warning, and fails when `FLAWTRACE_STRICT=1`. A push check counts it
as "needs a look".

### Teaching it what is not a bug
Every finding in Flawtrace › CI/CD › Activity › Change reviews has three buttons: **Real problem**, **Not a bug**,
**Accept the risk**. The last two stop that finding from being raised again on that repository (it is matched by file,
kind and the code itself, so it survives the line moving). The comment says how many were not repeated. The marks also
give the review's precision as your team sees it.

### A test for a finding
*Write a test for this* on a finding: the model writes one test that fails today because of exactly this problem and
passes once it is fixed, in the repository's own framework and folder (the CI client sends the names of the existing
test files and the test libraries in use; `.flawtrace.yml` can name them: `test_framework: pytest`, `test_dir: tests/unit`).
JavaScript and Python tests are syntax-checked; the test is not run by Flawtrace. Copy it, or *Send as a PR into
<branch>*: a pull request into the change's own branch, so the fix and its test land together (needs section 3 set up
for the same repository). A finding marked *Real problem* can be added to the Bug registry (the form is filled in).

### Other CI systems
CI/CD › Settings › *Other CI systems*: a Jenkins stage, `bitbucket-pipelines.yml` and `azure-pipelines.yml` with the same
client. There the findings are in the job log and in `flawtrace-review.md` (comments on lines need GitHub or GitLab).

### How accurate is it
`node bench/change-bench.js --live --compare` runs 13 small pull requests (10 seeded bugs, 3 of which need code outside the
diff, and 3 clean changes) through the AI provider set in Flawtrace, with and without the context, and reports recall on
the right line, precision, false alarms on clean changes and how many would wrongly block a merge. Without `--live` it
scores hand-written reference answers: that checks the harness and the verification, not a model.

### Setup (about two minutes)
1. Flawtrace › **CI/CD** › *Add a repository* (or *Connect* on its card) › *Pipeline file* › *Create token*. It is shown once; only its hash is kept. All tokens: *Settings › CI tokens*.
2. Copy the pipeline file (GitHub Actions or GitLab CI) from the same page into your repository.
3. Add the token as the secret `FLAWTRACE_TOKEN` (GitHub: *Settings › Secrets and variables › Actions*;
   GitLab: *Settings › CI/CD › Variables*, masked). For an MR comment on GitLab also add `GITLAB_TOKEN`
   (project access token, `api` scope).
4. Open a pull request.

Results:
- **comments on the changed lines** (GitHub: one pull request review; GitLab: one discussion per finding, needs
  `GITLAB_TOKEN`). A finding is commented once: later pushes do not repeat it. At most 20 per push
  (`FLAWTRACE_INLINE_MAX`), `FLAWTRACE_INLINE=0` turns them off;
- one summary comment updated on each push, annotations (GitHub shows up to 10 per kind in a job), the Code Quality
  widget (GitLab), `flawtrace-review.md` as an artifact, and the review in Flawtrace › CI/CD (each comment links to it).

When the pull request names a ticket (`SHOP-123` in the title, branch or description) and Jira is connected in Sources,
the review also checks the code against the ticket's description.

### AI use
Change reviews count towards the workspace's daily token budget (Settings › AI provider). CI/CD › Settings › *AI use of
change reviews*: another (cheaper) model of the same provider for reviews, the most tokens one review may use (the rest of
a very large change is left to the automatic checks and listed as not reviewed), and a daily limit for reviews. Past a
limit a review still runs the automatic checks and says on the pull request that the model did not run.

`FLAWTRACE_FAIL_ON` = `critical` (default) | `major` | `minor` | `never`. If Flawtrace cannot be reached the job warns and
passes, unless `FLAWTRACE_STRICT=1`. Pull requests from forks get no secrets, so they are skipped.

A local install must be reachable from the CI runner: set `QA_PUBLIC_URL` (e.g. a tunnel). In Flawtrace Cloud the
address is set for you; the gateway routes a CI token to its own workspace only, and the token opens `/api/ci/*` only.

## 2. Agents on every push

CI/CD › *Add a repository*: a wizard in three steps (repository → what to check → connect). Each repository is one **rule**; its card shows what runs and the last push. A rule says which pushes (provider, repository `owner/name`, branch patterns such as
`main, release/*, feature/**, !wip/*`) start which checks:

| Check | What it does on the push | Time |
|---|---|---|
| Quick change review | the review of section 1 on the pushed diff; can fail the pipeline | seconds |
| API changes | the pushed OpenAPI / Swagger files (JSON, YAML) against the version before the push; no AI, see below | seconds |
| Static review | requirements of the tickets named in the commit messages vs the code | minutes |
| Whitebox | exactly the pushed commits (`before..after`), their callers and risks | minutes |
| Test design, API tests, UI tests | as in Full tests (API on the environment from Sources, UI on the page address of the rule) | minutes |

**API changes** needs no AI and no budget: it compares the two versions of every specification the push changed and lists
what breaks the callers: a removed operation or answer field, a changed type, a new required field or parameter, a value
no longer accepted, a stricter limit, a sign-in where there was none. New optional things are listed apart and break
nothing. A change in a shared schema is one line with the operations it reaches. The rule *reports* the breaking changes
(the default), *fails the check* on them, or does not look. The repository must be connected in Sources. A file that cannot
be read is never counted as passed when the rule fails on breaks. References to other files are not followed; the push says
so. The same comparison runs in Tools › Rescan for the specifications of Sources.

A rule also runs the **saved autotests** (the tests already accepted into `autotests/`) on every push it matches:

| Autotests | What runs | Where |
|---|---|---|
| API autotests | the Python suite in `autotests/tests`: all files, or the files ticked in the rule | the API address of Sources with its authorization header (`BASE_URL`, `API_AUTH_HEADER`, `API_AUTH_VALUE`); same lock and guards as Test suite › Run |
| UI autotests | the Playwright project `autotests/ts-playwright` | the page address of the rule (`BASE_URL`), with the rule's login |

Autotests test the **deployed** app. A webhook arrives before the deploy, so a rule can wait N minutes (*Wait for the
deploy*). The pipeline file does not wait: put its job after your deploy (GitHub `needs:`, GitLab a later stage). When the
environment is busy (another run holds it), the autotests wait their turn (up to an hour). A failed autotest marks the
commit as failed; an autotest that could not run marks it as error.

*Run only the API tests the change can affect* (test impact): the files of the push are matched against the folders and
names of the saved test files (`tests/orders/test_order_items.py` is about orders and items). A test whose name says
nothing (`test_smoke.py`) always runs; a broad change (build files, lock files, CI) or an unknown change runs them all.
When no test is affected, the API autotests are marked "not needed" and do not fail the commit.

*Tell the team* (step 3 of the wizard): an https incoming-webhook address of your team chat gets a message after a push
(only on a failure, or after every push). The body is JSON with a readable `text` and the fields `verdict`, `repo`,
`branch`, `commit`, `summary`, `link`. The address is stored encrypted; *Send a test* checks it.

*The pipeline job waits for*: the quick review only (default), the review and the autotests, or everything (agents too).
The job then prints each failed test and fails with them (`FLAWTRACE_WAIT_MIN`, default 90; the generated file sets 110
and a 2 h job timeout).

So one repository can have its own agents and its own autotests: add a rule per repository (`owner/name`), each with its
branches, checks and autotests. A push starts only the rules of its repository.

The agents run as one Full test of the push (budget per push in the rule; the case shows up in Full tests). Whitebox and
Static read the code from the repository **connected in Sources** (found by its address, or chosen in the rule); Flawtrace
fetches it and prepares the exact range with `qa-git.sh prepare <repo> <KEY> <WORK_DIR> <before>..<after>`. For a new
branch the range starts where it forked from the default branch.

Before the API and UI tracks start, the Full test checks the environment (seconds, no model): the page answers, the test
user signs in, the API key under Sources is accepted on a read endpoint, and the pushed commit is the one deployed. The
version is read from a version header (`X-App-Version`, `X-Commit`, `X-Build`, …), a JSON field (`commit`, `version`,
Spring's `git.commit.id`) under `/version`, `/api/version`, `/version.json`, `/build-info.json`, `/actuator/info` or
`/health`, or a `<meta name="version|commit|build" …>` tag. While another commit is reported, the check repeats every 30 s
until the deploy lands (up to 15 minutes; `waitDeployMin` in the rule), so the agents never test the old build. An
application that reports no version is not held up: the check says the commit could not be confirmed and goes on. A
failure (environment down, 5xx, sign-in or key refused, the deploy never landed) pauses the case with *Check again*, *Run
anyway* and *Stop*; the pipeline job sees it as "waits for a decision". `QA_FT_ENV_CHECK=0` switches the check off. A Full
test started by hand can name the expected version (a commit or a version) under *Options*.

**Confirmed defects: filing and retest after the fix.** Each result the tester confirms as a defect becomes a record
(`DATA_DIR/defects.json`) with what is needed to show the failure again, copied at that moment: for the API the calls of
the run in order up to the failing one, with the answers the environment gave; for the UI the recorded browser actions
and the texts the page showed as evidence (only texts the replay check found on the page; a quote of the report may be
the *expected* text). *File in Jira* creates a Bug in the project of the tested ticket (else the first project under
Sources) with steps, the failing request and answer or the page texts, label `flawtrace`, linked to the tested ticket
(*Relates*). Needs Jira with a token under Sources.

*Retest* replays the steps without a model: API calls over HTTP against the current address and key from Sources (a
read-only environment does not replay writing calls), browser actions in a fresh browser. The verdict:
- **still reproduces** — the failing call gives the same status and content (ids and times ignored) / the page shows the
  same evidence again;
- **no longer reproduces** — the replay went all the way and the failing answer or evidence is gone (verify the expected
  result before closing; the retest proves the faulty behaviour is gone, not that the new one is right);
- **inconclusive** — the replay stopped early, or a setup call answered differently than in the run.

The result is commented on the Jira issue; statuses are never changed by Flawtrace. A retest also starts by itself when
the issue moves to a done status (*Done*, *Resolved*, *Fixed*, *Ready for QA*…; polled every 5 minutes,
`QA_DEFECT_POLL_MIN`), and when a push names the issue key in a commit message: it waits until that commit is deployed
(the environment check above, up to 15 minutes), then retests. `QA_DEFECT_RETEST=0` switches the automatic retests off.
A UI retest that needs to sign in uses the login of the Full test while the server runs; it is never written to disk.

How a push reaches Flawtrace — one of the two:
- **Webhook** (nothing in the repository): GitHub *Settings › Webhooks* with the GitHub address and the secret from the
  page (content type `application/json`, push events); GitLab *Settings › Webhooks* with the GitLab address, the secret as
  *Secret token*, *Push events*. GitHub requests are checked by their HMAC signature, GitLab ones by the token.
- **The pipeline file** of section 1 with *Also on push*: it posts the push and its diff to `/api/ci/push`, waits for the
  quick review only (and fails on it as set), and leaves the agents to report on the commit.

Result: the commit status **Flawtrace** (pending → success / failure / error) when the rule has a token for statuses
(GitHub: fine-grained token with *Commit statuses: write*; GitLab: project token with `api`; the token of section 3 is used
when it is for the same repository), and the list *Recent pushes* with links to the review and the Full test.
"failure" = the quick review failed, or (unless switched off) the agents found problems; "error" = a check broke or a Full
test waits for a decision (budget, BLOCKED).

A second push to a branch whose agents still work waits; a newer push replaces the waiting one. A webhook retry of the
same commit starts nothing. Commits that all say `[skip flawtrace]` are not checked. *Run now* starts a rule on the newest
commit of a branch of the connected repository, to try it without pushing.

## 3. Tests into the repository

CI/CD › *Settings › Send generated tests to a repository*: provider, repository, folder (default `tests/flawtrace`), target branch and a token
with write access (stored encrypted, never written to the repo). "Send to repository" (on an autotest run, a Quick test,
or "all saved tests") creates a new branch `flawtrace/<name>-<time>` with one commit and opens a PR/MR. Nothing on an
existing branch is changed; the team reviews the tests like any other change.
With *Add a pipeline that runs them* (on by default) the same pull request adds `.github/workflows/flawtrace-tests.yml`
(GitHub) or `<folder>/flawtrace-tests.gitlab-ci.yml` to include (GitLab, so the team's `.gitlab-ci.yml` is not touched):
pytest for the API suite, Playwright for the UI project, against the `BASE_URL` secret.

It is built to pass on the first run, and a test proves it by running the generated file (`test/tests-pipeline-run.test.js`:
a clean Python environment, the exact commands of the GitHub and the GitLab file, the secrets mapped as CI maps them):
- tests sent from one run carry what they need: `pytest.ini` (markers and options), `conftest.py` and `__init__.py` on the
  way to each test, `utils/` and `requirements.txt`;
- it installs `requirements.txt`, or without one pytest and, when `pytest.ini` or the tests use it, `pytest-playwright` and
  its browser; the UI project gets only the browsers its `playwright.config` names;
- every environment variable the tests read (`os.environ`, `os.getenv`, `process.env`) is passed from a secret of the same
  name, and the header lists them: setup is `BASE_URL` plus that list, nothing to guess;
- without `BASE_URL` the job stops at once with one message saying where to add it.

## 4. AI tests in the pipeline (MCP server, AI assistant, MCP prompts)

The simplest way is step 2 of the repository wizard (above): the repository's one file runs them. The per-test file
below is for a repository that should run only that one test.

A finished MCP server test, AI assistant test or MCP prompt test has **Run it in your pipeline**: a complete file for
GitHub Actions or GitLab CI, *Copy the file*, *Create a token*, push. It runs after every push to the default branch,
every night and by hand, and fails the job when the test fails. It sets `FLAWTRACE_STRICT=1`: a job whose only purpose is
the test fails when the test could not run (no token, Flawtrace unreachable) instead of passing quietly. One file per
tested server or saved test, so two never overwrite each other. `test/ai-pipeline-run.test.js` runs the generated files
against a good and a broken MCP server.

Generated files use Node 22 (Node 20 is no longer supported on GitHub's runners) and Python 3.12.

## API
- `POST /api/ci/review` (Bearer CI token) `{ diff, files?, title?, description?, failOn?, blobUrl? }` → `{ id, status }`
- `GET /api/ci/review/:id` → status, `result`, `markdown`, `annotations`, `codequality`
- `POST /api/ci/ai-tests` (Bearer CI token) `{ provider, repo }` → starts the AI tests chosen for the repository: `{ tests: [{ kind, target, id } | { error }] }`
- `POST /api/ci/push` (Bearer CI token) `{ provider, repo, branch, before, after, commits, diff? }` → the push and what it started
- `POST /api/ci/hook/<workspace>/github|gitlab` → webhooks (signature / secret token, no CI token)
- `GET /api/ci/script` → the CI client (`lib/flawtrace-ci.js`, no dependencies, Node 18+ and git)
- `GET /api/cicd/ai-workflow?provider=github|gitlab&kind=mcp|ai|mcp-prompts&target=<url or id>` (app session) → `{ path, text, secrets }`
