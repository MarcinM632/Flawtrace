- source_plan: `_bmad-output/plan-fulltest-absorbs-test-flow.md`
  summary: Let a CI push rule select the Test analysis phase of Full test.
  evidence: lib/push-checks.js STAGES lists static, whitebox, design, api, ui only; review of 4eeea98.
