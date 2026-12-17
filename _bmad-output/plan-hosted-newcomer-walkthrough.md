# Plan: Flawtrace Cloud, first use as a new customer

Route: oneshot. Source: a walkthrough of the hosted product as a new user (sign-up → confirm → Get started → account).

## Found
1. A workspace that cannot start shows a bare unstyled line ("The workspace process stopped while starting.").
2. The gateway starts even when workspace users cannot pass through a folder above CLOUD_DATA, so every workspace fails later.
3. The setup wizard ("Other providers") offers local-only choices in the cloud: Claude Code as "Recommended" with "Not found. Install…", Codex, an ACP agent, Claude Desktop; the API-key card says "the agents still need Claude Code" (false in the cloud). /api/llm/detect is called and refused (403).
4. A key the provider refused stays saved and Get started counts step 1 as done after a reload; runs then fail at their first call. "Key refused." says nothing about what to do.
5. The account chip floats over the product's content (bottom right); the sidebar shows local-only controls (server status, restart).
6. Account page: the SSO inputs (no type attribute) are unstyled and the enforce hint wraps one word per line.
7. SSO redirect address points at the site host, where /_gw/* answers 404: sign-in through a provider could never complete.

## Changes
- cloud/server.js: notStarted() page (gateway styles, Try again, Account, contact), raw error to the log only; closedParent() check at start with isolation.
- public/js/21a-setup-ai.js, 38-getstarted.js, 21-setup.js: hosted shows only API key / OpenAI-compatible address with cloud wording; no detect call; key how-to steps; actionable hints; testFailed respected.
- lib/llm/index.js, lib/integration.js, lib/getstarted.js: last test result tied to a hash of provider, model, address and key; a refused key blocks runs with a clear note; other failures do not.
- cloud/site/app/shell.js: chip docked in the sidebar footer, local-only controls hidden.
- cloud/site/app/gw.css: inputs without a type styled; .check small in the text column.
- cloud/sso.js: redirect URI on the app host; docs/CLOUD.md updated.

## Verification
Tests: getstarted (refused key), llm (runner refusal, mark cleared), cloud-production (closed folder, not-started page), cloud (redirect_uri host). Screenshots of each screen in the walkthrough.

## Review triage (quick review, general-purpose agent)
- Fixed: notStarted treated any e.code as a customer reason (string fs codes crashed writeHead; every start failure carried 503). Now only errors marked `tell` are shown, status only from an integer HTTP code; the CI-token path uses the same page.
- Fixed: the wizard and Get started kept a stale llm view after a test (refused key ticked, or a passing test not ticked).
- Fixed: a refused primary key blocked runs even with a backup provider.
- Fixed: the test mark could land on settings saved during the test (signature now taken before), and a failed save of a passing mark recorded a failure.
- Fixed: closedParent follows the real path (symlinked parents); the status dot shows again in the cloud when the server is unreachable.
- Deferred: llm.json keeps an unsalted SHA-256 prefix of the tested key in plain text (keys are sealed). API keys are too random to brute-force from it; could be HMAC'd with the workspace key later.
