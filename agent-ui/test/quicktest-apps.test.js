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
let srv, base, saved = [];
const PAGES = {
  '/late': page('<div id="a">Loading…</div><script>const go=()=>{a.innerHTML="<h1>"+(location.hash||"Home")+"</h1><a href=\'#/things\'>Things</a>";if(location.hash==="#/things")setTimeout(()=>{nothing.x=1},20)};onhashchange=go;setTimeout(go,900)</script>'),
  '/broken': page('<h1>Links</h1><a href="/loop">Loop</a> <a href="/after">After</a> <a href="/blank">Blank</a> <a href="/data">Data</a> <iframe src="/framed" title="Form"></iframe>'),
  '/after': page('<h1>After</h1>'), '/blank': page(''), '/framed': page('<h1>Framed</h1>'),
  '/ids': page('<h1>New</h1><form id="f"><label>What <input id="title" maxlength="12"></label><label>Amount <input id="amount" inputmode="decimal"></label><label><input type="radio" name="kind" value="a">A</label><label><input type="radio" name="kind" value="b">B</label><button>Send</button><p id="m" role="alert"></p></form><script>f.onsubmit=async e=>{e.preventDefault();const r=await fetch("/ids",{method:"POST",body:JSON.stringify({title:title.value,amount:Number(amount.value||NaN),kind:(f.querySelector("[name=kind]:checked")||{}).value})});m.textContent=r.ok?"Saved":"Error: check the fields"}</script>'),
  '/classic': page('<h1>New</h1><form method="post"><label>Name <input name="name" required maxlength="8"></label><label>Age <input name="age" type="number" min="18" max="30"></label><button>Save</button></form><script>document.forms[0].noValidate=true</script>'),
  '/list': page('<h1>Saved items</h1>'),
};
before(async () => {
  srv = http.createServer(async (q, r) => {
    const p = new URL(q.url, 'http://x').pathname; let raw = ''; for await (const c of q) raw += c;
    const send = (code, body, h = {}) => { r.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...h }); r.end(body); };
    if (p === '/loop') return send(302, '', { location: '/loop' });
    if (p === '/data') return send(200, '<a><b>1</b></a>', { 'content-type': 'application/xml' });
    if (p === '/ids' && q.method === 'POST') { const b = JSON.parse(raw), ok = b.title && b.title.length <= 12 && b.amount > 0 && b.kind; saved.push(b); return send(ok ? 201 : 400, '{}', { 'content-type': 'application/json' }); }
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
const titles = (j) => j.findings.map((f) => f.title).join('\n');

test('a page drawn late by its script is waited for, and its routes are found', opts, async () => {
  const j = await run({ url: base + '/late' });
  assert.deepEqual(j.map.pages.map((p) => p.route), ['/late', '/late#/things']); assert.match(titles(j), /JavaScript error on \/late#\/things/);
  assert.match(spec(j), /goto\(BASE \+ "\/late#\/things"\)/, 'the exported test opens the route, not only the page');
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
  const text = spec(j); assert.match(text, /\[id=\\"title\\"\]/); assert.match(text, /amount[^\n]*fill\("10"\)/); assert.match(text, /type=radio/);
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
  try { const j = await run({ url: s.url, username: real.USER.email, password: real.USER.password, maxPages: 3 }); assert.equal(j.status, 'done', j.error); assert.equal(j.map.login.ok, true, j.map.notes.join()); assert.ok(j.map.pages.length > 1); } finally { await s.stop(); }
  const j = await run({ url: base + '/loop' });
  assert.equal(j.status, 'failed'); assert.match(j.error, /No page of the application could be opened/);
});
