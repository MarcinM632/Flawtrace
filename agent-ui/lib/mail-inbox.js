// The test mail inbox: the e-mails the application under test sends (sign-up confirmation, password reset, a one-time
// code, an order confirmation) reach the UI Tests agent, so those flows can be tested end to end.
//
// Where the mail comes from (Settings > Test mail, stored in <data>/mail.json):
//   builtin  a small SMTP receiver inside Flawtrace (no relay: it only stores what it receives). Point the SMTP host of
//            the test environment at it (default port 2525). Not in the hosted version: one receiver cannot tell
//            whose mail it is.
//   mailpit  an existing Mailpit of the team, read through its API (/api/v1/messages).
//   mailhog  an existing MailHog, read through its API (/api/v2/messages).
// The agent reads it through tools the browser proxy adds (mcp/ui-budget-proxy.js): mail_address, mail_wait,
// mail_list, mail_read. They are outside the browser budget. A run sees only mail received after it started, and
// without an explicit address only mail to addresses with its data tag, so it never reads another run's mail.
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');

const PROVIDERS = ['off', 'builtin', 'mailpit', 'mailhog'];
const DEFAULT_DOMAIN = 'mail.flawtrace.test';
const KEEP = 500, KEEP_DAYS = 7, MAX_BYTES = 2 * 1024 * 1024;

// ---------------------------------------------------------------- settings

const settingsFile = (dataDir) => path.join(dataDir, 'mail.json');
function readSettings(dataDir) {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(dataDir), 'utf8')); } catch (_) { /* none yet */ }
  return {
    provider: PROVIDERS.includes(s.provider) ? s.provider : 'off',
    url: String(s.url || ''), username: String(s.username || ''), password: s.password ? String(s.password) : '',
    domain: String(s.domain || ''), smtpPort: Number(s.smtpPort) || 2525, smtpHost: String(s.smtpHost || '127.0.0.1'),
  };
}
/** Validates and stores the settings; the password is sealed (lib/secrets.js). Returns the public view. */
function writeSettings(dataDir, body, { hosted = false } = {}) {
  const old = readSettings(dataDir);
  const provider = String(body.provider || 'off');
  if (!PROVIDERS.includes(provider)) throw Object.assign(new Error('Unknown mail provider.'), { code: 400 });
  if (provider === 'builtin' && hosted) throw Object.assign(new Error('The built-in receiver is not available in the hosted version; connect your Mailpit or MailHog.'), { code: 400 });
  const url = String(body.url || '').trim().replace(/\/+$/, '');
  if ((provider === 'mailpit' || provider === 'mailhog') && !/^https?:\/\/[^\s/]+/i.test(url)) throw Object.assign(new Error('Give the address of the web interface, e.g. http://localhost:8025'), { code: 400 });
  const domain = String(body.domain || '').trim().toLowerCase();
  if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw Object.assign(new Error('The domain should look like mail.example.test'), { code: 400 });
  const port = Number(body.smtpPort || 2525);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Object.assign(new Error('The SMTP port should be 1 to 65535.'), { code: 400 });
  const host = String(body.smtpHost || '127.0.0.1').trim();
  if (!/^[\w.:-]+$/.test(host)) throw Object.assign(new Error('The SMTP address should be an IP address or a host name.'), { code: 400 });
  const pass = body.password === undefined || body.password === '' ? old.password : String(body.password);
  const s = { provider, url, username: String(body.username || '').trim(), password: pass ? require('./secrets').seal(require('./secrets').open(pass)) : '', domain, smtpPort: port, smtpHost: host };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(settingsFile(dataDir), JSON.stringify(s, null, 2), { mode: 0o600 });
  return publicSettings(s);
}
const publicSettings = (s) => ({ provider: s.provider, url: s.url, username: s.username, passwordSet: !!s.password, domain: s.domain, smtpPort: s.smtpPort, smtpHost: s.smtpHost });

/** What a run needs to read the mail (handed to the browser proxy in a file of the run, removed when it ends). */
function runConfig(dataDir, { tag, since = Date.now() }) {
  const s = readSettings(dataDir);
  if (s.provider === 'off') return null;
  return { provider: s.provider, url: s.url, username: s.username, password: s.password ? require('./secrets').open(s.password) : '', store: storeDir(dataDir), domain: s.domain || DEFAULT_DOMAIN, tag: String(tag || ''), since };
}

// ---------------------------------------------------------------- parsing (RFC 5322 / MIME, enough for app mail)

function decodeWords(v) {
  return String(v || '').replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (all, cs, enc, text) => {
    try {
      const buf = /b/i.test(enc) ? Buffer.from(text, 'base64') : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (x, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
      return decodeCharset(buf, cs);
    } catch (_) { return all; }
  }).replace(/\?=\s+=\?/g, '?==?');
}
function decodeCharset(buf, charset) {
  const cs = String(charset || 'utf-8').toLowerCase();
  try { return new TextDecoder(/^(us-ascii|ascii)$/.test(cs) ? 'utf-8' : cs).decode(buf); } catch (_) { return buf.toString('utf8'); }
}
function splitHead(raw) {
  const i = raw.search(/\r?\n\r?\n/);
  const head = i < 0 ? raw : raw.slice(0, i);
  const body = i < 0 ? '' : raw.slice(i).replace(/^\r?\n\r?\n/, '');
  const headers = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = line.match(/^([\w-]+):\s*(.*)$/);
    if (m) { const k = m[1].toLowerCase(); headers[k] = headers[k] ? headers[k] + ', ' + m[2] : m[2]; }
  }
  return { headers, body };
}
const param = (h, name) => { const m = String(h || '').match(new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i')); return m ? (m[1] !== undefined ? m[1] : m[2]) : ''; };
function decodeBody(body, encoding, charset) {
  const enc = String(encoding || '').toLowerCase();
  let buf;
  if (enc === 'base64') buf = Buffer.from(body.replace(/\s+/g, ''), 'base64');
  else if (enc === 'quoted-printable') buf = Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (x, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
  else buf = Buffer.from(body, 'latin1');
  return decodeCharset(buf, charset);
}
/** The text and HTML parts of a message (nested multiparts, attachments skipped). */
function parts(raw, depth = 0) {
  const { headers, body } = splitHead(raw);
  const type = String(headers['content-type'] || 'text/plain').toLowerCase();
  if (/^multipart\//.test(type) && depth < 6) {
    const b = param(headers['content-type'], 'boundary');
    if (!b) return { text: '', html: '' };
    const out = { text: '', html: '' };
    for (const p of body.split('--' + b).slice(1)) {
      if (/^--/.test(p)) break;
      const sub = parts(p.replace(/^\r?\n/, ''), depth + 1);
      if (!out.text && sub.text) out.text = sub.text;
      if (!out.html && sub.html) out.html = sub.html;
    }
    return out;
  }
  if (/attachment/i.test(headers['content-disposition'] || '')) return { text: '', html: '' };
  const text = decodeBody(body, headers['content-transfer-encoding'], param(headers['content-type'], 'charset'));
  return /^text\/html/.test(type) ? { text: '', html: text } : /^text\//.test(type) ? { text, html: '' } : { text: '', html: '' };
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const entities = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()] ?? all));
/** HTML as plain text, a link written as "text (address)". */
function htmlText(html) {
  return entities(String(html || '')
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (all, href, t) => `${t.replace(/<[^>]+>/g, '').trim()} (${href})`)
    .replace(/<(br|\/p|\/div|\/tr|\/h\d|\/li)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
}
/** Links of a message: href targets and bare addresses, in order, without duplicates or images. */
function linksOf(text, html) {
  const out = [];
  const add = (u) => { const x = entities(String(u)).replace(/[).,;'"]+$/, ''); if (/^https?:\/\//i.test(x) && !out.includes(x) && !/\.(png|jpe?g|gif|svg)(\?|$)/i.test(x)) out.push(x); };
  for (const m of String(html || '').matchAll(/href\s*=\s*["']([^"']+)["']/gi)) add(m[1]);
  for (const m of String(text || '').matchAll(/https?:\/\/[^\s<>"']+/gi)) add(m[0]);
  return out.slice(0, 30);
}
/** One-time codes: 4 to 8 digits (or 6 to 8 capitals and digits) next to a word for "code", else a lone 6-digit number. */
function codesOf(text) {
  const t = String(text || '');
  const out = [];
  const near = /(code|kod|otp|pin|verification|weryfik|token|one-time|jednorazow)[^\n]{0,40}?\b([0-9]{4,8}|[A-Z0-9]{6,8})\b/gi;
  for (const m of t.matchAll(near)) if (/\d/.test(m[2]) && !out.includes(m[2])) out.push(m[2]);
  if (!out.length) for (const m of t.matchAll(/(?:^|[^\d#/.:-])(\d{6})(?![\d/.:-])/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out.slice(0, 5);
}
const addrs = (v) => [...String(v || '').matchAll(/[\w.+'-]+@[\w.-]+\.\w+/g)].map((m) => m[0].toLowerCase());

/** A raw message as { from, to, subject, date, text, links, codes }. */
function parse(raw, { rcpt = [] } = {}) {
  const { headers } = splitHead(raw);
  const p = parts(raw);
  const text = (p.text || htmlText(p.html)).replace(/\r\n/g, '\n').trim();
  const to = [...new Set([...addrs(headers.to), ...addrs(headers.cc), ...rcpt.map((x) => x.toLowerCase())])];
  return {
    from: decodeWords(headers.from || '').slice(0, 200), to, subject: decodeWords(headers.subject || '').slice(0, 300),
    date: Date.parse(headers.date || '') || Date.now(), text: text.slice(0, 20000), links: linksOf(p.text, p.html), codes: codesOf(text),
  };
}

// ---------------------------------------------------------------- built-in store and SMTP receiver

const storeDir = (dataDir) => path.join(dataDir, 'mail');
function store(dir, msg) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ id, received: Date.now(), ...msg }), { mode: 0o600 });
  // Only the newest KEEP messages, none older than KEEP_DAYS.
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    const cut = Date.now() - KEEP_DAYS * 86400000;
    files.forEach((f, i) => { if (i < files.length - KEEP || parseInt(f, 36) < cut) fs.rmSync(path.join(dir, f), { force: true }); });
  } catch (_) { /* next time */ }
  return id;
}
function storeList(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, KEEP); } catch (_) { return []; }
  return files.map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (_) { return null; } }).filter(Boolean);
}

/**
 * A receive-only SMTP server: EHLO/HELO, MAIL, RCPT, DATA, RSET, NOOP, QUIT. No relay, no authentication, no TLS
 * (a test environment on the same network). Each message is parsed and stored. Returns the net.Server.
 */
function smtpServer({ dir, host = '127.0.0.1', port = 2525, onMessage = null }) {
  const server = net.createServer((sock) => {
    sock.setTimeout(60000, () => sock.destroy());
    let buf = '', inData = false, data = [], size = 0, from = '', rcpt = [];
    const say = (s) => { if (!sock.destroyed) sock.write(s + '\r\n'); };
    say('220 flawtrace test mail ESMTP');
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0 || (!inData && (i = buf.indexOf('\n')) >= 0)) {
        const nl = buf[i] === '\r' ? 2 : 1;
        const line = buf.slice(0, i); buf = buf.slice(i + nl);
        if (inData) {
          if (line === '.') {
            inData = false;
            if (size > MAX_BYTES) { say('552 message too large'); } else {
              const raw = Buffer.from(data.join('\r\n'), 'latin1').toString('latin1');
              try { const msg = parse(raw, { rcpt }); const id = store(dir, msg); say('250 OK queued as ' + id); if (onMessage) onMessage({ id, ...msg }); } catch (e) { say('451 could not store the message'); }
            }
            data = []; size = 0; rcpt = []; from = '';
          } else { size += line.length + 2; if (size <= MAX_BYTES) data.push(line.startsWith('..') ? line.slice(1) : line); }
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO') { say('250-flawtrace'); say(`250-SIZE ${MAX_BYTES}`); say('250 8BITMIME'); }
        else if (cmd === 'HELO') say('250 flawtrace');
        else if (cmd === 'MAIL') { from = (line.match(/<([^>]*)>/) || [])[1] || ''; rcpt = []; say('250 OK'); }
        else if (cmd === 'RCPT') { const a = (line.match(/<([^>]*)>/) || [])[1]; if (!a) say('501 address?'); else if (rcpt.length >= 50) say('452 too many recipients'); else { rcpt.push(a); say('250 OK'); } }
        else if (cmd === 'DATA') { if (!rcpt.length) say('503 RCPT first'); else { inData = true; say('354 end with <CRLF>.<CRLF>'); } }
        else if (cmd === 'RSET') { from = ''; rcpt = []; data = []; say('250 OK'); }
        else if (cmd === 'NOOP') say('250 OK');
        else if (cmd === 'QUIT') { say('221 bye'); sock.end(); }
        else if (cmd === 'STAR') say('454 TLS not available');
        else say('502 not implemented');
      }
      if (!inData && buf.length > 4096) sock.destroy();
    });
  });
  server.listen(port, host);
  return server;
}

/** Sends one plain message over SMTP (the Test button, and tests). Resolves the server's last answer. */
function smtpSend({ host = '127.0.0.1', port = 2525, from = 'flawtrace@localhost', to, subject = 'Flawtrace test', text = '' }) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, host);
    const lines = [`EHLO flawtrace`, `MAIL FROM:<${from}>`, ...[].concat(to).map((a) => `RCPT TO:<${a}>`), 'DATA',
      `From: ${from}\r\nTo: ${[].concat(to).join(', ')}\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${String(text).replace(/^\./gm, '..')}\r\n.`, 'QUIT'];
    let buf = '', last = '';
    sock.setTimeout(10000, () => { sock.destroy(); reject(new Error('the SMTP server did not answer')); });
    sock.on('error', (e) => reject(new Error(`cannot reach the SMTP server at ${host}:${port} (${/** @type {any} */ (e).code || e.message})`)));
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (/^\d{3}-/.test(line)) continue; // a multi-line answer goes on
        last = line;
        if (/^[45]/.test(line)) { sock.destroy(); return reject(new Error('the SMTP server refused: ' + line)); }
        const next = lines.shift();
        if (next === undefined) { sock.end(); return resolve(last); }
        sock.write(next + '\r\n');
      }
    });
    sock.on('end', () => resolve(last));
  });
}

/**
 * The built-in receiver of this process: started, stopped or moved when the settings change. state() says whether it
 * listens. Never in the hosted version.
 */
function receiver(dataDir, { hosted = false } = {}) {
  let srv = null, at = '', error = '';
  const apply = () => new Promise((resolve) => {
    const s = readSettings(dataDir);
    const want = !hosted && s.provider === 'builtin' && process.env.QA_MAIL_SMTP !== '0' ? `${s.smtpHost}:${s.smtpPort}` : '';
    if (want === at && (srv || !want)) return resolve();
    const start = () => {
      at = want; error = '';
      if (!want) return resolve();
      srv = smtpServer({ dir: storeDir(dataDir), host: s.smtpHost, port: s.smtpPort });
      srv.once('listening', () => resolve());
      srv.once('error', (e) => { error = /** @type {any} */ (e).code === 'EADDRINUSE' ? `port ${s.smtpPort} is already in use` : String(e.message || e); srv = null; resolve(); });
    };
    if (srv) { const old = srv; srv = null; old.close(() => start()); } else start();
  });
  return {
    apply,
    state: () => ({ listening: !!srv && !error, address: at, error }),
    close: () => new Promise((r) => (srv ? srv.close(() => r()) : r())),
  };
}

// ---------------------------------------------------------------- reading (built-in store, Mailpit, MailHog)

/** The client a run uses: list() newest first as summaries with the parsed message, get(id). */
function client(cfg, { fetchImpl = fetch } = {}) {
  const auth = cfg.username ? { authorization: 'Basic ' + Buffer.from(`${cfg.username}:${cfg.password || ''}`).toString('base64') } : {};
  const getJson = async (u) => {
    const r = await fetchImpl(cfg.url + u, { headers: { accept: 'application/json', ...auth }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`the mail server answered ${r.status} for ${u.split('?')[0]}`);
    return r.json();
  };
  const getText = async (u) => {
    const r = await fetchImpl(cfg.url + u, { headers: auth, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`the mail server answered ${r.status} for ${u.split('?')[0]}`);
    return r.text();
  };
  if (cfg.provider === 'builtin') return {
    async list() { return storeList(cfg.store); },
    async get(id) { return storeList(cfg.store).find((m) => m.id === id) || null; },
  };
  if (cfg.provider === 'mailpit') return {
    async list() {
      const j = await getJson('/api/v1/messages?limit=50');
      return (j.messages || []).map((m) => ({ id: m.ID, received: Date.parse(m.Created) || 0, to: [...(m.To || []), ...(m.Cc || [])].map((a) => String(a.Address || '').toLowerCase()), from: m.From ? m.From.Address : '', subject: m.Subject || '', lazy: true }));
    },
    async get(id) { const raw = await getText(`/api/v1/message/${encodeURIComponent(id)}/raw`); const p = parse(raw); return { id, received: p.date, ...p }; },
  };
  if (cfg.provider === 'mailhog') return {
    async list() {
      const j = await getJson('/api/v2/messages?limit=50');
      return (j.items || []).map((m) => {
        const raw = Object.entries((m.Content && m.Content.Headers) || {}).map(([k, v]) => `${k}: ${[].concat(v).join(', ')}`).join('\r\n') + '\r\n\r\n' + ((m.Content && m.Content.Body) || '');
        const rcpt = (m.To || []).map((a) => `${a.Mailbox}@${a.Domain}`);
        return { id: m.ID, received: Date.parse(m.Created) || 0, ...parse(raw, { rcpt }) };
      });
    },
    async get(id) { return (await this.list()).find((m) => m.id === id) || null; },
  };
  throw new Error('no mail inbox is set up');
}

/**
 * The oldest message to an address received since cfg.since that is not in skip (and has the subject part, when
 * given), waiting up to timeoutMs. Resolves the full parsed message, or null.
 */
/** @param {any} cfg @param {any} [o1] */
async function waitFor(cfg, { to, subject = '', timeoutMs = 30000, skip = new Set(), fetchImpl, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const c = client(cfg, { fetchImpl });
  const addr = String(to || '').trim().toLowerCase();
  const until = now() + timeoutMs;
  for (;;) {
    const hit = (await c.list()).filter((m) => (m.received || 0) >= cfg.since - 1000 && m.to.includes(addr) && !skip.has(m.id) && (!subject || String(m.subject).toLowerCase().includes(String(subject).toLowerCase())))
      .sort((a, b) => a.received - b.received)[0];
    if (hit) return hit.lazy ? c.get(hit.id) : hit;
    if (now() >= until) return null;
    await sleep(1500);
  }
}

// ---------------------------------------------------------------- the agent's tools

const TOOLS = [
  { name: 'mail_address', description: 'A new e-mail address for this run, in the test inbox. Type it where the scenario needs an e-mail you can read (sign-up, password reset, invitation). Each call gives a new address.', inputSchema: { type: 'object', properties: { label: { type: 'string', description: 'A short word for the person, e.g. anna' } } } },
  { name: 'mail_wait', description: 'Waits for the next e-mail to an address (received after this run started, not read yet) and returns its subject, text, links and one-time codes. Use it right after the action that sends the e-mail.', inputSchema: { type: 'object', properties: { to: { type: 'string', description: 'The address the e-mail goes to' }, subject: { type: 'string', description: 'Optional: a part of the subject' }, timeout_s: { type: 'number', description: 'Seconds to wait, 5 to 90 (default 30)' } }, required: ['to'] } },
  { name: 'mail_list', description: 'The e-mails received during this run (to the addresses of this run, or to the given address): id, time, to, subject.', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } },
  { name: 'mail_read', description: 'One e-mail of this run by its id: subject, text, links, codes.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
];
const isMailTool = (name) => /^mail_(address|wait|list|read)$/.test(String(name || ''));

const show = (m) => [`id: ${m.id}`, `from: ${m.from}`, `to: ${m.to.join(', ')}`, `subject: ${m.subject}`, '', m.text.slice(0, 6000), '',
  m.links.length ? 'links:\n' + m.links.map((l, i) => `  [${i + 1}] ${l}`).join('\n') : 'links: none', m.codes.length ? 'codes: ' + m.codes.join(', ') : 'codes: none'].join('\n');

/**
 * The tool handlers of one run. log(line) gets one line per call for the navigation log (lib/ui-nav.js), so a replay
 * can receive the same e-mail again. sleep is replaceable in tests.
 */
/** @param {any} cfg @param {any} [o1] */
function tools(cfg, { fetchImpl, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const c = client(cfg, { fetchImpl });
  const read = new Set();
  let n = 0;
  const mine = (m, to) => (m.received || 0) >= cfg.since - 1000 && (to ? m.to.includes(to) : !!cfg.tag && m.to.some((a) => a.includes(cfg.tag.toLowerCase())));
  const full = async (m) => (m.lazy ? c.get(m.id) : m);
  return {
    /** @param {any} [o0] */
    async mail_address({ label } = {}) {
      const l = String(label || 'user').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) || 'user';
      const a = `${l}.${cfg.tag || 'ft'}${++n > 1 ? '.' + n : ''}@${cfg.domain}`;
      log({ kind: 'mail', tool: 'mail_address', address: a });
      return `${a}\n(Every e-mail the application sends to this address arrives in the test inbox; read it with mail_wait.)`;
    },
    /** @param {any} [o0] */
    async mail_wait({ to, subject, timeout_s } = {}) {
      const addr = String(to || '').trim().toLowerCase();
      if (!/@/.test(addr)) throw new Error('give the address the e-mail goes to (to)');
      const secs = Math.max(5, Math.min(90, Number(timeout_s) || 30));
      const m = await waitFor(cfg, { to: addr, subject, timeoutMs: secs * 1000, skip: read, fetchImpl, sleep, now });
      if (!m) {
        log({ kind: 'mail', tool: 'mail_wait', to: addr, error: true });
        throw new Error(`no e-mail to ${addr}${subject ? ` with "${subject}" in the subject` : ''} arrived in ${secs} s. If the scenario expects one, that is a finding (or the test environment does not send mail to the test inbox).`);
      }
      read.add(m.id);
      log({ kind: 'mail', tool: 'mail_wait', to: addr, subject: subject || undefined, links: m.links, codes: m.codes });
      return show(m);
    },
    /** @param {any} [o0] */
    async mail_list({ to } = {}) {
      const addr = to ? String(to).trim().toLowerCase() : '';
      const ms = (await c.list()).filter((m) => mine(m, addr)).slice(0, 30);
      return ms.length ? ms.map((m) => `${m.id}  ${new Date(m.received).toISOString().slice(11, 19)}  to ${m.to.join(', ')}  "${m.subject}"`).join('\n') : 'No e-mails yet in this run.';
    },
    /** @param {any} [o0] */
    async mail_read({ id } = {}) {
      const hit = (await c.list()).find((m) => m.id === String(id));
      if (!hit || (hit.received || 0) < cfg.since - 1000) throw new Error('no such e-mail in this run');
      const m = await full(hit);
      read.add(m.id);
      log({ kind: 'mail', tool: 'mail_read', to: m.to[0], links: m.links, codes: m.codes });
      return show(m);
    },
  };
}

module.exports = { receiver, smtpSend, waitFor, DEFAULT_DOMAIN, PROVIDERS, TOOLS, client, codesOf, decodeWords, htmlText, isMailTool, linksOf, parse, publicSettings, readSettings, runConfig, smtpServer, store, storeDir, storeList, tools, writeSettings };
