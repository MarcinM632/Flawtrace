#!/usr/bin/env node
// Makes a consistent copy of the gateway database next to the data, ready for the backup tool to pick up:
//   docker compose exec -T gateway node agent-ui/cloud/backup.js
// SQLite: a plain file copy of a running database can be torn; VACUUM INTO writes a clean snapshot instead.
// PostgreSQL (DATABASE_URL): every table is read in one transaction and written as gzipped JSON (restore with
// `node cloud/backup.js restore <file>` into an empty database). For full point-in-time copies also run pg_dump in
// the db service, see docs/CLOUD.md.
// The master secret is deliberately NOT part of it: keep it apart from the data backups, or the encryption is pointless.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const cfg = require('./config');
const db = require('./db');

const dir = path.join(cfg.DATA, 'db-snapshots');
const stamp = () => new Date().toISOString().slice(0, 10);
// Keep the last 3 snapshots on the volume; the backup tool keeps the long history.
function prune(ext) {
  const all = fs.readdirSync(dir).filter((f) => f.endsWith(ext)).sort();
  for (const f of all.slice(0, Math.max(0, all.length - 3))) fs.rmSync(path.join(dir, f), { force: true });
}

function sqliteSnapshot() {
  const { DatabaseSync } = require('node:sqlite');
  const src = path.join(cfg.DATA, 'gateway.db');
  if (!fs.existsSync(src)) throw new Error('No database at ' + src);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const out = path.join(dir, 'gateway-' + stamp() + '.db');
  fs.rmSync(out, { force: true });
  const d = new DatabaseSync(src);
  try { d.exec(`vacuum into '${out.replace(/'/g, "''")}'`); } finally { d.close(); }
  fs.chmodSync(out, 0o600);
  prune('.db');
  return out;
}

async function pgSnapshot() {
  await db.open('', process.env.DATABASE_URL);
  try {
    const tables = {};
    // repeatable read: every table as of the same moment.
    await db.tx(async () => {
      await db.run('set transaction isolation level repeatable read');
      for (const t of db.ORDER) tables[t] = await db.all(`select * from ${t}`);
    });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const out = path.join(dir, 'gateway-' + stamp() + '.json.gz');
    fs.writeFileSync(out, zlib.gzipSync(JSON.stringify({ format: 'flawtrace-gateway-v1', at: new Date().toISOString(), tables })), { mode: 0o600 });
    prune('.json.gz');
    return out;
  } finally { await db.close(); }
}

/** Loads a .json.gz snapshot into the database of DATABASE_URL (which must have no users yet). */
async function restore(file) {
  const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  if (data.format !== 'flawtrace-gateway-v1') throw new Error('Not a gateway snapshot: ' + file);
  await db.open(path.join(cfg.DATA, 'gateway.db'));
  try {
    if ((await db.one('select count(*) n from users')).n > 0) throw new Error('The database already has users: restore only into an empty one.');
    await db.tx(async () => {
      for (const t of db.ORDER) {
        for (const row of data.tables[t] || []) {
          const cols = Object.keys(row);
          const over = t === 'audit' && db.kind() === 'postgres' ? ' overriding system value' : '';
          await db.run(`insert into ${t}(${cols.join(',')})${over} values(${cols.map(() => '?').join(',')})`, ...cols.map((k) => row[k]));
        }
      }
      if (db.kind() === 'postgres') await db.run("select setval(pg_get_serial_sequence('audit','id'), greatest((select coalesce(max(id),0) from audit), 1))");
    });
  } finally { await db.close(); }
}

async function main() {
  if (process.argv[2] === 'restore') { await restore(path.resolve(process.argv[3] || '')); console.log('Restored.'); return; }
  const out = process.env.DATABASE_URL ? await pgSnapshot() : sqliteSnapshot();
  console.log('Snapshot written: ' + out);
}
if (require.main === module) main().catch((e) => { console.error(e && e.message || e); process.exit(1); });
module.exports = { pgSnapshot, restore, sqliteSnapshot };
