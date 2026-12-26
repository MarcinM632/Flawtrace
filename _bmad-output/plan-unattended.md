# Working without a person (2026-12-26)

Goal: the app settles what is certain by itself and calls a person only for the rest. A run with gaps never looks passed.

1. Decision (`lib/autopilot.js`): `confirmed` needs all of: the app itself repeated the failure without a model, the evidence
   comes from the run, the agent calls it a product defect, the second agent ran and did not doubt it. Anything else is
   `doubtful` and waits for a person. The app never decides "not a defect" by itself.
   Modes: off, compare (the person decides, the app writes down what it would have said), on (confirmed ones become defects
   and are filed). Settings in DATA_DIR/autopilot.json.
2. Gaps: what was planned and not checked (skipped, failed, partial, no call made, went on without the environment or the
   login) is listed; the outcome of such a test is "incomplete", never "passed".
3. Trust: decisions a person judged; exact upper bound (95 %) of the share of wrong ones; proven at 2 % or less, which
   takes 149 judged decisions without a mistake. The benchmark with the real model adds its own count (`npm run eval:trust`).
4. Other applications: `npm run apps` runs Quick test on real open-source applications and compares with a floor.
5. Unattended: retries after a failure, sign-ins given again after a restart, a daily run, filing that never doubles an
   issue, and a long run with the app killed again and again (`npm run soak`).
6. Pentest engine: waits for its turn instead of dropping requests; a run with dropped checks ends "incomplete".
