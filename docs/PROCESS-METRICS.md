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
