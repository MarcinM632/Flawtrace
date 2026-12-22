// Desk: purchase requests with approval, used as the test environment. No dependencies.
//   PORT=4500 node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const auth = require('./src/auth');
const requests = require('./src/requests');
const filter = require('./src/filter');

const PORT = Number(process.env.PORT) || 4500;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e5) req.destroy(); });
    req.on('end', () => { try { const b = raw ? JSON.parse(raw) : {}; resolve(b && typeof b === 'object' && !Array.isArray(b) ? b : null); } catch (_) { resolve(null); } });
  });
}

async function api(req, res, url) {
  const p = url.pathname;
  const out = (r) => send(res, r.status, r.body);
  const b = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
  if (b === null) return send(res, 400, { error: 'The body is not a JSON object' });
  if (req.method === 'POST' && p === '/api/login') return out(auth.login(b));
  const user = auth.userOf(req);
  if (!user) return send(res, 401, { error: 'Sign in first' });
  if (req.method === 'GET' && p === '/api/me') return send(res, 200, auth.publicUser(user));
  if (req.method === 'GET' && p === '/api/requests') return out(filter.list(user, url.searchParams));
  if (req.method === 'POST' && p === '/api/requests') return out(requests.create(user, b));
  const m = p.match(/^\/api\/requests\/(\d+)(?:\/(approve|reject|withdraw))?$/);
  if (m && req.method === 'GET' && !m[2]) return out(requests.get(user, m[1]));
  if (m && req.method === 'PUT' && !m[2]) return out(requests.change(user, m[1], b));
  if (m && req.method === 'POST' && m[2] === 'withdraw') return out(requests.withdraw(user, m[1]));
  if (m && req.method === 'POST' && m[2]) return out(requests.decide(user, m[1], m[2], b));
  return send(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname === '/openapi.json') return res.writeHead(200, { 'Content-Type': 'application/json' }), res.end(fs.readFileSync(path.join(__dirname, 'openapi.json')));
    const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^([/\\])+/, ''));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404), res.end('Not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  } catch (e) {
    send(res, 500, { error: 'Internal error' });
  }
});

if (require.main === module) server.listen(PORT, '127.0.0.1', () => console.log('Desk on http://127.0.0.1:' + PORT));
module.exports = { server };
