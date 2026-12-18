# Plan: System map, part 2: nicer board, a process draft and a mock run

Request (user, 2026-12-18): make the board nicer; let the user build a mock run themselves; let them improve the
process: add new testing elements, and see on the board how a run should go through it.

## What it is, honestly

- **The draft is a design, not a change to the Full test.** It is saved per install and shown on the board beside the
  current process. Nothing in it runs an agent. The board says so where the user edits it. "Copy as proposal" turns it
  into a markdown proposal (to a ticket or a BMad plan), which is how a draft becomes a real change.
- **The mock run is a simulation of the pipeline's rules, not a run.** No model is called, nothing is spent, no times or
  costs are shown (they would be invented). It follows the same rules as `lib/pipeline.js`: BLOCKED pauses, no change
  in the code skips the whitebox, a phase not selected is skipped, no environment skips the API track, no page address
  skips the UI track, a down environment pauses, confirm closes by itself when everything passed, autotests only on
  request. Tests pin each rule.

## Design (Sally)

- Sub-tabs like Process metrics: **Flow** · **Agents and skills** · **Kinds of testing** · **In development**. The page
  stops being one long scroll.
- Flow: a canvas (faint dot grid) with numbered columns, phase bands, kind icons, a legend. A toolbar on top:
  `Current process | Your draft (n changes)`, and **Mock run**.
- Mock run panel beside the step detail: a scenario (presets: everything passes, BLOCKED at review, a defect on the API,
  no change in the code yet, environment down, old version deployed) and switches for each condition, with defaults
  from this install (environment connected or not). Run animates column by column; Step goes one tick; the log lists
  every step with its outcome; nodes show running / done / skipped / paused / failed / waiting; passed arrows darken.
  Reduced motion: no animation, the result at once.
- Draft mode: a `+` on each arrow adds a step after that column, `+ alongside` under a column adds one in parallel.
  The editor asks: name, kind (agent step, automatic check, your decision, result), who runs it (an existing agent or
  a new one), skills from the library, what it does, what it gets and hands on, a gate, whether a failure stops the
  test. Ideas: ready-made steps (accessibility check, contract test against the API spec, security quick scan,
  performance smoke, product owner sign-off). Optional base steps can be taken out of the draft. Proposed steps carry
  a "Proposed" tag; removed ones are faded. Export JSON, copy as proposal, reset.
- Monochrome as before; colour only in status dots and run states.

## Files

- `lib/system-map.js`: band per base column, verifier span by step ids, which base steps may be taken out.
- `lib/process-draft.js` (new): validate, read, write, reset, apply to the flow, proposal markdown.
- `lib/process-sim.js` (new): scenarios and `simulate(nodes, scenario)`.
- `server.js`: `GET /api/system-map` adds the draft; `PUT|DELETE /api/system-map/draft`,
  `POST /api/system-map/simulate`, `GET /api/system-map/proposal`.
- `public/js/42-system-map.js` (board), `public/js/43-system-map-draft.js` (new: draft editor and mock run),
  `public/index.html`, `public/app.css`.
- `test/process-draft.test.js`, `test/process-sim.test.js` (new), `test/system-map.test.js`.

## Review triage

Quick review by a general-purpose subagent (11 findings). Verified by running the code where marked.

Patched:
1. A bad or oversized PUT wiped the saved draft (`body()` never rejects): the route now answers 413 for too large and 400
   when the body is not a draft (no `steps` and no `off`). Same 413 on simulate.
2. Importing any JSON object (`{}`, a package.json) replaced the draft with an empty one: the client checks the shape
   and asks before replacing a draft with changes; the server refuses it too.
3. A draft step after "You confirm" that failed gave "one defect found and confirmed" while confirm had closed and
   nothing was filed: late failures now get their own outcome line. Autotests now come only from an API or UI run.
4. Steps added after the same step came out in reverse order: `apply()` keeps a per-target tail.
5. Where the mock run misstated `lib/pipeline.js`, fixed: test analysis is opt-in (switch, default off); an old version
   pauses unless the test waits for a deploy (new switch and scenario); confirm with no track run closes by itself;
   the verifier is skipped when turned off, counts the BLOCKED report, and says "before the pause" after a stop.
6. Orphaned steps (their target left the board) blocked every later save: a saved step whose target is gone is dropped
   on the next save and named (toast); the board's subtitle lists them meanwhile. A new step with a bad target is still
   refused.
7. Imported ids that had to be replaced broke steps placed by them: ids are remapped.
8. Mock-run timers: the half-tick timeout is tracked and cleared; Play and Step wait while playing; entering the tab
   clears a run left playing.
11. "Start again" now also works for a draft that only holds a note.

Dismissed: 9 (XSS: every draft string goes through `esc()`, attributes are double-quoted), 10 (no global or CSS leaks).

Deferred (see deferred-work.md): the pipeline also makes confirm wait when a track run broke or the UI run was partial,
and skips the whitebox when its agent is unavailable; the mock run knows only "defect". `spanCols` from `apply()` is
unused by the client. Stale `SM_SC.custom` entries after a step is removed (harmless).
