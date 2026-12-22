// Desk front end: sign-in, the list and one request. Hash routes, no framework.
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const session = () => { try { return JSON.parse(localStorage.getItem('desk') || 'null'); } catch (_) { return null; } };
const money = (n) => n.toFixed(2) + ' EUR';
const day = (iso) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const STATUS = { submitted: 'Waiting for the manager', manager_approved: 'Waiting for finance', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn', expired: 'Expired' };

async function call(method, url, body) {
  const s = session();
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(s ? { Authorization: 'Bearer ' + s.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && s) { localStorage.removeItem('desk'); location.hash = '#/login'; }
  return { ok: res.ok, status: res.status, data };
}
const problem = (sel, r) => { const el = $(sel); if (el) { el.classList.add('error'); el.textContent = r.data.error || 'Something went wrong'; } };

/** Whether a request waits for a decision of this user. */
const waitsFor = (me, r) => r.requester !== me.name && ((me.role === 'manager' && r.status === 'submitted') || (me.role === 'finance' && r.status === 'manager_approved'));

async function nav() {
  const s = session();
  if (!s) { $('#nav').innerHTML = '<a href="#/login">Sign in</a>'; return; }
  $('#nav').innerHTML = `<span id="waiting"></span><span>${esc(s.user.name)} (${esc(s.user.role)})</span><a href="#/login" id="signout">Sign out</a>`;
  $('#signout').onclick = () => { localStorage.removeItem('desk'); nav(); };
  if (s.user.role === 'employee') return;
  const r = await call('GET', '/api/requests');
  if (r.ok) $('#waiting').textContent = 'Waiting for you: ' + r.data.items.filter((x) => waitsFor(s.user, x)).length;
}

const table = (items) => `<table><thead><tr><th>What</th><th>Requester</th><th>Amount</th><th>Status</th></tr></thead><tbody>${items.map((r) => `<tr><td><a href="#/request/${r.id}">${esc(r.title)}</a></td><td>${esc(r.requester)}</td><td>${money(r.amount)}</td><td>${STATUS[r.status]}</td></tr>`).join('')}</tbody></table>`;

async function requestPage(id) {
  const me = session().user, here = location.hash;
  const got = await call('GET', '/api/requests/' + id);
  if (location.hash !== here) return;
  if (!got.ok) { $('#view').innerHTML = '<h1>Request</h1><p id="msg"></p>'; return problem('#msg', got); }
  const r = got.data;
  const mine = r.requester === me.name;
  const decide = (me.role === 'manager' && r.status === 'submitted') || (me.role === 'finance' && r.status === 'manager_approved');
  $('#view').innerHTML = `<p><a href="#/">All requests</a></p><h1>${esc(r.title)}</h1>
    <p>${money(r.amount)}, ${esc(r.requester)} (${esc(r.team)})</p><p>Status: <strong id="state">${STATUS[r.status]}</strong></p>
    ${decide ? '<form id="decide"><button type="button" id="approve">Approve</button><label>Reason, when you reject <input id="reason"></label><button type="button" id="reject">Reject</button></form>' : ''}
    ${mine && ['submitted', 'manager_approved', 'rejected'].includes(r.status) ? `<form id="change"><label>What <input id="title" maxlength="80" value="${esc(r.title)}"></label><label>Amount, EUR <input id="amount" inputmode="decimal" value="${r.amount.toFixed(2)}"></label>
      <button>Save changes</button>${r.status === 'rejected' ? '' : '<button type="button" id="withdraw">Withdraw</button>'}</form>` : ''}
    <p id="msg" class="error" role="alert"></p>
    <h2>History</h2><ul>${r.history.map((h) => `<li>${day(h.at)}: ${esc(h.by)}, ${esc(h.action)}</li>`).join('')}</ul>`;
  const act = async (method, path, body) => {
    const x = await call(method, '/api/requests/' + id + path, body);
    if (!x.ok) return problem('#msg', x);
    await requestPage(id);
  };
  if ($('#approve')) { $('#approve').onclick = () => act('POST', '/approve', {}); $('#reject').onclick = () => act('POST', '/reject', { reason: $('#reason').value }); }
  if ($('#change')) $('#change').onsubmit = (e) => { e.preventDefault(); act('PUT', '', { title: $('#title').value, amount: Number($('#amount').value.trim().replace(',', '.') || NaN) }); };
  if ($('#withdraw')) $('#withdraw').onclick = () => act('POST', '/withdraw', {});
}

function login() {
  $('#view').innerHTML = `<h1>Sign in</h1><form id="f"><label>User name <input id="username" autocomplete="username"></label>
    <label>Password <input id="password" type="password" autocomplete="current-password"></label><button>Sign in</button><p id="msg" class="error" role="alert"></p></form>`;
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const r = await call('POST', '/api/login', { username: $('#username').value, password: $('#password').value });
    if (!r.ok) return problem('#msg', r);
    localStorage.setItem('desk', JSON.stringify(r.data));
    nav(); location.hash = '#/';
  };
}

function route() {
  if (location.hash.startsWith('#/login') || !session()) return login();
  const m = location.hash.match(/^#\/request\/(\d+)/);
  return m ? requestPage(m[1]) : listPage();
}
window.addEventListener('hashchange', route);
nav();
route();
