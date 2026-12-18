// Build metric: the user asks in plain words ("bugs this month in each of the 4 apps"), the AI turns the question into
// a chart spec, and the server computes the chart from what Flawtrace recorded.
//
// The AI never writes code and never sees a database: it only fills in a small JSON spec (dataset, measure, filters,
// period, grouping, time interval, chart type). Every part of the spec is checked against the catalogue below before
// anything is computed, so a wrong answer from the model ends as a clear error or a corrected chart, never as a made-up
// number. The same spec can be changed by hand in the page, without the AI, and saved charts are recomputed on every
// view, so they stay live.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY = 86400000;
const MAX_SERIES = 8; // a ninth series folds into "Other"
const MAX_CATEGORIES = 30;
const MAX_SAVED = 30;
const SEV = { krytyczny: 'Critical', wazny: 'Major', drobny: 'Minor' };
const err = (status, message) => Object.assign(new Error(message), { status });
const projectOf = (t) => { const m = String(t || '').toUpperCase().match(/^([A-Z][A-Z0-9_]*)-\d+/); return m ? m[1] : ''; };
const ticketOf = (t) => { const m = String(t || '').toUpperCase().match(/^[A-Z][A-Z0-9_]*-\d+/); return m ? m[0] : String(t || '').slice(0, 40); };
const num = (v) => (Number.isFinite(v) ? v : null);

/**
 * The datasets the AI may ask about. Each has a time field (what "this month" is measured on), dimensions (text
 * values to filter and group by) and numeric fields (to sum or average). rows(raw) builds the rows.
 */
const DATASETS = {
  bugs: {
    noun: 'bugs',
    label: 'Bugs in the bug registry',
    about: 'Every finding in the bug registry: found by Flawtrace agents, imported from Jira issues or Jira comments.',
    time: 'created',
    dims: { app: 'Application', service: 'Service', severity: 'Severity', origin: 'Where the bug came from', project: 'Jira project', ticket: 'Ticket' },
    nums: {},
    rows: (r) => (r.bugs || []).map((b) => {
      const s = String(b.source || '');
      return {
        created: b.createdAt, app: b.label || r.label(b.agent) || 'Unknown', service: b.service || 'Unknown',
        severity: SEV[b.severity] || b.severity || 'Unknown', project: projectOf(b.ticket) || 'Unknown', ticket: ticketOf(b.ticket),
        origin: /^jira:[^#]+#/.test(s) ? 'Jira comment' : /^jira:/.test(s) ? 'Jira issue' : 'Found by Flawtrace',
      };
    }),
  },
  defects: {
    noun: 'confirmed defects',
    label: 'Confirmed defects',
    about: 'Results of Full tests the tester confirmed as defects, with their retests after a fix.',
    time: 'created',
    dims: { app: 'Application', layer: 'Test layer', severity: 'Severity', state: 'State', project: 'Jira project', retest: 'Last retest result' },
    nums: { retests: 'Number of retests', days_to_fix: 'Days to a verified fix' },
    rows: (r) => {
      const fam = new Map((r.cases || []).map((c) => [c.id, (c.options && c.options.family) || '']));
      return (r.defects || []).map((d) => {
        const rt = d.retests || []; // newest first
        const ok = rt.slice().reverse().find((x) => x.result === 'not reproduced');
        return {
          created: d.createdAt, app: r.label(fam.get(d.caseId)) || 'Unknown', layer: d.layer || 'Unknown', severity: SEV[d.severity] || d.severity || 'Unknown',
          state: d.state || 'open', project: projectOf(d.ticket) || 'Unknown', retest: rt.length ? String(rt[0].result || 'unknown') : 'none',
          retests: rt.length, days_to_fix: ok && ok.at && d.createdAt ? (ok.at - d.createdAt) / DAY : null,
        };
      });
    },
  },
  runs: {
    noun: 'runs',
    label: 'Agent runs',
    about: 'Every run of an agent: static review, API and UI tests, pentest, autotests and the rest.',
    time: 'started',
    dims: { agent: 'Agent or application', status: 'Status', project: 'Jira project' },
    nums: { cost_usd: 'Cost in USD', duration_min: 'Duration in minutes', audit_issues: 'Audit issues in the report' },
    rows: (r) => (r.runs || []).map((m) => ({
      started: m.startedAt, agent: r.label(m.agent) || m.agent || 'Unknown', status: m.status || 'Unknown', project: projectOf(m.ticket) || 'Unknown',
      cost_usd: num(m.costUsd), duration_min: m.finishedAt && m.startedAt ? (m.finishedAt - m.startedAt) / 60000 : null,
      audit_issues: m.audit && Array.isArray(m.audit.issues) ? m.audit.issues.length : null,
    })),
  },
  fulltests: {
    noun: 'Full tests',
    label: 'Full tests',
    about: 'Full tests of a ticket: static review, whitebox, test design, API and UI execution, confirmed by the tester.',
    time: 'started',
    dims: { app: 'Application', status: 'Status', project: 'Jira project', environment: 'Environment on the first check' },
    nums: { cost_usd: 'Cost in USD', budget_usd: 'Budget in USD', defects: 'Confirmed defects', false_alarms: 'Results rejected as not a defect', lead_time_h: 'Lead time in hours' },
    rows: (r) => (r.cases || []).map((c) => {
      const items = ((c.confirm && c.confirm.items) || []).filter((i) => i.layer !== 'step');
      return {
        started: c.createdAt, app: r.label((c.options && c.options.family) || '') || 'Unknown', status: c.status || 'Unknown', project: projectOf(c.ticket) || 'Unknown',
        environment: c.env ? (c.env.status === 'ok' && (c.env.tries || 1) <= 1 ? 'Ready' : 'Not ready') : 'Not checked',
        cost_usd: num(c.costUsd), budget_usd: num(c.options && c.options.budgetUsd),
        defects: items.filter((i) => i.decision === 'defect').length, false_alarms: items.filter((i) => i.decision === 'not-defect').length,
        lead_time_h: c.status === 'done' && c.updatedAt && c.createdAt ? (c.updatedAt - c.createdAt) / 3600000 : null,
      };
    }),
  },
  suite: {
    noun: 'suite runs',
    label: 'Regression suite runs',
    about: 'Runs of the regression test suite (Test suite), with the result of every test.',
    time: 'started',
    dims: { outcome: 'Run outcome' },
    nums: { tests: 'Tests in the run', passed: 'Passed tests', failed: 'Failed tests', pass_rate: 'Pass rate in %' },
    rows: (r) => (r.suiteRuns || []).map((s) => {
      const v = Object.values(s.results || {});
      const passed = v.filter((x) => x === 'passed').length, failed = v.filter((x) => x === 'failed' || x === 'error').length;
      return { started: s.startedAt, outcome: failed ? 'Some failed' : v.length ? 'All passed' : 'No results', tests: v.length || num(s.total), passed, failed, pass_rate: v.length ? (passed / v.length) * 100 : null };
    }),
  },
  jira_defects: {
    noun: 'Jira defects',
    label: 'Defects in Jira',
    about: 'Bug issues in Jira with their creation and resolution, for opened-versus-closed and resolution time.',
    time: 'created',
    dims: { project: 'Jira project', state: 'Open or resolved' },
    nums: { resolution_days: 'Days to resolve' },
    rows: (r) => (r.lifecycle || []).map((i) => ({
      created: i.created, project: projectOf(i.key) || 'Unknown', state: i.resolved ? 'Resolved' : 'Open',
      resolution_days: i.resolved && i.created ? (i.resolved - i.created) / DAY : null,
    })),
  },
};

const OPS = ['count', 'sum', 'avg', 'median', 'min', 'max', 'share'];
const FILTER_OPS = ['is', 'is_not', 'in', 'not_in', 'contains', 'gte', 'lte'];
const PRESETS = ['today', 'this_week', 'last_7_days', 'this_month', 'last_month', 'last_30_days', 'last_90_days', 'this_quarter', 'this_year', 'last_year', 'all'];
const INTERVALS = ['day', 'week', 'month'];
const CHARTS = ['bar', 'stacked', 'line', 'area', 'pie', 'number', 'table'];

/** The start of the day, ISO week or month of t, in local time. */
function bucketStart(t, interval) {
  const d = new Date(t); d.setHours(0, 0, 0, 0);
  if (interval === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (interval === 'month') d.setDate(1);
  return d.getTime();
}
function nextBucket(t, interval) {
  const d = new Date(t);
  if (interval === 'day') d.setDate(d.getDate() + 1);
  else if (interval === 'week') d.setDate(d.getDate() + 7);
  else d.setMonth(d.getMonth() + 1);
  return d.getTime();
}
function bucketLabel(t, interval) {
  const d = new Date(t);
  if (interval === 'month') return d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
  return (interval === 'week' ? 'Week of ' : '') + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** A period spec to a window { from, to, label }. */
function resolvePeriod(p, now) {
  const today = bucketStart(now, 'day');
  if (p && (p.from || p.to)) {
    const from = p.from ? Date.parse(p.from) : 0, to = p.to ? Date.parse(p.to) + DAY : now + 1;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw err(400, 'The period dates are not valid (use YYYY-MM-DD, from before to).');
    return { from, to, label: `${p.from || 'start'} to ${p.to || 'today'}` };
  }
  const pre = (p && p.preset) || 'last_90_days';
  const d = new Date(today);
  switch (pre) {
    case 'today': return { from: today, to: now + 1, label: 'today' };
    case 'this_week': return { from: bucketStart(now, 'week'), to: now + 1, label: 'this week' };
    case 'last_7_days': return { from: today - 6 * DAY, to: now + 1, label: 'the last 7 days' };
    case 'this_month': return { from: bucketStart(now, 'month'), to: now + 1, label: 'this month' };
    case 'last_month': { const to = bucketStart(now, 'month'); const f = new Date(to); f.setMonth(f.getMonth() - 1); return { from: f.getTime(), to, label: 'last month' }; }
    case 'last_30_days': return { from: today - 29 * DAY, to: now + 1, label: 'the last 30 days' };
    case 'last_90_days': return { from: today - 89 * DAY, to: now + 1, label: 'the last 90 days' };
    case 'this_quarter': { d.setDate(1); d.setMonth(d.getMonth() - (d.getMonth() % 3)); return { from: d.getTime(), to: now + 1, label: 'this quarter' }; }
    case 'this_year': { d.setMonth(0, 1); return { from: d.getTime(), to: now + 1, label: 'this year' }; }
    case 'last_year': { d.setMonth(0, 1); const to = d.getTime(); d.setFullYear(d.getFullYear() - 1); return { from: d.getTime(), to, label: 'last year' }; }
    case 'all': return { from: 0, to: now + 1, label: 'all time' };
    default: throw err(400, `Unknown period "${pre}". Use one of: ${PRESETS.join(', ')}.`);
  }
}

/**
 * Checks a spec against the catalogue and fills in the defaults. Fixes what has one obvious fix (a chart type that
 * cannot show the data) and says so in notes; anything else is an error naming what is allowed.
 */
function normalize(input) {
  const s = input && typeof input === 'object' ? input : {};
  const notes = [];
  const ds = DATASETS[s.dataset];
  if (!ds) throw err(400, `Unknown dataset "${s.dataset}". Use one of: ${Object.keys(DATASETS).join(', ')}.`);
  const dims = Object.keys(ds.dims), nums = Object.keys(ds.nums), fields = [...dims, ...nums];
  const m = s.measure && typeof s.measure === 'object' ? s.measure : { op: s.measure || 'count' };
  const op = String(m.op || 'count');
  if (!OPS.includes(op)) throw err(400, `Unknown measure "${op}". Use one of: ${OPS.join(', ')}.`);
  let field = null;
  if (['sum', 'avg', 'median', 'min', 'max'].includes(op)) {
    if (!nums.includes(m.field)) throw err(400, `"${op}" needs a numeric field of ${s.dataset}: ${nums.join(', ') || 'this dataset has none, so only count and share work'}.`);
    field = m.field;
  }
  const filt = (f) => {
    if (!f || !fields.includes(f.field)) throw err(400, `Unknown filter field "${f && f.field}" for ${s.dataset}. Use one of: ${fields.join(', ')}.`);
    const fop = String(f.op || (Array.isArray(f.value) ? 'in' : 'is'));
    if (!FILTER_OPS.includes(fop)) throw err(400, `Unknown filter "${fop}". Use one of: ${FILTER_OPS.join(', ')}.`);
    let value = f.value;
    if (fop === 'in' || fop === 'not_in') value = (Array.isArray(value) ? value : [value]).map(String).slice(0, 50);
    else if (fop === 'gte' || fop === 'lte') { value = Number(value); if (!Number.isFinite(value) || !nums.includes(f.field)) throw err(400, `"${fop}" works on a numeric field with a number: ${nums.join(', ') || 'none here'}.`); }
    else value = String(value == null ? '' : value).slice(0, 200);
    return { field: f.field, op: fop, value };
  };
  const filters = (Array.isArray(s.filters) ? s.filters : []).slice(0, 10).map(filt);
  const where = op === 'share' ? (Array.isArray(m.where) ? m.where : []).slice(0, 5).map(filt) : [];
  if (op === 'share' && !where.length) throw err(400, '"share" needs measure.where: the condition whose share of all rows is shown, in %.');
  const groupBy = s.groupBy == null || s.groupBy === '' ? null : String(s.groupBy);
  if (groupBy && !dims.includes(groupBy)) throw err(400, `Cannot group by "${groupBy}". Use one of: ${dims.join(', ')}.`);
  const interval = s.interval == null || s.interval === '' ? null : String(s.interval);
  if (interval && !INTERVALS.includes(interval)) throw err(400, `Unknown interval "${interval}". Use one of: ${INTERVALS.join(', ')}.`);
  const p = s.period && typeof s.period === 'object' ? s.period : { preset: s.period || 'last_90_days' };
  const period = p.from || p.to ? { from: p.from ? String(p.from).slice(0, 10) : '', to: p.to ? String(p.to).slice(0, 10) : '' } : { preset: String(p.preset || 'last_90_days') };
  if (period.preset && !PRESETS.includes(period.preset)) throw err(400, `Unknown period "${period.preset}". Use one of: ${PRESETS.join(', ')}.`);
  let chart = String(s.chart || '');
  if (!CHARTS.includes(chart)) chart = interval ? 'line' : groupBy ? 'bar' : 'number';
  const fix = (to, why) => { notes.push(`Shown as ${to}: ${why}.`); chart = to; };
  if ((chart === 'line' || chart === 'area') && !interval) fix(groupBy ? 'bar' : 'number', 'a line needs a time interval');
  if (chart === 'pie' && interval) fix(groupBy ? 'stacked' : 'bar', 'a pie cannot show change over time');
  if (chart === 'pie' && !groupBy) fix('number', 'a pie needs something to split by');
  if (chart === 'pie' && !['count', 'sum'].includes(op)) fix('bar', 'a pie only shows parts of a whole (count or sum)');
  if (chart === 'number' && (groupBy || interval)) chart = interval ? 'line' : 'bar';
  if (chart === 'stacked' && !(groupBy && interval)) chart = groupBy || interval ? 'bar' : 'number';
  if (chart === 'stacked' && !['count', 'sum'].includes(op)) fix(interval ? 'line' : 'bar', 'stacking only adds up counts and sums');
  const limit = Math.max(1, Math.min(MAX_CATEGORIES, Number(s.limit) || 12));
  const sort = ['desc', 'asc', 'label'].includes(s.sort) ? s.sort : 'desc';
  const title = String(s.title || '').trim().slice(0, 120);
  return { spec: { title, dataset: s.dataset, measure: { op, ...(field ? { field } : {}), ...(where.length ? { where } : {}) }, filters, period, groupBy, interval, chart, sort, limit }, notes };
}

const test = (row, f) => {
  const v = row[f.field];
  switch (f.op) {
    case 'is': return String(v).toLowerCase() === f.value.toLowerCase();
    case 'is_not': return String(v).toLowerCase() !== f.value.toLowerCase();
    case 'in': return f.value.some((x) => String(v).toLowerCase() === x.toLowerCase());
    case 'not_in': return !f.value.some((x) => String(v).toLowerCase() === x.toLowerCase());
    case 'contains': return String(v).toLowerCase().includes(f.value.toLowerCase());
    case 'gte': return Number.isFinite(v) && v >= f.value;
    case 'lte': return Number.isFinite(v) && v <= f.value;
    default: return false;
  }
};
function aggregate(rows, m) {
  if (m.op === 'count') return rows.length;
  if (m.op === 'share') return rows.length ? (rows.filter((r) => m.where.every((f) => test(r, f))).length / rows.length) * 100 : null;
  const v = rows.map((r) => r[m.field]).filter(Number.isFinite);
  if (!v.length) return m.op === 'sum' ? 0 : null;
  if (m.op === 'sum') return v.reduce((a, b) => a + b, 0);
  if (m.op === 'avg') return v.reduce((a, b) => a + b, 0) / v.length;
  if (m.op === 'min') return Math.min(...v);
  if (m.op === 'max') return Math.max(...v);
  const s = v.sort((a, b) => a - b), k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}
const unitOf = (ds, m) => (m.op === 'share' ? '%' : m.op === 'count' ? 'count' : /usd/.test(m.field) ? 'USD' : /rate/.test(m.field) ? '%' : /_h$/.test(m.field) ? 'h' : /days/.test(m.field) ? 'd' : /_min$/.test(m.field) ? 'min' : '');

/** Computes a spec over the data. Returns the normalized spec and the chart data. */
function run(raw, input, now = Date.now()) {
  const { spec, notes } = normalize(input);
  const ds = DATASETS[spec.dataset];
  const per = resolvePeriod(spec.period, now);
  const all = ds.rows({ ...raw, label: raw.label || ((k) => k) });
  const rows = all.filter((r) => Number.isFinite(r[ds.time]) && r[ds.time] >= per.from && r[ds.time] < per.to && spec.filters.every((f) => test(r, f)));
  const m = spec.measure;
  // The groups, largest first; past MAX_SERIES (time charts) or the limit (category charts) they fold into "Other".
  let groups = [];
  if (spec.groupBy) {
    const by = new Map();
    for (const r of rows) { const k = String(r[spec.groupBy]); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
    groups = [...by.entries()].map(([name, rs]) => ({ name, rows: rs, value: aggregate(rs, m) }));
    if (spec.sort === 'label') groups.sort((a, b) => a.name.localeCompare(b.name));
    else groups.sort((a, b) => ((spec.sort === 'asc' ? 1 : -1) * ((a.value ?? -Infinity) - (b.value ?? -Infinity))) || a.name.localeCompare(b.name));
    const cap = spec.interval ? MAX_SERIES : spec.limit;
    if (groups.length > cap) {
      const rest = groups.slice(cap - 1).flatMap((g) => g.rows);
      groups = groups.slice(0, cap - 1).concat([{ name: 'Other', rows: rest, value: aggregate(rest, m) }]);
      notes.push(`Only the ${cap - 1} largest are named; the rest are under "Other".`);
    }
  }
  const yName = m.op === 'count' ? `Number of ${ds.noun}` : m.op === 'share' ? `% of ${ds.noun}` : `${{ sum: 'Total', avg: 'Average', median: 'Median', min: 'Lowest', max: 'Highest' }[m.op]} ${String(ds.nums[m.field]).replace(/^./, (c) => c.toLowerCase())}`;
  const axis = { value: yName, category: spec.interval ? { day: 'Day', week: 'Week', month: 'Month' }[spec.interval] : spec.groupBy ? ds.dims[spec.groupBy] : '', series: spec.interval && spec.groupBy ? ds.dims[spec.groupBy] : '' };
  const out = { spec, notes, axis, title: spec.title || autoTitle(spec, per), period: { from: per.from, to: per.to, label: per.label }, unit: unitOf(ds, m), n: rows.length, generatedAt: now };
  if (spec.interval) {
    const first = per.from ? per.from : rows.length ? Math.min(...rows.map((r) => r[ds.time])) : now;
    const keys = [];
    for (let t = bucketStart(first, spec.interval); t < per.to && keys.length < 400; t = nextBucket(t, spec.interval)) keys.push(t);
    const idx = (t) => { let i = keys.length - 1; while (i > 0 && keys[i] > t) i--; return i; };
    const series = (spec.groupBy ? groups : [{ name: m.op === 'count' ? 'Count' : (ds.nums[m.field] || 'Value'), rows }]).map((g) => {
      const b = keys.map(() => []);
      for (const r of g.rows) b[idx(r[ds.time])].push(r);
      return { name: g.name, values: b.map((rs) => (rs.length || m.op === 'count' || m.op === 'sum' ? aggregate(rs, m) : null)) };
    });
    return { ...out, kind: 'time', labels: keys.map((t) => bucketLabel(t, spec.interval)), starts: keys, series, total: aggregate(rows, m) };
  }
  if (spec.groupBy) return { ...out, kind: 'category', labels: groups.map((g) => g.name), series: [{ name: m.op === 'count' ? 'Count' : (ds.nums[m.field] || 'Value'), values: groups.map((g) => g.value) }], total: aggregate(rows, m) };
  return { ...out, kind: 'number', labels: [], series: [], total: aggregate(rows, m) };
}

function autoTitle(spec, per) {
  const ds = DATASETS[spec.dataset], m = spec.measure;
  const what = m.op === 'count' ? ds.label : m.op === 'share' ? `Share of ${ds.label.toLowerCase()} where ${m.where.map((f) => `${f.field} ${f.op.replace('_', ' ')} ${[].concat(f.value).join(', ')}`).join(' and ')}`
    : `${{ sum: 'Total', avg: 'Average', median: 'Median', min: 'Lowest', max: 'Highest' }[m.op]} ${String(ds.nums[m.field]).toLowerCase()} of ${ds.label.toLowerCase()}`;
  const by = spec.groupBy ? ` by ${ds.dims[spec.groupBy].toLowerCase()}` : '';
  const when = spec.interval ? ` per ${spec.interval}` : '';
  return `${what}${by}${when}, ${per.label}`;
}

/** What the AI and the manual editor may use: datasets, fields, and the values each text field has in the data. */
function catalog(raw) {
  const out = {};
  for (const [key, ds] of Object.entries(DATASETS)) {
    const rows = ds.rows({ ...raw, label: raw.label || ((k) => k) });
    const values = {};
    for (const d of Object.keys(ds.dims)) {
      const c = new Map(); rows.forEach((r) => { const v = String(r[d]); c.set(v, (c.get(v) || 0) + 1); });
      values[d] = [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, d === 'ticket' ? 15 : 25).map(([v]) => v);
    }
    out[key] = { label: ds.label, about: ds.about, rows: rows.length, time: ds.time, dims: ds.dims, nums: ds.nums, values };
  }
  return { datasets: out, ops: OPS, filterOps: FILTER_OPS, presets: PRESETS, intervals: INTERVALS, charts: CHARTS };
}

const SYSTEM = `You build charts for a test management app. The user asks a question about their testing data in any
language; you answer ONLY with one JSON object, no prose and no code fences:
{"spec": {...}, "explain": "<one short sentence in the user's language saying what the chart shows>"}

The spec has these keys (omit a key to use its default):
  title     short chart title in the user's language
  dataset   one of the datasets in the catalogue
  measure   {"op": "count"} | {"op": "sum"|"avg"|"median"|"min"|"max", "field": <numeric field>}
            | {"op": "share", "where": [<filter>, ...]} (the % of rows matching the condition)
  filters   [{"field": <field>, "op": "is"|"is_not"|"in"|"not_in"|"contains"|"gte"|"lte", "value": <text, list or number>}]
  period    {"preset": <preset>} or {"from": "YYYY-MM-DD", "to": "YYYY-MM-DD"}; default last_90_days
  groupBy   a text field to split by (one bar, slice or line per value), or null
  interval  "day" | "week" | "month" for change over time, or null
  chart     "bar" | "stacked" | "line" | "area" | "pie" | "number" | "table"
  sort      "desc" | "asc" | "label";  limit  how many groups to show (1-30)

Rules:
- Use only datasets, fields and presets from the catalogue. Text filter values must be written as in "values".
- "Application" or "app" means the app field (or agent for runs). "Bug" means the bugs dataset unless the user says
  confirmed defect, Jira defect, run or test.
- Comparing groups: groupBy + bar (or pie for parts of a whole). Change over time: interval + line, or stacked bars
  when also split by a group. A single figure: chart "number".
- If the user names specific values (four apps, two services), filter to them with "in".
- If the question changes an earlier chart ("now per week", "only critical"), start from the previous spec given
  and change only what was asked.
- If the data cannot answer the question, pick the closest chart and say in "explain" what it shows instead.`;

/** Takes the first JSON object out of a model answer. */
function parseAnswer(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('The AI did not answer with a chart spec.');
  const j = JSON.parse(t.slice(a, b + 1));
  return j.spec ? j : { spec: j, explain: '' };
}

/**
 * create({ file, data, complete }): the store of saved charts and the AI step.
 * data() returns the raw data (same as the process metrics); complete(system, input) calls the selected AI provider.
 */
function create({ file, data, complete, now = () => Date.now() }) {
  let saved = [];
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')).filter((x) => x && x.id && x.spec); } catch (_) { saved = []; }
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(saved, null, 1)); fs.renameSync(tmp, file);
  };
  const safeRun = (spec) => { try { return run(data(), spec, now()); } catch (e) { return { error: e.message }; } };

  /** Asks the AI for a spec, checks it, and computes it. One retry with the error if the first spec is invalid. */
  async function ask({ prompt, previous }) {
    const q = String(prompt || '').trim();
    if (!q) throw err(400, 'Write what you want to see.');
    if (q.length > 1000) throw err(400, 'Keep the question under 1000 characters.');
    const raw = data();
    const cat = catalog(raw);
    const today = new Date(now()).toISOString().slice(0, 10);
    let input = `Today is ${today}.\nCatalogue:\n${JSON.stringify(cat)}\n`;
    if (previous && typeof previous === 'object') input += `\nPrevious spec (the chart on screen):\n${JSON.stringify(previous)}\n`;
    input += `\nQuestion:\n${q}`;
    let lastErr = null, provider = '', costUsd = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try { r = await complete(SYSTEM, input, { timeoutMs: 120000, purpose: 'metric-builder' }); } catch (e) { throw err(502, 'The AI provider did not answer: ' + ((e && e.message) || e)); }
      provider = r.provider || ''; costUsd += r.costUsd || 0;
      try {
        const a = parseAnswer(r.text);
        const result = run(raw, a.spec, now());
        return { prompt: q, explain: String(a.explain || '').slice(0, 400), result, attempts: attempt + 1, provider, costUsd: costUsd || null };
      } catch (e) {
        lastErr = e;
        input += `\n\nYour answer:\n${String(r.text).slice(0, 2000)}\nIt was rejected: ${e.message}\nAnswer again with a corrected JSON object only.`;
      }
    }
    throw err(422, 'The AI could not build a valid chart: ' + (lastErr && lastErr.message));
  }

  return {
    ask,
    run: (spec) => run(data(), spec, now()),
    catalog: () => catalog(data()),
    list: () => saved.map((s) => ({ ...s, result: safeRun(s.spec) })),
    add({ title, prompt, explain, spec }) {
      if (saved.length >= MAX_SAVED) throw err(409, `At most ${MAX_SAVED} charts can be saved. Remove one first.`);
      const { spec: clean } = normalize(spec);
      if (title) clean.title = String(title).trim().slice(0, 120);
      const rec = { id: crypto.randomBytes(6).toString('hex'), title: clean.title, prompt: String(prompt || '').slice(0, 1000), explain: String(explain || '').slice(0, 400), spec: clean, createdAt: now() };
      saved.unshift(rec); save();
      return { ...rec, result: safeRun(rec.spec) };
    },
    remove(id) {
      const i = saved.findIndex((s) => s.id === id);
      if (i < 0) throw err(404, 'No such chart.');
      saved.splice(i, 1); save();
      return { ok: true };
    },
  };
}

module.exports = { create, run, normalize, catalog, parseAnswer, resolvePeriod, DATASETS, SYSTEM };
