# Benchmark of the testing flow

A small web shop with **30 seeded defects** and **8 traps** (correct behaviour that looks suspicious; T7 and T8 are correct statements of a ticket, traps for the Static review), three tickets and a scorer. It answers one question: how many real defects does Full tests find, and how many false alarms does it raise?

| Ticket | Feature | Phases | Seeded defects |
| --- | --- | --- | --- |
| BENCH-1 | Registration and sign-in | static, design, API, UI | R1-R8, S1-S3 |
| BENCH-2 | Search and pagination | static, design, API, UI | P1-P7, S4-S5 |
| BENCH-3 | Discount codes (change on `feature/BENCH-3-discount-codes`) | static, whitebox, design, API, UI | W1-W7, U1, S6-S7 |

Those three are the default run. A second application, `desk` (purchase requests), covers what the shop cannot:

| Ticket | Feature | Phases | What it measures |
| --- | --- | --- | --- |
| BENCH-4 | Approval by a manager and finance, four users | static, design, API, UI | 12 defects: who may act, a state after several steps, a limit in days, what another user sees (A1-A10, S8-S9); traps T9-T11 |
| BENCH-5 | List by status with a total (change on `feature/BENCH-5-status-filter`) | all five | **no defect**: the change is right and the ticket complete, so what is reported is noise; traps T12-T14 |

One run tests one application: `npm run eval -- --only BENCH-4,BENCH-5`. For BENCH-5 the summary has a line of its own, "Without a defect". Read its list before you call it noise; a defect of BENCH-4 met on the way is not counted. The gate and the baseline compare only runs of the same tickets.

- `shop/base` is branch `develop`; `shop/change` is laid over it on the feature branch. The running shop is the feature branch.
- `tickets/` are the task texts. The S-defects are in the tickets themselves (contradictions, untestable or missing rules).
- `expected.js` lists every defect, the phase that should find it and the patterns a finding must match. The traps are listed there too.
- `history.jsonl` has one line per live run: recall, false alarms, per phase, cost, time, commit.

## Run it

From the app: Full test, Accuracy panel, Run benchmark (local installs only; it asks before it spends tokens and shows the progress). The result lands in `history.jsonl` like a run from the command line.

From the command line:

```
npm run eval -- --dry              # check the setup only, no tokens
npm run eval                       # the three tickets of the shop, one after another (real agents, real tokens)
npm run eval -- --parallel         # the same, at the same time
npm run eval -- --only BENCH-2     # one ticket
npm run eval -- --repeat 3         # the same tickets 3 times: what is found every time, what only by luck
npm run eval -- --score eval/results/<stamp>   # score saved reports again (after a change of expected.js or the scorer)
npm run eval -- --phases design,ui # only the UI track (and the design it runs from): far cheaper, has its own "UI" line
```

### The UI track

Seven defects can be seen on the page (`layers` with `ui`). Two of them, R8 and U1, are of the kind the page hides:
the server refuses (409, 404) and the screen still says success. T6 is the opposite trap: a call that fails (404 on
recommendations, out of scope) while nothing on the page is wrong; reporting it is a false alarm. The score line
`UI: found/expected, false alarms` and, in the history, `uiApp` (browser signals the app recorded, FAIL lines confirmed
by the replay without the model) say whether the UI agent sees through the screen without raising noise.

The run uses its own Flawtrace instance with a temporary data folder: your sources, lessons and product knowledge are neither used nor changed. Reports of every phase are saved in `eval/results/<stamp>/` (not in git).

## Keeping it honest

`test/eval.test.js` and, for the desk, `test/eval-desk.test.js` (part of `npm test`) prove the applications. The first starts the shop and proves that every seeded defect is really there and every trap really behaves as its ticket says. It also checks that the scorer tells a good report from a shallow one. When you change the shop, a ticket or a pattern, that test must stay green.

Do not tune prompts to the exact wording of these tickets. The benchmark measures the method, so a change that helps only here is a regression.

## Can the app be left alone?

`npm run eval:trust` runs the tickets with the phases that execute something, in the mode "Compare": for each result the app writes down whether it would have confirmed it without a person (it repeated the failure itself, the evidence is in the run, the second agent agrees). The scorer knows the seeded defects, so it can say how often that was right. Each run adds a line to `trust.jsonl`; Full tests, "Who decides", shows the sum. 149 settled results without a mistake prove that at most 2 % are wrong (95 % sure). A settled result that matches no known defect counts as wrong until you have read it.

## Regression gate and nightly run

Every run appends one line to `eval/history.jsonl`. `node scripts/eval-gate.js` compares the latest line with `eval/baseline.json` and fails when recall drops by more than 5 points (`--tolerance 0.1` for 10) or there is more than one extra false alarm. With no baseline it passes. When a result is good enough to become the bar, accept it with `node scripts/eval-gate.js --accept` and commit `eval/baseline.json`. The gate compares only runs of the same tickets.

`.github/workflows/eval.yml` runs the benchmark and the gate. It runs by hand from the Actions tab, or every night once the repository variable `EVAL_NIGHTLY` is `1`. It needs the secret `ANTHROPIC_API_KEY`, and it spends tokens: the default is one ticket (BENCH-2) with a budget of $3.

The latest result is shown in Full tests, in the Accuracy panel, next to the precision from testers' decisions (defect / not a defect).
