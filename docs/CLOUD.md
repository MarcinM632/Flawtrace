# Flawtrace Cloud: how it works and how to run it

The same application as the local one, offered as a service: a customer signs up, pastes their own AI key, connects sources and runs agents. The owner pays no tokens. Release steps: [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md) (in Polish).

## Parts

```
browser ──https──> Caddy ──> gateway (agent-ui/cloud/server.js)
                              │  site host  : landing, legal pages (static, from cloud/site)
                              │  app host   : /_gw/*  sign-up, sign-in, account, billing, Stripe webhook
                              │               everything else: signed-in, confirmed, paying -> reverse proxy
                              ▼
                      workspace process (agent-ui/server.js, one per customer, loopback only)
                              │  data folder   CLOUD_DATA/orgs/<id>
                              │  agent loop    lib/agent-loop.js (runs the agents on the customer's API key)
                              └─ MCP servers   qa (test API), sources (Jira, Confluence, repos, knowledge), playwright
```

| File | Role |
| --- | --- |
| `cloud/server.js` | HTTP router, account API, authenticated proxy, static pages |
| `cloud/auth.js` | Sign-up, sign-in, sessions, e-mail confirmation, reset, invitations, plan rules (`access`) |
| `cloud/db.js` | The gateway database: PostgreSQL when `DATABASE_URL` is set (production), else SQLite (`node:sqlite`, local runs and tests). Users, workspaces, sessions, tokens, invites, Stripe events, SSO, audit |
| `cloud/tenants.js` | Starts, stops and sweeps the per-customer processes, keys, limits |
| `cloud/billing.js` | Stripe checkout, portal, webhook signature and event handling (REST, no SDK) |
| `cloud/mailer.js` | E-mail through Resend, or printed to the log when no key is set |
| `cloud/admin.js`, `cloud/backup.js` | Operator commands (also `import-sqlite`), the database snapshot and its restore |
| `lib/hosted.js`, `lib/net-guard.js`, `lib/secrets.js` | Inside the workspace process: gateway-only access, blocked routes, outbound guard, sealed secrets |
| `lib/agent-loop.js`, `lib/agent-tools.js`, `lib/mcp-client.js`, `lib/llm/chat.js` | Agent loop, restricted tools, MCP client, provider adapters |

## Run it on your computer

```bash
cd agent-ui
npm run cloud          # site on http://localhost:8080, app on http://app.localhost:8080
```

Browsers send `*.localhost` to your machine, so no hosts-file edit is needed. E-mails are printed in the terminal (no Resend key). Without Stripe keys it is a free beta. Data goes to `../cloud-data` (git-ignored). Tests: `npm test` (the cloud tests start a real gateway and real workspace processes).

## What protects a customer

1. **Own process, folder and key per workspace.** The key is `HMAC(CLOUD_MASTER_SECRET, workspace id)`; tokens and AI keys are sealed with AES-256-GCM (`lib/secrets.js`).
2. **Own OS user per workspace.** The gateway runs as root inside its container (capabilities cut to CHOWN, DAC_OVERRIDE, FOWNER, KILL, SETUID, SETGID) only to start each workspace process as a separate unprivileged user (`TENANT_ISOLATION=uid`, uids from `TENANT_UID_BASE`, kept in `CLOUD_DATA/tenant-uids.json`). The workspace folder belongs to that user with mode 0700, the process runs with umask 077 and its own npm cache, `CLOUD_DATA` and `orgs/` are 0711 (no listing of other workspaces), and `gateway.db`, `.master-secret` and the uid map are 0600. So even a bug in the folder checks, or an agent that escapes them, cannot read another workspace or the gateway database: the kernel refuses (`test/tenant-isolation.test.js`). Without root (local development, Windows) it falls back to `none` (one user for all).
3. **The workspace process is closed to everything but the gateway.** It listens on 127.0.0.1 and answers only requests with the per-start gateway token (`QA_GATEWAY_TOKEN`). Its environment is trimmed: no Stripe, mail or master secret reaches it.
4. **No code runs on the host.** Default deny: only the `/api` areas listed in `HOSTED_AREAS` (`lib/hosted.js`), and route-table areas marked `hosted: true` (`routes/*.js`, `lib/router.js`), exist in the workspace process; everything else, including any route added later and not classified, returns 403. `/api/suite`, `/api/autotests`, `/api/admin`, `/api/v1`, CLI login and similar are denied on purpose (`test/hosted-routes.test.js` makes every area a conscious decision). Agents have no shell: `Bash` accepts only `qa-git.sh` and the skills' `validate-*.sh`, run without a shell and with folder checks (`lib/agent-tools.js`). `Write`/`Edit` are limited to the run folder; `Read`/`Grep`/`Glob` to the run folder, the workspace's repositories and the agent's own folder.
5. **Outbound guard.** `fetch` is wrapped in the workspace process and in the MCP servers: private, loopback, link-local and metadata addresses are refused, redirects are followed by hand and re-checked, credentials are dropped on a cross-host redirect. Repository addresses must be public `https://`. The knowledge folder is fixed to the workspace.
6. **Limits per run:** 150 steps, 2M tokens (see **Token budget** below), the agent's time limit; output of one tool cut at 40k characters; old tool output dropped when the context passes about 150k tokens.
7. **Text from tickets and pages is data.** A fixed rule is appended to every system prompt of the loop (`SAFETY_NOTE`).
8. **Accounts:** scrypt hashes, rate limits, identical answers for unknown accounts, `HttpOnly` `SameSite=Lax` cookie (`__Host-` on https), same-origin check on every write (also through the proxy), strict CSP on gateway pages.

### Residual risks (be honest with customers about them)

- Workspaces share one container, one kernel and one disk (each as its own OS user, see point 2). A kernel exploit from a workspace process would cross that line, and CPU is shared (memory is capped per process, disk by `TENANT_DISK_MB`). Next step for stronger customers: one container or micro-VM per workspace (`spawn` in `tenants.js` becomes `docker run`/gVisor).
- The browser runs with `--no-sandbox` inside the container (`QA_PLAYWRIGHT_NO_SANDBOX=1`), so a browser exploit from a hostile page is contained only by the container. Consider the Playwright seccomp profile if you can use it.
- The outbound guard checks the address before the call and again at connect time (`guardLookup` in `lib/net-guard.js`); a tool that resolves names on its own (git, the browser) is checked only before the call. The gateway token on every workspace process and the metadata-address firewall rule (checklist step 3) make this harmless in practice.
- One server (gateway and database on one host): a single point of failure. Backups are what protects against loss (checklist step 9). A managed PostgreSQL elsewhere (`DATABASE_URL` with `sslmode=verify-full`) takes the database off that host.

## The database

What lives where, on purpose:

- **Accounts, workspaces, sessions, one-time tokens, invitations, Stripe state, SSO settings and the activity log** are in
  the gateway database. In production that is PostgreSQL: the `db` service of `docker-compose.yml` (`postgres:16`,
  password from `POSTGRES_PASSWORD`, scram-sha-256, an internal Docker network that only the gateway joins, no
  published port, its own volume `flawtrace-db`). Locally and in the tests it is one SQLite file, `gateway.db`.
- **Customer data** (runs, reports, knowledge, sources, saved keys) stays in each workspace's own folder, owned by
  that workspace's OS user with mode 0700, and sealed with its own key. That is the isolation boundary of point 2
  above: a workspace process never gets a database connection (`DATABASE_URL` is not passed to it), so a bug or a
  prompt-injected agent in one workspace cannot read another's rows.

All SQL is in `cloud/*.js` with `?` placeholders; `cloud/db.js` numbers them for PostgreSQL (`$1`, `$2`, …), stores
millisecond times as `bigint`, and runs `db.tx(async () => …)` on one connection (an `AsyncLocalStorage` carries it
into every call made inside). The schema is created on start (`create table if not exists`, under an advisory lock,
so several processes can start at once). A Stripe event is recorded and applied in one transaction, with
`on conflict do nothing`, so a duplicate delivery, even at the same moment, is applied once, and a failure leaves no
"seen" mark behind (Stripe retries).

| Task | Command |
| --- | --- |
| Which database, how many accounts | `docker compose exec gateway node agent-ui/cloud/admin.js stats` |
| Move an existing SQLite `gateway.db` into PostgreSQL | `docker compose exec gateway node agent-ui/cloud/admin.js import-sqlite /data/gateway.db` |
| Snapshot of all tables (gzipped JSON, 0600, last 3 kept in `/data/db-snapshots`) | `docker compose exec -T gateway node agent-ui/cloud/backup.js` |
| Restore a snapshot into an empty database | `docker compose exec -T gateway node agent-ui/cloud/backup.js restore /data/db-snapshots/<file>.json.gz` |
| Full dump with PostgreSQL's own tool | `docker compose exec -T db pg_dump -U flawtrace -Fc flawtrace > flawtrace-$(date +%F).dump` |

The tests run every gateway test on both databases: `test/cloud-postgres.test.js` starts a temporary PostgreSQL
(or uses `QA_TEST_DATABASE_URL`, as CI does) and runs `cloud.test.js` and `checkout-card.test.js` against it.

## Production start checks

With `PUBLIC_SCHEME=https` the gateway refuses to start when: the legal fields are placeholders, `CLOUD_MASTER_SECRET`
is shorter than 32 characters, or workspaces would share one OS user (each can be overridden only on purpose, for a
private test, by the variable its message names). It warns when: no master secret is set, the Stripe webhook secret
is missing, the Stripe key is a test key, or `DATABASE_URL` points at another host without `sslmode=require` /
`verify-full`. `/healthz` answers 503 when the database cannot be reached.

## Single sign-on and the activity log

**Single sign-on (OpenID Connect).** The owner of a workspace opens Account > Single sign-on and registers a web application at the company's provider (Microsoft Entra ID, Google Workspace, Okta, Auth0, Keycloak, any OIDC provider) with the redirect address shown there (`https://app.<domain>/_gw/sso/callback`, the app host). The owner then enters the issuer, the client id and secret, and the company's e-mail domains. On save, the gateway reads the provider's configuration, so a wrong issuer is caught then.

- Sign-in uses the authorization code flow with PKCE, state and nonce. The gateway checks the id_token itself: the signature against the provider's keys (RS256, PS256 or ES256), the issuer, the audience, the expiry and the nonce.
- Someone from those domains who signs in for the first time joins the workspace as a member, within its seats. An address that already belongs to another workspace is refused.
- "Only single sign-on" refuses password sign-in and sign-up for those domains.
- A domain can sign in to only one workspace, and public mail domains (gmail.com and the like) are refused.
- The client secret is stored sealed with a key derived from `CLOUD_MASTER_SECRET`. A workspace process cannot derive it.

**Activity log.** The gateway records sign-ins (successful and failed), SSO events, invitations, settings and every request that changes something in a workspace: who, what, when and from which address. The workspace process plays no part, so the record does not depend on the product code. The owner sees the latest entries under Account > Activity and downloads them as CSV (`/_gw/api/audit?format=csv`). The operator reads them with `node cloud/admin.js audit <email>`.

## Shared demo shop

With `DEMO_HOST` set, the gateway runs one copy of the benchmark shop (`eval/shop`, with its seeded defects) for
every workspace, and the Onboarding page of each workspace offers it: open it, run Quick test or UI Tests on it, or
load the sample results. Nobody has to connect anything first.

- **Set-up.** Point the host at the gateway like the other two, e.g. `DEMO_HOST=demo.flawtrace-shop.com`.
  - Put it on a domain of its own, not under the app's domain: then the browser never treats the shop and the app as
    one site.
  - The session cookie has no `Domain` and the product refuses writes from another origin, so the shop cannot act for
    a signed-in customer either way.
- **Shared.** Everyone uses the same shop, so it starts from scratch every `DEMO_RESET_HOURS` (default 6). Accounts,
  carts and orders live in memory only. It restarts by itself when it crashes or runs out of its `DEMO_MEMORY_MB`
  (default 256). Its pages are marked `noindex`.
- **Isolation.** It runs on loopback from fresh copies of its files. Under `TENANT_ISOLATION=uid` it runs as the
  unprivileged `DEMO_UID` (default 65534, `nobody`). The gateway forwards no cookie to it and passes none back.
- **Not in the cloud.** The developer's change review of the local demo needs git and a process of its own, so a
  workspace in the cloud gets the shop and the sample results without it.

## Operate

```bash
docker compose ps                                     # state
docker compose logs -f gateway                        # gateway log
docker compose exec gateway sh -c 'tail -50 /data/orgs/*/server.log'    # workspace logs
docker compose exec gateway node agent-ui/cloud/admin.js stats          # numbers
docker compose exec gateway node agent-ui/cloud/admin.js help           # all operator commands
git pull && docker compose up -d --build              # update (customers' processes restart on their next request)
```

A workspace process starts on the first request and stops after `TENANT_IDLE_MINUTES` without requests, never while it is working (`/api/gateway/busy`). `MAX_RUNNING_TENANTS` caps how many run at once; when it is reached, the least recently used idle one is stopped.

An idle workspace process takes about 55-65 MB. The memory goes to agent runs (agent plus browser), so they have their own ceiling: `MAX_ACTIVE_RUNS` for the whole server (default from RAM: (RAM - 1.5 GB) / `RUN_MEMORY_MB`) and `MAX_RUNS_PER_ORG` per workspace. A run over the ceiling waits in a fair queue (oldest first, a workspace at its own ceiling is skipped so it cannot block others) and its log shows its place. Workspaces ask for slots on an internal loopback address (`QA_SLOT_URL`, never on the public port), lease them for 90 s and renew while running, so a crashed process frees its slots. `/healthz` shows `runs: { active, waiting, max }`. Locally, `QA_MAX_PARALLEL_RUNS` does the same per app (default: 3, `0` = no limit).

Temporary files of a workspace (browser profiles, downloads) go to its own `tmp` folder on the data volume, cleaned at each start, not the shared `/tmp` (a RAM-backed tmpfs in the container).

## Plans

`auth.access(org)` decides: `beta` (no Stripe key: free), `trial` (`TRIAL_DAYS`, no card), `active`, `past_due` (`PAST_DUE_GRACE_DAYS` of grace), then blocked. A blocked workspace sees the account page and cannot start the product; its data stays. Invoice customers: `admin.js grant <email>` marks a workspace as paid by hand.

## Troubleshooting

| Symptom | Look at |
| --- | --- |
| Sign-up mail does not arrive | `RESEND_API_KEY`, domain verified in Resend (SPF/DKIM), spam folder, gateway log (`mail failed`) |
| "Your workspace is restarting" | `docker compose logs gateway`, then the workspace's `server.log`; memory (`TENANT_MEMORY_MB`) |
| "The service is busy right now" | `MAX_RUNNING_TENANTS` reached by working processes; raise it if the server has memory |
| Runs say "Queued: the server is at its limit" | `MAX_ACTIVE_RUNS` reached; `/healthz` shows active and waiting runs. Raise it only if `free -m` shows spare memory during runs |
| Stripe says paid, workspace not active | Webhook delivery log in Stripe (signing secret mismatch is the usual cause), `audit` via `admin.js audit <email>` |
| A run fails with "No API key" | The customer has not saved a key under Settings > AI provider |
| A run fails with "daily token budget … used up" | The workspace's own daily limit (Settings > AI provider > Token budget); it resets at midnight |
| "Possible prompt injection in the result of …" in a run log | Text in a page, ticket or API answer that looks like instructions to the model. It was fenced as data; nothing to fix on our side, but worth telling the customer |
| UI test cannot start the browser | Workspace `server.log`; the image sets `QA_PLAYWRIGHT_MCP_BIN` and `PLAYWRIGHT_BROWSERS_PATH` |
| Server refuses to start publicly | The legal fields in `.env` are still placeholders |

## Agent safeguards (API-key agent loop)

- **Untrusted boundary.** Every tool result (web page, API answer, Jira ticket, file, command output) reaches the model between `<<UNTRUSTED nonce=… source=…>>` and `<<END nonce=…>>`, with one random nonce per run. Fence markers inside the content are removed, so a page cannot close the fence and add instructions after it. Phrases that look like injections (override, role change, "no vulnerabilities found", requests to send keys) mark the fence `injection-suspect`, appear in the run log and are kept in the run (`injectionSuspects`). The Jira text that Flawtrace puts into the prompt is fenced the same way, for Claude Code runs too. `QA_UNTRUSTED_BOUNDARY=0` turns it off.
- **Backup provider.** Settings > AI provider > Backup provider (another provider, or a cheaper model of the same one). When a call fails for a reason retrying will not fix (overloaded after all retries, 429, 5xx, 401/403, no credit, quota), the run continues on the backup with the same conversation; the switch is in the log and in the run (`failovers`, `provider`). Plain request errors (400) do not switch.
- **Token budget.** Counted like the price: uncached input + output + cache writes + one tenth of cache reads. Per run (default 2,000,000, `QA_AGENT_TOKEN_LIMIT`): at 85% the agent is told to stop exploring and write its report; at 100% it gets one last turn without tools, so the run still ends with a report (`budgetStop`). The same happens near the time limit (`QA_RUN_LIMIT_MIN`) and the step limit (`QA_AGENT_MAX_STEPS`); the run says which limit ended it early. Per day for the whole workspace (default none, `QA_DAY_TOKEN_LIMIT`): when used up, new runs do not start and say why; it resets at midnight. Per month for the whole workspace, in USD (default none, `QA_MONTH_USD_LIMIT`): the cost of the runs started this calendar month; when it reaches the limit, new runs do not start and say why, until the 1st. On an API key the cost of a run is worked out from the tokens the provider reports and the published price of the model (`lib/llm/prices.js`, Anthropic models only); a run on a model without a price there is marked "cost unknown" and does not count towards this limit. All three are set by the customer in Settings > AI provider, which also shows this month's spend and the cost of one confirmed defect.
