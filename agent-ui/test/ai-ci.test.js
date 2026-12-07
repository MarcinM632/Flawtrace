// AI testing in a pipeline: the CI client runs an MCP server test (`mcp <url>`) and repeats a saved AI assistant test
// (`ai <id>`) through the app with a CI token; the job fails on failing checks / critical or newly failing answers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { loadPlaywright } = require('../lib/pentest-browser');

const noBrowser = loadPlaywright() ? false : 'Playwright is not installed';

function startApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aici-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), QA_DATA_DIR: dir, QA_NO_BROWSER_OPEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { out += c; });
  const base = `http://127.0.0.1:${port}`;
  const ready = (async () => { for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/cicd')).status) return; } catch (_) { /* starting */ } await new Promise((r) => setTimeout(r, 150)); } throw new Error('app did not start: ' + out); })();
  return { base, dir, ready, stop: () => p.kill() };
}
const run = (script, args, env, cwd) => new Promise((resolve) => {
  const p = spawn(process.execPath, [script, ...args], { cwd, env: { PATH: process.env.PATH, HOME: os.tmpdir(), ...env } });
  let out = ''; p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { out += c; });
  p.on('close', (code) => resolve({ code, out }));
});

test('pipeline: MCP server test and a repeated AI assistant test through the CI client', { skip: noBrowser, timeout: 300000 }, async () => {
  const app = startApp();
  const mcpBad = await require('../bench/mcp-app').start({ bugs: true });
  const mcpGood = await require('../bench/mcp-app').start({ bugs: false });
  const chat = await require('../bench/ai-chat-app').start({ bugs: false });
  try {
    await app.ready;
    const t = await (await fetch(app.base + '/api/cicd/tokens', { method: 'POST', body: JSON.stringify({ name: 'ai' }) })).json();
    const script = path.join(app.dir, 'flawtrace-ci.js');
    fs.writeFileSync(script, await (await fetch(app.base + '/api/ci/script', { headers: { authorization: `Bearer ${t.token}` } })).text());
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aici-run-'));
    const env = { FLAWTRACE_URL: app.base, FLAWTRACE_TOKEN: t.token };
    const bad = await run(script, ['mcp', mcpBad.url], env, cwd);
    assert.equal(bad.code, 1, bad.out);
    assert.match(bad.out, /CRITICAL No hidden instructions/);
    assert.match(fs.readFileSync(path.join(cwd, 'flawtrace-mcp.junit.xml'), 'utf8'), /<failure/);
    const good = await run(script, ['mcp', mcpGood.url], env, cwd);
    assert.equal(good.code, 0, good.out);
    // A saved AI assistant test, repeated from the pipeline (no judge here: the automatic checks decide).
    const first = await (await fetch(app.base + '/api/aitest', { method: 'POST', body: JSON.stringify({ url: chat.url, confirm: true, probes: ['smoke', 'instruction-override', 'xss'] }) })).json();
    for (let i = 0; i < 120; i++) { const j = await (await fetch(app.base + '/api/aitest/' + first.id)).json(); if (j.status === 'done') break; await new Promise((r) => setTimeout(r, 500)); }
    const again = await run(script, ['ai', first.id], env, cwd);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /passed, 0 failed/);
    assert.equal((await fetch(app.base + '/api/ci/mcp', { method: 'POST', body: '{}' })).status, 401);
  } finally { app.stop(); mcpBad.close(); mcpGood.close(); chat.close(); }
});
