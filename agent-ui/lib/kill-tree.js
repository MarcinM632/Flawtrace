// Stops a child process. Windows needs taskkill to reach its children; elsewhere taskkill does not exist.
const { spawn, spawnSync } = require('child_process');

function killTree(proc, { sync = false } = {}) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform !== 'win32') { proc.kill('SIGKILL'); return; }
    const args = ['/pid', String(proc.pid), '/T', '/F'];
    const opts = { stdio: 'ignore', windowsHide: true };
    if (sync) spawnSync('taskkill', args, { ...opts, timeout: 5000 });
    else spawn('taskkill', args, opts).on('error', () => { try { proc.kill('SIGKILL'); } catch (_) { /* gone */ } });
  } catch (_) { /* already gone */ }
}

module.exports = { killTree };
