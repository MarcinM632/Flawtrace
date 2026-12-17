- source_plan: `_bmad-output/plan-fulltest-absorbs-test-flow.md`
  summary: Let a CI push rule select the Test analysis phase of Full test.
  evidence: lib/push-checks.js STAGES lists static, whitebox, design, api, ui only; review of 4eeea98.

- (hosted walkthrough, 2026-12-17) `lib/llm/index.js` lastTest.sig is an unsalted SHA-256 prefix over provider, model, address and key, stored unsealed in llm.json. Low risk (random keys), but an HMAC with the workspace secret would be cleaner.
