// A run whose start throws (here: its MCP configuration cannot be written) ends as failed, never stays "running".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-start-'));
fs.mkdirSync(path.join(data, 'runs', 'work'), { recursive: true });
process.env.QA_DATA_DIR = data;
// The synchronous start (no run limit): the throw happens inside startRun itself.
process.env.QA_MAX_PARALLEL_RUNS = '0';
const { startRun } = require('../lib/run-agent');
const { runs } = require('../lib/store');

test('a start that throws marks the run failed', async () => {
  // Writing the run's mcp.json fails (a full disk, a folder removed under it): the start throws.
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = (p, ...a) => { if (String(p).endsWith('mcp.json')) { const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e; } return realWrite(p, ...a); };
  let meta;
  try { meta = startRun('analysis', 'PRJ-1', '', {}); } catch (e) { assert.fail('startRun threw instead of failing the run: ' + e.message); } finally { fs.writeFileSync = realWrite; }
  for (let i = 0; i < 50 && meta.status === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(meta.status, 'failed');
  assert.match(meta.error || '', /Could not start.*ENOSPC/);
  assert.ok(meta.finishedAt);
  runs.delete(meta.id);
});
