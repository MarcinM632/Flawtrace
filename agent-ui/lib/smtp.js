// A small SMTP client for the notification e-mails of a self-hosted Flawtrace (no dependency: the app has none).
// Implicit TLS (port 465) or STARTTLS (587), AUTH PLAIN or LOGIN, a UTF-8 subject and a base64 text body.
// Without TLS only to this machine (localhost), so a password never travels in clear. Certificates are always verified.
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const os = require('os');

const LOCAL = new Set(['localhost', '127.0.0.1', '::1']);
const SECURITY = ['starttls', 'tls', 'none'];
const ADDR = /^[^\s@<>,"]+@[^\s@<>,"]+\.[^\s@<>,"]+$/;

/** Checks the settings; returns them cleaned. Throws a message for the user. */
function clean(c = {}) {
  const host = String(c.host || '').trim().toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(host) && !LOCAL.has(host)) throw new Error('The e-mail server: give a host name such as smtp.company.com.');
  const security = SECURITY.includes(c.security) ? c.security : 'starttls';
  const port = Number(c.port) || (security === 'tls' ? 465 : security === 'starttls' ? 587 : 25);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The e-mail server: the port is a number from 1 to 65535.');
  if (security === 'none' && !LOCAL.has(host)) throw new Error('The e-mail server: without TLS only a server on this machine (localhost) is allowed, so the password does not travel in clear.');
  const from = String(c.from || '').trim();
  if (!ADDR.test(from)) throw new Error('The e-mail server: the sender must be an e-mail address.');
  return { host, port, security, user: String(c.user || '').trim().slice(0, 200), pass: String(c.pass || ''), from };
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
/** A header value: plain ASCII as is, anything else as an RFC 2047 encoded word. No line break gets in. */
const headerText = (s) => { const t = String(s).replace(/[\r\n]+/g, ' '); return /^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${b64(t)}?=`; };

/** The message: headers, then the body in base64 (76 characters a line), so no line of it can end the DATA block. */
function message({ from, to, subject, text, now = new Date() }) {
  const body = b64(String(text).replace(/\r?\n/g, '\r\n')).replace(/.{1,76}/g, '$&\r\n');
  return [
    `From: Flawtrace <${from}>`, `To: ${to.join(', ')}`, `Subject: ${headerText(subject)}`, `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomBytes(12).toString('hex')}@${from.split('@')[1]}>`, 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', 'Auto-Submitted: auto-generated', '', body,
  ].join('\r\n');
}

/**
 * Sends one message. cfg: the settings (see clean); mail: { to: [addresses], subject, text }. Resolves when the server
 * accepted it; rejects with what the server said.
 * @param {any} cfg @param {{ to: string[], subject: string, text: string }} mail @param {{ timeoutMs?: number, tlsOptions?: any }} [o]
 */
function send(cfg, mail, { timeoutMs = 20000, tlsOptions = {} } = {}) {
  const c = clean(cfg);
  const to = (mail.to || []).map((x) => String(x).trim()).filter((x) => ADDR.test(x));
  if (!to.length) return Promise.reject(new Error('No valid recipient.'));
  return new Promise((resolve, reject) => {
    let sock = c.security === 'tls' ? tls.connect({ host: c.host, port: c.port, servername: c.host, ...tlsOptions }) : net.connect({ host: c.host, port: c.port });
    let buf = '', waiting = null, done = false;
    const timer = setTimeout(() => fail(new Error(`The e-mail server did not answer within ${Math.round(timeoutMs / 1000)} s.`)), timeoutMs);
    function fail(e) { if (done) return; done = true; clearTimeout(timer); try { sock.destroy(); } catch (_) { /* gone */ } reject(e); }
    function onData(d) {
      buf += d.toString('utf8');
      // A reply is complete at a line "NNN text" (a dash after the code means more lines follow).
      const m = buf.match(/(?:^|\r?\n)(\d{3})(?: [^\r\n]*)?\r?\n$/); // "250" alone is a reply too (RFC 5321)
      if (!m || !waiting) return;
      const reply = { code: Number(m[1]), text: buf.trim() };
      buf = '';
      const w = waiting; waiting = null; w(reply);
    }
    const attach = (s) => { s.on('data', onData); s.on('error', (e) => fail(new Error('The e-mail server: ' + e.message))); s.on('close', () => fail(new Error('The e-mail server closed the connection.'))); };
    attach(sock);
    const read = () => new Promise((r) => { waiting = r; if (buf) onData(''); });
    // label: what the error names. Never the line itself: a sign-in line holds the user name or the password.
    const cmd = async (line, ok, label) => {
      if (line != null) sock.write(line + '\r\n');
      const r = await read();
      if (!ok.includes(r.code)) throw Object.assign(new Error(`The e-mail server refused ${label}: ${r.text.split(/\r?\n/).pop().slice(0, 200)}`), { code: r.code });
      return r;
    };
    (async () => {
      await cmd(null, [220], 'the connection');
      const name = os.hostname().replace(/[^A-Za-z0-9.-]/g, '') || 'flawtrace';
      let ehlo = await cmd('EHLO ' + name, [250], 'EHLO');
      if (c.security === 'starttls') {
        if (!/STARTTLS/i.test(ehlo.text)) throw new Error('The e-mail server does not offer STARTTLS. Choose TLS (port 465), or a server that supports it.');
        await cmd('STARTTLS', [220], 'STARTTLS');
        sock.removeAllListeners('data'); sock.removeAllListeners('error'); sock.removeAllListeners('close');
        sock = await new Promise((r, j) => { const t = tls.connect({ socket: sock, servername: c.host, ...tlsOptions }, () => r(t)); t.once('error', j); });
        attach(sock);
        ehlo = await cmd('EHLO ' + name, [250], 'EHLO');
      }
      if (c.user) {
        if (/AUTH[ =][^\r\n]*PLAIN/i.test(ehlo.text)) await cmd('AUTH PLAIN ' + b64(`\0${c.user}\0${c.pass}`), [235], 'the sign-in');
        else if (/AUTH[ =][^\r\n]*LOGIN/i.test(ehlo.text)) { await cmd('AUTH LOGIN', [334], 'the sign-in'); await cmd(b64(c.user), [334], 'the sign-in'); await cmd(b64(c.pass), [235], 'the sign-in'); }
        else throw new Error('The e-mail server offers no sign-in that Flawtrace knows (PLAIN or LOGIN).');
      }
      await cmd(`MAIL FROM:<${c.from}>`, [250], 'the sender ' + c.from);
      // A refused address does not stop the others: the message goes to every address the server took.
      const took = [], refused = [];
      for (const r of to) { try { await cmd(`RCPT TO:<${r}>`, [250, 251], 'the address ' + r); took.push(r); } catch (e) { if (!e.code) throw e; refused.push(r); } }
      if (!took.length) throw new Error(`The e-mail server refused every address: ${refused.join(', ')}.`);
      await cmd('DATA', [354], 'DATA');
      await cmd(message({ from: c.from, to: took, subject: mail.subject, text: mail.text }) + '\r\n.', [250], 'the message');
      sock.write('QUIT\r\n');
      done = true; clearTimeout(timer); sock.end(); resolve({ to: took.length, refused });
    })().catch(fail);
  });
}

module.exports = { send, clean, message, SECURITY };
