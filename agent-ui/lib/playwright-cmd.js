// @ts-check
// How to start the Playwright MCP server. On a developer machine: through npx (downloads on first use). In a container
// image the server and its browser are installed at build time: set QA_PLAYWRIGHT_MCP_BIN to its binary and it starts at
// once, with no download. QA_PLAYWRIGHT_NO_SANDBOX=1 adds --no-sandbox, which Chromium needs inside most containers
// (the container is then the security boundary; see docs/CLOUD.md).
const VERSION = '0.0.85';

/** extra: the arguments after the package name, e.g. ['--headless', '--isolated']. Returns { command, args }. */
function playwrightCommand(extra) {
  const args = [...extra, ...(process.env.QA_PLAYWRIGHT_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])];
  if (process.env.QA_PLAYWRIGHT_MCP_BIN) return { command: process.env.QA_PLAYWRIGHT_MCP_BIN, args };
  const win = process.platform === 'win32';
  const npx = ['-y', '@playwright/mcp@' + VERSION, ...args];
  return { command: win ? 'cmd' : 'npx', args: win ? ['/c', 'npx', ...npx] : npx };
}

/**
 * The Playwright library that npx installed together with the browser MCP server (same version, browser already
 * downloaded), or ''. It lets the explorer and the UI pre-flight drive a browser on a developer machine that has no
 * playwright package of its own.
 */
function npxPlaywrightDir() {
  const fs = require('fs');
  const path = require('path');
  const cache = process.env.npm_config_cache || (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local'), 'npm-cache')
    : path.join(require('os').homedir(), '.npm'));
  let dirs = [];
  try { dirs = fs.readdirSync(path.join(cache, '_npx')); } catch (_) { return ''; }
  for (const d of dirs) {
    const nm = path.join(cache, '_npx', d, 'node_modules');
    try {
      if (JSON.parse(fs.readFileSync(path.join(nm, '@playwright', 'mcp', 'package.json'), 'utf8')).version !== VERSION) continue;
      if (fs.existsSync(path.join(nm, 'playwright', 'package.json'))) return path.join(nm, 'playwright');
    } catch (_) { /* another npx package */ }
  }
  return '';
}

module.exports = { VERSION, npxPlaywrightDir, playwrightCommand };
