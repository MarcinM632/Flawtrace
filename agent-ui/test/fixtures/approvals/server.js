// A small application with roles, for UI Tests scenarios with several users: an employee sends a request, a manager
// approves it, a visitor sees only the sign-in link. bugs: 'silent' (the employee is never told of the approval),
// 'open' (the employee gets the approve button too). oneUse: each view of the list gives a new session for the old one,
// which is not accepted again.
const http = require('http');

const USERS = { anna: { password: 'Secret-anna-1', role: 'employee' }, marek: { password: 'Secret-marek-2', role: 'manager' } };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;

function start({ bugs = [], oneUse = false } = {}) {
  const requests = [], sids = new Map(); // oneUse: session id -> user
  const cookie = (name) => { const id = oneUse ? require('crypto').randomBytes(6).toString('hex') : name; sids.set(id, name); return `sid=${id}; Path=/; HttpOnly`; };
  const log = []; // "<user or -> <method> <path>"
  const server = http.createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    let body = ''; for await (const c of req) body += c;
    const form = new URLSearchParams(body);
    const sid = (String(req.headers.cookie || '').match(/sid=(\w+)/) || [])[1] || '', name = oneUse ? sids.get(sid) || '' : sid;
    const user = USERS[name] ? { name, ...USERS[name] } : null;
    if (path !== '/favicon.ico') log.push(`${name || '-'} ${req.method} ${path}`);
    const html = (code, text, headers = {}) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers }); res.end(text); };
    const go = (to, headers = {}) => { res.writeHead(302, { location: to, ...headers }); res.end(); };
    if (path === '/login' && req.method === 'POST') {
      const u = USERS[form.get('username')];
      if (u && u.password === form.get('password')) return go('/', { 'set-cookie': cookie(form.get('username')) });
      return html(401, page('Log in', '<p role="alert">Wrong user name or password</p><a href="/login">Try again</a>'));
    }
    if (path === '/login') return html(200, page('Log in', '<form method="post" action="/login"><label>User name <input name="username"></label><label>Password <input type="password" name="password"></label><button>Log in</button></form>'));
    if (path === '/logout') return go('/', { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
    if (path === '/requests' && req.method === 'POST') {
      if (!user) return html(403, page('Not allowed', ''));
      requests.push({ id: requests.length + 1, title: form.get('title') || '', by: name, state: 'waiting' });
      return go('/');
    }
    const ap = path.match(/^\/approve\/(\d+)$/);
    if (ap && req.method === 'POST') {
      if (!user || user.role !== 'manager') return html(403, page('Not allowed', ''));
      requests[ap[1] - 1].state = 'approved';
      return go('/');
    }
    if (path !== '/') return html(404, page('Not found', ''));
    if (!user) return html(200, page('Requests', '<p>Sign in to see requests</p><a href="/login">Log in</a>'));
    if (oneUse) sids.delete(sid);
    const mine = user.role === 'manager' ? requests : requests.filter((r) => r.by === name);
    const state = (r) => (user.role !== 'manager' && bugs.includes('silent') ? 'waiting' : r.state);
    const button = (r) => (r.state === 'waiting' && (user.role === 'manager' || bugs.includes('open')) ? `<form method="post" action="/approve/${r.id}"><button>Approve ${esc(r.title)}</button></form>` : '');
    return html(200, page('Requests', `<p>Signed in as ${name}</p><a href="/logout">Log out</a><ul>${mine.map((r) => `<li>${esc(r.title)}: ${state(r)} ${button(r)}</li>`).join('')}</ul>`
      + (user.role === 'employee' ? '<form method="post" action="/requests"><label>Title <input name="title"></label><button>Send request</button></form>' : '')), oneUse ? { 'set-cookie': cookie(name) } : {});
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({
    url: `http://127.0.0.1:${server.address().port}/`, requests, log, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  })));
}
module.exports = { start, USERS };
