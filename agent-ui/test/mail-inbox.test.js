// Skrzynka testowa (lib/mail-inbox.js): maile wysyłane przez testowaną aplikację trafiają do agenta UI Tests
// (wbudowany odbiornik SMTP albo Mailpit/MailHog zespołu), a odtworzenia bez modelu odbierają je ponownie.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const mail = require('../lib/mail-inbox');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mail-'));

const MULTI = [
  'From: =?UTF-8?B?U2tsZXAgVGVzdG93eQ==?= <shop@example.test>',
  'To: anna.ftabc123@mail.flawtrace.test',
  'Subject: =?UTF-8?Q?Potwierd=C5=BA_konto?=',
  'Content-Type: multipart/alternative; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<p>Witaj Anna!</p><p>Tw=C3=B3j kod: <b>482913</b></p><a href=3D"https://shop.example.test/confirm?token=3Dabc&amp;u=3D1">Potwierd=',
  '=C5=BA</a><img src=3D"https://shop.example.test/logo.png">',
  '--b1--',
  '',
].join('\r\n');

test('parsing: encoded headers, quoted-printable HTML, links (no images), the one-time code', () => {
  const m = mail.parse(MULTI);
  assert.equal(m.from, 'Sklep Testowy <shop@example.test>');
  assert.equal(m.subject, 'Potwierdź konto');
  assert.deepEqual(m.to, ['anna.ftabc123@mail.flawtrace.test']);
  assert.match(m.text, /Witaj Anna!\nTwój kod: 482913\nPotwierdź \(https:\/\/shop\.example\.test\/confirm\?token=abc&u=1\)/);
  assert.deepEqual(m.links, ['https://shop.example.test/confirm?token=abc&u=1']);
  assert.deepEqual(m.codes, ['482913']);
  const b64 = mail.parse('To: x@y.test\r\nSubject: Reset\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + Buffer.from('Reset link: https://a.test/reset/9f8e7d. Order #123456 is not a code.').toString('base64'));
  assert.deepEqual(b64.links, ['https://a.test/reset/9f8e7d']);
  assert.deepEqual(b64.codes, [], 'a number after # is not a code');
  assert.deepEqual(mail.codesOf('Your verification code is AB12CD'), ['AB12CD']);
});

test('settings: validated, the inbox password sealed, the built-in receiver refused in the hosted version', () => {
  const dir = tmp();
  const prev = process.env.QA_MASTER_KEY;
  process.env.QA_MASTER_KEY = 'k'.repeat(64);
  try {
    assert.throws(() => mail.writeSettings(dir, { provider: 'mailpit', url: 'localhost:8025' }), /web interface/);
    assert.throws(() => mail.writeSettings(dir, { provider: 'builtin' }, { hosted: true }), /not available in the hosted/);
    assert.throws(() => mail.writeSettings(dir, { provider: 'builtin', smtpPort: 70000 }), /port/);
    const v = mail.writeSettings(dir, { provider: 'mailpit', url: 'http://mp.test:8025/', username: 'qa', password: 's3cret-pass' });
    assert.deepEqual([v.url, v.passwordSet], ['http://mp.test:8025', true]);
    assert.ok(!fs.readFileSync(path.join(dir, 'mail.json'), 'utf8').includes('s3cret-pass'), 'sealed on disk');
    mail.writeSettings(dir, { provider: 'mailpit', url: 'http://mp.test:8025', username: 'qa' });
    const cfg = mail.runConfig(dir, { tag: 'ftx1', since: 5 });
    assert.equal(cfg.password, 's3cret-pass', 'an empty password keeps the saved one; the run gets it in clear');
    assert.equal(cfg.domain, mail.DEFAULT_DOMAIN);
    mail.writeSettings(dir, { provider: 'off' });
    assert.equal(mail.runConfig(dir, { tag: 'x' }), null);
  } finally { if (prev === undefined) delete process.env.QA_MASTER_KEY; else process.env.QA_MASTER_KEY = prev; }
});

test('the built-in SMTP receiver stores what it gets (dot-stuffing, several recipients); the agent tools see only this run', async () => {
  const dir = tmp();
  const store = mail.storeDir(dir);
  const srv = mail.smtpServer({ dir: store, port: 0 });
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;
  try {
    const cfg = { provider: 'builtin', store, domain: 'mail.flawtrace.test', tag: 'ftabc123', since: Date.now() };
    const lines = [];
    const t = mail.tools(cfg, { log: (l) => lines.push(l) });
    const a = (await t.mail_address({ label: 'Anna K' })).split('\n')[0];
    assert.equal(a, 'annak.ftabc123@mail.flawtrace.test');
    assert.equal((await t.mail_address({})).split('\n')[0], 'user.ftabc123.2@mail.flawtrace.test');
    await mail.smtpSend({ port, to: 'someone.else@mail.flawtrace.test', subject: 'Not ours', text: 'x' });
    // The e-mail arrives while the agent waits.
    setTimeout(() => mail.smtpSend({ port, to: [a, 'cc@x.test'], subject: 'Welcome', text: 'Hello Anna\n.leading dot\nConfirm: http://h/confirm?t=111' }), 300);
    const got = await t.mail_wait({ to: a, timeout_s: 10 });
    assert.match(got, /subject: Welcome[\s\S]*\.leading dot[\s\S]*\[1\] http:\/\/h\/confirm\?t=111/);
    assert.match(await t.mail_list({}), /"Welcome"/);
    assert.doesNotMatch(await t.mail_list({}), /Not ours/, 'without an address: only the addresses of this run');
    assert.match(await t.mail_list({ to: 'someone.else@mail.flawtrace.test' }), /Not ours/, 'an explicit address: any mail of this run');
    await assert.rejects(t.mail_wait({ to: a, timeout_s: 5 }), /no e-mail to .* arrived in 5 s/, 'the same e-mail is not given twice');
    assert.deepEqual(lines.map((l) => [l.kind, l.tool, l.error || false]), [['mail', 'mail_address', false], ['mail', 'mail_address', false], ['mail', 'mail_wait', false], ['mail', 'mail_wait', true]]);
    assert.deepEqual(lines[2].links, ['http://h/confirm?t=111']);
    // Mail of an earlier run is not this run's.
    const later = mail.tools({ ...cfg, since: Date.now() + 5000 }, {});
    assert.match(await later.mail_list({ to: a }), /No e-mails yet/);
  } finally { srv.close(); }
});

test('the receiver follows the settings: starts, moves to another port, stops', async () => {
  const dir = tmp();
  const rc = mail.receiver(dir);
  await rc.apply();
  assert.equal(rc.state().listening, false);
  const port = 20000 + Math.floor(Math.random() * 20000);
  mail.writeSettings(dir, { provider: 'builtin', smtpPort: port });
  await rc.apply();
  assert.deepEqual(rc.state(), { listening: true, address: `127.0.0.1:${port}`, error: '' });
  await mail.smtpSend({ port, to: 'a@b.test', subject: 'S', text: 'T' });
  assert.equal(mail.storeList(mail.storeDir(dir))[0].subject, 'S');
  mail.writeSettings(dir, { provider: 'off' });
  await rc.apply();
  assert.equal(rc.state().listening, false);
  await assert.rejects(mail.smtpSend({ port, to: 'a@b.test' }), /cannot reach/);
  await rc.close();
});

test('Mailpit and MailHog are read through their APIs, with basic auth', async () => {
  const auths = [];
  const raw = 'To: anna.ftq@m.test\r\nSubject: Reset\r\n\r\nReset: http://h/reset/7';
  const server = http.createServer((req, res) => {
    auths.push(req.headers.authorization || '');
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/api/v1/messages')) return res.end(JSON.stringify({ messages: [{ ID: 'mp1', Created: new Date().toISOString(), To: [{ Address: 'Anna.ftq@m.test' }], From: { Address: 's@x' }, Subject: 'Reset' }] }));
    if (req.url === '/api/v1/message/mp1/raw') { res.setHeader('content-type', 'text/plain'); return res.end(raw); }
    if (req.url.startsWith('/api/v2/messages')) return res.end(JSON.stringify({ items: [{ ID: 'mh1', Created: new Date().toISOString(), To: [{ Mailbox: 'anna.ftq', Domain: 'm.test' }], Content: { Headers: { To: ['anna.ftq@m.test'], Subject: ['Reset'] }, Body: 'Reset: http://h/reset/8' } }] }));
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const since = Date.now() - 60000;
    const mp = await mail.tools({ provider: 'mailpit', url, username: 'qa', password: 'pw', domain: 'm.test', tag: 'ftq', since }).mail_wait({ to: 'anna.ftq@m.test', timeout_s: 5 });
    assert.match(mp, /\[1\] http:\/\/h\/reset\/7/);
    assert.equal(auths[0], 'Basic ' + Buffer.from('qa:pw').toString('base64'));
    const mh = await mail.tools({ provider: 'mailhog', url, domain: 'm.test', tag: 'ftq', since }).mail_wait({ to: 'anna.ftq@m.test', timeout_s: 5 });
    assert.match(mh, /\[1\] http:\/\/h\/reset\/8/);
  } finally { server.close(); }
});

test('the browser proxy adds the mail tools to the list, answers them itself (outside the budget) and logs them', async () => {
  const dir = tmp();
  const store = mail.storeDir(dir);
  mail.store(store, { ...mail.parse('To: a.ftz9@m.test\r\nSubject: Hi\r\n\r\nCode 123456'), to: ['a.ftz9@m.test'] });
  const mailFile = path.join(dir, 'mail.json');
  fs.writeFileSync(mailFile, JSON.stringify({ provider: 'builtin', store, domain: 'm.test', tag: 'ftz9', since: Date.now() - 60000 }));
  const fake = path.join(dir, 'fake.js');
  fs.writeFileSync(fake, `require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
    const r = m.method === 'tools/list' ? { tools: [{ name: 'browser_click' }] } : { content: [{ type: 'text', text: 'ok' }] };
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: r }) + '\\n'); });`);
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'ui-budget-proxy.js'), path.join(dir, 'ui-limit.json'), '1', '1', 'https://t.example.com', '0', '0', '0', mailFile, '--', process.execPath, fake]);
  const got = [];
  let buf = '';
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = async (id, method, params) => { p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); for (let k = 0; k < 150 && !got.some((x) => x.id === id); k++) await new Promise((r) => setTimeout(r, 20)); return got.find((x) => x.id === id); };
  try {
    const list = await send(1, 'tools/list', {});
    assert.deepEqual(list.result.tools.map((t) => t.name), ['browser_click', 'mail_address', 'mail_wait', 'mail_list', 'mail_read']);
    for (let i = 0; i < 3; i++) assert.match((await send(10 + i, 'tools/call', { name: 'mail_address', arguments: {} })).result.content[0].text, /ftz9/, 'not limited by the 1-action budget');
    const w = await send(20, 'tools/call', { name: 'mail_wait', arguments: { to: 'a.ftz9@m.test' } });
    assert.match(w.result.content[0].text, /codes: 123456/);
    const lines = require('../lib/ui-nav').read(dir);
    assert.deepEqual(lines.map((l) => l.tool), ['mail_address', 'mail_address', 'mail_address', 'mail_wait']);
    assert.ok(!fs.existsSync(path.join(dir, 'ui-limit.json')));
  } finally { p.stdin.end(); p.kill(); }
});

test('the agent is told about the inbox; the step guard does not count mail tools', () => {
  const ui = require('../lib/uitest');
  assert.match(ui.uiPrompt({ goal: 'Sign up', url: 'http://h/', mail: true }), /TEST MAIL INBOX[\s\S]*mail_address[\s\S]*mail_wait/);
  assert.doesNotMatch(ui.uiPrompt({ goal: 'Sign up', url: 'http://h/' }), /TEST MAIL INBOX/);
  const g = ui.guard('http://h/');
  for (let i = 0; i < 500; i++) assert.equal(g.check('mail_wait', { to: 'a@b' }), '');
  assert.equal(g.steps(), 0);
});

let pw = null;
try { pw = require('../lib/pentest-browser').loadPlaywright(); } catch (_) { /* none */ }

test('a real replay through an e-mail: the new confirmation link replaces the run\'s old one', { skip: pw ? false : 'Playwright is not installed', timeout: 120000 }, async () => {
  const dir = tmp();
  const store = mail.storeDir(dir);
  const smtp = mail.smtpServer({ dir: store, port: 0 });
  await new Promise((r) => smtp.once('listening', r));
  const tokens = new Map(); // token -> email
  const page = (body) => `<!doctype html><title>Shop</title>${body}`;
  const app = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    res.setHeader('content-type', 'text/html');
    if (req.method === 'POST') {
      let b = ''; req.on('data', (c) => { b += c; }); req.on('end', async () => {
        const email = new URLSearchParams(b).get('email');
        const tok = Math.random().toString(36).slice(2, 10);
        tokens.set(tok, email);
        await mail.smtpSend({ port: smtp.address().port, to: email, subject: 'Confirm your account', text: `Confirm: ${base}/confirm?token=${tok}` });
        res.end(page('<p role="status">Check your inbox</p>'));
      });
      return;
    }
    if (u.pathname === '/confirm') { const e = tokens.get(u.searchParams.get('token')); tokens.delete(u.searchParams.get('token')); return res.end(page(e ? `<h1>Account confirmed for ${e.split('@')[0]}</h1>` : '<h1>This link is not valid</h1>')); }
    res.end(page('<form method="post"><label>Email <input name="email"></label><button>Sign up</button></form>'));
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    // What the run did: its address, its e-mail, and the link with ITS token (now used up).
    const runTok = 'used1234'; tokens.set(runTok, 'x');
    tokens.delete(runTok);
    const navLines = [
      { kind: 'action', tool: 'browser_navigate', code: `await page.goto('${base}/');` },
      { kind: 'action', tool: 'browser_type', code: "await page.getByRole('textbox', { name: 'Email' }).fill('anna.ftabc123@mail.flawtrace.test');" },
      { kind: 'action', tool: 'browser_click', code: "await page.getByRole('button', { name: 'Sign up' }).click();" },
      { kind: 'mail', tool: 'mail_wait', to: 'anna.ftabc123@mail.flawtrace.test', links: [`${base}/confirm?token=${runTok}`], codes: [] },
      { kind: 'action', tool: 'browser_navigate', code: `await page.goto('${base}/confirm?token=${runTok}');` },
    ];
    const cfg = { provider: 'builtin', store, domain: 'mail.flawtrace.test' };
    const report = '[s1] PASS — sign up, the page says "Check your inbox"\n[s2] PASS — the e-mail "Confirm your account" arrives\n[a1] PASS — the link shows "Account confirmed for anna.ftabc123"';
    const steps = require('../lib/ui-baseline');
    fs.mkdirSync(path.join(dir, 'bl'), { recursive: true });
    assert.ok(steps.saveSteps(path.join(dir, 'bl'), 'abc123', navLines), 'the mail step is kept with the actions');
    assert.ok(steps.accept(path.join(dir, 'bl'), { id: 'abc123', url: base + '/', ticket: 'Sign up and confirm', report, reportStatus: 'VERIFIED' }));
    const baseline = steps.find(path.join(dir, 'bl'), { url: base + '/', goal: 'Sign up and confirm' });
    assert.equal(baseline.steps.filter((s) => s.kind === 'mail').length, 1);
    const ok = await steps.check({ baseline, url: base + '/', mail: cfg });
    assert.equal(ok.stop, '', 'the replay received its own e-mail');
    assert.equal(ok.ran, 5);
    assert.deepEqual(ok.checks.map((c) => c.result), ['held', 'held', 'held'], JSON.stringify(ok.checks));
    assert.equal(ok.allHeld, true);
    // Without an inbox the replay says why it stops.
    const none = await steps.check({ baseline, url: base + '/' });
    assert.match(none.stop, /no test mail inbox is set up/);
    assert.equal(none.allHeld, false);
  } finally { app.close(); smtp.close(); }
});

test('the Settings routes: save, the receiver starts, Test sends itself a message, the list shows it', async () => {
  const dir = tmp();
  const { createRouter } = require('../lib/router');
  const { json } = require('../lib/http');
  const r = createRouter();
  const rc = mail.receiver(dir);
  require('../routes/mail').register(r, { dataDir: dir, mailReceiver: rc, hosted: false });
  const call = async (method, p, body) => {
    const { Readable } = require('node:stream');
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(req, { method, url: p, headers: { 'content-type': 'application/json' } });
    let status = 0, out = '';
    const res = { writeHead(s) { status = s; }, setHeader() {}, end(b) { out = String(b || ''); }, set statusCode(s) { status = s; } };
    await r.dispatch(req, res, { p, url: new URL(p, 'http://x'), json, hosted: false });
    return { status, body: out ? JSON.parse(out) : null };
  };
  try {
    assert.equal((await call('GET', '/api/mail')).body.settings.provider, 'off');
    assert.equal((await call('POST', '/api/mail/test')).status, 409);
    // A port the system just handed out, not a random one that another job on the runner may hold.
    const port = await new Promise((ok) => { const s = require('node:net').createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
    const put = await call('PUT', '/api/mail', { provider: 'builtin', smtpPort: port, domain: 'qa.example.test' });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.receiver.listening, true);
    const t = await call('POST', '/api/mail/test');
    assert.equal(t.body.ok, true, t.body.text);
    const list = (await call('GET', '/api/mail/messages')).body.messages;
    assert.equal(list[0].subject, 'Flawtrace inbox check');
    assert.match(list[0].to[0], /@qa\.example\.test$/);
    assert.equal((await call('PUT', '/api/mail', { provider: 'mailpit', url: 'nope' })).status, 400);
  } finally { await rc.close(); }
});
