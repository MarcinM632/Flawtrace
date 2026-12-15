# Process metrics

Metrics > **Process metrics** measures the test process itself: how effective, efficient and predictable it is. The set
follows two ISTQB syllabi:

- **ITP**: Expert Level, *Improving the Test Process* (2011), section 4.4, *Analysis using measures, metrics and indicators*.
- **TM**: Advanced Level, *Test Manager* (2012). Section 2.6 covers test metrics, 4.2.2 invalid reports and 4.4 process
  capability from defect attributes.

Every value is computed on request from data Flawtrace already records. No number is typed in or estimated. A metric
without enough data shows the reason instead of a value. Each value is compared with the period of the same length
before it, and the arrow is green when the change is an improvement.

Code: `agent-ui/lib/process-metrics.js`. API: `GET /api/process-metrics?days=90` (`days=0` means all time).
Tests: `agent-ui/test/process-metrics.test.js`.

## Data used

| Data | What it gives |
|---|---|
| Runs | Agent, ticket, start and end time, cost, the report audit, autotest verification, mutation checks |
| Full tests | Stage times and costs, Static review findings, whitebox findings, the tester's decision on each result (defect / not a defect), autotests written, environment checks, budget |
| Bug registry | Defects with service, severity, ticket and source. A source of `jira:…` means the entry was imported from Jira |
| Confirmed defects | Retests with their verdict and what started them (by hand, Jira done status, a deployed commit) |
| Test suite history | Tests selected per run and the result of each test |
| Jira defect lifecycle | Created and resolved date of every Bug issue |

## Metrics

### Test effectiveness (ITP 4.4.2)

| Metric | Formula | Ref |
|---|---|---|
| Defect detection percentage (DDP) | defects Flawtrace found on the tested tickets ÷ (those + Jira defects reported on the same tickets after they were tested) | ITP 4.4.2.1 |
| Defects reported after testing, per tested ticket | later Jira defects ÷ tested tickets (the syllabus divides by KLOC, which Flawtrace does not know) | ITP 4.4.2.2 |
| False alarms among reported results | results the tester judged "not a defect" ÷ all judged results | TM 4.2.2 |
| Reports with unresolved audit issues | reports that still failed the audit after the correction turn ÷ audited reports | TM 2.6 |
| Mutation score of the autotests | injected faults caught ÷ faults reached | ITP 4.4.2 |

### Test efficiency and cost (ITP 4.4.3)

| Metric | Formula | Ref |
|---|---|---|
| Static to dynamic testing cost | cost of Static review and whitebox runs ÷ cost of API, UI, Pentest and Autotests runs | ITP 4.4.3.2 |
| Defects found before execution | review and whitebox findings ÷ all findings of the confirmed Full tests | ITP 4.4.3.3 |
| Cost per finding | cost of the confirmed Full tests ÷ their findings | ITP 4.4.3.5 |
| Tested tasks turned into regression tests | confirmed Full tests with autotests ÷ confirmed Full tests with an executed layer | TM 2.6 |
| Autotests green without a fix | autotest runs that passed twice with no fix round ÷ verified autotest runs | ITP 4.4.3.7 |

### Lead time (ITP 4.4.4)

| Metric | Formula | Ref |
|---|---|---|
| Full test lead time | median time from the start of a Full test to the tester's confirmation, with the median time of each stage | ITP 4.4.4 |
| Defect resolution time (MTTR) | median days from creating a Jira bug to resolving it | ITP 4.4.6.1 |
| Time to a verified fix | median days from confirming a defect to the first retest that no longer reproduces it | ITP 4.4.4 |

### Predictability (ITP 4.4.5)

| Metric | Formula | Ref |
|---|---|---|
| Run time estimate error | median \|actual − estimate\| ÷ estimate. The estimate is the median of the earlier runs of the same agent | ITP 4.4.5.1 |
| Cost estimate error | the same for cost | ITP 4.4.5.2 |
| Full test budget slip | mean (cost − budget) ÷ budget | ITP 4.4.5.2 |
| Planned tests not executed | (tests selected − tests with a result) ÷ tests selected, Test suite runs | ITP 4.4.5.3 |

### Product quality and test status (ITP 4.4.6, TM 2.6)

| Metric | Formula | Ref |
|---|---|---|
| Test suite pass rate | passed ÷ all results, with the split by outcome | TM 2.6 |
| Unstable tests | tests whose outcome changed between runs ÷ tests run at least twice | TM 2.6 |
| Test environment ready on the first check | Full tests whose environment check passed at once ÷ Full tests that checked it | TM 2.6 |
| Fixes that did not fix | retests started by a fix that still reproduce ÷ such retests with a verdict | TM 2.6 |
| Defects closed per defect opened | Jira bugs resolved ÷ Jira bugs created | TM 2.6 |
| Defects in the top 20% of services | defects of the most affected fifth of the services ÷ all defects (Pareto) | ITP 4.2.4, TM 4.4 |

## Not measurable from this data

| Metric | Ref | What it needs |
|---|---|---|
| Relative test effort | ITP 4.4.3.4 | the effort or cost of the whole project |
| Defects per KLOC after release | ITP 4.4.2.2 | the code size of each release |
| Phase a defect was introduced in, and its root cause | ITP 4.2.3, TM 4.3, TM 4.4 | a root-cause and an introduced-in field on each defect (IEEE 1044) |
| Requirement and risk coverage | ITP 4.4.6.2, TM 2.6 | test cases linked to requirement and risk ids |
| Code coverage | ITP 4.4.6.2 | coverage reports from unit and integration runs |
| Test process maturity (TMMi, TPI Next) | ITP 4.4.7 | an assessment against the model |
| User satisfaction | ITP 4.4.7 | a survey or usability measurements |

People metrics are left out on purpose. TM 2.6 warns that judging people by process metrics makes them change the
numbers rather than the work.

## Reading the numbers

- **DDP** keeps changing after testing ends: defects found later arrive for months, and ITP reads DDP 3 to 6 months after
  testing. The most recent period always looks better than it will turn out.
- **Escaped defects:** a Jira bug counts as escaped only when it points to a tested ticket, as its parent or as the task
  of a comment, and was created after Flawtrace first tested that ticket.
- **n** under each value is the number of observations behind it. A percentage over 3 items is a hint, not a trend.

## The page

The Metrics page has tabs, so each view answers one question:

| Tab | What it shows |
|---|---|
| Overview | One tile per area with a bar of its metrics' health (on target, worth watching, needs work, not enough data), the weakest metric, and a link to Improve when something needs work. |
| Improve | The improvement cycle described below. Its badge counts the pilots running, red when one is ready to check. |
| Finding defects, Cost and effort, Speed, Predictability, Product and tests | The metric cards of one area (ITP 4.4.2 to 4.4.6). The badge counts the metrics that need work or are worth watching. |

Every card shows its state, the change against the period before, the target and whether higher or lower is better.
What the number means, its formula and the syllabus section are in the card's "?" tooltip. Metrics that cannot be
measured yet are listed under "Not measured yet" at the bottom of the overview. The period selector applies to the overview and the area tabs; the Improve tab always diagnoses
the last 90 days.

## Improvement cycle

The panel **Improve the process** at the top of the page turns the metrics into a guided cycle of four steps, after
ITP 2.4 (IDEAL, Deming) and ITP chapter 6:

1. **Measure.** Each metric with at least 5 observations gets a health level: good, watch or problem, against a target
   from the syllabi or common practice. Cost and time metrics have no absolute target; they are a problem when they are
   20% worse than the period before. The weak spots are listed worst first (ITP 6.3).
2. **Choose.** Each weak metric offers a short list of ready actions, each with its steps, its reason and the page where
   it is done. The user picks one action and a pilot length of 14, 30 or 60 days (ITP 6.4).
3. **Try.** The pilot starts. The value the user saw is frozen as the baseline, and the target is set by the app
   (ITP 6.5.1). The card shows the days left, the steps and the value measured since the start.
4. **Check.** When the time is up and at least 5 observations exist, Flawtrace judges the pilot: target reached, clearly
   better (at least half way), slightly better, or no improvement. Without data after three times the pilot length it is
   not judgeable. The user then keeps the action as the standard, tries another action, or stops with a reason. Every
   pilot goes into the learning log (ITP 6.6).

### Guard rails

The server enforces these rules, so the cycle cannot be bent from the page or the API:

- only a metric the diagnosis shows as weak can get a pilot, and only with an action from its list;
- one pilot per metric, and at most 3 at once, so their effects stay apart;
- the baseline and the target cannot be edited;
- "keep as standard" is offered only when the pilot reached the target or got at least half way there;
- "try another action" and "keep" are possible only after the verdict; stopping needs one of the listed reasons.

Pilots are stored in `improvements.json` in the data directory. The API is `GET /api/improvements`,
`POST /api/improvements` with `{metric, action, days}`, and `POST /api/improvements/:id/decide` with
`{decision: keep|retry|stop, reason}`.

## Build metric

The **Build metric** tab answers free questions with a chart: "bugs this month in each of the four apps", "critical
bugs per week by app", "average Full test cost per app this year". The flow:

1. The question goes to the AI provider chosen in Settings, together with a catalogue of what can be counted: the
   datasets (bug registry, confirmed defects, agent runs, Full tests, regression suite runs, Jira defects), their fields
   and the values those fields really have (the app names, services, severities).
2. The AI answers with a chart spec only: dataset, measure (count, sum, average, median, min, max, or the share of rows
   matching a condition), filters, period, what to split by, a time interval and the chart type. It never writes code
   and never reads the data itself.
3. The server checks every part of the spec against the catalogue. An invalid spec goes back to the AI once with the
   error; a chart type that cannot show the data is corrected and the page says so.
4. The server computes the chart from the recorded data and the page draws it: bars, stacked bars, lines, areas, a pie,
   a single number or a table, with a tooltip on every mark and a table view of the same numbers. Every chart has a
   titled value axis with round ticks ("Number of bugs", "% of runs", "Average cost in USD"), a titled category or time
   axis (Application, Week, Month) and, when the chart is split, a legend titled with the split field.

The spec is shown as chips under the chart (Data, Measure, Split by, Over time, Period, Chart, filters), so every part
can be changed by hand without asking the AI again, and a follow-up such as "per week" or "only critical" changes the
chart on screen. Without an AI provider the same chips build the chart by hand.

**My metrics** keeps up to 30 saved charts. They store the spec, not the numbers, so each one is recomputed from the
current data whenever it is shown and every minute while the tab is open.

API: `GET /api/metric-builder` (catalogue and saved charts), `POST /api/metric-builder/ask` with `{prompt, previous}`,
`POST /api/metric-builder/run` with `{spec}`, `POST /api/metric-builder/saved`, `DELETE /api/metric-builder/saved/:id`.
