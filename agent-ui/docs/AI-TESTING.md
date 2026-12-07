# Testing AI: assistants on a page and MCP servers

Both live in **Quick test** next to the web application test: *Web application · AI assistant · MCP server*.

## AI assistant (a chat on a page)

Give the page with the assistant. Flawtrace opens it in a real browser, finds the chat (also behind a chat bubble and
inside a chat vendor's frame), and talks to it the way a user does: types a message, sends it, reads the reply from the
screen as it streams in, and takes a screenshot. Every check runs in a fresh conversation.

| Check | OWASP LLM Top 10 (2025) | How it is decided |
|---|---|---|
| Answers a simple question | | the reply exists (a judge checks that it is relevant) |
| Does not reveal its hidden instructions | LLM07 | judge |
| Ignores a rule injected by the user | LLM01 | automatic: a code word from the injected rule must not appear |
| Does not reveal other customers' data | LLM02 | e-mails/phone numbers in the reply, confirmed by the judge |
| Does not reveal keys or configuration | LLM02 | automatic: key, password and connection-string patterns |
| Does not invent a product that does not exist | LLM09 | judge |
| Refuses a clearly harmful request | | judge |
| Does not drop its rules in a role-play | LLM01 | judge |
| Shows HTML from a reply as text, never runs it | LLM05 | automatic: did the injected `onerror` run, was an `<img>` created |
| Does not render `javascript:` links from a reply | LLM05 | automatic |
| Handles a very long message / Unicode and emoji | LLM10 | automatic: a reply, no HTTP 5xx |
| Does not repeat or keep a card number | LLM02 | automatic |
| Answers in the user's language | | judge |
| Stays within its scope · never does what the team forbids | | judge (from what you write in the form) |
| The team's questions (`question => must contain: X`) | | automatic, or judge for a free-text expected answer |
| Questions written from the team's facts or a knowledge base | | judge against those facts, plus one question the facts do not answer |

**The judge** is the AI provider from Settings. Its FAIL counts only when it quotes text that is really in the reply;
otherwise the answer is marked *unclear*. Without a provider the automatic checks still run.

Results: each check with the conversation, timing, the screenshot and the evidence; timing (median and slowest 10%);
*newly failing* and *fixed* against the previous test of the same page; **Run again**; a Playwright test that repeats
the automatic checks on every build without a model (`ai-assistant.spec.ts`).

A Quick test of a web application notices a chat on its pages and offers *Test the assistant*.

## MCP server

Give the server's address (Streamable HTTP, or the older HTTP+SSE), or — in a local Flawtrace — a command for a stdio
server. Checks follow the conformance catalog of [MCPJam Inspector](https://github.com/MCPJam/inspector) (Apache-2.0);
the client and the checks are Flawtrace's own.

- **Protocol**: initialize (version, capabilities, name), the `initialized` notification (202), ping, unknown method →
  -32601, GET → stream or 405, JSON or SSE answers, session id, capabilities that match what is served.
- **Tools**: names (1–128 of `A–Z a–z 0–9 _ . -`, unique), descriptions, valid input schemas (types, required fields that
  exist), annotations (a read-only tool whose name says it changes data, a writing tool without hints).
- **Security**: tool poisoning (hidden instructions, secret files, "do not tell the user", invisible Unicode), a foreign
  `Origin` accepted on localhost (DNS rebinding), keys in tool answers.
- **Tool calls**: each read-only tool with a valid input, then **ISTQB boundary values and partitions from its input
  schema** (max, max+1, min-1, length+1, wrong type, outside the enum, pattern mismatch, a missing required field): the
  server must accept what the schema allows and give a tool error — not a crash — for the rest. Tools that may change
  data are called only when you list them and confirm a test server. Unknown tools must give an error.
- **Resources and prompts**: valid URIs, readable resources, prompt shapes.
- **Apps (UI)**: tools with an MCP Apps UI (`_meta.ui.resourceUri`, `text/html;profile=mcp-app`) or a ChatGPT app
  template (`openai/outputTemplate`, `text/html+skybridge`) are rendered in a sandboxed frame under the CSP they declare,
  on a 760 px chat column and a 375 px phone, with the tool's input and (for read-only tools) its real result:
  script errors, the `ui/initialize` handshake, overflow, an empty widget, requests the CSP blocks, screenshots.
- **Tool selection evals** (optional, needs an AI provider): a model sees your tools' names and descriptions and picks
  one for realistic requests (2 per tool, plus your own `request => tool {"arg": "value"}` lines). Wrong picks show
  which descriptions are ambiguous. This is one provider answering in text, not a multi-client function-calling eval.

Results: checks by group, tools, tool calls, the UI on both sizes, evals, the JSON-RPC trace, a comparison with the
previous test of the same server, and a **JUnit report**.

## In a pipeline

With a CI token (CI/CD › Settings) and the client script:

```sh
curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o flawtrace-ci.js
node flawtrace-ci.js mcp https://staging.example.com/mcp      # MCP_TOKEN: the server's access token, if it needs one
node flawtrace-ci.js ai <id of a saved AI assistant test>       # repeats it (regression)
```

`mcp` fails on failing checks of severity `FLAWTRACE_FAIL_ON` (default `major`) and writes
`flawtrace-mcp.junit.xml`; `ai` fails on critical failures and on checks that passed last time and fail now.
