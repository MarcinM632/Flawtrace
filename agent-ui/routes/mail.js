// @ts-check
// Test mail inbox (lib/mail-inbox.js): its settings, a test, and the e-mails received, for the Settings page.
const { body, json } = require('../lib/http');

function register(router, d) {
  const { dataDir, mailReceiver, hosted } = d;
  const lib = require('../lib/mail-inbox');
  const view = () => ({ settings: lib.publicSettings(lib.readSettings(dataDir)), receiver: mailReceiver ? mailReceiver.state() : null, hosted: !!hosted, domain: lib.readSettings(dataDir).domain || lib.DEFAULT_DOMAIN });
  const recent = async () => {
    const s = lib.readSettings(dataDir);
    if (s.provider === 'off') return [];
    const cfg = lib.runConfig(dataDir, { tag: '', since: 0 });
    return (await lib.client(cfg).list()).slice(0, 20).map((m) => ({ id: m.id, received: m.received, to: m.to, from: m.from, subject: m.subject }));
  };

  router.area('/api/mail', { hosted: true, status: (e) => e.code || 500 })
    .get('/api/mail', async (req, res) => json(res, 200, view()))
    .put('/api/mail', async (req, res) => {
      const b = await body(req);
      if (!b) return json(res, 400, { error: 'Send JSON.' });
      if (hosted && b.url) await require('../lib/net-guard').assertPublicUrl(String(b.url));
      lib.writeSettings(dataDir, b, { hosted });
      if (mailReceiver) await mailReceiver.apply();
      return json(res, 200, view());
    })
    // Test: the built-in receiver gets a message from this process; a Mailpit or MailHog is read.
    .post('/api/mail/test', async (req, res) => {
      const s = lib.readSettings(dataDir);
      if (s.provider === 'off') return json(res, 409, { error: 'Choose where the test mail comes from first.' });
      try {
        if (s.provider === 'builtin') {
          const st = mailReceiver ? mailReceiver.state() : { listening: false, error: 'not started' };
          if (!st.listening) return json(res, 409, { error: 'The built-in receiver is not listening' + (st.error ? ': ' + st.error : '.') });
          const to = `check.${Date.now().toString(36)}@${s.domain || lib.DEFAULT_DOMAIN}`;
          await lib.smtpSend({ host: s.smtpHost === '0.0.0.0' ? '127.0.0.1' : s.smtpHost, port: s.smtpPort, to, subject: 'Flawtrace inbox check', text: 'If you see this, the test inbox receives mail.' });
          const got = (await recent()).find((m) => m.to.includes(to));
          return json(res, 200, { ok: !!got, text: got ? `Received a test message on ${st.address}. Point the SMTP host of your test environment at this address.` : 'Sent, but the message was not stored.' });
        }
        const list = await recent();
        return json(res, 200, { ok: true, text: `Connected: ${list.length} recent message(s) in the inbox.` });
      } catch (e) { return json(res, 200, { ok: false, text: String(e.message || e) }); }
    })
    .get('/api/mail/messages', async (req, res) => {
      try { return json(res, 200, { messages: await recent() }); } catch (e) { return json(res, 502, { error: String(e.message || e) }); }
    });
}

module.exports = { register };
