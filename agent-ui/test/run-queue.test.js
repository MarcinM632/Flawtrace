// The local run limit, through the real server: a run over QA_MAX_PARALLEL_RUNS waits, the run list says it is queued
// and at which place, and it starts by itself when the run before it ends.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');
let proc, base;
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const call = async (method, p, body) => { const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, data: await res.json() }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-queue-'));
  fs.mkdirSync(path.join(dataDir, 'runs'));
  fs.writeFileSync(path.join(dataDir, 'bugs.json'), '[]');
  fs.writeFileSync(path.join(dataDir, 'jira-sync.json'), JSON.stringify({ lastTry: Date.now(), lastOk: Date.now(), lastComments: Date.now(), added: 0, found: 0, error: '' }));
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  proc = spawn(process.execPath, ['server.js'], { cwd: APP, env: { ...process.env, PORT: String(port), QA_DATA_DIR: dataDir, QA_SOURCES_FILE: '', QA_API_KEY: 'k', JIRA_SYNC_MINUTES: '999999',
    QA_CLAUDE_CMD: path.join(__dirname, 'fixtures', 'fake-claude.js'), FAKE_CLAUDE_DELAY_MS: '1500', QA_MAX_PARALLEL_RUNS: '1', QA_SLOT_POLL_MS: '100', QA_VERIFIER: '0', QA_OSV: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (code) => reject(new Error('server exited early: ' + code)));
  });
});
after(() => { if (proc) proc.kill(); });

test('a run over the limit is listed as queued with its place, then runs when the first one ends', async () => {
  const a = await call('POST', '/api/runs', { agent: 'static', ticket: 'QUEUE-1 first task' });
  const b = await call('POST', '/api/runs', { agent: 'static', ticket: 'QUEUE-2 second task' });
  assert.equal(a.status, 201); assert.equal(b.status, 201);
  let list = [];
  for (let i = 0; i < 30; i++) { list = (await call('GET', '/api/runs')).data; if (list.find((r) => r.id === b.data.id).queued) break; await sleep(50); }
  assert.deepEqual(list.find((r) => r.id === b.data.id).queued, { reason: 'slot', place: 1, limit: 1 });
  assert.equal(list.find((r) => r.id === a.data.id).queued, undefined, 'the first run holds the slot');
  for (let i = 0; i < 200; i++) { list = (await call('GET', '/api/runs')).data; if (list.every((r) => r.status !== 'running')) break; await sleep(100); }
  const second = list.find((r) => r.id === b.data.id);
  assert.notEqual(second.status, 'running', 'the queued run started and finished');
  assert.equal(second.queued, undefined);
});
