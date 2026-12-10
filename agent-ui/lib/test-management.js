// @ts-check
// Results to the team's test management and tracker: JUnit XML (imported by Xray, TestRail, Zephyr, Azure Test Plans
// and most CI servers), a direct import into Xray (Cloud or Server/Data Center) and TestRail, and a Bug in Azure Boards.
// Settings live in <data>/integrations.json; secrets in it are sealed (lib/secrets.js) and never sent back to the page.
const fs = require('fs');
const path = require('path');
const secrets = require('./secrets');

const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const xmlEsc = (s) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const htmlEsc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ---------------------------------------------- JUnit ---------------------------------------------- */

/** cases: [{classname, name, time?, outcome: passed|failed|error|skipped|flaky, message?, text?}] */
function junit({ name = 'Flawtrace', timestamp = null, cases = [] }) {
  const n = (o) => cases.filter((c) => c.outcome === o).length;
  const time = cases.reduce((a, c) => a + (Number(c.time) || 0), 0);
  const tc = cases.map((c) => {
    const open = `    <testcase classname="${xmlEsc(c.classname)}" name="${xmlEsc(c.name)}" time="${(Number(c.time) || 0).toFixed(3)}"`;
    if (c.outcome === 'failed') return `${open}>\n      <failure message="${xmlEsc(clip(c.message || 'failed', 500))}">${xmlEsc(c.text || c.message || '')}</failure>\n    </testcase>`;
    if (c.outcome === 'error') return `${open}>\n      <error message="${xmlEsc(clip(c.message || 'error', 500))}">${xmlEsc(c.text || c.message || '')}</error>\n    </testcase>`;
    if (c.outcome === 'skipped') return `${open}>\n      <skipped/>\n    </testcase>`;
    if (c.outcome === 'flaky') return `${open}>\n      <system-out>${xmlEsc('Flaky: failed, then passed when run again alone. ' + (c.message || ''))}</system-out>\n    </testcase>`;
    return `${open}/>`;
  }).join('\n');
  const ts = timestamp ? ` timestamp="${new Date(timestamp).toISOString().slice(0, 19)}"` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="${xmlEsc(name)}" tests="${cases.length}" failures="${n('failed')}" errors="${n('error')}" skipped="${n('skipped')}" time="${time.toFixed(3)}">\n  <testsuite name="${xmlEsc(name)}" tests="${cases.length}" failures="${n('failed')}" errors="${n('error')}" skipped="${n('skipped')}" time="${time.toFixed(3)}"${ts}>\n${tc}\n  </testsuite>\n</testsuites>\n`;
}

/** A run of the saved API suite (suite.runs[i]) as JUnit cases: tests/orders/test_x.py::test_a -> tests.orders.test_x / test_a. */
function casesFromSuiteRun(run) {
  return Object.entries((run && run.results) || {}).filter(([, o]) => ['passed', 'failed', 'error', 'skipped', 'flaky'].includes(o)).map(([id, outcome]) => {
    const [file, ...rest] = id.split('::');
    const msg = String(((run.messages || {})[id]) || '');
    return { id, classname: file.replace(/\.py$/, '').split('/').join('.'), name: rest.join('::') || file, outcome, message: msg.split('\n')[0], text: msg };
  });
}

/* ---------------------------------------------- settings ---------------------------------------------- */

const SECRET = { xray: ['clientSecret', 'token'], testrail: ['apiKey'], azure: ['pat'], zephyr: ['token'], linear: ['apiKey'] };
const PLAIN = { xray: ['mode', 'clientId', 'baseUrl', 'projectKey', 'testPlanKey'], testrail: ['url', 'user', 'projectId', 'suiteId'], azure: ['org', 'project', 'areaPath'], zephyr: ['projectKey', 'baseUrl'], linear: ['teamKey', 'labels'] };

function store(dataDir) {
  const file = path.join(dataDir, 'integrations.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { return {}; } };
  const write = (v) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(v, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); };
  /** The settings with secrets opened, for the calls. */
  const get = (kind) => { const c = { ...(read()[kind] || {}) }; for (const k of SECRET[kind] || []) if (c[k]) c[k] = secrets.open(c[k]); return c; };
  /** What the page may see: plain fields, and only whether each secret is set. */
  const view = () => {
    const all = read(), out = {};
    for (const kind of Object.keys(PLAIN)) {
      const c = all[kind] || {};
      out[kind] = { ...Object.fromEntries(PLAIN[kind].map((k) => [k, c[k] || ''])), ...Object.fromEntries((SECRET[kind] || []).map((k) => [k + 'Set', !!c[k]])), ready: ready(kind, c) };
    }
    return out;
  };
  /** Saves one integration. A secret left empty keeps the stored one; `clear: true` removes the integration. */
  const save = (kind, b = {}) => {
    if (!PLAIN[kind]) throw Object.assign(new Error('Unknown integration'), { code: 400 });
    const all = read();
    if (b.clear) { delete all[kind]; write(all); return view(); }
    const c = { ...(all[kind] || {}) };
    for (const k of PLAIN[kind]) if (b[k] !== undefined) c[k] = String(b[k] || '').trim().slice(0, 300);
    for (const k of SECRET[kind]) if (b[k]) c[k] = secrets.seal(String(b[k]).trim().slice(0, 2000));
    for (const k of ['baseUrl', 'url']) if (c[k]) {
      let u; try { u = new URL(c[k]); } catch (_) { throw Object.assign(new Error(`${k === 'url' ? 'The TestRail address' : 'The Jira address'} is not a valid URL.`), { code: 400 }); }
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw Object.assign(new Error('Use an http(s) address without a user name or password in it.'), { code: 400 });
      c[k] = u.href.replace(/\/+$/, '');
    }
    if (kind === 'xray' && !['cloud', 'server'].includes(c.mode)) c.mode = 'cloud';
    if (kind === 'testrail' && c.projectId && !/^\d+$/.test(c.projectId)) throw Object.assign(new Error('The TestRail project id is a number (the P in P12 is not part of it).'), { code: 400 });
    if (kind === 'testrail' && c.suiteId && !/^\d+$/.test(String(c.suiteId).replace(/^S/i, ''))) throw Object.assign(new Error('The TestRail suite id is a number.'), { code: 400 });
    if (kind === 'testrail' && c.suiteId) c.suiteId = String(c.suiteId).replace(/^S/i, '');
    if (kind === 'zephyr' && c.projectKey && !/^[A-Z][A-Z0-9_]{0,29}$/.test(c.projectKey)) throw Object.assign(new Error('The Jira project key is letters and digits, like SHOP.'), { code: 400 });
    if (kind === 'linear' && c.teamKey) c.teamKey = c.teamKey.toUpperCase();
    if (kind === 'linear' && c.teamKey && !/^[A-Z0-9]{1,10}$/.test(c.teamKey)) throw Object.assign(new Error('The Linear team key is the short prefix of its issues, like ENG in ENG-123.'), { code: 400 });
    if (kind === 'xray' && c.projectKey && !/^[A-Z][A-Z0-9_]{0,29}$/.test(c.projectKey)) throw Object.assign(new Error('The Jira project key is letters and digits, like SHOP.'), { code: 400 });
    all[kind] = c; write(all); return view();
  };
  return { get, view, save };
}

function ready(kind, c) {
  if (kind === 'xray') return !!(c.projectKey && (c.mode === 'server' ? c.baseUrl && c.token : c.clientId && c.clientSecret));
  if (kind === 'testrail') return !!(c.url && c.user && c.apiKey && c.projectId);
  if (kind === 'azure') return !!(c.org && c.project && c.pat);
  if (kind === 'zephyr') return !!(c.projectKey && c.token);
  if (kind === 'linear') return !!(c.teamKey && c.apiKey);
  return false;
}

/* ---------------------------------------------- calls ---------------------------------------------- */

const XRAY_CLOUD = 'https://xray.cloud.getxray.app';
async function readOk(r, what) {
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error(`${what}: HTTP ${r.status} ${clip(text.replace(/\s+/g, ' '), 200)}`), { code: r.status === 401 || r.status === 403 ? 401 : 502 });
  try { return JSON.parse(text); } catch (_) { return text; }
}

async function xrayToken(c, fetchImpl) {
  const r = await fetchImpl(`${XRAY_CLOUD}/api/v2/authenticate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: c.clientId, client_secret: c.clientSecret }), signal: AbortSignal.timeout(20000) });
  const t = await readOk(r, 'Xray sign-in');
  return String(t).replace(/^"|"$/g, '');
}

/** JUnit into Xray: a new Test Execution in the project (and the test plan, if set). Returns { key, url }. */
async function xrayImport(c, xml, { fetchImpl = fetch } = {}) {
  if (!ready('xray', c)) throw Object.assign(new Error('Xray is not set up: Sources > Test management.'), { code: 409 });
  const q = `projectKey=${encodeURIComponent(c.projectKey)}${c.testPlanKey ? '&testPlanKey=' + encodeURIComponent(c.testPlanKey) : ''}`;
  if (c.mode === 'server') {
    const form = new FormData();
    form.append('file', new Blob([xml], { type: 'text/xml' }), 'flawtrace-junit.xml');
    const r = await fetchImpl(`${c.baseUrl}/rest/raven/1.0/import/execution/junit?${q}`, { method: 'POST', headers: { authorization: 'Bearer ' + c.token }, body: form, signal: AbortSignal.timeout(60000) });
    const j = await readOk(r, 'Xray import');
    const key = (j && j.testExecIssue && j.testExecIssue.key) || '';
    return { key, url: key ? `${c.baseUrl}/browse/${key}` : '' };
  }
  const token = await xrayToken(c, fetchImpl);
  const r = await fetchImpl(`${XRAY_CLOUD}/api/v2/import/execution/junit?${q}`, { method: 'POST', headers: { 'content-type': 'text/xml', authorization: 'Bearer ' + token }, body: xml, signal: AbortSignal.timeout(60000) });
  const j = await readOk(r, 'Xray import');
  return { key: (j && j.key) || '', url: (j && j.key && c.baseUrl) ? `${c.baseUrl}/browse/${j.key}` : '' };
}

/** TestRail case ids in a test name: test_C123_login, "C123 login", [C123]. */
const caseIdsOf = (name) => [...String(name || '').matchAll(/(?:^|[^A-Za-z0-9])C(\d{1,9})(?=[^0-9]|$)/g)].map((m) => Number(m[1]));

/** A run in TestRail with the results of the tests that name their case (C123). Others are listed as not mapped. */
async function testrailPush(c, cases, { name = 'Flawtrace', fetchImpl = fetch } = {}) {
  if (!ready('testrail', c)) throw Object.assign(new Error('TestRail is not set up: Sources > Test management.'), { code: 409 });
  const auth = 'Basic ' + Buffer.from(`${c.user}:${c.apiKey}`).toString('base64');
  const call = async (p, body) => readOk(await fetchImpl(`${c.url}/index.php?/api/v2/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: auth }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) }), 'TestRail');
  const STATUS = { passed: 1, flaky: 1, failed: 5, error: 5, skipped: null };
  const results = [], unmapped = [];
  for (const t of cases) {
    const ids = caseIdsOf(t.id || t.name);
    if (!ids.length) { unmapped.push(t.id || t.name); continue; }
    const status = STATUS[t.outcome];
    if (!status) continue;
    for (const id of ids) results.push({ case_id: id, status_id: status, comment: clip(t.outcome === 'flaky' ? 'Flaky: failed, then passed alone. ' + (t.message || '') : t.message || '', 4000) });
  }
  if (!results.length) throw Object.assign(new Error('No test names its TestRail case (like test_C123_login): nothing to send.'), { code: 400, unmapped });
  const run = await call(`add_run/${c.projectId}`, { name: clip(name, 250), include_all: false, case_ids: [...new Set(results.map((r) => r.case_id))], ...(c.suiteId ? { suite_id: Number(c.suiteId) } : {}) });
  await call(`add_results_for_cases/${run.id}`, { results });
  return { runId: run.id, url: `${c.url}/index.php?/runs/view/${run.id}`, sent: results.length, unmapped };
}

/** A Bug work item in Azure Boards. Returns { id, url }. */
async function azureBug(c, { title, steps = '', severity = 'major', tags = [] }, { fetchImpl = fetch } = {}) {
  if (!ready('azure', c)) throw Object.assign(new Error('Azure DevOps is not set up: Sources > Test management.'), { code: 409 });
  const SEV = { critical: '1 - Critical', major: '2 - High', high: '2 - High', medium: '3 - Medium', minor: '3 - Medium', low: '4 - Low' };
  const ops = [
    { op: 'add', path: '/fields/System.Title', value: clip(title, 250) },
    { op: 'add', path: '/fields/Microsoft.VSTS.TCM.ReproSteps', value: htmlEsc(steps).replace(/\n/g, '<br>') },
    { op: 'add', path: '/fields/Microsoft.VSTS.Common.Severity', value: SEV[String(severity).toLowerCase()] || '3 - Medium' },
    { op: 'add', path: '/fields/System.Tags', value: ['flawtrace', ...tags].join('; ') },
    ...(c.areaPath ? [{ op: 'add', path: '/fields/System.AreaPath', value: c.areaPath }] : []),
  ];
  const url = `https://dev.azure.com/${encodeURIComponent(c.org)}/${encodeURIComponent(c.project)}/_apis/wit/workitems/$Bug?api-version=7.1`;
  const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json-patch+json', authorization: 'Basic ' + Buffer.from(':' + c.pat).toString('base64') }, body: JSON.stringify(ops), signal: AbortSignal.timeout(30000) });
  const j = await readOk(r, 'Azure DevOps');
  return { id: j.id, url: (j._links && j._links.html && j._links.html.href) || `https://dev.azure.com/${c.org}/${c.project}/_workitems/edit/${j.id}` };
}

/* Zephyr Scale (Cloud): JUnit results become a test cycle; test cases are created for names it does not know yet. */
const ZEPHYR_API = 'https://api.zephyrscale.smartbear.com/v2';
async function zephyrImport(c, xml, { name = 'Flawtrace', fetchImpl = fetch } = {}) {
  if (!ready('zephyr', c)) throw Object.assign(new Error('Zephyr Scale is not set up: Sources > Test management.'), { code: 409 });
  const form = new FormData();
  form.append('file', new Blob([xml], { type: 'application/xml' }), 'flawtrace-junit.xml');
  form.append('testCycle', new Blob([JSON.stringify({ name: clip(name, 250), description: 'Imported from Flawtrace.' })], { type: 'application/json' }));
  const r = await fetchImpl(`${ZEPHYR_API}/automations/executions/junit?projectKey=${encodeURIComponent(c.projectKey)}&autoCreateTestCases=true`, { method: 'POST', headers: { authorization: 'Bearer ' + c.token }, body: form, signal: AbortSignal.timeout(60000) });
  const j = await readOk(r, 'Zephyr Scale');
  const key = (j && j.testCycle && j.testCycle.key) || '';
  return { key, url: (j && j.testCycle && j.testCycle.url) || (key && c.baseUrl ? `${c.baseUrl}/projects/${c.projectKey}?selectedItem=com.atlassian.plugins.atlassian-connect-plugin:com.kanoah.test-manager__main-project-page#!/testPlayer/${key}` : '') };
}

/* Linear: a defect becomes an issue in the team (GraphQL; a personal API key goes in Authorization as it is). */
const LINEAR_API = 'https://api.linear.app/graphql';
async function linearCall(c, query, variables, fetchImpl) {
  const r = await fetchImpl(LINEAR_API, { method: 'POST', headers: { 'content-type': 'application/json', authorization: c.apiKey }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30000) });
  const j = await readOk(r, 'Linear');
  if (j && j.errors && j.errors.length) throw Object.assign(new Error('Linear: ' + clip(j.errors.map((e) => e.message).join('; '), 300)), { code: 502 });
  return (j && j.data) || {};
}
async function linearTeam(c, fetchImpl) {
  const d = await linearCall(c, 'query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id name key } } }', { key: c.teamKey }, fetchImpl);
  const t = d.teams && d.teams.nodes && d.teams.nodes[0];
  if (!t) throw Object.assign(new Error(`Linear has no team with the key ${c.teamKey} that this key can see.`), { code: 404 });
  return t;
}
async function linearIssue(c, { title, steps = '', severity = 'major' }, { fetchImpl = fetch } = {}) {
  if (!ready('linear', c)) throw Object.assign(new Error('Linear is not set up: Sources > Test management.'), { code: 409 });
  const team = await linearTeam(c, fetchImpl);
  // Linear priority: 1 urgent, 2 high, 3 medium, 4 low.
  const PRI = { critical: 1, major: 2, high: 2, medium: 3, minor: 3, low: 4 };
  let labelIds = [];
  const names = String(c.labels || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (names.length) {
    const d = await linearCall(c, 'query($team: String!) { team(id: $team) { labels { nodes { id name } } } }', { team: team.id }, fetchImpl);
    const all = (d.team && d.team.labels && d.team.labels.nodes) || [];
    labelIds = all.filter((l) => names.some((n) => n.toLowerCase() === l.name.toLowerCase())).map((l) => l.id);
  }
  const d = await linearCall(c, 'mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }',
    { input: { teamId: team.id, title: clip(title, 250), description: steps, priority: PRI[String(severity).toLowerCase()] || 3, ...(labelIds.length ? { labelIds } : {}) } }, fetchImpl);
  const i = d.issueCreate && d.issueCreate.issue;
  if (!d.issueCreate || !d.issueCreate.success || !i) throw Object.assign(new Error('Linear did not create the issue.'), { code: 502 });
  return { id: i.identifier, url: i.url };
}

/** A cheap call that proves the settings work, without creating anything. */
async function check(kind, c, { fetchImpl = fetch } = {}) {
  if (!ready(kind, c)) throw Object.assign(new Error('Fill in every field first.'), { code: 400 });
  if (kind === 'xray') {
    if (c.mode === 'server') { await readOk(await fetchImpl(`${c.baseUrl}/rest/api/2/project/${encodeURIComponent(c.projectKey)}`, { headers: { authorization: 'Bearer ' + c.token, accept: 'application/json' }, signal: AbortSignal.timeout(20000) }), 'Jira'); return { ok: true, note: `Signed in to ${new URL(c.baseUrl).host}, project ${c.projectKey} found.` }; }
    await xrayToken(c, fetchImpl); return { ok: true, note: 'Signed in to Xray Cloud.' };
  }
  if (kind === 'testrail') {
    const auth = 'Basic ' + Buffer.from(`${c.user}:${c.apiKey}`).toString('base64');
    const p = await readOk(await fetchImpl(`${c.url}/index.php?/api/v2/get_project/${c.projectId}`, { headers: { authorization: auth, 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000) }), 'TestRail');
    return { ok: true, note: `Project "${clip(p && p.name, 80)}" found.` };
  }
  if (kind === 'zephyr') {
    const p = await readOk(await fetchImpl(`${ZEPHYR_API}/projects/${encodeURIComponent(c.projectKey)}`, { headers: { authorization: 'Bearer ' + c.token, accept: 'application/json' }, signal: AbortSignal.timeout(20000) }), 'Zephyr Scale');
    return { ok: true, note: `Project ${c.projectKey} found${p && p.enabled === false ? ', but Zephyr Scale is switched off in it' : ''}.` };
  }
  if (kind === 'linear') { const t = await linearTeam(c, fetchImpl); return { ok: true, note: `Team "${clip(t.name, 80)}" (${t.key}) found.` }; }
  const p = await readOk(await fetchImpl(`https://dev.azure.com/${encodeURIComponent(c.org)}/_apis/projects/${encodeURIComponent(c.project)}?api-version=7.1`, { headers: { authorization: 'Basic ' + Buffer.from(':' + c.pat).toString('base64') }, signal: AbortSignal.timeout(20000) }), 'Azure DevOps');
  return { ok: true, note: `Project "${clip(p && p.name, 80)}" found.` };
}

module.exports = { junit, casesFromSuiteRun, store, ready, xrayImport, testrailPush, azureBug, zephyrImport, linearIssue, check, caseIdsOf, XRAY_CLOUD, ZEPHYR_API, LINEAR_API };
