// The report language of the workspace: English adds nothing to the agent's system prompt; another language from the
// list adds one directive at its end, and that is what a real run hands to the agent.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-lang-'));
let proc, base;
const log = path.join(dataDir, 'prompts.jsonl');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const call = async (method, p, body) => { const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, data: await res.json() }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  fs.mkdirSync(path.join(dataDir, 'runs'));
  fs.writeFileSync(path.join(dataDir, 'bugs.json'), '[]');
  fs.writeFileSync(path.join(dataDir, 'jira-sync.json'), JSON.stringify({ lastTry: Date.now(), lastOk: Date.now(), lastComments: Date.now(), added: 0, found: 0, error: '' }));
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  proc = spawn(process.execPath, ['server.js'], { cwd: APP, env: { ...process.env, PORT: String(port), QA_DATA_DIR: dataDir, QA_SOURCES_FILE: '', QA_API_KEY: 'k', JIRA_SYNC_MINUTES: '999999', QA_LLM: '',
    QA_CLAUDE_CMD: path.join(__dirname, 'fixtures', 'fake-claude.js'), FAKE_CLAUDE_LOG: log, QA_VERIFIER: '0', QA_OSV: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 60000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (code) => reject(new Error('server exited early: ' + code)));
  });
});
after(() => { if (proc) proc.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const runOnce = async (ticket) => {
  const r = await call('POST', '/api/runs', { agent: 'static', ticket });
  assert.equal(r.status, 201);
  for (let i = 0; i < 300; i++) { const l = (await call('GET', '/api/runs')).data; if (l.find((x) => x.id === r.data.id).status !== 'running') break; await sleep(100); }
  const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return rows.filter((x) => x.prompt.includes(ticket)).pop();
};

test('English is the default and adds nothing; the list is offered', async () => {
  const v = (await call('GET', '/api/llm')).data;
  assert.equal(v.reportLanguage, 'en');
  assert.ok(v.reportLanguages.some((l) => l.id === 'pl' && l.label === 'Polish'));
  const row = await runOnce('LANG-1 first task');
  assert.ok(row.system.length > 100, 'the system prompt file was read');
  assert.doesNotMatch(row.system, /# Report language/);
  assert.doesNotMatch(row.prompt, /# Report language/);
});

test('an unknown language is refused and nothing changes', async () => {
  for (const l of ['xx', 'constructor', '__proto__', ['pl']]) {
    const r = await call('POST', '/api/llm', { provider: 'claude-cli', reportLanguage: l });
    assert.equal(r.status, 400, JSON.stringify(l));
  }
  assert.equal((await call('GET', '/api/llm')).data.reportLanguage, 'en');
});

test('Polish: the run hands the agent the directive at the end of its system prompt', async () => {
  const r = await call('POST', '/api/llm', { provider: 'claude-cli', reportLanguage: 'pl' });
  assert.equal(r.status, 200);
  assert.equal(r.data.reportLanguage, 'pl');
  const row = await runOnce('LANG-2 second task');
  assert.match(row.system, /# Report language\nThis workspace reads its reports in Polish\./);
  assert.ok(row.system.trimEnd().endsWith('test names stay in English.'), 'the directive closes the system prompt');
  assert.match(row.system, /STATUS, Verdict, TASK OK/);
  assert.ok(row.prompt.trimEnd().endsWith('test names stay in English.'), 'the task text, which says English, is followed by the directive');
  const back = await call('POST', '/api/llm', { provider: 'claude-cli', reportLanguage: 'en' });
  assert.equal(back.data.reportLanguage, 'en');
});
