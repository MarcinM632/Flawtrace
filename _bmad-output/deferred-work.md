Open items below.

## From plan-agent-verification.md (2026-12-18)
- ACP runner with a non-Claude agent (e.g. Codex) in a folder agent: prepend the folder CLAUDE.md as the API loop now
  does (skip it for the Claude adapter, which reads it itself).
- CLI agents also see user-level skills (~/.claude/skills): try `--setting-sources project,local` on a real CLI and
  check that login and model settings still work before switching it on.
- Scorers for design, planning, analysis, implementation, completion, qamcp, pentest and autotest against the
  benchmark's seeded defects, calibrated on live reports (needs the live runs the user approves).
- Playwright smoke test per front-end tab; release-watch e2e; Azure filing e2e.
