// A small site built the way public sites are, for the UI Tests browser: one server, several hosts (Chromium resolves
// every *.localhost to the loopback address).
//   shop.localhost        redirects to www.shop.localhost (the address a tester types is not the one that answers)
//   www.shop.localhost    the application: a cookie banner over the page, its script from the CDN, its data from the API
//   api.shop.localhost    the API on a subdomain (CORS with credentials, writes too)
//   cdn.assets.localhost  the script of the page, on another site
//   id.login.localhost    the sign-in on another site, in two steps (e-mail, then password; an optional one-time code)
//   news.other.localhost  an unrelated site the page links to
// wall: 'on' puts a bot check in front of www: every request without the clearance cookie gets a challenge page (403,
// cf-mitigated: challenge, as Cloudflare answers), and the cookie is set by the button a person presses. It counts only
// for the browser that passed the check (its user agent). key: the access header x-test-access that lets a request in.
// otp: the sign-in ends with a one-time code.
const http = require('http');

const USER = { email: 'anna@example.com', password: 'Secret123!' };
const page = (title, body, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;

function start({ wall = false, otp = false, key = '' } = {}) {
  const log = []; // "<host> <method> <path>" of every request
  const orders = [];
  const passed = new Set(); // the user agents a person passed the check with
  const keys = []; // "<host> <key>" of every request that carried the access header
  const server = http.createServer(async (req, res) => {
    const port = server.address().port;
    const at = (h) => `http://${h}.localhost:${port}`;
    const host = String(req.headers.host || '').split(':')[0].replace(/\.localhost$/, '');
    const u = new URL(req.url, 'http://x');
    log.push(`${host} ${req.method} ${u.pathname}`);
    const agent = req.headers['user-agent'] || '';
    if (req.headers['x-test-access']) keys.push(`${host} ${req.headers['x-test-access']}`);
    let body = ''; for await (const c of req) body += c;
    const form = new URLSearchParams(body);
    const cookie = String(req.headers.cookie || '');
    const send = (code, type, text, headers = {}) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...headers }); res.end(text); };
    const html = (code, text, headers) => send(code, 'text/html; charset=utf-8', text, headers);
    const go = (to, headers = {}) => { res.writeHead(302, { location: to, ...headers }); res.end(); };
    if (u.pathname === '/favicon.ico') return send(204, 'image/x-icon', '');

    if (host === 'shop') return go(at('www.shop') + req.url);

    if (host === 'cdn.assets') {
      return send(200, 'text/javascript', `
        const api = ${JSON.stringify(at('api.shop'))};
        document.querySelector('#cookies button').onclick = () => document.querySelector('#cookies').remove();
        fetch(api + '/products', { credentials: 'include' }).then((r) => r.json()).then((d) => {
          document.querySelector('#list').innerHTML = d.map((p) => '<li>' + p + ' <button>Order ' + p + '</button></li>').join('');
          document.querySelectorAll('#list button').forEach((b) => { b.onclick = () => fetch(api + '/orders', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ item: b.textContent.slice(6) }) }).then((r) => r.json()).then((o) => { document.querySelector('#msg').textContent = 'Order ' + o.id + ' placed'; }); });
        }).catch(() => { document.querySelector('#msg').textContent = 'Products could not be loaded'; });`);
    }

    if (host === 'api.shop') {
      const cors = { 'access-control-allow-origin': at('www.shop'), 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type' };
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
      if (u.pathname === '/products') return send(200, 'application/json', JSON.stringify(['Mug', 'Pen']), cors);
      if (u.pathname === '/orders') { orders.push({ at: Date.now(), body }); return send(201, 'application/json', JSON.stringify({ id: orders.length }), cors); }
      return send(404, 'application/json', '{}', cors);
    }

    if (host === 'id.login') {
      const back = u.searchParams.get('redirect_uri') || form.get('redirect_uri') || '';
      const hidden = `<input type="hidden" name="redirect_uri" value="${back}">`;
      if (u.pathname === '/oauth/authorize') return html(200, page('Sign in', `<h1>Sign in to continue</h1><form method="post" action="/oauth/password">${hidden}<label>E-mail <input type="email" name="email"></label><button>Next</button></form>`));
      if (u.pathname === '/oauth/password') return html(200, page('Password', `<h1>Enter your password</h1><form method="post" action="/oauth/login">${hidden}<input type="hidden" name="email" value="${form.get('email')}"><label>Password <input type="password" name="password"></label><button>Sign in</button></form>`));
      if (u.pathname === '/oauth/login') {
        if (form.get('email') !== USER.email || form.get('password') !== USER.password) return html(401, page('Password', `<h1>Enter your password</h1><p role="alert">Wrong e-mail or password</p><form method="post" action="/oauth/login">${hidden}<label>Password <input type="password" name="password"></label><button>Sign in</button></form>`));
        if (otp) return html(200, page('Code', `<h1>Enter the code from your phone</h1><form method="post" action="/oauth/code">${hidden}<label>Code <input name="code" autocomplete="one-time-code"></label><button>Verify</button></form>`));
        return go(back + '?code=ok');
      }
    }

    if (host === 'www.shop') {
      if (wall && u.pathname === '/pass-check') { passed.add(agent); return go('/', { 'set-cookie': 'cf_clearance=yes; Path=/; Max-Age=1800' }); }
      if (wall && !(key && req.headers['x-test-access'] === key) && !(/cf_clearance=yes/.test(cookie) && passed.has(agent))) return html(403, page('Just a moment...', '<h1>www.shop.localhost</h1><p>Verify you are human by completing the action below.</p><form action="/pass-check"><button>I am human</button></form>'), { 'cf-mitigated': 'challenge' });
      if (u.pathname === '/login') return go(`${at('id.login')}/oauth/authorize?client_id=shop&redirect_uri=${encodeURIComponent(at('www.shop') + '/callback')}`);
      if (u.pathname === '/callback') return go('/', { 'set-cookie': 'sid=anna; Path=/; HttpOnly' });
      if (u.pathname === '/logout') return go('/', { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
      const user = /sid=anna/.test(cookie) ? '<p>Signed in as Anna</p><a href="/logout">Log out</a>' : '<a href="/login">Log in</a>';
      if (u.pathname === '/about') return html(200, page('About', `<h1>About the shop</h1>${user}<a href="/">Home</a>`));
      return html(200, page('Shop', `<div id="cookies" role="dialog" aria-label="Cookies" style="position:fixed;inset:0;background:#fff"><p>We use cookies</p><button>Only necessary</button></div>
        <h1>Products</h1>${user}<a href="/about">About</a> <a href="${at('news.other')}/">News</a><ul id="list"></ul><p id="msg"></p><script src="${at('cdn.assets')}/app.js"></script>`));
    }
    return html(200, page('Other site', '<h1>Another site</h1><button>Buy now</button>'));
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    ok({ port, url: `http://shop.localhost:${port}/`, home: `http://www.shop.localhost:${port}/`, log, orders, keys, expire: () => passed.clear(), stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) });
  }));
}
module.exports = { start, USER };
