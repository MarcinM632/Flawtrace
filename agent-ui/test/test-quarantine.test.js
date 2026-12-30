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

test('tests of a known defect wait in quarantine, and the app says when they pass', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-q-')); let clock = 100;
  const q = tq.create({ dataDir: dir, now: () => clock });
  const known = 'tests/test_share.py::test_short_password[1]';
  assert.throws(() => q.addAll([{ id: known, defect: true }, { id: 'not a test' }]), /Not a test/);
  assert.deepEqual(q.list(), [], 'all of them or none');
  q.addAll([{ id: known, reason: 'Known defect: expected 412, got 201', defect: true }, { id: 'tests/test_b.py', reason: 'shared data' }]);
  assert.deepEqual(q.list().find((x) => x.id === known), { id: known, reason: 'Known defect: expected 412, got 201', at: 100, defect: true });
  const passing = (last) => tq.withPassing(q.list(), last).filter((x) => x.passing).map((x) => x.id);
  assert.deepEqual(passing({}), []); assert.deepEqual(passing(undefined), []);
  assert.deepEqual(passing({ [known]: { outcome: 'passed', at: 90 } }), [], 'a result from before the quarantine says nothing');
  assert.deepEqual(passing({ [known]: { outcome: 'flaky', at: 120 } }), []);
  assert.deepEqual(passing({ [known]: { outcome: 'passed', at: 120 }, 'tests/test_b.py::a': { outcome: 'passed', at: 120 }, 'tests/test_b.py::b': { outcome: 'failed', at: 120 } }), [known], 'a whole file passes when all its tests do');

  fs.mkdirSync(path.join(dir, 'tests')); for (const f of ['test_share.py', 'test_b.py']) fs.writeFileSync(path.join(dir, 'tests', f), '');
  const push = (results) => require('../lib/push-autotests').create({ autotestRepo: dir, dataDir: dir, quarantine: q, uiRun: {},
    suiteLib: { startSuiteRun: async () => ({ id: 'r', startedAt: 200, finishedAt: 201, status: 'done', results, messages: {} }) } }).runApi([]);
  let r = await push({ [known]: 'failed', 'tests/test_b.py::a': 'passed' });
  assert.equal(r.state, 'passed'); assert.match(r.text, /1 quarantined failed \(not counted\)/); assert.doesNotMatch(r.text, /known defect/);
  r = await push({ [known]: 'passed', 'tests/test_b.py::a': 'passed' });
  assert.equal(r.state, 'passed'); assert.match(r.text, /1 of a known defect passes now: release it from quarantine/);
  clock = 300; q.remove(known); r = await push({ [known]: 'failed', 'tests/test_b.py::a': 'passed' });
  assert.equal(r.state, 'failed', 'once released, its failure counts again');
});
