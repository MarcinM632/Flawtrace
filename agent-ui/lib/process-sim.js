// The mock run of the System map: plays one task through the flow on the board, by the same rules as the Full test
// pipeline (lib/pipeline.js), without calling a model and without spending anything. It shows the order and what
// happens to each step, never times or costs (those would be invented). The flow may be the current process or a
// draft with the user's own steps (lib/process-draft.js apply()).
//
// Rules taken from the pipeline: a step not selected is skipped (test analysis is picked per test); BLOCKED at the
// review pauses the test; the whitebox runs only when the change is in the code; an old version pauses unless the test
// waits for the deploy; the API track needs a test environment and the UI track a page address; the
// environment check runs before the tracks and pauses when the environment is down; the
// verifier checks every agent report (UI reports are checked by the app); confirm waits for you only when something
// failed, else it closes by itself; autotests are written only on request.

/** Ready-made scenarios. Each sets some of the switches; the rest keep their defaults (DEFAULTS). */
const SCENARIOS = [
  { id: 'pass', name: 'Everything passes', set: {} },
  { id: 'blocked', name: 'The task is BLOCKED at the review', set: { review: 'blocked' } },
  { id: 'rework', name: 'The review asks for rework, the test goes on', set: { review: 'rework' } },
  { id: 'api-defect', name: 'A defect found through the API', set: { api: 'defect' } },
  { id: 'ui-defect', name: 'A defect visible on the page', set: { ui: 'defect', pageAddress: true } },
  { id: 'no-code', name: 'The change is not in the code yet', set: { codeChange: false } },
  { id: 'env-down', name: 'The test environment is down', set: { env: 'down' } },
  { id: 'old-version', name: 'An old version is deployed', set: { env: 'old' } },
  { id: 'old-version-wait', name: 'An old version, and the test waits for the deploy', set: { env: 'old', waitDeploy: true } },
];
const DEFAULTS = { review: 'ok', codeChange: true, whiteboxAgent: true, analysis: false, environment: true, pageAddress: false, env: 'ok', waitDeploy: false, api: 'pass', ui: 'pass', confirmDefects: true, autotests: false, custom: {} };
const AGENT_STEPS = new Set(['static', 'whitebox', 'analysis', 'design', 'api']);

/** The switches of a scenario: the preset's, then the ones the user changed. */
function scenarioOf(input) {
  const s = input && typeof input === 'object' ? input : {};
  const preset = SCENARIOS.find((x) => x.id === s.preset) || SCENARIOS[0];
  const pick = (k, ok) => (ok(s[k]) ? s[k] : undefined);
  /** @type {any} */
  const out = { ...DEFAULTS, ...preset.set };
  const set = (k, v) => { if (v !== undefined) out[k] = v; };
  set('review', pick('review', (v) => ['ok', 'rework', 'blocked'].includes(v)));
  for (const k of ['codeChange', 'whiteboxAgent', 'analysis', 'environment', 'pageAddress', 'waitDeploy', 'confirmDefects', 'autotests']) set(k, pick(k, (v) => typeof v === 'boolean'));
  set('env', pick('env', (v) => ['ok', 'down', 'old'].includes(v)));
  set('api', pick('api', (v) => ['pass', 'defect', 'broken'].includes(v)));
  set('ui', pick('ui', (v) => ['pass', 'defect', 'broken', 'partial'].includes(v)));
  const custom = {};
  if (s.custom && typeof s.custom === 'object') for (const [k, v] of Object.entries(s.custom)) if (v === 'pass' || v === 'fail') custom[String(k).slice(0, 60)] = v;
  out.custom = custom;
  out.preset = preset.id;
  return out;
}

/**
 * Plays the flow. nodes: the flow's nodes (col, id, kind, off, custom, stopsOnFail, name). Returns { events, final,
 * outcome, scenario }: events are { tick, id, status, note } in order (a tick is one moment on the board; steps of one
 * column share a tick, the environment check comes before the tracks), final is the last status of every step.
 * Statuses: done, skipped, failed, paused, waiting, notReached; the verifier is 'checking' while reports come in.
 */
function simulate(nodes, input) {
  const sc = scenarioOf(input);
  const list = (nodes || []).filter((n) => n.col != null);
  const cols = [];
  for (const n of list) (cols[n.col] = cols[n.col] || []).push(n);
  const has = (id) => list.some((n) => n.id === id && !n.off);
  const verifier = (nodes || []).find((n) => n.id === 'verifier');
  const events = [];
  const final = {};
  // failures: what reaches confirmation; late: failures of draft steps placed after it, which nobody confirms.
  // unsure: track runs that broke or ran only in part; confirm waits for you to read them, but nothing of them is filed.
  let tick = 0, stopped = null, failures = 0, unsure = 0, late = 0, confirmed = false, reports = 0;
  const verifierOn = !!verifier && !verifier.off && verifier.ready !== false;
  const emit = (id, status, note) => { events.push({ tick, id, status, note }); final[id] = status; };
  const apiRuns = has('api') && sc.environment;
  const uiRuns = has('ui') && sc.pageAddress;

  const run = (n) => {
    if (n.off) return emit(n.id, 'skipped', 'Taken out of this process.');
    if (n.custom) return runCustom(n);
    switch (n.id) {
      case 'sources': return emit(n.id, 'done', 'The knowledge base, the ticket, the code and the API contracts are read.');
      case 'static':
        reports++;
        if (sc.review === 'blocked') { emit(n.id, 'paused', 'BLOCKED: the task cannot be tested as written. The test stops until you decide.'); stopped = n.name; return; }
        return emit(n.id, 'done', sc.review === 'rework' ? 'NEEDS REWORK: the findings go on to the next phases as questions.' : 'TASK OK: consistent, possible and complete.');
      case 'whitebox':
        if (!sc.codeChange) return emit(n.id, 'skipped', 'The change is not in the code yet, so there is nothing to follow.');
        if (!sc.whiteboxAgent) return emit(n.id, 'skipped', 'Its agent is not available in this install, so the test goes on without it.');
        reports++; return emit(n.id, 'done', 'The change is traced through the code, with what it breaks outside.');
      case 'analysis':
        if (!sc.analysis) return emit(n.id, 'skipped', 'Not picked for this Full test: it is chosen per test.');
        reports++; return emit(n.id, 'done', 'Strategy, test conditions with priority and the coverage matrix.');
      case 'design': reports++; return emit(n.id, 'done', 'Checks designed and split into what the API and the page can verify.');
      case 'env':
        if (!apiRuns && !uiRuns) return emit(n.id, 'skipped', 'No track will run, so there is nothing to check.');
        if (sc.env === 'down') { emit(n.id, 'paused', 'The environment does not answer: retry, continue or stop.'); stopped = n.name; return; }
        if (sc.env === 'old' && !sc.waitDeploy) { emit(n.id, 'paused', 'An old version is deployed: retry, continue or stop. Set a deploy wait in Full test to wait for it instead.'); stopped = n.name; return; }
        return emit(n.id, 'done', sc.env === 'old' ? 'An old version was deployed: waited for the new one, then go.' : 'Up, signed in, the right version.');
      case 'api':
        if (!sc.environment) return emit(n.id, 'skipped', 'No test environment connected.');
        reports++;
        if (sc.api === 'defect') { failures++; return emit(n.id, 'failed', 'A check failed, with the call that proves it.'); }
        if (sc.api === 'broken') { unsure++; return emit(n.id, 'failed', 'The run broke before it ended: confirmation waits for you to read what it did.'); }
        return emit(n.id, 'done', 'Every check passed, each with its call.');
      case 'ui':
        if (!sc.pageAddress) return emit(n.id, 'skipped', 'No page address given.');
        if (sc.ui === 'defect') { failures++; return emit(n.id, 'failed', 'A step failed, with its screenshot.'); }
        if (sc.ui === 'broken') { unsure++; return emit(n.id, 'failed', 'The run broke before it ended: confirmation waits for you to read what it did.'); }
        if (sc.ui === 'partial') { unsure++; return emit(n.id, 'done', 'Only part of the steps ran: confirmation waits for you to see what was not checked.'); }
        return emit(n.id, 'done', 'Every step passed, with screenshots.');
      case 'confirm':
        confirmed = true;
        if (!apiRuns && !uiRuns && !failures) return emit(n.id, 'done', 'No track ran, so it closed by itself.');
        if (!failures && !unsure) return emit(n.id, 'done', 'Everything passed, so it closed by itself.');
        emit(n.id, 'waiting', failures ? `${failures === 1 ? 'One result waits' : failures + ' results wait'} for you.` : 'A track did not finish: it waits for you to read it.');
        tick++;
        return emit(n.id, 'done', sc.confirmDefects ? 'You confirmed the results.' : 'You did not confirm them: nothing is filed.');
      case 'defects':
        return failures && sc.confirmDefects ? emit(n.id, 'done', `${failures === 1 ? 'One defect' : failures + ' defects'} filed, to Jira when you ask.`) : emit(n.id, 'skipped', 'Nothing to file.');
      case 'autotests':
        if (!sc.autotests) return emit(n.id, 'skipped', 'Only on request.');
        // Written per layer from a finished API or UI run once confirm is done, whatever was decided about its results.
        // UI autotests come only from a UI run that passed in full (lib/ui-test.js acceptBlocker).
        return (apiRuns && sc.api !== 'broken') || (uiRuns && sc.ui === 'pass') ? emit(n.id, 'done', 'Written from the confirmed runs of the tracks.') : emit(n.id, 'skipped', apiRuns || uiRuns ? 'No track run that can be turned into autotests: an API run that ended, or a UI run that passed in full.' : 'No API or UI run to write them from.');
      case 'docs': return emit(n.id, 'done', 'A draft built from the data, without a model.');
      default: return emit(n.id, 'done', '');
    }
  };
  const runCustom = (n) => {
    if (n.kind === 'human') {
      emit(n.id, 'waiting', n.gate || 'Waits for your decision.');
      tick++;
      return emit(n.id, 'done', 'You decided.');
    }
    if (n.kind === 'output') return emit(n.id, 'done', n.gives || 'Made from the results.');
    if (n.kind === 'agent') reports++;
    if (sc.custom[n.id] === 'fail') {
      if (confirmed) late++; else failures++;
      emit(n.id, 'failed', n.stopsOnFail ? 'Failed, and this step stops the test.' : confirmed ? 'Failed after confirmation: nobody confirms it.' : 'Failed: goes to confirmation with the others.');
      if (n.stopsOnFail) stopped = n.name;
      return;
    }
    return emit(n.id, 'done', n.gives || 'Passed.');
  };

  for (const col of cols) {
    if (!col) continue;
    if (stopped) { for (const n of col) emit(n.id, 'notReached', ''); continue; }
    // The environment check (and any check placed with it) goes before the tracks of its column.
    const first = col.filter((n) => n.id === 'env'), rest = col.filter((n) => n.id !== 'env');
    if (first.length) {
      tick++; first.forEach(run);
      if (stopped) { for (const n of rest) emit(n.id, 'notReached', ''); continue; }
    }
    tick++;
    const before = reports;
    rest.forEach(run);
    if (verifierOn && reports > before && col.some((n) => AGENT_STEPS.has(n.id) || (n.custom && n.kind === 'agent'))) {
      emit('verifier', 'checking', `Checks ${reports - before === 1 ? 'the report' : reports - before + ' reports'} against the sources.`);
    }
  }
  if (verifier) {
    tick++;
    if (!verifierOn) emit('verifier', 'skipped', 'The verifier is turned off in this install.');
    else if (reports) emit('verifier', 'done', `${reports === 1 ? 'One report' : reports + ' reports'} checked against their sources${stopped ? ' before the pause' : ''}.`);
    else emit('verifier', 'skipped', 'No agent report to check.');
  }
  const lateText = late ? ` ${late === 1 ? 'One step' : late + ' steps'} after confirmation failed, unconfirmed.` : '';
  const outcome = stopped ? { status: 'paused', text: `Paused at ${stopped}.` }
    : late && !failures ? { status: 'failed', text: 'Finished:' + lateText }
    : failures && sc.confirmDefects ? { status: 'failed', text: `Finished: ${failures === 1 ? 'one defect' : failures + ' defects'} found and confirmed.` }
    : failures ? { status: 'done', text: 'Finished: the failures were not confirmed.' }
    : unsure ? { status: 'partial', text: 'Finished: nothing confirmed as a defect, but a track did not finish, so not everything was checked.' }
    : { status: 'done', text: 'Finished: everything passed.' };
  if (late && failures && !stopped) Object.assign(outcome, { status: 'failed', text: outcome.text + lateText });
  return { events, final, outcome, scenario: sc, ticks: tick };
}

module.exports = { SCENARIOS, DEFAULTS, scenarioOf, simulate };
