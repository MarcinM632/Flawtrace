// A small MySQL and MariaDB client for reading: TLS, sign-in with a password (caching_sha2_password, mysql_native_password)
// and one statement at a time. Several statements in one text are never switched on, so the server refuses a second one.
const crypto = require('crypto');
const net = require('net');
const tls = require('tls');

const hash = (kind, ...b) => { const h = crypto.createHash(kind); for (const x of b) h.update(x); return h.digest(); };
const xor = (a, b) => Buffer.from(a.map((x, i) => x ^ b[i % b.length]));
const F = { LONG_PASSWORD: 1, LONG_FLAG: 4, WITH_DB: 8, PROTOCOL_41: 512, SSL: 2048, TRANSACTIONS: 8192, SECURE: 32768, PLUGIN_AUTH: 1 << 19 };

/** The proof of the password for a plugin. */
function proof(plugin, password, salt) {
  if (!password) return Buffer.alloc(0);
  if (plugin === 'mysql_native_password') { const a = hash('sha1', password); return xor(a, hash('sha1', salt, hash('sha1', a))); }
  if (plugin === 'caching_sha2_password') { const a = hash('sha256', password); return xor(a, hash('sha256', hash('sha256', a), salt)); }
  throw new Error(`The database asks for a way to sign in that is not supported (${plugin}).`);
}

function reader(b) {
  let i = 0;
  const r = {
    left: () => b.length - i,
    u8: () => b[i++], u16: () => { i += 2; return b.readUInt16LE(i - 2); }, u32: () => { i += 4; return b.readUInt32LE(i - 4); },
    skip: (n) => { i += n; }, bytes: (n) => { i += n; return b.subarray(i - n, i); },
    z: () => { let end = b.indexOf(0, i); if (end < 0) end = b.length; const s = b.toString('utf8', i, end); i = end + 1; return s; },
    len: () => { const c = b[i++]; if (c < 251) return c; if (c === 251) return -1; if (c === 252) return r.u16(); if (c === 253) { i += 3; return b.readUIntLE(i - 3, 3); } i += 8; return Number(b.readBigUInt64LE(i - 8)); },
    str: () => { const n = r.len(); return n < 0 ? null : r.bytes(n).toString('utf8'); },
  };
  return r;
}
const errorOf = (b) => { const m = b.toString('utf8', 3).replace(/^#.{5}/, ''); return Object.assign(new Error(m || 'database error'), { code: b.readUInt16LE(1) }); };
const NUMBERS = new Set([1, 2, 3, 4, 5, 8, 9, 13]); // the integer types, float, double, year
function value(text, c) {
  if (text === null) return null;
  if (NUMBERS.has(c.type)) { const n = Number(text); return Number.isFinite(n) && (Number.isSafeInteger(n) || !/^-?\d+$/.test(text)) ? n : text; }
  if (c.type === 245) { try { return JSON.parse(text); } catch (_) { return text; } }
  if (c.type === 16) return text.length === 1 ? text.charCodeAt(0) : text; // BIT(1), often a yes or no
  return text;
}

/** connect({ host, port, user, password, database, ssl }) -> { query, close, version }; ssl as in lib/db-postgres.js. */
async function connect({ host, port = 3306, user, password = '', database = '', ssl = 'prefer', timeoutMs = 10000 }) {
  /** @type {any} */
  let socket = net.connect({ host, port });
  let buf = Buffer.alloc(0), dead = null, wake = () => {}, seq = 0;
  const queue = [];
  const kill = (e) => { if (!dead) dead = e; wake(); };
  let part = [];
  const listen = (s) => {
    s.on('data', (d) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      while (buf.length >= 4) {
        const len = buf.readUIntLE(0, 3); if (buf.length < len + 4) break;
        seq = (buf[3] + 1) & 255; part.push(buf.subarray(4, 4 + len)); buf = buf.subarray(4 + len);
        if (len < 0xffffff) { queue.push(part.length > 1 ? Buffer.concat(part) : part[0]); part = []; }
      }
      wake();
    });
    s.on('error', kill); s.on('close', () => kill(new Error(`${host}:${port} closed the connection.`)));
  };
  listen(socket);
  const send = (b) => { const h = Buffer.alloc(4); h.writeUIntLE(b.length, 0, 3); h[3] = seq++; socket.write(Buffer.concat([h, b])); };
  async function next(ms) {
    const end = Date.now() + ms;
    for (;;) {
      if (queue.length) return queue.shift();
      if (dead) throw dead;
      const left = end - Date.now();
      if (left <= 0) { socket.destroy(); throw new Error('The database did not answer in time.'); }
      await new Promise((r) => { const t = setTimeout(r, left); wake = () => { clearTimeout(t); r(undefined); }; });
    }
  }
  let version = '', secure = false;
  try {
    const hello = await next(timeoutMs);
    if (hello[0] === 255) throw errorOf(hello);
    const r = reader(hello); r.u8(); version = r.z(); r.u32();
    let salt = Buffer.from(r.bytes(8)); r.u8();
    let caps = r.u16(); r.u8(); r.u16(); caps |= r.u16() << 16;
    const n = r.u8(); r.skip(10); salt = Buffer.concat([salt, r.bytes(Math.max(12, n - 9))]).subarray(0, 20); r.skip(1);
    let plugin = caps & F.PLUGIN_AUTH ? r.z() : 'mysql_native_password';
    let flags = F.LONG_PASSWORD | F.LONG_FLAG | F.PROTOCOL_41 | F.TRANSACTIONS | F.SECURE | F.PLUGIN_AUTH | (database ? F.WITH_DB : 0);
    const head = () => { const b = Buffer.alloc(32); b.writeUInt32LE(flags >>> 0, 0); b.writeUInt32LE(64e6, 4); b[8] = 45; return b; }; // utf8mb4
    if (ssl !== 'disable' && caps & F.SSL) {
      flags |= F.SSL; send(head());
      const plain = socket; plain.removeAllListeners('data'); plain.removeAllListeners('close'); plain.removeAllListeners('error');
      socket = await new Promise((resolve, reject) => {
        const s = tls.connect({ socket: plain, ...(net.isIP(host) ? {} : { servername: host }), rejectUnauthorized: ssl === 'verify-full' }, () => { s.off('error', reject); resolve(s); });
        s.once('error', reject);
      });
      listen(socket); secure = true;
    } else if (ssl === 'require' || ssl === 'verify-full') throw new Error(`The database does not offer an encrypted connection (sslmode=${ssl}).`);
    let known = plugin; try { proof(plugin, 'x', salt); } catch (_) { known = 'mysql_native_password'; } // the server then asks to switch
    const p = proof(known, password, salt);
    send(Buffer.concat([head(), Buffer.from(user + '\0'), Buffer.from([p.length]), p, ...(database ? [Buffer.from(database + '\0')] : []), Buffer.from(known + '\0')]));
    plugin = known;
    for (;;) {
      const b = await next(timeoutMs);
      if (b[0] === 255) throw errorOf(b);
      if (b[0] === 0) break;
      if (b[0] === 254) { const x = reader(b); x.u8(); plugin = x.z(); salt = Buffer.from(x.bytes(Math.min(20, x.left()))); send(proof(plugin, password, salt)); continue; }
      if (b[0] === 1 && b[1] === 3) continue; // the short way worked
      if (b[0] === 1 && b[1] === 4) { // the whole password is needed: over TLS as it is, else encrypted with the key of the server
        if (secure) { send(Buffer.from(password + '\0')); continue; }
        send(Buffer.from([2]));
        const key = await next(timeoutMs); if (key[0] === 255) throw errorOf(key);
        send(crypto.publicEncrypt({ key: key.toString('utf8', 1), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, xor(Buffer.from(password + '\0'), salt)));
        continue;
      }
      throw new Error('The database answered the sign-in in a way that is not supported.');
    }
  } catch (e) { socket.destroy(); throw e; }

  async function run(sql, ms = timeoutMs, keep = 1000) {
    seq = 0; send(Buffer.concat([Buffer.from([3]), Buffer.from(sql)]));
    const first = await next(ms);
    if (first[0] === 255) throw errorOf(first);
    if (first[0] === 0) return { columns: [], rows: [] };
    if (first[0] === 251) { send(Buffer.alloc(0)); await next(ms).catch(() => {}); throw new Error('The database asked for a file; that is refused.'); }
    const columns = [];
    for (let n = reader(first).len(); n > 0; n--) { const r = reader(await next(ms)); r.str(); r.str(); r.str(); const table = r.str(), name = r.str(), org = r.str(); r.u8(); r.u16(); r.u32(); columns.push({ name, table, org, type: r.u8() }); }
    await next(ms); // the end of the columns
    const rows = [];
    for (;;) {
      const b = await next(ms);
      if (b[0] === 255) throw errorOf(b);
      if (b[0] === 254 && b.length < 9) break;
      if (rows.length > keep) continue; // a LIMIT in the statement goes over the setting: read on, keep no more
      const r = reader(b); rows.push(columns.map((c) => value(r.str(), c)));
    }
    return { columns, rows };
  }
  const maria = /maria/i.test(version);
  /** @type {Promise<any>} */ let busy = Promise.resolve();
  function query(sql, { max = 50, ms = timeoutMs } = {}) {
    const job = busy.then(async () => {
      await run(maria ? `SET SESSION max_statement_time = ${ms / 1000}, lock_wait_timeout = 2, sql_select_limit = ${max + 1}` : `SET SESSION max_execution_time = ${Math.round(ms)}, lock_wait_timeout = 2, sql_select_limit = ${max + 1}`);
      await run('START TRANSACTION READ ONLY');
      try {
        const r = await run(sql, ms + 2000, max);
        return { columns: r.columns.map((c) => ({ name: c.name, source: c.org || '' })), rows: r.rows.slice(0, max), more: r.rows.length > max };
      } finally { if (!dead) await run('ROLLBACK').catch(() => {}); }
    });
    busy = job.catch(() => {});
    return job;
  }
  return { query, close: () => { try { seq = 0; send(Buffer.from([1])); socket.end(); } catch (_) { /* closed */ } socket.unref(); }, alive: () => !dead, version: (maria ? 'MariaDB ' : 'MySQL ') + (/\d+\.\d+\.\d+/.exec(version.replace(/^5\.5\.5-/, '')) || [''])[0] };
}

module.exports = { connect };
