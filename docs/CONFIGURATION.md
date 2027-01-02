# Configuration reference

Settings of the app process (`agent-ui/server.js`) read from the environment. Every one has a working default, so a
local install needs none of them. The hosted deployment (gateway, billing, mail) is configured in `.env.example` and
`docs/CLOUD.md`. This page lists the rest.

## Paths and agents

| Variable | Default | What it does |
|---|---|---|
| `QA_AGENTS_ROOT` | `agents/` of the repository | Folder with the agent folders (`claudeAgent*`, `_shared`). |
| `QA_AUTOTEST_REPO` | `autotests/` of the repository | Repository the Autotests agent writes to and the regression suite runs from. |
| `QA_SOURCES_FILE` | `DATA_DIR/sources.json` | File with the connected sources (Jira, Confluence, repositories, test environment). |
| `QA_CLAUDE_CMD` | `claude` on the PATH | Script that starts the Claude CLI, when it is not on the PATH. |
| `QA_LLM` | `claude-cli` (hosted: `anthropic`) | AI provider used when none is chosen in Settings: `claude-cli`, `acp`, `anthropic`, `openai`, `gemini`, `openai-compatible`. |
| `QA_LLM_MODEL` | the provider's default | Model used when none is chosen in Settings. |
| `JIRA_BUG_MODEL` | the main model | Model for turning Jira bugs into registry entries. |
| `QA_ORG_ID` | `local` | Workspace id written to records (set by the gateway when hosted). |
| `QA_UMASK` | process default | File mode mask for data files, e.g. `077`. |

## Run limits

| Variable | Default | What it does |
|---|---|---|
| `QA_MAX_PARALLEL_RUNS` | 3 | Agent runs at the same time on this machine; the rest wait in a queue and the run's log shows its place. Each run with a browser takes about 0.5–1 GB. Raise it on a large machine, `0` = no limit. Hosted, the gateway's own limits apply instead. |
| `QA_RUN_LIMIT_MIN` | per agent: Test design 60, Pentest 60, Static/Planning/Analysis 50, Implementation 40, QA MCP/Execution 30, Autotests/UI Tests 20, Completion 15 | Hard time limit of one run, in minutes, for every agent at once. Near it the agent is told to finish, so the run still ends with a report on what it checked. A final answer that is being written at the limit is finished, and a run on Claude Code or on an API key that reaches the limit without a report is asked for it once. This takes a few minutes more, about half of the limit with a slow local model. |
| `QA_AGENT_MAX_STEPS` | 150 | Turns of one run of the built-in agent loop (API providers). Near the limit the agent is told to finish and report. |
| `QA_VERIFIER_LIMIT_MIN` | 15 | Time limit of the finding verifier. |
| `MCP_TOOL_TIMEOUT` | 30 min | Time limit of one MCP tool call. |
| `QA_SLOT_POLL_MS` | 3000 | How often a waiting run asks for a slot (hosted). |
| `QA_ENV_LOCK` | on | `0` lets two API runs work on the same test environment at once. |

## UI Tests

| Variable | Default | What it does |
|---|---|---|
| `QA_UI_MAX_STEPS` | 80 | Browser actions of one UI run. |
| `QA_UI_MAX_READS` | 2 × steps | Page reads of one UI run. |
| `QA_UI_MAX_SHOTS` | see `lib/ui-budget.js` | Screenshots of one UI run. |
| `QA_UI_SPLIT` | on | `0` sends a long design to one UI agent (cut at 8000 characters) instead of splitting it into parts. |
| `QA_UI_SPLIT_CHARS`, `QA_UI_SPLIT_ITEMS` | 3000, 14 | A design longer than this is split. |
| `QA_UI_MAX_PARTS` | 4 | Most parts a design is split into. |
| `QA_UI_MAP_PAGES`, `QA_UI_MAP_TTL_MIN` | 15, 1440 | Pages in the site map made before a run, and how long it is reused. |
| `QA_UI_MEMORY` | on | `0` turns off the locators remembered from earlier runs. |
| `QA_UI_VERIFY` | on | `0` turns off the second model that checks each UI finding against the scenario before the tester sees it. |
| `QA_UI_REPLAY` | 60 | Screenshots taken after each action for the replay of a run, outside the agent's budget (`0` = none). |
| `QA_UI_TEST_MIN` | 10 | Time limit of a generated Playwright test run. |
| `QA_UI_MUTANTS` | 12 | Mutants per UI mutation check. |
| `UITEST_BROWSERS`, `UITEST_DEVICE` | Chromium, desktop | Browsers and devices of generated UI tests. |
| `QA_BROWSER_ARGS` | none | Extra Chromium arguments, space separated. |

## Autotests and the regression suite

| Variable | Default | What it does |
|---|---|---|
| `QA_PYTEST_MIN` | 15 | Time limit of a pytest run. |
| `QA_API_MUTANTS` | 20 | Mutants per API mutation check. |
| `QA_AUTOTEST_SLOW_S` | 20 | A test slower than this is reported as slow. |
| `QA_SUITE_RERUN` | on | `0` turns off the rerun of failed tests that tells flaky from failing. |
| `QA_AUTOTEST_PACE_S` | 61 | Seconds before a test that the application refused for the pace of the run (HTTP 429) runs again, twice at most. |

### Tests of a known defect

New tests are saved after they pass twice on the environment. Tests that fail in the same way twice because of a possible
defect can be saved too, with **Save as tests of a known defect** on the run: they prove the fix later. Their failing tests
go to quarantine first. A quarantined test still runs and its result is shown, but its failure does not turn a push red.
Once such a test passes, the Suite runner, Suite health and the check of a push say so. Release it from quarantine then:
until you do, its failure counts for nothing.

## Background refresh

| Variable | Default | What it does |
|---|---|---|
| `JIRA_SYNC_MINUTES` | 60 | Bug registry sync with Jira. |
| `JIRA_COMMENTS_HOURS` | 12 | Refresh of Jira comments. |
| `TEST_RELEASE_HOURS` | 24 | Refresh of the release under test. |
| `WORKSPACE_SYNC_MINUTES` | 15 | Pull of the connected repositories. |
| `QA_JIRA_VIA_CLAUDE` | off | `1` reads Jira through the Atlassian connector of Claude Code on this machine when Jira is not connected under Sources. Off by default: each read is a paid model call, and without the connector it brings nothing back. Never in the cloud. |
| `QA_REPO_REFRESH` | on | `0` turns off the fetch of the connected repositories right before an agent reads code (at most once in 2 minutes). Private repositories are fetched only there, with their token. |
| `RELEASE_WATCH_MINUTES` | 60 | Release monitoring checks. |
| `COVERAGE_WATCH_MINUTES` | 30 | Coverage monitoring checks. |
| `DEFECT_LIFECYCLE_HOURS` | 24 | Refresh of the defect lifecycle figures. |

## Notification e-mail

E-mail needs no variable. In Flawtrace Cloud, the gateway sends it, so the workspace holds no mail key. On your own machine or server, set your company's SMTP server under Settings → Notifications → E-mail server:
- **Security.** Choose STARTTLS (587) or TLS (465), and the certificate is always checked. "None" is allowed only for a server on localhost.
- **Fields.** Give the host, the sender, and a user name and password if the server needs a sign-in.
- **Password.** It is sealed like the other secrets (`QA_MASTER_KEY`). It is sent only to the host it was saved for.

The form is not offered when `QA_HOSTED=1` or `QA_SLOT_URL` is set.

## Network and access

| Variable | Default | What it does |
|---|---|---|
| `QA_ALLOWED_HOSTS` | the bind address | Extra host names the app answers on (comma separated), when it is behind a proxy. |
| `QA_APP_URL` | `QA_PUBLIC_URL`, else `http://localhost:PORT` | Address used in links the app sends out. |
| `QA_API_KEY` | a key generated into `DATA_DIR` | Key of the integration API (`/api/v1`). |
| `QA_GUARD_ALLOW_LOOPBACK` | off | Tests only: `1` lets the address checks accept `127.0.0.1`. Never set it in a deployment. |
| `QA_GUARD_TEST_PUBLIC` | none | Public hosts agents may test (comma separated). |
| `QA_DEMO_URL` | none | Shared demo shop used by the sample data. |
| `QA_OSV` | on | `0` turns off the dependency vulnerability lookup of repository scans. |

## Sources from the environment

These win over the values saved on the Sources page, so a hosted deployment can keep tokens out of the data folder.

| Variable | What it sets |
|---|---|
| `JIRA_URL`, `JIRA_EMAIL`, `JIRA_TOKEN` | Jira. |
| `CONFLUENCE_URL` | Confluence (it uses the Jira login unless its own is saved). |
| `API_BASE_URL`, `API_AUTH_VALUE` | The test environment API. |
| `GIT_PROVIDER`, `GIT_URL`, `GIT_TOKEN` | The Git account: `github` or `gitlab`, the server for Enterprise or self-hosted (empty for github.com and gitlab.com), and a read-only token. Its token is used for every repository on that server that has no token of its own. |
