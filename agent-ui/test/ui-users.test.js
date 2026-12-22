// Scenarios with several users (lib/ui-users.js): the login fields, the browser proxy with one browser per user, the
// replay that follows who acted, and what the test writer and the generated tests get.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const users = require('../lib/ui-users');
const ui = require('../lib/uitest');
const nav = require('../lib/ui-nav');
const approvals = require('./fixtures/approvals/server');

const pw = require('../lib/pentest-browser').loadPlaywright();
const skip = pw ? false : 'Playwright is not installed';
const TWO = users.parse({ username: 'anna', password: 'Secret-anna-1', userLabel: 'employee', users: [{ label: 'manager', username: 'marek', password: 'Secret-marek-2' }] }).credentials;

test('the login fields: one user stays as it was, several get names, wrong sets are refused', () => {
  assert.deepEqual(users.parse({ username: 'a', password: 'b' }), { credentials: { username: 'a', password: 'b' }, error: '' });
  assert.equal(users.parse({}).credentials, null);
  assert.deepEqual(users.parse({ username: 'a', password: 'b', users: [{ label: ' ', username: '', password: '' }] }).credentials, { username: 'a', password: 'b' }, 'an empty row is no user');
  assert.deepEqual(users.labels(TWO), ['employee', 'manager']);
  assert.deepEqual(users.labels(users.parse({ username: 'a', password: 'b', users: [{ username: 'c', password: 'd' }] }).credentials), ['user 1', 'user 2']);
  assert.match(users.parse({ userLabel: 'Boss', users: [{ label: 'boss' }] }).error, /Two users are called/);
  assert.match(users.parse({ users: [{ label: 'x', username: 'only' }] }).error, /both a user name and a password/);
  assert.match(users.parse({ users: [1, 2, 3, 4].map((n) => ({ label: 'u' + n })) }).error, /at most 4/);
  assert.equal(users.parse({ userLabel: 'a', users: [{ label: 'x"]\n`<b>' }] }).credentials.others[0].label, 'x b', 'a label cannot break out of the texts it is put in');
  assert.deepEqual(users.secrets(TWO), { UI_PASSWORD: 'Secret-anna-1', UI_PASSWORD_2: 'Secret-marek-2' });
  assert.deepEqual(users.env(TWO), { E2E_USERNAME: 'anna', E2E_PASSWORD: 'Secret-anna-1', E2E_USERNAME_2: 'marek', E2E_PASSWORD_2: 'Secret-marek-2' });
  assert.equal(ui.scrub('abcdef abc', users.passwords({ password: 'abc', others: [{ password: 'abcdef' }] })), '*** ***', 'the longer password first');
});

test('the prompt: every user with a state; a run with one user reads as before', () => {
  const p = ui.uiPrompt({ goal: 'g', url: 'http://x.test/', credentials: users.parse({ username: 'anna', password: 'pw-a', userLabel: 'employee', users: [{ label: 'manager', username: 'marek', password: 'pw-m' }, { label: 'guest' }] }).credentials, sessions: [{ label: 'employee', signedIn: true }, { label: 'manager', signedIn: false }] });
  assert.match(p, /- employee: user name anna, password pw-a \(already signed in/);
  assert.match(p, /- manager: user name marek, password pw-m \(not signed in yet/);
  assert.match(p, /- guest: a visitor without an account/);
  assert.match(p, /You start as employee\. Call browser_switch_user/);
  assert.doesNotMatch(p, /LOGIN:/);
  const one = { goal: 'g', url: 'http://x.test/', username: 'anna', password: 'pw-a', signedIn: true };
  assert.equal(ui.uiPrompt({ ...one, credentials: { username: 'anna', password: 'pw-a' }, sessions: [] }), ui.uiPrompt(one));
  assert.doesNotMatch(ui.uiPrompt(one), /switch_user/);
});

/** The proxy in front of a stand-in browser server that answers with its own session, so a test sees which one was called. */
function proxy(list, { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-users-')), die = false } = {}) {
  const server = path.join(dir, 'server.js');
  fs.writeFileSync(server, `const who = process.argv.includes('--storage-state') ? process.argv[process.argv.indexOf('--storage-state') + 1] : 'none';
require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id == null) return;
  if (m.method === 'tools/list') return console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'browser_click' }] } }));
  if (m.method !== 'tools/call') return console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }));
  if (${die} && who === 's2' && m.params.name === 'browser_click') process.exit(3);
  const a = m.params.arguments || {};
  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'session ' + who + '\\n- Page URL: ' + (a.url || 'https://t.example.com/' + who) + '\\n- button [ref=e1]' }] } })); });`);
  const file = path.join(dir, 'users.json');
  fs.writeFileSync(file, JSON.stringify(list));
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'ui-budget-proxy.js'), path.join(dir, 'ui-limit.json'), '20', '20', 'https://t.example.com', '3', '0', '0', '-', list.length ? file : '-', '--', process.execPath, server, '--storage-state', 's1']);
  const wait = new Map(); let n = 0;
  require('node:readline').createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); if (wait.has(m.id)) wait.get(m.id)(m); });
  const rpc = (method, params) => new Promise((r) => { const id = ++n; wait.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { dir, rpc, tool: async (name, args = {}) => { const m = await rpc('tools/call', { name, arguments: args }); return { text: m.result.content.map((c) => c.text).join('\n'), error: !!m.result.isError }; },
    end: () => new Promise((r) => { p.on('close', r); p.stdin.end(); }) };
}

test('the proxy: a browser per user, started on first use, one budget, refs of another browser refused', async () => {
  const x = proxy([{ label: 'employee', storageFile: 's1' }, { label: 'manager', storageFile: 's2' }, { label: 'guest', storageFile: '' }]);
  await x.rpc('initialize', { protocolVersion: '2025-06-18' });
  const tools = (await x.rpc('tools/list', {})).result.tools;
  assert.deepEqual(tools.find((t) => t.name === 'browser_switch_user').inputSchema.properties.user.enum, ['employee', 'manager', 'guest']);
  assert.match((await x.tool('browser_click', { target: 'e1' })).text, /session s1/);
  // The call sent right behind the switch waits for the new browser, and a ref of the old one is refused.
  const [sw, stale] = await Promise.all([x.tool('browser_switch_user', { user: 'Manager' }), x.tool('browser_click', { target: 'e1' })]);
  assert.match(sw.text, /You now act as manager\. This browser is empty/);
  assert.equal(stale.error, true);
  assert.match(stale.text, /NOT performed: you act as manager now/);
  assert.equal((await x.tool('browser_fill_form', { fields: [{ name: 'a', target: 'e1', value: 'v' }] })).error, true, 'also inside a form');
  assert.match((await x.tool('browser_navigate', { url: 'https://t.example.com/inbox' })).text, /session s2/);
  assert.match((await x.tool('browser_click', { target: 'e1' })).text, /session s2/, 'after its own page was read the ref is valid');
  assert.match((await x.tool('browser_switch_user', { user: 'guest' })).text, /act as guest/);
  assert.match((await x.tool('browser_navigate', { url: 'https://t.example.com/' })).text, /session none/, 'a visitor has no session');
  assert.match((await x.tool('browser_switch_user', { user: 'employee' })).text, /This browser is on https:\/\/t\.example\.com\/s1, as you left it/);
  assert.equal((await x.tool('browser_switch_user', { user: 'admin' })).error, true);
  await x.end();
  const lines = nav.read(x.dir);
  assert.deepEqual(lines.filter((l) => l.kind === 'action' && !l.refused).map((l) => l.user), ['employee', 'manager', 'manager', 'guest']);
  const m = nav.metrics(lines);
  assert.deepEqual([m.actions, m.users, m.switches, m.refused.stale, m.returns], [6, 3, 3, 2, 0], 'another user on a page already seen is no return');
  assert.match(nav.text(m), /3 users, changed 3 times/);
  // A correction turn starts new browsers: the agent is told whose they are.
  const again = proxy([{ label: 'employee', storageFile: 's1' }, { label: 'manager', storageFile: 's2' }], { dir: x.dir });
  assert.match((await again.tool('browser_snapshot')).text, /you act as employee again/);
  assert.doesNotMatch((await again.tool('browser_snapshot')).text, /again/);
  await again.end();
  fs.rmSync(x.dir, { recursive: true, force: true });
});

test('the proxy: a later browser that ends answers its call with an error and starts again; one user has no new tool', async () => {
  const x = proxy([{ label: 'a', storageFile: 's1' }, { label: 'b', storageFile: 's2' }], { die: true });
  await x.tool('browser_switch_user', { user: 'b' });
  await x.tool('browser_snapshot');
  const dead = await x.tool('browser_click', { target: 'e1' });
  assert.equal(dead.error, true);
  assert.match(dead.text, /the browser of b closed/);
  assert.match((await x.tool('browser_snapshot')).text, /session s2/);
  assert.match((await x.tool('browser_switch_user', { user: 'a' })).text, /act as a/);
  assert.match((await x.tool('browser_snapshot')).text, /session s1/);
  await x.end();
  fs.rmSync(x.dir, { recursive: true, force: true });
  const one = proxy([]);
  assert.deepEqual((await one.rpc('tools/list', {})).result.tools.map((t) => t.name), ['browser_click']);
  await one.tool('browser_click', { target: 'e1' });
  await one.end();
  assert.equal('user' in nav.read(one.dir)[0], false, 'the log of a run with one user is as before');
  fs.rmSync(one.dir, { recursive: true, force: true });
});

const step = (user, code) => ({ t: 1, ms: 1, kind: 'action', tool: 'browser_click', user, code });
const walk = (url) => [
  step('employee', "await page.getByLabel('Title').fill('Trip ftabc123');"), step('employee', "await page.getByRole('button', { name: 'Send request' }).click();"),
  step('manager', `await page.goto('${url}');`), step('manager', "await page.getByRole('button', { name: 'Approve Trip ftabc123' }).click();"),
  step('employee', `await page.goto('${url}');`), step('guest', `await page.goto('${url}');`),
];
async function sessions(url, dir) {
  const cred = users.parse({ username: 'anna', password: 'Secret-anna-1', userLabel: 'employee', users: [{ label: 'manager', username: 'marek', password: 'Secret-marek-2' }, { label: 'guest' }] }).credentials;
  const pre = require('../lib/ui-preflight');
  const [first, others] = await Promise.all([pre.preflight({ url, credentials: cred, workDir: dir, cacheDir: '', map: false }), pre.preflightOthers({ url, credentials: cred, workDir: dir })]);
  return { first, others, list: [{ label: 'employee', storageFile: first.storageFile }, ...others] };
}

test('the replay follows who acted, with every user signed in by the app, and judges a line by what its own user saw', { skip, timeout: 120000 }, async () => {
  const app = await approvals.start({ bugs: ['silent'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-users-'));
  try {
    const s = await sessions(app.url, dir);
    assert.deepEqual([s.first.signedIn, ...s.others.map((o) => o.signedIn)], [true, true, false], JSON.stringify([s.first.notes, s.others]));
    const { replay, judge } = require('../lib/ui-confirm');
    const r = await replay({ url: app.url, navLines: walk(app.url), storageFile: s.first.storageFile, users: s.list, tag: 'ftabc123' });
    assert.deepEqual([r.ran, r.of, r.stop], [6, 6, '']);
    assert.deepEqual(app.requests.map((q) => [q.by, q.state]), [['anna', 'approved']], 'sent by one, approved by the other');
    const seen = ['Trip ftabc123: approved', 'Trip ftabc123: waiting'];
    const v = judge('[a1] FAIL — employee: shows "Trip ftabc123: waiting"\n[a2] FAIL — guest: shows "Trip ftabc123: approved"\n[a3] FAIL — manager: shows "Trip ftabc123: approved"', seen, r.texts, { who: r.who });
    assert.deepEqual(v.map((x) => x.result), ['reproduced', 'not reproduced', 'reproduced'], 'what the manager saw is no evidence of what a guest sees');
    // The logins of the run are needed: with one user's session it would act as the wrong person.
    const no = await replay({ url: app.url, navLines: walk(app.url), storageFile: s.first.storageFile });
    assert.deepEqual([no.ran, /acted as "employee"/.test(no.stop)], [0, true]);
    // The accessibility check opens each page in the session of the user who was there.
    const lines = [{ user: 'employee', kind: 'action', url: app.url }, { user: 'guest', kind: 'action', url: app.url }];
    const a = await require('../lib/ui-a11y').check({ url: app.url, navLines: lines, storageFile: s.first.storageFile, users: s.list });
    assert.deepEqual(a.pages.map((p) => p.path), ['/ (employee)', '/ (guest)']);
    assert.deepEqual(app.log.slice(-2).sort(), ['- GET /', 'anna GET /'], 'the guest without a session, the employee with one');
  } finally { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('what is kept: the steps name their user, the test writer gets the names and no login', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-users-'));
  const bl = require('../lib/ui-baseline');
  bl.saveSteps(dir, 'r1', walk('http://x.test/'));
  assert.deepEqual(bl.readSteps(dir, 'r1').map((l) => l.user), ['employee', 'employee', 'manager', 'manager', 'employee', 'guest']);
  fs.rmSync(dir, { recursive: true, force: true });
  const ev = (text, input, who = 'main') => ({ type: 'browser', who, text, input: JSON.stringify(input) });
  const flow = ui.buildFlow({ id: 'r1', url: 'http://x.test/', ticket: 't', hasLogin: true, users: ['employee', 'manager'], report: '' }, [
    ev('browser_click · Send', { element: 'Send' }), ev('browser_switch_user · manager', { user: 'manager' }), ev('browser_click · Approve', { element: 'Approve' }),
    ev('browser_click · Next', { element: 'Next' }, 'part p2'),
  ]);
  assert.match(flow, /employee \(E2E_USERNAME, E2E_PASSWORD\); manager \(E2E_USERNAME_2, E2E_PASSWORD_2\)/);
  assert.match(flow, /1\. \[employee\] browser_click · Send/);
  assert.match(flow, /2\. \[manager\] browser_click · Approve/);
  assert.match(flow, /3\. \[employee\] browser_click · Next/, 'a part of a split run starts with the first user again');
  assert.doesNotMatch(flow, /switch_user/);
  assert.deepEqual(Object.keys(require('../lib/ui-run').testEnv({ url: 'http://x.test/' }, TWO, {})).filter((k) => /^E2E/.test(k)), ['E2E_USERNAME', 'E2E_PASSWORD', 'E2E_USERNAME_2', 'E2E_PASSWORD_2']);
});

test('the planner of a long scenario is told who the users are', async () => {
  let input = '';
  await require('../lib/ui-split').run({ goal: 'g', url: 'http://x.test/', users: ['employee', 'manager'], deps: { complete: async (_s, i) => { input = i; return { text: '{}' }; }, status: () => {}, cancelled: () => false } });
  assert.match(input, /USERS .*: employee, manager\. .*stay in one part/);
});

test('the retest of a defect: only the users who act are signed in, each quote is looked for on the page of its own user', { skip, timeout: 120000 }, async () => {
  const D = require('../lib/defects'), access = require('../lib/ui-access');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-users-'));
  const app = await approvals.start({ bugs: ['silent'] });
  const cred = users.parse({ username: 'anna', password: 'Secret-anna-1', userLabel: 'employee', users: [{ label: 'manager', username: 'marek', password: 'Secret-marek-2' }, { label: 'idle', username: 'anna', password: 'wrong' }, { label: 'guest' }] }).credentials;
  try {
    const got = [];
    const s = D.create({ dataDir: dir, sources: { read: () => ({}), jiraRest: () => null, jiraProjectKeys: () => [] }, uiSteps: () => walk(app.url),
      runMeta: () => ({ id: 'r1', url: app.url, users: ['employee', 'manager', 'idle', 'guest'], confirm: { fails: [{ ref: 'a1', result: 'reproduced', evidence: ['Trip ftabc123: waiting'], user: 'employee' }] } }),
      replayUi: async (o) => { const r = await access.replay(o, { dataDir: dir, signedIn: true, signedInUsers: ['employee', 'manager', 'idle'] }); got.push(r); return r; } });
    const c = { id: 'c1', ticket: 'T-1', options: { url: app.url }, stages: { ui: { runId: 'r1' } }, confirm: { items: [{ id: 'ui:a1', layer: 'ui', title: 'Not told', members: [{ ref: 'a1', text: 'x' }], decision: 'defect' }] } };
    const d = s.fromCase(c)[0];
    assert.deepEqual([d.seenBy, d.users.length], [{ 'Trip ftabc123: waiting': 'employee' }, 4]);
    const none = await s.retest(d.id);
    assert.match(none.retests[0].why, /needs the login of each/);
    const r = await s.retest(d.id, { login: cred });
    assert.equal(r.retests[0].result, 'reproduces', r.retests[0].why);
    assert.equal(got[1].ran, 6, got[1].stop);
    assert.equal(app.log.filter((l) => /POST \/login/.test(l)).length, 2, 'the user who does nothing is not signed in');
    // The manager saw "waiting" on the way as well: with the fault repaired that is no sign of it.
    assert.equal(D.judgeUi(['Trip: waiting'], { ran: 2, of: 2, texts: ['Trip: waiting', 'Trip: approved'], who: ['manager', 'employee'] }, { 'Trip: waiting': 'employee' }).result, 'not reproduced');
  } finally { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
