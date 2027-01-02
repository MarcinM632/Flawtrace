// Testy jednostkowe logiki, której nie obejmuje test API (bo wymaga modelu albo repo autotestów): narzędzia per tryb, pętla
// weryfikacji z atrapą API, poczekalnia. Pracują na KOPII repo autotestów (QA_AUTOTEST_REPO), więc prawdziwe autotests/ jest nietknięte.
//   node --test test/units.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ui-units-'));
const repoCopy = path.join(tmp, 'autotests');
const real = path.resolve(__dirname, '..', '..', 'autotests');
fs.cpSync(real, repoCopy, { recursive: true, filter: (s) => !['__pycache__', '.pytest_cache'].includes(path.basename(s)) });
// autotests/ starts as scaffolding without an HTTP client or tests: the copy gets a minimal client (address from BASE_URL)
// and one smoke test, so the verification loop runs real pytest against the mock API below.
const put = (rel, src) => { const f = path.join(repoCopy, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, src); };
put('utils/http.py', `"""Minimal HTTP client of the unit-test copy: the address of the API comes from BASE_URL."""
import json
import os
import urllib.request


def get(path):
    base = os.environ.get("BASE_URL", "").rstrip("/")
    if not base:
        raise RuntimeError("No base URL: set BASE_URL before running API tests")
    with urllib.request.urlopen(base + path, timeout=5) as r:
        return json.loads(r.read().decode())
`);
put('tests/smoke/test_environment_is_alive.py', `from utils.imports import *
from utils.http import get


@pytest.mark.SMOKE
def test_environment_is_alive(request):
    scenario = """GIVEN the shop API
        WHEN ping is read
        THEN it says ok"""
    add_scenario_to_report(request, scenario)
    assert get("/v1/ping")["ok"] is True, "ping is not ok"
`);
process.env.QA_AUTOTEST_REPO = repoCopy;
process.env.QA_DATA_DIR = path.join(tmp, 'data');

const scope = require('../lib/scope');
const repo = require('../lib/autotest-repo');
const { AUTOTEST_REPO, RUNS_DIR } = require('../lib/config');

// The catalogue of the test environment (Sources > API): the QA MCP audit checks endpoint names against it.
const SHOP_SPEC = { openapi: '3.0.0', info: { title: 'Shop', version: '1' }, paths: {
  '/cart/{customerId}': { get: { operationId: 'get_cart', tags: ['cart'] } },
  '/cart/{customerId}/items/{itemId}': { delete: { operationId: 'remove_cart_item', tags: ['cart'] } },
  '/discounts': { get: { operationId: 'get_discounts', tags: ['cart'] } },
  '/orders/{id}': { get: { operationId: 'get_order', tags: ['orders'] } },
  '/warehouse/connectors': { get: { operationId: 'list_warehouse_connectors', tags: ['warehouse'] } },
} };
function withShopSpec(fn) {
  const { SPECS_DIR } = require('../lib/sources');
  const f = path.join(SPECS_DIR, 'unit-shop.json');
  fs.mkdirSync(SPECS_DIR, { recursive: true });
  fs.writeFileSync(f, JSON.stringify(SHOP_SPEC));
  try { return fn(); } finally { fs.rmSync(f, { force: true }); }
}

let mock;
before(async () => {
  mock = http.createServer((q, s) => {
    s.setHeader('content-type', 'application/json');
    if (q.method === 'POST' && q.url === '/v1/sessions') return s.end(JSON.stringify({ sessionToken: 'abc' }));
    if (q.url === '/v1/ping') return s.end(JSON.stringify({ ok: true }));
    s.statusCode = 404; s.end('{}');
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.BASE_URL = 'http://127.0.0.1:' + mock.address().port;
});
after(() => { mock.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* tymczasowe */ } });

test('the app is pointed at the copy, never at the real autotests/', () => {
  assert.equal(AUTOTEST_REPO, repoCopy);
  assert.notEqual(path.resolve(AUTOTEST_REPO), real);
});

// ---------------------------------------------------------------- scope
test('built-in tool sets and run time limits per mode', () => {
  assert.deepEqual(scope.BUILTIN_TOOLS.qamcp, ['ToolSearch']);
  for (const t of ['Read', 'Grep', 'Glob', 'Write', 'Edit', 'ToolSearch']) assert.ok(scope.BUILTIN_TOOLS.autotest.includes(t), t);
  assert.ok(!scope.BUILTIN_TOOLS.autotest.includes('Bash'), 'Autotests must not get a shell');
  for (const t of ['Bash', 'Agent', 'ToolSearch']) assert.ok(scope.BUILTIN_TOOLS.qa.includes(t), t);
  assert.deepEqual(scope.BUILTIN_TOOLS.design, scope.BUILTIN_TOOLS.qa);
  assert.equal(scope.runLimitMs('design'), 60 * 60000);
  assert.equal(scope.runLimitMs('qamcp'), 30 * 60000);
  assert.equal(scope.runLimitMs('autotest'), 20 * 60000);
  assert.equal(scope.runLimitMs(undefined), 45 * 60000);
});

test('addUsage accumulates tokens and turns across passes', () => {
  const meta = {};
  scope.addUsage(meta, null);
  assert.equal(meta.usage, undefined);
  scope.addUsage(meta, { usage: { input_tokens: 3, output_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 }, turns: 2 });
  scope.addUsage(meta, { usage: { input_tokens: 1, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 500 }, turns: 3 });
  assert.deepEqual(meta.usage, { input: 4, output: 15, cacheCreate: 100, cacheRead: 1500, turns: 5 });
});

// ---------------------------------------------------------------- verification loop + staging
const BAD = `from utils.imports import *
from utils.http import get


@pytest.mark.SMOKE
def test_ping_is_served(request):
    scenario = """GIVEN the shop API
        WHEN ping is read
        THEN it says ok"""
    add_scenario_to_report(request, scenario)
    body = get("/v1/pingg")
    assert body["ok"] is True, "ping not ok"
`;
const GOOD = BAD.replace('/v1/pingg', '/v1/ping');

function newRun(name) {
  const dir = path.join(tmp, 'work', name, 'autotests');
  repo.stageRepo(dir);
  const r = { meta: { id: name, status: 'running', staging: { dir, state: 'pending', base: repo.hashTree(dir) } }, events: [], listeners: new Set(), proc: null, repoDir: dir };
  const before = repo.snapTests(dir);
  fs.mkdirSync(path.join(dir, 'tests', '_unit'), { recursive: true });
  const file = path.join(dir, 'tests', '_unit', 'test_ping.py');
  return { r, before, file, dir };
}

test('staging: copy has no caches and the real repo stays untouched until Save', async () => {
  const { dir, file } = newRun('stage-1');
  assert.ok(!fs.existsSync(path.join(dir, 'tests', 'smoke', '__pycache__')));
  fs.writeFileSync(file, GOOD);
  assert.ok(!fs.existsSync(path.join(AUTOTEST_REPO, 'tests', '_unit')), 'nothing leaks into the repo');
});

test('verify: a failing test is sent to the agent, fixed, and must pass twice', async () => {
  const { r, before, file } = newRun('verify-fix');
  fs.writeFileSync(file, BAD);
  let calls = 0; let promptSeen = '';
  const v = await repo.verifyAutotests(r, before, async (prompt) => {
    calls++; promptSeen = prompt;
    fs.writeFileSync(file, GOOD);
    return { finalText: 'ROZSTRZYGNIĘCIE: NAPRAWIONO\n--- TREŚĆ ---\nzła ścieżka', cost: 0.01 };
  });
  assert.equal(v.state, 'passed'); assert.equal(v.rounds, 1); assert.equal(calls, 1);
  assert.match(promptSeen, /404/, 'the agent receives the real pytest output');
  assert.equal(v.attempts.length, 4, 'fail, unchanged re-run, fixed re-run, full repeat'); assert.equal(v.attempts[1].repeat, true); assert.equal(v.attempts[3].repeat, true);
});

test('verify: an agent that blames the environment and changes nothing yields "defect"', async () => {
  const { r, before, file } = newRun('verify-defect');
  fs.writeFileSync(file, BAD);
  const v = await repo.verifyAutotests(r, before, async () => ({ finalText: 'ROZSTRZYGNIĘCIE: DEFEKT ŚRODOWISKA\n--- TREŚĆ ---\nping zwraca 404', cost: 0 }));
  assert.equal(v.state, 'defect');
  assert.deepEqual(v.failing, ['tests/_unit/test_ping.py::test_ping_is_served'], 'the result names the tests that wait for the fix');
  assert.match(v.summary, /^The test fails in the same way twice/);
  assert.equal(fs.readFileSync(file, 'utf8'), BAD, 'the assertion was not weakened to make it pass');
});

const STEP_NOTE = `### TEST: test_third_declined_payment_blocks_the_card
WERDYKT: DEFEKT ŚRODOWISKA
SPRAWDZA: Po 3 odrzuconych płatnościach w 5 minut sklep blokuje kartę.
KROKI:
1. Test składa zamówienie na 25 sztuk P-100 dla klienta 1001.
2. Bramka płatności odrzuca płatność kartą A: Insufficient funds!
3. [BŁĄD] Sklep przyjmuje czwartą płatność kartą A,
   choć limit w regule to 3.
OCZEKIWANO: dokładnie 3 odrzucenia, potem blokada karty.
JEST: 4 odrzucenia, dopiero potem blokada.
PRZYCZYNA: test czeka poprawnie; karta jest blokowana o jedno odrzucenie za późno.
### TEST: test_second
KROKI:
1. Coś się dzieje.
JEST: (nie widać w wyniku pytest)`;

test('verify: the fix agent\'s step-by-step answer is parsed into cases', () => {
  const c = repo.parseFixNote(STEP_NOTE);
  assert.equal(c.length, 2);
  assert.equal(c[0].test, 'test_third_declined_payment_blocks_the_card');
  assert.equal(c[0].verdict, 'DEFEKT ŚRODOWISKA');
  assert.equal(c[0].steps.length, 3);
  assert.deepEqual(c[0].steps.map((s) => s.bad), [false, false, true]);
  assert.equal(c[0].steps[2].text, 'Sklep przyjmuje czwartą płatność kartą A, choć limit w regule to 3.', 'wrapped step lines are joined, the marker is removed');
  assert.match(c[0].expected, /dokładnie 3/); assert.match(c[0].actual, /4 odrzucenia/); assert.match(c[0].cause, /za późno/);
  assert.deepEqual(repo.parseFixNote('zła ścieżka w helperze'), [], 'free text yields no cases, the UI shows it as text');
});

test('verify: the fix prompt asks for steps and the cases are kept on the attempt', async () => {
  const { r, before, file } = newRun('verify-steps');
  r.flow = 'ZASADY...\n=== PRZEBIEG QA MCP ===\n1. general_call_endpoint · get_cart {"customerId":"1001"}\n   → {"items":[]}';
  fs.writeFileSync(file, BAD);
  let promptSeen = '';
  const LONG = STEP_NOTE.replace('za późno.', 'za późno. ' + 'Dalszy opis dowodu. '.repeat(60));
  const v = await repo.verifyAutotests(r, before, async (p) => { promptSeen = p; return { finalText: 'ROZSTRZYGNIĘCIE: DEFEKT ŚRODOWISKA\n--- TREŚĆ ---\n' + LONG, cost: 0 }; });
  assert.match(promptSeen, /KROKI:/); assert.match(promptSeen, /\[BŁĄD\]/);
  assert.match(promptSeen, /<przebieg_qa_mcp>[\s\S]*"items":\[\][\s\S]*<\/przebieg_qa_mcp>/, 'the fix agent can compare the test with the QA MCP run');
  assert.match(promptSeen, /STAN POCZĄTKOWY/);
  assert.equal(v.state, 'defect');
  assert.equal(v.attempts[0].cases.length, 2);
  assert.equal(v.attempts[0].note, LONG, 'the answer is no longer cut at 900 characters');
});

test('verify: stops after two fixes and reports failing', async () => {
  const { r, before, file } = newRun('verify-fail');
  fs.writeFileSync(file, BAD);
  let calls = 0;
  const v = await repo.verifyAutotests(r, before, async () => {
    calls++; fs.writeFileSync(file, BAD + '\n# attempt ' + calls + '\n'); // zmienia plik, ale błąd zostaje
    return { finalText: 'ROZSTRZYGNIĘCIE: NIE UDAŁO SIĘ\n--- TREŚĆ ---\n?', cost: 0 };
  });
  assert.equal(v.state, 'failing'); assert.equal(calls, 2);
});

test('verify: a fix that changes nothing ends the loop without another pytest run', async () => {
  const { r, before, file } = newRun('verify-nochange');
  fs.writeFileSync(file, BAD);
  let calls = 0;
  const v = await repo.verifyAutotests(r, before, async () => { calls++; return { finalText: 'ROZSTRZYGNIĘCIE: NIE UDAŁO SIĘ\n--- TREŚĆ ---\nnie wiem', cost: 0 }; });
  assert.equal(v.state, 'failing'); assert.equal(calls, 1);
  assert.equal(v.attempts.length, 2, 'only the flaky check ran again, not another run after the empty fix');
  assert.match(v.summary, /changed nothing/);
});

test('verify: after a fix only the failed tests run, then everything once more', async () => {
  const { r, before, file } = newRun('verify-only');
  const second = (src) => src.split('\n\n\n')[1].replace('test_ping_is_served', 'test_ping_is_served_again');
  fs.writeFileSync(file, GOOD + '\n\n' + second(BAD));
  const v = await repo.verifyAutotests(r, before, async () => { fs.writeFileSync(file, GOOD + '\n\n' + second(GOOD)); return { finalText: 'ROZSTRZYGNIĘCIE: NAPRAWIONO\n--- TREŚĆ ---\nzła ścieżka', cost: 0 }; });
  assert.equal(v.state, 'passed');
  assert.deepEqual(v.attempts.map((a) => [a.passed, a.failed]), [[1, 1], [0, 1], [1, 0], [2, 0]]);
  assert.deepEqual(v.attempts[2].only, ['test_ping_is_served_again']);
  assert.equal(v.attempts[3].repeat, true);
});

test('QA MCP -> Autotests: the flow carries what each endpoint returned', () => {
  const { flowFromRun } = require('../lib/run-format');
  const { toolResultText } = require('../lib/run-agent');
  assert.equal(toolResultText([{ type: 'text', text: '{"a":1}' }, { type: 'image' }]), '{"a":1}\n');
  assert.equal(toolResultText('plain'), 'plain');
  const ev = (input, output, extra = {}) => ({ type: 'endpoint', text: 'get_stock_level', input, output, ...extra });
  const src = { meta: { ticket: 'check reservation', report: 'SUKCES', reportStatus: 'SUKCES' }, events: [
    ev('{"sku":"P-100"}', '{"stock":[{"sku":"P-100","reservedUntil":null}]}'),
    ev('{"sku":"P-100"}', '{"stock":[{"sku":"P-100","reservedUntil":1760000060000}]}'), // ponowiony odczyt: zostaje ostatnia odpowiedź
    { type: 'endpoint', text: 'create_order', input: '{"quantity":2500}', output: 'Bad Request: quantity', error: true },
    { type: 'text', who: 'main', text: 'P-100 zarezerwowany' },
  ] };
  const flow = flowFromRun(src, []);
  assert.match(flow, /get_stock_level \{"sku":"P-100"\}  ×2\n   → \{"stock":\[\{"sku":"P-100","reservedUntil":1760000060000\}\]\}/);
  assert.match(flow, /→ BŁĄD: Bad Request: quantity/);
  assert.match(flow, /NAPRAWDĘ zwrócił/);
  const old = flowFromRun({ meta: src.meta, events: [{ type: 'endpoint', text: 'x_read', input: '{}' }] }, []);
  assert.match(old, /nie zapisywał odpowiedzi/, 'runs recorded before this change say so instead of pretending');
  const huge = { meta: src.meta, events: Array.from({ length: 300 }, (_, i) => ev(`{"i":${i}}`, 'x'.repeat(1200))) };
  const cut = flowFromRun(huge, []);
  assert.ok(cut.length < 36000, 'long runs are shortened, responses first');
  assert.ok(cut.includes('middle of the log was cut') && cut.includes('{"i":299}'), 'the end of the run (result, cleanup) survives the cut');
});

test('verify: failed tests are read from the pytest summary', () => {
  assert.deepEqual(repo.failedTests('x\nFAILED tests/a/test_x.py::test_one[1001-P-100] - AssertionError: no\nFAILED tests/a/test_x.py::test_one[1001-P-101] - AssertionError: no\nFAILED tests/a/test_x.py::test_two - E\n3 failed'),
    { files: ['tests/a/test_x.py'], names: ['test_one', 'test_two'], count: 3 }, 'two functions, three tests: the values of a test are tests of their own');
  assert.equal(repo.failedTests('ERROR tests/a/test_x.py - ImportError'), null, 'a collection error means: run everything');
  assert.equal(repo.failedTests('5 passed'), null);
});

test('verify: an unreachable environment is "unverified", not a test failure', async () => {
  const keep = process.env.BASE_URL;
  process.env.BASE_URL = 'http://127.0.0.1:1'; // nothing listens there
  try {
    const { r, before, file } = newRun('verify-env');
    fs.writeFileSync(file, GOOD);
    let calls = 0;
    const v = await repo.verifyAutotests(r, before, async () => { calls++; return null; });
    assert.equal(v.state, 'unverified'); assert.equal(calls, 0, 'the agent is not asked to "fix" an environment problem');
  } finally { process.env.BASE_URL = keep; }
});

test('saveStaged: only verified runs, refuses conflicts, copies, then cleans up', async () => {
  const { r, before, file, dir } = newRun('save-1');
  fs.writeFileSync(file, GOOD);
  r.meta.files = repo.diffSnap(before, repo.snapTests(dir));
  r.meta.status = 'done';
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  r.meta.verify = { state: 'failing' };
  assert.throws(() => repo.saveStaged(r), /passed on the environment/);
  r.meta.verify = { state: 'passed' };
  const target = path.join(AUTOTEST_REPO, 'tests', '_unit', 'test_ping.py');
  fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, '# someone else\n');
  assert.throws(() => repo.saveStaged(r), /changed in autotests/);
  fs.rmSync(path.dirname(target), { recursive: true, force: true });
  const files = repo.saveStaged(r);
  assert.deepEqual(files.map((f) => f.path), ['tests/_unit/test_ping.py']);
  assert.equal(fs.readFileSync(target, 'utf8'), GOOD);
  assert.ok(!fs.existsSync(dir), 'staging removed');
  assert.equal(r.meta.staging.state, 'saved');
  assert.throws(() => repo.saveStaged(r), /Nothing waiting/);
});

test('saveStaged of a Playwright project: a second test goes into the same project, somebody else\'s change is never overwritten', () => {
  const { projectBase, projectFiles } = require('../lib/stacks'), put = (root, f, text) => { const to = path.join(root, 'ts-playwright', f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, text); };
  const read = (f) => fs.readFileSync(path.join(AUTOTEST_REPO, 'ts-playwright', f), 'utf8');
  put(AUTOTEST_REPO, 'pages/SharePage.ts', 'v1'); put(AUTOTEST_REPO, 'playwright.config.ts', 'config'); put(AUTOTEST_REPO, 'tests/one.spec.ts', 'one');
  const run = (write) => { // as a run does it: a copy of the repository, its state, then the agent writes
    const dir = fs.mkdtempSync(path.join(tmp, 'staged-')); fs.cpSync(path.join(AUTOTEST_REPO, 'ts-playwright'), path.join(dir, 'ts-playwright'), { recursive: true });
    const base = projectBase(dir, 'ts-playwright'); write(dir);
    return { meta: { id: 'proj-' + path.basename(dir), agent: 'autotest', stack: 'ts-playwright', status: 'done', files: projectFiles(dir, 'ts-playwright', base), staging: { dir, state: 'pending', base } }, events: [], listeners: new Set() };
  };
  try {
    const second = run((dir) => { put(dir, 'pages/SharePage.ts', 'v2'); put(dir, 'tests/two.spec.ts', 'two'); });
    const late = run((dir) => { put(dir, 'pages/SharePage.ts', 'v3'); });
    put(AUTOTEST_REPO, 'playwright.config.ts', 'changed by a colleague'); // a file the run did not touch
    assert.deepEqual(repo.saveStaged(second).map((f) => f.path).sort(), ['ts-playwright/pages/SharePage.ts', 'ts-playwright/tests/two.spec.ts']);
    assert.deepEqual([read('pages/SharePage.ts'), read('tests/two.spec.ts'), read('playwright.config.ts')], ['v2', 'two', 'changed by a colleague']);
    assert.throws(() => repo.saveStaged(late), (e) => e.code === 409 && /changed in autotests\/ after this run started.*SharePage\.ts/.test(e.message)); assert.equal(read('pages/SharePage.ts'), 'v2');
    assert.throws(() => repo.saveStaged(run(() => {})), /no files to save/);
  } finally { fs.rmSync(path.join(AUTOTEST_REPO, 'ts-playwright'), { recursive: true, force: true }); }
});

test('saveStaged: tests that fail because of a defect are saved only as tests of a known defect, the failing ones first in quarantine', () => {
  const id = 'tests/_unit/test_ping.py::test_ping_is_served', target = path.join(AUTOTEST_REPO, 'tests', '_unit', 'test_ping.py');
  fs.rmSync(path.dirname(target), { recursive: true, force: true }); // left by the test above
  const { r, before, file, dir } = newRun('save-known');
  fs.writeFileSync(file, GOOD);
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  Object.assign(r.meta, { status: 'done', ticket: 'QA-7: the ping', files: repo.diffSnap(before, repo.snapTests(dir)), verify: { state: 'defect' } });
  assert.throws(() => repo.saveStaged(r, { hold: () => {} }), /passed on the environment/, 'no failing test is named, so nothing can wait in quarantine');
  r.meta.verify = { state: 'defect', failing: [id], attempts: [{ cases: [{ test: 'test_ping_is_served', expected: 'ok', actual: '404' }] }] };
  assert.throws(() => repo.saveStaged(r), /1 of these tests fails because of a possible defect\. They can be saved only as tests of a known defect/);
  assert.throws(() => repo.saveStaged(r, { hold: () => { throw new Error('disk full'); } }), /disk full/);
  assert.ok(!fs.existsSync(target), 'without the quarantine nothing is saved'); assert.equal(r.meta.staging.state, 'pending');
  const held = [];
  repo.saveStaged(r, { hold: (tests) => { held.push(...tests); } });
  assert.deepEqual(held, [{ id, defect: true, reason: 'Known defect: expected ok, got 404 (QA-7: the ping)' }]);
  assert.deepEqual([r.meta.staging.state, r.meta.staging.known], ['saved', [id]]);
  assert.equal(fs.readFileSync(target, 'utf8'), GOOD);
});

test('discardStaged removes the copy and never touches the repo', () => {
  fs.rmSync(path.join(AUTOTEST_REPO, 'tests', '_unit'), { recursive: true, force: true }); // left over by the Save test
  const { r, file, dir } = newRun('discard-1');
  fs.writeFileSync(file, GOOD);
  r.meta.status = 'done';
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  repo.discardStaged(r);
  assert.equal(r.meta.staging.state, 'discarded');
  assert.ok(!fs.existsSync(dir));
  assert.ok(!fs.existsSync(path.join(AUTOTEST_REPO, 'tests', '_unit', 'test_ping.py')));
});

test('Tools diff finds new endpoints, removed ones and every kind of parameter change', () => {
  const { diffCatalogues } = require('../lib/tools');
  const ep = (params, extra = {}) => ({ method: 'POST', path: '/a', read: false, group: 'g', params, ...extra });
  const before = { keep: ep([{ name: 'body.x', required: false, type: 'string' }]), gone: ep([]), same: ep([{ name: 'id', required: true, type: 'string' }]) };
  const after = {
    keep: ep([{ name: 'body.x', required: true, type: 'integer' }, { name: 'body.y', required: true, type: 'boolean' }], { path: '/b' }),
    same: ep([{ name: 'id', required: true, type: 'string' }]),
    fresh: ep([]),
  };
  const d = diffCatalogues(before, after);
  assert.deepEqual(d.added, ['fresh']);
  assert.deepEqual(d.removed, ['gone']);
  assert.equal(d.changed.length, 1);
  const c = d.changed[0];
  assert.equal(c.name, 'keep');
  assert.deepEqual(c.added, ['body.y (required boolean)']);
  assert.deepEqual(c.modified, [{ name: 'body.x', from: 'string', to: 'required integer' }]);
  assert.deepEqual(c.moved, { from: 'POST /a', to: 'POST /b' });
});

test('OpenAPI 3 and Swagger 2 become one endpoint list with parameters and body outline', () => {
  const { parseSpec } = require('../lib/openapi');
  const v3 = parseSpec({
    openapi: '3.0.0', info: { title: 'Shop', version: '1' }, servers: [{ url: 'https://t.example.com/api' }],
    paths: {
      '/orders/{id}': { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], get: { operationId: 'getOrder', tags: ['Orders'] } },
      '/orders': { post: { operationId: 'createOrder', tags: ['Orders'], requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } } } },
    },
    components: { schemas: { Order: { type: 'object', required: ['item'], properties: { item: { type: 'string' }, side: { type: 'string', enum: ['buy', 'sell'] } } } } },
  }, 'shop');
  assert.deepEqual(v3.servers, ['https://t.example.com/api']);
  const get = v3.endpoints.find((e) => e.name === 'get_order');
  assert.equal(get.method, 'GET'); assert.equal(get.read, true); assert.equal(get.groupLabel, 'Orders');
  assert.deepEqual(get.params.map((x) => [x.name, x.in, x.required]), [['id', 'path', true]]);
  const post = v3.endpoints.find((e) => e.name === 'create_order');
  assert.equal(post.read, false);
  assert.deepEqual(post.body, { item: 'string', 'side?': 'buy | sell' });
  const v2 = parseSpec({ swagger: '2.0', host: 'old.example.com', basePath: '/v1', schemes: ['http'], paths: { '/ping': { get: { summary: 'Ping' } } } }, 'old');
  assert.deepEqual(v2.servers, ['http://old.example.com/v1']);
  assert.equal(v2.endpoints[0].name, 'get_ping'); assert.equal(v2.endpoints[0].summary, 'Ping');
});

test('Tools: a rescan marks new, removed and changed endpoints', () => {
  const { diffCatalogues } = require('../lib/tools');
  const before = { a: { method: 'GET', path: '/a', params: [{ name: 'x', type: 'string', required: false }] }, gone: { method: 'GET', path: '/g', params: [] } };
  const after = { a: { method: 'GET', path: '/a', params: [{ name: 'x', type: 'string', required: true }] }, fresh: { method: 'POST', path: '/f', params: [] } };
  const d = diffCatalogues(before, after);
  assert.deepEqual(d.added, ['fresh']); assert.deepEqual(d.removed, ['gone']);
  assert.equal(d.changed[0].modified[0].to, 'required string');
});

test('qa MCP server: lists, describes and calls endpoints, numbers every call and logs it', async () => {
  const http = require('http');
  const { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-mcp-'));
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => { r.writeHead(201, { 'content-type': 'application/json' }); r.end(JSON.stringify({ method: q.method, url: q.url, auth: q.headers.authorization || '', body: b ? JSON.parse(b) : null })); }); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const base = 'http://127.0.0.1:' + srv.address().port;
  fs.mkdirSync(path.join(dir, 'specs'));
  fs.writeFileSync(path.join(dir, 'specs', 'shop.json'), JSON.stringify({ openapi: '3.0.0', info: { title: 'Shop' }, paths: { '/orders/{id}': { put: { operationId: 'updateOrder', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }] } } } }));
  fs.writeFileSync(path.join(dir, 'sources.json'), JSON.stringify({ api: { baseUrl: base, authHeader: 'Authorization', authValue: 'Bearer t' } }));
  const log = path.join(dir, 'calls.jsonl');
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'api-server.js')], { env: { ...process.env, QA_DATA_DIR: dir, QA_SPECS_DIR: path.join(dir, 'specs'), QA_SOURCES_FILE: path.join(dir, 'sources.json'), QA_CALL_LOG: log } });
  let out = '';
  const answers = new Map();
  p.stdout.on('data', (c) => { out += c; let i; while ((i = out.indexOf('\n')) >= 0) { const m = JSON.parse(out.slice(0, i)); out = out.slice(i + 1); answers.set(m.id, m); } });
  const ask = (id, method, params) => new Promise((ok) => { p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); const t = setInterval(() => { if (answers.has(id)) { clearInterval(t); ok(answers.get(id)); } }, 10); });
  try {
    assert.equal((await ask(1, 'initialize', {})).result.serverInfo.name, 'qa');
    const names = (await ask(2, 'tools/list')).result.tools.map((t) => t.name);
    for (const n of ['general_get_status', 'general_read_list_endpoints', 'general_read_describe_endpoint', 'general_call_endpoint']) assert.ok(names.includes(n), n);
    const ok = JSON.parse((await ask(3, 'tools/call', { name: 'general_call_endpoint', arguments: { name: 'update_order', path_params: { id: 7 }, body: { qty: 2 } } })).result.content[0].text);
    assert.equal(ok._call, 'c1'); assert.equal(ok.status, 201);
    assert.deepEqual(ok.body, { method: 'PUT', url: '/orders/7', auth: 'Bearer t', body: { qty: 2 } });
    const bad = (await ask(4, 'tools/call', { name: 'general_call_endpoint', arguments: { name: 'update_order' } })).result;
    assert.equal(bad.isError, true); assert.match(bad.content[0].text, /\[c2\] Missing path parameter "id"/);
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => [l.ref, l.ok]), [['c1', true], ['c2', false]]);
    const notes = fs.readFileSync(path.join(dir, 'calls.sent.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); // lib/sent-calls.js: c2 never went out
    assert.deepEqual(notes, [{ ref: 'c1', endpoint: 'update_order', args: { name: 'update_order', path_params: { id: 7 }, body: { qty: 2 } }, sending: true }]);
  } finally { p.kill(); srv.close(); }
});

// ---------------------------------------------------------------- report cards + hallucination audit
const rf = require('../lib/report-format');
const QA_NEW = `WYNIK: dodanie 1 sztuki do koszyka dodało jedną pozycję, ale usunięcie usunęło inną.
ZLECENIE:
- [ZROBIONO] Dodaj 1 sztukę P-100 do koszyka klienta 1001
- [POMINIĘTO] Sprawdź rabat — zależał od kroku 3; get_discounts nie był potrzebny
KROKI:
1. Koszyk klienta 1001 nie ma P-100 (odczyt: 0).
2. Dodanie 1 sztuki: nowa pozycja, ilość 1.
3. [BŁĄD] Usunięcie pozycji usunęło starszą pozycję, nie wskazaną.
BŁĘDY:
### Usunięcie trafia w złą pozycję
KROK: 3
ENDPOINT: \`remove_cart_item\`
OCZEKIWANO: usunięta pozycja o podanym itemId.
OTRZYMANO: usunięta najstarsza pozycja.
RODZAJ: PRODUKT
STAN KOŃCOWY: koszyk klienta 1001 pusty, dane testowe bez zmian.`;

test('report cards: QA MCP new and old format', () => {
  const v = rf.parseQamcp(QA_NEW, 'BŁĄD');
  assert.equal(v.format, 'steps');
  assert.equal(v.scope.length, 2); assert.equal(v.scope[1].tag, 'POMINIĘTO');
  assert.deepEqual(v.steps.map((s) => s.bad), [false, false, true]);
  assert.equal(v.errors.length, 1);
  assert.deepEqual([v.errors[0].step, v.errors[0].endpoint, v.errors[0].kind], ['3', 'remove_cart_item', 'PRODUKT']);
  assert.match(v.endState, /pusty/);
  const old = rf.parseQamcp('**BŁĄD** — 1 z 3 nie zagrało.\n\nReplikacja:\n1. Otwórz.\n2. Zamknij.\n\nBłędy:\n1. Gdzie: `remove_cart_item` w kroku 2\n   Oczekiwano: zamknięta.\n   Otrzymano: otwarta.\n\nPominięte: krok 3', 'BŁĄD');
  assert.equal(old.format, 'legacy'); assert.equal(old.steps.length, 2);
  assert.deepEqual([old.errors[0].endpoint, old.errors[0].step, old.errors[0].expected], ['remove_cart_item', '2', 'zamknięta.']);
  assert.equal(old.skipped, 'krok 3');
});

test('report cards: Analyses new (steps on lines, [BŁĄD]) and old (inline steps)', () => {
  const v = rf.parseAnalysis('PRJ-101\n\n1. Blokada karty za późno\nCo się dzieje: 4 odrzucenia.\nPowinno być: 3 odrzucenia.\nDlaczego to groźne: dłużej bez blokady.\nŚcieżka do replikacji:\n1) Ustaw limit 3.\n2) [BŁĄD] Zobacz 4 odrzucenia.\nDowód: A.kt:27\nwhitebox: 0 | static: 1 | dynamic: 0', 'RAPORT OK');
  assert.equal(v.ticket, 'PRJ-101'); assert.equal(v.cases.length, 1);
  const c = v.cases[0];
  assert.deepEqual([c.actual, c.expected, c.proof], ['4 odrzucenia.', '3 odrzucenia.', 'A.kt:27']);
  assert.deepEqual(c.steps.map((s) => [s.text, !!s.bad]), [['Ustaw limit 3.', false], ['Zobacz 4 odrzucenia.', true]]);
  const old = rf.parseAnalysis('SHOP-1\n\n1. T\nCo się dzieje: x\nDlaczego to groźne: y\nŚcieżka do replikacji: 1) a 2) b 3) c\nDowód: B.kt:1\nSprawdzone i czyste: z\nwhitebox: 1 | static: 0 | dynamic: 0', 'RAPORT OK');
  assert.equal(old.cases[0].steps.length, 3); assert.equal(old.cases[0].steps[2].obs, true, 'old reports: the last step carries the observation');
  assert.equal(old.clean, 'z');
  const wide = rf.parseAnalysis('PRJ-2\nwhitebox: 3 | diff: 40 | mode: whitebox | repos: 2 | contacts: 4 | callers: 9\nBrak krytycznych przypadków: guard at A.kt:5.\nIntegracje: A.kt event x → B.kt:7 handles it\nPoza zmianą: 9 callers checked, none relies on the old default\nSprawdzone i czyste: A.kt: limit vs validator', 'RAPORT OK');
  assert.equal(wide.integration, 'A.kt event x → B.kt:7 handles it'); assert.equal(wide.outside, '9 callers checked, none relies on the old default'); assert.equal(wide.clean, 'A.kt: limit vs validator');
  assert.match(wide.coverage, /repos: 2 \| contacts: 4 \| callers: 9/);
  assert.equal(rf.parseAnalysis('PRJ-1\n[Payments] — brak krytycznych przypadków.', 'RAPORT OK').none, '[Payments] — brak krytycznych przypadków.');
});

test('report cards: Test design sections and checks', () => {
  const v = rf.parseDesign('TEST DESIGN — X\nTest basis: PRJ-1\nScope: a\n\n## 1. Limits  [Boundary Value Analysis, ISTQB FL v4.0 §4.2.2]\n- Save 3000 => rejected (src: V.kt:75)\n- Save 3001 => saved (src: V.kt:75)\nNot covered: -\n\n## Summary\n1 | Limits | 2 checks | x\n\n## To confirm before testing\n- Ask dev.', 'PROJEKT OK');
  assert.equal(v.sections.length, 1); assert.equal(v.sections[0].technique, 'Boundary Value Analysis, ISTQB FL v4.0 §4.2.2');
  assert.deepEqual(v.sections[0].checks[0], { action: 'Save 3000', expected: 'rejected', src: 'V.kt:75' });
  assert.deepEqual(v.confirm, ['Ask dev.']);
  assert.equal(rf.parseReport('qa', '', 'x'), null);
});

test('audit: QA MCP report may only name endpoints the run really called', () => withShopSpec(() => {
  const ev = (n) => ({ type: 'endpoint', text: n });
  const events = [ev('general_get_status'), ev('general_call_endpoint · get_cart'), ev('general_call_endpoint · remove_cart_item')];
  assert.deepEqual(rf.auditQamcp(QA_NEW, 'BŁĄD', events), [], 'an endpoint named only in a skipped order item is not a claim');
  const lied = QA_NEW.replace('2. Dodanie 1 sztuki', '2. Odczyt list_warehouse_connectors zwraca 3 konektory. Dodanie 1 sztuki');
  const a = rf.auditQamcp(lied, 'BŁĄD', [...events, { type: 'endpoint', text: 'general_read_describe_endpoint · list_warehouse_connectors', input: '{"name":"list_warehouse_connectors"}' }]);
  assert.equal(a[0].code, 'uncalled-endpoint'); assert.deepEqual(a[0].items, ['list_warehouse_connectors']);
  assert.match(a[0].text, /only their description was read/);
  assert.ok(rf.auditQamcp(QA_NEW, 'SUKCES', events).some((i) => i.code === 'status-mismatch'));
  assert.match(rf.correctionPrompt('qamcp', a), /list_warehouse_connectors[\s\S]*niczego nie zapisuj/);
}));

test('audit: every file:line in an analysis must exist in the downloaded code', () => {
  const wd = path.join(tmp, 'audit-wd');
  fs.mkdirSync(path.join(wd, 'kod-po', 'src', 'x'), { recursive: true });
  fs.writeFileSync(path.join(wd, 'kod-po', 'src', 'x', 'Rule.kt'), 'a\nb\nc\nd\n');
  const rep = 'PRJ-1\n\n1. T\nDowód: Rule.kt:3 oraz src/x/Rule.kt:2-4\n\n2. U\nDowód: Ghost.kt:10, Rule.kt:99\n';
  const r = rf.auditEvidence(rep, wd);
  assert.equal(r.checked, 4);
  assert.deepEqual(r.issues.map((i) => [i.code, i.items]), [['evidence-missing-file', ['Ghost.kt:10']], ['evidence-bad-line', ['Rule.kt:99']]]);
  assert.deepEqual(rf.auditEvidence('## 1. A [T]\n- x => y (src: Rule.kt:1; PRJ-1)', wd).issues, [], 'Test design src refs are checked the same way');
  assert.equal(rf.auditEvidence(rep, path.join(tmp, 'no-code')), null, 'no downloaded code, no verdict');
});

test('audit: a quoted piece of code must stand at the cited line', () => {
  const wd = path.join(tmp, 'audit-quote-wd');
  fs.mkdirSync(path.join(wd, 'kod-po', 'src'), { recursive: true });
  const body = Array.from({ length: 30 }, (_, i) => `// filler ${i}`);
  body[9] = '    if (amount > limit) { reject(order); }';
  body[24] = '    balance = balance - fee;';
  fs.writeFileSync(path.join(wd, 'kod-po', 'src', 'Order.kt'), body.join('\n'));
  const ok = 'PRJ-1\n\n1. T\nDowód: Order.kt:10 `if (amount > limit) { reject(order); }`\n';
  assert.deepEqual(rf.auditEvidence(ok, wd).issues, [], 'an exact quote passes');
  const near = 'Dowód: Order.kt:12 `if (amount > limit)  {  reject(order); }`\n';
  assert.deepEqual(rf.auditEvidence(near, wd).issues, [], 'spaces and a near miss of 3 lines pass');
  const elsewhere = rf.auditEvidence('Dowód: Order.kt:2 `balance = balance - fee;`\n', wd);
  assert.deepEqual(elsewhere.issues.map((i) => i.code), ['evidence-quote-elsewhere']);
  assert.match(elsewhere.issues[0].items[0], /found at line 25/);
  const missing = rf.auditEvidence('Dowód: Order.kt:10 `if (amount >= limit) { reject(order); }`\n', wd);
  assert.deepEqual(missing.issues.map((i) => i.code), ['evidence-quote-missing']);
  assert.deepEqual(rf.auditEvidence('Dowód: Order.kt:10 "the limit is ignored for large orders"\n', wd).issues, [], 'a paraphrase in quotation marks is not a claim about the code');
});

test('report cards: the business-rules gate line has its own field, not glued to RODZAJ', () => {
  const v = rf.parseQamcp('WYNIK: x\nKROKI:\n1. a\nBŁĘDY:\n### t\nKROK: 1\nRODZAJ: PRODUKT\nbramka: (1) nie walidacja\nSTAN KOŃCOWY: ok', 'BŁĄD');
  assert.deepEqual([v.errors[0].kind, v.errors[0].gate], ['PRODUKT', '(1) nie walidacja']);
  assert.match(require('../lib/prompts').OVERRIDE_QAMCP, /BRAMKA:/);
});

test('Pentest: agent definition reuses the QA MCP execution mechanism and the AUTOTEST sandbox', () => {
  const { AGENTS, agentAvailable, agentReason } = require('../lib/agents');
  const a = AGENTS.pentest;
  assert.equal(a.mode, 'pentest');
  assert.equal(a.absDir, require('../lib/config').ROOT, 'no CLAUDE.md folder: driven by the system prompt, same as qamcp/execution');
  assert.ok(a.pattern.test('x'.repeat(10)), 'accepts a free-text area description');
  assert.ok(!a.pattern.test('short'), 'still enforces the 10-char minimum like qamcp');
  // Availability and the reason shown in the UI follow the same rule as qamcp/execution: needs the test environment API.
  assert.equal(agentAvailable(a), require('../lib/sources').apiReady());
  if (!agentAvailable(a)) assert.match(agentReason(a), /Connect the test environment API/);
});

test('Pentest prompt: keeps the QA MCP report format the parser/auditor expect, and states its authorization boundary', () => {
  const { OVERRIDE_PENTEST } = require('../lib/prompts');
  for (const token of ['WYNIK:', 'ZLECENIE:', 'KROKI:', 'BŁĘDY:', 'KROK:', 'ENDPOINT:', 'OCZEKIWANO:', 'OTRZYMANO:', 'RODZAJ:', 'BRAMKA:', 'STAN KOŃCOWY:', '--- KONIEC TREŚCI ---']) {
    assert.ok(OVERRIDE_PENTEST.includes(token), `missing parsed section/field: ${token}`);
  }
  // A genuine vulnerability must be taggable as RODZAJ: PRODUKT, or auditQamcp() rejects STATUS: BŁĄD (see test below).
  assert.match(OVERRIDE_PENTEST, /RODZAJ: PRODUKT/);
  // Professional methodology actually named, not just "do a pentest".
  for (const kw of [/OWASP/, /API Security Top|API1|API2|BOLA/i, /SSRF/, /CWE/]) assert.match(OVERRIDE_PENTEST, kw);
  // Safety rails: scoped to the authorized target only, no real DoS, no real brute force, own sandboxed accounts.
  assert.match(OVERRIDE_PENTEST, /AUTOTEST-pentest-a/);
  assert.match(OVERRIDE_PENTEST, /GRANICE AUTORYZACJI/);
  assert.match(OVERRIDE_PENTEST, /Zero realnego odmawiania usługi/);
});

test('Pentest report: a confirmed finding audits the same way a QA MCP product defect does (status <-> RODZAJ: PRODUKT)', () => {
  const report = 'WYNIK: 1 kategoria sprawdzona, 1 potwierdzona podatność\n' +
    'ZLECENIE:\n- [ZROBIONO] Authorization / BOLA on order resources\n' +
    'KROKI:\n1. Called order_get with account B id while authenticated as account A: full order returned [c1].\n2. [BŁĄD] retest with a second order id of account B confirms it [c2].\n' +
    'BŁĘDY:\n### Any account can read any other account\'s orders\nKROK: 2\nENDPOINT: `order_get`\nOCZEKIWANO: 403 Forbidden regardless of caller\nOTRZYMANO: 200 with the full order body (confirmed retest [c2])\nRODZAJ: PRODUKT — CRITICAL, API1:2023 BOLA (CWE-639)\nBRAMKA: any authenticated account can read another account\'s orders with no extra access\n' +
    'STAN KOŃCOWY: AUTOTEST-pentest-a and AUTOTEST-pentest-b left in place for the next run\n--- KONIEC TREŚCI ---';
  const events = [{ type: 'endpoint', text: 'order_get · {}' }];
  const issues = rf.auditQamcp(report, 'STATUS: BŁĄD', events, tmp);
  assert.deepEqual(issues.filter((i) => i.code === 'status-mismatch'), [], 'BŁĄD + RODZAJ: PRODUKT must not be flagged as a status mismatch');
  const v = rf.parseQamcp(report, 'BŁĄD');
  assert.match(v.errors[0].kind, /PRODUKT/);
});

test('Pentest coverage: the app compares the real call log with the full catalogue, not the model\'s word', () => {
  const pc = require('../lib/pentest-coverage');
  const sources = require('../lib/sources');
  // Seed a tiny OpenAPI catalogue the same way the MCP qa server loads it (openapi.loadFolder).
  fs.mkdirSync(sources.SPECS_DIR, { recursive: true });
  fs.writeFileSync(path.join(sources.SPECS_DIR, 'unit-pentest.json'), JSON.stringify({
    openapi: '3.0.0', info: { title: 'Unit', version: '1' },
    paths: {
      '/orders/{id}': { get: { operationId: 'order_get', tags: ['orders'] }, delete: { operationId: 'order_delete', tags: ['orders'] } },
      '/admin/reset': { post: { operationId: 'admin_reset', tags: ['admin'] } },
    },
  }));
  const wd = fs.mkdtempSync(path.join(tmp, 'pt-'));
  // Only order_get was really called this run.
  fs.writeFileSync(path.join(wd, 'calls.jsonl'),
    JSON.stringify({ ref: 'c1', tool: 'general_call_endpoint', endpoint: 'order_get', args: { name: 'order_get' }, ok: true }) + '\n');

  const cov = pc.coverage([], wd);
  assert.equal(cov.available, true);
  assert.equal(cov.total, 3, 'three catalogue endpoints');
  assert.equal(cov.covered, 1);
  assert.deepEqual(cov.uncovered.slice().sort(), ['admin_reset', 'order_delete']);
  assert.equal(cov.pct, 33);
  const byGroup = Object.fromEntries(cov.byGroup.map((g) => [g.group, `${g.covered}/${g.total}`]));
  assert.equal(byGroup.orders, '1/2');
  assert.equal(byGroup.admin, '0/1');

  // On a full sweep an unaccounted endpoint is a correction issue; naming it with a reason clears it.
  assert.equal(pc.coverageIssues(cov, 'WYNIK: nothing to report', '').length, 1, 'a silent gap on a full sweep is flagged');
  assert.match(pc.coverageIssues(cov, 'WYNIK: x', '')[0].text, /neither exercised nor accounted for/);
  const named = 'POKRYCIE:\n- [POZA ZAKRESEM] `admin_reset` — destructive, not exercised\n- [POZA ZAKRESEM] `order_delete` — read probes only';
  assert.equal(pc.coverageIssues(cov, named, '').length, 0, 'endpoints named with a reason are accounted for');

  // A targeted area (not a full sweep) still reports coverage but does not force the whole catalogue.
  assert.equal(pc.coverageIssues(cov, 'WYNIK: nothing', 'Check only the order creation endpoint for BOLA').length, 0);
  assert.equal(pc.isFullSweep(''), true);
  assert.equal(pc.isFullSweep('Full sweep of the whole connected API, every category of the methodology.'), true);
  assert.equal(pc.isFullSweep('Check only the login endpoint for user enumeration'), false);

  // Recon/general tools never count as catalogue coverage; the call log is the source of truth.
  assert.ok(!cov.uncovered.includes('general_read_list_endpoints'));
  fs.rmSync(path.join(sources.SPECS_DIR, 'unit-pentest.json'), { force: true });
});

test('Test design: a tester flow must be mapped and run, not replaced by config-save checks', () => {
  const flow = 'please cover PRJ-101: a declined card moves the payment to the next saved card or the next priority; two expired cards in one checkout, the payment moves to two valid ones; vary minAmount and maxItemsPerOrder per customer';
  assert.equal(rf.hasTesterFlow('PRJ-101', ''), false, 'a bare ticket key is not a flow');
  assert.equal(rf.hasTesterFlow('https://your-org.atlassian.net/browse/PRJ-101', 'check it'), false);
  assert.equal(rf.hasTesterFlow('PRJ-101', flow), true);
  const head = 'TEST DESIGN — X\nTest basis: PRJ-101\n';
  const saves = '## 1. Limits  [BVA, ISTQB FL v4.0 §4.2.2]\n- Save maxDeclines 3, window 300 => rejected "x" (src: V.kt:75)\n- Save maxDeclines 3, window 301 => saved (src: V.kt:75)\n- Put cards A and B in one checkout, order 25 items => C and D pay the order (src: flow; A.kt:85)\n';
  const bad = rf.auditDesignFlow(head + saves, 'PRJ-101', flow);
  assert.deepEqual(bad.map((i) => i.code), ['flow-missing', 'flow-replaced']);
  const good = rf.auditDesignFlow(head + 'Flow: F1 two expired cards→§1\n## 1. Rotation (F1)  [DT, ISTQB FL v4.0 §4.2.3]\n- Put cards A and B in one checkout, order 25 items => C and D pay the order (src: flow; A.kt:85)\n', 'PRJ-101', flow);
  assert.deepEqual(good, []);
  assert.deepEqual(rf.auditDesignFlow(head + saves, 'PRJ-101', ''), [], 'no flow given: validation points are allowed');
  assert.match(rf.correctionPrompt('design', bad), /F1, F2[\s\S]*WYKONUJĄCYMI/);
});

test('Test design: the bug registry teaches flows and error classes, never cases to copy', () => {
  const { DATA_DIR } = require('../lib/config');
  const reg = [
    { service: 'payments', severity: 'krytyczny', ticket: 'PRJ-101', title: 'Decline loop with declineWindow 10 and cooldown 100', notes: 'Reported in PRJ-101, item #3. https://x/y\n\n1. I set declineWindow=10 [ms], retryCooldown=100 [ms]\n2. rotation never happens\nMedia: a.mp4' },
    { service: 'payments', severity: 'wazny', ticket: 'PRJ-102', title: 'Leftovers after disable and enable', notes: 'Replikacja: disable the rule, enable it, order 5 items => old reservations stay' },
  ];
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'bugs.json'), JSON.stringify(reg));
  const { writeBugRegistry } = require('../lib/run-agent');
  const d = path.join(tmp, 'reg'); fs.mkdirSync(d, { recursive: true });
  writeBugRegistry(d, 'PRJ-101\nplease cover rotation');
  const md = fs.readFileSync(path.join(d, 'bug-registry.md'), 'utf8');
  assert.match(md, /NIE lista przypadków do skopiowania/);
  assert.match(md, /^- \[ZGLOSZONY\] PRJ-101 /m, 'bugs of the ticket under test are marked as already reported');
  assert.doesNotMatch(md, /^- \[krytyczny\] PRJ-101/m);
  assert.match(md, /Replikacja: disable the rule/);
  writeBugRegistry(d, 'PRJ-200');
  const other = fs.readFileSync(path.join(d, 'bug-registry.md'), 'utf8');
  assert.match(other, /Replikacja: 1\. I set declineWindow=10 \[ms\].*rotation never happens/, 'flow comes from the notes when there is no Replikacja line');
  assert.doesNotMatch(other, /Media:|https:\/\//);

  const head = 'TEST DESIGN — X\nTest basis: PRJ-200\n';
  const ok = rf.auditDesignBugs(head + 'Bug patterns: PRJ-102 leftovers after disable/enable → §2\n## 2. Re-enable  [ST, ISTQB FL v4.0 §4.2.4]\n- Disable rule R, enable it, order 3 items => only new reservations (src: R.kt:10 | bug:PRJ-102)\n', reg, 'PRJ-200');
  assert.deepEqual(ok, []);
  const bad = rf.auditDesignBugs(head + '## 1. Loop\n- Set declineWindow 10 ms and cooldown 100 ms => rotation never happens (src: V.kt:5 | bug:PRJ-101)\n', reg, 'PRJ-101');
  assert.deepEqual(bad.map((i) => i.code), ['bugs-missing', 'bugs-same-ticket']);
  const copy = rf.auditDesignBugs(head + 'Bug patterns: PRJ-101 decline loop → §1\n## 1. Loop\n- Set declineWindow 10 ms and cooldown 100 ms => rotation never happens (src: V.kt:5 | bug:PRJ-101)\n', reg, 'PRJ-200');
  assert.deepEqual(copy.map((i) => i.code), ['bugs-copied']);
  assert.match(rf.correctionPrompt('design', bad), /wzorzec, nie kopia/);
  assert.match(require('../lib/prompts').OVERRIDE_DESIGN, /REJESTR BŁĘDÓW TO WZORZEC, NIE KOPIA/);
});

test('Test design: checks are written on real values, not on placeholders', () => {
  const head = 'TEST DESIGN — X\n## 1. Discount  [ST, ISTQB FL v4.0 §4.2.4]\n';
  const abstract = rf.auditDesignConcrete(head + '- A, B, C in the cart, raise the total above T; code off, C false, on => C price unchanged in the total (src: X.kt:1)\n- Reduce the total by V units => discount only on A and B (src: X.kt:2)\n');
  assert.deepEqual(abstract.map((i) => i.code), ['design-abstract']);
  assert.equal(abstract[0].items.length, 2);
  const real = rf.auditDesignConcrete(head + '- 1) customer 1001 orders 30 items P-100; 2) code SAVE10 off, P-200 isEnabled=false, code on => P-200 keeps its price, total unchanged (src: X.kt:1)\n');
  assert.deepEqual(real, []);
  assert.match(rf.correctionPrompt('design', abstract), /prawdziwe identyfikatory zamiast liter/);
  assert.match(require('../lib/prompts').OVERRIDE_DESIGN, /OPIS NA PRZYKŁADZIE, NIE NA SYMBOLACH/);
});

test('Test design gets the list of existing autotests and the tester text as its order', () => {
  const { writeAutotestCoverage } = require('../lib/run-agent');
  const d = path.join(tmp, 'cov'); fs.mkdirSync(d, { recursive: true });
  writeAutotestCoverage(d);
  const cov = fs.readFileSync(path.join(d, 'autotests-coverage.md'), 'utf8');
  assert.match(cov, /## tests\/smoke\/test_environment_is_alive\.py/);
  assert.match(cov, /^- test_\w+/m);
  const p = require('../lib/prompts').OVERRIDE_DESIGN;
  assert.match(p, /FLOW TESTERA JEST SZKIELETEM/);
  assert.match(p, /Granice walidacji projektujesz jako osobne sprawdzenia TYLKO wtedy/);
});

// ---------------------------------------------------------------- audit fixes
test('verify guards: shared code pulls its dependants in, dropped checks are counted', () => {
  const d = path.join(tmp, 'guards');
  const w = (rel, src) => { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), src); };
  w('utils/methods/order_utils.py', 'def cancel_all_orders(customer_id):\n    pass\n');
  w('tests/accounts/conftest.py', 'from utils.methods.order_utils import cancel_all_orders\n');
  w('tests/accounts/test_a.py', 'def test_a():\n    assert 1\n');
  w('tests/orders/test_b.py', 'def test_b():\n    assert 1\n');
  w('tests/orders/test_c.py', 'from utils.methods.order_utils import cancel_all_orders\ndef test_c():\n    assert 1\n');
  assert.deepEqual(repo.affectedTests(d, ['utils/methods/order_utils.py']), ['tests/accounts/test_a.py', 'tests/orders/test_c.py'], 'importers and tests under an importing conftest');
  assert.deepEqual(repo.affectedTests(d, ['tests/accounts/conftest.py']), ['tests/accounts/test_a.py']);
  assert.deepEqual(repo.affectedTests(d, ['tests/orders/test_b.py']), ['tests/orders/test_b.py']);
  assert.equal(repo.checkCount('def verify_x():\n    assert a\nassert b\nverify_x()\n'), 3, 'asserts and verify calls, not verify definitions');
});

test('design audits: real names are not placeholders, a wish is not a flow', () => {
  const head = 'TEST DESIGN\n## 1. x\n';
  for (const l of ['- Plan A-Premium for customer 1001 => monthly price 20 (src: R.kt:1)', '- Send status=C or D => rejected (src: F.kt:3)']) {
    assert.deepEqual(rf.auditDesignConcrete(head + l + '\n'), [], l);
  }
  assert.equal(rf.auditDesignConcrete(head + '- Reduce the total by V units => discount only on A and B (src: X.kt:2)\n')[0].code, 'design-abstract');
  assert.equal(rf.hasTesterFlow('https://x/browse/PRJ-103', 'Find any regressions or mistakes made within this new functionality - make sure to cover high percentage of coverage'), false);
  assert.equal(rf.hasTesterFlow('PRJ-103', 'please verify there are no regressions, for example if i turn off a product, it is not sold to this customer'), true);
});

test('QA MCP audit: BŁĄD needs a product error', () => {
  const rep = (kind) => `WYNIK: x\nZLECENIE:\n1. [ZROBIONO] a\nKROKI:\n1. [BŁĄD] b\nBŁĘDY:\n### t\nKROK: 1\nENDPOINT: \`get_cart\`\nOCZEKIWANO: a\nOTRZYMANO: b\nRODZAJ: ${kind}\nBRAMKA: c\nSTAN KOŃCOWY: ok`;
  const ev = [{ type: 'endpoint', text: 'general_call_endpoint · get_cart' }];
  assert.ok(rf.auditQamcp(rep('OGRANICZENIE ŚRODOWISKA'), 'BŁĄD', ev).some((i) => i.code === 'status-mismatch'));
  assert.ok(!rf.auditQamcp(rep('PRODUKT'), 'BŁĄD', ev).some((i) => i.code === 'status-mismatch'));
  assert.ok(rf.auditQamcp(rep('PRODUKT'), 'NIEWERYFIKOWALNE', ev).some((i) => i.code === 'status-mismatch'));
});

test('QA MCP audit: every value cited with [cN] must be in that call', () => {
  const d = path.join(tmp, 'calls'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'calls.jsonl'), [
    { ref: 'c1', tool: 'general_call_endpoint', endpoint: 'get_cart', args: { customerId: '1001' }, ok: true, response: { items: [{ sku: 'P-100', quantity: 6 }] } },
    { ref: 'c2', tool: 'general_call_endpoint', endpoint: 'get_order', args: { id: '77' }, ok: true, response: { total: 30, lines: [{ sku: 'P-200', quantity: 3 }] } },
  ].map((c) => JSON.stringify(c)).join('\n') + '\n');
  const ev = [{ type: 'endpoint', text: 'general_call_endpoint · get_cart' }, { type: 'endpoint', text: 'general_call_endpoint · get_order' }];
  const rep = (steps) => `WYNIK: x\nZLECENIE:\n1. [ZROBIONO] a\nKROKI:\n${steps}\nSTAN KOŃCOWY: ok`;
  assert.deepEqual(rf.auditQamcp(rep('1. Klient 1001 ma 6 sztuk w koszyku [c1].\n2. Zamówienie 77 ma 3 sztuki [c2].'), 'SUKCES', ev, d), []);
  const bad = rf.auditQamcp(rep('1. Klient 1001 ma 7 sztuk w koszyku [c1].\n2. Zamówienie 77 ma 3 sztuki [c9].'), 'SUKCES', ev, d);
  assert.deepEqual(bad.map((i) => i.code).sort(), ['unknown-call-ref', 'value-not-in-call']);
  assert.equal(rf.auditQamcp(rep('1. Klient 1001 ma 6 sztuk w koszyku.'), 'SUKCES', ev, d)[0].code, 'no-call-refs');
  assert.deepEqual(rf.auditQamcp(rep('1. Klient 1001 ma 7 sztuk w koszyku.'), 'SUKCES', ev, path.join(tmp, 'no-calls')), [], 'runs without a call log are not checked');
  assert.match(rf.correctionPrompt('qamcp', bad), /\(wyliczone/);
});

test('pathRules: a permission rule for the given path and for its long real form (Windows 8.3 short names)', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const { pathRules } = require('../lib/run-agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-rules-'));
  const rules = pathRules(dir);
  const long = fs.realpathSync.native(dir).replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '//' + d.toLowerCase()).replace(/^\/(?!\/)/, '//');
  assert.ok(rules.includes(long), rules.join(' | '));
  // Every rule is absolute ("//"): a single "/" is relative to the project in Claude Code, and denied every Write on Linux.
  assert.ok(rules.every((r) => r.startsWith('//')), rules.join(' | '));
  assert.ok(rules.every((r) => !r.includes('\\')));
  if (process.platform === 'win32') assert.ok(rules.every((r) => /^\/\/[a-z]\//.test(r)));
  assert.deepStrictEqual(pathRules(path.join(dir, 'missing')).length, 1, 'a folder that does not exist yet keeps its given form');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a specification with only webhooks says so: there is nothing to call', () => {
  const { parseSpec } = require('../lib/openapi');
  const s = parseSpec({ openapi: '3.1.0', info: { title: 'Hooks' }, webhooks: { paid: { post: {} }, sent: { post: {} } } }, 'hooks');
  assert.deepEqual([s.endpoints.length, s.webhooks], [0, 2]);
  assert.equal(parseSpec({ openapi: '3.1.0', paths: { '/a': { get: {} } }, webhooks: { paid: {} } }, 'x').webhooks, undefined);
});
