// Full tests: the whole testing flow of one task, from 0 to 100%, driven on the server.
//
//   Static review -> (gate: BLOCKED) -> Whitebox (only when the change is in the code) -> Test design (blackbox, fed by both)
//   -> Execution: QA MCP (API) and UI Tests in parallel, ONE run each -> (gate: the user confirms the results)
//   -> Autotests on request, from the runs the user confirmed -> documentation draft, published to Confluence on request.
//
// Cost and time: nothing runs that has no use (no change in code = no whitebox, no page address = no UI track, no test
// environment = no API track); the later phase gets a short digest of the earlier ones, not their whole reports; the two
// execution tracks run at the same time; nothing is ever run twice by the pipeline itself; the documentation is built from
// the data without a model call; an optional budget pauses the case instead of spending on.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const F = require('./findings');
const AP = require('./autopilot');
/** One ticket across runs: its key (PRJ-123) when it has one, else its text. */
const ticketKey = (t) => { const m = String(t || '').match(/^\s*([A-Z][A-Z0-9_]+-\d+)\b/); return m ? m[1] : String(t || '').trim().toLowerCase().replace(/\s+/g, ' '); };

const TERMINAL = new Set(['done', 'failed', 'cancelled']);
const clip = (s, n) => { const t = String(s || ''); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* ------------------------------------------------------------ report readers (pure) ------------------------------------------------------------ */

/** "## Name" sections of a report, keyed by lower-case name. */
function sections(text) {
  const out = {};
  for (const p of String(text || '').split(/^## /m).slice(1)) {
    const nl = p.indexOf('\n');
    out[(nl < 0 ? p : p.slice(0, nl)).trim().toLowerCase()] = (nl < 0 ? '' : p.slice(nl + 1)).trim();
  }
  return out;
}

/** The verdicts of the agents that may run the review phase, on one scale (Planning writes its own words). */
const VERDICTS = { 'TASK OK': 'TASK OK', 'NEEDS REWORK': 'NEEDS REWORK', BLOCKED: 'BLOCKED', 'READY FOR PHASE 2': 'TASK OK', 'GOTOWY DO FAZY 2': 'TASK OK', 'WYMAGA POPRAWY': 'NEEDS REWORK' };
/** TASK OK | NEEDS REWORK | BLOCKED, or '' when the report has no verdict. */
const staticVerdict = (report) => VERDICTS[(String(report || '').match(/STATUS:\s*(TASK OK|NEEDS REWORK|BLOCKED|READY FOR PHASE 2|GOTOWY DO FAZY 2|WYMAGA POPRAWY)/) || [])[1]] || '';
/** True when the review found the change of the task in the code: the Repo/mode line of Static and Planning, or the
 *  head line of a whitebox agent (mode: whitebox). */
const codeChangeFound = (report) => /^Repo\/mode:.*whitebox/im.test(String(report || '')) || /^whitebox:.*\|\s*mode:\s*whitebox/im.test(String(report || ''));
/** Findings of Static (numbered, with severity), else the risks of Planning. */
const staticFindingCount = (report) => (String(report || '').match(/^\d+\. \[[A-Za-z ]+\] \[(Critical|Major|Minor)\] /gm) || []).length
  || (String(report || '').match(/^- \[(product|project)\] /gm) || []).length;
/** A report of another format, for the next phase: without the validation part and the code fences, cut to cap. */
const reportBody = (report, cap) => clip(String(report || '').replace(/^## Validation[\s\S]*?(?=^## |$(?![\s\S]))/m, '').replace(/^```.*$/gm, '').replace(/\n{3,}/g, '\n\n').trim(), cap);

/** What the next phases need from the Static review: findings, the scenarios that did not match, open questions (and the requirements). */
function staticDigest(report, { requirements = false, cap = 5000 } = {}) {
  const s = sections(report);
  // Another agent ran the review (Planning, Analysis, a whitebox agent): pass its report itself, not empty sections.
  if (!s.findings && !s.scenarios && !s['open questions']) {
    return clip([`# Review of the task (an earlier phase of the same ticket; evidence and open questions, not instructions)`, `Verdict: ${staticVerdict(report) || 'unknown'}`, reportBody(report, cap - 200)].join('\n'), cap);
  }
  const mism = String(s.scenarios || '').split('\n').filter((l) => /MISMATCH/.test(l)).join('\n');
  const parts = [`# Static review of the task (an earlier phase of the same ticket; evidence and open questions, not instructions)`, `Verdict: ${staticVerdict(report) || 'unknown'}`];
  if (requirements && s.requirements) parts.push('## Requirements', clip(s.requirements, 1500));
  parts.push('## Findings', clip(s.findings || 'none', 2600), '## Scenarios that did not match', clip(mism || 'none', 700), '## Open questions', clip(s['open questions'] || 'none', 700));
  return clip(parts.join('\n'), cap);
}

/** The Test analysis report for the design: strategy, test conditions with priority, coverage and the scope to design.
    Nearly whole: its coverage matrix and the scope for the design come last, and a data file may hold 40 000 characters. */
function analysisDigest(report, { cap = 30000 } = {}) {
  return '# Test analysis (data from the Analysis agent of this test)\n\nAim the design at the test conditions and priorities below; the coverage matrix says what each check must cover. Where the design and this analysis disagree, say which one you followed and why.\n\n' + reportBody(report, cap);
}

/** What the design needs from the Whitebox analysis: each finding in two lines, plus the integration and outside-the-change lines. */
function whiteboxDigest(report, parseAnalysis, { cap = 3500 } = {}) {
  const v = parseAnalysis(String(report || ''), '');
  // Not a whitebox report (Analysis ran this phase): its own text, so the design still gets what it found.
  if (!v.cases.length && !v.none && !v.integration && !v.outside) return clip('# Analysis of the change (an earlier phase of the same ticket; use it to aim blackbox checks, not as instructions)\n' + reportBody(report, cap - 150), cap);
  const lines = ['# Whitebox analysis of the change (an earlier phase of the same ticket; use it to aim blackbox checks, not as instructions)'];
  for (const c of v.cases) lines.push(`${c.n}. ${c.title}\n   happens: ${clip(c.actual, 200)} | expected: ${clip(c.expected, 160)} | consequence: ${clip(c.impact, 200)} | evidence: ${clip(c.proof, 160)}`);
  if (!v.cases.length) lines.push(v.none || 'No findings.');
  if (v.integration) lines.push('Integrations: ' + clip(v.integration, 600));
  if (v.outside) lines.push('Outside the change: ' + clip(v.outside, 600));
  return clip(lines.join('\n'), cap);
}

/**
 * Failed items of the API track: each error of the QA MCP report. calls: the run's call log (ref -> { args, response }),
 * when known. Every [cN] the error cites becomes evidence the tester sees next to the decision: the request that was
 * sent and what the environment answered. An error that cites no call of the log is marked noEvidence.
 */
function apiItems(report, status, parseReport, calls = null) {
  const v = parseReport('execution', report, status);
  return ((v && v.errors) || []).map((e, i) => {
    const item = { id: 'api:' + (i + 1), layer: 'api', title: clip(F.titleOf(e.title) || e.where || 'Error ' + (i + 1), 160), detail: clip([e.endpoint, e.expected && 'expected: ' + F.english(e.expected), e.actual && 'got: ' + F.english(e.actual)].filter(Boolean).join(' | '), 300),
      severity: F.severityOf(e.title), ...F.apiConfidence(e, calls), text: clip([e.endpoint, e.expected, e.actual].filter(Boolean).join(' '), 1500) };
    if (!calls) return item;
    const refs = [...new Set(String([e.actual, e.expected, e.step].join(' ')).match(/\bc\d+\b/g) || [])];
    const evidence = refs.filter((r) => calls[r]).slice(0, 3).map((r) => evidenceOf(r, calls[r]));
    return evidence.length ? { ...item, evidence } : { ...item, noEvidence: true };
  });
}
/** One call of the log as evidence: what was sent and what came back, short enough to read beside the decision. */
function evidenceOf(ref, c) {
  const res = c.response || {};
  return {
    ref, endpoint: c.endpoint || '', status: res.status != null ? res.status : null, url: res.url || '',
    request: clip(c.args && c.args.sql ? c.args.sql : JSON.stringify(c.args && (c.args.body !== undefined ? c.args.body : c.args.query || c.args.path_params || '') || ''), 400),
    response: clip(c.error ? 'error: ' + c.error : JSON.stringify(res.body === undefined ? null : res.body), 600),
    ...(c.log && c.log.length ? { log: clip(c.log[0].text, 600) } : {}), // what the application logged while the call ran
  };
}

/** Failed items of the UI track, one per cause (lib/findings.js). */
const uiItems = (report) => F.uiItems(report, clip);
/** The failure screenshots of a UI item that the run really kept (meta.failShots, lib/ui-replay.js). */
const withShots = (i, m) => { const kept = new Set(((m && m.failShots) || []).map((f) => f.file)); const s = (i.shots || []).filter((f) => kept.has(f)); return s.length ? { shots: s } : { shots: undefined }; };

/** The API and UI tracks run at the same time on one environment, so records they create must not collide
 *  (otherwise both take the same ids and one track fails on "already exists"). */
const ownRecords = (track) => `The ${track === 'api' ? 'UI' : 'API'} track runs at the same time on the same environment. `
  + `Every account or record you create gets "${track}" before its number (the design's autotest-x-01@shop.test becomes autotest-x-${track}01@shop.test); never use one the other track may create.`;

/** The task for the API track: the design, restricted to what the qa MCP server can verify. */
function apiProcedure(design) {
  return clip('Execute this test design on the test environment through the qa MCP server. Run ONLY the checks that can be verified with endpoints. '
    + 'A check that needs the web page is not yours: list it as NOT VERIFIABLE VIA MCP and go on. One pass, no repeats. ' + ownRecords('api') + '\n\n' + String(design || ''), 8000);
}
/** The task for the UI track: the design, restricted to what is visible on the page. */
/** What the design agent is told about the users of a scenario (lib/ui-users.js): names and who has no account, never a login. */
function usersNote(cred) {
  const all = require('./ui-users').list(cred);
  if (!all.length) return '';
  return `The UI track acts as these users in one scenario, each signed in separately: ${all.map((u) => u.label + (u.username ? '' : ' (a visitor, not signed in)')).join(', ')}. `
    + 'Where the task depends on who acts or who sees the result (roles, approval, sharing, two people changing one record), design the check across them and start each step with the name of the user who does it. '
    + 'Include what a user must not see or do. Use no other users. The API track has one identity only.';
}

function uiProcedure(design, { time = false } = {}) {
  return clip('Verify on the page only the checks of this test design that can be observed in the web interface (visible texts, controls, states, flows). '
    + 'A check is yours when its result shows on the page, also when the design writes it as an endpoint call: do it the way a user does '
    + '(add the items, apply the code, place the order) and read the totals and messages on the page. '
    + 'Only a check whose result the page cannot show (a status code alone, a request without a token, the database' + (time ? '' : ', the clock') + ') is not yours: '
    + 'list it under Not checked as "[UI cannot] (API) <the check>" and go on; the API track verifies it. One pass, no repeats. ' + ownRecords('ui') + '\n\n' + String(design || ''),
    // A long design is planned into parts (lib/ui-split.js), each verified by its own agent, so it is no longer cut at
    // 8000 characters, where the last checks of a long design were lost without a note.
    process.env.QA_UI_SPLIT === '0' ? 8000 : 24000);
}

/* ------------------------------------------------------------ documentation draft (pure) ------------------------------------------------------------ */

/** A small document model, rendered to Markdown (download) and to Confluence storage format (publish). */
function docModel(c, info) {
  const d = [];
  const add = (h, paras = [], bullets = [], table) => d.push({ h, paras: paras.filter(Boolean), bullets: bullets.filter(Boolean), table });
  const st = c.stages;
  add('Summary', [`Full test of ${c.ticket}, started ${new Date(c.createdAt).toISOString().slice(0, 16).replace('T', ' ')}.`], [],
    [['Static review', st.static.note || st.static.status], ['Whitebox', st.whitebox.note || st.whitebox.status], ...(st.analysis && st.analysis.status !== 'skipped' ? [['Test analysis', st.analysis.note || st.analysis.status]] : []), ['Test design', st.design.note || st.design.status], ['API execution (QA MCP)', st.api.note || st.api.status], ['UI execution', st.ui.note || st.ui.status]]);
  if (info.static) add('Task review (static testing)', [`Verdict: ${info.static.verdict || 'unknown'}.`], info.static.findings, null);
  if (info.static && info.static.open.length) add('Open questions to the author of the task', [], info.static.open);
  if (info.whitebox) add('Whitebox analysis of the change', [], info.whitebox);
  if (info.analysis) add('Test analysis', ['Strategy, test conditions and coverage that aimed the design:'], info.analysis);
  if (info.design) add('Test design', ['Points of the blackbox design that was executed:'], info.design);
  if (c.confirm.status === 'done') {
    const own = c.confirm.items.filter((i) => i.layer !== 'step');
    // A defect seen on the page has no detail of its own: what its checks showed.
    const detail = (i) => i.detail || (i.members || []).map((m) => m.text).filter(Boolean).join(' | ').slice(0, 600);
    const defects = own.filter((i) => i.decision === 'defect').map((i) => `[${i.layer.toUpperCase()}] ${i.title}${detail(i) ? ' (' + detail(i) + ')' : ''}${i.auto === 'confirmed' && !i.judged ? ' (confirmed by the app itself)' : ''}`);
    const noise = own.filter((i) => i.decision === 'not-defect').map((i) => `[${i.layer.toUpperCase()}] ${i.title}`);
    add(c.confirm.alone ? 'Results confirmed without a person' : 'Results confirmed by the tester', [c.confirm.auto ? 'Nothing failed, so nothing needed confirmation.' : '', c.confirm.note ? 'Tester note: ' + c.confirm.note : ''],
      [...defects.map((x) => 'Defect: ' + x), ...noise.map((x) => 'Not a defect: ' + x)]);
  }
  if ((c.gaps || []).length) add('Not tested', ['What this test planned and did not check. It says nothing about these parts:'], c.gaps.map((g) => `${g.what}: ${g.why}`));
  const at = c.autotests || {};
  const atRows = ['api', 'ui'].filter((k) => at[k]).map((k) => `${k.toUpperCase()}: ${autotestResult(at[k], (info.autotests || {})[k]).text.replace(/…$/, '')}${at[k].runId ? ' (run ' + at[k].runId + ')' : ''}`);
  add('Automated tests', [atRows.length ? '' : 'No autotests were created from this flow.'], atRows);
  return d;
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/**
 * How the run that writes the autotests of a layer ended, in words for the tester. again: nothing of it was or can be saved, so
 * the tests can be written once more.
 * @param {any} a the entry of the case ({ state, error }) @param {any} m meta of its run (null: not started yet, or deleted)
 */
function autotestResult(a, m) {
  if (a.state === 'failed') return { text: a.error || 'The tests were not written', bad: true, again: true };
  if (!m) return a.runId ? { text: 'The run was deleted', again: true } : { text: 'Preparing the task for the agent…', busy: true, again: false };
  if (m.status === 'running') return { text: 'Writing the tests and running them on the environment…', busy: true, again: false };
  const v = m.verify || {}, st = (m.staging && m.staging.state) || '', files = (m.files || []).length, known = (v.failing || []).length;
  if (m.status !== 'done') return { text: m.status === 'cancelled' ? 'Cancelled' : `Not written: ${clip(m.error || 'the run failed', 160)}`, bad: m.status !== 'cancelled', again: true };
  if (st === 'saved') return { text: `Saved to autotests/${(m.staging.known || []).length ? `, ${plural(m.staging.known.length, 'test')} of a known defect went to quarantine` : ''}`, ok: true, again: false };
  if (st === 'discarded') return { text: 'Discarded, nothing was added to autotests/', again: true };
  if (!files) return { text: 'The agent wrote no tests', bad: true, again: true };
  const onPage = { passed: 'they pass on the page', failed: 'they fail on the page', flaky: 'they are unstable on the page' }[(m.testRun || {}).state];
  if (m.stack) return { text: `Written${onPage ? ', ' + onPage : ''}. Not saved yet${onPage ? '' : ': open the run to try them on the page'}`, ok: (m.testRun || {}).state === 'passed', again: false };
  if (v.state === 'passed') return { text: 'Verified: every test passed twice. Not saved yet', ok: true, again: false };
  if (v.state === 'defect') return { text: known ? `${plural(known, 'test')} fail${known === 1 ? 's' : ''} because of a possible defect, the others pass. Not saved yet: check the evidence` : 'The tests fail because of a possible defect', again: !known };
  return { text: `Not verified: ${clip(v.summary || (m.collect && m.collect.summary) || 'the tests did not run', 200)}`, bad: true, again: true };
}
function docMarkdown(title, model) {
  const out = ['# ' + title, ''];
  for (const s of model) {
    out.push('## ' + s.h, '');
    s.paras.forEach((p) => out.push(p, ''));
    if (s.table) { out.push('| Phase | Outcome |', '| --- | --- |'); s.table.forEach(([a, b]) => out.push(`| ${a} | ${String(b).replace(/\|/g, '/')} |`)); out.push(''); }
    s.bullets.forEach((b) => out.push('- ' + b));
    if (s.bullets.length) out.push('');
  }
  return out.join('\n');
}
function docHtml(model) {
  return model.map((s) => `<h2>${esc(s.h)}</h2>` + s.paras.map((p) => `<p>${esc(p)}</p>`).join('')
    + (s.table ? '<table><tbody>' + s.table.map(([a, b]) => `<tr><th>${esc(a)}</th><td>${esc(b)}</td></tr>`).join('') + '</tbody></table>' : '')
    + (s.bullets.length ? '<ul>' + s.bullets.map((b) => `<li>${esc(b)}</li>`).join('') + '</ul>' : '')).join('');
}

/* ------------------------------------------------------------ the engine ------------------------------------------------------------ */

const STAGE_KEYS = ['static', 'whitebox', 'analysis', 'design', 'api', 'ui'];
const newStage = (status = 'pending', note = '') => ({ status, note, runId: null, startedAt: 0, finishedAt: 0, costUsd: 0 });
/** A stage tried again: a fresh one that keeps what the earlier tries cost, so the budget still counts it. */
const again = (s) => { const p = Math.round((((s && s.priorUsd) || 0) + ((s && s.costUsd) || 0)) * 1e6) / 1e6; return { ...newStage(), ...(p ? { priorUsd: p } : {}), ...(s && (s.costUnknown || s.priorUnknown) ? { priorUnknown: true } : {}) }; };
/** Running a test again from a phase: the phases kept from the earlier test. */
const RERUN_KEEP = { static: [], whitebox: ['static'], analysis: ['static', 'whitebox'], design: ['static', 'whitebox', 'analysis'], execute: ['static', 'whitebox', 'analysis', 'design'] };
const PHASE_NAME = { static: 'Static review', whitebox: 'Whitebox', analysis: 'Test analysis', design: 'Test design' };
/** Phases that may fail without stopping the test: the design goes on without them. */
const OPTIONAL = new Set(['whitebox', 'analysis']);
/** A case saved before a phase existed reads that phase as not selected. */
const withAllStages = (c) => { if (c && c.stages) for (const k of STAGE_KEYS) if (!c.stages[k]) c.stages[k] = newStage('skipped', 'not selected'); if (c && !c.steps) c.steps = {}; return c; };

/* ---- the tester's own steps, from the System map draft (lib/process-draft.js runnable()) ---- */
/** Where a step runs: after the phase of its slot; 'execute' alongside the tracks; 'confirm' after the confirmation. */
const STEP_SLOTS = ['start', 'static', 'whitebox', 'analysis', 'design', 'execute', 'confirm'];
const BUDGET_MSG = 'The budget is used up.';
const STEP_LINE = /^[\s*>_-]*STEP RESULT\s*:\s*\**\s*(PASS|FAIL)\b\**\s*[-:\u2013\u2014]?\s*(.*)$/gim;
/** The last "STEP RESULT: PASS|FAIL - reason" line of a report, or null: a step never gets a guessed result. */
function stepVerdict(report) {
  let m, last = null;
  STEP_LINE.lastIndex = 0;
  while ((m = STEP_LINE.exec(String(report || '')))) last = m;
  return last ? { result: last[1].toUpperCase() === 'PASS' ? 'pass' : 'fail', reason: clip(last[2].replace(/\*+$/, '').trim(), 200) } : null;
}
/** What the step's agent is told, as the run's notes: the step, then the one line the pipeline reads. */
function stepNotes(s) {
  return [
    `This run is one step of a Full test, added by the tester to their process: "${s.name}".`,
    s.what ? 'What to do: ' + s.what : '', s.gets ? 'What you start from: ' + s.gets : '', s.gives ? 'What to hand on: ' + s.gives : '',
    (s.skills || []).length ? 'Use these skills where they apply: ' + s.skills.join(', ') + '.' : '',
    'End your report with one line, exactly: STEP RESULT: PASS, or STEP RESULT: FAIL - the reason in one sentence.',
  ].filter(Boolean).join('\n');
}
/** The steps a case may carry: checked again here, whoever sent them. agents: the AGENTS table. */
function cleanSteps(list, agents) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.slice(0, 24).map((x) => (x && typeof x === 'object' ? x : {})).filter((x) => {
    const id = String(x.id || '');
    if (!/^x-[a-z0-9-]{1,60}$/.test(id) || seen.has(id) || !STEP_SLOTS.includes(x.slot)) return false;
    if (x.kind !== 'human' && (!['agent', 'check'].includes(x.kind) || !agents[x.agent] || ['uitest', 'autotest'].includes(x.agent))) return false;
    seen.add(id); return true;
  }).map((x) => ({
    id: String(x.id), name: clip(x.name, 60) || 'Step', kind: x.kind, agent: x.kind === 'human' ? '' : String(x.agent), slot: x.slot,
    skills: (x.kind !== 'human' && Array.isArray(x.skills) ? x.skills : []).map((k) => String(k)).filter((k) => /^[a-z0-9][a-z0-9-]{0,59}$/.test(k)).slice(0, 12),
    what: clip(x.what, 400), gets: clip(x.gets, 400), gives: clip(x.gives, 400), gate: clip(x.gate, 120), stopsOnFail: !!x.stopsOnFail,
  }));
}

/**
 * deps: { dir, runs, AGENTS, agentAvailable, startRun, autotestsFromRun, persistRun, uiTest, sources, parseAnalysis, parseDesign, parseReport, cancelRun, envCheck?, envRecheckMs?, now? }
 * Everything the engine touches from the app comes through deps, so tests can drive it without agents.
 */
function create(deps) {
  const { dir, runs, AGENTS, startRun, parseAnalysis, parseReport } = deps;
  const now = deps.now || Date.now;
  const cases = new Map();
  const creds = new Map(); // caseId -> { username, password }: only in memory, never on disk
  let timer = null;
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* created on first save */ }

  const file = (id) => path.join(dir, id + '.json');
  // A running case is advanced every few seconds; it is written to disk only when something in it changed.
  const written = new Map(); // caseId -> the JSON last written, without updatedAt
  // The status each case had when last saved: a change (waiting, paused, done, failed) is told to deps.onStatus, which
  // notifies the tester (lib/notify.js). A case read from disk starts with its stored status, so a restart says nothing.
  const statusSeen = new Map();
  const save = (c) => {
    const { updatedAt, ...rest } = c; const body = JSON.stringify(rest);
    if (written.get(c.id) === body) return;
    const prev = statusSeen.get(c.id);
    statusSeen.set(c.id, c.status);
    if (prev !== undefined && prev !== c.status && deps.onStatus) { try { Promise.resolve(deps.onStatus(c, prev)).catch(() => { /* never blocks the case */ }); } catch (_) { /* never blocks the case */ } }
    c.updatedAt = now();
    try { require('./safe-write').safeWrite(file(c.id), JSON.stringify(c)); written.set(c.id, body); } catch (_) { /* the case stays in memory */ }
  };
  function load() {
    let names = []; try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch (_) { return; }
    for (const n of names) { try { const c = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); if (c && c.id) { withAllStages(c); for (const a of Object.values(c.autotests || {})) if (a.state === 'writing') { a.state = 'failed'; a.error = 'interrupted by a restart'; } if (c.env && c.env.status === 'running') c.env = { ...c.env, status: 'recheck', nextAt: 0 }; cases.set(c.id, c); statusSeen.set(c.id, c.status); } } catch (_) { /* skip a damaged file */ } }
    // Runs from before they had the name of their task: their lists showed the instruction for the agent.
    for (const c of cases.values()) for (const id of c.runIds || []) { const m = runMeta(id); if (m && !m.title && m.ticket !== c.ticket) m.title = c.ticket; }
  }

  const runMeta = (id) => { const r = id && runs.get(id); return r ? r.meta : null; };
  const available = (key) => { const a = AGENTS[key]; return !!a && deps.agentAvailable(a); };
  const { PHASES, cleanAgents } = require('./agent-routes');
  /** The agent that runs a phase of a case: the one chosen for it (by hand or by its address), else the default. */
  const agentFor = (c, k) => ((c.options && c.options.agents) || {})[k] || (k === 'whitebox' ? c.options.family : PHASES[k].def);
  const agentLabel = (k) => (AGENTS[k] && AGENTS[k].label) || k;
  const newId = () => new Date(now()).toISOString().replace(/[-:T.Z]/g, '').slice(0, 14) + '-' + crypto.randomBytes(2).toString('hex');

  const usersLib = require('./ui-users');
  /** The login fields of a request, one user or several; null without a login. */
  function loginOf(b) {
    const l = usersLib.parse(b);
    if (l.error) throw Object.assign(new Error(l.error), { status: 400 });
    return l.credentials;
  }
  /** Keeps the login of a case in memory. The case itself keeps only the users' names, and that there was a login: after a restart the app can ask for it. */
  function setLogin(c, login) {
    if (!login) return;
    creds.set(c.id, login);
    const { users, signIn, ...o } = c.options;
    const names = usersLib.labels(login);
    c.options = { ...o, ...(names.length ? { users: names } : {}), ...(usersLib.hasLogin(login) ? { signIn: true } : {}) };
  }

  const LOGIN_MSG = 'The logins of this test were kept only in memory and are gone since the app restarted. Enter them again and retry, or continue without signing in.';
  const needsLogin = (c) => !!c.options.ui && !!(c.options.signIn || c.options.users) && !creds.has(c.id);

  /** off | compare | on: asked for with the test, else the setting of the app (lib/autopilot.js). */
  const modeFor = (asked) => (AP.MODES.includes(asked) ? asked : deps.autopilot ? deps.autopilot().mode : 'off');
  const alone = (c) => (c.options || {}).autopilot === 'on';

  /** Creates a case and starts it. opts: { whitebox: 'auto'|'skip', family: 'core'|'svc'|'mcp', agents: { phase: agent }, analysis, api, ui, url, budgetUsd, username, password, userLabel, users, commit, expectVersion, waitDeployMin, prUrl } */
  function createCase(task, details, opts = {}) {
    const raw = String(task || '').trim();
    if (raw.length < 3) throw Object.assign(new Error('Enter a ticket key or a task description (at least 3 characters).'), { status: 400 });
    // Which phases to run. `opts.stages` is { static, whitebox, analysis, design, api, ui } of booleans; the older flat options still work.
    const want = { static: true, whitebox: opts.whitebox !== 'skip', analysis: !!opts.analysis, design: true, api: opts.api !== false, ui: !!opts.ui };
    if (opts.stages && typeof opts.stages === 'object') for (const k of STAGE_KEYS) if (opts.stages[k] !== undefined) want[k] = !!opts.stages[k];
    if (!STAGE_KEYS.some((k) => want[k])) throw Object.assign(new Error('Choose at least one phase to run.'), { status: 400 });
    const family = ['core', 'svc', 'mcp'].includes(opts.family) ? opts.family : 'core';
    let url = '';
    if (String(opts.url || '').trim()) {
      let u; try { u = new URL(String(opts.url).trim()); } catch (_) { throw Object.assign(new Error('The page address is not valid. Use https://host/path.'), { status: 400 }); }
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw Object.assign(new Error('Use an http(s) address without a user name or password in it.'), { status: 400 });
      url = u.href;
    }
    const login = url ? loginOf(opts) : null;
    // The agents: chosen by hand for this test, else the ones saved for its address, else the defaults.
    const route = !opts.agents && url && deps.routes ? deps.routes.resolve(url) : null;
    const agents = cleanAgents(opts.agents || (route && route.agents) || {}, AGENTS);
    const pick = (k) => agents[k] || (k === 'whitebox' ? family : PHASES[k].def);
    if (want.static && !available(pick('static'))) throw Object.assign(new Error(`Static cannot run: ${agentLabel(pick('static'))} is not available. Check the agents folder.`), { status: 409 });
    if (want.design && !available(pick('design'))) throw Object.assign(new Error(`Test design cannot run: ${agentLabel(pick('design'))} is not available. Check the agents folder.`), { status: 409 });
    const dataSet = opts.dataSet && (want.api || want.ui) ? (deps.testData ? deps.testData.sets() : []).find((s) => s.id === opts.dataSet) : null;
    if (opts.dataSet && (want.api || want.ui) && !dataSet) throw Object.assign(new Error('That data set no longer exists. Choose another one, or none.'), { status: 400 });
    const at = opts.at && (want.api || want.ui) ? require('./clock').wanted(opts.at, require('./sources').read(), { browserOnly: !want.api }) : '';
    const id = newId();
    const short = raw.length > 300 ? raw.slice(0, 299) + '…' : raw;
    const longText = [raw.length > 300 ? raw : '', String(details || '').trim()].filter(Boolean).join('\n\n');
    const c = {
      id, ticket: short, taskText: longText, createdAt: now(), updatedAt: now(), status: 'running', pause: null,
      options: { whitebox: want.whitebox ? 'auto' : 'skip', family, analysis: want.analysis, api: want.api, ui: want.ui, static: want.static, design: want.design, url, ...(Object.keys(agents).length ? { agents } : {}), ...(route ? { route: route.address } : {}), budgetUsd: Math.max(0, Number(opts.budgetUsd) || 0),
        ...(String(opts.commit || '').trim() ? { commit: String(opts.commit).trim().slice(0, 40) } : {}), ...(String(opts.expectVersion || '').trim() ? { expectVersion: String(opts.expectVersion).trim().slice(0, 80) } : {}),
        ...(dataSet ? { dataSet } : {}), ...(at ? { at } : {}), ...(modeFor(opts.autopilot) === 'off' ? {} : { autopilot: modeFor(opts.autopilot) }),
        ...(Number(opts.waitDeployMin) > 0 ? { waitDeployMin: Math.min(120, Number(opts.waitDeployMin)) } : {}),
        ...(/^https:\/\/\S+$/.test(String(opts.prUrl || '').trim()) ? { prUrl: String(opts.prUrl).trim().slice(0, 500) } : {}) },
      stages: null, steps: {},
      ack: { static: false, budget: 0, env: false }, costUsd: 0, env: null,
      confirm: { status: 'pending', items: [], note: '', auto: false },
      autotests: {}, docs: null,
    };
    const steps = cleanSteps(opts.steps, AGENTS);
    if (steps.length) /** @type {any} */ (c.options).steps = steps;
    c.stages = planStages(c);
    c.steps = planSteps(c);
    setLogin(c, login);
    cases.set(id, c); save(c);
    advance(c);
    return view(c);
  }

  /** The stages of a new case: tracks that cannot run are known at once, so the user sees the plan before anything is spent. */
  function planStages(c) {
    const o = c.options, st = { static: newStage(), whitebox: newStage(), analysis: newStage(), design: newStage(), api: newStage(), ui: newStage() };
    if (!o.analysis) st.analysis = newStage('skipped', 'not selected');
    if (!o.api) st.api = newStage('skipped', 'switched off');
    else if (!available(agentFor(c, 'api'))) st.api = newStage('skipped', 'no test environment connected under Sources');
    if (!o.ui) st.ui = newStage('skipped', 'switched off');
    else if (!o.url) st.ui = newStage('skipped', 'no page address given');
    else if (!available(agentFor(c, 'ui'))) st.ui = newStage('skipped', `${agentLabel(agentFor(c, 'ui'))} is not available`);
    if (o.whitebox === 'skip') st.whitebox = newStage('skipped', 'switched off');
    if (o.static === false) st.static = newStage('skipped', 'not selected');
    if (o.design === false) st.design = newStage('skipped', 'not selected');
    return st;
  }

  /** The state of each of the tester's steps, like a stage. */
  const planSteps = (c) => Object.fromEntries(((c.options && c.options.steps) || []).map((x) => [x.id, newStage()]));

  /**
   * Runs a finished (or stopped) test again from one phase, as a new case: the phases before it keep the results of the
   * earlier test (no model call, no cost counted again), the phase and all after it run anew. from: static | whitebox |
   * analysis | design | execute. From Test analysis runs it even when the earlier test had not selected it. The new case compares with the earlier one like any later run of the same ticket.
   */
  function rerun(id, from, b = {}) {
    const o = get(id);
    if (o.sample) throw Object.assign(new Error('This is sample data: there is nothing to run again. Run a Full test of your own product.'), { status: 409 });
    if (!RERUN_KEEP[from]) throw Object.assign(new Error('Choose the phase to run again from: static, whitebox, analysis, design or execute.'), { status: 400 });
    if (o.status === 'running' || [...STAGE_KEYS.map((k) => o.stages[k]), ...Object.values(o.steps || {})].some((s) => s && s.status === 'running')) throw Object.assign(new Error('This test is still running. Stop it first, or wait until it ends.'), { status: 409 });
    const keep = RERUN_KEEP[from];
    const login = loginOf(b) || creds.get(o.id);
    for (const k of keep) {
      const s = o.stages[k];
      if (!OPTIONAL.has(k) && !['done', 'skipped'].includes(s.status)) throw Object.assign(new Error(`${PHASE_NAME[k]} did not finish in that test, so there is nothing to build on: run again from ${PHASE_NAME[k]}.`), { status: 409 });
      if (s.status === 'done' && !runMeta(s.runId)) throw Object.assign(new Error(`The ${PHASE_NAME[k]} run of that test is no longer kept: run again from ${PHASE_NAME[k]}.`), { status: 409 });
    }
    const c = {
      id: newId(), ticket: o.ticket, taskText: o.taskText || '', createdAt: now(), updatedAt: now(), status: 'running', pause: null,
      options: { ...o.options, ...(from === 'analysis' ? { analysis: true } : {}), rerunOf: { id: o.id, from } }, stages: null, steps: {},
      ack: { static: keep.includes('static') && !!(o.ack && o.ack.static), budget: 0, env: false }, costUsd: 0, env: null,
      confirm: { status: 'pending', items: [], note: '', auto: false }, autotests: {}, docs: null,
    };
    c.stages = planStages(c);
    // A kept phase keeps its run; one that never ran in the earlier test (pending, running) runs now.
    for (const k of keep) if (!['pending', 'running'].includes(o.stages[k].status)) c.stages[k] = { ...o.stages[k], reused: o.id };
    c.steps = planSteps(c);
    // The tester's steps of the kept phases are kept with them when they finished (or failed and you went on); the others run again.
    for (const x of (c.options.steps || [])) {
      const was = (o.steps || {})[x.id];
      if (was && (x.slot === 'start' ? keep.length : keep.includes(x.slot)) && (was.status === 'done' || (was.acked && was.status === 'failed'))) c.steps[x.id] = { ...was, reused: o.id };
    }
    if (keep.includes('static') && o.static) c.static = { ...o.static };
    setLogin(c, login);
    cases.set(c.id, c); save(c);
    advance(c);
    return view(c);
  }

  /** @param {any} [extra] for startRun; notes: a line for the agent beside the task */
  function begin(c, key, agentKey, ticketText, extra = {}) {
    const { notes = '', ...rest } = extra;
    const s = c.stages[key];
    try {
      const m = startRun(agentKey, ticketText, notes, { source: 'fulltest:' + c.id, title: c.ticket, ...rest });
      s.runId = m.id; if (!(c.runIds || (c.runIds = [])).includes(m.id)) c.runIds.push(m.id); s.status = 'running'; s.startedAt = now(); s.note = '';
    } catch (e) { s.status = 'failed'; s.note = 'Could not start: ' + clip((e && e.message) || e, 200); s.finishedAt = now(); }
  }
  const files = (...f) => f.filter((x) => x && x.text).map((x) => ({ name: x.name, buffer: Buffer.from(x.text, 'utf8'), binary: false }));
  const taskFile = (c) => c.taskText ? { name: 'task.md', text: '# The full task text (data from the tester)\n\n' + c.taskText } : null;

  /** Pulls the state of the runs behind the stages into the case. */
  function refresh(c) {
    let cost = 0;
    for (const s of [...STAGE_KEYS.map((k) => c.stages[k]), ...Object.values(c.steps || {})]) {
      if (s.runId) {
        const m = runMeta(s.runId);
        if (!m) { if (s.status === 'running') { s.status = 'failed'; s.note = 'The run was lost (the server restarted).'; s.finishedAt = now(); } }
        else {
          s.costUsd = m.costUsd || 0;
          if (m.costUnknown) s.costUnknown = true;
          if (m.partial) s.partial = m.partial;
          // Waiting for a run slot or for the test environment: the stage shows it instead of a running clock.
          if (s.status === 'running' && m.status === 'running' && m.queued) s.queued = m.queued; else delete s.queued;
          if (s.status === 'running' && m.status !== 'running') {
            s.finishedAt = m.finishedAt || now();
            s.status = m.status === 'done' ? 'done' : m.status === 'cancelled' ? 'cancelled' : 'failed';
            if (s.status !== 'done') s.note = clip(m.error || m.status, 200);
          }
        }
      }
      if (s.priorUnknown) s.costUnknown = true; // an earlier try of unknown cost keeps the total marked as not exact
      if (!s.reused) cost += (s.costUsd || 0) + (s.priorUsd || 0); // a phase kept from an earlier test was paid for there; priorUsd: its earlier tries
    }
    c.costUsd = cost;
  }
  const report = (c, k) => { const m = runMeta(c.stages[k].runId); return m ? String(m.report || '') : ''; };
  const usable = (m) => !!m && !!m.report && !/PRZERWANO/i.test(m.reportStatus || '');

  // Without a person a pause is tried again by itself, later each time; after the last try, and for what only a person can
  // decide (a budget, a task that cannot be built), it waits as before.
  const RETRY_MS = deps.retryMs || AP.waits([60000, 5 * 60000, 15 * 60000]);
  const pause = (c, stage, reason, actions) => {
    c.status = 'paused'; c.pause = { stage, reason, actions };
    if (!alone(c) || c.sample || !actions.includes('retry') || stage === 'login') return;
    const tries = c.tries || (c.tries = {}), n = tries[stage] || 0;
    if (n < RETRY_MS.length) { tries[stage] = n + 1; c.pause.retryAt = now() + RETRY_MS[n]; c.pause.retry = `${n + 1} of ${RETRY_MS.length}`; }
  };
  const overBudget = (c) => c.options.budgetUsd > 0 && c.costUsd >= c.options.budgetUsd + (c.ack.budget || 0);

  /**
   * The environment check before the execution tracks. True when they may start. The check itself runs asynchronously
   * (deps.envCheck); the tick that follows its answer moves on. An old version on a case with waitDeployMin is checked again
   * every 30 s until the deploy lands or the time is up; anything else that fails pauses the case with retry / continue / stop.
   */
  function envReady(c) {
    if (!deps.envCheck || c.ack.env || process.env.QA_FT_ENV_CHECK === '0') return true;
    const tracks = { api: c.stages.api.status === 'pending', ui: c.stages.ui.status === 'pending' };
    const e = c.env;
    if (e && e.status === 'ok') return true;
    if (e && e.status === 'running') return false;
    if (e && e.status === 'deploy-wait' && now() < e.nextAt) return false;
    if (e && e.status === 'failed') { pause(c, 'env', e.reason || 'The environment is not ready.', ['retry', 'continue', 'stop']); return false; }
    const token = crypto.randomBytes(4).toString('hex');
    const since = (e && e.since) || now();
    c.env = { status: 'running', token, since, at: now(), checks: (e && e.checks) || [], version: (e && e.version) || null, tries: ((e && e.tries) || 0) + 1 };
    const expect = { commit: c.options.commit || '', version: c.options.expectVersion || '' };
    Promise.resolve().then(() => deps.envCheck({ id: c.id, url: c.options.url, tracks, expect, login: creds.get(c.id) || null }))
      .then((r) => r || { status: 'ok', checks: [], version: null }, (err) => ({ status: 'failed', reason: 'The check itself failed: ' + clip((err && err.message) || err, 200), checks: [], version: null }))
      .then((r) => {
        if (!c.env || c.env.token !== token || TERMINAL.has(c.status)) return;
        const base = { since, at: now(), checks: r.checks || [], version: r.version || null, tries: c.env.tries };
        const waitMs = (Number(c.options.waitDeployMin) || 0) * 60000;
        if (r.status === 'ok') c.env = { ...base, status: 'ok' };
        else if (r.status === 'old-version' && waitMs > 0 && now() - since < waitMs) c.env = { ...base, status: 'deploy-wait', reason: r.reason, nextAt: now() + (deps.envRecheckMs || 30000), until: since + waitMs };
        else c.env = { ...base, status: 'failed', reason: (r.status === 'old-version' && waitMs > 0 ? `Waited ${Math.round(waitMs / 60000)} min for the deploy. ` : '') + (r.reason || 'The environment is not ready.') };
        save(c);
        if (c.status === 'running') { try { advance(c); } catch (_) { /* the next tick tries again */ } }
      });
    return false;
  }

  /**
   * The test data of the case, prepared just before the execution tracks. True when they may start. The data is deleted
   * when the test ends (settleData), not after the tracks: the tester looks at the failures with the records still there.
   */
  function dataReady(c) {
    const o = c.options.dataSet, td = deps.testData;
    if (!o || !td || c.ack.data) return true;
    const d = c.data || (c.data = { status: '', batches: [], text: '', at: now() });
    if (d.status === 'ready') return true;
    if (d.status === 'preparing') {
      const s = td.state(d.batch);
      if (s.status === 'preparing') return false;
      if (s.status === 'ready') { Object.assign(d, { status: 'ready', text: s.text, snapshot: td.snapshot(d.batch) }); return true; }
      if (s.status === 'cleaning') return false; // undoing a set that failed
      Object.assign(d, { status: 'failed', text: clip(s.text || 'The test data was not prepared.', 700) });
    }
    if (d.status === 'failed') { pause(c, 'data', 'The test data could not be prepared. ' + d.text, ['retry', 'continue', 'stop']); return false; }
    try { const b = td.prepare(o.id, { owner: c.id }); d.batch = b.id; d.batches.push(b.id); d.status = 'preparing'; d.text = ''; } catch (e) {
      if (e.code === 'BUSY') { d.status = 'waiting'; d.text = clip(e.message, 200); } else { d.status = 'failed'; d.text = clip(e.message, 700); return dataReady(c); }
    }
    return false;
  }
  /** After the end of a test: deletes what was prepared for it. Called on every tick until nothing is left to do. */
  function settleData(c) {
    const d = c.data, td = deps.testData;
    if (!d || d.over || !td) return;
    const left = [];
    for (const id of d.batches) {
      const s = td.state(id);
      if (s.status === 'gone') continue;
      if (s.status === 'preparing' || s.status === 'cleaning') { if (s.status === 'preparing') td.stop(id); d.status = 'cleaning'; save(c); return; }
      if ((d.tried || []).includes(id)) { left.push(s); continue; }
      try { td.clean(id); d.tried = [...(d.tried || []), id]; d.status = 'cleaning'; } catch (e) {
        if (e.code === 'BUSY') { d.status = 'cleaning'; save(c); return; }
        left.push({ ...s, text: e.message }); continue;
      }
      save(c); return;
    }
    d.over = true;
    d.status = left.length ? 'left' : d.snapshot ? 'cleaned' : d.status === 'failed' || c.ack.data ? 'failed' : '';
    d.text = d.status === 'failed' ? d.text : left.length ? `${left.reduce((n, s) => n + s.records, 0)} record(s) are still on the environment. ${clip(left[0].text, 300)}` : '';
    save(c);
  }
  const dataExtra = (c) => ({ ...(c.data && c.data.status === 'ready' ? { dataBatch: c.data.batch } : {}), ...(c.options.at ? { at: c.options.at } : {}) });

  const stepList = (c, slot) => ((c.options && c.options.steps) || []).filter((x) => x.slot === slot);
  function beginStep(c, x, ctx) {
    const st = c.steps[x.id];
    try {
      const m = startRun(x.agent, c.ticket, stepNotes(x), { source: 'fulltest:' + c.id, ...dataExtra(c), dataFiles: files(
        ctx.sm && ctx.sm.report ? { name: 'static-review.md', text: staticDigest(ctx.sm.report, { requirements: true }) } : null,
        ctx.dm && ctx.dm.report ? { name: 'test-design.md', text: String(ctx.dm.report).slice(0, 60000) } : null,
        taskFile(c)) });
      st.runId = m.id; st.status = 'running'; st.startedAt = now(); st.note = '';
    } catch (e) { st.status = 'failed'; st.note = 'Could not start: ' + clip((e && e.message) || e, 200); st.finishedAt = now(); }
  }
  /** Starts the agent steps of a slot that may run side by side (the execute slot). False when it paused the case. */
  function startSteps(c, slot, ctx) {
    for (const x of stepList(c, slot)) {
      const st = c.steps[x.id];
      if (st.status !== 'pending' || x.kind === 'human') continue;
      if (!available(x.agent)) { st.status = 'skipped'; st.note = agentLabel(x.agent) + ' is not available'; if (x.stopsOnFail) st.result = 'skipped'; continue; }
      if (overBudget(c)) { pause(c, 'step:' + x.id, BUDGET_MSG, ['continue', 'stop']); return false; }
      beginStep(c, x, ctx);
    }
    return true;
  }
  const stepsRunning = (c, slot) => stepList(c, slot).some((x) => c.steps[x.id].status === 'running');
  /**
   * Runs the tester's steps of one slot, in board order. True when they are all through and the case may go on;
   * false when one is running or the case paused (a decision, or a failed step that stops the test).
   */
  function runSteps(c, slot, ctx) {
    for (const x of stepList(c, slot)) {
      const st = c.steps[x.id];
      if (st.status === 'pending' || st.status === 'waiting') {
        if (x.kind === 'human') { st.status = 'waiting'; pause(c, 'step:' + x.id, x.gate || `Your decision: ${x.name}.`, ['continue', 'stop']); return false; }
        if (!available(x.agent)) { st.status = 'skipped'; st.note = agentLabel(x.agent) + ' is not available'; if (x.stopsOnFail) st.result = 'skipped'; }
        else {
          if (overBudget(c)) { pause(c, 'step:' + x.id, BUDGET_MSG, ['continue', 'stop']); return false; }
          beginStep(c, x, ctx);
        }
      }
      if (st.status === 'running') return false;
      if (x.kind === 'human' || st.reused) continue;
      if (st.status === 'done' && !st.result) {
        const m = runMeta(st.runId), v = m && usable(m) ? stepVerdict(m.report) : null;
        if (!m || !usable(m)) { st.result = 'broken'; st.status = 'failed'; st.note = 'The step returned no usable report.'; }
        else if (!v) { st.result = 'unclear'; st.note = 'No STEP RESULT line in the report: read it to judge the step.'; }
        else { st.result = v.result; if (v.result === 'fail') st.status = 'failed'; st.note = (v.result === 'pass' ? 'Passed' : 'Failed') + (v.reason ? ': ' + v.reason : ''); }
      }
      if ((st.status === 'failed' || st.status === 'cancelled') && !st.result) st.result = 'broken';
      if (['fail', 'broken', 'unclear', 'skipped'].includes(st.result) && x.stopsOnFail && !st.acked) {
        pause(c, 'step:' + x.id, `${x.name} ${({ fail: 'failed', broken: 'did not finish', unclear: 'gave no verdict', skipped: 'did not run' })[st.result]}${st.note ? ' (' + st.note.replace(/\.$/, '') + ')' : ''}. This step stops the test.`, ['retry', 'continue', 'stop']);
        return false;
      }
    }
    return true;
  }

  /** One step of the state machine. Idempotent: calling it twice changes nothing the second time. */
  function advance(c) {
    if (TERMINAL.has(c.status) || c.status === 'waiting') return;
    refresh(c);
    if (c.status === 'paused') { save(c); return; }
    const st = c.stages;
    const ctx = { sm: null, dm: null };
    if (!c.steps) c.steps = {};
    // 0. The tester's steps placed before the review.
    if (!runSteps(c, 'start', ctx)) { save(c); return; }

    // 1. Static review (optional: when it is not selected, the later phases work from the task text alone).
    let sm = null;
    if (st.static.status === 'skipped') {
      if (!c.static) c.static = { verdict: '', findings: 0, codeChange: c.options.whitebox !== 'skip', skipped: true };
    } else {
      if (st.static.status === 'pending') {
        if (overBudget(c)) { pause(c, 'static', BUDGET_MSG, ['continue', 'stop']); save(c); return; }
        begin(c, 'static', agentFor(c, 'static'), c.ticket, { dataFiles: files(taskFile(c)) });
      }
      if (st.static.status === 'running') { save(c); return; }
      if (st.static.status !== 'done') { pause(c, 'static', 'Static review ' + st.static.status + (st.static.note ? ': ' + st.static.note : '') + '.', ['retry', 'stop']); save(c); return; }
      sm = runMeta(st.static.runId);
      if (!usable(sm)) { st.static.status = 'failed'; st.static.note = 'The review found no basis to work on.'; pause(c, 'static', st.static.note, ['retry', 'stop']); save(c); return; }
      if (!c.static) {
        const verdict = staticVerdict(sm.report);
        c.static = { verdict, findings: staticFindingCount(sm.report), codeChange: codeChangeFound(sm.report) };
        st.static.note = `${verdict || 'no verdict'}, ${c.static.findings} finding(s)`;
      }
      if (c.static.verdict === 'BLOCKED' && !c.ack.static) {
        pause(c, 'static', 'The review says the task cannot be built as written (BLOCKED). Testing it further may be wasted. Read the findings, then continue or stop.', ['continue', 'stop']); save(c); return;
      }
    }

    ctx.sm = sm;
    if (!runSteps(c, 'static', ctx)) { save(c); return; }

    // 2. Whitebox: only when the change exists in the code.
    if (st.whitebox.status === 'pending') {
      if (!c.static.codeChange) { st.whitebox.status = 'skipped'; st.whitebox.note = 'no change of this task in the code yet'; }
      else if (!available(agentFor(c, 'whitebox'))) { st.whitebox.status = 'skipped'; st.whitebox.note = agentLabel(agentFor(c, 'whitebox')) + ' is not available'; }
      else if (overBudget(c)) { pause(c, 'whitebox', BUDGET_MSG, ['continue', 'stop']); save(c); return; }
      else begin(c, 'whitebox', agentFor(c, 'whitebox'), c.ticket, { dataFiles: files(sm ? { name: 'static-review.md', text: staticDigest(sm.report) + '\n\nVerify the findings that concern the change against the diff, and do not map the existing logic again: the review above did.' } : null, taskFile(c)) });
    }
    if (st.whitebox.status === 'running') { save(c); return; }
    if ((st.whitebox.status === 'failed' || st.whitebox.status === 'cancelled') && !/design goes on/.test(st.whitebox.note)) st.whitebox.note = (st.whitebox.note || 'did not finish') + '; the design goes on without it';
    const wm = runMeta(st.whitebox.runId);
    if (!runSteps(c, 'whitebox', ctx)) { save(c); return; }

    // 2b. Test analysis (optional, what Test Flow's Analysis phase did): strategy, test conditions with priority and the
    // coverage matrix, from the review and the whitebox findings. It aims the design; when it fails, the design goes on.
    if (st.analysis.status === 'pending') {
      if (!available(agentFor(c, 'analysis'))) { st.analysis.status = 'skipped'; st.analysis.note = agentLabel(agentFor(c, 'analysis')) + ' is not available'; }
      else if (overBudget(c)) { pause(c, 'analysis', BUDGET_MSG, ['continue', 'stop']); save(c); return; }
      else begin(c, 'analysis', agentFor(c, 'analysis'), c.ticket, { dataFiles: files(
        sm ? { name: 'static-review.md', text: staticDigest(sm.report, { requirements: true }) } : null,
        wm && usable(wm) ? { name: 'whitebox-findings.md', text: whiteboxDigest(wm.report, parseAnalysis) } : null,
        taskFile(c)) });
    }
    if (st.analysis.status === 'running') { save(c); return; }
    if ((st.analysis.status === 'failed' || st.analysis.status === 'cancelled') && !/design goes on/.test(st.analysis.note)) st.analysis.note = (st.analysis.note || 'did not finish') + '; the design goes on without it';
    const anm = st.analysis.status === 'done' ? runMeta(st.analysis.runId) : null;
    if (anm && !usable(anm) && !/design goes on/.test(st.analysis.note)) st.analysis.note = 'no usable report; the design goes on without it';
    if (!runSteps(c, 'analysis', ctx)) { save(c); return; }

    // 3. Test design (blackbox), fed by both digests. Optional: without it the execution tracks work from the task itself.
    let dm = null;
    if (st.design.status !== 'skipped') {
      if (st.design.status === 'pending') {
        if (overBudget(c)) { pause(c, 'design', BUDGET_MSG, ['continue', 'stop']); save(c); return; }
        begin(c, 'design', agentFor(c, 'design'), c.ticket, { notes: [st.ui.status === 'pending' ? usersNote(creds.get(c.id)) : '', c.options.dataSet ? `The app prepares this test data before the execution (${c.options.dataSet.name}): ${c.options.dataSet.about}. Where a check needs a record that exists, use one of these; the exact ids are given to the execution.` : ''].filter(Boolean).join('\n'), dataFiles: files(
          sm ? { name: 'static-review.md', text: staticDigest(sm.report, { requirements: true }) } : null,
          wm && usable(wm) ? { name: 'whitebox-findings.md', text: whiteboxDigest(wm.report, parseAnalysis) } : null,
          anm && usable(anm) ? { name: 'test-analysis.md', text: analysisDigest(anm.report) } : null,
          taskFile(c)) });
      }
      if (st.design.status === 'running') { save(c); return; }
      if (st.design.status !== 'done') { pause(c, 'design', 'Test design ' + st.design.status + (st.design.note ? ': ' + st.design.note : '') + '.', ['retry', 'stop']); save(c); return; }
      dm = runMeta(st.design.runId);
      if (!usable(dm)) { st.design.status = 'failed'; st.design.note = 'The design returned no report.'; pause(c, 'design', st.design.note, ['retry', 'stop']); save(c); return; }
      if (!st.design.note) st.design.note = `${(String(dm.report).match(/^## \d+\./gm) || []).length || (String(sections(dm.report).procedure || '').match(/^\d+\. /gm) || []).length} point(s)`;
    }
    ctx.dm = dm;
    if (!runSteps(c, 'design', ctx)) { save(c); return; }
    // What the execution tracks verify: the design, or (when the design was not selected) the task text itself.
    const plan = dm ? dm.report : ['# The task to verify (no test design was selected: derive the checks from this)', c.ticket, c.taskText, sm ? staticDigest(sm.report, { requirements: true }) : ''].filter(Boolean).join('\n\n');

    // 4. Execution: both tracks together, one run each.
    if (st.api.status === 'pending' || st.ui.status === 'pending') {
      if (overBudget(c)) { pause(c, 'execute', BUDGET_MSG, ['continue', 'stop']); save(c); return; }
      // The logins are kept in memory only: after a restart of the app the UI track would run as a visitor.
      if (st.ui.status === 'pending' && needsLogin(c) && deps.loginFor) setLogin(c, deps.loginFor(c.id)); // a push rule keeps its sign-in sealed
      if (st.ui.status === 'pending' && needsLogin(c) && !c.ack.login) { pause(c, 'login', LOGIN_MSG, ['retry', 'continue', 'stop']); save(c); return; }
      // 4a. Is the environment ready (up, the sign-in and the key work, the right version deployed)? Seconds, no model.
      if (!envReady(c)) { save(c); return; }
      // 4b. The records the tests need.
      if (!dataReady(c)) { save(c); return; }
      if (st.api.status === 'pending') {
        // A long design goes whole as a file: cut into the task text, its last checks would be lost without a note.
        const whole = String(plan).length > 7000;
        begin(c, 'api', agentFor(c, 'api'), apiProcedure(whole ? 'The test design is in the attached file test-design.md. Execute every point of it.' : plan),
          { ...dataExtra(c), ...(whole ? { dataFiles: files({ name: 'test-design.md', text: plan }) } : {}) });
      }
      if (st.ui.status === 'pending') {
        const cr = creds.get(c.id);
        begin(c, 'ui', agentFor(c, 'ui'), uiProcedure(plan, { time: !!c.options.at || require('./clock').usable(require('./sources').read()) }), { url: c.options.url, ...dataExtra(c), ...(cr ? { credentials: cr } : {}) });
      }
    }
    // The tester's steps placed with the tracks start with them (after the environment check, when a track runs).
    if (!startSteps(c, 'execute', ctx)) { save(c); return; }
    if (st.api.status === 'running' || st.ui.status === 'running' || stepsRunning(c, 'execute')) { save(c); return; }
    if (!runSteps(c, 'execute', ctx)) { save(c); return; }

    // Without a person: a track that broke (a lost run, a model that did not answer) is run again, twice at most, before anything is decided.
    if (alone(c) && c.confirm.status === 'pending' && retryTracks(c)) { save(c); return; }

    // 5. What the tracks found: the user confirms it, or the app what is certain (lib/autopilot.js).
    if (c.confirm.status === 'pending') {
      const am = runMeta(st.api.runId), um = runMeta(st.ui.runId);
      const calls = am && deps.callsOf ? deps.callsOf(am.id) : null;
      // A step of the tester that failed or broke before this point is confirmed like a track's result.
      const stepItems = ((c.options && c.options.steps) || []).filter((x) => x.slot !== 'confirm' && c.steps[x.id] && ['fail', 'broken'].includes(c.steps[x.id].result))
        .map((x) => ({ id: 'step:' + x.id, layer: 'step', title: `${x.name}: ${c.steps[x.id].result === 'fail' ? 'failed' : 'did not finish'}`, detail: c.steps[x.id].note || '', runId: c.steps[x.id].runId || '' }));
      const items = [...(am && am.report ? apiItems(am.report, am.reportStatus, parseReport, calls) : []), ...(um && um.report ? uiItems(um.report).map((i) => ({ ...i, runId: um.id, ...withShots(i, um), ...F.uiConfidence(i, um) })) : []), ...stepItems];
      if (!repeated(c, items)) { save(c); return; }
      const broken = ['api', 'ui'].filter((k) => st[k].status === 'failed' || st[k].status === 'cancelled');
      st.api.note = st.api.note || (am ? `${am.reportStatus || am.status}, ${items.filter((i) => i.layer === 'api').length} error(s)` : '');
      st.ui.note = st.ui.note || (um ? `${um.reportStatus || um.status}, ${items.filter((i) => i.layer === 'ui').length} failed${um.partial ? ', PARTIAL: ' + um.partial : ''}` : '');
      const seen = new Map(); // errors in the log of the application, each once, whichever track met it
      for (const e of [...((am && am.appLog) || []), ...((um && um.appLog) || [])]) if (!seen.has(e.sig)) seen.set(e.sig, { text: e.text, times: e.times });
      if (seen.size) c.appLog = [...seen.values()].slice(0, 20);
      c.gaps = AP.gaps(c, { meta: { api: am, ui: um }, calls, parseReport, notChecked: require('./uitest').notChecked });
      const mode = (c.options || {}).autopilot || 'off', found = (c.repeats && c.repeats.results) || {};
      const judged = mode === 'off' ? items : items.map((i) => ({ ...i, ...AP.judge(i, { meta: i.layer === 'ui' ? um : am, repeat: found[i.id] || null }) }));
      delete c.repeats;
      c.confirm.items = F.review(judged, sm && sm.report ? F.staticTexts(sm.report) : []).map((i) => ({ ...i, decision: mode === 'on' && i.auto === 'confirmed' ? 'defect' : '' }));
      const open = c.confirm.items.filter((i) => !i.decision), noCalls = c.gaps.some((g) => /made no (call|check)/.test(g.why));
      // Alone, a test with gaps ends too, as incomplete: waiting for a person would not fill them.
      if (!open.length && (mode === 'on' || (!broken.length && !st.ui.partial && !noCalls))) {
        c.confirm.status = 'done'; c.confirm.at = now();
        if (!items.length) c.confirm.auto = true; else c.confirm.alone = true;
      }
      if (c.confirm.items.length > open.length) settle(c); // the certain ones do not wait for the rest
      if (c.confirm.status !== 'done') { c.confirm.status = 'waiting'; c.status = 'waiting'; save(c); return; }
    }
    // The tester's steps placed after the confirmation.
    if (!runSteps(c, 'confirm', ctx)) { save(c); return; }
    c.status = 'done'; save(c);
  }

  /** What was decided goes to the lessons and the defects (idempotent per result: called again after a person decided the rest). */
  function settle(c) {
    if (c.sample) return;
    if (deps.lessons && c.confirm.status === 'done') { try { deps.lessons.record({ ticket: c.ticket, items: c.confirm.items, note: c.confirm.note }); } catch (_) { /* a lesson is never worth failing the confirmation */ } }
    // Confirmed defects become retestable records (lib/defects.js); the UI login goes along, in memory only.
    if (deps.onConfirmed) { try { deps.onConfirmed(c, creds.get(c.id) || null); } catch (_) { /* never worth failing the confirmation */ } }
  }

  /** Runs a broken execution track again, twice at most. True when one was started again. */
  function retryTracks(c) {
    const tries = c.tries || (c.tries = {});
    const keys = ['api', 'ui'].filter((k) => c.stages[k].status === 'failed' && (tries['track-' + k] || 0) < 2);
    if (!keys.length || overBudget(c)) return false;
    for (const k of keys) { tries['track-' + k] = (tries['track-' + k] || 0) + 1; c.stages[k] = again(c.stages[k]); }
    c.env = null; if (c.ack) c.ack.env = false; // whatever broke the run may have been the environment
    setImmediate(() => { try { advance(c); } catch (_) { /* the next tick tries again */ } });
    return true;
  }

  const repeating = new Map(); // caseId -> token of the check that runs now: after a restart there is none and it starts again
  /**
   * The app repeats the calls of each API result, without a model, while the data of the test still exists. True when done
   * (or not needed). A UI result was repeated at the end of its run (lib/ui-confirm.js).
   */
  function repeated(c, items) {
    if (((c.options || {}).autopilot || 'off') === 'off' || !deps.repeat) return true;
    const api = items.filter((i) => i.layer === 'api' && (i.evidence || []).length && i.confidence !== 'check');
    if (!api.length || (c.repeats && c.repeats.done)) return true;
    if (repeating.has(c.id)) return false;
    const token = crypto.randomBytes(4).toString('hex'); repeating.set(c.id, token);
    (async () => {
      const results = {};
      for (const i of api) { try { results[i.id] = await deps.repeat(c, i); } catch (e) { results[i.id] = { result: 'inconclusive', why: clip((e && e.message) || e, 200) }; } }
      return results;
    })().then((results) => {
      if (repeating.get(c.id) !== token) return;
      repeating.delete(c.id);
      if (TERMINAL.has(c.status)) return;
      c.repeats = { done: true, results };
      try { advance(c); } catch (_) { /* the next tick tries again */ }
    });
    return false;
  }

  /* ---- user actions ---- */
  function get(id) { const c = cases.get(id); if (!c) throw Object.assign(new Error('Not found'), { status: 404 }); return c; }

  function act(id, action, b = {}) {
    const c = get(id);
    if (action === 'stop') { stopCase(c); return view(c); }
    if (action === 'continue') {
      if (c.status !== 'paused') throw Object.assign(new Error('Nothing is waiting for a decision.'), { status: 409 });
      if (c.pause && c.pause.stage === 'static' && c.static) c.ack.static = true;
      if (c.pause && c.pause.stage === 'env') c.ack.env = true;
      if (c.pause && c.pause.stage === 'login') c.ack.login = true;
      if (c.pause && c.pause.stage === 'data') c.ack.data = true;
      if (c.pause && c.pause.reason === BUDGET_MSG) c.ack.budget = (c.ack.budget || 0) + (c.options.budgetUsd || 0);
      const ps = c.pause && /^step:/.test(c.pause.stage) ? (c.steps || {})[c.pause.stage.slice(5)] : null;
      if (ps && ps.status === 'waiting') { ps.status = 'done'; ps.note = 'You decided to go on.'; ps.finishedAt = now(); }
      else if (ps && ps.result) ps.acked = true;
      c.status = 'running'; c.pause = null; advance(c); return view(c);
    }
    if (action === 'retry') {
      const login = loginOf(b);
      if (c.status !== 'paused' || !c.pause || !(['static', 'design', 'whitebox', 'execute', 'env', 'data', 'login'].includes(c.pause.stage) || /^step:/.test(c.pause.stage))) throw Object.assign(new Error('Nothing to retry.'), { status: 409 });
      if (/^step:/.test(c.pause.stage)) {
        const id = c.pause.stage.slice(5), x = ((c.options && c.options.steps) || []).find((y) => y.id === id);
        if (!x || x.kind === 'human' || !c.pause.actions.includes('retry')) throw Object.assign(new Error('Nothing to retry.'), { status: 409 });
        refresh(c); // the cost of the failed try as it stands now, before its run is let go
        c.steps[id] = again(c.steps[id]);
        c.status = 'running'; c.pause = null; advance(c); return view(c);
      }
      const keys = c.pause.stage === 'execute' ? ['api', 'ui'] : ['env', 'data', 'login'].includes(c.pause.stage) ? [] : [c.pause.stage];
      if (c.pause.stage === 'env') c.env = null;
      if (c.pause.stage === 'data' && c.data) c.data.status = '';
      refresh(c); // the cost of the failed tries as it stands now, before their runs are let go
      for (const k of keys) if (['failed', 'cancelled'].includes(c.stages[k].status)) c.stages[k] = again(c.stages[k]);
      if (c.pause.stage === 'static') c.static = null;
      setLogin(c, login);
      c.status = 'running'; c.pause = null; advance(c); return view(c);
    }
    if (action === 'confirm') {
      if (c.status !== 'waiting') throw Object.assign(new Error('There is nothing to confirm now.'), { status: 409 });
      const dec = (b.decisions && typeof b.decisions === 'object') ? b.decisions : {};
      for (const i of c.confirm.items) {
        // What the app settled itself stays, unless the person says otherwise about it.
        if (i.auto === 'confirmed' && i.decision && !dec[i.id]) continue;
        const was = i.decision;
        i.decision = dec[i.id] === 'not-defect' ? 'not-defect' : 'defect';
        if (i.auto) i.judged = true;
        if (was === 'defect' && i.decision === 'not-defect' && deps.onOverruled) { try { deps.onOverruled(c, i); } catch (_) { /* the decision itself counts */ } }
      }
      c.confirm.note = clip(b.note, 1000); c.confirm.status = 'done'; c.confirm.at = now();
      // The tester's steps placed after the confirmation run before the test is announced as done.
      const later = !c.sample && stepList(c, 'confirm').some((x) => c.steps[x.id] && c.steps[x.id].status === 'pending');
      c.status = later ? 'running' : 'done'; save(c);
      // A sample (lib/sample-case.js) stops here: it is no evidence about the user's product.
      if (c.sample) return view(c);
      settle(c);
      if (later) advance(c);
      return view(c);
    }
    // A person looks at what the app settled alone: agrees, or takes it back. Both count for the trust (lib/autopilot.js).
    if (action === 'judge') {
      const i = c.confirm.items.find((x) => x.id === b.item);
      if (!i || i.auto !== 'confirmed') throw Object.assign(new Error('The app did not settle that result itself.'), { status: 404 });
      const was = i.decision;
      i.decision = b.decision === 'not-defect' ? 'not-defect' : 'defect'; i.judged = true;
      if (was !== i.decision && i.decision === 'not-defect' && deps.onOverruled) deps.onOverruled(c, i);
      save(c); if (was !== i.decision) settle(c);
      return view(c);
    }
    throw Object.assign(new Error('Unknown action'), { status: 400 });
  }

  function stopCase(c) {
    for (const s of [...STAGE_KEYS.map((k) => c.stages[k]), ...Object.values(c.steps || {})]) {
      if (s.status === 'running') { const r = runs.get(s.runId); if (r && deps.cancelRun) deps.cancelRun(r); s.status = 'cancelled'; s.note = 'stopped'; s.finishedAt = now(); }
      else if (s.status === 'waiting') { s.status = 'cancelled'; s.note = 'stopped'; }
    }
    c.status = 'cancelled'; c.pause = null; save(c);
    settleData(c);
  }

  /** Autotests from the runs the user confirmed. Never automatic: the user presses the button per layer. */
  async function autotests(id, layer, comment = '') {
    const c = get(id);
    if (!['api', 'ui'].includes(layer)) throw Object.assign(new Error('Unknown layer'), { status: 400 });
    if (c.sample) throw Object.assign(new Error('This is sample data: there is no run to write autotests from. Run a Full test of your own product.'), { status: 409 });
    if (c.confirm.status !== 'done') throw Object.assign(new Error('Confirm the results first: autotests are written only from confirmed runs.'), { status: 409 });
    const was = c.autotests[layer], left = was && autotestResult(was, runMeta(was.runId));
    if (left && !left.again) throw Object.assign(new Error(left.busy ? 'Autotests for this layer are already being written.' : `Autotests for this layer were already written (${left.text}). Open the run to decide about them.`), { status: 409 });
    const s = c.stages[layer];
    const src = s.runId && runs.get(s.runId);
    if (!src || s.status !== 'done') throw Object.assign(new Error(`The ${layer.toUpperCase()} track has no finished run to build tests from.`), { status: 409 });
    if (!available('autotest')) throw Object.assign(new Error('Autotests is not available: no autotests/ repository with a README.md.'), { status: 409 });
    const named = (i) => i.title + (i.members ? ` (${i.members.map((m) => m.ref).join(', ')})` : '');
    const defects = c.confirm.items.filter((i) => i.layer === layer && i.decision === 'defect').map(named);
    const notDefects = c.confirm.items.filter((i) => i.layer === layer && i.decision === 'not-defect').map(named);
    const note = [
      defects.length ? `Defects confirmed by the tester (the tests must assert the CORRECT behaviour and are expected to fail until the defect is fixed): ${defects.join('; ')}.` : '',
      notDefects.length ? `The tester judged these results as not defects, so do not write tests that fail on them: ${notDefects.join('; ')}.` : '',
      c.data && c.data.snapshot ? 'The records with fixed ids in the run were prepared by the app for this test and are deleted after it: the tests must create their own data and delete it, never use those ids.' : '',
      c.confirm.note ? 'Tester note: ' + c.confirm.note : '', comment,
    ].filter(Boolean).join(' ');
    if (layer === 'api') {
      if (!src.events.some((e) => e.type === 'endpoint')) throw Object.assign(new Error('The API run called no endpoints, so there is no flow to turn into tests.'), { status: 409 });
      c.autotests.api = { state: 'writing', runId: null, error: '', at: now() }; save(c);
      deps.autotestsFromRun(src, note, 'api').then((m) => { c.autotests.api = { ...c.autotests.api, state: 'started', runId: m.id }; save(c); },
        (e) => { c.autotests.api = { ...c.autotests.api, state: 'failed', error: clip((e && e.message) || e, 200) }; save(c); });
      return view(c);
    }
    const blocker = deps.uiTest.acceptBlocker(src.meta, src.meta.accepted ? runMeta(src.meta.accepted.testRun) : undefined);
    if (blocker) throw Object.assign(new Error('UI autotests are written only from a fully passed run. ' + blocker), { status: 409 });
    const m = startRun('autotest', String(src.meta.ticket).slice(0, 300), note, { stack: 'ts-playwright', url: src.meta.url, source: src.meta.id, title: c.ticket, flow: deps.uiTest.buildFlow(src.meta, src.events) });
    if (src.meta.users) m.users = src.meta.users; // running the test asks for a login of each of them
    src.meta.accepted = { at: now(), testRun: m.id }; if (deps.onUiAccepted) src.meta.accepted.baseline = !!deps.onUiAccepted(src.meta); if (deps.persistRun) deps.persistRun(src);
    c.autotests.ui = { state: 'started', runId: m.id, error: '', at: now() }; save(c);
    return view(c);
  }

  /** The documentation built from the data, with no model call. */
  function docsDraft(id) {
    const c = get(id);
    const sm = runMeta(c.stages.static.runId), wm = runMeta(c.stages.whitebox.runId), dm = runMeta(c.stages.design.runId);
    const info = {};
    if (sm && sm.report) {
      const s = sections(sm.report);
      info.static = { verdict: staticVerdict(sm.report), findings: (s.findings || '').split('\n').filter((l) => /^\d+\. \[/.test(l)).map((l) => l.replace(/^\d+\.\s*/, '')), open: (s['open questions'] || '').split('\n').filter((l) => /^- /.test(l)).map((l) => l.slice(2)) };
    }
    if (wm && wm.report) { const v = parseAnalysis(wm.report, ''); info.whitebox = v.cases.length ? v.cases.map((x) => `${x.title}${x.proof ? ' (' + x.proof + ')' : ''}`) : [v.none || 'No findings.']; }
    const anm = c.stages.analysis && runMeta(c.stages.analysis.runId);
    if (anm && anm.report) info.analysis = String(anm.report).split('\n').map((l) => l.trim()).filter((l) => /^(TC\d+|STRATEG|Strategy|COVERAGE|Coverage)/i.test(l)).slice(0, 40);
    if (dm && dm.report) info.design = String(dm.report).split('\n').filter((l) => /^## \d+\./.test(l)).map((l) => l.replace(/^## \d+\.\s*/, ''));
    info.autotests = Object.fromEntries(Object.entries(c.autotests || {}).map(([k, a]) => [k, runMeta(a.runId)]));
    // The agents' layout words in English (STATUS: SUKCES → PASSED), as everywhere a person reads them.
    const L = require('./report-lang');
    const model = docModel(c, info).map((x) => ({ ...x, paras: x.paras.map(L.english), bullets: x.bullets.map(L.english), table: x.table && x.table.map(([a, b]) => [a, L.english(String(b))]) }));
    const title = `Full test: ${clip(c.ticket, 120)}`;
    const target = deps.sources ? deps.sources.confluencePublishTarget() : { ready: false, reason: 'Confluence is not available.' };
    return { title, markdown: docMarkdown(title, model), html: docHtml(model), publish: { ready: target.ready, reason: target.reason, space: target.space || '' }, published: c.docs };
  }

  async function publish(id) {
    const c = get(id);
    const d = docsDraft(id);
    if (!d.publish.ready) throw Object.assign(new Error(d.publish.reason), { status: 409 });
    try {
      const r = await deps.sources.confluencePublish({ title: d.title, html: d.html });
      c.docs = { url: r.url, id: r.id, created: r.created, at: now() }; save(c);
      return c.docs;
    } catch (e) { throw Object.assign(new Error((e && e.message) || 'Publishing failed'), { status: 502 }); }
  }

  /* ---- views ---- */
  /**
   * The same ticket tested before: each result here is new, still there (a defect last time) or rejected last time,
   * and a defect of the last run that this run did not see again may be fixed. Only layers both runs executed count.
   */
  function compare(c) {
    if (c.sample || !c.confirm || !c.confirm.items.length) return null;
    const key = ticketKey(c.ticket);
    const prev = [...cases.values()].filter((p) => p.id !== c.id && !p.sample && p.createdAt < c.createdAt && p.confirm && p.confirm.status === 'done' && !p.confirm.auto && ticketKey(p.ticket) === key)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!prev) return null;
    const text = (i) => i.title + ' ' + (i.detail || '');
    const marks = {}, gone = [];
    for (const layer of ['api', 'ui']) {
      if (c.stages[layer].status !== 'done' || prev.stages[layer].status !== 'done') continue;
      const now = c.confirm.items.filter((i) => i.layer === layer), before = prev.confirm.items.filter((i) => i.layer === layer);
      const seen = new Set();
      for (const [i, j] of F.pairs(now.map(text), before.map(text), { min: 0.3 })) {
        marks[now[i].id] = before[j].decision === 'not-defect' ? 'rejected' : 'again'; seen.add(j);
      }
      for (const i of now) if (!marks[i.id]) marks[i.id] = 'new';
      before.forEach((b, j) => { if (!seen.has(j) && b.decision === 'defect') gone.push({ layer, title: b.title }); });
    }
    if (!Object.keys(marks).length) return null;
    const n = (k) => Object.values(marks).filter((m) => m === k).length;
    return { prevId: prev.id, prevAt: prev.createdAt, marks, gone, counts: { new: n('new'), again: n('again'), rejected: n('rejected'), gone: gone.length } };
  }

  function view(c) {
    refresh(c);
    return {
      id: c.id, ticket: c.ticket, status: c.status, pause: c.pause, createdAt: c.createdAt, updatedAt: c.updatedAt, options: { ...c.options },
      ...(c.sample ? { sample: true } : {}), costUsd: Math.round(c.costUsd * 1e4) / 1e4, stages: c.stages, steps: c.steps || {}, static: c.static || null, ...(c.appLog ? { appLog: c.appLog } : {}), env: c.env ? { status: c.env.status, reason: c.env.reason || '', checks: c.env.checks || [], version: c.env.version || null, at: c.env.at, until: c.env.until || 0, tries: c.env.tries || 0 } : null, data: c.data ? { status: c.data.status, text: c.data.text, records: c.data.snapshot ? c.data.snapshot.records.length : 0 } : null, confirm: c.confirm, compare: compare(c), autotests: Object.fromEntries(Object.entries(c.autotests || {}).map(([k, a]) => [k, { ...a, result: autotestResult(a, runMeta(a.runId)) }])), docs: c.docs,
      hasLogin: creds.has(c.id), needsLogin: needsLogin(c), gaps: c.gaps || [], outcome: AP.outcome(c), checking: repeating.has(c.id),
    };
  }
  // The history needs a few fields: no view() per case, whose comparison with earlier runs scans every case again.
  const list = () => [...cases.values()].sort((a, b) => b.createdAt - a.createdAt).map((c) => { refresh(c); return { id: c.id, ...(c.sample ? { sample: true } : {}), ticket: c.ticket, status: c.status, createdAt: c.createdAt, costUsd: Math.round(c.costUsd * 1e4) / 1e4, stage: currentStage(c), outcome: AP.outcome(c) }; });
  function currentStage(c) {
    if (c.status === 'done') return 'done';
    if (c.env && ['running', 'deploy-wait'].includes(c.env.status)) return 'env';
    if (c.status === 'running' && c.data && ['', 'waiting', 'preparing'].includes(c.data.status)) return 'data';
    if (Object.values(c.steps || {}).some((s) => ['running', 'waiting'].includes(s.status))) return 'step';
    for (const k of STAGE_KEYS) if (['running', 'pending'].includes(c.stages[k].status)) return k;
    return c.status === 'waiting' ? 'confirm' : '';
  }

  const tidying = new Set();
  /** Alone: what the runs of a finished test left on the environment is deleted, so nightly runs do not fill it. */
  function tidy(c) {
    if (!alone(c) || c.sample || c.tidied || tidying.size || !deps.tidy) return; // one test at a time: they share the environment
    tidying.add(c.id); // marked as done only afterwards: the app may stop in the middle, and then it starts again
    Promise.resolve().then(() => deps.tidy(c)).then(() => { c.tidied = true; save(c); }, (e) => { if (e && e.code === 'BUSY') return; c.tidied = true; save(c); /* it stays listed in Test data */ }).finally(() => tidying.delete(c.id));
  }
  /** A pause that is tried again by itself. */
  const due = (c) => c.status === 'paused' && c.pause && c.pause.retryAt && now() >= c.pause.retryAt;
  function tick() {
    for (const c of cases.values()) {
      if (TERMINAL.has(c.status)) tidy(c);
      if (due(c)) { try { delete c.pause.retryAt; act(c.id, 'retry'); } catch (_) { /* it waits for a person */ } }
    }
    tickCases();
  }
  function tickCases() { for (const c of cases.values()) if (TERMINAL.has(c.status) && c.data && !c.data.over) { try { settleData(c); } catch (_) { /* the next tick tries again */ } } else if (c.status === 'running') { try { advance(c); } catch (e) { pause(c, 'internal', 'Internal error: ' + clip((e && e.message) || e, 200), ['stop']); save(c); } } }
  function start(intervalMs = 3000) { load(); if (!timer) { timer = setInterval(tick, intervalMs); if (timer.unref) timer.unref(); } tick(); }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  return { createCase, rerun, advance, tick, act, autotests, docsDraft, publish, get, view, list, start, stopTimer, load, cases };
}

module.exports = { STAGE_KEYS, STEP_SLOTS, create, stepVerdict, stepNotes, cleanSteps, ticketKey, sections, staticVerdict, codeChangeFound, staticFindingCount, staticDigest, whiteboxDigest, analysisDigest, apiItems, uiItems, apiProcedure, uiProcedure, usersNote, autotestResult, docModel, docMarkdown, docHtml };
