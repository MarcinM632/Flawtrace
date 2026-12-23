#!/usr/bin/env node
// A stand-in for the Playwright MCP server in run-level tests: the few tools a scripted agent needs, on a real browser,
// answering in the format of the real one (code it ran, page address, snapshot). It takes the session of --storage-state
// and appends its command line to MINI_MCP_LOG. target is a locator as written in Playwright code.
const fs = require('fs');
const pw = require('../../lib/pentest-browser').loadPlaywright();
const argv = process.argv.slice(2);
const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : '');
if (process.env.MINI_MCP_LOG) fs.appendFileSync(process.env.MINI_MCP_LOG, JSON.stringify(argv) + '\n');
const { literals } = require('../../lib/ui-confirm');
let page = null;
const browser = pw.chromium.launch({ headless: true });
const ready = browser.then((b) => b.newContext(arg('--storage-state') ? { storageState: arg('--storage-state') } : {})).then((c) => c.newPage()).then(async (p) => { if (arg('--init-page')) await require(arg('--init-page')).default({ page: p }); page = p; });
const locate = (target) => { const m = target.match(/^(getBy\w+)\((.*)\)$/); return page[m[1]](...literals(m[2])); };
const q = (s) => `'${String(s).replace(/'/g, "\\'")}'`;
const secret = (v) => { let s = String(v); for (const l of arg('--secrets') ? fs.readFileSync(arg('--secrets'), 'utf8').split('\n').filter(Boolean) : []) { const i = l.indexOf('='); s = s.split(JSON.parse(l.slice(i + 1))).join(`<secret>${l.slice(0, i)}</secret>`); } return s; };
async function call(name, a) {
  await ready;
  let code = '';
  if (name === 'browser_navigate') { code = `await page.goto(${q(a.url)});`; await page.goto(a.url); }
  if (name === 'browser_click') { code = `await page.${a.target}.click();`; await locate(a.target).click({ timeout: 3000 }); }
  if (name === 'browser_type') { code = `await page.${a.target}.fill(${q(a.text)});`; await locate(a.target).fill(a.text, { timeout: 3000 }); }
  if (name === 'browser_run_code_unsafe') { await require('vm').runInThisContext(`(${a.code})`)(page); return 'ok'; }
  if (/console|network|screenshot/.test(name)) return 'ok';
  await page.waitForLoadState('load');
  return secret(`${code ? `### Ran Playwright code\n\`\`\`js\n${code}\n\`\`\`\n` : ''}### Page\n- Page URL: ${page.url()}\n### Snapshot\n\`\`\`yaml\n${await page.locator('body').ariaSnapshot()}\n- generic [ref=e1]\n\`\`\``);
}
let turn = Promise.resolve();
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') return out({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mini', version: '1' } } });
  if (m.method === 'tools/list') return out({ id: m.id, result: { tools: ['browser_navigate', 'browser_click', 'browser_type', 'browser_snapshot'].map((name) => ({ name, inputSchema: { type: 'object' } })) } });
  if (m.method !== 'tools/call') return undefined;
  turn = turn.then(() => call(m.params.name, m.params.arguments || {})).then((text) => out({ id: m.id, result: { content: [{ type: 'text', text }] } }), (e) => out({ id: m.id, result: { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true } }));
  return undefined;
}).on('close', () => turn.then(() => browser).then((b) => b.close()).finally(() => process.exit(0)));
