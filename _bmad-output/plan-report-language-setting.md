---
title: 'Workspace setting: the language agents write their reports in'
type: feature
ticket: ''
created: '2026-12-16'
status: in-progress
baseline_revision: '9e4a60393ce8269e128f5f9d4ad483ae3074417f'
route: oneshot
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Every agent prompt tells the model to write its report in English. A team that reads its tickets in another language cannot get its reports in that language. The critical review (point 3) asked for the agent's answer language to be a workspace setting.

**Approach:** Store a `reportLanguage` in the AI settings (`llm.json`), English by default, chosen from a short fixed list. When it is not English, append one directive to the end of every agent's system prompt. The directive says: write the prose in that language; keep every heading, label, status word, verdict line and fixed keyword exactly as the template gives them, because the app parses them; keep quotations in the language of the source; keep code, identifiers and test names in English. Show a "Report language" select in Settings > AI provider. Success signal: with Polish chosen, the system-prompt file of a new run ends with the Polish directive; with English, nothing is added.

</frozen-after-approval>

## Implementation Notes

Oneshot: about 60 lines in `lib/llm/index.js` (setting, validation, `languageDirective()`), `lib/run-agent.js` (`sysFor` appends it), `public/js/23-settings.js` (select), and one test. The directive goes at the end of the system prompt so the constant start of the prompt still hits the cache.

## Verification

**Commands:**
- `node --test --import ./test/hermetic.js test/report-language.test.js` -- expected: pass
- typecheck (see project notes) -- expected: no output
- `npm test` -- expected: no new failures
