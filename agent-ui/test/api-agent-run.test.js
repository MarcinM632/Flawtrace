// A QA MCP run on the user's own API key (built-in agent loop), through the real server, with a fake provider instead of
// an AI. Checks: the loop starts the real tool servers, a tool call is run and logged, the report is extracted, the run
// ends, and with a missing key the run fails with a clear message instead of falling back to Claude Code.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');
const TOKEN = 'gateway-token-0123456789abcdef0123';
let proc, base, dataDir, fake, fakeBase, requests = [];
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

before(async () => {
  fake = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const j = JSON.parse(b || '{}'); requests.push(j);
      const lastIsToolResult = Array.isArray(j.messages.at(-1).content) && j.messages.at(-1).content[0].type === 'tool_result';
      const status = (j.tools || []).find((t) => /general_get_status$/.test(t.name));
      res.writeHead(200, { 'content-type': 'application/json' });
      if (!lastIsToolResult && status) {
        return res.end(JSON.stringify({ content: [{ type: 'tool_use', id: 'tu1', name: status.name, input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 10 } }));
      }
      res.end(JSON.stringify({ content: [{ type: 'text', text: 'STATUS: OK\n--- TREŚĆ ---\nFake report from the API loop\n--- KONIEC TREŚCI ---' }], stop_reason: 'end_turn', usage: { input_tokens: 120, output_tokens: 20 } }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakeBase = 'http://127.0.0.1:' + fake.address().port;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-api-loop-'));
  fs.mkdirSync(path.join(dataDir, 'runs'));
  fs.writeFileSync(path.join(dataDir, 'bugs.json'), '[]');
  fs.writeFileSync(path.join(dataDir, 'jira-sync.json'), JSON.stringify({ lastTry: Date.now(), lastOk: Date.now(), lastComments: Date.now(), added: 0, found: 0, error: '' }));
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  proc = spawn('node', ['server.js'], { cwd: APP, env: { ...process.env, PORT: String(port), QA_DATA_DIR: dataDir, QA_API_KEY: 'k', JIRA_SYNC_MINUTES: '999999', QA_VERIFIER: '0', QA_HOSTED: '1', QA_GATEWAY_TOKEN: TOKEN, QA_GUARD_ALLOW_LOOPBACK: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (code) => reject(new Error('server exited early: ' + code)));
  });
});
after(() => { if (proc) proc.kill(); if (fake) fake.close(); try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* temp */ } });

const H = { 'x-flawtrace-gateway': TOKEN };
const get = (p) => fetch(base + p, { headers: H });
const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...H }, body: JSON.stringify(b) });
async function finished(id) {
  let run;
  for (let i = 0; i < 120; i++) {
    run = await (await get('/api/runs/' + id)).json();
    if (run.meta.status !== 'running') return run;
    await new Promise((r) => setTimeout(r, 500));
  }
  return run;
}

test('setup: a test environment API is connected (Petstore spec, nothing is called)', async () => {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'petstore.json'), 'utf8');
  const up = await post('/api/sources/specs/upload', { name: 'petstore', text });
  assert.equal(up.status, 200, await up.clone().text());
  const sv = await post('/api/sources', { api: { baseUrl: 'http://127.0.0.1:9', readOnly: true } });
  assert.equal(sv.status, 200, await sv.clone().text());
});

test('hosted mode lists only API-key providers', async () => {
  const v = await (await get('/api/llm')).json();
  assert.equal(v.hosted, true);
  assert.ok(v.providers.length >= 4);
  assert.ok(!v.providers.some((p) => p.id === 'claude-cli' || p.id === 'acp'));
  const bad = await post('/api/llm', { provider: 'claude-cli' });
  assert.equal(bad.status, 400);
});

test('without a key the run fails clearly and does not fall back to Claude Code', async () => {
  const start = await post('/api/runs', { agent: 'qamcp', ticket: 'Check the status of the test environment' });
  assert.equal(start.status, 201, await start.clone().text());
  const run = await finished((await start.json()).id);
  assert.equal(run.meta.status, 'failed');
  assert.match(run.meta.error, /No API key/);
  assert.equal(run.meta.skills, undefined, 'a run whose agent never worked gets no skills record (it would read as a miss)');
});

test('QA MCP runs on the API loop: tools started, call logged, report extracted', async () => {
  const set = await post('/api/llm', { provider: 'anthropic', model: 'fake-model', baseUrl: fakeBase, key: 'sk-test-123' });
  assert.equal(set.status, 200, await set.clone().text());
  requests = [];
  const start = await post('/api/runs', { agent: 'qamcp', ticket: 'Check the status of the test environment' });
  assert.equal(start.status, 201, await start.clone().text());
  const run = await finished((await start.json()).id);
  const log = run.events.map((e) => `${e.type}:${e.text}`).join('\n');
  assert.equal(run.meta.status, 'done', log + '\n' + run.meta.error);
  assert.match(log, /Running on your own API key/);
  assert.ok(run.events.some((e) => /general_get_status/.test(e.text)), log);
  assert.match(run.meta.report, /Fake report from the API loop/);
  assert.ok(requests.length >= 2);
  assert.ok(requests[0].tools.length > 0, 'the model got tools');
  assert.ok(!JSON.stringify(run).includes('sk-test-123'), 'the key is never in a run');
  assert.ok(run.meta.usage && run.meta.usage.input > 0);
});

test('Static (and every agent without the test API) gets the sources tools on the API loop', async () => {
  // Before the fix these agents ran on an API key with no tool server at all: no Jira, Confluence or knowledge base.
  requests = [];
  const start = await post('/api/runs', { agent: 'static', ticket: 'Review the task: the account is locked after 5 failed sign-ins' });
  assert.equal(start.status, 201, await start.clone().text());
  const run = await finished((await start.json()).id);
  const log = run.events.map((e) => `${e.type}:${e.text}`).join('\n');
  assert.match(log, /Running on your own API key/, log);
  assert.ok(requests.length >= 1, 'the model was asked');
  const names = (requests[0].tools || []).map((t) => t.name);
  for (const t of ['knowledge_list', 'knowledge_read', 'jira_get_issue', 'confluence_get_page']) assert.ok(names.some((n) => n.endsWith('sources__' + t)), `the model was offered ${t}: ${names.join(', ')}`);
  // The agent's own method (its CLAUDE.md) reaches the model on the API loop too, and the Skill tool names its skills.
  const system = typeof requests[0].system === 'string' ? requests[0].system : (requests[0].system || []).map((b) => b.text || '').join('\n');
  assert.match(system, /Load the skill `requirement-testability`/, 'the CLAUDE.md of the Static agent is in the system prompt');
  const skill = (requests[0].tools || []).find((t) => t.name === 'Skill');
  assert.ok(skill, 'the Skill tool is offered: ' + names.join(', '));
  for (const n of ['cross-source-consistency', 'requirement-testability', 'scenario-dry-run']) assert.match(skill.description, new RegExp('- ' + n + ': \\S'));
  assert.doesNotMatch(skill.description, /static-review/, 'a folder with only a validator script is no skill');
  // The fake model loaded no skill, and the run says so.
  assert.deepEqual(run.meta.skills.missing, ['cross-source-consistency', 'requirement-testability', 'scenario-dry-run']);
});

test('Autotests (they run code) are refused on a hosted deployment', async () => {
  const start = await post('/api/runs', { agent: 'autotest', ticket: 'Check that the pet can be added and read back' });
  // The run must start and then be refused by the hosted guard: a test that returned early on any other status
  // passed without checking anything.
  assert.equal(start.status, 201, await start.clone().text());
  const run = await finished((await start.json()).id);
  assert.equal(run.meta.status, 'failed');
  assert.match(run.meta.error, /not part of Flawtrace Cloud/);
});

test('settings: a backup provider and token budgets are saved, shown without keys, and validated', async () => {
  const set = await post('/api/llm', { provider: 'anthropic', model: 'fake-model', baseUrl: fakeBase, key: '', fallbacks: [{ provider: 'openai', model: 'gpt-backup', key: 'sk-backup-999' }], budget: { runTokens: 500000, dayTokens: 3000000, monthUsd: 250.555 } });
  assert.equal(set.status, 200, await set.clone().text());
  const v = await set.json();
  assert.deepEqual(v.budget, { runTokens: 500000, dayTokens: 3000000, monthUsd: 250.56 });
  assert.equal(v.fallbacks[0].provider, 'openai'); assert.equal(v.fallbacks[0].active, true); assert.equal(v.fallbacks[0].keySet, true);
  assert.ok(!JSON.stringify(v).includes('sk-backup-999'), 'the backup key is never returned');
  assert.equal((await post('/api/llm', { provider: 'anthropic', model: 'fake-model', fallbacks: [{ provider: 'openai', model: '' }] })).status, 400);
  assert.equal((await post('/api/llm', { provider: 'anthropic', model: 'fake-model', budget: { runTokens: -5 } })).status, 400);
  assert.equal((await post('/api/llm', { provider: 'anthropic', model: 'fake-model', budget: { monthUsd: -1 } })).status, 400);
  const sp = await (await get('/api/spend')).json();
  assert.equal(sp.limitUsd, 250.56); assert.equal(typeof sp.spentUsd, 'number');
  assert.equal((await post('/api/llm', { provider: 'anthropic', model: 'fake-model', budget: { monthUsd: 0 } })).status, 200);
});

test('daily token budget: once used up, a new run does not start and says why', async () => {
  // the earlier run used about 250 tokens; a daily limit below that blocks the next one
  assert.equal((await post('/api/llm', { provider: 'anthropic', model: 'fake-model', fallbacks: [], budget: { dayTokens: 100 } })).status, 200);
  const start = await post('/api/runs', { agent: 'qamcp', ticket: 'Check the status of the test environment' });
  const run = await finished((await start.json()).id);
  assert.equal(run.meta.status, 'failed');
  assert.match(run.meta.error, /daily token budget of this workspace is used up/);
  assert.equal((await post('/api/llm', { provider: 'anthropic', model: 'fake-model', budget: { dayTokens: 0 } })).status, 200);
});
