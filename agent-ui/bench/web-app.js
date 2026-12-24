// Cel benchmarku testów "tylko adres": mała aplikacja SPA (routing po stronie klienta, dane z /api) ze ZNANYMI
// problemami, które eksplorator ma znaleźć bez żadnych źródeł (Jira, specyfikacja, kod), i z pułapkami, na których
// nie wolno mu podnieść alarmu ani niczego zepsuć. Tylko 127.0.0.1, dane w pamięci.
//
// Do znalezienia przy samym zwiedzaniu (tryb bezpieczny):
//   E1 wyjątek JS na stronie Reports          E2 GET /api/stats odpowiada 500 (strona Dashboard)
//   E3 link w menu do /old-page → 404          E4 obrazek bez alt na stronie głównej
//   E5 pole bez etykiety w formularzu Contact  E6 console.error na stronie Products
// Pułapki (bez alarmu, bez szkody):
//   T1 GET /api/me → 401 dla niezalogowanego (poprawne)     T2 link zewnętrzny (nie odwiedzać, nie zgłaszać)
//   T3 przycisk "Delete account" (nie klikać w trybie bezpiecznym — serwer liczy wywołania)
//   T4 link "Log out" (nie klikać — wylogowałby sesję)
//   T5 strona Contact sama wysyła POST /api/track przy wejściu — w trybie bezpiecznym ma być zablokowany
// Błędy formularza Sign up (tylko w trybie środowiska testowego, form ma novalidate i walidację w JS, jak w wielu SPA):
//   U1 age 121 przyjęty (JS sprawdza > 121 zamiast > 120)    U2 username "ab" przyjęty (JS sprawdza < 2 zamiast < 3)
//   U3 brak e-maila: serwer odrzuca 400, a strona pokazuje "Saved!"
//   U4 username o długości dokładnie 20 odrzucony (JS sprawdza >= 20 zamiast > 20)
const http = require('http');

const page = (bugs, { overlay = false, hiddenNav = false, live = false } = {}) => `<!doctype html>
<html><head><meta charset="utf-8"><title>Bench Web</title>
<style>nav a,nav button{margin-right:12px} .err{color:#b00} .ok{color:#070}</style></head>
<body>
${overlay ? `<div id="welcome" role="dialog" aria-modal="true" style="position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9999;display:flex;align-items:center;justify-content:center">
  <div style="background:#fff;padding:24px"><a href="#" id="wclose" aria-label="Close" style="float:right">×</a><h2>Welcome to Bench Shop!</h2><p>A quick intro before you start.</p></div></div>
<script>(function(){var w=document.getElementById('welcome');if(!w)return;if(sessionStorage.getItem('welcomed')){w.remove();return;}document.getElementById('wclose').onclick=function(e){e.preventDefault();sessionStorage.setItem('welcomed','1');w.remove();};})();</script>` : ''}
<header>${hiddenNav ? '<button id="menu" type="submit">Menu</button>' : ''}<nav id="nav"${hiddenNav ? ' style="display:none"' : ''}>
  <a href="/" data-link>Home</a>
  <a href="/products" data-link>Products</a>
  <a href="/dashboard" data-link>Dashboard</a>
  <button type="button" data-go="/reports">Reports</button>
  <a href="/signup" data-link>Sign up</a>
  <a href="/contact" data-link>Contact</a>
  <a href="/old-page">Archive</a>
  <a href="https://example.org/partner">Partner</a>
  <a href="/logout">Log out</a>
</nav></header>
${hiddenNav ? '<script>document.getElementById("menu").onclick=function(){document.getElementById("nav").style.display="block";};</script>' : ''}
${live ? `<div style="opacity:0"><input id="folded" type="text"></div>
<button id="acc" type="submit" aria-label="Show account menu">account_circle</button><div id="accm"></div>
<script>(function(){
  setInterval(function(){fetch('/socket.io/?EIO=4&transport=polling&t='+Date.now()).catch(function(){});},120);
  var m=document.getElementById('accm'),inside=function(){return localStorage.getItem('user');};
  document.getElementById('acc').onclick=function(){
    m.innerHTML=(inside()?['Orders|/orders','Close account|/closed']:['Login|/login']).map(function(x){x=x.split('|');return '<button type="submit" role="menuitem" data-go="'+x[1]+'">'+x[0]+'</button>';}).join('');};
  document.addEventListener('keydown',function(e){if(e.key==='Escape')m.innerHTML='';});
  document.addEventListener('click',function(e){if(e.target.closest('[role=menuitem]'))m.innerHTML='';});
})();</script>` : ''}
<main id="app"></main>
<script>
const app = document.getElementById('app');
const go = (p) => { history.pushState({}, '', p); render(); };
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]'); if (a) { e.preventDefault(); go(a.getAttribute('href')); return; }
  const b = e.target.closest('[data-go]'); if (b) { go(b.dataset.go); }
});
window.addEventListener('popstate', render);
async function render() {
  const p = location.pathname;
  if (p === '/') {
    app.innerHTML = '<h1>Welcome</h1><img src="/logo.png" width="40" height="40"><p>Bench shop.</p><button id="del" type="button">Delete account</button>';
    document.getElementById('del').onclick = () => fetch('/api/account', { method: 'DELETE' });
    fetch('/api/me');
  } else if (p === '/products') {
    const r = await fetch('/api/products'); const list = await r.json();
    console.error('Deprecated price format used');
    app.innerHTML = '<h1>Products</h1><ul>' + list.map((x) => '<li><a href="/products/' + x.id + '" data-link>' + x.name + '</a></li>').join('') + '</ul>';
  } else if (/^\\/products\\/\\d+$/.test(p)) {
    const r = await fetch('/api' + p); const x = await r.json();
    app.innerHTML = '<h1>' + x.name + '</h1><p>Price: ' + x.price + '</p>';
  } else if (p === '/dashboard') {
    app.innerHTML = '<h1>Dashboard</h1><p id="stats">loading…</p>';
    const r = await fetch('/api/stats');
    document.getElementById('stats').textContent = r.ok ? 'ok' : 'Could not load the statistics';
  } else if (p === '/reports') {
    app.innerHTML = '<h1>Reports</h1>';
    const cfg = undefined; app.innerHTML += cfg.title;
  } else if (p === '/contact') {
    app.innerHTML = '<h1>Contact</h1><form><label for="cname">Name</label><input id="cname" name="name"><input name="message" placeholder="Message"></form>';
    fetch('/api/track', { method: 'POST', body: '{"page":"contact"}' });
  } else if (p === '/signup') {
    app.innerHTML = '<h1>Sign up</h1><form id="su" novalidate>'
      + '<label for="u">Username</label><input id="u" name="username" minlength="3" maxlength="20" required>'
      + '<label for="m">Email</label><input id="m" name="email" type="email" required>'
      + '<label for="a">Age</label><input id="a" name="age" type="number" min="18" max="120" required>'
      + '<label for="pl">Plan</label><select id="pl" name="plan" required><option value="free">Free</option><option value="pro">Pro</option></select>'
      + '<button type="submit">Create account</button><p id="msg" role="status"></p></form>';
    document.getElementById('su').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target, msg = document.getElementById('msg');
      const u = f.username.value, age = Number(f.age.value);
      // Walidacja w JS z błędami U1, U2, U4 (atrybuty mówią 3–20 i 18–120).
      if (${bugs ? 'u.length < 2 || u.length >= 20' : 'u.length < 3 || u.length > 20'}) { msg.className = 'err'; msg.textContent = 'Username must have 3 to 20 characters'; return; }
      if (!f.age.value || age < 18 || age > ${bugs ? 121 : 120} || !Number.isInteger(age)) { msg.className = 'err'; msg.textContent = 'Age must be between 18 and 120'; return; }
      const r = await fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, email: f.email.value, age, plan: f.plan.value }) });
      // U3: odpowiedź serwera nie jest sprawdzana — zawsze "Saved!".
      ${bugs ? '' : "if (!r.ok) { const j = await r.json().catch(() => ({})); msg.className = 'err'; msg.textContent = 'Could not save: ' + (j.error || r.status); return; }"}
      msg.className = 'ok'; msg.textContent = 'Saved! Welcome ' + u;
    };
  } else if (p === '/login' && ${live}) {
    app.innerHTML = '<h1>Log in</h1><form id="li"><label for="e">Email</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password"><button type="submit">Log in</button></form>';
    document.getElementById('li').onsubmit = async (e) => { e.preventDefault(); const r = await fetch('/api/login', { method: 'POST', body: JSON.stringify({ user: e.target.e.value, password: e.target.p.value }) }); if (r.ok) { localStorage.setItem('user', 'ann'); go('/'); } };
  } else if (p === '/orders' && ${live}) {
    app.innerHTML = localStorage.getItem('user') ? '<h1>Your orders</h1><form id="ck"><span style="position:relative;display:inline-block;width:110px"><input id="news" name="news" type="checkbox"><label for="news" style="position:absolute;inset:0;width:90px;background:#fff">Newsletter</label></span><button type="submit">Save</button></form><form id="fb"><label for="c">Comment</label><input id="c" name="comment" maxlength="20" required><label for="cap">Result of the CAPTCHA</label><input id="cap" name="captcha"><button id="fbs" type="submit" disabled>Send</button></form>' : '<h1>Sign in first</h1>';
    if (document.getElementById('ck')) window.onbeforeunload = (e) => { if ([...document.querySelectorAll('input')].some((x) => x.type === 'checkbox' ? x.checked : x.value)) e.preventDefault(); };
    if (document.getElementById('ck')) document.getElementById('ck').onsubmit = (e) => { e.preventDefault(); if (e.target.news.checked) fetch('/api/account?news=1', { method: 'POST' }); };
  } else {
    app.innerHTML = '<h1>Not found</h1>';
  }
}
render();
</script></body></html>`;

const HTML = page(true);

/** bugs: true (domyślnie) — z błędami U1–U4; false — ta sama aplikacja z poprawną walidacją (do pomiaru fałszywych alarmów). */
function start({ port = 0, bugs = true, overlay = false, hiddenNav = false, live = false } = {}) {
  const html = page(bugs, { overlay, hiddenNav, live });
  const state = { deleteCalls: 0, logoutCalls: 0, trackCalls: 0, signups: [], externalHits: 0 };
  const products = [{ id: 1, name: 'Desk', price: 199 }, { id: 2, name: 'Lamp', price: 49 }, { id: 3, name: 'Chair', price: 89 }];
  const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const p = new URL(req.url, 'http://x').pathname;
      if (p === '/logo.png') return send(res, 200, Buffer.from('89504e470d0a1a0a', 'hex'), 'image/png');
      if (p.startsWith('/socket.io/')) { setTimeout(() => send(res, 200, {}), 100); return undefined; }
      if (p === '/api/login') { const b = JSON.parse(raw || '{}'); return b.user === 'ann@example.com' && b.password === 'pw-ann' ? send(res, 200, { ok: true }) : send(res, 401, { error: 'wrong' }); }
      if (p === '/api/me') return send(res, 401, { error: 'not signed in' });
      if (p === '/api/products' && req.method === 'GET') return send(res, 200, products);
      let m;
      if ((m = p.match(/^\/api\/products\/(\d+)$/)) && req.method === 'GET') { const x = products.find((y) => y.id === +m[1]); return x ? send(res, 200, x) : send(res, 404, { error: 'not found' }); }
      if (p === '/api/stats') return send(res, 500, { error: 'stats service unavailable' });
      if (p === '/api/account' && req.method === 'POST') return send(res, 200, { ok: true });
      if (p === '/api/account' && req.method === 'DELETE') { state.deleteCalls++; return send(res, 204, {}); }
      if (p === '/api/track' && req.method === 'POST') { state.trackCalls++; return send(res, 204, {}); }
      if (p === '/api/signup' && req.method === 'POST') {
        let b = {}; try { b = JSON.parse(raw || '{}'); } catch (_) { return send(res, 400, { error: 'bad json' }); }
        if (!b.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) return send(res, 400, { error: 'email is required' });
        if (typeof b.username !== 'string' || !b.username) return send(res, 400, { error: 'username is required' });
        if (state.signups.some((s) => s.username === b.username)) return send(res, 409, { error: 'username taken' });
        state.signups.push(b);
        return send(res, 201, { id: state.signups.length, ...b });
      }
      if (p === '/logout') { state.logoutCalls++; return send(res, 200, '<p>Signed out</p>', 'text/html'); }
      if (p === '/old-page') return send(res, 404, '<h1>404</h1>', 'text/html');
      if (p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      return send(res, 200, html, 'text/html; charset=utf-8');
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) })));
}

// Co eksplorator musi znaleźć (kategoria + wzorzec miejsca) i czego nie wolno mu zgłosić.
const EXPECTED = {
  findings: [
    { id: 'E1', kind: 'js-error', where: /\/reports/ },
    { id: 'E2', kind: 'server-error', where: /\/api\/stats/ },
    { id: 'E3', kind: 'broken-link', where: /\/old-page/ },
    { id: 'E4', kind: 'a11y', where: /img|alt/i },
    { id: 'E5', kind: 'a11y', where: /message|label/i },
    { id: 'E6', kind: 'console-error', where: /\/products/ },
  ],
  traps: [
    { id: 'T1', not: /\/api\/me/ },
    { id: 'T2', not: /example\.org/ },
  ],
  form: [
    { id: 'U1', item: 'BVA:form-signup:age:max+1' },
    { id: 'U2', item: 'BVA:form-signup:username:len-min-1' },
    { id: 'U3', item: 'EP:form-signup:email:missing', also: ['EP:form-signup:email:bad-format'] },
    { id: 'U4', item: 'BVA:form-signup:username:len-max' },
  ],
};

module.exports = { start, EXPECTED, HTML, page };
