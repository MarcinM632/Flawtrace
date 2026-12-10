#!/usr/bin/env node
// Operator tool for Flawtrace Cloud. Run on the server, next to the data folder:
//   node cloud/admin.js stats
//   node cloud/admin.js list [text]
//   node cloud/admin.js show <email>
//   node cloud/admin.js suspend <email> | unsuspend <email>
//   node cloud/admin.js extend-trial <email> <days>
//   node cloud/admin.js grant <email>            mark the workspace as paid by hand (invoice customers)
//   node cloud/admin.js enterprise <email> <seats> <months>   Enterprise agreement: seats, paid term (invoice)
//   node cloud/admin.js verify <email>           confirm an e-mail by hand
//   node cloud/admin.js disable <email> | enable <email>
//   node cloud/admin.js audit <email> [n]
//   node cloud/admin.js import-sqlite [gateway.db] [--force]   copy a SQLite gateway.db into PostgreSQL (DATABASE_URL)
// It changes the database only; a suspended or expired workspace loses access on its next request.
const path = require('path');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');
const tenants = require('./tenants');

async function main() {
const kind = await db.open(path.join(cfg.DATA, 'gateway.db'));
const [cmd, a, b, c] = process.argv.slice(2);
const day = 86400000;
const when = (t) => (t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') : '-');
const user = async (email) => { const u = await db.one('select * from users where email = ?', String(email || '').toLowerCase()); if (!u) { console.error('No user with that e-mail.'); process.exit(1); } return u; };
const show = async (/** @type {any} */ u) => { u = await u; const o = await db.one('select * from orgs where id = ?', u.org_id); const acc = auth.access(o); console.log(`${u.email}  ${u.role}  verified=${u.email_verified}  disabled=${u.disabled}  last login ${when(u.last_login)}\n  workspace ${o.id} "${o.name}"  status=${o.status}  ${acc.label}\n  plan ${o.plan}${o.seats ? ', ' + o.seats + ' seats' : ''}${o.paid_until ? ', paid until ' + when(o.paid_until) : ''}\n  trial ends ${when(o.trial_ends)}  stripe ${o.stripe_customer || '-'} / ${o.stripe_subscription || '-'}\n  data ${(tenants.dirSize(tenants.orgDir(o.id), 1e12) / 1048576).toFixed(1)} MB`); };

switch (cmd) {
  case 'stats': {
    const n = async (sql, ...p) => (await db.one(sql, ...p)).n;
    console.log(`database ${kind}`);
    console.log(`users ${await n('select count(*) n from users')}, workspaces ${await n('select count(*) n from orgs')}`);
    for (const s of ['trial', 'active', 'past_due', 'canceled', 'suspended']) console.log(`  ${s.padEnd(10)} ${await n('select count(*) n from orgs where status = ?', s)}`);
    console.log(`sign-ups last 7 days ${await n('select count(*) n from users where created > ?', Date.now() - 7 * day)}, sessions open ${await n('select count(*) n from sessions where expires > ?', Date.now())}`);
    break;
  }
  case 'list': {
    const rows = await db.all("select u.email, u.role, o.status, o.trial_ends, u.created from users u join orgs o on o.id = u.org_id where lower(u.email) like lower(?) order by u.created desc limit 200", '%' + (a || '') + '%');
    for (const r of rows) console.log(`${r.email.padEnd(40)} ${r.role.padEnd(7)} ${r.status.padEnd(10)} joined ${when(r.created)}  trial ends ${when(r.trial_ends)}`);
    console.log(rows.length + ' shown');
    break;
  }
  case 'show': await show(user(a)); break;
  case 'suspend': { const u = await user(a); await db.run("update orgs set status = 'suspended' where id = ?", u.org_id); tenants.init(); await db.audit('admin_suspend', { org: u.org_id, detail: a }); console.log('Suspended. A running workspace process stops by itself when idle.'); break; }
  case 'unsuspend': { const u = await user(a); await db.run("update orgs set status = case when stripe_subscription is not null then 'active' else 'trial' end where id = ?", u.org_id); await db.audit('admin_unsuspend', { org: u.org_id, detail: a }); await show(user(a)); break; }
  case 'extend-trial': { const u = await user(a); const d = Number(b); if (!d) { console.error('Give a number of days.'); process.exit(1); } const o = await db.one('select * from orgs where id = ?', u.org_id); await db.run("update orgs set trial_ends = ?, status = case when status in ('trial','canceled') then 'trial' else status end where id = ?", Math.max(o.trial_ends || 0, Date.now()) + d * day, u.org_id); await db.audit('admin_extend_trial', { org: u.org_id, detail: `${a} +${d}d` }); await show(user(a)); break; }
  case 'grant': { const u = await user(a); await db.run("update orgs set status = 'active' where id = ?", u.org_id); await db.audit('admin_grant', { org: u.org_id, detail: a }); await show(user(a)); break; }
  case 'enterprise': {
    const u = await user(a); const seats = Number(b), months = Number(c);
    if (!(seats >= 1) || !(months >= 1)) { console.error('Give seats and months, for example: enterprise owner@company.com 25 12'); process.exit(1); }
    const o = await db.one('select * from orgs where id = ?', u.org_id);
    const from = Math.max(Date.now(), o.paid_until || 0); // przedłużenie liczy się od końca obecnego okresu
    const until = new Date(from); until.setMonth(until.getMonth() + months);
    await db.run("update orgs set status = 'active', plan = 'enterprise', seats = ?, paid_until = ? where id = ?", seats, until.getTime(), u.org_id);
    await db.audit('admin_enterprise', { org: u.org_id, detail: `${seats} seats until ${until.toISOString().slice(0, 10)}` });
    await show(user(a)); break;
  }
  case 'verify': { const u = await user(a); await db.run('update users set email_verified = 1 where id = ?', u.id); await show(user(a)); break; }
  case 'disable': { const u = await user(a); await db.run('update users set disabled = 1 where id = ?', u.id); await db.run('delete from sessions where user_id = ?', u.id); await show(user(a)); break; }
  case 'enable': { const u = await user(a); await db.run('update users set disabled = 0 where id = ?', u.id); await show(user(a)); break; }
  case 'audit': { const u = await user(a); for (const r of await db.all('select * from audit where user_id = ? or org_id = ? order by ts desc limit ?', u.id, u.org_id, Number(b) || 30)) console.log(`${when(r.ts)}  ${r.type.padEnd(20)} ${r.detail || ''} ${r.ip || ''}`); break; }
  case 'import-sqlite': {
    const file = path.resolve(a || path.join(cfg.DATA, 'gateway.db'));
    const r = await copyFromSqlite(file, { force: b === '--force' });
    console.log(`Copied ${file} into ${kind}: ` + Object.entries(r).map(([t, n]) => `${t} ${n}`).join(', '));
    break;
  }
  default: console.log(fs_help());
}
await db.close();
}

/** Copies every row of a SQLite gateway.db into the open database (PostgreSQL), in one transaction. */
async function copyFromSqlite(file, { force = false } = {}) {
  if (db.kind() !== 'postgres') throw new Error('Set DATABASE_URL first: import-sqlite copies INTO PostgreSQL.');
  if (!require('fs').existsSync(file)) throw new Error('No SQLite database at ' + file);
  const { DatabaseSync } = require('node:sqlite');
  const src = new DatabaseSync(file, { readOnly: true });
  try {
    if (!force && (await db.one('select count(*) n from users')).n > 0) throw new Error('The PostgreSQL database already has users. Add --force to copy anyway (existing rows are kept, the same ids are skipped).');
    const counts = {};
    await db.tx(async () => {
      for (const t of db.ORDER) {
        const rows = /** @type {any[]} */ (src.prepare(`select * from ${t}`).all());
        let n = 0;
        for (const row of rows) {
          const cols = Object.keys(row);
          const over = t === 'audit' ? ' overriding system value' : '';
          const r = await db.run(`insert into ${t}(${cols.join(',')})${over} values(${cols.map(() => '?').join(',')}) on conflict do nothing`, ...cols.map((k) => (typeof row[k] === 'bigint' ? Number(row[k]) : row[k])));
          n += r.changes;
        }
        counts[t] = n;
      }
      // The next audit id continues after the copied ones.
      await db.run("select setval(pg_get_serial_sequence('audit','id'), greatest((select coalesce(max(id),0) from audit), 1))");
    });
    return counts;
  } finally { src.close(); }
}
function fs_help() { return require('fs').readFileSync(__filename, 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'); }

if (require.main === module) main().catch((e) => { console.error(e && e.message || e); process.exit(1); });
module.exports = { copyFromSqlite };
