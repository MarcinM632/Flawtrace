// Improving the test process, as a short guided cycle (ISTQB ITP 2.4 Deming cycle / IDEAL, 4.3 GQM, chapter 6):
//
//   1 Measure   the process metrics (lib/process-metrics.js) are compared with a target; the weakest ones, with enough
//               data behind them, are proposed as what to improve now (ITP 6.2.1 the need, 6.3 the diagnosis)
//   2 Choose    one action from a fixed catalogue for that metric; the goal, the target value and the check date are
//               set by the app (ITP 6.2.2 goals, 4.3 goal-question-metric), never typed in
//   3 Try       the action runs as a pilot for a chosen number of days (ITP 6.5.1); the baseline (the diagnosed value) is frozen at the start
//   4 Check     after that time the same metric is measured over the days since the start and compared with the
//               baseline; the user keeps the action as the standard, tries another one or stops (ITP 6.5.2, 6.6)
//
// Guard rails, so the cycle cannot be misused: only measured weaknesses can be picked, at most MAX_ACTIVE pilots run
// at once and one per metric, no verdict before the check date or on too little data, the user decides only after the
// verdict, and a stop needs one of the listed reasons. People are never measured.
const fs = require('fs');
const crypto = require('crypto');

const DAY = 86400000;
const MAX_ACTIVE = 3;
const PILOT_DAYS = [14, 30, 60];
const MIN_N = 5; // observations needed before a value is trusted for a diagnosis or a verdict
const STOP_REASONS = ['The action costs more than it gives', 'The team could not keep to it', 'Something more urgent came up', 'The metric does not fit how we work'];

/**
 * Targets. `target` is a level the syllabi or common practice treat as healthy; `watch` is where attention starts.
 * Metrics without an absolute level (times, costs) are judged by their change against the period before (`relative`).
 */
const TARGETS = {
  ddp: { target: 85, watch: 75 },
  escapes: { target: 0.2, watch: 0.5 },
  false_alarms: { target: 15, watch: 30 },
  report_reliability: { target: 10, watch: 25 },
  mutation_score: { target: 70, watch: 50 },
  static_dynamic: { target: 0.5, watch: 0.25 },
  early_detection: { target: 40, watch: 25 },
  cost_per_defect: { relative: true },
  regression_take_up: { target: 60, watch: 30 },
  autotest_first_time: { target: 60, watch: 40 },
  ft_lead_time: { relative: true },
  defect_resolution: { relative: true },
  fix_verified: { relative: true },
  duration_error: { target: 30, watch: 50 },
  cost_error: { target: 30, watch: 50 },
  budget_slip: { target: 0, watch: 20 },
  test_slip: { target: 2, watch: 10 },
  pass_rate: { target: 95, watch: 85 },
  flaky: { target: 2, watch: 5 },
  env_availability: { target: 90, watch: 75 },
  bad_fix: { target: 10, watch: 25 },
  find_fix: { target: 1, watch: 0.8 },
  concentration: { target: 50, watch: 70, better: 'down' }, // informational in the scorecard; a strong cluster is a focus
};

/** The actions per metric. Each says what to do in Flawtrace (or in the team) and which page it starts on. */
const A = (key, title, steps, tab, why) => ({ key, title, steps, tab, why });
const ACTIONS = {
  ddp: [
    A('ft-every-ticket', 'Run a Full test on every ticket before it is released', ['Open Full tests for each ticket of the release.', 'Keep Static review and whitebox on.', 'Confirm the results the same day.'], 'fulltest', 'Fewer untested tickets leave fewer defects for users to find (ITP 4.4.2.1).'),
    A('escapes-to-regression', 'Turn every escaped defect into a regression test', ['Open the Bug registry and filter the Jira imports.', 'For each one, write an autotest that reproduces it.', 'Run it in the suite until the fix makes it pass.'], 'bugs', 'The same defect cannot escape twice (ITP 4.2, causal analysis).'),
  ],
  escapes: [
    A('ft-every-ticket', 'Run a Full test on every ticket before it is released', ['Open Full tests for each ticket of the release.', 'Keep Static review and whitebox on.'], 'fulltest', 'Escapes come from tickets that were not tested or tested shallowly (ITP 4.4.2.2).'),
    A('risk-first', 'Test the high-risk services first and deeper', ['Open Risk and take the top services.', 'Run their tickets with all phases, including UI.'], 'risk', 'Defects cluster; depth where they cluster catches more (TM 2.3).'),
  ],
  false_alarms: [
    A('clear-basis', 'Answer the open questions before execution', ['After the Static review, read its open questions.', 'Put the answers in the ticket or the knowledge base.', 'Only then run the execution phases.'], 'fulltest', 'Most false alarms come from an unclear test basis (TM 4.2.2).'),
    A('teach-rules', 'Write the rules behind rejected results into the knowledge base', ['Open each rejected result and note why it was not a defect.', 'Add the rule to how-we-test.md or the product notes.'], 'structure', 'Agents stop repeating a rejected result once the rule is written down.'),
  ],
  report_reliability: [
    A('give-basis', 'Give the agents the missing sources', ['Run Onboarding so the knowledge base covers the product.', 'Connect the API specifications under Sources.'], 'onboarding', 'A report without a basis is where the audit finds problems (TM 2.6).'),
    A('read-flagged', 'Read every flagged report before acting on it', ['Open runs marked with audit issues.', 'Check the flagged lines against the evidence.'], 'runs', 'Results that were not checked should not drive decisions (TM 2.6).'),
  ],
  mutation_score: [
    A('kill-survivors', 'Strengthen the assertions the mutation check named', ['Open the autotest run and its mutation section.', 'For each surviving change, assert the field or text it altered.', 'Run the mutation check again.'], 'autotest', 'A test that does not notice a wrong answer is not protecting anything.'),
  ],
  static_dynamic: [
    A('static-early', 'Review each ticket before development ends', ['Run the Static review when a ticket enters the release.', 'Send its findings to the author before coding finishes.'], 'tfmonitor', 'Defects removed by review are cheaper than defects found by execution (ITP 4.4.3.2).'),
    A('whitebox-on', 'Keep whitebox on in Full tests', ['Leave the whitebox phase on when the change is in the code.'], 'fulltest', 'Code analysis finds defects before anything runs (ITP 4.4.3.3).'),
  ],
  early_detection: [
    A('static-early', 'Review each ticket before development ends', ['Run the Static review when a ticket enters the release.', 'Send its findings to the author before coding finishes.'], 'tfmonitor', 'The earlier a defect is found, the less it costs (ITP 4.4.3.3).'),
    A('whitebox-on', 'Keep whitebox on in Full tests', ['Leave the whitebox phase on when the change is in the code.'], 'fulltest', 'Code analysis finds defects before execution (TM 4.4).'),
  ],
  cost_per_defect: [
    A('budget-ft', 'Give each Full test a budget from its estimate', ['Before a start, read the estimate beside the button.', 'Set the budget to it, so a run that goes past it pauses.'], 'fulltest', 'A budget stops spending on runs that find nothing more (ITP 4.4.3.5).'),
    A('right-phases', 'Run only the phases the task needs', ['Switch off UI for tasks with no screen change.', 'Switch off whitebox when nothing changed in the code.'], 'fulltest', 'Cost per finding drops when phases with no chance of a finding are skipped.'),
  ],
  regression_take_up: [
    A('autotests-after-confirm', 'Write autotests after every confirmed Full test', ['After confirming, press Write autotests for API and UI.', 'Merge them into the suite.'], 'fulltest', 'Confirmed checks kept as regression tests stop the same defect coming back (TM 2.6).'),
  ],
  autotest_first_time: [
    A('document-utils', 'Describe the helpers and fixtures in the autotest README', ['List the helpers in utils/ and the fixtures in conftest.py in README.md.', 'Name the test data prefix from how-we-test.md.'], 'autotest', 'Tests written with the right helpers need fewer fix rounds.'),
    A('confirmed-only', 'Write autotests only from confirmed runs', ['Write tests from a confirmed Full test, not from a raw run.'], 'fulltest', 'A confirmed result is a stable expected value; a guess needs fixing later.'),
  ],
  ft_lead_time: [
    A('confirm-same-day', 'Confirm Full test results the same day', ['Check Full tests waiting for a decision every morning.', 'Confirm or reject each result.'], 'fulltest', 'Most of the lead time is waiting for the decision, not the agents (ITP 4.4.4).'),
    A('deploy-wait', 'Let Full tests wait for the deploy', ['Set the expected version and a deploy wait when starting.'], 'fulltest', 'Runs started before the deploy are repeated, which doubles the time.'),
  ],
  defect_resolution: [
    A('fix-targets', 'Agree a fix time per severity with the team', ['Agree a target, for example critical 2 days, major 7, minor 30.', 'Review open bugs past the target every week.'], 'bugs', 'A visible target shortens the time to fix (TM 4.2.3).'),
    A('file-with-evidence', 'File confirmed defects from Flawtrace, with the evidence', ['File each confirmed defect in Jira from Flawtrace.', 'The steps and the evidence go with it, so developers do not reproduce it by hand.'], 'fulltest', 'Complete reports are fixed faster (TM 4.3).'),
  ],
  fix_verified: [
    A('auto-retest', 'File defects from Flawtrace so retests run by themselves', ['File confirmed defects in Jira from Flawtrace.', 'Moving the issue to done then starts the retest.'], 'fulltest', 'The fix is verified when it lands, not when someone remembers (ITP 4.4.4).'),
  ],
  duration_error: [
    A('smaller-tickets', 'Split large tickets before testing', ['Split tickets with more than one feature into separate tickets.'], 'workspace', 'Similar-sized work makes the estimate from earlier runs hold (ITP 4.4.5.1).'),
  ],
  cost_error: [
    A('smaller-tickets', 'Split large tickets before testing', ['Split tickets with more than one feature into separate tickets.'], 'workspace', 'Similar-sized work makes the cost estimate hold (ITP 4.4.5.2).'),
    A('budget-ft', 'Give each Full test a budget from its estimate', ['Set the budget to the estimate shown beside the start button.'], 'fulltest', 'A budget turns a surprise into a decision.'),
  ],
  budget_slip: [
    A('budget-from-estimate', 'Set budgets from the estimate, not by guess', ['Read the estimate before the start and use its bad case as the budget.'], 'fulltest', 'Budgets based on history are met more often (ITP 4.4.5.2).'),
  ],
  test_slip: [
    A('fix-collection', 'Fix tests that do not start', ['Open the last suite run and find tests without a result.', 'Fix their import or fixture errors, or delete dead tests.'], 'autotest', 'A planned test that never runs gives false confidence (ITP 4.4.5.3).'),
  ],
  pass_rate: [
    A('triage-failures', 'Sort every failure: product defect or test defect', ['For each failing test, decide whether the product or the test is wrong.', 'Product: add it to the Bug registry. Test: fix the test.'], 'autotest', 'A red suite that nobody reads stops being a gate (TM 2.6).'),
  ],
  flaky: [
    A('quarantine', 'Quarantine unstable tests and fix them one by one', ['Move each unstable test out of the gating run, with an owner.', 'Fix the cause: waits, shared data, order.', 'Bring it back after it passes ten times in a row.'], 'autotest', 'A test that fails at random teaches the team to ignore failures.'),
  ],
  env_availability: [
    A('smoke-after-deploy', 'Run the Smoke pack after every deploy', ['Run the SMOKE tests right after each deploy of the test environment.', 'Report a broken environment before testing starts.'], 'autotest', 'Testing on a broken environment wastes the whole run (TM 2.6).'),
    A('deploy-wait', 'Let Full tests wait for the deploy', ['Set the expected version and a deploy wait when starting.'], 'fulltest', 'The check then waits instead of failing.'),
  ],
  bad_fix: [
    A('unit-test-with-fix', 'Ask for a test with every fix', ['Agree that each fix comes with a test that fails without it.'], 'bugs', 'A fix with its own test cannot be half done (TM 4.2).'),
    A('retest-before-close', 'Retest before closing the issue', ['Let the Flawtrace retest run before the issue is closed.'], 'fulltest', 'Fixes that did not fix are caught before release.'),
  ],
  find_fix: [
    A('weekly-triage', 'Hold a weekly defect triage', ['Once a week, go through new and old open bugs with the team.', 'Fix, schedule or close each one.'], 'bugs', 'Defects opened faster than closed pile up (TM 4.2.3).'),
  ],
  concentration: [
    A('risk-first', 'Test the hotspot services first and deeper', ['Open Risk and take the top services.', 'Give their tickets every phase, and review their changes first.'], 'risk', 'Defects cluster; effort where they cluster pays most (ITP 4.2.4, TM 4.4).'),
  ],
};

const isUp = (m) => (TARGETS[m.key] && TARGETS[m.key].better ? TARGETS[m.key].better === 'up' : m.better === 'up');

/**
 * Health of one scorecard metric: 'good' | 'watch' | 'problem' | 'unknown', with the target. Relative metrics compare
 * with the period before: 20% worse is a problem, any worsening is to watch.
 */
function health(m) {
  const t = TARGETS[m.key];
  if (!t || m.value == null) return { level: 'unknown', target: t && !t.relative ? t.target : null };
  if ((m.n || 0) < MIN_N) return { level: 'unknown', target: t.relative ? null : t.target, reason: `only ${m.n || 0} observation(s); ${MIN_N} are needed to judge` };
  if (t.relative) {
    const p = m.previous && m.previous.value;
    if (p == null || !p) return { level: 'unknown', target: null, reason: 'no earlier period to compare with' };
    const change = (m.value - p) / Math.abs(p) * (isUp(m) ? 1 : -1); // >0 better
    return { level: change <= -0.2 ? 'problem' : change < 0 ? 'watch' : 'good', target: null, change };
  }
  const up = isUp(m);
  const ok = up ? m.value >= t.target : m.value <= t.target;
  const bad = up ? m.value < t.watch : m.value > t.watch;
  return { level: ok ? 'good' : bad ? 'problem' : 'watch', target: t.target };
}

/** How far a metric is from healthy, 0..1, for ranking. */
function gap(m, h) {
  const t = TARGETS[m.key];
  if (t.relative) return Math.min(1, Math.abs(h.change || 0));
  const span = Math.abs(t.target - t.watch) || 1;
  return Math.min(1, Math.abs(m.value - t.target) / (span * 2));
}

/** The target an improvement aims at: the healthy level, or 20% better than the baseline for relative metrics. */
function targetFor(key, baseline, better) {
  const t = TARGETS[key];
  if (!t || t.relative || baseline == null) return baseline == null ? null : better === 'up' ? baseline * 1.2 : baseline * 0.8;
  return t.target;
}

/** What to improve now: the measured weaknesses, worst first. Metrics already under a pilot are marked. */
function diagnose(scorecard, active = []) {
  const busy = new Set(active.map((i) => i.metric));
  const all = scorecard.groups.flatMap((g) => g.metrics.map((m) => ({ ...m, groupTitle: g.title })));
  const out = [];
  for (const m of all) {
    const h = health(m);
    if (h.level !== 'problem' && h.level !== 'watch') continue;
    if (!ACTIONS[m.key]) continue;
    const g = gap(m, h);
    out.push({
      metric: m.key, label: m.label, group: m.groupTitle, unit: m.unit, value: m.value, n: m.n, target: h.target, level: h.level,
      better: isUp(m) ? 'up' : 'down', trend: m.trend, detail: m.detail || '', ref: m.ref,
      score: (h.level === 'problem' ? 1 : 0.5) + g + (m.trend === 'worse' ? 0.3 : 0),
      inPilot: busy.has(m.key),
      actions: ACTIONS[m.key].map(({ key, title, why }) => ({ key, title, why })),
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** The verdict of a pilot from the baseline, the target and the value measured since the start. */
function verdict(rec, now) {
  const due = now >= rec.checkAt;
  const cur = rec.current || { value: null, n: 0 };
  if (!due) return { state: 'running', text: `Day ${Math.min(rec.days, Math.max(1, Math.ceil((now - rec.startedAt) / DAY)))} of ${rec.days}.` };
  if (cur.value == null || (cur.n || 0) < MIN_N) {
    const late = now >= rec.startedAt + rec.days * 3 * DAY;
    return late ? { state: 'inconclusive', text: `Not enough data after ${Math.round((now - rec.startedAt) / DAY)} days (${cur.n || 0} of ${MIN_N} observations). The pilot cannot be judged.` }
      : { state: 'waiting', text: `The time is up but there are only ${cur.n || 0} of ${MIN_N} observations. The check waits for more data.` };
  }
  const up = rec.better === 'up';
  const b = rec.baseline.value, v = cur.value, t = rec.target;
  const moved = b == null ? 0 : up ? v - b : b - v;
  const need = b == null || t == null ? null : up ? t - b : b - t;
  if (t != null && (up ? v >= t : v <= t)) return { state: 'improved', text: 'The target is reached.' };
  if (need != null && need > 0 && moved >= need / 2) return { state: 'partly', text: 'Better, more than halfway to the target.' };
  if (moved > 0) return { state: 'slightly', text: 'Slightly better, far from the target.' };
  return { state: 'not-improved', text: moved < 0 ? 'Worse than before the pilot.' : 'No change against the baseline.' };
}

/**
 * The store. deps: { file, measure(key, period) -> {value,n}, now? }. Records are kept forever, as the learning log
 * (ITP 6.6).
 */
function create(deps) {
  const now = deps.now || Date.now;
  let list = [];
  try { list = JSON.parse(fs.readFileSync(deps.file, 'utf8')); if (!Array.isArray(list)) list = []; } catch (_) { list = []; }
  const save = () => { try { require('./safe-write').safeWrite(deps.file, JSON.stringify(list)); } catch (_) { /* kept in memory */ } };
  const err = (status, message) => Object.assign(new Error(message), { status });
  const active = () => list.filter((r) => r.status === 'active');

  function refresh(rec) {
    if (rec.status !== 'active') return rec;
    const t = now();
    rec.current = deps.measure(rec.metric, { from: rec.startedAt, to: t + 1 });
    rec.verdict = verdict(rec, t);
    return rec;
  }

  /** Starts a pilot. Only a diagnosed weakness, an action of its catalogue and one of the offered lengths are accepted. */
  function start({ metric, action, days }, scorecard) {
    const diag = diagnose(scorecard, active()).find((x) => x.metric === metric);
    if (!diag) throw err(400, 'Only a metric the diagnosis shows as weak can be improved. Pick one from the list.');
    if (diag.inPilot) throw err(409, 'This metric already has a pilot running. Check it first.');
    if (active().length >= MAX_ACTIVE) throw err(409, `At most ${MAX_ACTIVE} improvements run at once, so their effects stay apart. Check one first.`);
    const act = (ACTIONS[metric] || []).find((a) => a.key === action);
    if (!act) throw err(400, 'Pick one of the offered actions.');
    const d = Number(days);
    if (!PILOT_DAYS.includes(d)) throw err(400, `Pick ${PILOT_DAYS.join(', ')} days.`);
    const t = now();
    // The baseline is the value the user saw when choosing: the diagnosis window, frozen now.
    const per = (scorecard && scorecard.period) || {};
    const baseline = { value: diag.value, n: diag.n, from: per.from != null ? per.from : t - 90 * DAY };
    if (baseline.value == null) throw err(409, 'The metric has no value yet, so there is no baseline to compare with.');
    const rec = {
      id: crypto.randomBytes(6).toString('hex'), metric, label: diag.label, unit: diag.unit, better: diag.better, ref: diag.ref,
      action: act.key, title: act.title, steps: act.steps, tab: act.tab, why: act.why,
      days: d, startedAt: t, checkAt: t + d * DAY,
      baseline: { value: baseline.value, n: baseline.n, from: baseline.from, to: t },
      target: targetFor(metric, baseline.value, diag.better),
      status: 'active', current: null, verdict: null, decision: null,
    };
    list.unshift(rec); save();
    return refresh(rec);
  }

  /**
   * The user's decision after the verdict: keep (the action becomes the standard), retry (end it and pick another
   * action), stop (with a listed reason, any time). Keep and retry wait for a verdict.
   */
  function decide(id, { decision, reason }) {
    const rec = list.find((r) => r.id === id);
    if (!rec) throw err(404, 'Not found');
    if (rec.status !== 'active') throw err(409, 'This improvement is already closed.');
    refresh(rec);
    const judged = ['improved', 'partly', 'slightly', 'not-improved', 'inconclusive'].includes(rec.verdict.state);
    if (decision === 'keep' || decision === 'retry') {
      if (!judged) throw err(409, rec.verdict.state === 'waiting' ? 'The check is still waiting for data.' : `Decide after the check on ${new Date(rec.checkAt).toISOString().slice(0, 10)}.`);
      if (decision === 'keep' && !['improved', 'partly'].includes(rec.verdict.state)) throw err(409, 'The pilot did not get the metric at least halfway to the target, so it cannot become the standard. Try another action or stop.');
      rec.status = decision === 'keep' ? 'kept' : 'replaced';
    } else if (decision === 'stop') {
      if (!STOP_REASONS.includes(reason)) throw err(400, 'Pick one of the listed reasons.');
      rec.status = 'stopped'; rec.reason = reason;
    } else throw err(400, 'Unknown decision');
    rec.result = { ...rec.current, verdict: rec.verdict.state, text: rec.verdict.text };
    rec.decision = decision; rec.endedAt = now();
    save();
    return rec;
  }

  function view(scorecard) {
    active().forEach(refresh);
    return {
      diagnosis: diagnose(scorecard, active()),
      active: active(),
      history: list.filter((r) => r.status !== 'active').slice(0, 50),
      limits: { maxActive: MAX_ACTIVE, days: PILOT_DAYS, minN: MIN_N, stopReasons: STOP_REASONS },
    };
  }
  return { start, decide, view, list: () => list };
}

module.exports = { create, diagnose, health, verdict, targetFor, TARGETS, ACTIONS, MAX_ACTIVE, PILOT_DAYS, MIN_N, STOP_REASONS };
