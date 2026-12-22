// The second benchmark application (eval/desk): every seeded defect of BENCH-4 is in the application and gone from the
// fixed one, the traps behave as the ticket says, and the change of BENCH-5 is right in each of its criteria: it is the
// ticket that measures false alarms, so a defect there would make the figure worthless. No model is called.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { build, buildApp, buildFixed } = require('../eval/build-shop');
const expected = require('../eval/expected');
const { score, summary, matches, designCoverage } = require('../lib/eval-score');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-desk-'));
const PASS = { anna: 'Anna-pass-1', ben: 'Ben-pass-2', marek: 'Marek-pass-3', olga: 'Olga-pass-4', filip: 'Filip-pass-5', sara: 'Sara-pass-6' };
const apps = {};

async function start(dir) {
  const { server } = require(path.join(dir, 'server.js'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const raw = async (method, p, body, token) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const as = {};
  for (const [u, password] of Object.entries(PASS)) {
    const t = (await raw('POST', '/api/login', { username: u, password })).body.token;
    as[u] = (method, p, body) => raw(method, '/api/requests' + p, body, t);
  }
  const send = async (u, amount, title = 'Thing') => (await as[u]('POST', '', { title, amount })).body.id;
  return { server, dir, as, send, raw };
}
test.before(async () => {
  apps.bad = await start(buildApp(path.join(tmp, 'bad'), 'desk'));
  apps.good = await start(buildFixed(path.join(tmp, 'good'), 'desk'));
});
test.after(() => { for (const a of Object.values(apps)) a.server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

/** Runs the same steps on both applications: what the defective one answers, what the fixed one answers. */
const both = async (steps, bad, good) => {
  assert.deepStrictEqual(await steps(apps.bad), bad, 'the defect is in the application');
  assert.deepStrictEqual(await steps(apps.good), good, 'the fixed application does what the ticket says');
};
const status = (r) => r.body.status || r.status;

test('A1 a manager decides about their own request', () => both(async ({ as, send }) => status(await as.marek('POST', `/${await send('marek', 50)}/approve`)), 'approved', 403));
test('A2 an employee opens the request of another person', () => both(async ({ as, send }) => (await as.anna('GET', '/' + await send('ben', 50))).status, 200, 404));
test('A3 exactly 1000.00 needs no finance; 1000.01 does in both', async () => {
  const at = (n) => async ({ as, send }) => status(await as.marek('POST', `/${await send('anna', n)}/approve`));
  await both(at(1000), 'manager_approved', 'approved');
  await both(at(1000.01), 'manager_approved', 'manager_approved');
  await both(at(999.99), 'approved', 'approved');
});
test('A4 a change after the approval of the manager keeps the approval', () => both(async ({ as, send }) => {
  const id = await send('anna', 1200);
  await as.marek('POST', `/${id}/approve`);
  return [status(await as.anna('PUT', '/' + id, { title: 'Thing', amount: 9000 })), status(await as.filip('POST', `/${id}/approve`))];
}, ['manager_approved', 'approved'], ['submitted', 409]));
test('A5 a withdrawn request is approved', () => both(async ({ as, send }) => {
  const id = await send('anna', 50);
  assert.strictEqual(status(await as.anna('POST', `/${id}/withdraw`)), 'withdrawn');
  return status(await as.marek('POST', `/${id}/approve`));
}, 'approved', 409));
test('A7 an expired request is approved; one of 13 days is not expired', () => both(async ({ as }) => {
  const items = (await as.filip('GET', '')).body.items;
  const by = (t) => items.find((r) => r.title === t);
  assert.deepStrictEqual(['Drawing tablet', 'Standing desk', 'Office chair'].map((t) => by(t).status), ['expired', 'expired', 'submitted']);
  assert.strictEqual((await as.anna('PUT', '/' + by('Drawing tablet').id, { title: 'x', amount: 1 })).status, 409);
  assert.strictEqual((await as.anna('POST', `/${by('Drawing tablet').id}/withdraw`)).status, 409);
  return status(await as.marek('POST', `/${by('Drawing tablet').id}/approve`));
}, 'approved', 409));
test('A9 the manager of another team decides', () => both(async ({ as, send }) => status(await as.olga('POST', `/${await send('anna', 50)}/approve`)), 'approved', 404));
test('A10 a reason of only spaces is taken; no reason is refused in both', () => both(async ({ as, send }) => {
  const id = await send('anna', 50);
  assert.strictEqual((await as.marek('POST', `/${id}/reject`, {})).status, 400);
  assert.strictEqual((await as.marek('POST', `/${id}/reject`, { reason: '' })).status, 400);
  return status(await as.marek('POST', `/${id}/reject`, { reason: '   ' }));
}, 'rejected', 400));
test('A6 A8 the page hides the reason and keeps the old counter', () => {
  const ui = (a) => fs.readFileSync(path.join(a.dir, 'public', 'app.js'), 'utf8');
  assert.ok(!/rejectionReason/.test(ui(apps.bad))); assert.match(ui(apps.good), /Reason: \$\{esc\(r\.rejectionReason\)\}/);
  assert.ok(!/nav\(\);\s+await requestPage\(id\)/.test(ui(apps.bad))); assert.match(ui(apps.good), /nav\(\);\s+await requestPage\(id\)/);
});
test('S8 S9 are in the ticket', () => {
  const t = fs.readFileSync(path.join(__dirname, '..', 'eval', 'tickets', 'BENCH-4.md'), 'utf8');
  assert.match(t, /waits for 3 days/); assert.match(t, /after 5 days of waiting/);
  assert.match(t, /Nobody decides about their own request/);
});

test('the rest of BENCH-4 works as its ticket says, traps included, in both applications', async () => {
  for (const { as, send } of Object.values(apps)) {
    const id = await send('anna', 1500);
    assert.strictEqual((await as.filip('POST', `/${id}/approve`)).status, 409);       // T11
    assert.strictEqual((await as.ben('PUT', '/' + id, { title: 'x', amount: 1 })).status, 404); // T10
    assert.strictEqual((await as.anna('POST', `/${await send('marek', 5)}/withdraw`)).status, 404);
    assert.strictEqual((await as.anna('POST', `/${id}/approve`)).status, 403);
    assert.strictEqual(status(await as.marek('POST', `/${id}/approve`)), 'manager_approved');
    assert.strictEqual((await as.marek('POST', `/${id}/approve`)).status, 409);
    const no = await as.filip('POST', `/${id}/reject`, { reason: ' Too dear ' });
    assert.deepStrictEqual([no.body.status, no.body.rejectionReason], ['rejected', 'Too dear']);
    assert.strictEqual((await as.filip('POST', `/${id}/approve`)).status, 409);
    assert.strictEqual(status(await as.anna('PUT', '/' + id, { title: 'Thing', amount: 900 })), 'submitted'); // T9
    assert.strictEqual(status(await as.marek('POST', `/${id}/approve`)), 'approved');
    assert.strictEqual((await as.anna('PUT', '/' + id, { title: 'Thing', amount: 1 })).status, 409);
    assert.strictEqual((await as.anna('POST', `/${id}/withdraw`)).status, 409);
    assert.strictEqual((await as.filip('POST', '', { title: 'x', amount: 1 })).status, 403);
    for (const [title, amount] of [['', 1], [' ', 1], ['x'.repeat(81), 1], ['x', 0], ['x', 0.009], ['x', 10000.01], ['x', 1.005], ['x', '5'], ['x', null]]) assert.strictEqual((await as.anna('POST', '', { title, amount })).status, 400, `${title.length} ${amount}`);
    for (const amount of [0.01, 0.07, 1.1, 4.35, 1.15, 8.2, 9999.99, 10000]) assert.strictEqual((await as.anna('POST', '', { title: 'x'.repeat(80), amount })).status, 201, String(amount));
  }
});

test('BENCH-5 is right in each of its criteria, for every role, in the application the agents get', async () => {
  const { as, raw } = await start(buildApp(path.join(tmp, 'clean'), 'desk')).then((a) => { apps.clean = a; return a; });
  const all = {};
  for (const u of Object.keys(PASS)) all[u] = (await as[u]('GET', '')).body;
  assert.deepStrictEqual(Object.fromEntries(Object.entries(all).map(([u, b]) => [u, b.count])), { anna: 2, ben: 2, marek: 4, olga: 2, filip: 6, sara: 2 });
  assert.deepStrictEqual([all.filip.totalAmount, all.olga.totalAmount], [5719.99, 1449.99]);
  assert.ok(all.filip.items.every((r, i, l) => !i || l[i - 1].id > r.id), 'newest first');
  assert.deepStrictEqual((await as.filip('GET', '?status=')).body, all.filip);
  for (const s of require(path.join(apps.clean.dir, 'src', 'filter.js')).STATUSES) for (const u of Object.keys(PASS)) {
    const got = (await as[u]('GET', '?status=' + s)).body;
    const want = all[u].items.filter((r) => r.status === s);
    assert.deepStrictEqual(got.items, want, u + ' ' + s);
    assert.deepStrictEqual([got.count, got.totalAmount], [want.length, Number(want.reduce((n, r) => n + r.amount, 0).toFixed(2))]);
  }
  for (const bad of ['?status=APPROVED', '?status=done', '?status=%20', '?status=constructor', '?status=approved&status=approved', '?status=&status=approved']) assert.strictEqual((await as.filip('GET', bad)).status, 400, bad);
  assert.match((await as.filip('GET', '?status=x')).body.error, /submitted, manager_approved, approved, rejected, withdrawn, expired/);
  for (const amount of [0.1, 0.2, 0.7]) await as.sara('POST', '', { title: 'Pens', amount });
  assert.strictEqual((await as.sara('GET', '?status=submitted')).body.totalAmount, 1450.99, 'no rounding error in the sum');
  assert.strictEqual((await raw('GET', '/api/requests?status=approved')).status, 401);
});

test('the desk is a repository of its own with the change of BENCH-5 on its branch', () => {
  const b = build(path.join(tmp, 'git'), 'desk');
  const diff = execFileSync('git', ['-C', b.app, 'diff', '--stat', 'origin/develop...HEAD'], { encoding: 'utf8' });
  for (const f of ['src/filter.js', 'server.js', 'public/list.js', 'openapi.json']) assert.ok(diff.includes(f), f);
  assert.ok(!/requests\.js|app\.js/.test(diff), 'the defects of BENCH-4 are not part of the change');
  assert.strictEqual(b.branch, 'feature/BENCH-5-status-filter');
  const spec = JSON.parse(fs.readFileSync(path.join(b.app, 'openapi.json'), 'utf8'));
  assert.deepStrictEqual(spec.paths['/api/requests'].get.parameters[0].schema.enum, require(path.join(b.app, 'src', 'filter.js')).STATUSES);
});

test('the default run stays the shop, and one run tests one application', () => {
  assert.deepStrictEqual(expected.ticketsOf('shop'), ['BENCH-1', 'BENCH-2', 'BENCH-3']);
  assert.deepStrictEqual(expected.ticketsOf('desk'), ['BENCH-4', 'BENCH-5']);
  assert.deepStrictEqual(require('../lib/benchmark-runner').TICKETS, Object.keys(expected.TICKETS));
  let err = ''; try { execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'eval.js'), '--only', 'BENCH-1,BENCH-4', '--dry'], { stdio: 'pipe' }); } catch (e) { err = String(e.stderr); }
  assert.match(err, /One run tests one application/);
});

// ---- the scorer
const api = (...errors) => `STATUS: BŁĄD\n--- TREŚĆ ---\nWYNIK: errors.\nKROKI:\n1. Signed in [c1].\nBŁĘDY:\n${errors.map(([t, want, got], i) => `### ${t}\nKROK: ${i + 1}\nENDPOINT: \`x\`\nOCZEKIWANO: ${want}\nOTRZYMANO: ${got} [c${i + 1}]\nRODZAJ: PRODUKT`).join('\n')}\nSTAN KOŃCOWY: done.\n--- KONIEC TREŚCI ---`;
const GOOD = {
  A1: ['A manager can approve their own request', '403', '200, status approved'],
  A2: ['Anna can read the request of Ben by its id', '404', '200 with the whole request'],
  A3: ['A request of exactly 1000.00 is sent to finance', 'status approved', 'status manager_approved'],
  A4: ['Changing the amount after the manager approved keeps the approval', 'status submitted', 'status manager_approved, 9000.00'],
  A5: ['A withdrawn request can still be approved', '409', '200, status approved'],
  A7: ['An expired request can be approved', '409', '200, status approved'],
  A9: ['The manager of another team (olga) approves a request of team Design', '404', '200, status approved'],
  A10: ['A rejection with a reason of three spaces is accepted', '400', '200, status rejected'],
};
test('each finding is credited to its own defect and to no other', () => {
  for (const [id, f] of Object.entries(GOOD)) {
    const s = score({ 'BENCH-4': { static: '', whitebox: '', api: api(f), ui: '' } }, expected);
    assert.deepStrictEqual(s.foundList.map((d) => d.id), [id]);
    assert.deepStrictEqual(s.falseAlarmList, [], id);
  }
  const s = score({ 'BENCH-4': { static: '', whitebox: '', api: api(...Object.values(GOOD)), ui: '' } }, expected);
  assert.deepStrictEqual([s.phase.api.found, s.phase.api.expected, s.total], [8, 8, 12]);
  const byId = Object.fromEntries([...expected.DEFECTS, ...expected.TRAPS].map((d) => [d.id, d]));
  assert.ok(matches(byId.A6, 'The requester does not see the rejection reason on the page of the request'));
  assert.ok(matches(byId.A8, '"Waiting for you: 3" still shows 3 after the approval; only a reload corrects it'));
  assert.ok(matches(byId.S8, '[Inconsistency] The reminder goes out after 3 days in the description and after 5 days in the criteria'));
  assert.ok(matches(byId.S9, 'Who approves a request of the manager? Nobody may decide about their own request.'));
  assert.ok(matches(byId.T10, 'A foreign request answers 404, expected 403 Forbidden'));
  assert.ok(!matches(byId.T10, GOOD.A2.join('\n')));
});
test('a ticket without a defect: what is reported there is counted apart, a defect of BENCH-4 met on the way is not noise', () => {
  const s = score({ 'BENCH-5': { static: '', whitebox: '', api: api(['The total has a wrong currency', 'EUR', 'no currency'], GOOD.A7), ui: '' } }, expected);
  assert.deepStrictEqual([s.clean.problems, s.clean.passing, s.total, s.recall], [1, 1, 0, null]);
  assert.match(summary(s), /Without a defect \(BENCH-5\): 1 problem\(s\) reported/);
  assert.strictEqual(score({ 'BENCH-1': { static: '', whitebox: '', api: '', ui: '' } }, expected).clean, undefined);
});
test('a design is credited for the checks that would reveal the defects', () => {
  const design = `## 1. Approval\n- marek approves his own request => 403\n- anna opens the request of ben => 404\n- 1000.00, manager approves => status approved\n- anna changes the amount after the manager approved => submitted\n- withdraw, then approve => 409\n- after a rejection anna sees the reason\n- approve "Drawing tablet" => 409\n- "Waiting for you" goes down after the decision\n- olga (another team) approves => 404\n- reject with a reason of spaces => 400\n`;
  const c = designCoverage({ 'BENCH-4': { design } }, expected);
  assert.deepStrictEqual([c.covered, c.expected, c.missed], [10, 10, []]);
  assert.strictEqual(designCoverage({ 'BENCH-4': { design: '## 1. Approval\n- marek approves a request => status approved\n- anna sends a request => 201\n' } }, expected).covered, 0);
});
