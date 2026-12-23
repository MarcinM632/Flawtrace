// Reads the database of the tested application: which tables there are, and one SELECT at a time. PostgreSQL, MySQL and
// MariaDB through lib/db-postgres.js and lib/db-mysql.js, SQLite through Node itself. The database enforces "read only";
// the check of the statement below refuses early, and refuses functions that reach outside the data.
const fs = require('fs');
const hidden = require('./hidden');

const ROWS = 50, CELL = 1500;
const LABEL = { postgres: 'PostgreSQL', mysql: 'MySQL', sqlite: 'SQLite' };

/** The address a person typed: postgres://user:password@host/db, mysql://…, jdbc:…, sqlite:file or a file name. */
function parse(address, password = '') {
  let a = String(address || '').trim();
  if (!a) throw new Error('No address of the database.');
  if (/^(sqlite|file):/i.test(a)) return { kind: 'sqlite', file: decodeURI(a.replace(/^(jdbc:)?(sqlite|file):(\/\/)?/i, '').replace(/^\/(?=[A-Za-z]:[\\/])/, '')) };
  a = a.replace(/^jdbc:/i, '');
  if (/^sqlite:/i.test(a)) return { kind: 'sqlite', file: a.slice(7) };
  if (!/^[a-z][a-z0-9+]+:\/\//i.test(a)) {
    if (/\.(db|db3|sqlite|sqlite3)$/i.test(a)) return { kind: 'sqlite', file: a };
    throw new Error('Write the address like postgres://user@host:5432/database, mysql://user@host:3306/database or sqlite:/path/app.db.');
  }
  let u; try { u = new URL(a); } catch (_) { throw new Error('The address of the database is not valid. A special character in the user name must be written as %XX.'); }
  const scheme = u.protocol.slice(0, -1).toLowerCase().replace(/\+.*$/, '');
  const kind = /^postgres(ql)?$/.test(scheme) ? 'postgres' : /^(mysql|mariadb)$/.test(scheme) ? 'mysql' : '';
  if (!kind) throw new Error(`${scheme} is not supported. Flawtrace reads PostgreSQL, MySQL, MariaDB and SQLite.`);
  const q = u.searchParams, dec = (s) => { try { return decodeURIComponent(s); } catch (_) { return s; } };
  const mode = String(q.get('sslmode') || q.get('ssl-mode') || q.get('sslMode') || '').toLowerCase().replace(/_/g, '-');
  const ssl = /^disabled?$/.test(mode) ? 'disable' : /^verify/.test(mode) ? 'verify-full' : /^required?$/.test(mode) || /^(true|1)$/.test(q.get('ssl') || q.get('useSSL') || '') ? 'require' : 'prefer';
  const user = dec(u.username) || q.get('user') || '';
  if (!u.hostname) throw new Error('The address of the database has no host.');
  if (!user) throw new Error('The address of the database has no user name: ' + scheme + '://user@host/database.');
  return { kind, host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (kind === 'postgres' ? 5432 : 3306), user, password: password || dec(u.password) || q.get('password') || '', database: dec(u.pathname.slice(1)), ssl };
}
/** The host and port as an address for lib/net-guard.js. */
/** @param {{ host?: string, port?: number }} cfg */
const httpOf = ({ host = '', port }) => `http://${host.includes(':') ? `[${host}]` : host}:${port}/`;
/** The address without its password, and the password: they are kept apart, the password as a secret. */
function split(address) {
  const a = String(address || '').trim(); let password = '';
  const m = /^((?:jdbc:)?[a-z][a-z0-9+]+:\/\/[^\s:/@]*):(.*)@([^@]*)$/i.exec(a);
  let url = a;
  if (m) { url = m[1] + '@' + m[3]; try { password = decodeURIComponent(m[2]); } catch (_) { password = m[2]; } }
  url = url.replace(/([?&])password=([^&]*)&?/i, (_, s, p) => { try { password = decodeURIComponent(p); } catch (_e) { password = p; } return s; }).replace(/[?&]$/, '');
  return { url, password };
}

const REACHES_OUT = /\b(pg_sleep\w*|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_read_\w+|pg_ls_\w+|pg_stat_file|pg_switch_wal|pg_promote|pg_create\w*|pg_drop\w*|pg_logical\w*|pg_(?:try_)?advisory\w*|lo_\w+|dblink\w*|query_to_\w+|table_to_\w+|database_to_\w+|cursor_to_\w+|set_config|setval|nextval|sleep|benchmark|get_lock|release_\w*lock\w*|load_file|load_extension|readfile|writefile|fts3_tokenizer|sys_exec|sys_eval|master_pos_wait|source_pos_wait)\s*\(/i;
/** The statement without texts and comments, to look at its words. */
function bare(sql) {
  return String(sql).replace(/'(?:[^'\\]|\\[\s\S]|'')*'|(\$[A-Za-z_]*\$)[\s\S]*?\1|--[^\n]*|\/\*[\s\S]*?\*\/|"((?:[^"]|"")*)"|`([^`]*)`/g, (m, _d, q, b) => (q !== undefined ? q : b !== undefined ? b : ' '));
}
/** One SELECT, or an error that says what is wrong. */
function statement(sql) {
  const s = String(sql || '').trim().replace(/;\s*$/, '');
  if (!s) throw new Error('No statement.');
  if (/\/\*[!M]/.test(s)) throw new Error('Comments that the database runs are refused.');
  const b = bare(s).trim();
  if (!/^\(*\s*(select|with|values|table|show|describe|desc|explain)\b/i.test(b)) throw new Error('Only one reading statement is accepted: SELECT, WITH, SHOW, DESCRIBE or EXPLAIN. Change data through the application.');
  if (b.includes(';')) throw new Error('Only one statement at a time.');
  if (/\binto\s+(outfile|dumpfile)\b|\bfor\s+(no\s+key\s+)?(update|share|key\s+share)\b|\block\s+in\s+share\b/i.test(b)) throw new Error('A statement that locks rows or writes a file is refused.');
  const out = REACHES_OUT.exec(b);
  if (out) throw new Error(`The function ${out[1]} is refused: it reaches outside the data.`);
  return s;
}

const clip = (v) => (typeof v === 'string' && v.length > CELL ? v.slice(0, CELL) + `… (${v.length} characters)` : v);
/** Rows as objects, with secrets hidden by the name of the column in its table, also under another name in the answer. */
function present(r, sql) {
  const mentions = bare(sql).split(/[^\w]+/).some((w) => hidden.isSecret(w));
  const names = []; for (const c of r.columns) { let n = c.name || 'column', k = 2; while (names.includes(n)) n = `${c.name}_${k++}`; names.push(n); }
  const cell = (v, c, n) => {
    if (v === null) return v;
    if (hidden.isSecret(c.source) || hidden.isSecret(c.name)) return typeof v === 'number' && !c.source ? v : hidden.describe(v);
    if (!c.source && mentions && typeof v === 'string' && !/^-?\d+(\.\d+)?$/.test(v)) return hidden.describe(v); // an expression of a statement that names a secret column
    if (!c.source && typeof v === 'string' && /^\{?"?\([\s\S]*,[\s\S]*\)"?\}?$/.test(v)) return '‹a whole row as text is not shown: select its columns›'; // it has no names to hide by
    return clip(typeof v === 'object' ? hidden.value(n, Buffer.isBuffer(v) || v instanceof Uint8Array ? `${v.length} bytes` : v) : typeof v === 'string' ? hidden.text(v) : typeof v === 'bigint' ? String(v) : v);
  };
  return { rows: r.rows.map((row) => Object.fromEntries(row.map((v, i) => [names[i], cell(v, r.columns[i], names[i])]))), columns: names, more: r.more };
}

/** SQLite through Node, opened for each statement, so it never holds a lock of the application. */
function sqlite(file) {
  if (!fs.existsSync(file)) throw new Error(`There is no file ${file}.`);
  let lib; try { lib = require('node:sqlite'); } catch (_) { throw new Error('Reading SQLite needs Node 22.13 or newer.'); }
  return {
    version: 'SQLite', alive: () => true, close: () => {},
    query: async (sql, { max = ROWS } = {}) => {
      const db = new lib.DatabaseSync(file, { readOnly: true });
      try {
        const st = /** @type {any} */ (db.prepare(sql)); st.setReadBigInts(true);
        const arrays = !!st.setReturnArrays; if (arrays) st.setReturnArrays(true); // two columns of one name, as in a join, stay two
        const columns = (st.columns ? st.columns() : []).map((c) => ({ name: c.name, source: c.column || '' })), rows = []; let more = false;
        if (!arrays && new Set(columns.map((c) => c.name)).size < columns.length) throw new Error('Two columns have the same name: give one of them another name with AS.');
        for (const row of st.iterate()) {
          if (rows.length >= max) { more = true; break; }
          if (!columns.length && !arrays) columns.push(...Object.keys(row).map((name) => ({ name, source: name })));
          rows.push((arrays ? [...row] : columns.map((c) => row[c.name])).map((v) => (typeof v === 'bigint' && Number.isSafeInteger(Number(v)) ? Number(v) : v === undefined ? null : v)));
        }
        return { columns, rows, more };
      } finally { db.close(); }
    },
  };
}

const TABLES = {
  postgres: "SELECT CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END, a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod) FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','p','v','m','f') AND a.attnum > 0 AND NOT a.attisdropped AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%' ORDER BY 1, a.attnum",
  mysql: 'SELECT table_name, column_name, column_type FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position',
  sqlite: "SELECT m.name AS t, p.name AS c, p.type AS k FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY m.name, p.cid",
};

/** open({ url, password }) -> { label, tables(), query(sql), close() }. Connects at the first use, and again after a break. */
function open({ url, password = '' }) {
  const cfg = parse(url, password);
  let link = null, opening = null;
  async function connection() {
    if (link && link.alive()) return link;
    if (!opening) opening = (async () => {
      const hosted = require('./hosted').HOSTED;
      if (cfg.kind === 'sqlite') { if (hosted) throw new Error('Flawtrace Cloud cannot read a database file.'); return sqlite(cfg.file); }
      if (hosted) await require('./net-guard').assertPublicUrl(httpOf(cfg));
      try { return await require(cfg.kind === 'postgres' ? './db-postgres' : './db-mysql').connect(cfg); } catch (e) {
        if (e.code === 'ECONNREFUSED') throw new Error(`Nothing answers at ${cfg.host}:${cfg.port}. Is the database running, and is this its port?`);
        if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') throw new Error(`The host ${cfg.host} was not found.`);
        throw e;
      }
    })();
    try { link = await opening; } finally { opening = null; }
    return link;
  }
  async function ask(sql, opt) {
    const c = await connection();
    try { return await c.query(sql, opt); } catch (e) { if (c.alive()) throw e; link = null; if (!/closed the connection/.test(e.message)) throw e; return (await connection()).query(sql, opt); } // e.g. closed after a long pause
  }
  return {
    kind: cfg.kind, label: LABEL[cfg.kind], where: cfg.kind === 'sqlite' ? cfg.file : `${cfg.host}:${cfg.port}/${cfg.database}`,
    version: async () => (await connection()).version,
    /** [{ name, columns: [{ name, type }] }] */
    async tables() {
      const by = new Map();
      for (const [t, name, type] of (await ask(TABLES[cfg.kind], { max: 20000 })).rows) { if (!by.has(t)) by.set(t, []); by.get(t).push({ name, type: String(type || '') }); }
      return [...by].map(([name, columns]) => ({ name, columns }));
    },
    async query(sql, { max = ROWS } = {}) { const s = statement(sql); return present(await ask(s, { max }), s); },
    close: () => { if (link) link.close(); link = null; },
  };
}

module.exports = { ROWS, bare, httpOf, open, parse, split, statement };
