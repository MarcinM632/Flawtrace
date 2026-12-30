// Working without a person: which results of a Full test the app may settle by itself, what was not tested, and how far
// its decisions can be trusted. Pure, no model.
//
// The app confirms a defect only when four things agree, each from another source:
//   repeated    the app itself saw the same failure again, without a model (UI: lib/ui-confirm.js, API: the calls over HTTP)
//   evidence    the failure cites calls or page texts that are really in the run
//   product     the agent that found it calls it a defect of the product
//   reviewed    the second agent checked the report and did not doubt it
// A failure that repeats is still no proof that the EXPECTED result was right; that is what the last two are for. All
// else stays with a person. "Not a defect" is never decided here: a wrong one would hide a defect.
const fs = require('fs');
const path = require('path');

const MODES = ['off', 'compare', 'on'];
const TRACKERS = ['', 'jira', 'azure', 'linear'];
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };

/** The settings, one small file. */
function settings(dataDir) {
  const file = path.join(dataDir, 'autopilot.json');
  const read = () => { try { const f = JSON.parse(fs.readFileSync(file, 'utf8')); return { mode: MODES.includes(f.mode) ? f.mode : 'off', fileTo: TRACKERS.includes(f.fileTo) ? f.fileTo : '' }; } catch (_) { return { mode: 'off', fileTo: '' }; } };
  function save(b = {}) {
    const cur = read();
    if (b.mode !== undefined && !MODES.includes(b.mode)) throw Object.assign(new Error('mode is off, compare or on'), { status: 400 });
    if (b.fileTo !== undefined && !TRACKERS.includes(b.fileTo)) throw Object.assign(new Error('fileTo is empty, jira, azure or linear'), { status: 400 });
    const next = { mode: b.mode === undefined ? cur.mode : b.mode, fileTo: b.fileTo === undefined ? cur.fileTo : b.fileTo };
    require('./safe-write').safeWrite(file, JSON.stringify(next));
    return next;
  }
  return { read, save };
}

/* ------------------------------------------------ the decision ------------------------------------------------ */

/** Waiting times between tries, from QA_RETRY_S (seconds, comma separated; for tests), else the given ones. */
const waits = (ms) => { const s = String(process.env.QA_RETRY_S || '').split(',').map(Number).filter((n) => n > 0); return s.length ? s.map((n) => n * 1000) : ms; };

const doubt = (because) => ({ auto: 'doubtful', because });

/** A UI result: the replay of its FAIL lines (meta.confirm) and the review of its finding (meta.verify). */
function judgeUi(item, meta) {
  const refs = new Set([...(item.members || []).map((m) => m.ref), String(item.id).replace(/^ui:/, '').replace(/-\d+$/, '')]);
  const lines = ((meta && meta.confirm && meta.confirm.fails) || []).filter((f) => refs.has(f.ref));
  if (!lines.length || lines.every((f) => f.result === 'no evidence')) return doubt('the failure quotes no text the page really showed');
  if (lines.some((f) => f.result === 'not reproduced')) return doubt('it did not happen again when the app repeated the steps');
  if (!lines.some((f) => f.result === 'reproduced')) return doubt('the app could not repeat the steps up to the failure');
  if (!meta.verify) return doubt('the second agent did not review it');
  if ((meta.verify.verdicts || []).some((v) => v.open && (v.refs || []).some((r) => refs.has(r)))) return doubt('the second agent gave no verdict on it');
  if (!(item.members || []).length) return doubt('the report gives no finding for this failed line');
  if (/^\s*Verifier:/m.test(item.text || '')) return doubt('the second agent doubts it');
  return { auto: 'confirmed', because: 'the app repeated the steps and saw the same failure, and the second agent agrees' };
}

/** An API result. repeat: the verdict of lib/defects.js check() for it: { result, why }. */
function judgeApi(item, meta, repeat) {
  if (item.noEvidence || !(item.evidence || []).length) return doubt('it cites no call of this run');
  if (item.confidence === 'check') return doubt(clip(item.why || 'the agent does not call it a defect of the product', 160));
  if (!repeat) return doubt('the calls were not repeated');
  if (repeat.result === 'not reproduced') return doubt('it did not happen again when the app repeated the calls');
  if (repeat.result !== 'reproduces') return doubt('the app could not repeat the calls: ' + clip(repeat.why, 160));
  const v = meta && meta.audit && meta.audit.verifier;
  if (!v || !v.ran) return doubt('the second agent did not review it');
  if (v.problems) return doubt('the second agent doubts parts of this report');
  return { auto: 'confirmed', because: 'the app repeated the calls and got the same answers, and the second agent agrees' };
}

/** @param {any} item @param {{ meta?: any, repeat?: any }} [ctx] */
const judge = (item, { meta = null, repeat = null } = {}) => (item.layer === 'ui' ? judgeUi(item, meta) : item.layer === 'api' ? judgeApi(item, meta, repeat) : doubt('one of your own steps'));

/* ------------------------------------------------ what was not tested ------------------------------------------------ */

const NAMES = { static: 'Static review', whitebox: 'Whitebox', analysis: 'Test analysis', design: 'Test design', api: 'API', ui: 'UI' };
const BY_CHOICE = /^(not selected|switched off)$/;
const NOTHING_TO_READ = /^no change of this task in the code/;

/**
 * What the test planned and did not check: [{ what, why }]. meta: { api, ui } the metas of the execution runs; calls: the
 * call log of the API run (null: unknown); parseReport and notChecked read the reports.
 */
function gaps(c, { meta = /** @type {any} */ ({}), calls = null, parseReport = null, notChecked = null } = {}) {
  const out = [];
  const add = (what, why) => { if (!out.some((g) => g.what === what && g.why === why)) out.push({ what, why: clip(why, 220) }); };
  for (const [k, name] of Object.entries(NAMES)) {
    const s = c.stages && c.stages[k];
    if (!s) continue;
    if (s.status === 'failed' || s.status === 'cancelled') add(name, s.note || 'it did not finish');
    else if (s.status === 'skipped' && !BY_CHOICE.test(s.note || '') && !NOTHING_TO_READ.test(s.note || '')) add(name, s.note || 'it did not run');
  }
  for (const s of Object.values(c.steps || {})) if (s && (s.status === 'failed' || s.result === 'broken')) add('Your step', s.note || 'it did not finish');
  if (c.ack && c.ack.env) add('Environment', 'the check before the test did not pass, and the test went on anyway');
  if (c.ack && c.ack.login) add('Sign-in', 'the UI was tested without signing in');
  if (c.ack && c.ack.data) add('Test data', 'the test went on without the prepared data');
  const { api, ui } = meta;
  const cannot = { api: [], ui: [] }; // what a track cannot do at all
  if (api && c.stages.api.status === 'done') {
    if (calls && !Object.keys(calls).length) add('API', 'the run made no call to the application');
    if (/PRZERWANO|BLOCKED|NIEPE/i.test(api.reportStatus || '')) add('API', 'the run was cut short: ' + api.reportStatus);
    if (api.endedEarly) add('API', 'the run ended early, near a limit: ' + api.endedEarly);
    const v = parseReport ? parseReport('execution', api.report, api.reportStatus) : null;
    if (parseReport && !v) add('API', 'the report could not be read');
    for (const s of (v && v.scope) || []) if (/NIE DA SI/i.test(s.tag)) cannot.api.push(s.text); else if (!/^ZROBIONO/i.test(s.tag)) add('API', 'left out: ' + s.text);
    if (v && v.skipped && !/^(brak|none|-)\.?$/i.test(v.skipped)) add('API', 'left out: ' + v.skipped);
  }
  if (ui && c.stages.ui.status === 'done') {
    const rows = String(ui.report || '').match(/^\s*\[a\d+\]\s*(PASS|FAIL)\b/gim) || [];
    if (!rows.length && !ui.baseline) add('UI', 'the run made no check');
    if (ui.endedEarly) add('UI', 'the run ended early, near a limit: ' + ui.endedEarly);
    const listed = notChecked ? notChecked(ui.report) : [];
    const textOf = (n) => n.text.replace(/^[-*•]\s*|^\d+[.)]\s*/, '').replace(/^\[[^\]]+\]\s*/, '');
    const left = listed.filter((n) => n.kind === 'skipped');
    for (const n of left.slice(0, 12)) add('UI', 'left out: ' + textOf(n));
    cannot.ui.push(...listed.filter((n) => n.kind === 'ui-cannot').map(textOf));
    if (!left.length && ui.partial) add('UI', ui.partial);
    else if (/^BLOCKED/i.test(ui.reportStatus || '')) add('UI', 'the run was blocked');
  }
  // What one track cannot do is the other one's work: a gap when the other did not run, or cannot do it either.
  const ran = (k) => c.stages[k] && c.stages[k].status === 'done';
  if (!ran('ui')) for (const t of cannot.api) add('API', 'cannot be checked through the API, and no UI test ran: ' + t);
  if (!ran('api')) for (const t of cannot.ui) add('UI', 'cannot be seen on a page, and no API test ran: ' + t);
  if (ran('api') && ran('ui')) for (const [i] of require('./findings').pairs(cannot.api, cannot.ui, { min: 0.35 })) add('API and UI', 'neither can check it: ' + cannot.api[i]);
  return out;
}

/** The result of a finished test in one word: defects | incomplete | passed | reviewed (nothing was executed). */
function outcome(c) {
  if (c.status !== 'done') return '';
  const items = (c.confirm && c.confirm.items) || [];
  if (items.some((i) => i.decision === 'defect')) return 'defects';
  if ((c.gaps || []).length) return 'incomplete';
  return ['api', 'ui'].some((k) => c.stages[k] && c.stages[k].status === 'done') ? 'passed' : 'reviewed';
}

/* ------------------------------------------------ how far it can be trusted ------------------------------------------------ */

const TARGET = 0.02;
/** P(X <= k) for X ~ Bin(n, p). */
function cdf(k, n, p) {
  if (p <= 0) return 1;
  if (p >= 1) return k >= n ? 1 : 0;
  let term = n * Math.log(1 - p), sum = Math.exp(term);
  for (let i = 1; i <= k; i++) { term += Math.log((n - i + 1) / i) + Math.log(p / (1 - p)); sum += Math.exp(term); }
  return Math.min(1, sum);
}
/** The largest share of wrong decisions that `wrong` mistakes in `n` decisions still allow (exact, one-sided 95 %). */
function upper(wrong, n) {
  if (!n) return 1;
  if (wrong >= n) return 1;
  let lo = wrong / n, hi = 1;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (cdf(wrong, n, mid) > 0.05) lo = mid; else hi = mid; }
  return hi;
}
/** How many more decisions without a mistake it takes to prove the target. */
function missing(wrong, n) {
  let need = n;
  while (upper(wrong, need) > TARGET && need < 5000) need += 1;
  return need - n;
}
const rate = (wrong, n) => ({ judged: n, wrong, upper: Math.round(upper(wrong, n) * 1000) / 1000, proven: upper(wrong, n) <= TARGET, missing: missing(wrong, n), target: TARGET });

/**
 * From the Full tests: only decisions a person looked at count (all of them in "compare"; in "on" the ones a person
 * overruled or agreed with). `alone`: how many results needed no person.
 */
function trust(cases) {
  let judged = 0, wrong = 0, confirmed = 0, results = 0;
  for (const c of cases || []) {
    if (!c || c.sample || !c.confirm) continue;
    for (const i of c.confirm.items || []) {
      if (!i.auto) continue;
      results++;
      if (i.auto !== 'confirmed') continue;
      confirmed++;
      if (!i.judged) continue;
      judged++; if (i.decision === 'not-defect') wrong++;
    }
  }
  return { ...rate(wrong, judged), results, confirmed, alone: results ? Math.round((confirmed / results) * 1000) / 1000 : null };
}

/** The benchmark with the real model (npm run eval:trust): one JSON line per run in eval/trust.jsonl. */
function benchTrust(evalDir) {
  let runs = [];
  try { runs = fs.readFileSync(path.join(evalDir, 'trust.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean); } catch (_) { /* none yet */ }
  const sum = (k) => runs.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  return { runs: runs.length, results: sum('results'), costUsd: Math.round(sum('costUsd') * 100) / 100, ...rate(sum('wrong'), sum('confirmed')) };
}

module.exports = { MODES, TARGET, waits, benchTrust, settings, judge, gaps, outcome, upper, missing, rate, trust };
