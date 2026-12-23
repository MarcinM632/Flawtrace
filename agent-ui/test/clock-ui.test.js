// The time of the application in the browser, through the real server: the start time of a run, a move during it with two
// users, the replay of the FAIL line, the retest, the lock of the environment, and that the time is set back every time.
// The agent is a script that uses the tools of the run's own MCP configuration (fixtures/mini-browser-mcp.js stands for
// Playwright MCP, fixtures/trial-app.js is the application).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const trial = require('./fixtures/trial-app');

const pw = require('../lib/pentest-browser').loadPlaywright();
const skip = !pw ? 'Playwright is not installed' : process.platform === 'win32' ? 'the stand-in browser server needs a shebang' : false;
const ROOT = path.resolve(__dirname, '..'), { DAY } = trial;
const day = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const HEADER = { set: 'X-Test-Time: {{time}}' }, REQUEST = { set: 'POST /test/clock {"now":"{{time}}"}', reset: 'DELETE /test/clock' };
/** @type {any} */
let proc, base, dataDir, app;

const AGENT = `
const fs = require('fs'), { spawn } = require('child_process');
const argv = process.argv.slice(2), arg = (n) => argv[argv.indexOf(n) + 1];
let prompt = ''; process.stdin.on('data', (c) => { prompt += c; }).on('end', async () => {
  const out = (o) => process.stdout.write(JSON.stringify({ session_id: 'f', ...o }) + '\\n');
  const servers = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8')).mcpServers, ui = !!servers.playwright, cfg = servers.playwright || servers.qa;
  fs.appendFileSync(process.env.AGENT_LOG, JSON.stringify({ ui, prompt, system: fs.readFileSync(arg('--append-system-prompt-file'), 'utf8') }) + '\\n');
  const p = spawn(cfg.command, cfg.args, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...(cfg.env || {}) } });
  const wait = new Map(); let n = 0;
  require('readline').createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); if (wait.has(m.id)) wait.get(m.id)(m); });
  const rpc = (method, params) => new Promise((r) => { const id = ++n; wait.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n'); });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a', version: '1' } });
  out({ type: 'system', subtype: 'init' });
  const names = (await rpc('tools/list', {})).result.tools.map((t) => t.name), seen = [];
  const tool = async (name, input) => {
    const id = 't' + n; out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: (ui ? 'mcp__playwright__' : 'mcp__qa__') + name, input }] } });
    const r = (await rpc('tools/call', { name, arguments: input })).result;
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: r.content }] } });
    seen.push(name + ': ' + r.content.map((c) => c.text).join('\\n')); return seen[seen.length - 1];
  };
  let text;
  if (ui) {
    const url = prompt.match(/PAGE UNDER TEST: (\\S+)/)[1], two = names.includes('browser_switch_user');
    if (two) { await tool('browser_switch_user', { user: 'guest' }); await tool('browser_navigate', { url }); await tool('browser_switch_user', { user: 'owner' }); }
    await tool('browser_navigate', { url });
    await tool('browser_click', { element: 'Start trial', target: "getByRole('button', { name: 'Start trial' })" });
    if (names.includes('time_set')) await tool('time_set', { to: '+31d' });
    const last = await tool('browser_navigate', { url });
    if (two) { await tool('browser_switch_user', { user: 'guest' }); await tool('browser_navigate', { url }); }
    const bad = last.includes('Trial is active') && names.includes('time_set');
    text = 'STATUS: ' + (bad ? 'FAILED' : 'VERIFIED') + '\\n--- TREŚĆ ---\\n## Steps\\n[s1] PASS — button "Start trial" → "Trial is active"\\n## Checks\\n[a1] ' + (bad ? 'FAIL — a day after the end the page showed "Trial is active", expected expired (after s1)' : 'PASS — the page shows "Trial is active" (after s1)') + '\\n## Not checked\\n(none)\\n## Findings\\n' + (bad ? '1. The trial does not end on its last day (a1)' : 'None') + '\\n--- KONIEC TREŚCI ---';
  } else {
    const r = await tool('general_call_endpoint', { method: 'POST', path: '/trials', body: {} });
    text = 'STATUS: PASSED\\n--- TREŚĆ ---\\nPOST /trials c1\\n--- KONIEC TREŚCI ---';
  }
  fs.appendFileSync(process.env.AGENT_LOG + '.seen', JSON.stringify({ ui, names, seen }) + '\\n');
  p.stdin.end();
  out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  out({ type: 'result', result: text, total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } });
});`;

const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};
const lines = (f) => { try { return fs.readFileSync(path.join(dataDir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch (_) { return []; } };
const start = async (o) => { const s = await call('POST', '/api/runs', { agent: 'uitest', url: app.base + '/', ticket: 'A trial ends after 30 days: check the day after.', ...o }); assert.equal(s.status, 201, JSON.stringify(s.data)); return s.data.id; };
async function done(id) {
  for (const end = Date.now() + 60000; Date.now() < end;) {
    const r = (await call('GET', '/api/runs/' + id)).data;
    if (r.meta && r.meta.finishedAt) { if (process.env.DEBUG_RUN) console.log(r.events.map((e) => e.text).join('\n'), r.meta); return r; }
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error('the run did not finish');
}
const clock = async (c) => assert.equal((await call('POST', '/api/sources', { api: { baseUrl: app.base }, clock: { set: '', reset: '', read: '/status', ...c } })).status, 200);
const status = (r) => r.events.filter((e) => e.type === 'status').map((e) => e.text).join('\n');

before(async () => {
  if (skip) return;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-clock-ui-'));
  fs.writeFileSync(path.join(dataDir, 'agent.js'), AGENT);
  fs.writeFileSync(path.join(dataDir, 'mini-mcp'), `#!${process.execPath}\nrequire(${JSON.stringify(path.join(__dirname, 'fixtures', 'mini-browser-mcp.js'))});\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dataDir, 'bugs.json'), '[]');
  fs.mkdirSync(path.join(dataDir, 'specs')); fs.writeFileSync(path.join(dataDir, 'specs', 'trial.json'), JSON.stringify(trial.SPEC));
  app = await trial.start();
  const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: p } = /** @type {any} */ (s.address()); s.close(() => r(p)); }); });
  base = 'http://127.0.0.1:' + port;
  // A run that a crash cut off left the time moved: the start of the server sets it back.
  app.offset = 9 * DAY; fs.writeFileSync(path.join(dataDir, 'clock-moved.json'), '{}');
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ api: { baseUrl: app.base }, clock: { ...REQUEST, read: '/status' } }));
  proc = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PORT: String(port), QA_DATA_DIR: dataDir, QA_SOURCES_FILE: path.join(dataDir, 'settings.json'), QA_SPECS_DIR: path.join(dataDir, 'specs'), JIRA_SYNC_MINUTES: '999999',
    QA_CLAUDE_CMD: path.join(dataDir, 'agent.js'), AGENT_LOG: path.join(dataDir, 'agent.jsonl'), QA_PLAYWRIGHT_MCP_BIN: path.join(dataDir, 'mini-mcp'), QA_VERIFIER: '0', QA_UI_VERIFY: '0', QA_UI_A11Y: '0' } });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(undefined); } });
    proc.on('exit', (code) => reject(new Error('server exited early: ' + code)));
  });
});
after(async () => {
  if (proc) proc.kill();
  if (app) await app.stop();
  if (dataDir) try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* temp */ }
});

test('a clock for everybody: two users move with it, the FAIL is replayed, the next run waits and works at the real time', { skip, timeout: 120000 }, async () => {
  for (let i = 0; i < 50 && app.offset; i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(app.offset, 0, 'set back at the start of the server');
  assert.equal((await call('POST', '/api/sources/clock', {})).data.result.message.slice(0, 15), 'The application', 'the check answers');
  assert.equal((await call('POST', '/api/runs', { agent: 'uitest', url: app.base, ticket: 'Check the trial page', at: 'soon' })).status, 400);
  await clock({ ...REQUEST });
  const a = await start({ at: '+1d', userLabel: 'owner', users: [{ label: 'guest' }], username: '', password: '' }), b = await start({ agent: 'qamcp', url: undefined, ticket: 'Start a trial and read it' });
  const ui = await done(a), api = await done(b);
  assert.match(ui.meta.reportStatus, /^FAILED/, status(ui)); assert.equal(ui.meta.time.slice(0, 10), day(1));
  const s = lines('agent.jsonl.seen').find((x) => x.ui).seen.filter((t) => /Browser 2/.test(t)), dates = s.map((t) => [/Browser ([\d-]+)/.exec(t)[1], (/Server ([\d-]+)/.exec(t) || [])[1]].join(' '));
  if (process.env.DEBUG_RUN) console.log(s);
  assert.equal(dates[0].slice(0, 10), day(1)); assert.ok(dates.slice(-2).every((d) => d.startsWith(day(32))), 'the browsers of both users: ' + dates);
  assert.deepEqual([ui.meta.confirm.reproduced, ui.meta.confirm.fails.length], [1, 1], JSON.stringify(ui.meta.confirm));
  assert.match(status(api), /Waiting for the environment: UI Tests run/); assert.match(status(ui), /at the real time again/);
  assert.ok(Math.abs(app.trials[app.trials.length - 1] - Date.now()) < 60000, 'the API run after it worked at the real time');
  assert.equal(app.offset, 0); assert.ok(!fs.existsSync(path.join(dataDir, 'clock-moved.json')));
  assert.ok(!fs.existsSync(path.join(dataDir, 'runs', 'work', a, 'ui-time.json')), 'the settings do not stay in the folder of the run');
  assert.match(lines('agent.jsonl').find((x) => x.ui).prompt, /TIME OF THE APPLICATION: This run works at another time/); assert.match(lines('agent.jsonl').find((x) => !x.ui).system, /mcp__qa__time_set[\s\S]*trial_ends_at/);

  // The defect is retested the way the run went, until it is fixed.
  const D = require('../lib/defects'), access = require('../lib/ui-access'), src = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
  const defects = D.create({ dataDir, sources: { read: () => src, jiraRest: () => null }, runMeta: () => ui.meta, uiSteps: (id) => require('../lib/ui-baseline').readSteps(path.join(dataDir, 'ui-baselines'), id), replayUi: (o) => access.replay(o, { dataDir }), envCheck: async () => ({ ok: true }) });
  const f = ui.meta.confirm.fails[0], [d] = defects.fromCase({ id: 'c1', ticket: 't', options: {}, stages: { ui: { runId: a } }, confirm: { items: [{ id: 'ui:' + f.ref, layer: 'ui', decision: 'defect', title: 'late', runId: a, members: [{ ref: f.ref, text: 'x' }] }] } });
  const login = { username: '', password: '', label: 'owner', others: [{ n: 2, label: 'guest', username: '', password: '' }] };
  assert.equal(d.at, '+1d');
  const one = await defects.retest(d.id, { login }); assert.equal(one.lastResult, 'reproduces', one.retests[0].why);
  app.fixed = true; const two = await defects.retest(d.id, { login }); assert.equal(two.lastResult, 'not reproduced', two.retests[0].why); app.fixed = false;
  assert.equal(app.offset, 0);
});

test('a header: only this run sees the other time, and the header goes to the application alone', { skip, timeout: 120000 }, async () => {
  await clock(HEADER); app.seen.length = 0;
  const r = await done(await start({}));
  assert.match(r.meta.reportStatus, /^FAILED/, status(r)); assert.equal(r.meta.confirm.reproduced, 1);
  assert.doesNotMatch(status(r), /Waiting for the environment|real time again/); assert.equal(app.offset, 0);
  assert.ok(app.seen.some((q) => q.url === '/' && !q.time) && app.seen.some((q) => q.url === '/' && q.time.startsWith(day(31))));
});

test('without a clock of the application only the browser is moved, and the run says so', { skip, timeout: 120000 }, async () => {
  await clock({});
  const r = await done(await start({ at: '+3d' })), s = lines('agent.jsonl.seen').pop();
  assert.ok(!s.names.includes('time_set')); assert.match(status(r), /The time of the server is not moved/);
  assert.match(s.seen[0], new RegExp(`Browser ${day(3)}`)); assert.equal(app.offset, 0);
  assert.equal((await call('POST', '/api/runs', { agent: 'qamcp', ticket: 'Start a trial and read it', at: '+3d' })).status, 400);
});
