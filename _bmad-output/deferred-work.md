- source_plan: `_bmad-output/plan-fulltest-absorbs-test-flow.md`
  summary: Let a CI push rule select the Test analysis phase of Full test.
  evidence: lib/push-checks.js STAGES lists static, whitebox, design, api, ui only; review of 4eeea98.

- (hosted walkthrough, 2026-12-17) `lib/llm/index.js` lastTest.sig is an unsalted SHA-256 prefix over provider, model, address and key, stored unsealed in llm.json. Low risk (random keys), but an HMAC with the workspace secret would be cleaner.

- source_plan: `_bmad-output/plan-system-map-designer.md`
  summary: Mock run (lib/process-sim.js) knows only "defect" for a track; the pipeline also makes confirm wait when a track run broke (failed or cancelled) or the UI run was partial, and skips the whitebox when its agent is unavailable. Add those switches.
  evidence: lib/pipeline.js confirm auto-close condition (around line 541); review of the System map designer.

- source_plan: `_bmad-output/plan-system-map-designer.md`
  summary: `apply()` in lib/process-draft.js returns `spanCols` for the verifier, but the client recomputes the span itself. Use it or drop it.
  evidence: public/js/42-system-map.js smRenderFlow span; review of the System map designer.

- source_plan: `_bmad-output/plan-draft-steps-run.md`
  summary: Retrying a failed phase or draft step replaces its stage, so the cost of the failed run leaves the budget count. Carry the earlier cost into the new stage.
  evidence: lib/pipeline.js act('retry'); review of the runnable draft steps.

- source_plan: `_bmad-output/plan-draft-steps-run.md`
  summary: Draft steps are not in the cost estimate shown before a Full test starts, and a step placed "alongside" a base phase runs after it (only the execute slot runs side by side). Add them to the estimate; consider real parallel slots.
  evidence: public/js/24-fulltest.js estimate; lib/pipeline.js runSteps.
