// The time of the tested application (lib/clock.js): how it is set, the tool of the API agents, the retest, and that it
// is always set back. The browser side: test/clock-ui.test.js.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-clock-'));
process.env.QA_SOURCES_FILE = path.join(dir, 'settings.json'); // before the modules: never the settings of this computer
const clock = require('../lib/clock');
const D = require('../lib/defects');
const { translator } = require('../lib/retest-data');
const trial = require('./fixtures/trial-app');

const { DAY } = trial, NOW = Date.UTC(2026, 11, 23, 12), MARK = path.join(dir, 'clock-moved.json');
const HEADER = { set: 'X-Test-Time: {{time}}', read: '/status' }, REQUEST = { set: 'POST /test/clock {"now":"{{time}}"}', reset: 'DELETE /test/clock', read: 'GET /status' };
/** @type {any} */
let app;
before(async () => { app = await trial.start(); fs.mkdirSync(path.join(dir, 'specs')); fs.writeFileSync(path.join(dir, 'specs', 'trial.json'), JSON.stringify(trial.SPEC)); });
after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
const source = (c) => ({ api: { baseUrl: app.base }, clock: c });

test('a time is read as it is written, and one that does not exist is refused', () => {
  const at = (s, offset = 0) => clock.resolve(s, { offset, now: NOW });
  assert.equal(at('+31d').offset, 31 * DAY);
  assert.equal(at('-1d12h', 2 * DAY).offset, DAY / 2);
  assert.equal(at('+90min').offset, 90 * 6e4);
  assert.equal(at('now', 5 * DAY).offset, 0);
  assert.equal(NOW + at('2027-01-31 23:59').offset, Date.UTC(2027, 0, 31, 23, 59));
  assert.equal(NOW + at('2028-02-29T10:00+02:00').offset, Date.UTC(2028, 1, 29, 8));
  for (const bad of ['', 'soon', '31d', '2027-02-29', '2027-02-30T10:00Z', '2027-13-01', '+9999w']) assert.throws(() => at(bad), undefined, bad);
});

test('the settings: a header or a request; anything else is explained', () => {
  assert.equal(clock.parse({}).kind, '');
  assert.equal(clock.parse(HEADER).kind, 'header');
  const r = clock.parse(REQUEST); assert.deepEqual([r.kind, r.set.path, r.reset.method, r.read.method], ['request', '/test/clock', 'DELETE', 'GET']);
  for (const [bad, why] of [['X-Test-Time: now', /\{\{time\}\}/], ['Authorization: {{time}}', /cannot carry/], ['POST https://x.example/clock {"now":"{{time}}"}', /path only/], ['POST /clock now={{time}}', /JSON/], ['whatever {{time}}', /write a header/]]) assert.throws(() => clock.parse({ set: bad }), why);
  const c = clock.parse({ set: 'X-Now: {{seconds}}/{{date}}' });
  assert.deepEqual(clock.headerAt(c.header, DAY, NOW), { 'X-Now': `${(NOW + DAY) / 1000}/2026-12-24` });
  assert.deepEqual(clock.headerAt(c.header, 0, NOW), {}, 'nothing is sent at the real time');
  assert.throws(() => clock.wanted('+1d', source({})), /Sources/); assert.equal(clock.wanted('+1d', source({}), { browserOnly: true }), '+1d'); assert.equal(clock.wanted(' now ', source({})), '');
  assert.throws(() => clock.wanted('tomorrow', source(HEADER)), /Date and time/);
});

test('the check on the page proves that the application follows, and says when it does not', async () => {
  for (const c of [HEADER, REQUEST, { ...REQUEST, reset: '' }]) { const r = await clock.check(source(c), { mark: MARK }); assert.equal(r.ok, true, r.message); assert.match(r.message, /showed tomorrow/); }
  assert.ok(Math.abs(app.offset) < 1000); assert.ok(!fs.existsSync(MARK));
  assert.match((await clock.check(source({ set: HEADER.set }))).message, /to be sure/);
  app.deaf = true; for (const c of [HEADER, REQUEST]) assert.match((await clock.check(source(c), { mark: MARK })).message, /still shows the real time/); app.deaf = false;
  app.stuck = true; const r = await clock.check(source(REQUEST), { mark: MARK }); assert.equal(r.ok, false); assert.match(r.message, /HTTP 500/); app.stuck = false;
  assert.ok(fs.existsSync(MARK), 'a clock that was not set back is remembered');
  assert.equal(await clock.restore(source(REQUEST), MARK), ''); assert.equal(app.offset, 0); assert.ok(!fs.existsSync(MARK));
  assert.equal(await clock.check(source({})), null);
});

/** The qa server over stdio, as an agent uses it. */
function agent(settings, env) {
  fs.writeFileSync(path.join(dir, 'sources.json'), JSON.stringify(settings)); fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true });
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'api-server.js')], { env: { ...process.env, QA_SPECS_DIR: path.join(dir, 'specs'), QA_SOURCES_FILE: path.join(dir, 'sources.json'), QA_CALL_LOG: path.join(dir, 'calls.jsonl'), ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map(); let n = 0;
  require('node:readline').createInterface({ input: p.stdout }).on('line', (l) => { const j = JSON.parse(l); if (waiting.has(j.id)) waiting.get(j.id)(j); });
  const ask = (method, params) => new Promise((resolve) => { const k = ++n; waiting.set(k, resolve); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: k, method, params }) + '\n'); });
  return { ask, stop: () => p.kill(), call: async (name, args = {}) => { const j = await ask('tools/call', { name, arguments: args }); const t = j.error ? j.error.message : j.result.content[0].text; try { return JSON.parse(t); } catch (_) { return t; } } };
}

for (const [name, cfg] of Object.entries({ header: HEADER, request: REQUEST })) test(`an agent moves the time by a ${name}, finds the late end of the trial, and the retest repeats the move`, async () => {
  app.fixed = false; const s = source(cfg), a = agent(s, { QA_CLOCK_MARK: MARK, QA_CLOCK_OFFSET: '0' });
  const get = (id) => a.call('general_call_endpoint', { method: 'GET', path: '/trials/{id}', path_params: { id } });
  try {
    assert.ok((await a.ask('tools/list', {})).result.tools.some((t) => t.name === 'time_set'));
    const made = await a.call('general_call_endpoint', { method: 'POST', path: '/trials', body: {} }); assert.equal(made._time, undefined);
    const m = await a.call('time_set', { to: '+31d' });
    assert.equal(m._call, 'c2'); assert.ok(Math.abs(Date.parse(m.body.application_shows) - Date.now() - 31 * DAY) < 5000);
    const late = await get(made.body.id); assert.equal(late.body.status, 'active'); assert.ok(late._time > made.body.trial_ends_at);
    assert.match(String(await a.call('time_set', { to: 'soon' })), /\[c4\] Give the time/);
    await a.call('time_set', { to: '+2d' }); assert.equal((await get(made.body.id)).body.status, 'expired', 'moves add up');
    assert.equal((await a.call('time_set', { to: 'now' })).body.note, 'The real time again.'); assert.equal((await get(made.body.id)).body.status, 'active');
  } finally { a.stop(); }
  assert.ok(!fs.existsSync(MARK), 'back at the real time');

  const calls = Object.fromEntries(fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => { const c = JSON.parse(l); return [c.ref, c]; }));
  const steps = D.apiSteps(calls, ['c2', 'c3']); assert.deepEqual(steps.map((x) => x.tool || x.endpoint), ['start_trial', 'time_set', 'get_trial']);
  const endpoints = new Map(require('../lib/openapi').loadFolder(path.join(dir, 'specs')).endpoints.map((e) => [e.name, e]));
  const again = () => clock.during({ source: s, mark: MARK, moves: true }, async (c) => { const ids = translator(); return D.judgeApi(steps, await D.replayApi(steps, { endpoints, baseUrl: app.base, ids, clock: c }), ['c2', 'c3'], null, ids); });
  const still = await again(); assert.equal(still.result, 'reproduces', still.why);
  app.fixed = true; const gone = await again(); assert.equal(gone.result, 'not reproduced', gone.why);
  assert.equal(app.offset, 0); assert.ok(!fs.existsSync(MARK));
  const none = D.judgeApi(steps, await D.replayApi(steps, { endpoints, baseUrl: app.base }), ['c3']); assert.equal(none.result, 'inconclusive'); assert.match(none.why, /no longer set under Sources/);
  assert.match(D.jiraText({ title: 't', layer: 'api', at: '+3d', steps, evidenceRefs: ['c2', 'c3'] }), /in the test:\* \+3d[\s\S]*moved to \+31d/);
});

test('the retest starts at the time of the run and holds the environment only for a clock that moves for everybody', async () => {
  const held = []; const lock = { acquire: async (l) => { held.push(l); return () => held.push('released'); } };
  const now = async (c) => Math.round((await c.shown() - Date.now()) / DAY);
  assert.equal(await clock.during({ source: source(HEADER), mark: MARK, at: '+3d', lock }, now), 3); assert.deepEqual(held, []);
  assert.equal(await clock.during({ source: source(REQUEST), mark: MARK, at: '+3d', lock, label: 'x' }, now), 3); assert.deepEqual(held, ['x', 'released']);
  await assert.rejects(clock.during({ source: source(REQUEST), mark: MARK, at: '+3d', lock }, async () => { throw new Error('boom'); }), /boom/); assert.equal(app.offset, 0); assert.equal(held.length, 4);
  assert.equal(await clock.during({ source: source(REQUEST), mark: MARK }, async (c) => c), null, 'a run that never touched the time');
});

test('a run that may not move the time has no such tool, and the settings are checked when they are saved', async () => {
  const a = agent(source(HEADER), {}); try { assert.ok(!(await a.ask('tools/list', {})).result.tools.some((t) => t.name === 'time_set')); } finally { a.stop(); }
  const sources = require('../lib/sources'); assert.equal(sources.FILE, process.env.QA_SOURCES_FILE);
  sources.save({ clock: HEADER }); sources.save({ jira: { url: '' } }); assert.deepEqual(sources.read().clock, { ...HEADER, reset: '' });
  assert.throws(() => sources.save({ clock: { set: 'X-Now: today' } }), /\{\{time\}\}/); assert.equal(sources.read().clock.set, HEADER.set);
  assert.match(sources.brief('qa'), /exactly on it \(the last valid day\)/);
  sources.save({ clock: { set: '', read: '' } }); assert.doesNotMatch(sources.brief('qa'), /Time of the application/);
});

test('what the agents are told', () => {
  const eps = require('../lib/openapi').loadFolder(path.join(dir, 'specs')).endpoints;
  assert.deepEqual(clock.datedFields(eps), ['POST /trials: trial_ends_at']);
  const both = clock.brief({ tool: 'time_set', time: '2027-01-31T00:00:00Z', fields: ['x'] }); assert.match(both, /started at 2027-01-31/); assert.match(both, /just before that date, exactly on it/);
  assert.match(clock.brief({ time: '2027-01-31T00:00:00Z', ui: true }), /Only the browser was moved/); assert.equal(clock.brief({}), '');
  const P = require('../lib/pipeline'); assert.match(P.uiProcedure('x'), /the clock/); assert.doesNotMatch(P.uiProcedure('x', { time: true }), /the clock/);
  const events = [{ type: 'browser', text: 'browser_click', input: '{"target":"b"}' }, { type: 'browser', text: 'time_set', input: '{"to":"+31d"}' }];
  const flow = require('../lib/uitest').buildFlow({ id: 'r1', url: 'http://x.test/', ticket: 't', report: '', at: '+1d' }, events); assert.match(flow, /started at "\+1d"; it moved the time, in this order: \+31d/); assert.doesNotMatch(flow, /2\. time_set/);
});
