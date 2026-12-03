#!/usr/bin/env node
// Sits between the agent and the Playwright MCP server (stdio, one JSON message per line) and applies lib/ui-budget.js.
// node ui-budget-proxy.js <limitFile> <actions> <reads> <origin> [<screenshots>] -- <command> <args...>
// limitFile is written when a call is first refused. When it already exists (the correction turn resumes the session
// with a new process), the budget stays used up.
const fs = require('fs');
const { spawn } = require('child_process');
const readline = require('readline');
const path = require('path');
const { budget } = require('../lib/ui-budget');
const nav = require('../lib/ui-nav');

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const [limitFile, actions, reads, origin, shots] = argv.slice(0, sep);
const [command, ...args] = argv.slice(sep + 1);
let exhausted = '';
try { exhausted = JSON.parse(fs.readFileSync(limitFile, 'utf8')).reason || 'The browser budget is used up.'; } catch (_) { /* a fresh run */ }
const b = budget({ actions: Number(actions), reads: Number(reads), exhausted, origin, ...(shots ? { shots: Number(shots) } : {}) });
const notes = new Map(); // request id -> text added to its answer
// Navigation log (lib/ui-nav.js): one line per browser call, written when its answer comes back.
const navLog = path.join(path.dirname(limitFile), nav.FILE);
const pending = new Map(); // request id -> the line of a call that waits for its answer
let lastUrl = ''; // the page the browser is on, from the last answer: the page an action starts from
const logCall = (line) => { try { fs.appendFileSync(navLog, JSON.stringify(line) + '\n'); } catch (_) { /* the run goes on without it */ } };

const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
child.on('error', (e) => { console.error('Browser server did not start: ' + e.message); process.exit(1); });
child.on('exit', (code) => process.exit(code || 0));
child.stdin.on('error', () => {});
const toAgent = (line) => process.stdout.write(line + '\n');

const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  let m = null; try { m = JSON.parse(line); } catch (_) { /* passed on as it is */ }
  if (m && m.method === 'tools/call' && m.params) {
    const tool = String(m.params.name || '');
    const t = b.take(tool, m.params.arguments);
    const a = m.params.arguments || {};
    // sel: a locator the agent passed as the target (not a run-local ref), so the memory of controls can forget one that fails.
    const entry = { t: Date.now(), tool, kind: nav.kindOf(tool), target: nav.describe(tool, a), from: lastUrl || undefined, sel: typeof a.target === 'string' && !/^(f\d+)?e\d+$/.test(a.target) ? a.target.slice(0, 300) : undefined };
    if (!t.ok) {
      logCall({ ...entry, ms: 0, refused: t.kind || 'budget', error: true });
      if (t.reason) try { fs.writeFileSync(limitFile, JSON.stringify({ reason: t.reason })); } catch (_) { /* the refusal still reaches the agent */ }
      return toAgent(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: t.text }], isError: true } }));
    }
    if (t.note) notes.set(m.id, t.note);
    pending.set(m.id, entry);
  }
  child.stdin.write(line + '\n');
});
input.on('close', () => child.stdin.end());

readline.createInterface({ input: child.stdout }).on('line', (line) => {
  if (!notes.size && !pending.size) return toAgent(line);
  let m = null; try { m = JSON.parse(line); } catch (_) { return toAgent(line); }
  const call = m.method === undefined && m.id != null && pending.get(m.id);
  if (call) {
    pending.delete(m.id);
    const text = ((m.result && m.result.content) || []).map((c) => (c && c.type === 'text' ? c.text : '')).join('\n');
    const url = nav.pageUrl(text);
    if (url) lastUrl = url;
    logCall({ ...call, ms: Date.now() - call.t, url: url || undefined, error: !!(m.error || (m.result && m.result.isError)) || undefined, code: call.kind === 'action' ? nav.ranCode(text) || undefined : undefined });
  }
  const note = m.method === undefined && notes.get(m.id);
  if (!note) return toAgent(line);
  notes.delete(m.id);
  if (m.result && Array.isArray(m.result.content)) m.result.content.push({ type: 'text', text: note });
  toAgent(JSON.stringify(m));
});
