// The benchmark on the public site: only the latest full run, as measured; nothing without one.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sb = require('../cloud/site-benchmark');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sitebench-'));
const line = (o) => JSON.stringify({ at: '2026-12-17T06:00:00.000Z', commit: 'abcdef1234', recall: 0.6, found: 18, total: 30, falseAlarms: 2, precision: 0.9, costUsd: 7.5, minutes: 41, phase: { static: '6/7', whitebox: '4/4', api: '9/12', ui: '3/7' }, ...o });

test('no history, or only single-ticket runs: no section', () => {
  const d = dir();
  assert.equal(sb.section(d), '');
  fs.writeFileSync(path.join(d, 'history.jsonl'), line({ tickets: ['BENCH-2'], recall: 1, found: 9, total: 9 }) + '\n');
  assert.equal(sb.section(d), '', 'one easy ticket is not shown as the result');
});

test('the latest full run is shown as it was, not the best one', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'history.jsonl'), [
    line({ tickets: ['BENCH-1', 'BENCH-2', 'BENCH-3'], recall: 0.8, found: 24, at: '2026-12-01T00:00:00Z' }),
    line({ kind: 'stability', tickets: null }),
    line({ tickets: ['BENCH-1', 'BENCH-2', 'BENCH-3'] }),
    line({ tickets: ['BENCH-2'], recall: 1, found: 9, total: 9, at: '2026-12-18T00:00:00Z' }),
    line({ tickets: ['BENCH-1', 'BENCH-2', 'BENCH-3'], recall: 0.43, found: 13, at: '2026-12-19T00:00:00Z', phase: { static: '6/7', whitebox: '4/4', api: null, ui: null } }),
  ].join('\n') + '\n');
  const h = sb.section(d);
  assert.match(h, /18 of 30 \(60%\)/);
  assert.match(h, /False alarms \(traps reported as defects\)<\/th><td>2</);
  assert.match(h, /point at a planted defect<\/th><td>90%/);
  assert.match(h, /\$7\.50/); assert.match(h, /41 min/); assert.match(h, /2026-12-17, version abcdef1/);
  assert.doesNotMatch(h, /24 of 30/);
  assert.doesNotMatch(h, /13 of 30/, 'a run whose API and UI phases never started is not shown');
});

test('the landing page has the place for it and no stale claim about private repositories', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'cloud', 'site', 'index.html'), 'utf8');
  assert.equal(html.split('{{BENCHMARK}}').length, 2);
  assert.doesNotMatch(html, /Private repositories \(the beta clones public/);
});

test('the note says which engine ran the agents', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'history.jsonl'), line({ tickets: ['BENCH-1', 'BENCH-2', 'BENCH-3'] }) + '\n');
  assert.match(sb.section(d), /through Claude Code, on a developer machine/);
  fs.writeFileSync(path.join(d, 'history.jsonl'), line({ tickets: ['BENCH-1', 'BENCH-2', 'BENCH-3'], engine: 'api:anthropic/claude-sonnet-5-5' }) + '\n');
  assert.match(sb.section(d), /as in Flawtrace Cloud: on an API key \(Anthropic, model claude-sonnet-5-5\)/);
});
