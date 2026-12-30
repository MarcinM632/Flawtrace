# Getting started

About 5 minutes on one page, **Get started**. At the end the agents know your product (from your app, documents, tickets and code) and you start the first test with one click. Sections 3 and later are the reference for every connection, for when you need more than that page offers.

## 1. Install

You need:

| Tool | Version | Check |
| --- | --- | --- |
| Node.js | 18 or newer | `node --version` |
| Git | any recent | `git --version` |
| Bash | Git Bash on Windows | `bash --version` |
| Claude Code | latest, signed in | `claude --version`, then run `claude` once and sign in |

## 2. Start the application

```
cd agent-ui
npm start
```

`npm start` opens http://127.0.0.1:4317 in your browser by itself, on the page **Get started**. It has four steps, top to bottom; each one says exactly what to do, and you can leave and come back at any time (the counter in the menu, for example `1/3`, shows how far you are).

| Step | What you do | Time |
| --- | --- | --- |
| 1. Connect the AI | **With a subscription:** Claude (Pro, Max, Team) through Claude Code, or ChatGPT (Plus, Pro, Team) through Codex. The page says for each whether it is installed and signed in, gives the exact install command when it is not, and **Sign in** opens the tool's own browser login. **With an API key:** paste it; Flawtrace tells from the key whether it is Anthropic (`sk-ant-…`), OpenAI (`sk-…`) or Google (`AIza…`), picks the newest general model from the provider's own list, saves it and sends a test question. **Other options** covers a local model, Gemini CLI and other agents. | 1 min |
| 2. Show us your application | Type the address of your test environment (and a test account if it needs a sign-in; the password is used only during the exploration and never saved). Flawtrace opens it in a real browser in safe mode (every write is blocked), maps pages and forms, reports what is broken and writes what it learned to the knowledge base. Runs 2–4 minutes in the background: go on to step 3. | 1 min |
| 3. Add what you already have (optional) | **Documents**: drop specifications, notes or test cases (Markdown, text, CSV, JSON, YAML, Gherkin) or paste text; they are saved to `knowledge/docs/`. **Jira** and **Confluence**: paste the address of any page you have open (an issue, a board, a Confluence page): the site and the project or space key are taken from it. Add your Atlassian e-mail and an API token; Confluence Cloud reuses the Jira token. Both are checked at once, project and space included, and an error says what to fix. **Code repository** (GitHub, GitLab, Bitbucket): the HTTPS address; for a private one also a read-only token (the page shows where to create it). The token is sent to Git as a header, never written into the address or `.git/config`. | 2 min |
| 4. Teach the agents | One click. The AI reads everything from steps 2 and 3 and writes `product/overview.md`, `glossary.md`, `business-rules.md`, `test-flows.md`, `known-defects.md` and a short briefing (`product/digest.md`) that every agent gets at the start of every run. Every statement keeps its source; what the sources do not say is left out. If step 2 is still exploring, the button waits for it. | 2 min |

Then **Start testing**: check a page through its UI, test a ticket or change end to end, check every pull request in CI/CD, or test an AI chat or MCP server. Added a source later? Click **Teach again** in step 4.

With the API alone the agents still work: they read the application model built from the specification (the resources, what each can do, which one must exist before another and the order to create test data in), work out from it what the application is for and build the test flows. Every source you add later makes them more accurate.

## 3. Connect the sources

Only step 3.1 is required to run tests. The other sources make the agents more accurate, so connect as many as you can.

### 3.1 Test environment API (required for QA MCP and Execution)

| Field | Where to find it |
| --- | --- |
| Base address | The address every API path starts with, for example `https://test.example.com/api`. |
| Authorization | The header your API expects, usually `Authorization` with the value `Bearer <token>`. Leave it empty when the test API needs no login. |
| Specification | The address of the Swagger UI page or of the OpenAPI JSON, for example `https://test.example.com/swagger-ui/index.html` or `/v3/api-docs`. Without an address, use **Upload JSON**. |

Click **Save and import endpoints**. The endpoints appear in **Tools**. Tick **Read only** if the agents may only send GET requests.

### 3.2 Jira

| Field | Where to find it |
| --- | --- |
| Address | The address of your Jira, for example `https://your-org.atlassian.net`. |
| Email | The email you use to sign in to Jira. |
| API token | Create it at https://id.atlassian.com/manage-profile/security/api-tokens, then **Create API token**. For Jira Data Center leave the email empty and paste a personal access token. |
| Projects | The project keys the team works in, for example `PRJ, SHOP`. The first key feeds the first product, the second key the second product. Releases, the bug registry and the defect charts need these keys. |

Click **Save**. The app then loads Workspace, Releases, the bug registry and the defect charts from Jira. Workspace shows the open tasks assigned to the account of the token.

**Check that the data is right.** Under **Check what the app reads**, click **Check Jira data**. The table shows, for each search the app uses:

- the number of issues Jira returns, with the JQL and an **Open in Jira** link that runs the same search in Jira, so you can compare the count with the one Jira shows;
- what the app has loaded so far, with **matches** or **differs by N** next to it.

Type a name or email in **Person** to see the open tasks of that person. Type a ticket key in **Ticket** to see the exact text the agents receive. **Load into the app now** reloads every Jira page at once instead of waiting for the next scheduled refresh.

### 3.3 Confluence

Leave every field empty when Confluence is on the same Atlassian site as Jira. Fill in **Spaces** to limit the search to the spaces that hold specifications.

### 3.4 Code repositories

Add one row per repository: a short name, the clone address or a local folder, and the branch with released code. Click **Save and sync**. Private repositories need git access on this computer, so first check that `git clone <address>` works in a terminal.

A local folder is only read. Flawtrace keeps its own copy of what is committed there and refreshes it before every run, so commit a change before you have it tested. The agents find the change of a ticket by its key (for example `ABC-123`) in the name of a branch or in a commit message.

### 3.5 Knowledge base

The folder `knowledge/` already holds the test process, performance testing and test techniques. Open `knowledge/how-we-test.md` and replace every line in angle brackets: environments, test data prefix, definition of done. The agents read this file before every run.

## 4. Check

1. Click **Test connections** on the Sources page. Every row must be green.
2. Open **Advanced → QA MCP** in the menu and run a short read-only process, for example: `List the first page of <a resource> and check that the answer is HTTP 200.`
3. The report must name the endpoint it called and the call number, for example `[c1]`.

When this works, run a real task: open **Full test** (the home page), paste a ticket key and press **Run full test**. Review, whitebox, test design and the API and UI tests run in order; you confirm the results, then autotests and documentation are written. The single agents and the seven-phase Test Flow are under **Advanced** in the menu.

## 5. More documentation

- [lab/README.md](lab/README.md) — a test lab: a real web shop with an API, a UI and bugs on purpose, plus Jira and Confluence, connected by one command, to try every feature on a living system.
- [docs/PENTEST.md](docs/PENTEST.md) — the Pentest agent and the pentest engine: engagements, approvals, evidence, report, CI, a local lab with OWASP Juice Shop.
- [docs/AGENT-SKILLS.md](docs/AGENT-SKILLS.md) — the skills of every agent, the report validators, cost and memory settings.
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — running the tests and the type check, for changes to the code.

## Problems

| Symptom | Cause and fix |
| --- | --- |
| QA MCP button is disabled | No endpoints imported or no base address. Finish step 3.1. |
| "No OpenAPI or Swagger JSON found" | Use the address of the JSON document itself, or upload the file. |
| Jira test says HTTP 401 | Wrong email or token. Tokens are tied to the account that created them. |
| "Jira has no project X" | The key in Projects is wrong, or the account of the token cannot see that project. |
| Releases or bugs are empty | Projects is empty, or the project has no unreleased version. Run **Check Jira data** to see which. |
| A count "differs" | The page was loaded before the latest change in Jira. Click **Load into the app now**. |
| Repository sync fails | `git clone` does not work from this computer. Fix git access first. |
| Agents do not start at all | Claude Code is not installed or not signed in. Run `claude` in a terminal. |

Tokens are stored only on this computer in `agent-ui/sources.json`, which git ignores.

What leaves this computer, and when, is described in [docs/DATA.md](docs/DATA.md).
