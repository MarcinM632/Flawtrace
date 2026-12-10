// The gateway's database. It holds accounts, workspaces (orgs), sessions, one-time tokens, invitations, billing state,
// SSO settings and an audit trail. Customer DATA (runs, knowledge, settings) is not here: every customer has a folder
// of its own, owned by its own system user, see tenants.js; that isolation is a security boundary on purpose.
//
// Two drivers behind one small async API (one / all / run / tx / audit):
//  - PostgreSQL when DATABASE_URL is set (production: the `db` service in docker-compose.yml, or a managed database;
//    add ?sslmode=require to the URL for a database on another host). Needs the `pg` package, installed in the image.
//  - SQLite otherwise (node:sqlite, built into Node): one file, gateway.db, in the data folder. Local runs and tests.
// All SQL is written once, with ? placeholders; for PostgreSQL they are numbered ($1, $2, ...) here.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const TABLES = {
  orgs: `id text primary key, name text not null, created INT not null,
  status text not null default 'trial',
  trial_ends INT, past_due_since INT,
  stripe_customer text, stripe_subscription text, plan text not null default 'team', seats INT, paid_until INT`,
  users: `id text primary key, email text not null unique, name text not null default '',
  pass_salt text not null, pass_hash text not null, created INT not null,
  org_id text not null references orgs(id), role text not null default 'owner',
  email_verified INT not null default 0, terms_at INT, terms_version text,
  disabled INT not null default 0, last_login INT`,
  sessions: `token_hash text primary key, user_id text not null references users(id) on delete cascade,
  created INT not null, expires INT not null, ip text, agent text`,
  tokens: 'token_hash text primary key, user_id text, kind text not null, data text, expires INT not null, used INT not null default 0',
  invites: `token_hash text primary key, org_id text not null references orgs(id) on delete cascade, email text not null,
  created_by text, created INT not null, expires INT not null, used INT not null default 0`,
  stripe_events: 'id text primary key, received INT not null',
  audit: 'id SERIAL, ts INT not null, user_id text, org_id text, type text not null, detail text, ip text',
  sso: 'org_id text primary key references orgs(id) on delete cascade, issuer text not null, client_id text not null, client_secret text not null, domains text not null, enforce INT not null default 0, updated INT not null',
};
const INDEXES = ['create index if not exists users_org on users(org_id)', 'create index if not exists sessions_user on sessions(user_id)', 'create index if not exists audit_org on audit(org_id, ts)'];
// Times are milliseconds since 1970: bigint in PostgreSQL (integer there is 32-bit), integer in SQLite (64-bit already).
function schema(pg) {
  return Object.entries(TABLES).map(([t, cols]) => `create table if not exists ${t} ( ${cols
    .replace(/\bINT\b/g, pg ? 'bigint' : 'integer')
    .replace('id SERIAL', pg ? 'id bigint generated always as identity primary key' : 'id integer primary key autoincrement')} );`)
    .concat(INDEXES.map((i) => i + ';')).join('\n');
}
// Columns added after the first release, for a gateway.db made by an older version: a limit of seats and the end of
// the paid period for a workspace on a contract (Enterprise).
const ADDED = [['orgs', 'seats', 'integer'], ['orgs', 'paid_until', 'integer']];

const now = () => Date.now();
const id = () => crypto.randomBytes(12).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// ? -> $1, $2 ... outside quoted strings.
function numbered(sql) {
  let n = 0; let out = ''; let quote = '';
  for (const ch of sql) {
    if (quote) { if (ch === quote) quote = ''; out += ch; } else if (ch === "'" || ch === '"') { quote = ch; out += ch; } else if (ch === '?') out += '$' + (++n); else out += ch;
  }
  return out;
}

/** @type {{ kind: string, query: (sql: string, args: any[], mode: string) => Promise<any>, close: () => Promise<void>, tx: (fn: () => any) => Promise<any> } | null} */
let drv = null;
const inTx = new AsyncLocalStorage();

function loadPg() {
  const tries = [process.env.QA_PG_MODULE, 'pg', '/opt/pg/node_modules/pg'].filter(Boolean);
  for (const m of tries) { try { return require(m); } catch (_) { /* next */ } }
  throw new Error('DATABASE_URL is set but the "pg" package is not installed (npm i pg, or use the Docker image).');
}

async function openPg(url) {
  const pg = loadPg();
  pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));   // bigint -> number (all our values fit)
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.QA_PG_POOL) || 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000, application_name: 'flawtrace-gateway' });
  pool.on('error', (e) => console.error('[db] idle client error: ' + e.message));
  const exec = async (/** @type {any} */ c, /** @type {string} */ sql, /** @type {any[]} */ args, /** @type {string} */ mode) => {
    const r = await c.query(numbered(sql), args);
    return mode === 'one' ? (r.rows[0] || null) : mode === 'all' ? r.rows : { changes: r.rowCount || 0 };
  };
  const c0 = await pool.connect();
  try {
    // Several processes may start at once (gateway, admin tool): the lock keeps "create table if not exists" from racing.
    await c0.query('select pg_advisory_lock(7241)');
    try { await c0.query(schema(true)); } finally { await c0.query('select pg_advisory_unlock(7241)'); }
  } finally { c0.release(); }
  drv = {
    kind: 'postgres',
    query: (sql, args, mode) => { const s = inTx.getStore(); return exec(s ? s.client : pool, sql, args, mode); },
    close: () => pool.end(),
    tx: async (fn) => {
      if (inTx.getStore()) return fn();
      const client = await pool.connect();
      try {
        await client.query('begin');
        const r = await inTx.run({ client }, fn);
        await client.query('commit');
        return r;
      } catch (e) { await client.query('rollback').catch(() => {}); throw e; } finally { client.release(); }
    },
  };
}

function openSqlite(file) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  d.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;');
  d.exec(schema(false));
  const cols = (t) => /** @type {any[]} */ (d.prepare(`pragma table_info(${t})`).all()).map((c) => c.name);
  for (const [t, c, type] of ADDED) if (!cols(t).includes(c)) d.exec(`alter table ${t} add column ${c} ${type}`);
  // Prepared statements are compiled once: the session is checked on every request to the product.
  const stmts = new Map();
  const st = (sql) => { let s = stmts.get(sql); if (!s) { s = d.prepare(sql); stmts.set(sql, s); } return s; };
  // One connection: while a transaction is open (it may await in between), other callers wait for it to end, so
  // their statements never become part of it (and are never rolled back with it).
  /** @type {Promise<void> | null} */ let gate = null;
  const sync = (sql, args, mode) => {
    if (mode === 'one') { const r = st(sql).get(...args); return r ? { ...r } : null; }
    if (mode === 'all') return st(sql).all(...args).map((r) => ({ ...r }));
    const r = st(sql).run(...args); return { changes: Number(r.changes) };
  };
  drv = {
    kind: 'sqlite',
    // Outside a transaction this runs synchronously up to the returned promise, so the order of calls is kept.
    query: async (sql, args, mode) => {
      while (gate && !inTx.getStore()) await gate;
      return sync(sql, args, mode);
    },
    close: async () => { d.close(); },
    tx: async (fn) => {
      if (inTx.getStore()) return fn();
      while (gate) await gate;
      /** @type {() => void} */ let done = () => {};
      gate = new Promise((r) => { done = r; });
      try {
        d.exec('begin immediate');
        try { const r = await inTx.run({}, fn); d.exec('commit'); return r; } catch (e) { try { d.exec('rollback'); } catch (_) { /* already */ } throw e; }
      } finally { gate = null; done(); }
    },
  };
}

/** Opens the database: PostgreSQL when DATABASE_URL is set, else the SQLite file given. */
async function open(/** @type {string} */ file, /** @type {string | undefined} */ url = process.env.DATABASE_URL) {
  if (drv) await close();
  if (url) await openPg(url); else openSqlite(file);
  return drv.kind;
}
async function close() { const d = drv; drv = null; if (d) await d.close(); }
const q = () => { if (!drv) throw new Error('database not open'); return drv; };
const one = (/** @type {string} */ sql, /** @type {any[]} */ ...a) => q().query(sql, a, 'one');
const all = (/** @type {string} */ sql, /** @type {any[]} */ ...a) => q().query(sql, a, 'all');
const run = (/** @type {string} */ sql, /** @type {any[]} */ ...a) => q().query(sql, a, 'run');
/** Runs fn (async) in one transaction: every db call made inside it, however deep, belongs to it. */
const tx = (/** @type {() => any} */ fn) => q().tx(fn);
const kind = () => (drv ? drv.kind : null);

// Never throws and never blocks on the log; await it when the entry must be visible to the next read.
const audit = async (/** @type {string} */ type, /** @type {{ user?: any, org?: any, detail?: any, ip?: string }} */ { user, org, detail, ip } = {}) => {
  try { await run('insert into audit(ts,user_id,org_id,type,detail,ip) values(?,?,?,?,?,?)', now(), user || null, org || null, type, detail ? String(detail).slice(0, 500) : null, ip || null); } catch (_) { /* never block on the log */ }
};

// Table order for copying (parents before children) and the columns of each, for the migration and the backup.
const ORDER = Object.keys(TABLES);

module.exports = { ORDER, all, audit, close, id, kind, now, numbered, one, open, run, sha, tx };
