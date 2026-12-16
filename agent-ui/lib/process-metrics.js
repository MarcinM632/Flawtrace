// Process improvement metrics: the measures the ISTQB syllabi use to judge the test process itself, computed from
// what Flawtrace already records. Nothing here is estimated or typed in: every value comes from runs, Full test
// cases, the bug registry, the confirmed defects and their retests, the Test suite history and the Jira defect
// lifecycle. A metric the data cannot support says so (value null + the reason) instead of showing a made-up number.
//
// Sources of the metric set:
//   ITP   ISTQB Expert Level "Improving the Test Process" (2011), 4.4 Analysis using measures, metrics and indicators:
//         4.4.2 test effectiveness, 4.4.3 test efficiency / cost, 4.4.4 lead time, 4.4.5 predictability,
//         4.4.6 product quality, 4.2.4 selecting defects for causal analysis (Pareto).
//   TM    ISTQB Advanced Level Test Manager (2012), 2.6 test metrics (risk, defects, tests, coverage, environment),
//         3.4 review metrics, 4.2.2 invalid reports, 4.4 process capability from defect attributes, 6.4 tool metrics.
// People metrics (TM 2.6: "metryki osobowe") are left out on purpose: the syllabus warns that judging people by
// process metrics makes them game the numbers.
//
// Each metric is computed for the chosen period and for the period of the same length before it, so a change can be
// read as a trend (TM 2.6: "pokazywać ewolucję metryki w czasie"). `better` says which direction is an improvement.
const { ticketKey } = require('./pipeline');

const DAY = 86400000;
const HOUR = 3600000;
/** Static testing: reviews of the task and of the code, nothing executed (ITP 4.4.3.2). */
const STATIC_AGENTS = new Set(['static', 'core', 'svc', 'mcp']);
/** Dynamic testing: the system is executed (API, UI, security, automated tests). */
const DYNAMIC_AGENTS = new Set(['qamcp', 'execution', 'uitest', 'pentest', 'autotest']);
const SEV_W = { krytyczny: 5, wazny: 3, drobny: 1 };
const FIX_REASON = /jira|deploy|push|commit/i; // a retest started by a fix, not by hand

const median = (xs) => { const s = xs.filter(Number.isFinite).slice().sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (xs) => { const s = xs.filter(Number.isFinite); return s.length ? s.reduce((a, b) => a + b, 0) / s.length : null; };
const pct = (num, den) => (den > 0 ? (num / den) * 100 : null);
const inP = (t, p) => Number.isFinite(t) && (!p.from || t >= p.from) && (!p.to || t < p.to);
const none = (reason) => ({ value: null, n: 0, reason });
/** The Jira key a registry entry imported from Jira points at: the parent task of a bug issue, or the task of a comment. */
function jiraParent(b) {
  const s = String(b.source || '');
  if (/^jira:[A-Z][A-Z0-9_]*-\d+#/.test(s)) return String(b.ticket || '').toUpperCase();
  if (/^jira:[A-Z][A-Z0-9_]*-\d+$/.test(s)) { const m = String(b.notes || '').match(/parent:\s*([A-Z][A-Z0-9_]*-\d+)/); return m ? m[1] : ''; }
  return '';
}
const fromJira = (b) => /^jira:/.test(String(b.source || ''));
const runDur = (m) => (m.finishedAt && m.startedAt ? m.finishedAt - m.startedAt : null);

/**
 * The metric definitions. calc(d, p) gets the prepared data and a period { from, to } and returns
 * { value, n, detail?, breakdown? } or none(reason). `n` is the number of observations behind the value.
 */
const GROUPS = [
  { key: 'effectiveness', short: 'Finding defects', title: 'Test effectiveness', ref: 'ITP 4.4.2', question: 'Does testing find the defects that matter, and are its results trustworthy?' },
  { key: 'efficiency', short: 'Cost and effort', title: 'Test efficiency and cost', ref: 'ITP 4.4.3', question: 'What does finding a defect cost, and is the effort in the right place?' },
  { key: 'leadtime', short: 'Speed', title: 'Lead time', ref: 'ITP 4.4.4', question: 'How long does testing and fixing take?' },
  { key: 'predictability', short: 'Predictability', title: 'Predictability', ref: 'ITP 4.4.5', question: 'Do time, cost and planned tests come out as expected?' },
  { key: 'quality', short: 'Product and tests', title: 'Product quality and test status', ref: 'ITP 4.4.6 · TM 2.6', question: 'What state are the product and the tests in?' },
];

/** One plain sentence per metric: what the number tells the team, without the syllabus terms. */
const PLAIN = {
  ddp: 'Of all the defects on the tested tickets, how many testing caught before anyone else did.',
  escapes: 'How many defects slipped past testing and were reported later, on average per tested ticket.',
  false_alarms: 'How often a reported problem turned out not to be a defect after the tester checked it.',
  report_reliability: 'How many test reports still had issues the automatic audit found unresolved.',
  mutation_score: 'How many deliberately planted faults the autotests caught. It shows whether the autotests really check something.',
  static_dynamic: 'How much is spent on reviewing before running anything, against running the tests.',
  early_detection: 'How many defects were found by reading the task and the code, before any test was run.',
  cost_per_defect: 'What one finding of testing costs, in AI usage.',
  regression_take_up: 'How many tested tasks got automated tests that guard them from now on.',
  autotest_first_time: 'How many generated autotests passed without needing a repair.',
  ft_lead_time: 'How long a Full test takes from start to a finished report.',
  defect_resolution: 'How long a defect stays open in Jira before it is resolved.',
  fix_verified: 'How long it takes from finding a defect to a retest that confirms the fix.',
  duration_error: 'How far the real run time was from the estimate.',
  cost_error: 'How far the real cost was from the estimate.',
  budget_slip: 'How much Full tests went over the budget they were given.',
  test_slip: 'How many planned tests were never run.',
  pass_rate: 'How many tests of the regression suite pass.',
  flaky: 'How many tests sometimes pass and sometimes fail with no change in the code.',
  env_availability: 'How often the test environment was up when testing started.',
  bad_fix: 'How many fixes failed the retest, so the defect was still there.',
  find_fix: 'Whether defects are closed as fast as new ones are opened. Below 1 the backlog grows.',
  concentration: 'How many of the defects sit in the few most affected services. A high share shows where to look first.',
};


const METRICS = [
  {
    key: 'ddp', group: 'effectiveness', label: 'Defect detection percentage (DDP)', unit: '%', better: 'up', ref: 'ITP 4.4.2.1 · TM 2.6',
    formula: 'defects Flawtrace found on the tested tickets ÷ (those + defects reported in Jira on the same tickets after they were tested)',
    note: 'Defects found later keep arriving: the syllabus reads DDP 3–6 months after testing, so the latest period understates the escapes.',
    calc(d, p) {
      const firstTest = d.firstTest;
      const tested = [...firstTest.entries()].filter(([, t]) => inP(t, p)).map(([k]) => k);
      if (!tested.length) return none('No ticket was tested in this period.');
      const set = new Set(tested);
      const found = d.foundByTesting.filter((x) => set.has(x.ticket)).length;
      const escaped = d.bugs.filter((b) => fromJira(b)).filter((b) => { const k = jiraParent(b); return set.has(k) && b.createdAt > firstTest.get(k); }).length;
      if (!found && !escaped) return none(`${tested.length} ticket(s) tested, but no defect was found on them, by testing or later.`);
      return { value: pct(found, found + escaped), n: found + escaped, detail: `${found} found by testing, ${escaped} reported later, on ${tested.length} tested ticket(s)` };
    },
  },
  {
    key: 'escapes', group: 'effectiveness', label: 'Defects reported after testing, per tested ticket', unit: '', better: 'down', ref: 'ITP 4.4.2.2',
    formula: 'Jira defects on a ticket created after Flawtrace first tested it ÷ tested tickets',
    note: 'The syllabus divides by KLOC; Flawtrace does not know the code size, so it divides by tested tickets.',
    calc(d, p) {
      const tested = [...d.firstTest.entries()].filter(([, t]) => inP(t, p));
      if (!tested.length) return none('No ticket was tested in this period.');
      const map = new Map(tested);
      const escaped = d.bugs.filter((b) => fromJira(b)).filter((b) => { const k = jiraParent(b); return map.has(k) && b.createdAt > map.get(k); });
      return { value: escaped.length / tested.length, n: tested.length, detail: `${escaped.length} later defect(s) on ${tested.length} tested ticket(s)` };
    },
  },
  {
    key: 'false_alarms', group: 'effectiveness', label: 'False alarms among reported results', unit: '%', better: 'down', ref: 'TM 4.2.2 · TM 2.6',
    formula: 'Full test results the tester judged "not a defect" ÷ all results the tester judged',
    calc(d, p) {
      const items = d.cases.filter((c) => c.confirm && c.confirm.status === 'done' && !c.confirm.auto && inP(c.confirm.at, p)).flatMap((c) => c.confirm.items || []).filter((i) => i.decision);
      if (!items.length) return none('No Full test results were confirmed in this period.');
      const bad = items.filter((i) => i.decision === 'not-defect').length;
      return { value: pct(bad, items.length), n: items.length, detail: `${bad} of ${items.length} result(s) rejected`, breakdown: ['api', 'ui'].map((l) => { const li = items.filter((i) => i.layer === l); return { label: l.toUpperCase(), value: pct(li.filter((i) => i.decision === 'not-defect').length, li.length), n: li.length }; }).filter((b) => b.n) };
    },
  },
  {
    key: 'report_reliability', group: 'effectiveness', label: 'Reports with unresolved audit issues', unit: '%', better: 'down', ref: 'TM 2.6',
    formula: 'finished agent runs whose report still failed the audit after the correction turn ÷ audited runs',
    calc(d, p) {
      const runs = d.runs.filter((m) => m.status === 'done' && inP(m.finishedAt, p) && m.audit && m.audit.checked !== null && !m.audit.error);
      if (!runs.length) return none('No audited run finished in this period.');
      const bad = runs.filter((m) => (m.audit.issues || []).length > 0);
      const byAgent = {};
      bad.forEach((m) => { byAgent[m.agent] = (byAgent[m.agent] || 0) + 1; });
      return { value: pct(bad.length, runs.length), n: runs.length, detail: `${bad.length} of ${runs.length} report(s)`, breakdown: Object.entries(byAgent).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: d.label(k), value: v, n: runs.filter((m) => m.agent === k).length, count: true })) };
    },
  },
  {
    key: 'mutation_score', group: 'effectiveness', label: 'Mutation score of the autotests', unit: '%', better: 'up', ref: 'ITP 4.4.2',
    formula: 'injected faults the tests caught ÷ injected faults the tests reached (mean over mutation checks)',
    calc(d, p) {
      const xs = d.runs.filter((m) => m.mutation && m.mutation.state === 'done' && Number.isFinite(m.mutation.score) && inP(m.mutation.finishedAt || m.finishedAt, p));
      if (!xs.length) return none('No mutation check finished in this period.');
      const killed = xs.reduce((a, m) => a + (m.mutation.killed || 0), 0), survived = xs.reduce((a, m) => a + (m.mutation.survived || 0), 0);
      return { value: mean(xs.map((m) => m.mutation.score)), n: xs.length, detail: `${xs.length} check(s): ${killed} fault(s) caught, ${survived} missed` };
    },
  },

  {
    key: 'static_dynamic', group: 'efficiency', label: 'Static to dynamic testing cost', unit: 'x', better: 'up', ref: 'ITP 4.4.3.2',
    formula: 'cost of static testing runs (Static review, whitebox code analysis) ÷ cost of dynamic testing runs (API, UI, Pentest, Autotests)',
    note: 'A rising ratio means more defects are removed before anything is executed, where they are cheaper.',
    calc(d, p) {
      const runs = d.runs.filter((m) => m.status === 'done' && inP(m.finishedAt, p));
      const cost = (set) => runs.filter((m) => set.has(m.agent)).reduce((a, m) => a + (m.costUsd || 0), 0);
      const time = (set) => runs.filter((m) => set.has(m.agent)).reduce((a, m) => a + (runDur(m) || 0), 0);
      const s = cost(STATIC_AGENTS), dy = cost(DYNAMIC_AGENTS);
      const n = runs.filter((m) => STATIC_AGENTS.has(m.agent) || DYNAMIC_AGENTS.has(m.agent)).length;
      if (!dy) return none(s ? 'No dynamic testing run with a cost finished in this period.' : 'No testing run with a cost finished in this period.');
      const ts = time(STATIC_AGENTS), td = time(DYNAMIC_AGENTS);
      return { value: s / dy, n, detail: `static ${usd(s)}, dynamic ${usd(dy)}${td ? `; by time ${(ts / td).toFixed(2)}x` : ''}` };
    },
  },
  {
    key: 'early_detection', group: 'efficiency', label: 'Defects found before execution', unit: '%', better: 'up', ref: 'ITP 4.4.3.3 · TM 4.4',
    formula: 'Static review and whitebox findings ÷ (those + defects the tester confirmed from API and UI execution), in Full tests',
    note: 'The syllabus compares unit and integration testing with all dynamic testing; in Flawtrace the early phases are the review and the code analysis.',
    calc(d, p) {
      const cs = d.cases.filter((c) => c.confirm && c.confirm.status === 'done' && !c.sample && inP(c.confirm.at, p));
      if (!cs.length) return none('No Full test was confirmed in this period.');
      const st = cs.reduce((a, c) => a + ((c.static && c.static.findings) || 0), 0);
      const wb = cs.reduce((a, c) => a + (c.whiteboxFindings || 0), 0);
      const dyn = cs.reduce((a, c) => a + (c.confirm.items || []).filter((i) => i.decision === 'defect').length, 0);
      if (st + wb + dyn === 0) return none(`${cs.length} Full test(s), no finding in any phase.`);
      return { value: pct(st + wb, st + wb + dyn), n: st + wb + dyn, detail: `review ${st}, whitebox ${wb}, execution ${dyn}`, breakdown: [{ label: 'Static review', value: st, count: true }, { label: 'Whitebox', value: wb, count: true }, { label: 'API and UI execution', value: dyn, count: true }] };
    },
  },
  {
    key: 'cost_per_defect', group: 'efficiency', label: 'Cost per finding', unit: 'USD', better: 'down', ref: 'ITP 4.4.3.5 · TM 6.4',
    formula: 'cost of the confirmed Full tests ÷ their findings (review + whitebox + confirmed defects)',
    calc(d, p) {
      const cs = d.cases.filter((c) => c.confirm && c.confirm.status === 'done' && !c.sample && inP(c.confirm.at, p));
      if (!cs.length) return none('No Full test was confirmed in this period.');
      const cost = cs.reduce((a, c) => a + (c.costUsd || 0), 0);
      const found = cs.reduce((a, c) => a + ((c.static && c.static.findings) || 0) + (c.whiteboxFindings || 0) + (c.confirm.items || []).filter((i) => i.decision === 'defect').length, 0);
      if (!found) return none(`${cs.length} Full test(s) cost ${usd(cost)} and found nothing.`);
      if (!cost) return none('The confirmed Full tests have no recorded cost.');
      const weighted = cs.reduce((a, c) => a + (c.confirm.items || []).filter((i) => i.decision === 'defect').length, 0);
      return { value: cost / found, n: found, detail: `${usd(cost)} for ${found} finding(s)${weighted ? `; ${usd(cost / weighted)} per confirmed execution defect` : ''}` };
    },
  },
  {
    key: 'regression_take_up', group: 'efficiency', label: 'Tested tasks turned into regression tests', unit: '%', better: 'up', ref: 'TM 2.6 · ITP 4.4.3.6',
    formula: 'confirmed Full tests with autotests written for at least one layer ÷ confirmed Full tests with an executed layer',
    calc(d, p) {
      const cs = d.cases.filter((c) => c.confirm && c.confirm.status === 'done' && !c.sample && inP(c.confirm.at, p) && ['api', 'ui'].some((l) => c.stages && c.stages[l] && c.stages[l].status === 'done'));
      if (!cs.length) return none('No Full test with an executed API or UI layer was confirmed in this period.');
      const auto = cs.filter((c) => Object.values(c.autotests || {}).some((a) => a && ['started', 'done'].includes(a.state))).length;
      return { value: pct(auto, cs.length), n: cs.length, detail: `${auto} of ${cs.length} task(s)` };
    },
  },
  {
    key: 'autotest_first_time', group: 'efficiency', label: 'Autotests green without a fix', unit: '%', better: 'up', ref: 'ITP 4.4.3.7',
    formula: 'autotest runs whose tests passed twice with no fix round ÷ autotest runs with a verification verdict',
    calc(d, p) {
      const xs = d.runs.filter((m) => m.agent === 'autotest' && m.verify && m.verify.state && inP(m.finishedAt, p));
      if (!xs.length) return none('No autotest run was verified in this period.');
      const first = xs.filter((m) => m.verify.state === 'passed' && !m.verify.rounds).length;
      const states = {};
      xs.forEach((m) => { states[m.verify.state] = (states[m.verify.state] || 0) + 1; });
      return { value: pct(first, xs.length), n: xs.length, detail: `${first} of ${xs.length}; mean fix rounds ${(mean(xs.map((m) => m.verify.rounds || 0)) || 0).toFixed(1)}`, breakdown: Object.entries(states).map(([k, v]) => ({ label: k, value: v, count: true })) };
    },
  },

  {
    key: 'ft_lead_time', group: 'leadtime', label: 'Full test lead time', unit: 'h', better: 'down', ref: 'ITP 4.4.4',
    formula: 'median time from the start of a Full test to the tester\'s confirmation',
    calc(d, p) {
      const cs = d.cases.filter((c) => c.confirm && c.confirm.status === 'done' && !c.sample && inP(c.confirm.at, p) && c.confirm.at > c.createdAt);
      if (!cs.length) return none('No Full test was confirmed in this period.');
      const stage = (k) => median(cs.map((c) => c.stages && c.stages[k] && c.stages[k].finishedAt && c.stages[k].startedAt ? c.stages[k].finishedAt - c.stages[k].startedAt : null).filter((x) => x != null));
      const run = median(cs.map((c) => Math.max(0, ...Object.values(c.stages || {}).map((s) => s.finishedAt || 0)) - c.createdAt).filter((x) => x > 0));
      const breakdown = ['static', 'whitebox', 'analysis', 'design', 'api', 'ui'].map((k) => ({ label: k, value: stage(k), unit: 'min' })).filter((b) => b.value != null).map((b) => ({ ...b, value: b.value / 60000 }));
      const total = median(cs.map((c) => c.confirm.at - c.createdAt));
      return { value: total / HOUR, n: cs.length, detail: run ? `agents ${(run / HOUR).toFixed(1)} h, the rest is waiting for the tester's decision` : '', breakdown };
    },
  },
  {
    key: 'defect_resolution', group: 'leadtime', label: 'Defect resolution time (MTTR)', unit: 'd', better: 'down', ref: 'ITP 4.4.6.1 · TM 2.6 · TM 4.3',
    formula: 'median days from creating a Jira bug to resolving it, for bugs resolved in the period',
    calc(d, p) {
      const xs = d.lifecycle.filter((i) => i.created && i.resolved && inP(i.resolved, p));
      if (!xs.length) return none(d.lifecycle.length ? 'No Jira bug was resolved in this period.' : 'No Jira defect lifecycle data: connect Jira and sync it under Metrics.');
      const open = d.lifecycle.filter((i) => i.created && !i.resolved && (!p.to || i.created < p.to));
      return { value: median(xs.map((i) => (i.resolved - i.created) / DAY)), n: xs.length, detail: `${xs.length} resolved; ${open.length} still open, median age ${(median(open.map((i) => ((p.to || d.now) - i.created) / DAY)) || 0).toFixed(1)} d` };
    },
  },
  {
    key: 'fix_verified', group: 'leadtime', label: 'Time to a verified fix', unit: 'd', better: 'down', ref: 'ITP 4.4.4 · TM 2.6',
    formula: 'median days from confirming a defect to the first retest that no longer reproduces it',
    calc(d, p) {
      const xs = d.defects.map((x) => { const ok = (x.retests || []).filter((r) => r.result === 'not reproduced').sort((a, b) => a.at - b.at)[0]; return ok ? { x, at: ok.at } : null; }).filter((v) => v && inP(v.at, p));
      if (!xs.length) return none('No confirmed defect was retested as fixed in this period.');
      return { value: median(xs.map((v) => (v.at - v.x.createdAt) / DAY)), n: xs.length, detail: `${xs.length} fix(es) verified by a retest` };
    },
  },

  {
    key: 'duration_error', group: 'predictability', label: 'Run time estimate error', unit: '%', better: 'down', ref: 'ITP 4.4.5.1',
    formula: 'median |actual − estimate| ÷ estimate; the estimate is the median of the earlier runs of the same agent (what Flawtrace shows before a start)',
    calc(d, p) { return estimateError(d, p, runDur, 'time'); },
  },
  {
    key: 'cost_error', group: 'predictability', label: 'Cost estimate error', unit: '%', better: 'down', ref: 'ITP 4.4.5.2',
    formula: 'median |actual cost − estimated cost| ÷ estimated cost, estimated the same way from the earlier runs',
    calc(d, p) { return estimateError(d, p, (m) => (Number.isFinite(m.costUsd) && m.costUsd > 0 ? m.costUsd : null), 'cost'); },
  },
  {
    key: 'budget_slip', group: 'predictability', label: 'Full test budget slip', unit: '%', better: 'down', ref: 'ITP 4.4.5.2',
    formula: 'mean (actual cost − budget) ÷ budget, for Full tests that had a budget',
    calc(d, p) {
      const cs = d.cases.filter((c) => !c.sample && c.options && c.options.budgetUsd > 0 && ['done', 'cancelled'].includes(c.status) && inP(c.updatedAt, p));
      if (!cs.length) return none('No Full test with a budget ended in this period.');
      const over = cs.filter((c) => c.costUsd > c.options.budgetUsd).length;
      return { value: mean(cs.map((c) => ((c.costUsd - c.options.budgetUsd) / c.options.budgetUsd) * 100)), n: cs.length, detail: `${over} of ${cs.length} over budget` };
    },
  },
  {
    key: 'test_slip', group: 'predictability', label: 'Planned tests not executed', unit: '%', better: 'down', ref: 'ITP 4.4.5.3 · TM 2.6',
    formula: 'Test suite runs: (tests selected − tests that produced a result) ÷ tests selected',
    calc(d, p) {
      const rs = d.suiteRuns.filter((r) => inP(r.startedAt, p) && Number.isFinite(r.total) && r.total > 0);
      if (!rs.length) return none('No Test suite run in this period.');
      const planned = rs.reduce((a, r) => a + r.total, 0), done = rs.reduce((a, r) => a + Math.min(r.total, Object.keys(r.results || {}).length), 0);
      return { value: pct(planned - done, planned), n: rs.length, detail: `${planned - done} of ${planned} selected test(s) gave no result, over ${rs.length} run(s)` };
    },
  },

  {
    key: 'pass_rate', group: 'quality', label: 'Test suite pass rate', unit: '%', better: 'up', ref: 'TM 2.6',
    formula: 'passed results ÷ all results, Test suite runs in the period',
    calc(d, p) {
      const rs = d.suiteRuns.filter((r) => inP(r.startedAt, p));
      const all = rs.flatMap((r) => Object.values(r.results || {}));
      if (!all.length) return none('No Test suite run in this period.');
      const by = {};
      all.forEach((o) => { by[o] = (by[o] || 0) + 1; });
      return { value: pct((by.passed || 0) + (by.xfail || 0), all.length), n: all.length, detail: `${rs.length} run(s)`, breakdown: Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, value: v, count: true })) };
    },
  },
  {
    key: 'flaky', group: 'quality', label: 'Unstable tests', unit: '%', better: 'down', ref: 'TM 2.6',
    formula: 'tests whose pass/fail outcome changed between runs ÷ tests run at least twice',
    calc(d, p) {
      const rs = d.suiteRuns.filter((r) => inP(r.startedAt, p)).slice().sort((a, b) => a.startedAt - b.startedAt);
      const by = new Map();
      rs.forEach((r) => Object.entries(r.results || {}).forEach(([id, o]) => { if (!by.has(id)) by.set(id, []); by.get(id).push(o === 'passed' || o === 'xfail'); }));
      const multi = [...by.entries()].filter(([, v]) => v.length > 1);
      if (!multi.length) return none('No test ran twice in this period.');
      const flaky = multi.filter(([, v]) => v.some((x, i) => i && x !== v[i - 1]));
      return { value: pct(flaky.length, multi.length), n: multi.length, detail: `${flaky.length} of ${multi.length} test(s)`, breakdown: flaky.slice(0, 8).map(([id]) => ({ label: id.replace(/^tests\//, ''), value: null })) };
    },
  },
  {
    key: 'env_availability', group: 'quality', label: 'Test environment ready on the first check', unit: '%', better: 'up', ref: 'TM 2.6',
    formula: 'Full tests whose environment check passed at the first try ÷ Full tests that checked the environment',
    calc(d, p) {
      const cs = d.cases.filter((c) => !c.sample && c.env && ['ok', 'failed'].includes(c.env.status) && inP(c.env.at || c.updatedAt, p));
      if (!cs.length) return none('No Full test checked the environment in this period.');
      const ok = cs.filter((c) => c.env.status === 'ok' && (c.env.tries || 1) === 1).length;
      return { value: pct(ok, cs.length), n: cs.length, detail: `${ok} of ${cs.length} ready at once` };
    },
  },
  {
    key: 'bad_fix', group: 'quality', label: 'Fixes that did not fix', unit: '%', better: 'down', ref: 'TM 2.6 · TM 4.2',
    formula: 'retests started by a fix (Jira done status or a deployed commit) that still reproduce the defect ÷ such retests with a verdict',
    calc(d, p) {
      const rs = d.defects.flatMap((x) => (x.retests || []).map((r) => ({ ...r, layer: x.layer }))).filter((r) => FIX_REASON.test(r.reason || '') && ['reproduces', 'not reproduced'].includes(r.result) && inP(r.at, p));
      if (!rs.length) return none('No retest after a fix gave a verdict in this period.');
      const bad = rs.filter((r) => r.result === 'reproduces').length;
      return { value: pct(bad, rs.length), n: rs.length, detail: `${bad} of ${rs.length} fix(es) still reproduce` };
    },
  },
  {
    key: 'find_fix', group: 'quality', label: 'Defects closed per defect opened', unit: 'x', better: 'up', ref: 'TM 2.6',
    formula: 'Jira bugs resolved in the period ÷ Jira bugs created in the period; above 1 the backlog shrinks',
    calc(d, p) {
      if (!d.lifecycle.length) return none('No Jira defect lifecycle data: connect Jira and sync it under Metrics.');
      const opened = d.lifecycle.filter((i) => inP(i.created, p)).length, closed = d.lifecycle.filter((i) => inP(i.resolved, p)).length;
      if (!opened) return none(closed ? `${closed} closed, none opened in this period.` : 'No Jira bug was opened or closed in this period.');
      return { value: closed / opened, n: opened + closed, detail: `${opened} opened, ${closed} closed` };
    },
  },
  {
    key: 'concentration', group: 'quality', label: 'Defects in the top 20% of services', unit: '%', better: null, ref: 'ITP 4.2.4 · TM 4.4',
    formula: 'bug registry entries of the most affected fifth of the services ÷ all entries; severity-weighted ranking',
    calc(d, p) {
      const bs = d.bugs.filter((b) => inP(b.createdAt, p) && b.service && b.service !== 'nieustalony');
      if (bs.length < 5) return none(bs.length ? `Only ${bs.length} defect(s) with a known service in this period.` : 'No defect with a known service in this period.');
      const by = new Map();
      bs.forEach((b) => { const s = by.get(b.service) || { n: 0, w: 0 }; s.n++; s.w += SEV_W[b.severity] || 1; by.set(b.service, s); });
      const rows = [...by.entries()].sort((a, b) => b[1].w - a[1].w);
      const top = Math.max(1, Math.round(rows.length * 0.2));
      const inTop = rows.slice(0, top).reduce((a, [, s]) => a + s.n, 0);
      return { value: pct(inTop, bs.length), n: bs.length, detail: `${top} of ${rows.length} service(s) hold ${inTop} defect(s)`, breakdown: rows.slice(0, 6).map(([k, s]) => ({ label: k, value: s.n, count: true })) };
    },
  },
];

/** What the syllabi measure that this data cannot support, and what would be needed (the input for improving the process). */
const GAPS = [
  { label: 'Relative test effort', ref: 'ITP 4.4.3.4', needs: 'the effort or cost of the whole project, to divide the test effort by.' },
  { label: 'Defects per KLOC after release', ref: 'ITP 4.4.2.2', needs: 'the code size of each release.' },
  { label: 'Phase in which a defect was introduced, and its root cause', ref: 'ITP 4.2.3 · TM 4.3 · TM 4.4', needs: 'a root-cause and an introduced-in field on each defect (IEEE 1044 classification).' },
  { label: 'Requirement and risk coverage', ref: 'ITP 4.4.6.2 · TM 2.6', needs: 'test cases linked to requirement and risk ids in one place, so covered ÷ all can be counted.' },
  { label: 'Code coverage', ref: 'ITP 4.4.6.2 · TM 2.6', needs: 'coverage reports from the unit and integration test runs.' },
  { label: 'Test process maturity (TMMi, TPI Next)', ref: 'ITP 4.4.7 · TM 5', needs: 'an assessment against the model; it cannot be read from run data.' },
  { label: 'User satisfaction', ref: 'ITP 4.4.7', needs: 'a survey or usability measurements.' },
  { label: 'People metrics', ref: 'TM 2.6', needs: 'nothing: left out on purpose, because judging people by process metrics distorts the data.' },
];

function usd(v) { return '$' + (v >= 10 ? v.toFixed(0) : v.toFixed(2)); }

/** Estimate error of finished runs in the period: each run against the median of up to 10 earlier finished runs of the same agent. */
function estimateError(d, p, pick, what) {
  const done = d.runs.filter((m) => m.status === 'done' && m.finishedAt && pick(m) != null).sort((a, b) => a.finishedAt - b.finishedAt);
  const errs = [], slips = [];
  const hist = new Map();
  for (const m of done) {
    const h = hist.get(m.agent) || [];
    if (inP(m.finishedAt, p) && h.length >= 3) {
      const est = median(h.slice(-10));
      if (est > 0) { errs.push(Math.abs(pick(m) - est) / est * 100); slips.push((pick(m) - est) / est * 100); }
    }
    h.push(pick(m)); hist.set(m.agent, h);
  }
  if (!errs.length) return none(`Too few runs: an estimate needs 3 earlier finished runs of the same agent with a ${what}.`);
  const s = mean(slips);
  return { value: median(errs), n: errs.length, detail: `mean slip ${s >= 0 ? '+' : ''}${s.toFixed(0)}% (${s >= 0 ? 'runs take more than estimated' : 'runs take less than estimated'})` };
}

/** Prepares the raw data once: the first test of every ticket, and the defects testing found. */
function prepare(raw) {
  const runs = (raw.runs || []).filter(Boolean);
  const cases = (raw.cases || []).filter((c) => c && !c.sample);
  const bugs = (raw.bugs || []).filter(Boolean);
  const firstTest = new Map();
  const touch = (t, at) => { const k = ticketKey(t); if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(k) || !Number.isFinite(at)) return; if (!firstTest.has(k) || at < firstTest.get(k)) firstTest.set(k, at); };
  runs.filter((m) => m.status === 'done' && (STATIC_AGENTS.has(m.agent) || DYNAMIC_AGENTS.has(m.agent) || m.agent === 'design')).forEach((m) => touch(m.ticket, m.startedAt));
  cases.forEach((c) => touch(c.ticket, c.createdAt));
  const foundByTesting = [
    ...bugs.filter((b) => !fromJira(b)).map((b) => ({ ticket: String(b.ticket || '').toUpperCase(), at: b.createdAt })),
    ...cases.filter((c) => c.confirm && c.confirm.status === 'done').flatMap((c) => (c.confirm.items || []).filter((i) => i.decision === 'defect').map(() => ({ ticket: ticketKey(c.ticket), at: c.confirm.at }))),
  ];
  return {
    now: raw.now || Date.now(), runs, cases, bugs, firstTest, foundByTesting,
    defects: (raw.defects || []).filter(Boolean), suiteRuns: (raw.suiteRuns || []).filter(Boolean), lifecycle: (raw.lifecycle || []).filter(Boolean),
    label: raw.label || ((k) => k),
  };
}

/**
 * The scorecard. opts: { days (default 90; 0 = all time), now }. The previous period has the same length and ends where
 * this one starts; with "all time" there is none.
 */
function compute(raw, opts = {}) {
  const d = prepare({ ...raw, now: opts.now || raw.now });
  const days = opts.days == null ? 90 : Math.max(0, Number(opts.days) || 0);
  const cur = days ? { from: d.now - days * DAY, to: d.now + 1 } : { from: 0, to: d.now + 1 };
  const prev = days ? { from: d.now - 2 * days * DAY, to: d.now - days * DAY } : null;
  const run = (m, p) => { try { return m.calc(d, p); } catch (e) { return none('Could not be computed: ' + ((e && e.message) || e)); } };
  const metrics = METRICS.map((m) => {
    const now = run(m, cur);
    const before = prev ? run(m, prev) : null;
    const delta = now.value != null && before && before.value != null ? now.value - before.value : null;
    const trend = delta == null || m.better == null ? null : Math.abs(delta) < 1e-9 ? 'same' : (delta > 0) === (m.better === 'up') ? 'better' : 'worse';
    return { key: m.key, group: m.group, label: m.label, unit: m.unit, better: m.better, ref: m.ref, plain: PLAIN[m.key] || '', formula: m.formula, note: m.note || '', ...now, previous: before ? { value: before.value, n: before.n } : null, delta, trend };
  });
  return {
    generatedAt: d.now, days, period: cur, previousPeriod: prev,
    groups: GROUPS.map((g) => ({ ...g, metrics: metrics.filter((m) => m.group === g.key) })),
    measured: metrics.filter((m) => m.value != null).length, total: metrics.length,
    gaps: GAPS,
  };
}

/** One metric over an explicit window { from, to }: the before/after comparison of an improvement. */
function measure(raw, key, period, now) {
  const m = METRICS.find((x) => x.key === key);
  if (!m) throw new Error('Unknown metric: ' + key);
  const d = prepare({ ...raw, now: now || raw.now });
  try { return m.calc(d, period); } catch (e) { return none('Could not be computed: ' + ((e && e.message) || e)); }
}

module.exports = { compute, measure, prepare, METRICS, GROUPS, GAPS, STATIC_AGENTS, DYNAMIC_AGENTS };
