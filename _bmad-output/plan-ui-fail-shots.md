# Plan: UI Tests screenshots only where they matter (2026-12-18)

The user asked: a UI run should keep screenshots of failures, not of everything, and spend as few tokens as possible on them.

## What is there now (checked in the code)

- Agent screenshots (`browser_take_screenshot`): the image goes to the model (tokens). Capped at 6 a run by `lib/ui-budget.js`; the prompt allows them for looks and for FAIL evidence. Files land in `runs/work/<id>/shots/` and are never shown or kept anywhere else.
- Replay screenshots: the proxy (`mcp/ui-budget-proxy.js`) takes one after every successful action, up to 60, outside the model (0 tokens). Copied after the run to `<data>/replays/<id>/` (40 runs kept); the originals in `runs/work/<id>/shots/` are never removed.

## Changes

1. **FAIL evidence without tokens.** A screenshot whose filename is `fail-<n>.jpeg` is evidence for the tester: the proxy saves it in the output folder and answers with a text ("Saved as fail-1.jpeg, not shown to you") instead of the image. It does not use the 6 screenshots for looks; its own cap is 10 a run (`MAX_FAIL_SHOTS`). The prompt and the `ui-evidence` skill tell the agent to take one per FAIL whose cause is on the page and to name it in the FAIL line.
2. **Keep only what explains a failure.** After the run `<data>/replays/<id>/` keeps the `fail-*` files and, of the replay shots, the one before each action that failed and the last one, when the run did not pass. A passed run keeps no replay pictures (its steps stay, as text). `QA_UI_REPLAY_KEEP=all` keeps every replay shot as before. The live view during a run is unchanged.
3. **Disk.** `runs/work/<id>/shots/` is removed once the run is persisted; `pruneWork` removes it from older finished runs too.
4. **Shown where the failure is.** The run report lists the failure screenshots with the FAIL line that names them; a UI item on the Full test confirmation list shows its screenshots; a confirmed UI defect copies them to `<data>/defect-shots/<defect id>/` (so the replay prune does not take them) and the Bug registry shows them.

Routes: `/api/runs/:id/replay/(replay|fail)-<n>.jpeg`; `/api/defects/:id/shots/fail-<n>.jpeg`.

Tests: ui-budget (fail shots not counted, own cap), proxy unit where testable, ui-replay persist (keep rules, work shots removed), findings/pipeline item shots, defects copy.

## Review triage

Quick review by a general-purpose subagent: no image leak, no path traversal, nothing deleted that is still needed, passed/failed read right, no XSS, hosted allowlist fine.

| # | Finding | Decision |
|---|---|---|
| 1 | Split UI runs: the joined report names fail-1 of several parts, the joined run had no screenshots | Patched: `lib/ui-split.js` merge numbers the parts' failure screenshots on and rewrites the names; the joined run copies them to its own replay folder; test added |
| 2 | A failure screenshot still used a page read and could end the budget | Patched: it uses no read; refused only when the budget is already used up; test added |
| 3 | `fail-01.jpeg` or `fail-1.png` in the report did not match the saved `fail-1.jpeg` | Patched: the report names are normalised the same way as the proxy does; test added |
| 4 | Pictures are kept only before a failed action; most FAILs are failed checks | Kept: the agent's failure screenshot is the picture of a failed check; the last picture of the run is kept too |
| 5 | `defect-shots/<id>` is never removed | Kept: defects are never deleted today; when a delete comes, it removes the folder |
