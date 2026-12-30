// The Claude Code program is started in one place (lib/claude-cmd.js). A function that starts it by itself ignores
// QA_CLAUDE_CMD: with a program outside the PATH it would fail, and in a test it would call the real one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { claudeCommand } = require('../lib/claude-cmd');

test('claude from the PATH, or the script named in QA_CLAUDE_CMD, with the same arguments', () => {
  const was = process.env.QA_CLAUDE_CMD;
  try {
    delete process.env.QA_CLAUDE_CMD;
    assert.deepEqual(claudeCommand(['-p', '--model', 'x']), ['claude', ['-p', '--model', 'x']]);
    process.env.QA_CLAUDE_CMD = '/opt/cli.js';
    assert.deepEqual(claudeCommand(['-p']), [process.execPath, ['/opt/cli.js', '-p']]);
  } finally { if (was === undefined) delete process.env.QA_CLAUDE_CMD; else process.env.QA_CLAUDE_CMD = was; }
});

test('no function of the app starts claude past this place', () => {
  const root = path.join(__dirname, '..'), direct = [];
  const look = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) look(p);
      else if (e.name.endsWith('.js') && /\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*['"`]claude['"`]/.test(fs.readFileSync(p, 'utf8'))) direct.push(path.relative(root, p));
    }
  };
  for (const d of ['lib', 'routes', 'mcp']) look(path.join(root, d));
  if (/spawn\w*\(\s*['"`]claude/.test(fs.readFileSync(path.join(root, 'server.js'), 'utf8'))) direct.push('server.js');
  assert.deepEqual(direct, []);
});
