// A small PostgreSQL client for reading (protocol 3.0): TLS, password sign-in (SCRAM-SHA-256, MD5, clear text) and one
// statement at a time through the extended protocol, which takes no second statement after a semicolon.
const crypto = require('crypto');
const net = require('net');
const tls = require('tls');

const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const hmac = (k, b) => crypto.createHmac('sha256', k).update(b).digest();
const cstr = (s) => Buffer.from(String(s) + '\0');
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const i16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const msg = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from(type), i32(body.length + 4), body]); };

/** The fields of an ErrorResponse as one sentence. */
function errorOf(b) {
  const f = {};
  for (let i = 0; i < b.length && b[i];) { const end = b.indexOf(0, i + 1); f[String.fromCharCode(b[i])] = b.toString('utf8', i + 1, end); i = end + 1; }
  return Object.assign(new Error(`${f.M || 'database error'}${f.H ? ` (${f.H})` : ''}`), { code: f.C || '' });
}

const NUMBERS = new Set([20, 21, 23, 26, 700, 701]); // int8, int2, int4, oid, float4, float8
function value(text, type) {
  if (text === null) return null;
  if (type === 16) return text === 't';
  if (NUMBERS.has(type)) { const n = Number(text); return Number.isFinite(n) && (Number.isSafeInteger(n) || !/^-?\d+$/.test(text)) ? n : text; }
  if (type === 114 || type === 3802) { try { return JSON.parse(text); } catch (_) { return text; } }
  return text; // numeric stays a text: 10.10 is not 10.1
}

function scram(password) {
  const nonce = crypto.randomBytes(18).toString('base64');
  const bare = 'n=,r=' + nonce;
  let signature = '';
  return {
    first: 'n,,' + bare,
    final(server) {
      const at = Object.fromEntries(server.split(',').map((x) => [x[0], x.slice(2)]));
      if (!at.r || !at.r.startsWith(nonce) || !(Number(at.i) > 0)) throw new Error('The database answered the sign-in wrongly.');
      const salted = crypto.pbkdf2Sync(password.normalize('NFKC'), Buffer.from(at.s, 'base64'), Math.min(Number(at.i), 1e6), 32, 'sha256');
      const key = hmac(salted, 'Client Key'), noProof = 'c=biws,r=' + at.r;
      const all = `${bare},${server},${noProof}`, sig = hmac(sha256(key), all);
      signature = hmac(hmac(salted, 'Server Key'), all).toString('base64');
      return `${noProof},p=${Buffer.from(key.map((x, i) => x ^ sig[i])).toString('base64')}`;
    },
    check(server) { if (server !== 'v=' + signature) throw new Error('The database could not prove that it knows the password.'); },
  };
}

/**
 * connect({ host, port, user, password, database, ssl: 'disable'|'prefer'|'require'|'verify-full' }) -> { query, close, version }.
 * As in psql: "prefer" and "require" encrypt without checking the certificate, "verify-full" checks it.
 */
async function connect({ host, port = 5432, user, password = '', database = '', ssl = 'prefer', timeoutMs = 10000 }) {
  /** @type {any} */
  let socket = await new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    s.setTimeout(timeoutMs, () => s.destroy(new Error(`No answer from ${host}:${port}.`)));
    s.once('error', reject); s.once('connect', () => { s.off('error', reject); resolve(s); });
  });
  if (ssl !== 'disable') {
    const yes = await new Promise((resolve, reject) => { socket.once('error', reject); socket.once('close', () => reject(new Error(`${host}:${port} closed the connection.`))); socket.once('data', (d) => resolve(d[0] === 83)); socket.write(Buffer.concat([i32(8), i32(80877103)])); });
    socket.removeAllListeners('close'); socket.removeAllListeners('error');
    if (!yes && ssl !== 'prefer') { socket.destroy(); throw new Error('The database does not offer an encrypted connection (sslmode=' + ssl + ').'); }
    if (yes) socket = await new Promise((resolve, reject) => {
      const s = tls.connect({ socket, ...(net.isIP(host) ? {} : { servername: host }), rejectUnauthorized: ssl === 'verify-full' }, () => { s.off('error', reject); resolve(s); });
      s.once('error', reject);
    });
  }
  let buf = Buffer.alloc(0), dead = null, wake = () => {};
  const queue = [];
  const kill = (e) => { if (!dead) dead = e; wake(); };
  socket.on('data', (d) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    for (;;) {
      if (buf.length < 5) break;
      const len = buf.readInt32BE(1) + 1;
      if (len > 64e6) { socket.destroy(); return kill(new Error('The answer of the database is too large.')); }
      if (buf.length < len) break;
      queue.push([String.fromCharCode(buf[0]), buf.subarray(5, len)]); buf = buf.subarray(len);
    }
    wake();
  });
  socket.on('error', kill); socket.on('close', () => kill(new Error('The database closed the connection.')));
  socket.setTimeout(0);
  /** The next message; notices and parameter reports are left out. */
  async function next(ms) {
    const end = Date.now() + ms;
    for (;;) {
      while (queue.length) { const m = queue.shift(); if (m[0] !== 'N' && m[0] !== 'A') return m; }
      if (dead) throw dead;
      const left = end - Date.now();
      if (left <= 0) { socket.destroy(); throw new Error('The database did not answer in time.'); }
      await new Promise((r) => { const t = setTimeout(r, left); wake = () => { clearTimeout(t); r(undefined); }; });
    }
  }
  const info = {};
  try {
    const start = Buffer.concat([i32(196608), cstr('user'), cstr(user), cstr('database'), cstr(database || user), cstr('client_encoding'), cstr('UTF8'), cstr('application_name'), cstr('Flawtrace'), Buffer.from([0])]);
    socket.write(Buffer.concat([i32(start.length + 4), start]));
    const auth = scram(password);
    for (;;) {
      const [t, b] = await next(timeoutMs);
      if (t === 'E') throw errorOf(b);
      if (t === 'Z') break;
      if (t === 'S') { const [k, v] = b.toString('utf8').split('\0'); info[k] = v; }
      if (t !== 'R') continue;
      const kind = b.readInt32BE(0);
      if (kind === 0) continue;
      if (kind === 3) socket.write(msg('p', cstr(password)));
      else if (kind === 5) socket.write(msg('p', cstr('md5' + md5(Buffer.concat([Buffer.from(md5(password + user)), b.subarray(4, 8)])))));
      else if (kind === 10) {
        if (!b.toString('latin1', 4).split('\0').includes('SCRAM-SHA-256')) throw new Error('The database asks for a way to sign in that is not supported.');
        const first = Buffer.from(auth.first); socket.write(msg('p', cstr('SCRAM-SHA-256'), i32(first.length), first));
      } else if (kind === 11) socket.write(msg('p', Buffer.from(auth.final(b.toString('utf8', 4)))));
      else if (kind === 12) auth.check(b.toString('utf8', 4));
      else throw new Error('The database asks for a way to sign in that is not supported (only a password).');
    }
  } catch (e) { socket.destroy(); throw e; }

  /** One statement. Reads at most `max` rows. */
  async function run(sql, max = 0, ms = timeoutMs) {
    socket.write(Buffer.concat([msg('P', cstr(''), cstr(sql), i16(0)), msg('B', cstr(''), cstr(''), i16(0), i16(0), i16(0)), msg('D', Buffer.from('P\0')), msg('E', cstr(''), i32(max)), msg('S')]));
    let columns = [], more = false, failed = null; const rows = [];
    for (;;) {
      const [t, b] = await next(ms);
      if (t === 'E') failed = errorOf(b);
      else if (t === 's') more = true;
      else if (t === 'T') {
        let i = 2; columns = [];
        for (let n = b.readInt16BE(0); n > 0; n--) { const end = b.indexOf(0, i); columns.push({ name: b.toString('utf8', i, end), table: b.readUInt32BE(end + 1), number: b.readInt16BE(end + 5), type: b.readUInt32BE(end + 7) }); i = end + 19; }
      } else if (t === 'D') {
        let i = 2; const row = [];
        for (let k = 0, n = b.readInt16BE(0); k < n; k++) { const len = b.readInt32BE(i); i += 4; if (len < 0) row.push(null); else { row.push(value(b.toString('utf8', i, i + len), (columns[k] || {}).type)); i += len; } }
        rows.push(row);
      } else if (t === 'Z') break;
    }
    if (failed) throw failed;
    return { columns, rows, more };
  }
  const names = new Map(); // "table:column number" -> the name of the column in its table
  /** @type {Promise<any>} */ let busy = Promise.resolve();
  /** One read in its own read-only transaction; the settings last as long as it does, so a connection pooler is safe. */
  function query(sql, { max = 50, ms = timeoutMs } = {}) {
    const job = busy.then(async () => {
      await run('BEGIN READ ONLY');
      try {
        await run(`SET LOCAL statement_timeout = ${Math.round(ms)}`); await run('SET LOCAL lock_timeout = 2000');
        const r = await run(sql, max, ms + 2000);
        const ask = r.columns.filter((c) => c.table && !names.has(`${c.table}:${c.number}`));
        if (ask.length) for (const [t, n, name] of (await run(`SELECT attrelid::int8, attnum, attname FROM pg_catalog.pg_attribute WHERE ${[...new Set(ask.map((c) => `(attrelid = ${c.table} AND attnum = ${c.number})`))].join(' OR ')}`)).rows) names.set(`${t}:${n}`, name);
        return { columns: r.columns.map((c) => ({ name: c.name, source: c.table ? names.get(`${c.table}:${c.number}`) || c.name : '' })), rows: r.rows, more: r.more };
      } finally { if (!dead) await run('ROLLBACK').catch(() => {}); }
    });
    busy = job.catch(() => {});
    return job;
  }
  return { query, close: () => { try { socket.end(msg('X')); } catch (_) { /* closed */ } socket.unref(); }, alive: () => !dead, version: 'PostgreSQL ' + (info.server_version || '').split(' ')[0] };
}

module.exports = { connect };
