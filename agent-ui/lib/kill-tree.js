// @ts-check
// Stops a child process and its children. Windows: taskkill /T. Elsewhere: the process group, when the child was
// started with { detached: true } (see `detached` below); otherwise only the child itself.
const { spawn, spawnSync } = require('child_process');

function killTree(proc, { sync = false } = {}) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform !== 'win32') {
      // A process started with { detached: true } leads its own process group: killing the group takes its MCP servers,
      // Playwright and Chromium with it, which would otherwise be left running. Not a group leader: only itself.
      try { process.kill(-proc.pid, 'SIGKILL'); } catch (_) { proc.kill('SIGKILL'); }
      return;
    }
    const args = ['/pid', String(proc.pid), '/T', '/F'];
    /** @type {import('child_process').SpawnOptions} */
    const opts = { stdio: 'ignore', windowsHide: true };
    if (sync) spawnSync('taskkill', args, { ...opts, timeout: 5000 });
    else spawn('taskkill', args, opts).on('error', () => { try { proc.kill('SIGKILL'); } catch (_) { /* gone */ } });
  } catch (_) { /* already gone */ }
}

/** Spawn options that make killTree reach the whole tree (a process group of its own outside Windows). */
const detached = process.platform !== 'win32';
module.exports = { detached, killTree };
