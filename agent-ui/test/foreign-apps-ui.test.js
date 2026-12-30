// What Quick test learned from real applications (npm run apps), in a browser: a small page with the same traps.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { loadPlaywright } = require('../lib/pentest-browser');

const page = (body) => `<!doctype html><html lang="en"><title>Files</title><body>${body}</body></html>`;
async function start() {
  const state = { signedOut: 0, saves: [] };
  const srv = http.createServer((q, r) => {
    let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => {
      const u = new URL(q.url, 'http://x'), inn = /sid=1/.test(q.headers.cookie || ''), send = (c, t, h = {}) => { r.writeHead(c, { 'content-type': 'text/html', ...h }); r.end(t); };
      if (u.pathname === '/login' && q.method === 'POST') return send(302, '', { 'set-cookie': 'sid=1; Path=/', location: '/' });
      if (u.pathname === '/out') { state.signedOut++; return send(200, '', { 'set-cookie': 'sid=0; Path=/' }); }
      // One time the session just ends: the test signs in again.
      if (u.pathname === '/short' && !state.ended) { state.ended = true; return send(302, '', { 'set-cookie': 'sid=0; Path=/', location: '/' }); }
      if (!inn) return send(200, page('<form method="post" action="/login"><label>User <input name="username"></label><label>Password <input type="password" name="password"></label><button>Log in</button></form>'));
      if (u.pathname === '/save') { const d = JSON.parse(b || '{}'); state.saves.push(d); if (!/^https?:/.test(d.url)) return send(422, 'no'); return send(200, 'ok'); }
      if (u.pathname === '/') return send(200, page(`<h1>Files</h1><button onclick="fetch('/out',{method:'GET'}).then(()=>location.reload())"><i>exit_to_app</i><span>Logout</span></button>
        <button onclick="document.getElementById('d').style.display='block'">Panel</button><button onclick="location='/reports'">Reports</button><a href="/short">Short</a> <a href="/add">Add</a>
        <div id="d" style="display:none;position:fixed;inset:0;background:#0008"></div>`));
      if (u.pathname === '/reports') return send(200, page(`<h1>Reports</h1><button><img src="data:," width="20" height="20" alt="Search"></button><button style="width:30px;height:30px"></button>
        <script>navigator.serviceWorker.register('/sw.js').then((r)=>r.waiting).catch((e)=>console.error('Error during service worker registration:',e));
        fetch('/flags',{method:'POST'}).catch(()=>{console.error('Provider: the flags request failed');console.error('Own mistake')})</script>`));
      if (u.pathname === '/short') return send(200, page('<h1>Short</h1>'));
      // The answer of the save is not read, and the error stands in an element without a known class.
      if (u.pathname === '/add') return send(200, page(`<h1>Add</h1><form id="f" novalidate><label>URL <input type="text" name="url" required></label><label>Kind <select name="kind" required><option value="a">A</option><option value="b">B</option></select></label>
        <details><summary>More</summary><label>Folded <input name="folded" required maxlength="5"></label></details><button>Save</button></form><p id="m"></p>
        <script>f.onsubmit=async(e)=>{e.preventDefault();const r=await fetch('/save',{method:'POST',body:JSON.stringify({url:f.url.value})});m.textContent=r.ok?'Saved':'This field is required.'}</script>`));
      return send(404, page('<h1>Nothing here</h1>'));
    });
  });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', () => r(null)); });
  return { url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/`, state, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('an address that opens a window over a page: the map names the window first, not the page behind it; a cookie notice is no window', { skip: loadPlaywright() ? false : 'Playwright is not installed', timeout: 60000 }, async () => {
  const back = '<h1>Current Tasks</h1><h2>Today</h2><a href="/share">Share</a> <a href="/named">Named</a> <a href="/closed">Closed</a>', notice = '<div role="dialog" style="position:fixed;bottom:0"><h2>Cookies</h2>We use cookies.</div>';
  const pages = {
    '/': back + notice,
    '/share': `${back}<div role="dialog"><div style="position:fixed;inset:20px;background:#fff"><h3>Share this project</h3><button>Create a link share</button></div></div>${notice}`,
    '/named': `${back}<dialog open aria-label="Delete this project"><button>Do it</button></dialog>`,
    '/closed': `${back}<div role="dialog" style="opacity:0;position:fixed"><h2>Hidden</h2></div><div role="dialog" aria-hidden="true"><h2>Off</h2></div>`,
  };
  const srv = http.createServer((q, r) => { const p = pages[String(q.url)]; r.writeHead(p ? 200 : 404, { 'content-type': 'text/html' }); r.end(page(p || 'no')); });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', () => r(null)); });
  try {
    const m = await require('../lib/explorer').explore({ url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/`, maxPages: 6, maxClicksPerPage: 0 });
    const heads = (route) => (m.pages.find((p) => p.route === route) || { headings: [] }).headings.map((h) => h.text);
    assert.equal(heads('/')[0], 'Current Tasks'); assert.deepEqual(heads('/share').slice(0, 2), ['Share this project', 'Current Tasks']); assert.equal(heads('/named')[0], 'Delete this project'); assert.equal(heads('/closed')[0], 'Current Tasks');
    const map = require('../lib/ui-preflight').mapText(require('../lib/ui-preflight').compact(m));
    assert.match(map, /\/share · title "Files" · headings "Share this project", "Current Tasks", "Today"/);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test('does not sign itself out, gets past a panel over the page, signs in again when the session ends, and reads any error', { skip: loadPlaywright() ? false : 'Playwright is not installed', timeout: 120000 }, async () => {
  const app = await start();
  try {
    const m = await require('../lib/explorer').explore({ url: app.url, maxPages: 10, login: { username: 'a', password: 'b' }, site: { headers: {} } });
    const routes = m.pages.map((p) => p.route);
    assert.equal(app.state.signedOut, 0, 'the icon name does not hide "Logout"'); assert.ok(routes.includes('/reports'), `the button under the panel: ${routes}`);
    assert.equal(m.login.ok, true); assert.ok(m.notes.some((n) => /signed in again/.test(n)), m.notes.join(' ')); assert.ok(m.forms.some((f) => f.page === '/add'), `${routes}`);
    const found = require('../lib/explore-findings').findings(m), con = found.filter((f) => f.kind === 'console-error');
    assert.equal(con.length, 1, JSON.stringify(con)); assert.ok(/^Own mistake \(The test blocked POST \/flags here/.test(con[0].detail), con[0].detail);
    assert.equal(m.pages.find((p) => p.route === '/reports').a11y.filter((a) => a.rule === 'button-name').length, 1, 'the picture names its button, the empty one has no name');
    const t0 = Date.now(), r = (await require('../lib/form-runner').run({ forms: m.forms.filter((f) => f.page === '/add'), origin: m.origin, storageState: m.storageState })).forms[0];
    assert.equal(r.control.verdict, 'pass', JSON.stringify(r.control)); const by = (f, e) => r.items.filter((i) => i.field === f && i.expect === e);
    assert.ok(by('url', 'reject').every((i) => i.verdict === 'pass') && by('url', 'reject').length, JSON.stringify(by('url', 'reject')));
    assert.ok(by('folded', 'accept').concat(by('folded', 'reject')).every((i) => i.verdict === 'blocked'), 'nobody sees that field: not tested, never "passed"');
    assert.ok((Date.now() - t0) / r.items.length < 4000, 'an answer the page does not read is not waited for');
  } finally { app.close(); }
});
