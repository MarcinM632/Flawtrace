// Confirmed defects (lib/defects.js): filed in Jira with steps and evidence, retested after the fix without a model —
// the API calls of the run replayed over HTTP, the UI actions in a fresh browser — and the result commented in Jira.
// Against a local fake of Jira and a local API whose bug can be "fixed" in the middle of the test.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-defects-'));
process.env.QA_DATA_DIR = dir;
process.env.QA_SOURCES_FILE = path.join(dir, 'sources.json');
const D = require('../lib/defects');

const AUTH = 'Basic ' + Buffer.from('qa@example.com:tok').toString('base64');
const jira = { issues: {}, links: [], comments: [], seq: 0 };
let fixed = false; // the bug of the API: a negative quantity is accepted
let jsrv, asrv, jbase, abase;

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok('http://127.0.0.1:' + srv.address().port)));
const send = (r, code, o) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
before(async () => {
  jsrv = http.createServer((q, r) => {
    let b = '';
    q.on('data', (c) => { b += c; });
    q.on('end', () => {
      const u = new URL(q.url, 'http://x');
      if (q.headers.authorization !== AUTH) return send(r, 401, { errorMessages: ['no'] });
      if (q.method === 'POST' && u.pathname === '/rest/api/2/issue') {
        const f = JSON.parse(b).fields;
        const key = `${f.project.key}-${100 + ++jira.seq}`;
        jira.issues[key] = { ...f, status: { name: 'To Do', statusCategory: { key: 'new' } } };
        return send(r, 201, { key });
      }
      if (q.method === 'POST' && u.pathname === '/rest/api/2/issueLink') { jira.links.push(JSON.parse(b)); return send(r, 201, {}); }
      let m;
      if (q.method === 'POST' && (m = u.pathname.match(/^\/rest\/api\/2\/issue\/([\w-]+)\/comment$/))) { jira.comments.push({ key: m[1], body: JSON.parse(b).body }); return send(r, 201, {}); }
      if (u.pathname === '/rest/api/3/search/jql') {
        const keys = (u.searchParams.get('jql').match(/key in \(([^)]*)\)/) || [, ''])[1].split(',');
        return send(r, 200, { issues: keys.filter((k) => jira.issues[k]).map((k) => ({ key: k, fields: { status: jira.issues[k].status } })), isLast: true });
      }
      send(r, 404, {});
    });
  });
  jbase = await listen(jsrv);
  // The API under test: sign in, then an order; a negative quantity must be refused (400) but is accepted (201).
  asrv = http.createServer((q, r) => {
    let b = '';
    q.on('data', (c) => { b += c; });
    q.on('end', () => {
      const u = new URL(q.url, 'http://x');
      if (q.headers['x-api-key'] !== 'k1') return send(r, 401, { error: 'no key' });
      if (q.method === 'POST' && u.pathname === '/login') return send(r, 200, { ok: true, token: 'fresh-' + Date.now() });
      if (q.method === 'POST' && u.pathname === '/orders') {
        const o = JSON.parse(b || '{}');
        if (fixed && o.qty < 1) return send(r, 400, { error: 'qty must be at least 1' });
        return send(r, 201, { id: Math.floor(Math.random() * 1e6), qty: o.qty, sku: o.sku, createdAt: new Date().toISOString() });
      }
      if (q.method === 'GET' && u.pathname === '/version') return send(r, 200, { commit: fixed ? 'abcdef1234567' : '0000000' });
      send(r, 404, {});
    });
  });
  abase = await listen(asrv);
  fs.writeFileSync(process.env.QA_SOURCES_FILE, JSON.stringify({
    jira: { url: jbase, email: 'qa@example.com', token: 'tok', projects: 'APP, OPS' },
    api: { baseUrl: abase, authHeader: 'X-Api-Key', authValue: 'k1' },
  }));
});
after(() => { jsrv.close(); asrv.close(); });

const ENDPOINTS = new Map([
  ['login', { name: 'login', method: 'POST', path: '/login', read: false }],
  ['createOrder', { name: 'createOrder', method: 'POST', path: '/orders', read: false }],
]);
const CALLS = {
  c1: { ref: 'c1', endpoint: 'login', args: { body: { user: 'qa' } }, response: { status: 200, body: { ok: true, token: 'abc' } } },
  c2: { ref: 'c2', endpoint: 'createOrder', args: { body: { sku: 'X', qty: -3 } }, response: { status: 201, body: { id: 7, qty: -3, sku: 'X', createdAt: '2026-12-01' } } },
  c3: { ref: 'c3', endpoint: 'createOrder', args: { body: { sku: 'X', qty: 2 } }, response: { status: 201, body: { id: 8 } } },
};
const apiCase = () => ({
  id: 'case1', ticket: 'APP-7 Orders validate the quantity', options: { url: '' }, stages: { api: { runId: 'run-api' }, ui: {} },
  confirm: { items: [
    { id: 'api:1', layer: 'api', title: 'A negative quantity creates an order', detail: 'POST /orders with qty -3 answers 201', severity: 'major', evidence: [{ ref: 'c2', endpoint: 'createOrder', status: 201 }], decision: 'defect' },
    { id: 'api:2', layer: 'api', title: 'Slow login', evidence: [{ ref: 'c1' }], decision: 'not-defect' },
  ] },
});

function store(extra = {}) {
  return D.create({
    dataDir: dir, sources: require('../lib/sources'), callsOf: () => CALLS, runMeta: () => ({ id: 'run-api' }),
    endpoints: () => ENDPOINTS, appUrl: () => 'http://flawtrace.local', ...extra,
  });
}

test('the steps of an API defect are the calls of the run up to the failing one; a stable answer ignores ids and times', () => {
  assert.deepEqual(D.apiSteps(CALLS, ['c2']).map((s) => s.ref), ['c1', 'c2']);
  assert.deepEqual(D.apiSteps(CALLS, []), []);
  assert.deepEqual(D.apiSteps(null, ['c2']), []);
  assert.deepEqual(D.stable({ id: 1, qty: -3, createdAt: 'x', items: [{ orderId: 2, sku: 'a' }] }), { items: [{ sku: 'a' }], qty: -3 });
});

test('API verdicts: the same faulty answer reproduces, a different one does not, a setup that went otherwise is inconclusive', () => {
  const steps = D.apiSteps(CALLS, ['c2']);
  const r = (a, b) => ({ results: [{ ref: 'c1', ...a }, { ref: 'c2', ...b }], stop: '' });
  assert.equal(D.judgeApi(steps, r({ status: 200 }, { status: 201, body: { id: 99, qty: -3, sku: 'X', createdAt: 'now' } }), ['c2']).result, 'reproduces');
  const no = D.judgeApi(steps, r({ status: 200 }, { status: 400, body: { error: 'qty' } }), ['c2']);
  assert.equal(no.result, 'not reproduced');
  assert.match(no.why, /c2 createOrder now answers HTTP 400 \(the run got HTTP 201\)/);
  const set = D.judgeApi(steps, r({ status: 500 }, { status: 400 }), ['c2']);
  assert.equal(set.result, 'inconclusive');
  assert.match(set.why, /setup went differently.*c1/);
  assert.equal(D.judgeApi(steps, { results: [{ ref: 'c1', status: 200 }], stop: 'x' }, ['c2']).result, 'inconclusive');
});

test('API verdicts: another check of the same endpoint that went differently is no setup; what the evidence hangs on is', () => {
  const EPS = { put: 'PUT /links', auth: 'POST /links/{code}/auth', cart: 'POST /cart' };
  const call = (endpoint, args, status, body = {}) => ({ endpoint, args, response: { status, body } });
  // A run that tries short and long passwords: the short one is accepted (a defect of its own), the long one is an error 500.
  const calls = (first = call(EPS.put, { body: { password: '1234567' } }, 201, { id: 41, code: 'aB3xYz9Qk' })) => ({
    c1: { ref: 'c1', ...first }, c2: { ref: 'c2', ...call(EPS.auth, { path_params: { code: 'aB3xYz9Qk' }, body: { password: '1234567' } }, 200, { ok: true }) },
    c3: { ref: 'c3', ...call(EPS.put, { body: { password: 'x'.repeat(73) } }, 500, { message: 'Internal Server Error' }) },
  });
  const about = 'A password of 73 characters gives HTTP 500; expected: 412';
  const judge = (c, now, refs = ['c3'], say = about) => D.judgeApi(D.apiSteps(c, refs), { results: now.map((status, i) => ({ ref: 'c' + (i + 1), status, body: { message: 'm' } })), stop: '' }, refs, null, null, say);
  assert.equal(judge(calls(), [412, 404, 412]).result, 'not reproduced', 'the short one is refused now, so nobody can sign in with it');
  const still = judge(calls(), [412, 404, 500]); assert.equal(still.result, 'reproduces'); assert.match(still.why, /c3 .* HTTP 500/);
  const other = judge(calls(), [412, 404, 400]); assert.equal(other.result, 'inconclusive', 'not the answer the defect asks for'); assert.match(other.why, /setup went differently.*c1/);
  assert.equal(judge(calls(), [500, 500, 500]).result, 'inconclusive', 'the whole server is down');
  assert.equal(judge(calls(), [401, 401, 412]).result, 'inconclusive', 'an ended key');
  assert.equal(judge(calls(call(EPS.cart, { body: { item: 5 } }, 201, { id: 41, code: 'aB3xYz9Qk' })), [412, 404, 412]).result, 'inconclusive', 'an empty cart may be refused for being empty');
  const uses = { ...calls(), c3: { ref: 'c3', ...call(EPS.put, { body: { copy: 41, password: 'x'.repeat(73) } }, 500) } };
  assert.equal(judge(uses, [412, 404, 412]).result, 'inconclusive', 'the failing call copies the link that was not made');
});

test('UI verdicts: the evidence text again reproduces; gone after a full replay does not; a replay that stopped early says nothing', () => {
  assert.equal(D.judgeUi(['Saved! Welcome anna'], { ran: 4, of: 4, stop: '', texts: ['Sign up\nSaved!  welcome ANNA'] }).result, 'reproduces');
  assert.equal(D.judgeUi(['Saved! Welcome anna'], { ran: 4, of: 4, stop: '', texts: ['Email is required'] }).result, 'not reproduced');
  const i = D.judgeUi(['Saved! Welcome anna'], { ran: 2, of: 4, stop: '"click" failed in the replay', texts: ['x'] });
  assert.equal(i.result, 'inconclusive');
  assert.match(i.why, /2 of 4/);
  // A defect from before the app kept when the page showed what: a name that only stands where the repeat typed it.
  const page = { act: 2, who: '', when: 0, nth: 2, sure: true, text: 'new link add', more: '', url: '', back: [], typed: ['x link'], states: new Map() };
  const typed = D.judgeUi(['x link'], { ran: 2, of: 2, stop: '', pages: [page] }); assert.equal(typed.result, 'inconclusive'); assert.match(typed.why, /only in the field it was typed into/);
  assert.equal(D.judgeUi(['x link'], { ran: 2, of: 2, stop: '', pages: [{ ...page, typed: [], back: ['x link'] }] }).result, 'reproduces', 'the application put it there');
});

test('confirmed API defect: filed in Jira with steps and evidence, retested over HTTP, then retested after the fixing push is deployed', async () => {
  fixed = false;
  const s = store({ envCheck: (x) => require('../lib/env-check').check(x) });
  const added = s.fromCase(apiCase());
  assert.equal(added.length, 1, 'only the result confirmed as a defect');
  assert.equal(s.fromCase(apiCase()).length, 0, 'idempotent per case and result');
  // A confirmed failure of the tester's own draft step has nothing to retest: it is not filed.
  const withStep = apiCase(); withStep.id = 'case-step';
  withStep.confirm.items = [{ id: 'step:x-a-0001', layer: 'step', title: 'A: failed', decision: 'defect' }];
  assert.equal(s.fromCase(withStep).length, 0);
  const d = added[0];
  assert.equal(d.stepCount, 2);
  assert.equal(d.retestable, '');

  const f = await s.file(d.id);
  assert.equal(f.jira.key, 'APP-101', 'in the project of the tested ticket');
  const issue = jira.issues['APP-101'];
  assert.equal(issue.issuetype.name, 'Bug');
  assert.equal(issue.labels[0], 'flawtrace'); assert.match(issue.labels[1], /^flawtrace-d[0-9a-f]{8}$/, 'finds the issue again after a restart');
  assert.match(issue.description, /Tested ticket:\* APP-7/);
  assert.match(issue.description, /# login .* → HTTP 200\n# createOrder \{"sku":"X","qty":-3\} → HTTP 201 \*\(the failing call\)\*/);
  assert.match(issue.description, /c2 answer \(HTTP 201\)/);
  assert.deepEqual(jira.links[0], { type: { name: 'Relates' }, inwardIssue: { key: 'APP-101' }, outwardIssue: { key: 'APP-7' } });
  assert.equal((await s.file(d.id)).jira.key, 'APP-101', 'filed once');

  let r = await s.retest(d.id);
  assert.equal(r.state, 'reproduces', JSON.stringify(r.retests[0]));
  assert.match(jira.comments.at(-1).body, /STILL REPRODUCES/);

  // The fix is pushed; until it is deployed the retest waits, then it runs on its own.
  assert.deepEqual(s.onPush({ after: 'abcdef1234567890', commits: [{ message: 'APP-1010 unrelated' }] }), [], 'a key is matched whole');
  assert.deepEqual(s.onPush({ after: 'abcdef1234567890', commits: [{ message: 'Validate qty (APP-101)' }] }), [d.id]);
  await s.tick();
  assert.match(s.get(d.id).pending.note, /waiting for the deploy of abcdef1/);
  fixed = true;
  s.get(d.id); // nothing ran yet
  const raw = s.all().find((x) => x.id === d.id); raw.pending.nextAt = 0;
  await s.tick();
  r = s.get(d.id);
  assert.equal(r.state, 'fixed');
  assert.equal(r.retests[0].result, 'not reproduced');
  assert.match(r.retests[0].reason, /push abcdef1 names it/);
  assert.match(jira.comments.at(-1).body, /NO LONGER REPRODUCES[\s\S]*now answers HTTP 400/);

  // Kept on disk: a restart knows the defect, its issue and its retests.
  const again = store().get(d.id);
  assert.equal(again.jira.key, 'APP-101');
  assert.equal(again.retests.length, 2);
});

test('a Jira issue moved to a done status is retested by the poll; a read-only environment does not replay writing calls', async () => {
  fixed = false;
  process.env.QA_DEFECT_POLL_MIN = '0';
  const s = store();
  const c = apiCase(); c.id = 'case2';
  const d = s.fromCase(c)[0];
  const key = (await s.file(d.id)).jira.key;
  await s.tick();
  assert.equal(s.get(d.id).retests.length, 0, 'still To Do: nothing to retest');
  jira.issues[key].status = { name: 'Ready for QA', statusCategory: { key: 'indeterminate' } };
  await s.tick(); // the poll sees the move and queues the retest
  await s.tick();
  const r = s.get(d.id);
  assert.equal(r.retests[0].reason, 'Jira status Ready for QA');
  assert.equal(r.retests[0].result, 'reproduces', 'the bug is not fixed, whatever the status says');
  assert.match(jira.comments.at(-1).body, new RegExp(`^Flawtrace retest \\(Jira status Ready for QA\\)`));

  const ro = await D.replayApi(D.apiSteps(CALLS, ['c2']), { endpoints: ENDPOINTS, baseUrl: abase, readOnly: true });
  assert.match(ro.stop, /c1 writes \(POST\).*read only/);
  delete process.env.QA_DEFECT_POLL_MIN;
});

test('what cannot be retested says why; without Jira the filing is refused with the reason', async () => {
  const s = store({ callsOf: () => null, runMeta: () => ({ id: 'run-ui', confirm: { fails: [] } }), uiSteps: () => null });
  const c = apiCase(); c.id = 'case3';
  c.confirm.items.push({ id: 'ui:a1', layer: 'ui', title: 'Wrong total', text: 'expected "10", the page showed "Total: 12"', decision: 'defect' });
  const [a, u] = s.fromCase(c);
  assert.match(a.retestable, /no call log/);
  assert.match(u.retestable, /browser actions of the run were not kept/);
  assert.deepEqual(s.all().find((x) => x.id === u.id).evidence, [], 'a quote of the result may be the expected text: never evidence');
  await assert.rejects(s.retest(a.id), /cannot be retested without a model/);
  const noJira = store({ sources: { ...require('../lib/sources'), jiraRest: () => false } });
  await assert.rejects(noJira.file(a.id), /Jira is not connected/);
});

test('the Full tests confirmation hands the confirmed defects over, with the login of the case kept in memory only', () => {
  const got = [];
  const p = require('../lib/pipeline');
  assert.equal(typeof p.create, 'function');
  // The hook is called from act('confirm'); its errors never fail the confirmation.
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'pipeline.js'), 'utf8');
  assert.match(src, /deps\.onConfirmed\(c, creds\.get\(c\.id\) \|\| null\)/);
  const s = store();
  const c = apiCase(); c.id = 'case4';
  got.push(...s.fromCase(c, { username: 'anna', password: 'secret' }));
  assert.equal(got[0].hasLogin, true);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'defects.json'), 'utf8'), /secret/, 'the password is never written');
});

let pw = null;
try { pw = require('../lib/pentest-browser').loadPlaywright(); } catch (_) { /* none */ }

test('a real UI retest: the recorded actions replayed in a fresh browser show the faulty "Saved!" again', { skip: pw ? false : 'Playwright is not installed', timeout: 120000 }, async () => {
  const app = await require('../bench/web-app').start({ bugs: true });
  const base = app.url || `http://127.0.0.1:${app.port}`;
  try {
    const navLines = [
      { kind: 'action', tool: 'browser_navigate', code: `await page.goto('${base}/signup');` },
      { kind: 'action', tool: 'browser_type', code: "await page.getByRole('textbox', { name: 'Username' }).fill('anna_k');" },
      { kind: 'action', tool: 'browser_type', code: "await page.getByRole('spinbutton', { name: 'Age' }).fill('30');" },
      { kind: 'action', tool: 'browser_click', code: "await page.getByRole('button', { name: 'Create account' }).click();" },
    ];
    const s = store({ runMeta: () => ({ id: 'run-ui', url: base + '/signup', confirm: { fails: [{ ref: 's4', result: 'reproduced', evidence: ['Saved! Welcome anna_k'] }] } }), uiSteps: () => navLines, replayUi: (o) => require('../lib/ui-confirm').replay(o) });
    const c = { id: 'case5', ticket: 'APP-8 Sign-up needs an email', options: { url: base + '/signup' }, stages: { api: {}, ui: { runId: 'run-ui' } },
      confirm: { items: [{ id: 'ui:s4', layer: 'ui', title: 'Sign-up without an email succeeds', text: '[s4] FAIL — the page shows "Saved! Welcome anna_k"', members: [{ ref: 's4', text: 'FAIL — the page shows "Saved! Welcome anna_k"' }], decision: 'defect' }] } };
    const d = s.fromCase(c)[0];
    assert.equal(d.retestable, '');
    const r = await s.retest(d.id);
    assert.equal(r.retests[0].result, 'reproduces', r.retests[0].why);
    assert.match(r.retests[0].why, /Saved! Welcome anna_k/);
  } finally { await app.close(); }
});

test('a defect goes to Linear as an issue once, with its steps; without the settings it says where to set them up', async () => {
  const sent = [];
  const fetchImpl = async (url, o) => {
    const b = JSON.parse(o.body); sent.push(b);
    if (/teams\(filter/.test(b.query)) return new Response(JSON.stringify({ data: { teams: { nodes: [{ id: 't1', name: 'Eng', key: 'ENG' }] } } }));
    return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { id: 'i', identifier: 'ENG-7', url: 'https://linear.app/a/issue/ENG-7' } } } }));
  };
  const lin = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-def-lin-'));
  const s = D.create({ dataDir: lin, sources: require('../lib/sources'), callsOf: () => CALLS, runMeta: () => ({ id: 'run-api' }), endpoints: () => ENDPOINTS, appUrl: () => 'http://flawtrace.local', linear: () => ({ teamKey: 'ENG', apiKey: 'k' }), fetchImpl });
  const d = s.fromCase(apiCase())[0];
  const v = await s.fileLinear(d.id);
  assert.deepEqual({ id: v.linear.id, url: v.linear.url }, { id: 'ENG-7', url: 'https://linear.app/a/issue/ENG-7' });
  assert.match(sent[1].variables.input.description, /Steps|POST|GET/);
  await s.fileLinear(d.id); assert.equal(sent.length, 2, 'filed once');
  const none = D.create({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qa-def-lin2-')), sources: require('../lib/sources'), callsOf: () => CALLS, runMeta: () => ({ id: 'run-api' }), endpoints: () => ENDPOINTS });
  const d2 = none.fromCase(apiCase())[0];
  await assert.rejects(none.fileLinear(d2.id), /Linear is not set up/);
});

test('retest of one test: its open defects are queued for the replay; nothing twice; a test without defects says so', () => {
  const s = store({ runMeta: () => ({ id: 'run-ui', confirm: { fails: [] } }), uiSteps: () => null });
  const c = apiCase(); c.id = 'case6';
  c.confirm.items.push({ id: 'ui:a1', layer: 'ui', title: 'Wrong total', text: 'x', decision: 'defect' });
  s.fromCase(c);
  const r = s.retestCase('case6');
  assert.deepEqual(r, { queued: 1, left: 1 }, 'the UI defect has no recorded actions to replay');
  assert.match(s.list({ caseId: 'case6' }).find((d) => d.layer === 'api').pending.reason, /this test/);
  assert.throws(() => s.retestCase('case6'), /Nothing to retest/);
  assert.throws(() => s.retestCase('no-such-case'), /no confirmed defects/);
});

test('a confirmed UI defect keeps copies of its failure screenshots; only those names are served', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'dshot-'));
  fs.writeFileSync(path.join(src, 'fail-1.jpeg'), 'JPEG');
  const s = store({ callsOf: () => null, runMeta: () => ({ id: 'run-ui', confirm: { fails: [] } }), uiSteps: () => null, shotFile: (runId, n) => (n === 'fail-1.jpeg' ? path.join(src, n) : null) });
  const c = apiCase(); c.id = 'case-shots';
  c.confirm.items = [{ id: 'ui:s2', layer: 'ui', title: 'Save shows nothing', runId: 'run-ui', shots: ['fail-1.jpeg', 'fail-2.jpeg', '../x.jpeg'], decision: 'defect' }];
  const [d] = s.fromCase(c);
  assert.deepEqual(d.shots, ['fail-1.jpeg'], 'a file the run did not keep is left out');
  fs.rmSync(src, { recursive: true, force: true }); // the replay prune took the run's copy
  assert.ok(s.shotPath(d.id, 'fail-1.jpeg'), 'the defect still has it');
  assert.equal(s.shotPath(d.id, 'fail-2.jpeg'), '');
  assert.equal(s.shotPath(d.id, '../defects.json'), '');
});

test('without a person: the same defect of another test is not filed again, Jira that refuses or loses its answer gets one issue, a person can take it back', async () => {
  fixed = false;
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-defects-alone-')); let t = 1e12, mode = 'refuse'; const made = [], said = [], stuck = [];
  const sources = { ...require('../lib/sources'), read: () => ({ jira: { url: jbase }, api: { baseUrl: abase, authHeader: 'X-Api-Key', authValue: 'k1' } }), jiraRest: () => true, jiraProjectKeys: () => ['APP'], jiraStatuses: async () => ({}),
    jiraCreateBug: async (b) => { if (mode === 'refuse') throw new Error('HTTP 503'); made.push(b); if (mode === 'lose') throw new Error('socket hang up'); return { key: 'APP-9', url: 'x', linked: false }; },
    jiraSearch: async (q) => ({ issues: made.filter((b) => b.labels.some((l) => q.includes(`"${l}"`))).map(() => ({ key: 'APP-9' })) }), jiraComment: async (k, b) => { said.push([k, b]); } };
  const mk = () => store({ dataDir: own, sources, now: () => t, fileTo: () => 'jira', onStuck: (d) => stuck.push(d.id) });
  const alone = (id) => { const c = apiCase(); c.id = id; c.autopilot = { mode: 'on' }; c.confirm.items[0].auto = 'confirmed'; return c; };
  let s = mk(); const d = s.fromCase(alone('a1'))[0]; const get = () => s.list().find((x) => x.id === d.id);
  await s.tick(); assert.equal(made.length, 0); assert.equal(get().filing.tries, 1);
  await s.tick(); assert.equal(get().filing.tries, 1, 'not before its time');
  mode = 'lose'; t += 61000; await s.tick(); assert.equal(made.length, 1); assert.ok(!get().jira);
  mode = 'ok'; s = mk(); t += 6 * 60000; await s.tick(); assert.equal(get().jira.key, 'APP-9'); assert.equal(made.length, 1, 'the label finds the issue that was made');
  const second = s.fromCase(alone('a2'))[0]; assert.equal(second.sameAs, d.id); await s.tick(); assert.equal(made.length, 1, 'known already');
  const c = alone('a1'); s.overrule(c, c.confirm.items[0]); assert.equal(get().state, 'rejected'); assert.match(said[0][1], /not a defect/);
  // Tracker down for good: a person is told, once.
  mode = 'refuse'; const own2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-defects-stuck-')); const x = store({ dataDir: own2, sources, now: () => t, fileTo: () => 'jira', onStuck: (y) => stuck.push(y.id) }); x.fromCase(alone('b1'));
  for (let i = 0; i < 8; i++) { await x.tick(); t += 2 * 3600000; } assert.equal(stuck.length, 1); assert.match(x.list()[0].fileError, /503/);
});

test('the app repeats an API failure before it settles it, and writes down each call it made', async () => {
  fixed = false; const s = store(), c = apiCase(); c.id = 'chk1';
  const r = await s.check(c, c.confirm.items[0]); assert.equal(r.result, 'reproduces', r.why);
  const read = (id) => fs.readFileSync(s.repeatLog(id), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), log = read('chk1').filter((x) => !x.sending); assert.deepEqual(log.map((x) => [x.endpoint, x.response.status, x.response.url]), [['login', 200, '/login'], ['createOrder', 201, '/orders']]);
  // Before the application gets it: an app that is killed between the two would not know of the order it made.
  const seen = []; const slow = store({ fetchImpl: async (u, o) => { seen.push([new URL(u).pathname, read('chk2').pop()]); await fetch(u, o); throw new DOMException('no answer', 'TimeoutError'); } }); c.id = 'chk2';
  assert.equal((await slow.check(c, c.confirm.items[0])).result, 'inconclusive'); assert.deepEqual(seen.map(([p, x]) => [p, x.ref, x.sending]), [['/login', 'c1', true]]); assert.deepEqual(read('chk2').map((x) => !!x.sending), [true], 'it stays open: there may be a record'); c.id = 'chk1';
  fixed = true; assert.equal((await s.check(c, c.confirm.items[0])).result, 'not reproduced'); fixed = false;
  assert.ok(!s.list().some((x) => x.caseId === 'chk1'), 'looking is not recording');
});
