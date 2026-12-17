# Plan: System map tab

Request (user, 2026-12-17): a separate tab, designed with the UX designer agent (Sally), that shows the agents, their
skills, the structure of testing and the whole flow of how a task is tested, so that it shows how development and
testing really work in the current state of the app.

## Design direction (Sally, ux-quick)

- Fits the existing design system: monochrome tokens from `tokens.css`, black as the only accent, colour only for
  meaning (status dots). Panels, chips and pills that already exist. No hero numbers, no gradients, no glow.
- Reads top to bottom as four questions a newcomer asks:
  1. **How is one task tested?** A flow diagram of the Full test pipeline, left to right in columns:
     Sources and knowledge (step 0) → Environment check → Static review → Whitebox → Test analysis → Test design →
     Execution (API track and UI track side by side) → Verifier → You confirm → After the test (bug registry and Jira,
     autotests, documentation, lessons). Gates are written on the connectors ("BLOCKED stops here",
     "only when the change is in the code", "you confirm"). Every node is a button; the detail panel under the diagram
     says what it does, what it gets, what it hands on, which agent runs it, its skills and its last run.
  2. **Who does the work?** Agents grouped by role (review, design, execution, Test Flow, automation, quality control),
     each with its status, where its instructions live and its skills as chips. A foundation strip under them shows
     what every agent shares: the business-sense gate, the ISTQB library, the knowledge base per service.
  3. **What kinds of testing does this cover?** A plain table: testing type, who does it, what proves it, what it
     becomes (static, whitebox, blackbox design, API, UI, security, regression automation, report verification).
  4. **Where does it sit in development?** The loop around the test: ticket in Jira → change in the repository → CI/CD
     checks on push and pull request → Full test → bug registry → risk and process metrics → release monitoring, each
     with whether it is connected in this install.
- A one-line summary under the page title in plain text (agents ready, skills, sources connected), not stat tiles.
- States: loading (one muted line), error (the message, with Retry), an agent that cannot run (grey dot and the reason
  in words), a source not connected ("not connected" and a link to Sources), no runs yet ("no runs yet").
- Keyboard: every node and agent is a button; the detail panel is a live region. Works in light and dark themes and
  narrows to one column on small screens (the flow scrolls sideways).

## Truth, not a drawing

Everything is read from the code and this install at request time, by `lib/system-map.js` behind
`GET /api/system-map`: agents from `lib/agents.js` with availability; skills from each agent's own
`.claude/skills/*/SKILL.md` plus the shared group for its mode; the shared foundation from `agents/_shared`; the
last run of each agent from the run store; sources from `sources.status()`; the verifier from `verifier.enabled()`.
The flow's phases are declared in `lib/system-map.js`, and a test fails when `pipeline.STAGE_KEYS` gains a phase the
map does not show, so the map cannot fall behind the pipeline silently.

## Files

- `lib/system-map.js` (new), `server.js` (route), `lib/pipeline.js` (export `STAGE_KEYS`), `lib/hosted.js` (area).
- `public/js/42-system-map.js` (new), `public/index.html` (nav button, view), `public/js/01-core.js` (view, title),
  `public/app.css` (`.smap-*`).
- `test/system-map.test.js` (new).

## Review triage

Quick review by a separate agent (general-purpose), all fixed:
1. Bug: QA MCP was shown with `procedure-execution`, which only Execution gets. The map now filters each mode's shared
   skills by the same name lists the prompt builders use (`lib/prompts.js`, `lib/uitest.js`); test added.
2. "You confirm" said it always waits; it closes by itself when everything passed. Reworded.
3. The environment check read as not ready without an API environment, but it also checks the page address of a UI test;
   it now reflects `QA_FT_ENV_CHECK` only.
4. The Full test count included the sample case; it no longer does.
5. Not new: an agent's reason can hold an absolute path (`agentReason`); `/api/agents` and `/api/structure` already show
   it. Left as is.

No XSS (every value goes through `esc()`), no global name or CSS collisions (`smap-` prefix, after renaming away from
an existing `.sm-flow` and `#smDetail`).
