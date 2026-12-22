// Environment readiness before Full tests execution: real HTTP against a local server, and the pipeline's handling of the result.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ec = require('../lib/env-check');
const pl = require('../lib/pipeline');
const rf = require('../lib/report-format');

function server(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${s.address().port}`, close: () => new Promise((r) => s.close(r)) }));
  });
}
const send = (res, status, body, type = 'application/json', headers = {}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };

test('versionOf: headers, JSON fields (Spring git.commit.id too) and <meta> tags', () => {
  assert.equal(ec.versionOf({ status: 200, headers: { 'x-commit': 'abc1234' }, text: '' }), 'abc1234');
  assert.equal(ec.versionOf({ status: 200, headers: { 'content-type': 'application/json' }, text: '{"version":"2.14.0"}' }), '2.14.0');
  assert.equal(ec.versionOf({ status: 200, headers: { 'content-type': 'application/json' }, text: '{"git":{"commit":{"id":"3f2a9c1"}}}' }), '3f2a9c1');
  assert.equal(ec.versionOf({ status: 200, headers: { 'content-type': 'text/html' }, text: '<html><head><meta name="app-version" content="1.2.3"><meta property="og:title" content="x"></head>' }), '1.2.3');
  assert.equal(ec.versionOf({ status: 200, headers: {}, text: '<html><meta name="description" content="x"></html>' }), '');
  assert.equal(ec.versionOf({ status: 404, headers: { 'x-commit': 'abc' }, text: '' }), '', 'an error answer names no version');
});

test('matches: a 7-character commit prefix either way, or the version', () => {
  const sha = '3f2a9c1d0e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9c';
  assert.equal(ec.matches('3f2a9c1', { commit: sha }), true);
  assert.equal(ec.matches('build 2.1 (3f2a9c1d0e)', { commit: sha }), true);
  assert.equal(ec.matches('aaaaaaa', { commit: sha }), false);
  assert.equal(ec.matches('v2.14.0', { version: '2.14.0' }), true);
  assert.equal(ec.matches('2.13.9', { version: '2.14.0' }), false);
  assert.equal(ec.matches('', { commit: sha }), null, 'no version reported: cannot be compared');
  assert.equal(ec.matches('2.1', {}), null);
});

test('readProbes: the shortest GET endpoints without path parameters', () => {
  const eps = [{ method: 'GET', path: '/orders/{id}', params: [] }, { method: 'POST', path: '/orders', params: [] }, { method: 'GET', path: '/customers', params: [] },
    { method: 'GET', path: '/me', params: [] }, { method: 'GET', path: '/search', params: [{ name: 'q', required: true }] }];
  assert.deepEqual(ec.readProbes(eps), ['/me', '/customers']);
});

test('check: a ready environment, with the expected commit found under /version', async () => {
  const s = await server((req, res) => {
    if (req.url === '/') return send(res, 200, '<!doctype html><html><title>App</title></html>', 'text/html');
    if (req.url === '/version') return send(res, 200, { commit: '3f2a9c1d0e' });
    if (req.url === '/api') return send(res, 200, { ok: 1 });
    if (req.url === '/api/me') return req.headers.authorization === 'Bearer good' ? send(res, 200, { id: 1 }) : send(res, 401, { error: 'no' });
    send(res, 404, 'nope', 'text/plain');
  });
  try {
    const r = await ec.check({ ui: { url: s.url + '/' }, api: { baseUrl: s.url + '/api', headers: { Authorization: 'Bearer good' }, probes: ['/me'] }, expect: { commit: '3f2a9c1d0e5b6a7c8d9e' } });
    assert.equal(r.status, 'ok', ec.text(r));
    assert.deepEqual(r.checks.map((c) => c.name), ['UI: the page answers', 'API: the environment answers', 'API: the key is accepted', 'Version under test']);
    assert.equal(r.version.value, '3f2a9c1d0e');
    // The same environment with a refused key: a failure that names the key, not "down".
    const bad = await ec.check({ api: { baseUrl: s.url + '/api', headers: { Authorization: 'Bearer old' }, probes: ['/me'] } });
    assert.equal(bad.status, 'failed');
    assert.match(bad.reason, /API: the key is accepted: GET \/me: HTTP 401.*refused/);
    // No key set at all: the API wants a user's sign-in, which the agent does itself. A warning, not a stop.
    const nokey = await ec.check({ api: { baseUrl: s.url + '/api', headers: {}, probes: ['/me'] } });
    assert.equal(nokey.status, 'ok', ec.text(nokey));
    assert.ok(nokey.checks.find((c) => c.name === 'API: the key is accepted').warn);
    // Another commit deployed: old-version, not failed.
    const old = await ec.check({ ui: { url: s.url + '/' }, expect: { commit: 'aaaaaaa1111' } });
    assert.equal(old.status, 'old-version');
    assert.match(old.reason, /reports 3f2a9c1d0e, expected commit aaaaaaa: the deploy has not landed yet/);
  } finally { await s.close(); }
});

test('check: down, 5xx, page not found; no version reported is only a warning; the sign-in check is used', async () => {
  const s = await server((req, res) => {
    if (req.url === '/boom') return send(res, 503, 'down', 'text/plain');
    if (req.url === '/') return send(res, 200, '<html></html>', 'text/html');
    send(res, 404, 'nope', 'text/plain');
  });
  try {
    const five = await ec.check({ ui: { url: s.url + '/boom' } });
    assert.equal(five.status, 'failed'); assert.match(five.reason, /HTTP 503/);
    const nf = await ec.check({ ui: { url: s.url + '/missing' } });
    assert.match(nf.reason, /page not found/);
    const noVer = await ec.check({ ui: { url: s.url + '/' }, expect: { version: '2.0' } });
    assert.equal(noVer.status, 'ok');
    const v = noVer.checks.find((c) => c.name === 'Version under test');
    assert.ok(v.warn); assert.match(v.detail, /reports no version/);
    let asked = null;
    const signIn = await ec.check({ ui: { url: s.url + '/' }, login: { username: 'qa', password: 'pw' }, loginCheck: async (x) => { asked = x; return { ok: false, note: 'the password field is still on the page' }; } });
    assert.equal(asked.username, 'qa');
    assert.equal(signIn.status, 'failed'); assert.match(signIn.reason, /UI: sign-in: the password field is still on the page/);
    // Several users: every one with a login is tried, at the same time, and the check names who cannot sign in.
    let now = 0, most = 0;
    const four = await ec.check({ ui: { url: s.url + '/' }, login: { label: 'employee', username: 'anna', password: 'a', others: [{ label: 'manager', username: 'marek', password: 'm' }, { label: 'guest', username: '', password: '' }] },
      loginCheck: async (x) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 30)); now--; return x.username === 'anna' ? { ok: true } : { ok: false, note: 'wrong password' }; } });
    assert.equal(most, 2);
    assert.deepEqual(four.checks.slice(-2).map((c) => [c.name, c.ok]), [['UI: sign-in of employee', true], ['UI: sign-in of manager', false]]);
    const noForm = await ec.check({ ui: { url: s.url + '/' }, login: { username: 'qa', password: 'pw' }, loginCheck: async () => ({ warn: true, note: 'no sign-in form' }) });
    assert.equal(noForm.status, 'ok');
  } finally { await s.close(); }
  const port = s.url.split(':').pop();
  const down = await ec.check({ ui: { url: `http://127.0.0.1:${port}/` }, timeoutMs: 2000 });
  assert.equal(down.status, 'failed'); assert.match(down.reason, /no answer/);
});

/* ---- the pipeline: the check runs before execution, pauses on failure, waits for the deploy ---- */
function rig(envCheck, over = {}) {
  const runs = new Map(); const started = []; let n = 0; let t = 1000;
  const avail = { static: true, design: true, core: true, svc: true, mcp: true, execution: true, uitest: true, autotest: true };
  const AGENTS = Object.fromEntries(Object.keys(avail).map((k) => [k, { key: k }]));
  const deps = {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'qa-env-')), runs, AGENTS, agentAvailable: (a) => avail[a.key], now: () => t,
    startRun: (agent, ticket, notes, extra) => { const id = 'r' + (++n); started.push({ id, agent, extra }); runs.set(id, { meta: { id, agent, ticket, status: 'running', report: null, costUsd: 0 }, events: [] }); return runs.get(id).meta; },
    persistRun: () => {}, parseAnalysis: rf.parseAnalysis, parseDesign: rf.parseDesign, parseReport: rf.parseReport,
    uiTest: { acceptBlocker: () => '', buildFlow: () => '' }, cancelRun: () => {}, envCheck, envRecheckMs: 30000, ...over,
  };
  return { P: pl.create(deps), started, runs, clock: (ms) => { t += ms; }, deps };
}
const settle = () => new Promise((r) => setImmediate(r));

test('pipeline: execution waits for the check; a failure pauses with check again / run anyway', async () => {
  const calls = [];
  let answer = { status: 'failed', reason: 'UI: the page answers: HTTP 503', checks: [{ name: 'UI: the page answers', ok: false, detail: 'HTTP 503' }] };
  const t = rig(async (x) => { calls.push(x); return answer; });
  const v = t.P.createCase('DEMO-1', '', { stages: { static: false, whitebox: false, design: false, api: true, ui: true }, url: 'https://app.test/', username: 'qa', password: 'pw', expectVersion: '2.0' });
  assert.equal(t.started.length, 0, 'no agent starts before the environment answers');
  assert.equal(v.env.status, 'running');
  await settle(); await settle();
  assert.deepEqual(calls[0].tracks, { api: true, ui: true });
  assert.deepEqual(calls[0].expect, { commit: '', version: '2.0' });
  assert.deepEqual(calls[0].login, { username: 'qa', password: 'pw' });
  let c = t.P.view(t.P.get(v.id));
  assert.equal(c.status, 'paused'); assert.equal(c.pause.stage, 'env');
  assert.deepEqual(c.pause.actions, ['retry', 'continue', 'stop']);
  assert.match(c.pause.reason, /HTTP 503/);
  assert.equal(t.started.length, 0);
  // Fixed: check again, and the tracks start.
  answer = { status: 'ok', checks: [{ name: 'UI: the page answers', ok: true, detail: 'HTTP 200' }] };
  t.P.act(v.id, 'retry');
  await settle(); await settle();
  c = t.P.view(t.P.get(v.id));
  assert.equal(c.env.status, 'ok');
  assert.deepEqual(t.started.map((s) => s.agent).sort(), ['execution', 'uitest']);
  assert.equal(calls.length, 2);
  t.P.tick(); assert.equal(calls.length, 2, 'a passed check is not repeated');
});

test('pipeline: run anyway skips the check; QA_FT_ENV_CHECK=0 switches it off', async () => {
  const t = rig(async () => ({ status: 'failed', reason: 'down', checks: [] }));
  const v = t.P.createCase('DEMO-2', '', { stages: { static: false, whitebox: false, design: false, api: true, ui: false } });
  await settle(); await settle();
  assert.equal(t.P.get(v.id).pause.stage, 'env');
  t.P.act(v.id, 'continue');
  assert.deepEqual(t.started.map((s) => s.agent), ['execution']);
  const prev = process.env.QA_FT_ENV_CHECK; process.env.QA_FT_ENV_CHECK = '0';
  try {
    const t2 = rig(async () => { throw new Error('must not be called'); });
    t2.P.createCase('DEMO-3', '', { stages: { static: false, whitebox: false, design: false, api: true, ui: false } });
    assert.deepEqual(t2.started.map((s) => s.agent), ['execution']);
  } finally { if (prev === undefined) delete process.env.QA_FT_ENV_CHECK; else process.env.QA_FT_ENV_CHECK = prev; }
});

test('pipeline: a push case waits for its commit to be deployed, then runs; past the limit it pauses', async () => {
  let deployed = 'aaaaaaa';
  const t = rig(async (x) => (ec.matches(deployed, x.expect) ? { status: 'ok', checks: [], version: { value: deployed, where: '/version' } } : { status: 'old-version', reason: `Version under test: /version reports ${deployed}`, checks: [], version: { value: deployed, where: '/version' } }));
  const v = t.P.createCase('push', '', { stages: { static: false, whitebox: false, design: false, api: true, ui: false }, commit: '3f2a9c1d0e', waitDeployMin: 15 });
  await settle(); await settle();
  let c = t.P.view(t.P.get(v.id));
  assert.equal(c.status, 'running'); assert.equal(c.env.status, 'deploy-wait');
  t.P.tick(); await settle();
  assert.equal(c.env.tries, 1, 'not checked again before 30 s');
  t.clock(30000); deployed = '3f2a9c1'; t.P.tick(); await settle(); await settle();
  c = t.P.view(t.P.get(v.id));
  assert.equal(c.env.status, 'ok'); assert.equal(c.env.tries, 2);
  assert.deepEqual(t.started.map((s) => s.agent), ['execution']);
  // Another push whose deploy never lands: after the limit the case pauses and says how long it waited.
  deployed = 'bbbbbbb';
  const w = t.P.createCase('push2', '', { stages: { static: false, whitebox: false, design: false, api: true, ui: false }, commit: '3f2a9c1d0e', waitDeployMin: 1 });
  await settle(); await settle();
  t.clock(61000); t.P.tick(); await settle(); await settle();
  const p = t.P.view(t.P.get(w.id));
  assert.equal(p.status, 'paused'); assert.equal(p.pause.stage, 'env');
  assert.match(p.pause.reason, /^Waited 1 min for the deploy\. Version under test: \/version reports bbbbbbb/);
});

test('pipeline: a check interrupted by a restart is run again after load', async () => {
  let n = 0;
  const t = rig(() => { n++; return new Promise(() => {}); }); // never answers: the server "restarts" while it runs
  const v = t.P.createCase('DEMO-4', '', { stages: { static: false, whitebox: false, design: false, api: true, ui: false } });
  await settle();
  const again = pl.create({ ...t.deps, runs: new Map(), envCheck: async () => { n++; return { status: 'ok', checks: [] }; } });
  again.load();
  assert.equal(again.get(v.id).env.status, 'recheck');
  again.tick(); await settle(); await settle();
  assert.equal(again.get(v.id).env.status, 'ok');
  assert.equal(n, 2);
});
