// eval/autotest-check.js: generated API tests are run on the defective benchmark shop and on the fixed reference shop.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { check, classify, junit } = require('../eval/autotest-check');

test('classify: catches, wrong, weak, and the defect a catching test names', () => {
  const r = classify(
    { 'a::test_search_ignores_letter_case': { failed: true, message: 'Search for "MUG" found no products' }, 'a::test_total': { failed: false, message: '' }, 'a::test_ok': { failed: false, message: '' } },
    { 'a::test_search_ignores_letter_case': { failed: false, message: '' }, 'a::test_total': { failed: true, message: 'total is 0, expected 23' }, 'a::test_ok': { failed: false, message: '' } });
  assert.deepEqual([r.catches, r.wrong, r.weak], [1, 1, 1]);
  assert.deepEqual(r.defects, ['P1']);
});

test('junit: reads pass, failure and skip of pytest XML', () => {
  const j = junit('<testsuite><testcase classname="t.m" name="a"/><testcase classname="t.m" name="b"><failure message="boom &amp; more">x</failure></testcase><testcase classname="t.m" name="c"><skipped/></testcase></testsuite>');
  assert.equal(j['t.m::a'].failed, false); assert.equal(j['t.m::b'].failed, true); assert.match(j['t.m::b'].message, /boom & more/); assert.equal(j['t.m::c'].skipped, true);
});

let py = true;
try { execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import pytest, requests'], { stdio: 'ignore' }); } catch (_) { py = false; }
test('a sample suite on both shops: the good test catches P1, the one written to the bug is wrong, the empty one weak', { skip: !py && 'needs python with pytest and requests' }, async () => {
  const r = await check(path.join(__dirname, 'fixtures', 'autotest-sample'));
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual([r.tests, r.catches, r.wrong, r.weak], [3, 1, 1, 1]);
  assert.deepEqual(r.defects, ['P1']);
  assert.match(r.list.find((t) => t.kind === 'wrong').id, /test_total_of_a_search_without_matches/);
});
