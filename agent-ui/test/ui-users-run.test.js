// A scenario with three users through the real server: an employee sends a request, a manager approves it, a visitor
// looks. The agent is a script that calls the browser tools from the run's own MCP configuration, so the pre-flight, the
// proxy, the sessions, the replay and the clean-up are the real ones (fixtures/mini-browser-mcp.js stands for Playwright MCP).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const approvals = require('./fixtures/approvals/server');

const pw = require('../lib/pentest-browser').loadPlaywright();
const skip = !pw ? 'Playwright is not installed' : process.platform === 'win32' ? 'the stand-in browser server needs a shebang' : false;
const ROOT = path.resolve(__dirname, '..');
const USERS = { username: 'anna', password: approvals.USERS.anna.password, userLabel: 'employee', users: [{ label: 'manager', username: 'marek', password: approvals.USERS.marek.password }, { label: 'guest' }] };
const GOAL = 'The employee sends a request "Trip", the manager approves it. The employee then sees it as approved, a guest sees no request.';
let proc, base, dataDir, good, bad, once;

// The scripted agent: what it did goes to the server as the CLI's stream, with the answers of the browser.
const AGENT = `
const fs = require('fs'), { spawn } = require('child_process');
const argv = process.argv.slice(2), arg = (n) => argv[argv.indexOf(n) + 1];
let prompt = ''; process.stdin.on('data', (c) => { prompt += c; }).on('end', async () => {
  const out = (o) => process.stdout.write(JSON.stringify({ session_id: 'f', ...o }) + '\\n');
  fs.appendFileSync(process.env.AGENT_LOG, JSON.stringify({ prompt, resumed: argv.includes('--resume') }) + '\\n');
  const cfg = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8')).mcpServers.playwright;
  const p = spawn(cfg.command, cfg.args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const wait = new Map(); let n = 0;
  require('readline').createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); if (wait.has(m.id)) wait.get(m.id)(m); });
  const rpc = (method, params) => new Promise((r) => { const id = ++n; wait.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n'); });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a', version: '1' } });
  out({ type: 'system', subtype: 'init' });
  const tool = async (name, input) => {
    const id = 't' + n; out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'mcp__playwright__' + name, input }] } });
    const r = (await rpc('tools/call', { name, arguments: input })).result;
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: r.content }] } });
    return r.content.map((c) => c.text).join('\\n');
  };
  const url = prompt.match(/PAGE UNDER TEST: (\\S+)/)[1], title = 'Trip ' + prompt.match(/contains the tag (\\w+)/)[1];
  await tool('browser_navigate', { url });
  await tool('browser_type', { element: 'Title', target: "getByLabel('Title')", text: title });
  await tool('browser_click', { element: 'Send request', target: "getByRole('button', { name: 'Send request' })" });
  await tool('browser_switch_user', { user: 'manager' });
  await tool('browser_navigate', { url });
  await tool('browser_click', { element: 'Approve', target: "getByRole('button', { name: 'Approve " + title + "' })" });
  await tool('browser_switch_user', { user: 'employee' });
  const after = await tool('browser_navigate', { url });
  await tool('browser_switch_user', { user: 'guest' });
  await tool('browser_navigate', { url });
  p.stdin.end();
  const ok = after.includes(title + ': approved'), state = title + (ok ? ': approved' : ': waiting');
  const text = 'STATUS: ' + (ok ? 'VERIFIED' : 'FAILED') + '\\n--- TREŚĆ ---\\n## Steps\\n[s1] PASS — employee: button "Send request" → "' + title + ': waiting"\\n[s2] PASS — manager: button "Approve ' + title + '" → "' + title + ': approved"\\n## Checks\\n[a1] ' + (ok ? 'PASS' : 'FAIL') + ' — employee: the list shows "' + state + '" (after s2)\\n[a2] PASS — guest: the page shows "Sign in to see requests" (after s2)\\n## Findings\\n' + (ok ? 'None' : '1. The employee is not told of the approval (a1)') + '\\n--- KONIEC TREŚCI ---';
  out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  out({ type: 'result', result: text, total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } });
});`;

const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};
const agents = () => { try { return fs.readFileSync(path.join(dataDir, 'agent.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch (_) { return []; } };
const filesWith = (dir, text) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => { const p = path.join(dir, e.name); return e.isDirectory() ? filesWith(p, text) : e.name !== 'agent.jsonl' && fs.readFileSync(p).includes(text) ? [p] : []; });
async function run(url) {
  const s = await call('POST', '/api/runs', { agent: 'uitest', url, ticket: GOAL, ...USERS });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  for (const end = Date.now() + 60000; Date.now() < end;) {
    const r = (await call('GET', '/api/runs/' + s.data.id)).data;
    if (r.meta && r.meta.finishedAt) return r;
    await new Promise((ok) => setTimeout(ok, 200));
  }
  throw new Error('the run did not finish');
}

before(async () => {
  if (skip) return;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ui-users-'));
  fs.writeFileSync(path.join(dataDir, 'agent.js'), AGENT);
  fs.writeFileSync(path.join(dataDir, 'mini-mcp'), `#!${process.execPath}\nrequire(${JSON.stringify(path.join(__dirname, 'fixtures', 'mini-browser-mcp.js'))});\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dataDir, 'bugs.json'), '[]');
  good = await approvals.start();
  bad = await approvals.start({ bugs: ['silent'] });
  once = await approvals.start({ bugs: ['silent'], oneUse: true });
  // A generated test that failed, for the self-heal: its scenario is walked again.
  const old = (id, m) => fs.writeFileSync(path.join(dataDir, 'runs', id + '.json'), JSON.stringify({ meta: { id, status: 'done', startedAt: 1, finishedAt: 2, notes: '', ...m }, events: [] }));
  fs.mkdirSync(path.join(dataDir, 'runs'), { recursive: true });
  old('old-ui', { agent: 'uitest', url: good.url, ticket: GOAL });
  old('old-test', { agent: 'autotest', stack: 'ts-playwright', url: good.url, ticket: GOAL, source: 'old-ui', testRun: { state: 'failed' } });
  const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: p } = /** @type {any} */ (s.address()); s.close(() => r(p)); }); });
  base = 'http://127.0.0.1:' + port;
  proc = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PORT: String(port), QA_DATA_DIR: dataDir, QA_SOURCES_FILE: '', JIRA_SYNC_MINUTES: '999999',
    QA_CLAUDE_CMD: path.join(dataDir, 'agent.js'), AGENT_LOG: path.join(dataDir, 'agent.jsonl'), QA_PLAYWRIGHT_MCP_BIN: path.join(dataDir, 'mini-mcp'), QA_VERIFIER: '0', QA_UI_VERIFY: '0' } });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(undefined); } });
    proc.on('exit', (code) => reject(new Error('server exited early: ' + code)));
  });
});
after(async () => {
  if (proc) proc.kill();
  for (const s of [good, bad, once]) if (s) await s.stop();
  if (dataDir) try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* temp */ }
});

test('one sends, another approves, a visitor looks; the FAIL is reproduced and no login is kept', { skip, timeout: 120000 }, async () => {
  assert.equal((await call('POST', '/api/runs', { agent: 'uitest', url: bad.url, ticket: GOAL, ...USERS, users: [{ label: 'Employee' }] })).status, 400);
  const r = await run(bad.url), m = r.meta;
  if (process.env.DEBUG_RUN) console.log(r.events.map((e) => e.text).join('\n'), m);
  assert.match(m.reportStatus, /^FAILED/);
  assert.deepEqual(m.users, ['employee', 'manager', 'guest']);
  assert.deepEqual(m.preflight.users, [{ label: 'employee', signedIn: true }, { label: 'manager', signedIn: true }, { label: 'guest', signedIn: false }]);
  assert.match(agents()[0].prompt, /- manager: user name marek, .*already signed in/);
  assert.deepEqual(bad.requests.map((q) => [q.by, q.state]), [['anna', 'approved'], ['anna', 'approved']], 'once by the agent, once by the replay');
  assert.deepEqual([m.nav.users, m.nav.switches, m.nav.errors], [3, 3, 0]);
  assert.ok(m.replay.some((s) => /^manager: Click Approve/.test(s.what)), JSON.stringify(m.replay));
  assert.deepEqual([m.confirm.ran, m.confirm.of, m.confirm.fails[0].result], [7, 7, 'reproduced'], JSON.stringify(m.confirm));
  assert.deepEqual(m.a11y.pages.map((p) => p.path), ['/ (employee)', '/ (manager)', '/ (guest)']);
  const kept = JSON.stringify(r);
  for (const u of Object.values(approvals.USERS)) { assert.ok(!kept.includes(u.password)); assert.deepEqual(filesWith(dataDir, u.password), []); }
  assert.deepEqual(filesWith(dataDir, '"sid"'), [], 'the session files are removed');
  assert.equal(bad.log.filter((l) => l === '- POST /login').length, 2, 'a session that still works is not made again');
});

// Vikunja, 2026-12-30: the agent's browser had used up the refresh token of the sign-in before the run, so the replay and
// the accessibility check met a page that no longer knew the user.
test('an application that takes each session only once: the replay and the accessibility check sign in again', { skip, timeout: 120000 }, async () => {
  const r = await run(once.url), m = r.meta;
  assert.deepEqual([m.confirm.ran, m.confirm.of, m.confirm.stop, m.confirm.fails[0].result], [7, 7, '', 'reproduced'], JSON.stringify(m.confirm));
  assert.ok(r.events.some((e) => /The session from before the run had ended: signed in again as (employee, manager|manager, employee)\./.test(e.text || '')));
  assert.equal(once.log.filter((l) => l === '- POST /login').length, 4, 'both users: before the run and for the replay, whose sessions the accessibility check goes on with');
  assert.deepEqual(m.a11y.pages.map((p) => p.path), ['/ (employee)', '/ (manager)', '/ (guest)']); assert.deepEqual(once.log.slice(-3).sort(), ['- GET /', 'anna GET /', 'marek GET /']);
  assert.deepEqual(filesWith(dataDir, '"sid"'), [], 'the session files are removed');
});

test('the accepted run is replayed with the same users and ends without the agent', { skip, timeout: 120000 }, async () => {
  const r = await run(good.url);
  assert.match(r.meta.reportStatus, /^VERIFIED/, JSON.stringify(r.meta.audit));
  assert.equal(require('../lib/ui-baseline').accept(path.join(dataDir, 'ui-baselines'), r.meta), true);
  const n = agents().length, again = await run(good.url);
  assert.equal(agents().length, n, 'no agent');
  assert.equal(again.meta.baseline.allHeld, true, JSON.stringify(again.meta.baseline));
  assert.deepEqual(good.requests.map((q) => q.state), ['approved', 'approved']);
});

test('self-heal walks the scenario again with every user; the integration API takes them too', { skip, timeout: 120000 }, async () => {
  const h = await call('POST', '/api/runs/old-test/self-heal', { action: 'redrive', ...USERS });
  assert.equal(h.status, 201, JSON.stringify(h.data));
  assert.deepEqual([h.data.users, h.data.selfHealOf], [['employee', 'manager', 'guest'], 'old-test']);
  assert.equal((await call('GET', '/api/runs/old-test')).data.meta.selfHealRun, h.data.id);
  const t = require('../lib/integration').TOOLS.find((x) => x.name === 'run_ui_test');
  assert.deepEqual(Object.keys(t.input.properties.users.items.properties), ['label', 'username', 'password']);
});
