// Autotests: the code gate, the verification loop and the suite runner, end to end with real pytest against a local HTTP
// server (no real environment, no agent: a fake "agent" edits the files the way a correction would).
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
process.env.QA_AUTOTEST_PACE_S = '0.2'; // the wait after "too many requests", a minute outside the tests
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
  state = { readyAt: 0, hits: {}, refuse: 0, tired: 0 };
  server = http.createServer((req, res) => {
    state.hits[req.url] = (state.hits[req.url] || 0) + 1;
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/v1/ping') return send(200, { ok: true });
    if (req.url === '/v1/ready') return send(200, { ready: Date.now() >= state.readyAt });
    if (req.url === '/v1/limited') { if (state.refuse > 0) { state.refuse--; return send(429, { message: 'too many requests' }); } return send(200, { ok: true }); }
    if (req.url === '/v1/tired') return send(state.tired-- > 0 ? 500 : 200, {});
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

test('verify: a test that sleeps goes back to the agent before it runs, then passes twice', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  fs.writeFileSync(file, PING_OK.replace('    status, body = get_json("/v1/ping")', '    time.sleep(0.1)\n    status, body = get_json("/v1/ping")'));
  const prompts = [];
  state.hits = {};
  const v = await repo.verifyAutotests(r, before, async (p) => { prompts.push(p); fs.writeFileSync(file, PING_OK); return { finalText: 'ROZSTRZYGNIĘCIE: NAPRAWIONO\n--- TREŚĆ ---\nusunięto sleep' }; });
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
  const v = await repo.verifyAutotests(r, before, async () => ({ finalText: 'ROZSTRZYGNIĘCIE: NIE UDAŁO SIĘ' }));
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
  });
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
  const v = await repo.verifyAutotests(r, before, async (p) => { prompts.push(p); return { finalText: 'ROZSTRZYGNIĘCIE: DEFEKT ŚRODOWISKA\n--- TREŚĆ ---\nping zwraca 404' }; });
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
    const v = await repo.verifyAutotests(r, before, async () => { calls++; return null; });
    assert.equal(v.state, 'unverified', JSON.stringify(v)); assert.equal(calls, 0);
    assert.match(v.summary, /could not be reached/);
  } finally { process.env.FAKE_BASE = keep; }
});

test('verify: waiting for a condition instead of a sleep, and the slow test is named', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  fs.writeFileSync(file, testFile('', 'test_service_becomes_ready', '    body = wait_until(lambda: get_json("/v1/ready")[1]["ready"], timeout=10, interval=0.1, message="never ready")\n    verify_ready(body)', '\n\ndef verify_ready(ready):\n    assert ready is True, f"ready is {ready}"\n'));
  state.readyAt = Date.now() + 1300; // the first run waits for it; the repeat finds it ready at once
  const v = await repo.verifyAutotests(r, before, async () => { throw new Error('no fix needed'); });
  assert.equal(v.state, 'passed', JSON.stringify(v));
  assert.ok(!v.slow, 'the repeat is fast: the condition is already true, so wait_until returns at once');
  state.readyAt = 0;
  // The slowest durations section of pytest is read into seconds per test.
  const out = '== slowest 5 durations ==\n1.50s call     tests/q/test_a.py::test_x\n0.20s setup    tests/q/test_a.py::test_x\n0.01s call tests/q/test_b.py::test_y\n== 2 passed in 1.8s ==';
  assert.deepEqual(repo.slowTests(out), [{ test: 'tests/q/test_a.py::test_x', seconds: 1.7 }]);
});

/* ---------------------------------------------------------------- the pace limit of the application (HTTP 429) */
const PYTEST_OUT = `....FE                                                                    [100%]
==================================== ERRORS ====================================
_____________________ ERROR at teardown of test_ping[a - b] _____________________
tests/a/test_x.py:3: in fix
E   assert 429 == 200
E    +  where 429 = <Response [429]>.status_code
=================================== FAILURES ===================================
__________________________________ test_ping ___________________________________
tests/a/test_x.py:9: in test_ping
E   AssertionError: answered 429
E   assert 429 == 200
__________________________________ test_ping ___________________________________
tests/b/test_x.py:9: in test_ping
E   assert 200 == 429
_ test_a_name_that_is_too_long_for_the_width_of_the_terminal_and_leaves_one_mark_on_each_side[1] _
tests/b/test_x.py:19: in test_a
E   requests.exceptions.HTTPError: 429 Client Error: Too Many Requests for url: http://x
=========================== short test summary info ============================
ERROR tests/a/test_x.py::test_ping[a - b] - assert 429 == 200
FAILED tests/a/test_x.py::test_ping - assert 429 == 200
FAILED tests/b/test_x.py::test_ping - assert 200 == 429
FAILED tests/b/test_x.py::test_a_name_that_is_too_long_for_the_width_of_the_terminal_and_leaves_one_mark_on_each_side[1]
3 failed, 3 passed, 1 error in 0.02s`;

test('pace: which failing tests were refused is read per test, also with equal, long and strange names', () => {
  const pace = require('../lib/pace');
  const long = 'tests/b/test_x.py::test_a_name_that_is_too_long_for_the_width_of_the_terminal_and_leaves_one_mark_on_each_side[1]';
  const found = repo.failures(PYTEST_OUT);
  assert.deepEqual(found.map((f) => f.id), ['tests/a/test_x.py::test_ping[a - b]', 'tests/a/test_x.py::test_ping', 'tests/b/test_x.py::test_ping', long]);
  assert.deepEqual(found.map((f) => pace.inOutput(f.block)), [true, true, false, true], '"assert 200 == 429" is a test of the limit itself that found none');
  const rest = repo.without(PYTEST_OUT, ['tests/a/test_x.py::test_ping', long]);
  assert.deepEqual(repo.failures(rest).map((f) => f.id), ['tests/a/test_x.py::test_ping[a - b]', 'tests/b/test_x.py::test_ping']);
  assert.match(rest, /assert 200 == 429/); assert.doesNotMatch(rest, /answered 429|HTTPError/);
  assert.match(rest, /_+ ERROR at teardown of test_ping\[a - b\] _+/, 'the headings of the others stay');
  assert.equal(repo.without(PYTEST_OUT, []), PYTEST_OUT);
  // Known results (the suite runner has them from pytest -v) need no summary at the end of the output.
  const cut = PYTEST_OUT.split('=========================== short test')[0];
  assert.deepEqual(repo.failures(cut, [['tests/a/test_x.py::test_ping[a - b]', 'error'], ['tests/b/test_x.py::test_none', 'failed']]).map((f) => !!f.block), [true, false]);
  for (const t of ['urllib.error.HTTPError: HTTP Error 429: Too Many Requests', "httpx.HTTPStatusError: Client error '429 Too Many Requests' for url 'http://x'", '    Expected: 201\n    Received: 429']) assert.ok(pace.inOutput(t), t);
  for (const t of ['assert 4290 == 200', 'assert 429 not in [200, 429]', 'item 429 is missing', '']) assert.ok(!pace.inOutput(t), t);
});

const LIMITED = testFile('', 'test_limited_endpoint_answers', '    status, body = get_json_or_status("/v1/limited")\n    assert status == 200, f"answered {status}"', `

def get_json_or_status(path):
    try:
        return get_json(path)
    except urllib.error.HTTPError as e:
        return e.code, None
`).replace('import urllib.request', 'import urllib.error\nimport urllib.request');

test('verify: a test refused for the pace runs again after a wait, and nobody is asked to correct it', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  fs.writeFileSync(file, LIMITED);
  state.refuse = 1;
  const v = await repo.verifyAutotests(r, before, async () => { throw new Error('nothing to correct'); });
  assert.equal(v.state, 'passed', JSON.stringify(v));
  assert.deepEqual(v.attempts.map((a) => [a.passed, a.failed, a.paced || 0]), [[1, 0, 1], [1, 0, 0]]);
  const said = r.events.map((e) => e.text).join('\n');
  assert.match(said, /limits the pace of the requests \(HTTP 429\): 1 test was refused\. Waiting 0\.2 s, then running it again/);
  assert.doesNotMatch(said, /failed test|flaky test from a real/, 'it is no failure to look into');
});

/** One test per address, as rows of one parametrized test: 200 is right for each of them. */
const answers = (...paths) => testFile('', 'test_address_answers', '    status, body = get_json_or_status(address)\n    assert status == 200, f"{address} answered {status}"', LIMITED.slice(LIMITED.indexOf('\n\ndef get_json_or_status')))
  .replace('import urllib.request', 'import urllib.error\nimport urllib.request').replace('def test_address_answers(request):', `@pytest.mark.parametrize("address", ${JSON.stringify(paths)})\ndef test_address_answers(request, address):`);
const DEFECT = { finalText: 'ROZSTRZYGNIĘCIE: DEFEKT ŚRODOWISKA\n--- TREŚĆ ---\n### TEST: test_address_answers\nWERDYKT: DEFEKT ŚRODOWISKA\nOCZEKIWANO: 200\nJEST: 404\nPRZYCZYNA: no such address' };

test('verify: a possible defect names its failing tests with their rows, and the other tests have to pass again', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  fs.writeFileSync(file, answers('/v1/ping', '/v1/missing', '/v1/gone'));
  let calls = 0;
  const v = await repo.verifyAutotests(r, before, async () => { calls++; return DEFECT; });
  assert.equal(v.state, 'defect', JSON.stringify(v)); assert.equal(calls, 1);
  assert.deepEqual(v.failing.map((id) => id.split('::')[1]), ['test_address_answers[/v1/missing]', 'test_address_answers[/v1/gone]']);
  assert.match(v.summary, /^2 of 3 tests fail in the same way twice/);
  assert.deepEqual(v.attempts.map((a) => [a.passed, a.failed, a.count || 0, !!a.repeat]), [[1, 2, 0, false], [1, 2, 2, true], [1, 2, 0, true]], 'all, the failed ones, all again; the count is of tests, not of names');
  r.meta.verify = v;
});

test('verify: "defect" does not stand when the unchanged tests end differently on the second run of all', { skip: NO_PY }, async () => {
  for (const [paths, says] of [[['/v1/tired'], /passed unchanged on the re-run/], [['/v1/missing', '/v1/tired'], /ended differently \(passed now: test_address_answers\[\/v1\/tired\]\)/]]) {
    const { r, before, file } = newRun();
    fs.writeFileSync(file, answers(...paths));
    state.tired = 2; // refuses the first run and the re-run of the failed ones, then answers
    const v = await repo.verifyAutotests(r, before, async () => DEFECT);
    assert.equal(v.state, 'flaky', JSON.stringify(v)); assert.match(v.summary, says); assert.equal(v.failing, undefined);
  }
});

test('verify: a limit that stays is "unverified", never a defect and never a paid correction', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  fs.writeFileSync(file, LIMITED);
  state.refuse = 1000;
  let calls = 0;
  const v = await repo.verifyAutotests(r, before, async () => { calls++; return { finalText: 'ROZSTRZYGNIĘCIE: DEFEKT ŚRODOWISKA' }; });
  state.refuse = 0;
  assert.equal(v.state, 'unverified', JSON.stringify(v)); assert.equal(calls, 0);
  assert.match(v.summary, /1 test was refused, also after a wait\. That is a limit of the environment/);
});

test('verify: of a refused test and a real failure, only the failure goes back to the agent', { skip: NO_PY }, async () => {
  const { r, before, file } = newRun();
  const both = LIMITED + `

@pytest.mark.SMOKE
def test_ping_says_ok(request):
    add_scenario_to_report(request, "GIVEN a\\nWHEN b\\nTHEN c")
    status, body = get_json("/v1/ping")
    assert body["ok"] is WANTED, f"ping says {body}"
`;
  fs.writeFileSync(file, both.replace('WANTED', 'False'));
  state.refuse = 1;
  const prompts = [];
  const v = await repo.verifyAutotests(r, before, async (p) => { prompts.push(p); fs.writeFileSync(file, both.replace('WANTED', 'True')); return { finalText: 'ROZSTRZYGNIĘCIE: NAPRAWIONO\n--- TREŚĆ ---\nzła wartość oczekiwana\n--- KONIEC TREŚCI ---' }; });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /ping says/); assert.doesNotMatch(prompts[0], /answered 429/);
  assert.equal(v.state, 'passed', JSON.stringify(v));
  assert.deepEqual([v.attempts[0].passed, v.attempts[0].failed, v.attempts[0].paced], [1, 1, 1]);
  assert.equal(v.attempts[0].note, 'zła wartość oczekiwana', 'without the marks of the report format');
});

const suiteRun = async (target) => { const run = await require('../lib/suite').startSuiteRun([target]); while (!run.finishedAt) await new Promise((r) => setTimeout(r, 50)); return run; };

test('suite: a test refused for the pace counts as what it gives after the wait; a limit that stays is named', { skip: NO_PY }, async () => {
  const suite = require('../lib/suite');
  const dir = path.join(repoCopy, 'tests', 'pace');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'test_pace_suite.py'), LIMITED);
  const id = 'tests/pace/test_pace_suite.py::test_limited_endpoint_answers';
  state.refuse = 1;
  let run = await suiteRun('tests/pace/test_pace_suite.py');
  assert.deepEqual(run.results, { [id]: 'passed' }, 'not flaky: the test is as stable as before');
  assert.equal(suite.suiteSummary(run).paced, 1);
  assert.deepEqual(run.rerun, { tests: 1, refused: 1, flaky: 0 });
  assert.match(run.output, /\[app\] The application limits the pace of the requests \(HTTP 429\): 1 test was refused/);
  state.refuse = 1000;
  run = await suiteRun('tests/pace/test_pace_suite.py');
  state.refuse = 0;
  assert.deepEqual(run.results, { [id]: 'failed' });
  assert.match(run.messages[id], /^The application limits the pace of the requests \(HTTP 429\): 1 test was refused, also after a wait/);
  assert.equal(require('../lib/test-quarantine').classify(run.messages[id].split('\n')[0]), 'environment', 'a push is not red because of it');
});

test('suite: a clean-up that fails every time is an error, not an unstable test', { skip: NO_PY }, async () => {
  const dir = path.join(repoCopy, 'tests', 'cleanup');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'test_cleanup.py'), `import pytest


@pytest.fixture
def record():
    yield 7
    raise RuntimeError("the record could not be deleted")


def test_record_is_there(record):
    assert record == 7
`);
  const run = await suiteRun('tests/cleanup/test_cleanup.py');
  const id = 'tests/cleanup/test_cleanup.py::test_record_is_there';
  assert.deepEqual(run.results, { [id]: 'error' }, run.output);
  assert.match(run.messages[id], /could not be deleted/);
});

const NO_REQUESTS = NO_PY || (spawnSync('python', ['-c', 'import requests']).status === 0 ? false : 'requests is not installed');
test('the shared tests wait out the limit by themselves; a test of the limit gets the refusal at once', { skip: NO_REQUESTS }, () => {
  const dir = path.join(repoCopy, 'tests', 'own_pace');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'test_own_pace.py'), `import time

import requests

from utils import pace


def test_how_long_the_answer_asks_to_wait():
    now = 1_800_000_000
    assert pace.seconds_asked({"Retry-After": "7"}, now) == 7
    assert pace.seconds_asked({"X-RateLimit-Reset": str(now + 12)}, now) == 12
    assert pace.seconds_asked({"RateLimit-Reset": str((now + 5) * 1000)}, now) == 5
    assert pace.seconds_asked({"Retry-After": "Fri, 15 Jan 2027 08:00:30 GMT"}, now) == 30
    assert pace.seconds_asked({"Retry-After": "soon"}, now) is None
    assert pace.seconds_asked({}, now) is None


def calls(monkeypatch, *answers):
    """The calls go through the wait of conftest.py to these answers: (the function that calls, the waits)."""
    left, waits = list(answers), []
    assert requests.Session.send.waits, "conftest.py turned the wait on"
    monkeypatch.setattr(requests.adapters.HTTPAdapter, "send", lambda self, request, **kw: response(request, *left.pop(0)))
    monkeypatch.setattr(time, "sleep", waits.append)
    return (lambda **kw: requests.post("http://pace.invalid/x", **kw).status_code), waits


def response(request, status, headers):
    r = requests.Response()
    r.status_code, r.request, r.url, r._content = status, request, request.url, b""
    r.headers.update(headers)
    return r


def test_a_refused_call_is_sent_again_after_the_wait(monkeypatch):
    call, waits = calls(monkeypatch, (429, {"Retry-After": "3"}), (429, {}), (201, {}))
    assert call(json={"a": 1}) == 201
    assert waits == [4, 20]


def test_it_waits_twice_at_most_and_not_for_an_hour(monkeypatch):
    call, waits = calls(monkeypatch, *[(429, {"Retry-After": "0"})] * 3)
    assert call() == 429 and waits == [1, 1]
    call, waits = calls(monkeypatch, (429, {"Retry-After": "3600"}))
    assert call() == 429 and waits == []


def test_the_limit_itself_can_be_tested(monkeypatch):
    call, waits = calls(monkeypatch, (429, {"Retry-After": "3"}), (429, {"Retry-After": "3"}), (200, {}))
    with pace.refusal_at_once():
        assert call() == 429
    assert waits == []
    assert call() == 200 and waits == [4]
`);
  const r = spawnSync('python', ['-m', 'pytest', '-q', '--color=no', '-p', 'no:cacheprovider', 'tests/own_pace'], { cwd: repoCopy, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.match(r.stdout, /4 passed/, r.stdout + r.stderr);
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

test('suite: a level given to the whole file counts, and the first line of a failure says why the test failed', { skip: NO_PY }, async () => {
  const suite = require('../lib/suite');
  const dir = path.join(repoCopy, 'tests', 'levels');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'test_levels.py'), `from utils.imports import *

pytestmark = pytest.mark.INTEGRATION


class Answer:
    status_code = 201


@pytest.mark.parametrize("expected", [412])
def test_wrong_value_is_refused(request, expected):
    add_scenario_to_report(request, "GIVEN a\\nWHEN b\\nTHEN c")
    answer = Answer()
    assert answer.status_code == expected, f"The server answered {answer.status_code}, expected {expected}"


def test_total_is_in_the_answer(request):
    try:
        {}["total"]
    except KeyError as e:
        raise RuntimeError("no total in the answer") from e
`);
  const listed = (await suite.listSuite()).tests.filter((t) => t.file === 'tests/levels/test_levels.py');
  assert.deepEqual(listed.map((t) => [t.name, t.markers]), [['test_wrong_value_is_refused', ['INTEGRATION']], ['test_total_is_in_the_answer', ['INTEGRATION']]]);
  const run = await suite.startSuiteRun(['tests/levels/test_levels.py']);
  await new Promise((resolve) => { const t = setInterval(() => { if (run.finishedAt) { clearInterval(t); resolve(); } }, 100); });
  const why = (name) => run.messages[Object.keys(run.results).find((k) => k.includes(name))].split('\n')[0];
  assert.equal(why('test_wrong_value_is_refused'), 'AssertionError: The server answered 201, expected 412', 'not the "where …" line that pytest writes under it');
  assert.equal(why('test_total_is_in_the_answer'), 'RuntimeError: no total in the answer', 'of two errors, the last one');
  assert.equal(require('../lib/test-quarantine').classify(why('test_wrong_value_is_refused')), 'assertion');
  fs.rmSync(dir, { recursive: true, force: true });
});
