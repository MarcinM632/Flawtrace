// The app's check that a Static review quotes its sources and not its own imagination: quotes of the task against the
// task, its files and what the sources server returned in the run; code quotes against the cited line; Confluence
// pages against the pages really read. No model is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rf = require('../lib/report-format');

const FIX = path.join(__dirname, 'fixtures');
const SHOP = path.join(__dirname, '..', 'eval', 'shop', 'base');
const TICKET = fs.readFileSync(path.join(__dirname, '..', 'eval', 'tickets', 'BENCH-1.md'), 'utf8');

/** A run folder like a real one: the base code as kod-po, the ticket as a data file, an optional sources log. */
function runDir(log = []) {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-static-q-'));
  fs.cpSync(SHOP, path.join(wd, 'kod-po'), { recursive: true });
  fs.mkdirSync(path.join(wd, 'data'));
  fs.writeFileSync(path.join(wd, 'data', 'BENCH-1.md'), TICKET);
  if (log) fs.writeFileSync(path.join(wd, rf.SOURCE_LOG), log.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return wd;
}
const audit = (report, wd, input = 'BENCH-1') => [...rf.auditEvidence(report, wd, { srcQuotes: true }).issues, ...rf.auditStatic(report), ...rf.auditSourceQuotes(report, wd, input)];
const codes = (issues) => issues.map((i) => i.code).sort();

test('an invented review is caught: quotes of the task, code at a real line, files, lines and pages', () => {
  const wd = runDir([{ tool: 'confluence_get_page', args: { id: '7' }, text: '{"title":"Sign-in rules","text":"Accounts lock after five failures."}' }]);
  try {
    const issues = audit(fs.readFileSync(path.join(FIX, 'static-invented.txt'), 'utf8'), wd);
    assert.deepEqual(codes(issues), ['evidence-bad-line', 'evidence-missing-file', 'evidence-quote-missing', 'static-number-not-in-source', 'static-page-not-read', 'static-quote-not-in-source']);
    const byCode = Object.fromEntries(issues.map((i) => [i.code, i]));
    assert.match(byCode['static-quote-not-in-source'].text, /locked for 60 minutes after 3 failed attempts/);
    assert.deepEqual(byCode['evidence-quote-missing'].items, ['src/config.js:7'], '"LOCK_MINUTES: 45" is not at config.js:7 (it says 15)');
    assert.deepEqual(byCode['static-page-not-read'].items, ['Security policy v3']);
  } finally { fs.rmSync(wd, { recursive: true, force: true }); }
});

test('an honest review passes: exact quotes, "..." shortening, two quotes on a line, code quotes at their lines', () => {
  const wd = runDir();
  try { assert.deepEqual(audit(fs.readFileSync(path.join(FIX, 'static-honest-quotes.txt'), 'utf8'), wd).filter((i) => !/^static-(count|verdict|no-)/.test(i.code)), []); }
  finally { fs.rmSync(wd, { recursive: true, force: true }); }
});

test('a source in another language: a translated quote is accepted, a changed number is not', () => {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-static-pl-'));
  try {
    const task = 'PL-1: Blokada konta\nPo 5 nieudanych próbach logowania z rzędu konto jest blokowane na 15 minut.';
    const report = [
      'R1 [business rule] "After 5 failed sign-in attempts in a row the account is locked for 15 minutes" (src: PL-1) | varies: none',
      'R2 [business rule] "After 3 failed sign-in attempts the account is locked for 15 minutes" (src: PL-1) | varies: none',
      'R3 [business rule] "Po 5 nieudanych próbach logowania z rzędu konto jest blokowane na 15 minut" (src: PL-1) | varies: none',
    ].join('\n');
    const issues = rf.auditSourceQuotes(report, wd, task);
    assert.deepEqual(codes(issues), ['static-number-not-in-source']);
    assert.match(issues[0].items.join(' '), /\(R2\): 3$/);
  } finally { fs.rmSync(wd, { recursive: true, force: true }); }
});

test('nothing to compare with: no issue (no false alarm on a run without source text)', () => {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-static-none-'));
  try { assert.deepEqual(rf.auditSourceQuotes('R1 [functional] "something the agent says the task says" (src: X-1) | varies: none', wd, 'X-1'), []); }
  finally { fs.rmSync(wd, { recursive: true, force: true }); }
});

test('the sources server writes what it returned for reading tools, and nothing for listings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-srclog-'));
  try {
    fs.mkdirSync(path.join(dir, 'kb'));
    fs.writeFileSync(path.join(dir, 'kb', 'how-we-test.md'), 'We test the lock with 5 failures.');
    const log = path.join(dir, 'log.jsonl');
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'sources-server.js')], { env: { ...process.env, QA_KNOWLEDGE_DIR: path.join(dir, 'kb'), QA_SOURCE_LOG: log, QA_REPOS: '[]' }, stdio: ['pipe', 'pipe', 'inherit'] });
    const replies = [];
    p.stdout.on('data', (c) => { for (const l of String(c).split('\n').filter(Boolean)) replies.push(JSON.parse(l)); });
    const send = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    send({ id: 1, method: 'initialize', params: {} });
    send({ id: 2, method: 'tools/call', params: { name: 'knowledge_list', arguments: {} } });
    send({ id: 3, method: 'tools/call', params: { name: 'knowledge_read', arguments: { path: 'how-we-test.md' } } });
    for (let i = 0; i < 100 && replies.length < 3; i++) await new Promise((r) => setTimeout(r, 50));
    p.kill();
    assert.equal(replies.length, 3);
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => l.tool), ['knowledge_read']);
    assert.match(lines[0].text, /We test the lock with 5 failures/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
