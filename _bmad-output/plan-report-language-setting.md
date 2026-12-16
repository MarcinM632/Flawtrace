---
title: 'Workspace setting: the language agents write their reports in'
type: feature
ticket: ''
created: '2026-12-16'
status: built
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

## Review Triage Log

Quick review, 6 findings: 3 medium, 2 low, 1 rejected.
- medium, patched: the task text still says "the whole output in English" and comes after the system prompt. The directive now also closes the task text (`launch` in `lib/run-agent.js`), and the test checks it.
- medium, patched: the parsers and audits (severity values, "No critical cases", UI tags, technique titles) know only English and legacy Polish. The list is cut to English and Polish.
- low, patched: `Object.prototype` keys and non-strings passed validation. The check is now an own-property check on a string, and the test covers it.
- low, patched: the settings hint said labels stay English, but some markers are Polish layout words. The hint is reworded.
- low, patched: the test missed the task text and the prototype keys. Both are added.
- rejected (low): `00-lang.js english()` turns line-start labels such as "Dowód:" into English in Polish prose. The directive keeps labels as the English template gives them, so only fixed label words change. That is the intended policy, and a sentence that begins with exactly such a word and a colon is rare.
