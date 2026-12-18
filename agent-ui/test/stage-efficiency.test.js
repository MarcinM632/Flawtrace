// Per-phase efficiency for the benchmark (lib/stage-efficiency.js): from a saved run, summed per stage.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const eff = require('../lib/stage-efficiency');

const run = {
  meta: { costUsd: 0.42, usage: { input: 1000, output: 200, cacheCreate: 0, cacheRead: 5000, turns: 7 },
    skills: { expected: ['a', 'b', 'c'], missing: ['c'] },
    audit: { corrected: true, verifier: { ran: true }, issues: [{ code: 'quote-missing' }, { code: 'verify-unsupported' }, { code: 'verify-overstated' }] } },
  events: [{ type: 'tool', who: 'main' }, { type: 'tool', who: 'sub' }, { type: 'endpoint', who: 'main' }, { type: 'text' }, { type: 'status' }],
};

test('one run: tokens, turns, tool calls, skills and problems left', () => {
  const e = eff.fromRun(run);
  assert.equal(e.turns, 7);
  assert.equal(e.tokens, 1000 + 200 + 500);
  assert.equal(e.tools, 3);
  assert.equal(e.subTools, 1);
  assert.deepEqual(e.skillsMissing, ['c']);
  assert.equal(e.auditIssues, 1);
  assert.equal(e.verifierIssues, 2);
  assert.equal(e.corrected, true);
});

test('a run without usage or audit gives nulls, not zeros that look measured', () => {
  const e = eff.fromRun({ meta: {}, events: [] });
  assert.deepEqual([e.tokens, e.turns, e.costUsd, e.auditIssues, e.verifierIssues], [null, null, null, null, null]);
});

test('summed per stage over tickets, with a line per stage', () => {
  const one = eff.fromRun(run);
  const t = eff.sum([{ static: one, ui: null }, { static: one }]);
  assert.deepEqual(Object.keys(t), ['static']);
  assert.equal(t.static.runs, 2);
  assert.equal(t.static.tools, 6);
  assert.equal(t.static.skillsMissing, 2);
  assert.equal(t.static.costUsd, 0.84);
  assert.match(eff.text(t), /static: 2 run\(s\), 3400 tokens, 14 turns, 6 tool calls, \$0\.84, 2 skill\(s\) not loaded, 2 report-check problem\(s\) left, 4 verifier problem\(s\) left, corrected 2x/);
});
