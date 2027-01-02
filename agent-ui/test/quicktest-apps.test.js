// Quick test on applications built in ways that were read wrongly before: a page drawn late by a script, fields without
// a name, a classic application that answers a form with a redirect, frames, blank and broken pages, a sign-in and an
// API on other hosts. In a real browser.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const quick = require('../lib/quicktest');
const { verdict } = require('../lib/form-runner');
const { spec } = require('../lib/quicktest-export');
const real = require('./fixtures/real-site/server');
const { loadPlaywright } = require('../lib/pentest-browser');

const opts = { skip: loadPlaywright() ? false : 'Playwright is not installed', timeout: 120000 }; // the "browser" job of CI runs them

const page = (b) => `<!doctype html><html lang="en"><head><title>App</title><link rel="icon" href="data:,"></head><body>${b}</body></html>`;
let srv, base, saved = [], busy = 0, joins = 0; // busy: every which sending of /join is refused for its pace (0: none)
const signIns = [], taken = new Set();
const SPA = (path, rest = '', on = 'f.onsubmit') => `<script>const f=document.forms[0];f.noValidate=true;${on}=async(e)=>{e.preventDefault();const r=await fetch('${path}',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(f)))});m.textContent=r.ok?'Saved':'Error: '+(await r.json()).error${rest}}</script>`;
// Every page of /in/ belongs to a signed-in user: without the token of this tab it goes to the sign-in.
const inside = (b) => page(`<script>if(!sessionStorage.token)location.replace('/in/login')</script>${b}`);
const PAGES = {
  '/late': page('<div id="a">Loading…</div><script>const go=()=>{a.innerHTML="<h1>"+(location.hash||"Home")+"</h1><a href=\'#/things\'>Things</a>";if(location.hash==="#/things")setTimeout(()=>{nothing.x=1},20)};onhashchange=go;setTimeout(go,900)</script>'),
  '/broken': page('<h1>Links</h1><a href="/loop">Loop</a> <a href="/after">After</a> <a href="/blank">Blank</a> <a href="/data">Data</a> <iframe src="/framed" title="Form"></iframe>'),
  '/after': page('<h1>After</h1>'), '/blank': page(''), '/framed': page('<h1>Framed</h1>'),
  '/ids': page('<h1>New</h1><form id="f"><label>What <input id="title" maxlength="12"></label><label>Amount <input id="amount" inputmode="decimal"></label><label><input type="radio" name="kind" value="a">A</label><label><input type="radio" name="kind" value="b">B</label><button>Send</button><p id="m" role="alert"></p></form><script>f.onsubmit=async e=>{e.preventDefault();const r=await fetch("/ids",{method:"POST",body:JSON.stringify({title:title.value,amount:Number(amount.value||NaN),kind:(f.querySelector("[name=kind]:checked")||{}).value})});m.textContent=r.ok?"Saved":"Error: check the fields"}</script>'),
  '/classic': page('<h1>New</h1><form method="post"><label>Name <input name="name" required maxlength="8"></label><label>Age <input name="age" type="number" min="18" max="30"></label><button>Save</button></form><script>document.forms[0].noValidate=true</script>'),
  '/list': page('<h1>Saved items</h1>'),
  // Two forms with one seeded defect each. The first is drawn late and answered late, and the server takes an empty name;
  // the second is a classic one (a page as the answer), and the server does not check the shortest name.
  '/two': page('<h1>Two forms</h1><a href="/spa">One</a> <a href="/plain">Two</a>'),
  '/spa': page(`<div id="a"></div><p id="m"></p><script>setTimeout(()=>{a.innerHTML='<h1>New name</h1><form id="f"><label>Name <input name="name" required maxlength="8"></label><button>Save</button></form>';const s=document.createElement('script');s.textContent=${JSON.stringify(SPA('/api/name').replace(/<\/?script>/g, ''))};document.body.append(s)},900)</script>`),
  '/plain': page('<h1>New person 7</h1><form method="post" novalidate><label>Name <input name="name" required minlength="3" maxlength="8"></label><button>Save</button></form>'),
  '/signup': page(`<h1>Sign up</h1><form><label>E-mail <input name="email" type="email" required maxlength="40"></label><label>Nick <input name="nick" required maxlength="12"></label><button>Create account</button></form><p id="m"></p>${SPA('/api/signup')}`),
  // Sent only by a click on a plain button. After a saved form the page tries to sign in, which waits for the confirmation. A field is called "id".
  // The address is checked as soon as its field is left, the nick a moment later (the button goes off); after a refusal the page adds nothing.
  '/join': page(`<h1>Join</h1><form><input type="hidden" name="id" value="7"><label>E-mail <input name="email" type="email" required maxlength="40"></label><label>Nick <input name="nick" required maxlength="12"></label><label><input type="checkbox" name="news"> News</label><button type="button">Show the terms</button><button type="button" id="go">Create account</button></form><b id="w"></b><p id="m"></p>${SPA('/api/join', ";if(!r.ok)m.textContent='';if(r.ok){m.textContent='Your account was created. Look into your inbox.';await fetch('/api/login',{method:'POST',body:'{}'})}", 'go.onclick')}<script>f.email.onblur=()=>{w.textContent=/@/.test(f.email.value)?'':'Please enter a valid e-mail address.'};f.nick.onfocus=()=>setTimeout(()=>{go.disabled=!f.nick.value},250)</script>`),
  '/in/login': page(`<h1>Welcome</h1><form><label>User <input name="user"></label><label>Password <input name="pass" type="password"></label><button type="button" id="go">Sign in</button></form><p id="m"></p>${SPA('/api/login', ";if(r.ok){sessionStorage.token='t';location.href='/in/'}", 'go.onclick')}`),
  '/in/': inside('<h1 id="g"></h1><a href="/in/orders">Orders</a> <a href="/in/broken">Broken</a> <a href="/in/password">Password</a> <a href="/in/task">Task</a><script>g.textContent=(Date.now()%2?"Good morning":"Back at it")+", anna"</script>'),
  '/in/orders': inside('<h1 id="h"></h1><script>h.textContent="Orders ("+Date.now()+")";setInterval(()=>fetch("/late"),150)</script>'),
  '/in/broken': inside('<h1 aria-label="Broken"><svg width="9" height="9"></svg></h1><script>nothing.x=1</script>'),
  '/in/task': inside('<h1 hidden>Loading</h1><h1 aria-label="Title" contenteditable>Book the<br>movers</h1>'), // a heading that people can edit: its label is not its text
  '/in/password': inside('<h1>Password</h1><form><label>New password <input type="password" name="new"></label></form>'),
};
before(async () => {
  srv = http.createServer(async (q, r) => {
    const p = new URL(q.url, 'http://x').pathname; let raw = ''; for await (const c of q) raw += c;
    const send = (code, body, h = {}) => { r.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...h }); r.end(body); };
    if (p === '/loop') return send(302, '', { location: '/loop' });
    if (p === '/data') return send(200, '<a><b>1</b></a>', { 'content-type': 'application/xml' });
    if (p === '/ids' && q.method === 'POST') { const b = JSON.parse(raw), ok = b.title && b.title.length <= 12 && b.amount > 0 && b.kind; saved.push(b); return send(ok ? 201 : 400, '{}', { 'content-type': 'application/json' }); }
    if (p === '/api/name') return setTimeout(() => send(201, '{}', { 'content-type': 'application/json' }), 400);
    if (p === '/plain' && q.method === 'POST') return new URLSearchParams(raw).get('name') ? send(303, '', { location: '/two' }) : send(200, PAGES['/plain'].replace('<form', '<p role="alert">Name is required</p><form'));
    if (p === '/api/signup') { // one account for an address, one for a nick
      const b = JSON.parse(raw), ok = /^\S+@\S+$/.test(b.email) && b.email.length <= 40 && b.nick && b.nick.length <= 12, used = taken.has(b.email) || taken.has(b.nick);
      if (ok && !used) taken.add(b.email).add(b.nick); return send(!ok ? 400 : used ? 409 : 201, JSON.stringify({ error: ok ? 'the name or the address is taken' : 'invalid name or address' }), { 'content-type': 'application/json' });
    }
    if (p === '/api/join') {
      if (busy && ++joins % busy === 0) return send(429, '{"error":"Too many requests"}', { 'content-type': 'application/json', 'retry-after': '0' });
      const b = JSON.parse(raw), ok = /^\S+@\S+$/.test(b.email) && b.email.length <= 40 && b.nick && b.nick.length <= 12; return send(ok ? 201 : 400, '{"error":"invalid name or address"}', { 'content-type': 'application/json' });
    }
    if (p === '/api/login') { const b = JSON.parse(raw), ok = b.user === 'anna' && b.pass === 'S3cret-pw'; signIns.push(ok); return send(ok ? 200 : 401, '{"error":"wrong name or password"}', { 'content-type': 'application/json' }); }
    // The seeded defect: the age has no upper limit on the server. An empty name goes back to the form with a message.
    if (p === '/classic' && q.method === 'POST') { const b = new URLSearchParams(raw); return b.get('name') && Number(b.get('age')) >= 18 ? send(303, '', { location: '/list' }) : send(200, PAGES['/classic'].replace('<form', '<p role="alert">Name is required, age must be at least 18</p><form')); }
    return PAGES[p] ? send(200, PAGES[p]) : send(404, page('<h1>Not found</h1>'));
  });
  await new Promise((k) => srv.listen(0, '127.0.0.1', () => k())); base = `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}`;
});
after(() => { srv.closeAllConnections(); srv.close(); });

async function run(o) {
  const q = quick.create({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ft-qa-')), specsDir: () => '', knowledgeDir: () => '' });
  const { id } = await q.start({ mode: 'test', confirmTestEnvironment: true, maxPages: 6, ...o });
  for (;;) { const j = q.get(id); if (!['queued', 'running'].includes(j.status)) return j; await new Promise((k) => setTimeout(k, 100)); }
}
/** Runs an exported file the way a team does. Returns title -> '' (passed) or the first line of the error. */
async function runExported(text, env, args = []) {
  const pw = path.dirname(require.resolve('playwright/package.json')), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-exported-')), lib = path.join(dir, 'node_modules', '@playwright', 'test');
  fs.mkdirSync(lib, { recursive: true });
  fs.writeFileSync(path.join(lib, 'package.json'), '{"name":"@playwright/test","version":"0.0.0","main":"index.js"}');
  fs.writeFileSync(path.join(lib, 'index.js'), `module.exports = require(${JSON.stringify(path.join(pw, 'test.js'))});`);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"exported","private":true}'); fs.writeFileSync(path.join(dir, 'quick.spec.ts'), text);
  const out = await new Promise((done) => {
    const c = require('child_process').spawn(process.execPath, [path.join(pw, 'cli.js'), 'test', '--reporter=json', '--workers=2', ...args], { cwd: dir, env: { ...process.env, E2E_USERNAME: '', E2E_PASSWORD: '', ...env } });
    let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('close', () => done(o));
  });
  fs.rmSync(dir, { recursive: true, force: true });
  const res = {}, walk = (s, at) => { for (const x of s.specs || []) { const t = x.tests[0], r = t.results.slice(-1)[0]; res[`${at}${x.title}`] = t.status === 'skipped' ? 'skipped: ' + t.annotations.map((n) => n.description).join() : x.ok ? '' : String(r && r.error ? r.error.message : 'no result').replace(/\x1b\[\d+m/g, '').split('\n')[0]; } for (const y of s.suites || []) walk(y, y.title.startsWith('Form') ? y.title + ': ' : ''); };
  for (const s of JSON.parse(out.slice(out.indexOf('{'))).suites) walk(s, '');
  return res;
}
const failing = (res) => Object.entries(res).filter((x) => x[1]).map((x) => x[0]).sort();
const titles = (j) => j.findings.map((f) => f.title).join('\n');

test('a page drawn late by its script is waited for, and its routes are found', opts, async () => {
  const j = await run({ url: base + '/late' });
  assert.deepEqual(j.map.pages.map((p) => p.route), ['/late', '/late#/things']); assert.match(titles(j), /JavaScript error on \/late#\/things/);
  assert.match(spec(j), /opens\(page, "\/late#\/things"/, 'the exported test opens the route, not only the page');
});

test('one page that does not open does not take the next ones with it; frames, blank pages and data', opts, async () => {
  const j = await run({ url: base + '/broken' }), by = Object.fromEntries(j.map.pages.map((p) => [p.route, p]));
  assert.deepEqual(['/after', '/blank', '/framed'].map((p) => by[p] && by[p].status), [200, 200, 200]);
  assert.match(titles(j), /Page \/blank is blank/); assert.match(titles(j), /Request failed on \/loop/); assert.doesNotMatch(titles(j), /lang attribute/, 'an XML document is no page');
});

test('fields known only by their id are filled, with the ones the application needs besides them', opts, async () => {
  const j = await run({ url: base + '/ids' }), f = j.forms.forms[0];
  assert.equal(j.findings.length, 0, titles(j)); assert.deepEqual([f.control.verdict, f.items.map((i) => i.verdict)], ['pass', ['pass', 'pass', 'pass']]);
  assert.ok(saved.length >= 3 && saved.every((s) => s.amount === 10 && s.kind === 'a'), JSON.stringify(saved));
  const text = spec(j); assert.match(text, /field\(form, "title"\)\.fill/); assert.match(text, /amount[^\n]*fill\("10"\)/); assert.match(text, /type=radio/);
});

test('a classic application: a redirect after the form means saved, the form again with a message means refused', opts, async () => {
  const j = await run({ url: base + '/classic' });
  const bad = j.findings.filter((f) => f.kind === 'form').map((f) => f.title);
  assert.ok(bad.some((t) => /age = 31 — must be refused/.test(t)), bad.join('\n')); assert.ok(bad.every((t) => /age = /.test(t)), 'the name is checked by the server: ' + bad.join('\n'));
  const o = (x) => ({ writes: [], error: false, success: false, message: '', invalid: [], ...x });
  assert.equal(verdict('reject', o({ navigated: true, writes: [{ method: 'POST', path: '/a', status: 302, page: true }] }), null).verdict, 'fail');
  assert.equal(verdict('reject', o({ navigated: true, error: true, message: 'Error', writes: [{ method: 'POST', path: '/a', status: 302, page: true }] }), null).verdict, 'pass');
});

test('a sign-in on another address works; an address where nothing opens is a failure, not an empty result', opts, async () => {
  const s = await real.start();
  try { const j = await run({ url: s.url, username: real.USER.email, password: real.USER.password, maxPages: 3 }); assert.equal(j.status, 'done', j.error); assert.equal(j.map.login.ok, true, j.map.notes.join()); assert.ok(j.map.pages.length > 1);
    assert.deepEqual([j.map.login.at, j.map.login.nameFirst, j.map.login.elsewhere], ['/login', true, true], 'the link leads to the sign-in of another site');
    const text = spec(j); assert.ok(!text.includes(real.USER.email) && !text.includes(real.USER.password));
    const res = await runExported(text, { BASE_URL: j.map.origin, E2E_USERNAME: real.USER.email, E2E_PASSWORD: real.USER.password });
    assert.ok(Object.keys(res).length > 1); assert.deepEqual(failing(res), [], JSON.stringify(res)); } finally { await s.stop(); }
  const j = await run({ url: base + '/loop' });
  assert.equal(j.status, 'failed'); assert.match(j.error, /No page of the application could be opened/);
});

test('the exported form tests fail for the defects the scan found and for nothing else', opts, async () => {
  const j = await run({ url: base + '/two' }), found = j.forms.forms.flatMap((f) => f.items.filter((i) => i.verdict === 'fail').map((i) => `${f.name} ${i.id.split(':').pop()}`));
  assert.deepEqual(found.sort(), ['plain len-min-1', 'spa missing'], titles(j));
  const res = await runExported(spec(j), { BASE_URL: base + '/' });
  assert.equal(Object.keys(res).length, 3 + 4 + 6, Object.keys(res).join('\n'));
  assert.deepEqual(failing(res), ['Form "plain" on /plain: name = "xx" is refused (defect found by Flawtrace)', 'Form "spa" on /spa: name = empty is refused (defect found by Flawtrace)'], JSON.stringify(res, null, 1));
  assert.ok(failing(res).every((t) => /a value that must be refused was saved/.test(res[t])), JSON.stringify(res));
});

test('the exported tests of a signed-in scan sign in, once in each worker, and see the pages instead of the sign-in form', opts, async () => {
  const j = await run({ url: base + '/in/', username: 'anna', password: 'S3cret-pw', mode: 'safe' });
  assert.deepEqual([j.map.login.ok, j.map.login.at, j.map.login.nameFirst, j.map.login.elsewhere, j.map.pages.length], [true, '/in/login', false, false, 5], j.map.notes.join());
  const text = spec(j); assert.ok(!/S3cret-pw|anna/.test(text), 'neither the account nor a heading that greets it'); assert.match(text, /"\/in\/orders", \/Orders \\\(\\d\+\\\)\/\)/, 'a number in a heading changes');
  signIns.length = 0;
  const res = await runExported(text, { BASE_URL: base, E2E_USERNAME: 'anna', E2E_PASSWORD: 'S3cret-pw' });
  assert.deepEqual(failing(res), ['page /in/broken'], JSON.stringify(res)); assert.match(res['page /in/broken'], /uncaught JavaScript errors/, 'not its heading, which is a picture');
  assert.ok(signIns.length <= 2 && signIns.every(Boolean), `a failed test does not sign in again: ${signIns.length}`);
  const [without, wrong] = await Promise.all([runExported(text, { BASE_URL: base }), runExported(text, { BASE_URL: base, E2E_USERNAME: 'anna', E2E_PASSWORD: 'other' }, ['-g', 'orders'])]);
  assert.equal(failing(without).length, 5); assert.ok(Object.values(without).every((e) => /Set E2E_USERNAME and E2E_PASSWORD/.test(e)), JSON.stringify(without));
  assert.match(wrong['page /in/orders'], /the application took the name and the password/);
});

test('a form sent by a plain button, refused now and then for its pace, with a sign-in after it that does not work yet', opts, async () => {
  busy = 4;
  const j = await run({ url: base + '/join' }), f = j.forms.forms[0], m = j.map.forms[0];
  assert.equal(m.submit.text, 'Create account'); assert.match(m.name, /^[\w -]+$/); assert.doesNotMatch(m.selector, /object/i);
  assert.deepEqual([f.control.verdict, ...new Set(f.items.map((i) => i.verdict))], ['pass', 'pass'], JSON.stringify(f)); assert.deepEqual([titles(j), j.gaps], ['', []]);
  assert.ok(j.log.some((l) => /limits how often it can be sent \(HTTP 429\), waiting 1 s/.test(l.text)), JSON.stringify(j.log));
  busy = 0; const text = spec(j); assert.deepEqual(failing(await runExported(text, { BASE_URL: base })), []);
  busy = 1; const [late, k] = await Promise.all([runExported(text, { BASE_URL: base }, ['-g', 'is accepted']), run({ url: base + '/join' })]);
  const sent = Object.values(late); assert.ok(sent.length > 2 && sent.every((t) => /^skipped: The application limits how often/.test(t)), JSON.stringify(late));
  assert.equal(k.forms.forms[0].control.verdict, 'blocked'); assert.match(k.gaps[0].why, /^the application limits how often this form can be sent \(HTTP 429\)/); assert.equal(titles(k), '');
});

test('names and addresses are new in every test: a repeated test on the same environment reports no "taken"', opts, async () => {
  for (const again of [false, true]) {
    const j = await run({ url: base + '/signup', maxPages: 1 }), f = j.forms.forms[0];
    assert.deepEqual([f.control.verdict, f.items.filter((i) => i.verdict !== 'pass').map((i) => `${i.id} ${i.why}`)], ['pass', []], `run ${again ? 2 : 1}`);
    if (again) assert.match(spec(j), /text\(11\) \+ "@example\.com"/);
  }
});
