// E-mail from a self-hosted Flawtrace: the SMTP client against a small SMTP server in this process (plain on localhost,
// STARTTLS and implicit TLS with a certificate made for the test), and the notification settings that use it.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const tls = require('node:tls');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const smtp = require('../lib/smtp');
const notifyLib = require('../lib/notify');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-smtp-'));
let cert = null;
before(() => {
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
    cert = { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
  } catch (_) { cert = null; }
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A tiny SMTP server: records the commands and the message. mode: 'plain' | 'starttls' | 'tls'. */
function server(mode, { auth = 'PLAIN LOGIN', rejectRcpt = '' } = {}) {
  const got = { cmds: [], data: '' };
  const handle = (sock0) => {
    let sock = sock0, buf = '', inData = false, login = 0;
    const say = (l) => sock.write(l + '\r\n');
    const onData = (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === '.') { inData = false; say('250 queued'); } else got.data += line + '\r\n'; continue; }
        got.cmds.push(line);
        const v = line.split(' ')[0].toUpperCase();
        if (v === 'EHLO') { const tlsUp = sock instanceof tls.TLSSocket; say('250-test'); if (mode === 'starttls' && !tlsUp) say('250-STARTTLS'); say('250 AUTH ' + auth); }
        else if (v === 'STARTTLS') {
          say('220 go'); sock.removeAllListeners('data');
          sock = new tls.TLSSocket(sock, { isServer: true, ...cert }); sock.on('data', onData);
        }
        else if (v === 'AUTH' && /PLAIN/.test(line)) say('235 ok');
        else if (v === 'AUTH') { login = 1; say('334 VXNlcm5hbWU6'); }
        else if (login === 1) { login = 2; say('334 UGFzc3dvcmQ6'); }
        else if (login === 2) { login = 0; say('235 ok'); }
        else if (v === 'MAIL') say('250 ok');
        else if (v === 'RCPT') say(rejectRcpt && line.includes(rejectRcpt) ? '550 no such user' : '250 ok');
        else if (v === 'DATA') { inData = true; say('354 go'); }
        else if (v === 'QUIT') { say('221 bye'); sock.end(); }
        else say('500 what');
      }
    };
    sock.on('data', onData); sock.on('error', () => {});
    say('220 test ESMTP');
  };
  const srv = mode === 'tls' ? tls.createServer({ ...cert }, handle) : net.createServer(handle);
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, port: srv.address().port, got })));
}
const body = (data) => Buffer.from(data.split('\r\n\r\n').slice(1).join('').replace(/\r\n/g, ''), 'base64').toString('utf8');

test('smtp: settings are checked; no TLS only on this machine', () => {
  assert.throws(() => smtp.clean({ host: 'smtp.example.com', security: 'none', from: 'qa@example.com' }), /localhost/);
  assert.throws(() => smtp.clean({ host: 'smtp.example.com', from: 'not-an-address' }), /sender/);
  assert.throws(() => smtp.clean({ host: 'smtp.example.com', port: 70000, from: 'qa@example.com' }), /port/);
  assert.deepEqual(smtp.clean({ host: 'SMTP.Example.com', from: 'qa@example.com' }), { host: 'smtp.example.com', port: 587, security: 'starttls', user: '', pass: '', from: 'qa@example.com' });
  assert.equal(smtp.clean({ host: 'smtp.example.com', security: 'tls', from: 'qa@example.com' }).port, 465);
  const m = smtp.message({ from: 'qa@example.com', to: ['a@b.co'], subject: 'Zażółć\r\nBcc: x@y.z', text: 'line\n.\nend' });
  assert.match(m, /^Subject: =\?UTF-8\?B\?/m, 'a non-ASCII subject is encoded');
  assert.doesNotMatch(m, /^Bcc:/m, 'no header can be added through the subject');
});

test('smtp: plain on localhost, AUTH PLAIN, every recipient, a UTF-8 body', async () => {
  const s = await server('plain');
  try {
    await smtp.send({ host: '127.0.0.1', port: s.port, security: 'none', user: 'qa', pass: 'pw', from: 'qa@example.com' }, { to: ['a@example.com', 'b@example.com'], subject: 'Full test of PRJ-7: done', text: 'Zero defects.\nhttps://app.example.com/#fulltest' });
    assert.ok(s.got.cmds.includes('AUTH PLAIN ' + Buffer.from('\0qa\0pw').toString('base64')));
    assert.deepEqual(s.got.cmds.filter((c) => c.startsWith('RCPT')), ['RCPT TO:<a@example.com>', 'RCPT TO:<b@example.com>']);
    assert.match(s.got.data, /^Subject: Full test of PRJ-7: done\r$/m);
    assert.equal(body(s.got.data), 'Zero defects.\r\nhttps://app.example.com/#fulltest');
  } finally { s.srv.close(); }
});

test('smtp: AUTH LOGIN when PLAIN is not offered; a refused recipient is reported', async () => {
  const s = await server('plain', { auth: 'LOGIN', rejectRcpt: 'gone@' });
  try {
    await assert.rejects(smtp.send({ host: 'localhost', port: s.port, security: 'none', user: 'qa', pass: 'pw', from: 'qa@example.com' }, { to: ['gone@example.com'], subject: 's', text: 't' }), /refused every address: gone@example\.com/);
    assert.ok(s.got.cmds.includes('AUTH LOGIN'));
    const r = await smtp.send({ host: 'localhost', port: s.port, security: 'none', user: 'qa', pass: 'pw', from: 'qa@example.com' }, { to: ['gone@example.com', 'ok@example.com'], subject: 's', text: 't' });
    assert.deepEqual(r, { to: 1, refused: ['gone@example.com'] }, 'one refused address does not stop the others');
    assert.match(s.got.data, /^To: ok@example\.com\r$/m);
  } finally { s.srv.close(); }
});

test('smtp: STARTTLS and implicit TLS, with the certificate checked', async (t) => {
  if (!cert) return t.skip('openssl is not available to make a test certificate');
  for (const mode of ['starttls', 'tls']) {
    const s = await server(mode);
    try {
      await smtp.send({ host: 'localhost', port: s.port, security: mode, user: 'qa', pass: 'pw', from: 'qa@example.com' }, { to: ['a@example.com'], subject: 'x', text: 'y' }, { tlsOptions: { ca: cert.cert } });
      assert.equal(body(s.got.data), 'y', mode);
      if (mode === 'starttls') assert.ok(s.got.cmds.indexOf('STARTTLS') < s.got.cmds.findIndex((c) => c.startsWith('AUTH')), 'the password goes only after TLS');
      // A certificate nobody trusts is refused.
      await assert.rejects(smtp.send({ host: 'localhost', port: s.port, security: mode, from: 'qa@example.com' }, { to: ['a@example.com'], subject: 'x', text: 'y' }), /certificate|self.signed/i);
    } finally { s.srv.close(); }
  }
  const s = await server('plain');
  try { await assert.rejects(smtp.send({ host: 'localhost', port: s.port, security: 'starttls', from: 'qa@example.com' }, { to: ['a@example.com'], subject: 'x', text: 'y' }), /does not offer STARTTLS/); } finally { s.srv.close(); }
});

test('notify: an own SMTP server makes e-mail available; its password is sealed and masked; the cloud offers none', async () => {
  const sent = [];
  const n = notifyLib.create({ dataDir: fs.mkdtempSync(path.join(dir, 'n-')), mailUrl: '', publicUrl: () => 'https://qa.example.com', smtpSend: async (cfg, m) => { sent.push({ cfg, m }); } });
  assert.equal(n.view().emailAvailable, false); assert.equal(n.view().smtpOffered, true);
  assert.throws(() => n.save({ smtp: { host: 'smtp.example.com', security: 'none', from: 'qa@example.com' } }), /localhost/);
  const v = n.save({ smtp: { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'qa', pass: 's3cret', from: 'qa@example.com' }, emails: ['t@example.com'] });
  assert.equal(v.emailAvailable, true); assert.equal(v.smtp.pass, '********');
  assert.ok(!JSON.stringify(v).includes('s3cret'));
  n.save({ smtp: { ...v.smtp, pass: '********' } });
  const r = await n.test();
  assert.equal(r.email, 'sent');
  assert.equal(sent[0].cfg.pass, 's3cret', 'the mask keeps the password');
  assert.deepEqual(sent[0].m.to, ['t@example.com']);
  assert.match(sent[0].m.text, /https:\/\/qa\.example\.com\/#fulltest/);
  assert.equal(n.save({ smtp: { ...v.smtp, host: 'smtp.other.example', pass: '********' } }).smtp.pass, '', 'the kept password never goes to another host');
  assert.equal(n.save({ smtp: { host: '' } }).emailAvailable, false, 'an empty host removes the server');

  const cloud = notifyLib.create({ dataDir: fs.mkdtempSync(path.join(dir, 'c-')), mailUrl: 'http://127.0.0.1:9' });
  assert.equal(cloud.view().smtpOffered, false);
  assert.equal(cloud.save({ smtp: { host: 'smtp.example.com', from: 'qa@example.com' } }).smtp, null, 'the cloud sends through its gateway only');
});

test('smtp: a refused sign-in never shows the user name or the password; a reply with no text is read', async () => {
  const srv = net.createServer((sock) => {
    let n = 0; sock.write('220 hi\r\n');
    sock.on('data', (d) => { for (const line of d.toString().split('\r\n').filter(Boolean)) {
      n++;
      if (/^EHLO/.test(line)) sock.write('250-x\r\n250 AUTH LOGIN\r\n');
      else if (line === 'AUTH LOGIN') sock.write('334\r\n');
      else if (n === 3) sock.write('334\r\n');
      else sock.write('535 5.7.8 bad credentials\r\n');
    } });
    sock.on('error', () => {});
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const e = await smtp.send({ host: 'localhost', port: srv.address().port, security: 'none', user: 'qa-user', pass: 'Very-Secret-9', from: 'qa@example.com' }, { to: ['a@example.com'], subject: 's', text: 't' }).catch((x) => x);
    assert.match(e.message, /refused the sign-in: 535/);
    for (const secret of ['qa-user', 'Very-Secret-9']) { assert.ok(!e.message.includes(secret)); assert.ok(!e.message.includes(Buffer.from(secret).toString('base64'))); }
  } finally { srv.close(); }
});

test('notify: addresses without a server say so; a refused address is reported, the others still get it', async () => {
  const n = notifyLib.create({ dataDir: fs.mkdtempSync(path.join(dir, 'm-')), mailUrl: '', smtpSend: async (cfg, m) => ({ to: m.to.length - 1, refused: [m.to[0]] }) });
  n.save({ emails: ['a@example.com'] });
  await assert.rejects(n.test(), /e-mail server first/);
  n.save({ smtp: { host: 'smtp.example.com', from: 'qa@example.com' }, emails: ['gone@example.com', 'b@example.com'] });
  assert.match((await n.test()).email, /refused gone@example\.com/);
});
