// Sygnały przeglądarki w UI Tests: proxy po każdej udanej akcji samo czyta konsolę i sieć (poza modelem i limitem),
// dokleja nowe błędy do odpowiedzi tej akcji i zapisuje je w dzienniku nawigacji; kontrola raportu pyta o te, których
// raport nie wyjaśnia (lib/ui-signals.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const sig = require('../lib/ui-signals');
const nav = require('../lib/ui-nav');

test('parsing the answers of the Playwright MCP server; each signal is reported once, after the action that caused it', () => {
  const con = 'Total messages: 2 (Errors: 2, Warnings: 0)\n\n[ERROR] Deprecated price format used @ http://h/products:33\n[ERROR] Failed to load resource: the server responded with a status of 500 @ http://h/api/stats:1\n[LOG] hi @ x';
  assert.deepEqual(sig.parseConsole(con), [{ text: 'Deprecated price format used', at: 'http://h/products:33' }]);
  const net = '### Result\n2. [GET] http://h/api/products => [200] OK\n4. [GET] http://h/api/stats => [500] Internal Server Error\n5. [POST] http://h/api/signup => [400] Bad Request\n\nNote: 1 static request not shown';
  assert.deepEqual(sig.parseNetwork(net).map((r) => [r.n, r.method, r.status]), [[4, 'GET', 500], [5, 'POST', 400]]);

  const t = sig.tracker();
  assert.equal(t.fresh('http://h/products', con, net).length, 3);
  assert.deepEqual(t.fresh('http://h/products', con, net), [], 'nothing new on the same page');
  const more = t.fresh('http://h/products', con + '\n[ERROR] Second one @ http://h/products:40', net + '\n7. [DELETE] http://h/api/x => [403] Forbidden');
  assert.deepEqual(more.map(sig.line), ['HTTP 403 DELETE /api/x (Forbidden)', 'console error: Second one']);
  assert.equal(t.fresh('http://h/other', '[ERROR] Deprecated price format used @ http://h/other:1', '').length, 1, 'a new page starts its console list again');
  assert.match(sig.note(more), /Browser signals after this action[\s\S]*HTTP 403 DELETE \/api\/x/);
  assert.equal(sig.note([]), '');
});

test('the report check asks only about serious signals it does not explain; probing reads (401 on /api/me) are left alone', () => {
  const signals = [
    { type: 'http', method: 'GET', url: 'http://h/api/me', status: 401, text: 'Unauthorized' },
    { type: 'http', method: 'POST', url: 'http://h/api/signup', status: 400, text: 'Bad Request' },
    { type: 'http', method: 'GET', url: 'http://h/api/stats', status: 500, text: 'Internal Server Error' },
    { type: 'console', text: 'TypeError: Cannot read properties of undefined (reading \'x\')' },
  ];
  assert.deepEqual(sig.unexplained('## Findings\nNone', signals), ['HTTP 400 POST /api/signup (Bad Request)', 'HTTP 500 GET /api/stats (Internal Server Error)', "console error: TypeError: Cannot read properties of undefined (reading 'x')"]);
  const explained = "## Browser signals\n- POST /api/signup 400 — finding 1\n- /api/stats 500 — expected: the test server has no stats\n- console TypeError: Cannot read — finding 1\n## Findings\n1. Saved! shown over a refused save (s4)";
  assert.deepEqual(sig.unexplained(explained, signals), []);
  const [issue] = sig.auditIssues('## Findings\nNone', signals);
  assert.equal(issue.code, 'ui-signal-unexplained');
  assert.match(issue.text, /3 failure/);
  assert.deepEqual(sig.auditIssues(explained, signals), []);
});

// A fake Playwright MCP server: a click on "Save" makes the next network read show a refused POST and a console error.
const FAKE = `
let saved = false;
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  const send = (text, extra = {}) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text }], ...extra } }) + '\\n');
  if (m.method !== 'tools/call') return process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }) + '\\n');
  const { name, arguments: a } = m.params;
  if (name === 'browser_console_messages') return send(saved ? '[ERROR] save failed: 400 @ https://t.example.com/form:9' : 'Total messages: 0');
  if (name === 'browser_network_requests') return send('1. [GET] https://t.example.com/api/me => [200] OK' + (saved ? '\\n2. [POST] https://t.example.com/api/save => [400] Bad Request' : ''));
  if (a && a.element === 'Save button') saved = true;
  send('- Page URL: https://t.example.com/form', a && a.element === 'missing' ? { isError: true } : {});
});`;

test('proxy: the signals of an action reach the agent in that action\'s answer and the navigation log, outside the budget', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sig-'));
  const server = path.join(dir, 'fake.js'); fs.writeFileSync(server, FAKE);
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'ui-budget-proxy.js'), path.join(dir, 'ui-limit.json'), '3', '20', 'https://t.example.com', '0', '0', '1', '--', process.execPath, server]);
  const got = [];
  let buf = '';
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const calls = [
    { name: 'browser_navigate', arguments: { url: 'https://t.example.com/form' } },
    { name: 'browser_click', arguments: { element: 'Save button', ref: 'e5' } },
    { name: 'browser_snapshot', arguments: {} },
    { name: 'browser_click', arguments: { element: 'missing', ref: 'e9' } },
  ];
  // One call at a time, as the agent makes them.
  for (const [i, c] of calls.entries()) {
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: c }) + '\n');
    for (let k = 0; k < 100 && got.length <= i; k++) await new Promise((r) => setTimeout(r, 20));
  }
  p.stdin.end(); p.kill();
  assert.deepEqual(got.map((m) => m.id), [1, 2, 3, 4], 'the agent gets exactly its own answers, in order');
  const text = (m) => m.result.content.map((c) => c.text).join('\n');
  assert.doesNotMatch(text(got[0]), /Browser signals/, 'nothing failed yet');
  assert.match(text(got[1]), /HTTP 400 POST \/api\/save[\s\S]*console error: save failed: 400/);
  assert.doesNotMatch(text(got[3]), /Browser signals/, 'reported once; a failed action is not followed up');
  const lines = nav.read(dir);
  assert.deepEqual(lines.map((l) => [l.tool, (l.signals || []).length]), [['browser_navigate', 0], ['browser_click', 2], ['browser_snapshot', 0], ['browser_click', 0]]);
  assert.equal(nav.metrics(lines).signals, 2);
  assert.deepEqual(sig.fromNav(lines).map((s) => s.after), ['Save button', 'Save button']);
  assert.ok(!fs.existsSync(path.join(dir, 'ui-limit.json')), 'the reads of the proxy do not use the agent budget (3 actions)');
});
