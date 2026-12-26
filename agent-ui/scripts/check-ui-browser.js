#!/usr/bin/env node
// Does the browser the UI agent drives start here? Starts the Playwright MCP server as a run does and opens a page.
// No model, no tokens. Used before a paid run, so that it never pays for agents without a browser.
const http = require('http');
const { spawn } = require('child_process');
const { playwrightCommand } = require('../lib/playwright-cmd');

const srv = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<title>ok</title><h1>The browser works</h1>'); });
srv.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/`;
  const { command, args } = playwrightCommand(['--headless', '--isolated']);
  const p = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], cwd: require('os').tmpdir() });
  const end = (code, text) => { console.log(text); p.kill(); process.exit(code); };
  p.on('error', (e) => end(1, 'The browser server did not start: ' + e.message));
  p.on('exit', (c) => end(1, 'The browser server ended by itself, code ' + c));
  setTimeout(() => end(1, 'No answer in 90 seconds.'), 90000);
  const send = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(line); } catch (_) { continue; }
      if (m.id === 1) { send({ method: 'notifications/initialized' }); send({ id: 2, method: 'tools/call', params: { name: 'browser_navigate', arguments: { url } } }); }
      if (m.id === 2) { const t = JSON.stringify(m.result || m.error || ''); end(/The browser works|title: ok|Title: ok/i.test(t) && !(m.result || {}).isError ? 0 : 1, t.slice(0, 600)); }
    }
  });
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } } });
});
