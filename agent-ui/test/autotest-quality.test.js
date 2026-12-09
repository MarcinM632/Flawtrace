// Autotests: the code gate, the verification loop and the suite runner, end to end with real pytest against a local HTTP
// server (no PLAT stack, no agent: a fake "agent" edits the files the way a correction would). Runs in the public copy.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-at-quality-'));
const repoCopy = path.join(tmp, 'autotests');
fs.cpSync(path.join(__dirname, '..', '..', 'autotests'), repoCopy, { recursive: true, filter: (s) => !/__pycache__|\.pytest_cache|test-results/.test(s) });
fs.mkdirSync(path.join(repoCopy, 'tests'), { recursive: true });
process.env.QA_AUTOTEST_REPO = repoCopy;
process.env.QA_DATA_DIR = path.join(tmp, 'data');
process.env.QA_AUTOTEST_SLOW_S = '1';
delete process.env.QA_HEDGE_GUARD; // no PLAT stack here: the run must still go ahead, without the rule guard
const lint = require('../lib/autotest-lint');
const repo = require('../lib/autotest-repo');

const PY = spawnSync('python', ['-m', 'pytest', '--version'], { encoding: 'utf8' }).status === 0;
const NO_PY = PY ? false : 'python with pytest is not installed';

/* ---------------------------------------------------------------- the code gate (no Python needed) */
const CLEAN = `from utils.imports import *


@pytest.mark.INTEGRATION
@pytest.mark.parametrize(
    "item_id", [7]
)
def test_created_item_appears_in_the_list(request, item_id):
    scenario = f"""GIVEN item {item_id}
        WHEN the list is read
        THEN the item is in it"""
    add_scenario_to_report(request, scenario)
    items = get_items()
    verify_item_listed(items, item_id)


def get_items():
    return [7]


def verify_item_listed(items, item_id):
    assert item_id in items, f"Item {item_id} is missing from {items}"
`;

test('lint: a clean test passes the gate with no notes', () => {
  assert.deepEqual(lint.lintFile('tests/items/test_items.py', CLEAN), []);
  const fns = lint.testFunctions(CLEAN);
  assert.equal(fns.length, 1);
  assert.match(fns[0].decorators, /parametrize\(\n\s+"item_id", \[7\]\n\)/, 'a multi-line decorator belongs to the test');
  assert.match(fns[0].body, /verify_item_listed/);
});

test('lint: sleeps, skips, swallowed failures, no check, no scenario, no level and HTTP in the body are errors', () => {
  const bad = `from utils.imports import *
import requests


def test_flow_1(request):
    time.sleep(2)
    try:
        assert requests.get("http://x/api/v1/items").ok
    except AssertionError:
        pass


@pytest.mark.SMOKE
@pytest.mark.INTEGRATION
@pytest.mark.skip(reason="later")
def test_nothing_is_checked(request):
    add_scenario_to_report(request, "GIVEN a\\nWHEN b\\nTHEN c")
    page.wait_for_timeout(500)
    get_items()
`;
  const rules = lint.lintFile('tests/items/test_bad.py', bad).filter((x) => x.level === 'error').map((x) => x.rule).sort();
  assert.deepEqual([...new Set(rules)], ['has-check', 'no-skip', 'no-sleep', 'no-swallow', 'one-level', 'scenario', 'thin-test']);
  const warn = lint.lintFile('tests/items/test_bad.py', bad).filter((x) => x.level === 'warn').map((x) => x.rule);
  assert.ok(warn.includes('name'), 'test_flow_1 is not a name that says what is checked');
  // Words inside strings and comments are not code: a scenario that says "sleep" or "skip" is fine.
  const words = CLEAN.replace('WHEN the list is read', 'WHEN the user does not sleep(1) or skip the list').replace('    items = get_items()', '    # time.sleep(1) was here\n    items = get_items()');
  assert.deepEqual(lint.lintFile('tests/items/test_items.py', words), []);
});

test('lint: the module pytestmark and the class markers count as the level; UI tests get SYSTEM and page objects', () => {
  const mod = `from utils.imports import *

pytestmark = [pytest.mark.INTEGRATION]


class TestItems:
    def test_item_is_listed(self, request):
        add_scenario_to_report(request, "GIVEN a\\nWHEN b\\nTHEN c")
        assert 1 == 1
`;
  assert.deepEqual(lint.lintFile('tests/items/test_mod.py', mod), []);
  const ui = `from utils.imports import *


@pytest.mark.UI
@pytest.mark.INTEGRATION
def test_title_is_shown(request, page):
    add_scenario_to_report(request, "GIVEN a\\nWHEN b\\nTHEN c")
    expect(page.get_by_role("heading", name="Items")).to_be_visible()
`;
  const notes = lint.lintFile('tests/ui/items/test_title.py', ui).map((x) => x.rule + ':' + x.level);
  assert.deepEqual(notes.sort(), ['one-level:warn', 'page-object:warn']);
});

test('lint: paths the QA MCP run did not call are notes; parameters match either way', () => {
  const helper = `def get_order(oid):\n    return get(MANAGER, f"/v1/orders/{oid}")\n\n\ndef get_stats():\n    return get(MANAGER, "/v1/stats")\n`;
  const notes = lint.lintFile('utils/methods/orders_utils.py', helper, { knownPaths: ['/v1/orders/{orderId}'] });
  assert.equal(notes.length, 1);
  assert.equal(notes[0].rule, 'run-fidelity'); assert.equal(notes[0].line, 6);
  assert.match(notes[0].message, /\/v1\/stats/);
  assert.deepEqual(lint.lintFile('utils/methods/orders_utils.py', helper, { knownPaths: [] }), [], 'no run: no comparison');
  assert.equal(lint.pathMatches('/v1/orders/{}', ['/v1/orders/:id']), true);
});

test('lint: Playwright specs: waitForTimeout, .only, skip, an empty catch and a test without expect are errors', () => {
  const spec = `import { test, expect } from '@playwright/test';
// a comment may say test.only and waitForTimeout
test('the heading is shown', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Hi' })).toBeVisible();
});
test.only('nothing is checked', async ({ page }) => {
  await page.goto('/x');
  await page.waitForTimeout(500);
  try { await page.click('a'); } catch (e) {}
});
test.skip('later', async ({ page }) => { await expect(page).toHaveTitle('x'); });
`;
  const found = lint.lintSpec('ts-playwright/tests/home.spec.ts', spec).map((x) => `${x.rule}:${x.line}`);
  assert.deepEqual(found.sort(), ['has-check:7', 'no-only:7', 'no-skip:12', 'no-sleep:9', 'no-swallow:10'].sort());
  const d = path.join(tmp, 'spec'); fs.mkdirSync(path.join(d, 'ts-playwright', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(d, 'ts-playwright', 'tests', 'home.spec.ts'), spec);
  assert.equal(lint.lint(d, [{ path: 'ts-playwright/tests/home.spec.ts', status: 'new' }]).errors.length, 5);
});

test('lint: the run gate counts new tests and writes one correction for the agent', () => {
  const d = path.join(tmp, 'gate'); fs.mkdirSync(path.join(d, 'tests', 'x'), { recursive: true });
  const many = Array.from({ length: 7 }, (_, i) => CLEAN.replace('test_created_item_appears_in_the_list', 'test_item_' + 'abcdefg'[i] + '_is_listed').replace(/^from utils.imports import \*\n/, '')).join('\n');
  fs.writeFileSync(path.join(d, 'tests', 'x', 'test_many.py'), 'from utils.imports import *\n' + many);
  const l = lint.lint(d, [{ path: 'tests/x/test_many.py', status: 'new' }]);
  assert.equal(l.errors.length, 0); assert.equal(l.newTests, 7);
  assert.ok(l.warnings.some((w) => w.rule === 'few-tests'));
  assert.equal(l.text, '');
  fs.writeFileSync(path.join(d, 'tests', 'x', 'test_many.py'), CLEAN.replace('    items = get_items()', '    time.sleep(1)\n    items = get_items()'));
  const e = lint.lint(d, [{ path: 'tests/x/test_many.py', status: 'new' }]);
  assert.match(e.text, /ZANIM je uruchomiła[\s\S]*tests\/x\/test_many\.py:\d+ \[no-sleep\][\s\S]*wait_until/);
});

/* ---------------------------------------------------------------- the verification loop, with real pytest */
let server, base, state;
test.before(async () => {
  state = { readyAt: 0, hits: {} };
  server = http.createServer((req, res) => {
    state.hits[req.url] = (state.hits[req.url] || 0) + 1;
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/v1/ping') return send(200, { ok: true });
    if (req.url === '/v1/ready') return send(200, { ready: Date.now() >= state.readyAt });
    if (req.url === '/v1/flaky') return send(state.hits[req.url] % 2 ? 500 : 200, { n: state.hits[req.url] }); // fails the first time, then passes
    send(404, { error: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.FAKE_BASE = base;
});
test.after(() => { if (server) server.close(); });

const testFile = (pathPart, name, body, extra = '') => `from utils.imports import *
import json
import os
import urllib.request


@pytest.mark.SMOKE
def ${name}(request):
    scenario = """GIVEN the fake environment
        WHEN it is read
        THEN it answers as expected"""
    add_scenario_to_report(request, scenario)
${body}


def get_json(path):
    with urllib.request.urlopen(os.environ["FAKE_BASE"] + path, timeout=5) as r:
        return r.status, json.loads(r.read())
${extra}`;
const PING_OK = testFile('', 'test_ping_answers_ok', '    status, body = get_json("/v1/ping")\n    verify_ok(status, body)', '\n\ndef verify_ok(status, body):\n    assert status == 200 and body["ok"] is True, f"ping answered {status} {body}"\n');

let n = 0;
function newRun(extra = {}) {
  const name = 'q' + (++n);
  const dir = path.join(tmp, 'work', name, 'autotests');
  repo.stageRepo(dir);
  const r = { meta: { id: name, status: 'running', staging: { dir, state: 'pending', base: repo.hashTree(dir) } }, events: [], listeners: new Set(), proc: null, repoDir: dir, ...extra };
  const before = repo.snapTests(dir);
  fs.mkdirSync(path.join(dir, 'tests', 'q'), { recursive: true });
  return { r, before, file: path.join(dir, 'tests', 'q', 'test_' + name + '.py') };
}
const ENV = { key: 'test', vaultProfile: '', envFile: '' };

test('verify: a test that sleeps goes back to the agent before it runs, then passes twice', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  fs.writeFileSync(file, PING_OK.replace('    status, body = get_json("/v1/ping")', '    time.sleep(0.1)\n    status, body = get_json("/v1/ping")'));
  const prompts = [];
  state.hits = {};
  const v = await repo.verifyAutotests(r, before, async (p) => { prompts.push(p); fs.writeFileSync(file, PING_OK); return { finalText: 'ROZSTRZYGNIĘCIE: NAPRAWIONO\n--- TREŚĆ ---\nusunięto sleep' }; }, ENV);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /\[no-sleep\]/);
  assert.equal(v.attempts[0].blocked, 'lint');
  assert.equal(v.state, 'passed', JSON.stringify(v));
  assert.equal(v.attempts.length, 3, 'the gate, then the run and its repeat');
  assert.deepEqual(v.lint.errors, []);
  assert.equal(state.hits['/v1/ping'], 2, 'the environment saw the test only after the gate: twice, never with the sleep');
});

test('verify: an agent that does not clean the code up stops the run before the environment', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  fs.writeFileSync(file, PING_OK.replace('@pytest.mark.SMOKE\n', ''));
  state.hits = {};
  const v = await repo.verifyAutotests(r, before, async () => ({ finalText: 'ROZSTRZYGNIĘCIE: NIE UDAŁO SIĘ' }), ENV);
  assert.equal(v.state, 'failing'); assert.match(v.summary, /agent changed nothing, so the tests were not run/);
  assert.equal(state.hits['/v1/ping'], undefined);
});

test('verify: when the QA MCP run passed, "environment defect" is rejected and the agent must fix the test', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun({ flow: '1. manager_read_ping {}\n   → {"ok":true}\nWynik końcowy (status: SUKCES)', sourceStatus: 'SUKCES' });
  fs.writeFileSync(file, PING_OK.replace('"/v1/ping"', '"/v1/pingg"'));
  const prompts = [];
  const v = await repo.verifyAutotests(r, before, async (p) => {
    prompts.push(p);
    if (prompts.length === 1) return { finalText: 'ROZSTRZYGNIĘCIE: DEFEKT ŚRODOWISKA\n--- TREŚĆ ---\n### TEST: test_ping_answers_ok\nWERDYKT: DEFEKT ŚRODOWISKA' };
    fs.writeFileSync(file, PING_OK);
    return { finalText: 'ROZSTRZYGNIĘCIE: NAPRAWIONO\n--- TREŚĆ ---\nzła ścieżka' };
  }, ENV);
  assert.match(prompts[0], /STATUSEM SUKCES[\s\S]*DEFEKT ŚRODOWISKA jest tu niedozwolony/);
  assert.match(prompts[1], /^APLIKACJA ODRZUCIŁA Twój werdykt DEFEKT ŚRODOWISKA/);
  assert.match(prompts[1], /404/, 'the same failure goes back without running the unchanged tests again');
  assert.equal(v.state, 'passed', JSON.stringify(v));
  assert.equal(v.rounds, 2);
});

test('verify: when the QA MCP run itself reported the error, a defect verdict stands', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun({ flow: '1. manager_read_ping {}\n   → 404\nWynik końcowy (status: BŁĄD)', sourceStatus: 'BŁĄD' });
  fs.writeFileSync(file, PING_OK.replace('"/v1/ping"', '"/v1/pingg"'));
  const prompts = [];
  const v = await repo.verifyAutotests(r, before, async (p) => { prompts.push(p); return { finalText: 'ROZSTRZYGNIĘCIE: DEFEKT ŚRODOWISKA\n--- TREŚĆ ---\nping zwraca 404' }; }, ENV);
  assert.doesNotMatch(prompts[0], /STATUSEM SUKCES/);
  assert.equal(v.state, 'defect');
});

test('verify: an unreachable environment is "unverified", and the agent is not asked to fix the tests', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  fs.writeFileSync(file, PING_OK);
  const keep = process.env.FAKE_BASE;
  process.env.FAKE_BASE = 'http://127.0.0.1:1'; // nothing listens there
  try {
    let calls = 0;
    const v = await repo.verifyAutotests(r, before, async () => { calls++; return null; }, ENV);
    assert.equal(v.state, 'unverified', JSON.stringify(v)); assert.equal(calls, 0);
    assert.match(v.summary, /could not be reached/);
  } finally { process.env.FAKE_BASE = keep; }
});

test('verify: waiting for a condition instead of a sleep, and the slow test is named', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  fs.writeFileSync(file, testFile('', 'test_service_becomes_ready', '    body = wait_until(lambda: get_json("/v1/ready")[1]["ready"], timeout=10, interval=0.1, message="never ready")\n    verify_ready(body)', '\n\ndef verify_ready(ready):\n    assert ready is True, f"ready is {ready}"\n'));
  state.readyAt = Date.now() + 1300; // the first run waits for it; the repeat finds it ready at once
  const v = await repo.verifyAutotests(r, before, async () => { throw new Error('no fix needed'); }, ENV);
  assert.equal(v.state, 'passed', JSON.stringify(v));
  assert.ok(!v.slow, 'the repeat is fast: the condition is already true, so wait_until returns at once');
  state.readyAt = 0;
  // The slowest durations section of pytest is read into seconds per test.
  const out = '== slowest 5 durations ==\n1.50s call     tests/q/test_a.py::test_x\n0.20s setup    tests/q/test_a.py::test_x\n0.01s call tests/q/test_b.py::test_y\n== 2 passed in 1.8s ==';
  assert.deepEqual(repo.slowTests(out), [{ test: 'tests/q/test_a.py::test_x', seconds: 1.7 }]);
});

/* ---------------------------------------------------------------- the suite runner: a failed test runs once more */
test('suite: a test that fails and then passes alone is FLAKY, a real failure stays failed', { skip: NO_PY }, async () => {
  const suite = require('../lib/suite');
  const dir = path.join(repoCopy, 'tests', 'suite');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'test_suite_mix.py'), testFile('', 'test_flaky_endpoint_answers', '    status, body = get_json_or_status("/v1/flaky")\n    assert status == 200, f"answered {status}"', `

def get_json_or_status(path):
    try:
        return get_json(path)
    except urllib.error.HTTPError as e:
        return e.code, None


@pytest.mark.SMOKE
def test_missing_endpoint_answers(request):
    add_scenario_to_report(request, "GIVEN a\\nWHEN b\\nTHEN c")
    status, body = get_json_or_status("/v1/missing")
    assert status == 200, f"answered {status}"
`).replace('import urllib.request', 'import urllib.error\nimport urllib.request'));
  state.hits = {};
  const run = await suite.startSuiteRun(['tests/suite/test_suite_mix.py']);
  await new Promise((resolve) => { const t = setInterval(() => { if (run.finishedAt) { clearInterval(t); resolve(); } }, 100); });
  const out = Object.fromEntries(Object.entries(run.results).map(([k, o]) => [k.split('::').pop(), o]));
  assert.deepEqual(out, { test_flaky_endpoint_answers: 'flaky', test_missing_endpoint_answers: 'failed' }, run.output);
  assert.deepEqual(run.rerun, { tests: 2, flaky: 1 });
  assert.match(run.messages[Object.keys(run.results).find((k) => k.endsWith('test_missing_endpoint_answers'))], /answered 404/);
  const s = suite.suiteSummary(run);
  assert.equal(s.failed, 1); assert.equal(s.flaky, 1); assert.equal(s.passed, 0);
  const h = require('../lib/suite-health').buildHealth(suite.suite, []);
  assert.ok(h.flaky.some((f) => f.id.endsWith('test_flaky_endpoint_answers')), 'the health view lists it as flaky after one run');
});
