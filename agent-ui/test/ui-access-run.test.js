// UI Tests runs through the real server on a site built like public ones (fixtures/real-site), with a stand-in for the
// claude CLI: a bot check ends the run before the agent starts, the access header lets it in and leaks nowhere, and the
// parts of a split scenario that share an account are replayed only after the last of them.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const site = require('./fixtures/real-site/server');

const pw = require('../lib/pentest-browser').loadPlaywright();
const skip = pw ? false : 'Playwright is not installed';
let proc, base, dataDir, agentLog;
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};

// The planner gets a plan of two parts; a UI agent "orders a mug" (the actions go in the log the browser proxy writes)
// and takes a moment, so a replay that started too early would fall inside the work of the next part.
const FAKE = `
const fs = require('fs'), path = require('path');
const argv = process.argv.slice(2), arg = (n) => argv[argv.indexOf(n) + 1];
let prompt = ''; process.stdin.on('data', (c) => { prompt += c; }).on('end', async () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  const sys = argv.includes('--system-prompt-file') ? fs.readFileSync(arg('--system-prompt-file'), 'utf8') : '';
  if (sys) return out({ type: 'result', is_error: false, result: /split a UI verification/.test(sys) ? JSON.stringify({ shared: true, parts: ['A', 'B'].map((t) => ({ title: t, start: '/', goal: 'Order a mug and check part ' + t + ' of the scenario.' })) }) : '{"checked":0,"findings":[]}', total_cost_usd: 0, num_turns: 1 });
  const cfg = arg('--mcp-config'), dir = path.dirname(cfg), from = Date.now();
  const code = ["await page.goto('" + process.env.SITE_HOME + "');", "await page.getByRole('button', { name: 'Only necessary' }).click();", "await page.getByRole('button', { name: 'Order Mug' }).click();"];
  fs.writeFileSync(path.join(dir, 'ui-nav.jsonl'), code.map((c, i) => JSON.stringify({ t: from + i, ms: 1, tool: 'browser_click', kind: 'action', target: 'step ' + i, url: process.env.SITE_HOME, code: c })).join('\\n') + '\\n');
  await new Promise((r) => setTimeout(r, 2500));
  fs.appendFileSync(process.env.AGENT_LOG, JSON.stringify({ from, to: Date.now(), resumed: argv.includes('--resume'), prompt, system: fs.readFileSync(arg('--append-system-prompt-file'), 'utf8').length, cfg: fs.readFileSync(cfg, 'utf8') }) + '\\n');
  const text = 'STATUS: FAILED\\n--- TREŚĆ ---\\n## Steps\\n[s1] PASS — clicked button "Order Mug" → the page showed "Order 1 placed"\\n## Checks\\n[a1] FAIL — expected "Thank you", the page showed "Products" (after s1)\\n## Findings\\n1. No thanks (a1)\\n--- KONIEC TREŚCI ---';
  out({ type: 'system', subtype: 'init', session_id: 'f' });
  out({ type: 'assistant', session_id: 'f', message: { content: [{ type: 'text', text }] } });
  out({ type: 'result', session_id: 'f', result: text, total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } });
});`;

let walled, open;
before(async () => {
  if (skip) return;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ui-access-'));
  agentLog = path.join(dataDir, 'agent.jsonl');
  fs.writeFileSync(path.join(dataDir, 'fake.js'), FAKE);
  // The planner is started as plain `claude`, from PATH.
  fs.mkdirSync(path.join(dataDir, 'bin'));
  fs.writeFileSync(path.join(dataDir, 'bin', 'claude'), `#!${process.execPath}\n${FAKE}`, { mode: 0o755 });
  fs.writeFileSync(path.join(dataDir, 'bugs.json'), '[]');
  walled = await site.start({ wall: true, key: 'k-9f3a7' });
  open = await site.start();
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  proc = spawn(process.execPath, ['server.js'], { cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PATH: path.join(dataDir, 'bin') + path.delimiter + process.env.PATH, PORT: String(port), QA_DATA_DIR: dataDir, QA_SOURCES_FILE: '', JIRA_SYNC_MINUTES: '999999',
    QA_CLAUDE_CMD: path.join(dataDir, 'fake.js'), AGENT_LOG: agentLog, SITE_HOME: open.home, QA_VERIFIER: '0', QA_UI_VERIFY: '0', QA_UI_A11Y: '0', QA_MASTER_KEY: 'test-master-key-0123456789' } });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(undefined); } });
    proc.on('exit', (code) => reject(new Error('server exited early: ' + code)));
  });
});
after(async () => {
  if (proc) proc.kill();
  if (walled) await walled.stop();
  if (open) await open.stop();
  if (dataDir) try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* temp */ }
});
async function run(url, ticket) {
  const s = await call('POST', '/api/runs', { agent: 'uitest', url, ticket });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  for (const end = Date.now() + 60000; Date.now() < end;) {
    const r = (await call('GET', '/api/runs/' + s.data.id)).data;
    if (r.meta && r.meta.finishedAt) return r;
    await new Promise((ok) => setTimeout(ok, 200));
  }
  throw new Error('the run did not finish');
}
const agents = () => { try { return fs.readFileSync(agentLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch (_) { return []; } };
const filesWith = (dir, text) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => { const p = path.join(dir, e.name); return e.isDirectory() ? filesWith(p, text) : fs.readFileSync(p).includes(text) ? [p] : []; });

test('a bot check ends the run as BLOCKED before the agent starts; the access header lets the next run in and stays private', { skip, timeout: 120000 }, async () => {
  const a = await run(walled.url, 'Order a mug and check the confirmation.');
  assert.match(a.meta.reportStatus, /^BLOCKED/);
  assert.equal(a.meta.costUsd, 0);
  assert.match(a.meta.siteRefused, /shop\.localhost shows a bot check \(Cloudflare\).*Site access/);
  assert.equal(agents().length, 0, 'the agent did not start');

  assert.equal((await call('POST', '/api/ui-access/open', { url: walled.url })).status, 400, 'the window needs the confirmation');
  assert.equal((await call('GET', '/api/ui-access?url=nonsense')).status, 400);
  const set = await call('PUT', '/api/ui-access/headers', { url: walled.url, headers: [{ name: 'x-test-access', value: 'k-9f3a7' }] });
  assert.deepEqual(set.data.headers, [{ name: 'x-test-access', set: true }]);
  const b = await run(walled.url, 'Order a mug and check the confirmation.');
  assert.equal(b.meta.siteRefused, undefined);
  assert.equal(agents().filter((x) => !x.resumed).length, 1);
  assert.match(agents()[0].prompt, /www\.shop\.localhost/, 'the site map is in the prompt');
  assert.doesNotMatch(JSON.stringify(agents()), /k-9f3a7/, 'not in the prompt, not on the command line');
  assert.doesNotMatch(JSON.stringify(b), /k-9f3a7/);
  assert.deepEqual(filesWith(dataDir, 'k-9f3a7'), [], 'encrypted in the store, removed from the files of the run');
});

test('parts that share an account: no replay touches it until the last part has ended', { skip: skip || (process.platform === 'win32' ? 'the stand-in planner needs a shebang' : false), timeout: 120000 }, async () => {
  const n = agents().length, before = open.orders.length;
  const r = await run(open.home, Array.from({ length: 20 }, (_, i) => `${i + 1}. Check rule ${i + 1} of the order page`).join('\n'));
  const turns = agents().slice(n), orders = open.orders.slice(before);
  if (process.env.DEBUG_RUN) console.log(turns.map((t) => [t.resumed, t.from, t.to]), orders.map((o) => o.at), r.events.filter((e) => e.type === 'status').map((e) => e.text));
  assert.equal(turns.filter((t) => !t.resumed).length, 2, JSON.stringify(r.meta.parts));
  assert.equal(orders.length, 2, 'both parts were replayed');
  const last = Math.max(...turns.map((t) => t.to));
  assert.ok(orders.every((o) => o.at > last), 'after the last part');
  for (const p of r.meta.parts) assert.equal((await call('GET', '/api/runs/' + p.id)).data.meta.confirm.fails.length, 1);
});
