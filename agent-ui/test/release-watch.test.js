// Release watch (lib/release-watch.js): a task new in the current release starts a static review by itself, once;
// the first look at a release only notes what is there, so a whole existing backlog never starts runs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.QA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-release-'));
let snap = null;
const started = [];
let failNext = false;
const stub = (rel, exports) => { const f = require.resolve(rel); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
stub('../lib/test-monitor', {
  PROJECTS: { core: { jiraKey: 'APA', label: 'App A' } },
  refreshRelease: async () => {},
  snapshot: () => snap,
});
stub('../lib/run-agent', {
  startRun: (agent, ticket, notes, extra) => {
    if (failNext) { failNext = false; throw new Error('no CLAUDE.md'); }
    started.push({ agent, ticket, notes, extra }); return { id: 'run-' + ticket };
  },
});
const rw = require('../lib/release-watch');
const release = (name, keys) => ({ currentReleaseName: name, releases: [{ name, issues: keys.map((k) => ({ key: k, summary: 'Task ' + k })) }] });

test('the first look at a release starts nothing; a task added later starts one static review', async () => {
  snap = release('7.3', ['APA-1', 'APA-2']);
  await rw.checkAll();
  assert.deepEqual(started, [], 'the backlog already in the release is only noted');
  snap = release('7.3', ['APA-1', 'APA-2', 'APA-3']);
  await rw.checkAll();
  assert.deepEqual(started, [{ agent: 'core', ticket: 'APA-3', notes: '', extra: { source: 'release-watch' } }]);
  assert.equal(rw.unreadCount(), 1);
  assert.deepEqual(rw.list().map((n) => [n.key, n.runId, n.version, n.summary]), [['APA-3', 'run-APA-3', '7.3', 'Task APA-3']]);
  await rw.checkAll();
  assert.equal(started.length, 1, 'the same task never starts twice');
});

test('a new release is a new baseline; a run that cannot start still leaves a notification', async () => {
  snap = release('7.4', ['APA-9', 'APA-10']);
  await rw.checkAll();
  assert.equal(started.length, 1, 'moving to a new release starts nothing for its backlog');
  failNext = true;
  snap = release('7.4', ['APA-9', 'APA-10', 'APA-11']);
  await rw.checkAll();
  assert.equal(started.length, 1);
  assert.deepEqual([rw.list()[0].key, rw.list()[0].runId], ['APA-11', null]);
  assert.equal(rw.unreadCount(), 2);
  rw.ackAll();
  assert.equal(rw.unreadCount(), 0);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.QA_DATA_DIR, 'release-watch.json'), 'utf8'));
  assert.deepEqual(saved.byProject.core, { version: '7.4', knownKeys: ['APA-9', 'APA-10', 'APA-11'] }, 'the state survives a restart');
});

test('no current release (Jira down) changes nothing', async () => {
  snap = { currentReleaseName: null, releases: [] };
  await rw.checkAll();
  assert.equal(started.length, 1);
});
