const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mb = require('../lib/metric-builder');

const NOW = new Date(2026, 11, 14, 12).getTime();
const DAY = 86400000;
const LABELS = { core: 'App A', svc: 'App B', mcp: 'App C', ops: 'App D' };
const bug = (agent, daysAgo, severity = 'wazny', service = 'cart', source = '') => ({ agent, label: LABELS[agent], service, severity, source, ticket: 'SHOP-1', createdAt: NOW - daysAgo * DAY });
const raw = {
  label: (k) => LABELS[k] || k,
  bugs: [bug('core', 1), bug('core', 2, 'krytyczny'), bug('svc', 3), bug('mcp', 4), bug('ops', 5), bug('ops', 6), bug('ops', 7, 'drobny'), bug('core', 40), bug('svc', 70, 'wazny', 'orders', 'jira:SHOP-9')],
  runs: [{ agent: 'core', status: 'done', ticket: 'SHOP-1', startedAt: NOW - DAY, finishedAt: NOW - DAY + 600000, costUsd: 2 }, { agent: 'svc', status: 'done', ticket: 'SHOP-2', startedAt: NOW - 2 * DAY, finishedAt: NOW - 2 * DAY + 1200000, costUsd: 4 }],
  cases: [], defects: [], suiteRuns: [], lifecycle: [],
};

test('bugs this month per app, for four apps', () => {
  const r = mb.run(raw, { dataset: 'bugs', groupBy: 'app', period: { preset: 'this_month' }, filters: [{ field: 'app', op: 'in', value: ['App A', 'App B', 'App C', 'App D'] }], chart: 'bar' }, NOW);
  assert.equal(r.kind, 'category');
  assert.deepEqual(r.labels, ['App D', 'App A', 'App B', 'App C']);
  assert.deepEqual(r.series[0].values, [3, 2, 1, 1]);
  assert.equal(r.total, 7);
  assert.match(r.title, /this month/);
});

test('time series split by a group, and an average of a numeric field', () => {
  const r = mb.run(raw, { dataset: 'bugs', groupBy: 'severity', interval: 'week', period: { preset: 'last_30_days' }, chart: 'stacked' }, NOW);
  assert.equal(r.kind, 'time');
  assert.equal(r.chart, undefined);
  assert.equal(r.spec.chart, 'stacked');
  assert.equal(r.series.reduce((a, s) => a + s.values.reduce((x, y) => x + y, 0), 0), 7);
  const c = mb.run(raw, { dataset: 'runs', measure: { op: 'avg', field: 'duration_min' }, period: { preset: 'last_7_days' } }, NOW);
  assert.equal(c.kind, 'number'); assert.equal(c.total, 15); assert.equal(c.unit, 'min');
  const s = mb.run(raw, { dataset: 'bugs', measure: { op: 'share', where: [{ field: 'severity', op: 'is', value: 'Critical' }] }, period: { preset: 'all' } }, NOW);
  assert.ok(Math.abs(s.total - 100 / 9) < 1e-9);
});

test('the spec is checked: unknown parts are errors, impossible charts are corrected', () => {
  assert.throws(() => mb.normalize({ dataset: 'users' }), /Unknown dataset/);
  assert.throws(() => mb.normalize({ dataset: 'bugs', measure: { op: 'avg', field: 'cost_usd' } }), /numeric field/);
  assert.throws(() => mb.normalize({ dataset: 'bugs', groupBy: 'password' }), /Cannot group/);
  assert.throws(() => mb.normalize({ dataset: 'bugs', filters: [{ field: 'x', value: 1 }] }), /Unknown filter field/);
  assert.throws(() => mb.normalize({ dataset: 'bugs', period: { preset: 'forever' } }), /Unknown period/);
  const { spec, notes } = mb.normalize({ dataset: 'bugs', chart: 'line', groupBy: 'app' });
  assert.equal(spec.chart, 'bar'); assert.equal(notes.length, 1);
  assert.equal(mb.normalize({ dataset: 'bugs', chart: 'pie' }).spec.chart, 'number');
});

test('more groups than fit fold into Other', () => {
  const many = { ...raw, bugs: Array.from({ length: 12 }, (_, i) => ({ ...bug('core', 1), service: 's' + i })) };
  const r = mb.run(many, { dataset: 'bugs', groupBy: 'service', interval: 'day', period: { preset: 'last_7_days' } }, NOW);
  assert.equal(r.series.length, 8); assert.equal(r.series[7].name, 'Other');
});

test('the AI answer is parsed, checked, retried once with the error, and saved charts stay live', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-'));
  const calls = [];
  const answers = ['Sure: {"spec":{"dataset":"bugs","groupBy":"colour"}}', '```json\n{"spec":{"dataset":"bugs","groupBy":"app","period":{"preset":"this_month"},"chart":"bar","title":"Bugs per app"},"explain":"Bugs this month per app."}\n```'];
  const data = { ...raw, bugs: raw.bugs.slice() };
  const store = mb.create({ file: path.join(dir, 'c.json'), data: () => data, now: () => NOW, complete: async (sys, input) => { calls.push(input); return { text: answers[calls.length - 1], provider: 'test' }; } });
  const a = await store.ask({ prompt: 'ile bugów w tym miesiącu w każdej aplikacji' });
  assert.equal(a.attempts, 2); assert.match(calls[1], /Cannot group by "colour"/);
  assert.match(calls[0], /"App D"/); // the catalogue carries the real values
  assert.equal(a.result.total, 7); assert.equal(a.explain, 'Bugs this month per app.');
  const saved = store.add({ prompt: a.prompt, explain: a.explain, spec: a.result.spec });
  assert.equal(saved.result.total, 7);
  data.bugs.push(bug('core', 0));
  const again = mb.create({ file: path.join(dir, 'c.json'), data: () => data, now: () => NOW, complete: async () => ({ text: '' }) });
  assert.equal(again.list()[0].result.total, 8); // recomputed, not a snapshot
  await assert.rejects(again.ask({ prompt: 'x' }), /could not build/);
  assert.throws(() => again.remove('000000000000'), /No such chart/);
  again.remove(saved.id); assert.equal(again.list().length, 0);
});
