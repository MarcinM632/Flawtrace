// The change review is a merge gate: the change under review must not be able to switch it off, and a review the model
// never answered must not read as "pass".
const test = require('node:test');
const assert = require('node:assert');
const cr = require('../lib/change-review');

const KEY = 'AKIA' + 'Q'.repeat(16);
const diff = (file, line) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,2 @@\n context\n+${line}\n`;
const okModel = async () => ({ text: JSON.stringify({ summary: 'fine', findings: [] }) });
const failingModel = async () => { throw new Error('timeout'); };

test('review gate: a repository fail_on can make the check stricter, never looser', async () => {
  const d = diff('src/a.js', `const k = "${KEY}";`);
  const loose = await cr.review({ diff: d, failOn: 'critical', config: cr.parseConfig('fail_on: never\n') }, { complete: okModel });
  assert.equal(loose.failOn, 'critical');
  assert.equal(loose.verdict, 'fail');
  const strict = await cr.review({ diff: diff('src/a.js', 'x = 1'), failOn: 'critical', config: cr.parseConfig('fail_on: minor\n') }, { complete: okModel });
  assert.equal(strict.failOn, 'minor');
  const off = await cr.review({ diff: d, failOn: 'never' }, { complete: okModel });
  assert.equal(off.verdict, 'warn', 'the pipeline itself may still turn failing off');
});

test('review gate: ignore does not hide a committed secret', async () => {
  const r = await cr.review({ diff: diff('src/a.js', `const k = "${KEY}";`), failOn: 'critical', config: cr.parseConfig("ignore:\n  - '**'\n") }, { complete: okModel });
  assert.equal(r.verdict, 'fail');
  assert.ok(r.findings.some((f) => f.source === 'secret-scan'));
});

test('review gate: no answer from the model is "incomplete", not "pass"', async () => {
  const r = await cr.review({ diff: diff('src/a.js', 'x = 1'), failOn: 'critical' }, { complete: failingModel });
  assert.equal(r.verdict, 'incomplete');
  assert.equal(r.stats.unreviewedChunks, 1);
  assert.match(cr.markdown(r), /not finished/);
  const budget = await cr.review({ diff: diff('src/a.js', 'x = 1'), failOn: 'critical', noModelReason: 'budget used up' }, {});
  assert.equal(budget.verdict, 'incomplete');
  const noProvider = await cr.review({ diff: diff('src/a.js', 'x = 1'), failOn: 'critical' }, {});
  assert.equal(noProvider.verdict, 'pass', 'without any AI provider only the automatic checks are expected');
  const fine = await cr.review({ diff: diff('src/a.js', 'x = 1'), failOn: 'critical' }, { complete: okModel });
  assert.equal(fine.verdict, 'pass');
});
