// Results to test management and trackers: JUnit, Xray, TestRail, Azure Boards, and team chat formats.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tm = require('../lib/test-management');

const RUN = { id: 'r1', startedAt: 1765360000000, results: { 'tests/orders/test_list.py::test_C101_lists': 'passed', 'tests/test_pay.py::test_charge[C102]': 'failed', 'tests/test_pay.py::test_refund': 'error', 'tests/test_x.py::test_skip': 'skipped', 'tests/test_x.py::test_flaky_C103': 'flaky' }, messages: { 'tests/test_pay.py::test_charge[C102]': 'assert 90 == 100\n\ntrace <here> & more' } };

test('a suite run as JUnit XML: counts, outcomes and escaped messages', () => {
  const cases = tm.casesFromSuiteRun(RUN);
  assert.deepEqual(cases[0], { id: 'tests/orders/test_list.py::test_C101_lists', classname: 'tests.orders.test_list', name: 'test_C101_lists', outcome: 'passed', message: '', text: '' });
  const x = tm.junit({ name: 'Run', timestamp: RUN.startedAt, cases });
  assert.match(x, /<testsuite name="Run" tests="5" failures="1" errors="1" skipped="1"/);
  assert.match(x, /<failure message="assert 90 == 100">assert 90 == 100\n\ntrace &lt;here&gt; &amp; more<\/failure>/);
  assert.match(x, /<error message="error">/); assert.match(x, /<skipped\/>/); assert.match(x, /<system-out>Flaky:/);
  assert.match(x, /timestamp="2025-12-10T/);
});

test('settings: secrets are sealed and never shown, fields are checked', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-tm-'));
  const st = tm.store(dir);
  let v = st.save('testrail', { url: 'https://acme.testrail.io/', user: 'qa@acme.test', apiKey: 'k-123', projectId: '12', suiteId: 'S4' });
  assert.equal(v.testrail.ready, true); assert.equal(v.testrail.apiKeySet, true); assert.equal(v.testrail.url, 'https://acme.testrail.io'); assert.equal(v.testrail.suiteId, '4');
  assert.ok(!JSON.stringify(v).includes('k-123'), 'the key is not sent back');
  assert.equal(st.get('testrail').apiKey, 'k-123');
  st.save('testrail', { user: 'other@acme.test' }); assert.equal(st.get('testrail').apiKey, 'k-123', 'an empty secret keeps the stored one');
  assert.throws(() => st.save('testrail', { projectId: 'P12' }), /project id is a number/);
  assert.throws(() => st.save('xray', { projectKey: 'shop' }), /project key/);
  assert.throws(() => st.save('testrail', { url: 'https://u:p@x.io' }), /without a user name/);
  v = st.save('testrail', { clear: true }); assert.equal(v.testrail.ready, false);
});

function fakeFetch(answers) {
  const calls = [];
  const f = async (url, o = {}) => { calls.push({ url, ...o }); const a = answers.find((x) => url.includes(x.match)); if (!a) return { ok: false, status: 404, text: async () => 'nope' }; return { ok: a.status ? a.status < 400 : true, status: a.status || 200, text: async () => (typeof a.body === 'string' ? a.body : JSON.stringify(a.body)) }; };
  return { f, calls };
}

test('Xray Cloud: sign in, then the JUnit file as a Test Execution in the project and plan', async () => {
  const { f, calls } = fakeFetch([{ match: '/authenticate', body: '"tok-1"' }, { match: '/import/execution/junit', body: { id: '1', key: 'SHOP-77' } }]);
  const r = await tm.xrayImport({ mode: 'cloud', clientId: 'id', clientSecret: 'sec', projectKey: 'SHOP', testPlanKey: 'SHOP-1', baseUrl: 'https://acme.atlassian.net' }, '<xml/>', { fetchImpl: f });
  assert.deepEqual(r, { key: 'SHOP-77', url: 'https://acme.atlassian.net/browse/SHOP-77' });
  assert.equal(JSON.parse(calls[0].body).client_secret, 'sec');
  assert.equal(calls[1].url, 'https://xray.cloud.getxray.app/api/v2/import/execution/junit?projectKey=SHOP&testPlanKey=SHOP-1');
  assert.equal(calls[1].headers.authorization, 'Bearer tok-1'); assert.equal(calls[1].body, '<xml/>');
  const srv = fakeFetch([{ match: '/rest/raven/1.0/import/execution/junit', body: { testExecIssue: { key: 'QA-9' } } }]);
  const r2 = await tm.xrayImport({ mode: 'server', baseUrl: 'https://jira.acme.test', token: 'pat', projectKey: 'QA' }, '<xml/>', { fetchImpl: srv.f });
  assert.deepEqual(r2, { key: 'QA-9', url: 'https://jira.acme.test/browse/QA-9' });
  assert.ok(srv.calls[0].body instanceof FormData);
  const bad = fakeFetch([{ match: '/authenticate', status: 401, body: 'no' }]);
  await assert.rejects(tm.xrayImport({ mode: 'cloud', clientId: 'a', clientSecret: 'b', projectKey: 'SHOP' }, '<x/>', { fetchImpl: bad.f }), /Xray sign-in: HTTP 401/);
});

test('TestRail: a run with the results of tests that name their case; others are listed', async () => {
  assert.deepEqual(tm.caseIdsOf('test_C12_login[C13]'), [12, 13]); assert.deepEqual(tm.caseIdsOf('test_cart_C'), []); assert.deepEqual(tm.caseIdsOf('ABC123'), []);
  const { f, calls } = fakeFetch([{ match: 'add_run/12', body: { id: 55 } }, { match: 'add_results_for_cases/55', body: [] }]);
  const r = await tm.testrailPush({ url: 'https://acme.testrail.io', user: 'u', apiKey: 'k', projectId: '12', suiteId: '4' }, tm.casesFromSuiteRun(RUN), { name: 'Run', fetchImpl: f });
  assert.equal(r.runId, 55); assert.equal(r.sent, 3); assert.deepEqual(r.unmapped, ['tests/test_pay.py::test_refund', 'tests/test_x.py::test_skip']);
  const run = JSON.parse(calls[0].body); assert.deepEqual(run.case_ids, [101, 102, 103]); assert.equal(run.suite_id, 4);
  const res = JSON.parse(calls[1].body).results; assert.deepEqual(res.map((x) => [x.case_id, x.status_id]), [[101, 1], [102, 5], [103, 1]]);
  assert.equal(calls[0].headers.authorization, 'Basic ' + Buffer.from('u:k').toString('base64'));
  await assert.rejects(tm.testrailPush({ url: 'https://a.io', user: 'u', apiKey: 'k', projectId: '1' }, [{ id: 'tests/a.py::t', outcome: 'passed' }], { fetchImpl: f }), /No test names its TestRail case/);
});

test('Azure Boards: a Bug with title, steps, severity and tags', async () => {
  const { f, calls } = fakeFetch([{ match: '/_apis/wit/workitems/$Bug', body: { id: 812, _links: { html: { href: 'https://dev.azure.com/acme/Shop/_workitems/edit/812' } } } }]);
  const r = await tm.azureBug({ org: 'acme', project: 'Shop', pat: 'p' }, { title: 'Total wrong', steps: 'POST /orders\n<b>500</b>', severity: 'critical' }, { fetchImpl: f });
  assert.deepEqual(r, { id: 812, url: 'https://dev.azure.com/acme/Shop/_workitems/edit/812' });
  assert.equal(calls[0].headers['content-type'], 'application/json-patch+json');
  const ops = JSON.parse(calls[0].body);
  assert.equal(ops.find((o) => o.path === '/fields/Microsoft.VSTS.TCM.ReproSteps').value, 'POST /orders<br>&lt;b&gt;500&lt;/b&gt;');
  assert.equal(ops.find((o) => o.path === '/fields/Microsoft.VSTS.Common.Severity').value, '1 - Critical');
  await assert.rejects(tm.azureBug({ org: 'acme' }, { title: 'x' }), /not set up/);
});

test('team chat: Slack blocks, a Teams Adaptive Card, Discord, and plain JSON for anything else', () => {
  const { chatBody } = require('../lib/push-checks');
  const m = { text: 'Flawtrace: FAILED\nx', head: 'FAILED', title: 'Flawtrace: FAILED - a @ main', lines: ['"fix" by dev', '  failed: t1', 'https://ft/#cicd'], verdict: 'fail', link: 'https://ft/#cicd' };
  const sl = chatBody('https://hooks.slack.com/services/T/B/X', m);
  assert.equal(sl.blocks[0].text.text, '*Flawtrace: FAILED - a @ main*'); assert.equal(sl.blocks[2].elements[0].url, 'https://ft/#cicd');
  const te = chatBody('https://prod-01.westeurope.logic.azure.com/workflows/x', m);
  assert.equal(te.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  assert.equal(te.attachments[0].content.body[0].color, 'Attention'); assert.equal(te.attachments[0].content.actions[0].url, 'https://ft/#cicd');
  assert.ok(chatBody('https://acme.webhook.office.com/webhookb2/x', m).attachments);
  assert.deepEqual(chatBody('https://discord.com/api/webhooks/1/x', m), { content: m.text });
  assert.equal(chatBody('https://chat.example/hook', m).verdict, 'fail');
});

test('Zephyr Scale: a run becomes a test cycle, the token goes as Bearer, the file and the cycle as two parts', async () => {
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, o }); return new Response(JSON.stringify({ testCycle: { id: 9, key: 'SHOP-R12', url: 'https://acme.atlassian.net/cycle/SHOP-R12' } }), { status: 200 }); };
  const c = { projectKey: 'SHOP', token: 'z-tok' };
  const r = await tm.zephyrImport(c, '<testsuite/>', { name: 'Nightly', fetchImpl });
  assert.deepEqual(r, { key: 'SHOP-R12', url: 'https://acme.atlassian.net/cycle/SHOP-R12' });
  assert.equal(calls[0].url, `${tm.ZEPHYR_API}/automations/executions/junit?projectKey=SHOP&autoCreateTestCases=true`);
  assert.equal(calls[0].o.headers.authorization, 'Bearer z-tok');
  const form = calls[0].o.body;
  assert.equal(await form.get('file').text(), '<testsuite/>');
  assert.equal(JSON.parse(await form.get('testCycle').text()).name, 'Nightly');
  await assert.rejects(tm.zephyrImport({ projectKey: 'SHOP' }, '<x/>', { fetchImpl }), /not set up/);
  const bad = async () => new Response('{"message":"Invalid token"}', { status: 401 });
  await assert.rejects(tm.zephyrImport(c, '<x/>', { fetchImpl: bad }), (e) => e.code === 401 && /Zephyr Scale: HTTP 401/.test(e.message));
});

test('Linear: the team is found by its key, labels by name, the priority comes from the severity', async () => {
  const calls = [];
  const fetchImpl = async (url, o) => {
    const b = JSON.parse(o.body); calls.push({ url, auth: o.headers.authorization, b });
    if (/teams\(filter/.test(b.query)) return new Response(JSON.stringify({ data: { teams: { nodes: b.variables.key === 'ENG' ? [{ id: 't1', name: 'Engineering', key: 'ENG' }] : [] } } }));
    if (/labels/.test(b.query)) return new Response(JSON.stringify({ data: { team: { labels: { nodes: [{ id: 'l1', name: 'Bug' }, { id: 'l2', name: 'Frontend' }] } } } }));
    return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { id: 'i1', identifier: 'ENG-42', url: 'https://linear.app/acme/issue/ENG-42' } } } }));
  };
  const c = { teamKey: 'ENG', apiKey: 'lin_api_x', labels: 'bug, QA' };
  const r = await tm.linearIssue(c, { title: 'Total is the whole catalogue', steps: 'GET /api/products?q=mug', severity: 'critical' }, { fetchImpl });
  assert.deepEqual(r, { id: 'ENG-42', url: 'https://linear.app/acme/issue/ENG-42' });
  assert.equal(calls[0].url, tm.LINEAR_API); assert.equal(calls[0].auth, 'lin_api_x', 'a personal key goes as it is, without Bearer');
  const input = calls[2].b.variables.input;
  assert.deepEqual(input, { teamId: 't1', title: 'Total is the whole catalogue', description: 'GET /api/products?q=mug', priority: 1, labelIds: ['l1'] }, 'only labels that exist (QA does not)');
  await assert.rejects(tm.linearIssue({ ...c, teamKey: 'OPS' }, { title: 'x' }, { fetchImpl }), /no team with the key OPS/);
  const errs = async () => new Response(JSON.stringify({ errors: [{ message: 'Authentication required' }] }));
  await assert.rejects(tm.check('linear', c, { fetchImpl: errs }), /Linear: Authentication required/);
  assert.match((await tm.check('linear', c, { fetchImpl })).note, /Engineering/);
});

test('settings for Zephyr and Linear: keys are checked, the secrets sealed', () => {
  const st = tm.store(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-tm2-')));
  assert.throws(() => st.save('zephyr', { projectKey: 'shop' }), /project key/);
  assert.equal(st.save('linear', { teamKey: 'eng', apiKey: 'lin_api_secret' }).linear.ready, true);
  assert.equal(st.get('linear').teamKey, 'ENG');
  assert.ok(!JSON.stringify(st.view()).includes('lin_api_secret'));
  assert.throws(() => st.save('linear', { teamKey: 'ENG-1' }), /team key/);
});
