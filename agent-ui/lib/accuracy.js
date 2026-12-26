// How often the agents are right, measured, not claimed. Two sources, no model:
//
//   1. The tester's decisions. Every result of a Full test is confirmed as a defect or marked "not a defect" (a false
//      alarm). Precision = defects / decided results: overall, per layer (API, UI), per confidence the app gave the
//      result (so "Repeated" can be checked to really be surer than "Check by hand") and per week, to see the trend.
//   2. The benchmark (eval/): a shop with seeded defects. It is the only place recall is known (how many real defects
//      were found), because in real work nobody knows what was missed. Each live run of `npm run eval` adds a line to
//      eval/history.jsonl; eval/baseline.json is the accepted level a change must not fall below (scripts/eval-gate.js).
const fs = require('fs');
const path = require('path');

const WEEK = 7 * 24 * 3600 * 1000;
const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
const tally = () => ({ decided: 0, defects: 0, falseAlarms: 0 });
const add = (t, d) => { t.decided++; if (d === 'defect') t.defects++; else t.falseAlarms++; };
const done = (t) => ({ ...t, precision: ratio(t.defects, t.decided) });

/** Monday 00:00 UTC of the week of t. */
function weekOf(t) { const d = new Date(t); const day = (d.getUTCDay() + 6) % 7; return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day); }

/**
 * fromDecisions(cases, { now, weeks }) — cases: Full test cases ({ ticket, createdAt, updatedAt, confirm:{status, auto, items:[{layer, decision, confidence, severity}]} }).
 */
function fromDecisions(cases, { now = Date.now(), weeks = 8 } = {}) {
  const all = tally(); const layer = { api: tally(), ui: tally() }; const conf = {}; const sev = {}; const byWeek = new Map();
  let confirmed = 0, clean = 0;
  for (const c of cases || []) {
    if (!c || !c.confirm || c.confirm.status !== 'done') continue;
    confirmed++;
    if (c.confirm.auto) { clean++; continue; }
    const at = c.confirm.at || c.updatedAt || c.createdAt || now;
    for (const i of c.confirm.items || []) {
      if (i.auto === 'confirmed' && !i.judged) continue; // settled by the app, seen by nobody: no evidence of how right it is
      if (i.layer === 'step' || (i.decision !== 'defect' && i.decision !== 'not-defect')) continue; // a process step of the tester is no finding of an agent
      add(all, i.decision);
      if (layer[i.layer]) add(layer[i.layer], i.decision);
      const k = i.confidence || 'unknown'; add(conf[k] = conf[k] || tally(), i.decision);
      const s = i.severity || 'unknown'; add(sev[s] = sev[s] || tally(), i.decision);
      const w = weekOf(at); add(byWeek.get(w) || byWeek.set(w, tally()).get(w), i.decision);
    }
  }
  const start = weekOf(now) - (weeks - 1) * WEEK;
  const trend = Array.from({ length: weeks }, (_, k) => { const w = start + k * WEEK; return { week: new Date(w).toISOString().slice(0, 10), ...done(byWeek.get(w) || tally()) }; });
  return {
    ...done(all), cases: confirmed, cleanCases: clean,
    byLayer: { api: done(layer.api), ui: done(layer.ui) },
    byConfidence: Object.fromEntries(Object.entries(conf).map(([k, v]) => [k, done(v)])),
    bySeverity: Object.fromEntries(Object.entries(sev).map(([k, v]) => [k, done(v)])),
    trend,
  };
}

/** The benchmark's history (one JSON line per live run) and the accepted baseline. */
function benchmark(evalDir, { last = 10 } = {}) {
  let runs = [];
  try { runs = fs.readFileSync(path.join(evalDir, 'history.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter((r) => r && r.kind !== 'stability' && typeof r.recall === 'number'); } catch (_) { /* never run */ }
  let baseline = null; try { baseline = JSON.parse(fs.readFileSync(path.join(evalDir, 'baseline.json'), 'utf8')); } catch (_) { /* none accepted yet */ }
  const pick = (r) => ({ ...(r.clean == null ? {} : { clean: r.clean }), at: r.at, commit: r.commit || '', tickets: r.tickets || null, recall: r.recall, found: r.found, total: r.total, precision: r.precision == null ? null : r.precision, falseAlarms: r.falseAlarms, costUsd: r.costUsd == null ? null : r.costUsd, minutes: r.minutes == null ? null : r.minutes, efficiency: r.efficiency || null, agents: r.agents || null });
  return { runs: runs.slice(-last).map(pick), latest: runs.length ? pick(runs[runs.length - 1]) : null, baseline };
}

/**
 * gate(latest, baseline, { tolerance }) — does a new benchmark run keep the accepted level?
 * Recall may not fall more than `tolerance` (absolute, 0.05 = 5 points) below the baseline, false alarms may not grow
 * by more than baseline.falseAlarmsSlack (default 1). Returns { ok, reasons:[] }.
 */
function gate(latest, baseline, { tolerance = 0.05 } = {}) {
  if (!latest) return { ok: false, reasons: ['No benchmark result to check.'] };
  if (!baseline) return { ok: true, reasons: ['No baseline accepted yet: this result can become the first one.'] };
  const reasons = [];
  const same = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
  // A run with other agents in some phases measures those agents, not a change of the default flow.
  if (JSON.stringify(latest.agents || {}) !== JSON.stringify(baseline.agents || {})) return { ok: true, reasons: [`Other agents than the baseline (${JSON.stringify(latest.agents || {})}): not compared.`] };
  if (baseline.tickets && latest.tickets && !same(baseline.tickets, latest.tickets)) return { ok: true, reasons: [`Different tickets than the baseline (${latest.tickets.join(',')} vs ${baseline.tickets.join(',')}): not compared.`] };
  if (latest.recall < baseline.recall - tolerance) reasons.push(`Recall fell from ${pct(baseline.recall)} to ${pct(latest.recall)} (allowed: ${Math.round(tolerance * 100)} points).`);
  const slack = baseline.falseAlarmsSlack == null ? 1 : baseline.falseAlarmsSlack;
  if (typeof latest.falseAlarms === 'number' && typeof baseline.falseAlarms === 'number' && latest.falseAlarms > baseline.falseAlarms + slack) reasons.push(`False alarms grew from ${baseline.falseAlarms} to ${latest.falseAlarms} (allowed: +${slack}).`);
  return { ok: !reasons.length, reasons: reasons.length ? reasons : [`Recall ${pct(latest.recall)} (baseline ${pct(baseline.recall)}), false alarms ${latest.falseAlarms} (baseline ${baseline.falseAlarms}).`] };
}
const pct = (x) => (x == null ? '-' : Math.round(x * 100) + '%');

module.exports = { fromDecisions, benchmark, gate, weekOf };
