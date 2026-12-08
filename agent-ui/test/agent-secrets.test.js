// What an agent can reach of the app's own secrets, and what a UI test leaves on disk after a crash.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-secrets-'));
fs.mkdirSync(path.join(data, 'runs', 'work'), { recursive: true });
process.env.QA_DATA_DIR = data;
const { agentEnv, pruneWork } = require('../lib/run-agent');
const { runs } = require('../lib/store');

test('agents do not get the app\'s own secrets in their environment', () => {
  const saved = {};
  for (const k of ['QA_API_KEY', 'QA_GATEWAY_TOKEN', 'QA_MASTER_KEY', 'STRIPE_SECRET_KEY']) { saved[k] = process.env[k]; process.env[k] = 'secret-' + k; }
  try {
    const env = agentEnv({ WORK_DIR: '/w' });
    assert.equal(env.WORK_DIR, '/w');
    for (const k of ['QA_API_KEY', 'QA_GATEWAY_TOKEN', 'STRIPE_SECRET_KEY']) assert.equal(env[k], undefined, k);
    assert.equal(env.QA_MASTER_KEY, 'secret-QA_MASTER_KEY', 'the MCP servers of a local agent still open sealed tokens');
    assert.equal(agentEnv({}, ['QA_MASTER_KEY']).QA_MASTER_KEY, undefined, 'the API agents\' shell gets none');
    assert.ok(env.PATH, 'the rest of the environment stays');
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test('a UI test\'s password and session left by a crashed run are removed; a running one keeps them', () => {
  const work = path.join(data, 'runs', 'work');
  const dead = path.join(work, '20261208120000-dead'), live = path.join(work, '20261208120001-live');
  for (const d of [dead, live]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'secrets.env'), 'UI_PASSWORD="x"\n'); fs.writeFileSync(path.join(d, 'ui-session.json'), '{}'); fs.writeFileSync(path.join(d, 'report.md'), 'r'); }
  runs.set('20261208120001-live', { meta: { id: '20261208120001-live', status: 'running' }, events: [], listeners: new Set() });
  try {
    pruneWork();
    assert.ok(!fs.existsSync(path.join(dead, 'secrets.env')) && !fs.existsSync(path.join(dead, 'ui-session.json')));
    assert.ok(fs.existsSync(path.join(dead, 'report.md')), 'the rest of the folder stays');
    assert.ok(fs.existsSync(path.join(live, 'secrets.env')) && fs.existsSync(path.join(live, 'ui-session.json')));
  } finally { runs.delete('20261208120001-live'); }
});
