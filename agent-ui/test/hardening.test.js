// The local server against other web sites, broken requests, half-written files and agents that outlive their time limit.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { refusal } = require('../lib/local-guard');
const { safeWrite, keepDamaged } = require('../lib/safe-write');
const { killTree } = require('../lib/kill-tree');

const APP = path.resolve(__dirname, '..');
let proc, port, dir;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-hard-'));
  fs.mkdirSync(path.join(dir, 'knowledge'));
  fs.writeFileSync(path.join(dir, 'sources.json'), JSON.stringify({ knowledgeDir: path.join(dir, 'knowledge') }));
  fs.writeFileSync(path.join(dir, 'bugs.json'), '[{"id":"half');
  port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  proc = spawn(process.execPath, ['server.js'], { cwd: APP, env: { ...process.env, PORT: String(port), QA_DATA_DIR: dir, QA_SOURCES_FILE: '', QA_PUBLIC_URL: '', QA_ALLOWED_HOSTS: '', JIRA_SYNC_MINUTES: '999999', QA_HEDGE_GUARD: '0' }, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (c) => reject(new Error('server exited early: ' + c)));
  });
});
after(() => { if (proc) proc.kill(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* temp */ } });

// Raw http: fetch does not let a test set Host or Origin.
const call = (method, p, headers = {}, body = '') => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, text: s })); });
  r.on('error', reject); r.end(body);
});
const own = () => `http://127.0.0.1:${port}`;

test('another site cannot post to the local app; its own page and tools can', async () => {
  const post = (h) => call('POST', '/api/release-watch/ack', { 'content-type': 'text/plain', ...h }, '{}');
  assert.equal((await post({ origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ origin: 'null' })).status, 403);
  assert.equal((await post({ origin: `http://127.0.0.1:${port + 1}` })).status, 403, 'another local app is another origin');
  assert.equal((await post({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' })).status, 403);
  assert.equal((await post({ origin: own() })).status, 200);
  assert.equal((await post({})).status, 200, 'curl and scripts send no Origin');
});

test('a rebound host name reads nothing, in particular no API key', async () => {
  for (const p of ['/api/sources', '/api/integration', '/api/llm', '/api/runs']) {
    const r = await call('GET', p, { host: 'evil.example' });
    assert.equal(r.status, 403, p);
    assert.doesNotMatch(r.text, /"key"/);
  }
  assert.equal((await call('GET', '/api/runs', { host: `localhost:${port}` })).status, 200);
});

test('the keyed integration API is still reachable through a tunnel', async () => {
  assert.equal((await call('GET', '/api/v1/runs', { host: 'abc.tunnel.example' })).status, 401);
  assert.equal((await call('GET', '/api/v1/openapi.json', { host: 'abc.tunnel.example' })).status, 200);
});

test('guard rules: public address, extra hosts, network bind, links to a report', () => {
  const req = (h, method = 'GET') => ({ method, headers: h });
  assert.equal(refusal(req({ host: 'qa.example', origin: 'https://qa.example' }, 'POST'), '/api/runs', { publicUrl: 'https://qa.example' }), '');
  assert.equal(refusal(req({ host: 'box.lan:4317' }), '/api/runs', { allowedHosts: 'box.lan' }), '');
  assert.equal(refusal(req({ host: '[::1]:4317' }), '/api/runs'), '');
  assert.equal(refusal(req({ host: '10.0.0.5:4317' }), '/api/runs', { bind: '0.0.0.0' }), '');
  assert.match(refusal(req({ host: '10.0.0.5:4317', origin: 'https://evil.example' }, 'POST'), '/api/runs', { bind: '0.0.0.0' }), /Cross-site/);
  const link = { host: 'localhost:4317', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' };
  assert.equal(refusal(req(link), '/api/runs/x/report.md'), '');
  assert.match(refusal(req(link, 'POST'), '/api/runs'), /Cross-site/);
});

test('a body that is not an object and a malformed address are client errors, not crashes', async () => {
  for (const p of ['/api/runs', '/api/bugs', '/api/fulltest', '/api/prompt-engineer', '/api/environment']) {
    const r = await call('POST', p, { 'content-type': 'application/json' }, 'null');
    assert.ok(r.status >= 400 && r.status < 500, `${p}: ${r.status} ${r.text}`);
    assert.doesNotMatch(r.text, /Cannot read properties/);
  }
  assert.equal((await call('GET', '/api/run-summary/%E0%A4%A')).status, 400);
});

test('a damaged bug registry is kept aside before anything can overwrite it', () => {
  const copy = fs.readdirSync(dir).find((f) => f.startsWith('bugs.json.damaged-'));
  assert.ok(copy);
  assert.equal(fs.readFileSync(path.join(dir, copy), 'utf8'), '[{"id":"half');
  assert.equal(keepDamaged(path.join(dir, 'missing.json')), '');
});

test('safeWrite replaces the whole file and a failed write leaves the old one intact', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-sw-'));
  const f = path.join(d, 'x.json');
  safeWrite(f, 'one'); safeWrite(f, 'two');
  const real = fs.renameSync;
  fs.renameSync = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  try { assert.throws(() => safeWrite(f, 'three'), /disk full/); } finally { fs.renameSync = real; }
  assert.equal(fs.readFileSync(f, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(d), ['x.json'], 'no temporary files left');
  fs.rmSync(d, { recursive: true, force: true });
});

test('killTree ends a process on this platform, and no lib calls taskkill without checking the platform', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  const gone = new Promise((r) => child.on('exit', r));
  killTree(child);
  let timer;
  try { await Promise.race([gone, new Promise((_, j) => { timer = setTimeout(() => j(new Error('still running')), 10000); })]); } finally { clearTimeout(timer); child.kill(); }
  for (const f of fs.readdirSync(path.join(APP, 'lib')).filter((n) => n.endsWith('.js') && n !== 'kill-tree.js')) {
    fs.readFileSync(path.join(APP, 'lib', f), 'utf8').split('\n').forEach((line, i) => {
      if (/spawn\('taskkill'/.test(line)) assert.match(line, /win32|if \(win\)/, `${f}:${i + 1}`);
    });
  }
});
