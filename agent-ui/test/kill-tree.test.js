// A cancelled or timed-out agent must not leave its children (MCP servers, Playwright, Chromium) running.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { detached, killTree } = require('../lib/kill-tree');

// A killed process whose parent is gone can stay a zombie until PID 1 reaps it (containers often never do): that is not running.
// Reaped between the signal and this read: no such file, so it is gone as well (a system without /proc has no file for anyone).
const fs = require('node:fs');
const zombie = (pid) => { try { return /^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch (_) { return fs.existsSync('/proc/self/stat'); } };
const alive = (pid) => { try { process.kill(pid, 0); return !zombie(pid); } catch (_) { return false; } };

test('killTree stops the child and the processes it started', { skip: process.platform === 'win32' }, async () => {
  // The child starts a grandchild (like claude starting an MCP server) and prints its pid.
  const proc = spawn(process.execPath, ['-e', "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000);"], { stdio: ['ignore', 'pipe', 'ignore'], detached });
  const grandchild = await new Promise((ok) => proc.stdout.once('data', (c) => ok(Number(String(c).trim()))));
  assert.ok(alive(grandchild));
  const exited = new Promise((ok) => proc.on('exit', ok));
  killTree(proc);
  await exited;
  for (let i = 0; i < 250 && alive(grandchild); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(alive(grandchild), false, 'the grandchild is gone too');
});
