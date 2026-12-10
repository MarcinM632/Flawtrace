// The gateway on PostgreSQL: the database layer itself, the copy from SQLite, the backup and restore, and then the
// whole gateway suite (cloud.test.js, checkout-card.test.js) once more with DATABASE_URL set.
// Needs the `pg` package (QA_PG_MODULE or `npm i --no-save pg`) and a server: QA_TEST_DATABASE_URL (CI starts a
// postgres service), or PostgreSQL binaries here (initdb), for a temporary cluster. Without them it is skipped.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');
const PG_MODULE = process.env.QA_PG_MODULE || 'pg';
let pg = null; try { pg = require(PG_MODULE); } catch (_) { /* skipped below */ }

function findBin() {
  if (process.env.QA_PG_BIN) return process.env.QA_PG_BIN;
  const root = '/usr/lib/postgresql';
  try { for (const v of fs.readdirSync(root).sort().reverse()) if (fs.existsSync(path.join(root, v, 'bin', 'initdb'))) return path.join(root, v, 'bin'); } catch (_) { /* none */ }
  return null;
}
const BIN = findBin();
const skip = !pg ? 'the pg package is not installed' : !process.env.QA_TEST_DATABASE_URL && !BIN ? 'no PostgreSQL server or binaries' : false;

let cluster = null, adminUrl = '', port = 0;
// initdb refuses to run as root: then the cluster belongs to the postgres user.
const asPg = (cmd, args) => (process.getuid && process.getuid() === 0 ? execFileSync('runuser', ['-u', 'postgres', '--', cmd, ...args], { stdio: 'pipe' }) : execFileSync(cmd, args, { stdio: 'pipe' }));

before(async () => {
  if (skip) return;
  if (process.env.QA_TEST_DATABASE_URL) { adminUrl = process.env.QA_TEST_DATABASE_URL; return; }
  cluster = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-pg-'));
  if (process.getuid && process.getuid() === 0) execFileSync('chown', ['postgres', cluster]);
  port = 20000 + crypto.randomInt(20000);
  asPg(path.join(BIN, 'initdb'), ['-D', cluster, '-A', 'trust', '-U', 'postgres']);
  asPg(path.join(BIN, 'pg_ctl'), ['-D', cluster, '-o', `-p ${port} -k ${cluster} -c listen_addresses=127.0.0.1`, '-w', '-l', path.join(cluster, 'log'), 'start']);
  adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
});
after(() => {
  if (cluster) { try { asPg(path.join(BIN, 'pg_ctl'), ['-D', cluster, '-m', 'immediate', 'stop']); } catch (_) { /* gone */ } fs.rmSync(cluster, { recursive: true, force: true }); }
});

/** A new, empty database on the server; returns its URL. */
async function freshDb() {
  const name = 'ft_' + crypto.randomBytes(6).toString('hex');
  const c = new pg.Client({ connectionString: adminUrl }); await c.connect();
  try { await c.query(`create database ${name}`); } finally { await c.end(); }
  const u = new URL(adminUrl); u.pathname = '/' + name; return u.toString();
}

test('the database layer on PostgreSQL: placeholders, numbers, transactions, upsert, audit', { skip }, async () => {
  const url = await freshDb();
  const db = require('../cloud/db');
  assert.equal(db.numbered("select ? from t where a = '?' and b = ?"), "select $1 from t where a = '?' and b = $2");
  process.env.QA_PG_MODULE = process.env.QA_PG_MODULE || PG_MODULE;
  assert.equal(await db.open('/nonexistent/gateway.db', url), 'postgres');
  try {
    const t = Date.now();
    await db.run('insert into orgs(id,name,created,trial_ends) values(?,?,?,?)', 'o1', 'A', t, t + 86400000 * 400);
    const row = await db.one('select count(*) n, max(trial_ends) m from orgs');
    assert.equal(row.n, 1, 'count(*) is a number'); assert.equal(row.m, t + 86400000 * 400, 'millisecond times beyond 32 bits are kept');
    await assert.rejects(db.tx(async () => { await db.run('insert into orgs(id,name,created) values(?,?,?)', 'o2', 'B', t); throw new Error('stop'); }), /stop/);
    assert.equal(await db.one('select id from orgs where id = ?', 'o2'), null, 'a failed transaction leaves nothing');
    await db.tx(async () => { await db.run('insert into orgs(id,name,created) values(?,?,?)', 'o3', 'C', t); await db.run('update orgs set name = ? where id = ?', 'C2', 'o3'); });
    assert.equal((await db.one('select name from orgs where id = ?', 'o3')).name, 'C2');
    const ins = () => db.run('insert into stripe_events(id,received) values(?,?) on conflict(id) do nothing', 'evt_1', t);
    const both = await Promise.all([ins(), ins()]);
    assert.deepEqual(both.map((r) => r.changes).sort(), [0, 1], 'a duplicate event counts once, even at the same moment');
    await db.audit('test', { org: 'o1', detail: 'x'.repeat(900) });
    const a = await db.one('select * from audit where org_id = ?', 'o1');
    assert.equal(typeof a.id, 'number'); assert.equal(a.detail.length, 500);
  } finally { await db.close(); }
});

test('import-sqlite copies a SQLite gateway.db into PostgreSQL; backup and restore round-trip', { skip }, async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-pg-data-'));
  const env = { ...process.env, CLOUD_DATA: data, CLOUD_MASTER_SECRET: 'test-master-secret-0123456789abcdef', QA_PG_MODULE: process.env.QA_PG_MODULE || PG_MODULE };
  delete env.DATABASE_URL;
  try {
    // An old-style SQLite database with a workspace, a user, a session and log entries.
    const db = require('../cloud/db');
    await db.open(path.join(data, 'gateway.db'), '');
    const t = Date.now();
    await db.run('insert into orgs(id,name,created,status,trial_ends) values(?,?,?,?,?)', 'org1', 'Acme', t, 'trial', t + 14 * 86400000);
    await db.run('insert into users(id,email,name,pass_salt,pass_hash,created,org_id) values(?,?,?,?,?,?,?)', 'u1', 'ann@acme.test', 'Ann', 'aa', 'bb', t, 'org1');
    await db.run('insert into sessions(token_hash,user_id,created,expires) values(?,?,?,?)', 'h1', 'u1', t, t + 86400000);
    for (let i = 0; i < 3; i++) await db.audit('login', { user: 'u1', org: 'org1' });
    await db.close();

    const url = await freshDb();
    const run = (args, extra = {}) => spawnSync('node', args, { cwd: APP, env: { ...env, ...extra }, encoding: 'utf8' });
    const imp = run(['cloud/admin.js', 'import-sqlite'], { DATABASE_URL: url });
    assert.equal(imp.status, 0, imp.stderr); assert.match(imp.stdout, /users 1/); assert.match(imp.stdout, /audit 3/);
    assert.notEqual(run(['cloud/admin.js', 'import-sqlite'], { DATABASE_URL: url }).status, 0, 'a second copy into a database with users is refused');
    const show = run(['cloud/admin.js', 'show', 'ann@acme.test'], { DATABASE_URL: url });
    assert.equal(show.status, 0, show.stderr); assert.match(show.stdout, /workspace org1 "Acme"/);
    await db.open('', url);
    try {
      await db.audit('after_import', { org: 'org1' });
      assert.equal((await db.one('select max(id) m from audit')).m, 4, 'new log entries continue after the copied ids');
    } finally { await db.close(); }

    const snap = run(['cloud/backup.js'], { DATABASE_URL: url });
    assert.equal(snap.status, 0, snap.stderr);
    const file = /Snapshot written: (.+)/.exec(snap.stdout)[1].trim();
    assert.match(file, /\.json\.gz$/); assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'the snapshot is readable by its owner only');
    const target = await freshDb();
    const rest = run(['cloud/backup.js', 'restore', file], { DATABASE_URL: target });
    assert.equal(rest.status, 0, rest.stderr);
    assert.notEqual(run(['cloud/backup.js', 'restore', file], { DATABASE_URL: target }).status, 0, 'restore only into an empty database');
    await db.open('', target);
    try {
      assert.equal((await db.one('select email from users where id = ?', 'u1')).email, 'ann@acme.test');
      assert.equal((await db.one('select count(*) n from audit')).n, 4);
    } finally { await db.close(); }
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
});

test('the whole gateway suite passes on PostgreSQL', { skip, timeout: 900000 }, async () => {
  const url = await freshDb();
  const env = { ...process.env, DATABASE_URL: url, QA_PG_MODULE: process.env.QA_PG_MODULE || PG_MODULE };
  delete env.NODE_TEST_CONTEXT;   // a runner of its own, not a child of this one (that would talk in its binary protocol)
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--import', './test/hermetic.js', 'test/cloud.test.js', 'test/checkout-card.test.js'], {
    cwd: APP, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const tail = (r.stdout || '').split('\n').filter((l) => /^(not ok|# (tests|pass|fail))/.test(l)).join('\n');
  assert.equal(r.status, 0, 'gateway suite on PostgreSQL failed:\n' + tail + '\n' + (r.stderr || '').slice(-2000));
  assert.match(r.stdout, /# fail 0/);
});
