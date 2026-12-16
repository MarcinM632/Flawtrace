# Where your data goes

A short answer for security reviews and procurement. Every point names the code that enforces it.

## Local install (the default)

- **It runs on your machine.** The server listens on `127.0.0.1` unless you set `QA_HOST` (`lib/config.js`).
  Other web pages cannot use it through your browser: every API request is checked by its Origin and Host
  (`lib/local-guard.js`).
- **Everything it keeps stays in folders you choose:**
  - runs, test results and settings are in `QA_DATA_DIR`, next to the code by default;
  - product knowledge is in the knowledge folder (`knowledge/` by default, set under Sources).
  The knowledge folder is plain Markdown and JSON. You can read it, edit it and keep it in your own repository.
- **No telemetry.** The app sends no usage data, analytics or crash reports anywhere.
- **Secrets.** Tokens and API keys are saved in the data folder. They are encrypted with AES-256-GCM when
  `QA_MASTER_KEY` is set, and kept as plain files otherwise (`lib/secrets.js`). Exported pentest reports mask
  `Authorization`, cookies and tokens (`lib/pentest-findings.js`).
- **Agents run with your rights.** An agent run through Claude Code or another coding agent works in the app's
  folders with the tools that agent allows, so treat the machine as you would a developer's.

## What leaves the machine, and only when you ask for it

| To | What | When |
|---|---|---|
| **The AI provider you chose** (Settings → AI provider) | The ticket text, excerpts of your sources (Jira, Confluence, repository files, API specification), the code diff under review, and the requests and responses of the test calls the agent makes | Each run you start, and each push check you switch on |
| **Your Jira / Confluence / repository hosts** | Reads with your token; writes only when you press a button (file a bug, publish a page, comment on a pull request) | On your action |
| **Your test environment** | The test calls themselves | During API, UI and pentest runs, only to the environment connected under Sources |
| **TestRail, Xray, Zephyr Scale, Azure DevOps, Linear, Slack, Teams** | Test results, a bug, a notification | Only when configured under Sources, and only on your action or on the rule you set |
| **Your e-mail server** (Settings → Notifications) | The notice that a Full test needs you or is done: its title, one line and a link | When that kind of notification is on and addresses are set; TLS with a checked certificate, without TLS only to this machine |
| **osv.dev** | Names and versions of your dependencies, not your code | During a dependency scan |

Which AI provider sees your data is up to you (`lib/llm/providers.js`):
- **Claude Code** with your own login, or **your own coding agent** over ACP (Claude Code, Codex, Gemini CLI);
- **Anthropic, OpenAI or Google Gemini APIs** with your key;
- **any OpenAI-compatible endpoint**, including a model you host yourself. With a self-hosted model nothing leaves
  your network.

The provider's own terms decide what it keeps. API providers generally do not train on API traffic; check your
contract.

## What the model sees, and what it does not

- It sees only what a run gives it: the documents listed above, cut to the run's limits (Onboarding → *How much to
  read*; *Scan only* shows the count first and costs nothing).
- Test logins you type for a UI run are kept in memory for that run only, not written to disk (`lib/pipeline.js`).
- The test agents reach only the environment connected under Sources. Outbound calls to private and internal
  addresses are refused in the hosted version (`lib/net-guard.js`).

## Flawtrace Cloud (hosted)

- **One process, folder, OS user and encryption key per workspace.** Secrets are sealed with AES-256-GCM; the key is
  derived per workspace, so one leaked key opens one workspace only. Details and the remaining limits are in
  [CLOUD.md](CLOUD.md).
- **Switched off in the cloud:**
  - anything that runs code on the host or reaches private networks (the cloud offers one shared demo shop instead
    of a local one);
  - the integrations that push to other tools.
  The full list is in `lib/hosted.js` (`HOSTED_DENIED_AREAS`).
- **Sign-in.** Email and password, or single sign-on (OIDC) that the owner can make the only way in. Every change
  made in a workspace is in the owner's activity log, exportable as CSV.

## The short version

Run it locally with a self-hosted model and no product data leaves your network. Use a cloud AI provider and only the
texts of the runs you start go to it. Nothing goes anywhere else unless you press the button.
