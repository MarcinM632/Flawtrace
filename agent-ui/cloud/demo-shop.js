// The shared demo shop of Flawtrace Cloud: one copy of the benchmark shop (eval/shop) for every workspace, on its own
// host name (DEMO_HOST), so a customer can try Quick test and UI Tests before connecting anything of their own.
//  - The gateway runs it on loopback and forwards requests for DEMO_HOST to it; nothing else reaches it.
//  - Everyone shares it, so it starts from scratch every DEMO_RESET_HOURS (accounts, carts and orders are in memory)
//    and at once when its memory grows past DEMO_MEMORY_MB.
//  - Run as root (TENANT_ISOLATION=uid), it drops to the unprivileged DEMO_UID.
// Its host must not share cookies with the app: the session cookie has no Domain, and the product refuses writes
// from another origin, so the shop cannot act for a signed-in customer.
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

function freePort() {
  return new Promise((ok, no) => { const s = net.createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const p = /** @type {import('net').AddressInfo} */ (s.address()).port; s.close(() => ok(p)); }); });
}

/** @param {any} o */
function create({ dataDir, resetHours = 6, memoryMb = 256, uid = null, log = () => {} }) {
  const app = path.join(dataDir, 'demo-shop');
  let child = null, port = 0, startedAt = 0, starting = null, stopped = false, timer = null, restarts = 0;

  async function start() {
    if (child) return port;
    if (starting) return starting;
    starting = (async () => {
      require('../eval/build-shop').buildApp(app); // fresh files each start: nothing a run left behind survives
      if (uid != null) try {
        fs.chownSync(app, uid, uid);
        // The shop's user must pass through the data folder to reach its own files (as a workspace does): a data
        // folder made with 0700 (mkdtemp, a fresh volume) otherwise stops it with "Cannot find module". 0711 lets it
        // pass without listing what is inside.
        if ((fs.statSync(dataDir).mode & 0o111) !== 0o111) fs.chmodSync(dataDir, 0o711);
      } catch (_) { /* not root */ }
      port = await freePort();
      /** @type {any} */
      const opts = { cwd: app, env: { PATH: process.env.PATH || '', PORT: String(port), NODE_OPTIONS: `--max-old-space-size=${memoryMb}` }, stdio: 'ignore', windowsHide: true };
      if (uid != null && typeof process.getuid === 'function' && process.getuid() === 0) { opts.uid = uid; opts.gid = uid; }
      const c = spawn(process.execPath, [path.join(app, 'server.js')], opts);
      child = c; startedAt = Date.now();
      c.on('exit', (code) => {
        if (child !== c) return; // replaced on purpose (reset) or stopped
        child = null; port = 0;
        if (stopped) return;
        restarts++; log(`demo shop exited (${code}), restarting`);
        const t = setTimeout(() => { if (!stopped && !child) start().catch((e) => log('demo shop: ' + e.message)); }, Math.min(30000, 500 * restarts));
        if (t.unref) t.unref();
      });
      for (let i = 0; i < 50; i++) { if (await up(port)) break; await new Promise((r) => setTimeout(r, 100)); }
      return port;
    })();
    try { return await starting; } finally { starting = null; }
  }
  const up = (p) => new Promise((ok) => { const s = net.connect(p, '127.0.0.1'); s.once('connect', () => { s.destroy(); ok(true); }); s.once('error', () => ok(false)); });

  /** Starts from scratch: a restart forgets every account, cart and order. */
  function reset() { if (child) { const c = child; child = null; port = 0; restarts = 0; c.kill(); } return start(); }

  function run() {
    stopped = false;
    start().catch((e) => log('demo shop: ' + e.message));
    timer = setInterval(() => {
      if (!child) return;
      if (Date.now() - startedAt > resetHours * 3600e3) { log('demo shop: scheduled reset'); reset(); }
    }, 60000);
    if (timer.unref) timer.unref();
  }
  function stop() { stopped = true; clearInterval(timer); const c = child; child = null; port = 0; if (c) c.kill(); }

  /** Forwards one request to the shop. Only the shop's own paths reach it; nothing of the gateway goes along. */
  async function proxy(req, res) {
    const p = await start().catch(() => 0);
    if (!p) { res.writeHead(503, { 'content-type': 'text/plain' }); return res.end('The demo shop is starting. Try again in a moment.'); }
    const headers = { ...req.headers };
    delete headers.cookie; delete headers['x-forwarded-for']; delete headers['x-flawtrace-gateway'];
    const up2 = http.request({ host: '127.0.0.1', port: p, method: req.method, path: req.url, headers }, (pr) => {
      const h = { ...pr.headers, 'x-robots-tag': 'noindex', 'cache-control': pr.headers['cache-control'] || 'no-store' };
      delete h['set-cookie']; // the shop signs in with a bearer token; no cookie may be set on this host
      res.writeHead(pr.statusCode, h); pr.pipe(res);
    });
    up2.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('The demo shop is restarting. Try again in a moment.'); } else res.destroy(); });
    req.pipe(up2);
  }

  const state = () => ({ running: !!child, port, startedAt, restarts });
  return { run, stop, start, reset, proxy, state };
}

module.exports = { create };
