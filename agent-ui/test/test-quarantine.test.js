// Autotest stability: failure kinds, quarantine, and how a push counts them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tq = require('../lib/test-quarantine');

test('a failure message says what kind of failure it is', () => {
  const k = tq.classify;
  assert.equal(k("requests.exceptions.ConnectionError: HTTPConnectionPool(host='shop', port=80): Max retries exceeded"), 'environment');
  assert.equal(k('assert 503 == 200'), 'environment');
  assert.equal(k('assert 401 == 200'), 'auth');
  assert.equal(k("KeyError: 'total'"), 'contract');
  assert.equal(k('json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)'), 'contract');
  assert.equal(k("fixture 'client' not found"), 'test-code');
  assert.equal(k("ModuleNotFoundError: No module named 'utils.api'"), 'test-code');
  assert.equal(k('AssertionError: assert 90 == 100'), 'assertion');
  assert.equal(k('assert 404 == 200'), 'assertion');
  assert.equal(k(''), 'unknown');
});

test('quarantine is stored, refuses what is not a test, and only unstable tests are suggested', () => {
  const q = tq.create({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qa-q-')), now: () => 5 });
  assert.deepEqual(q.list(), []);
  q.add('tests/test_cart.py::test_total[eur]', 'timing');
  assert.ok(q.has('tests/test_cart.py::test_total[eur]'));
  assert.throws(() => q.add('../etc/passwd'), /Not a test/);
  assert.deepEqual(q.list(), [{ id: 'tests/test_cart.py::test_total[eur]', reason: 'timing', at: 5 }]);
  const h = { flaky: [{ id: 'tests/test_cart.py::test_total[eur]', runs: 5, fails: 2, flips: 3 }, { id: 'tests/test_a.py::t', runs: 4, fails: 2, flips: 2 }, { id: 'tests/test_b.py::t', runs: 2, fails: 1, flips: 1 }] };
  assert.deepEqual(tq.suggest(h, q.list()).map((x) => x.id), ['tests/test_a.py::t']);
  q.remove('tests/test_cart.py::test_total[eur]'); assert.deepEqual(q.list(), []);
});

test('a push: quarantined failures do not count, and a run where only the environment failed is not a defect', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-qa-'));
  fs.mkdirSync(path.join(repo, 'tests')); fs.writeFileSync(path.join(repo, 'tests', 'test_cart.py'), ''); fs.writeFileSync(path.join(repo, 'tests', 'test_pay.py'), '');
  const q = tq.create({ dataDir: repo });
  const runWith = (results, messages) => require('../lib/push-autotests').create({ autotestRepo: repo, dataDir: repo, quarantine: q, uiRun: {},
    suiteLib: { startSuiteRun: async () => ({ id: 'r', finishedAt: 1, status: 'done', results, messages }) } }).runApi([]);
  q.add('tests/test_pay.py', 'shared data');
  let r = await runWith({ 'tests/test_cart.py::a': 'passed', 'tests/test_pay.py::b': 'failed' }, { 'tests/test_pay.py::b': 'AssertionError: assert 1 == 2' });
  assert.equal(r.state, 'passed'); assert.match(r.text, /1 quarantined failed \(not counted\)/);
  assert.equal(r.failures[0].quarantined, true);
  q.remove('tests/test_pay.py');
  r = await runWith({ 'tests/test_cart.py::a': 'failed', 'tests/test_pay.py::b': 'error' }, { 'tests/test_cart.py::a': 'requests.exceptions.ConnectionError: Max retries exceeded', 'tests/test_pay.py::b': 'ReadTimeout: timed out' });
  assert.equal(r.state, 'error'); assert.match(r.text, /environment did not answer in 2 test/);
  r = await runWith({ 'tests/test_cart.py::a': 'failed', 'tests/test_pay.py::b': 'failed' }, { 'tests/test_cart.py::a': 'ConnectionError', 'tests/test_pay.py::b': "KeyError: 'total'" });
  assert.equal(r.state, 'failed'); assert.deepEqual(r.kinds, { environment: 1, contract: 1 });
});
