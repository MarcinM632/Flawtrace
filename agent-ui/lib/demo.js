// @ts-check
// Demo shop: the first result in minutes, before anything of the user's own is connected.
// It reuses the benchmark shop (eval/): a small web shop with seeded defects and a pushed change (discount codes).
//  - start(): builds the shop as a real git repository under <data>/demo (once) and runs it on 127.0.0.1;
//  - review(): the quick change review of that change (develop..feature), the same review a push gets. One model call.
// The shop then is a test environment for UI Tests and Quick tests. Never in a hosted install (it starts a process).
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, execFileSync } = require('child_process');

const EVAL = path.join(__dirname, '..', 'eval');

function freePort(from = 4400) {
  return new Promise((ok, no) => {
    const tryPort = (p) => {
      if (p > from + 50) return no(new Error('No free port for the demo shop.'));
      const s = net.createServer();
      s.once('error', () => tryPort(p + 1));
      s.once('listening', () => s.close(() => ok(p)));
      s.listen(p, '127.0.0.1');
    };
    tryPort(from);
  });
}

function create({ dataDir, ci, hosted = false, sharedUrl = '' }) {
  const dir = path.join(dataDir, 'demo');
  let child = null, url = '', reviewId = '';
  // Hosted: no process of our own, but the cloud may run one shop for everyone (cloud/demo-shop.js, QA_DEMO_URL).
  const shared = hosted ? String(sharedUrl || '') : '';
  const state = () => (shared ? { available: true, shared: true, running: true, url: shared, reviewId: '' }
    : { available: !hosted, running: !!child, url, reviewId });
  function ticketText() { try { return fs.readFileSync(path.join(EVAL, 'tickets', 'BENCH-3.md'), 'utf8'); } catch (_) { return ''; } }

  function built() {
    const b = require(path.join(EVAL, 'build-shop.js'));
    const origin = path.join(dir, 'origin', 'shop.git');
    if (!fs.existsSync(path.join(dir, 'app', 'server.js'))) b.build(dir);
    return { app: path.join(dir, 'app'), origin, branch: b.BRANCH };
  }

  async function start() {
    if (hosted) throw Object.assign(new Error('The demo shop runs in a local install only.'), { code: 403 });
    if (child) return state();
    const { app } = built();
    const port = await freePort();
    child = spawn(process.execPath, [path.join(app, 'server.js')], { cwd: app, env: { ...process.env, PORT: String(port) }, stdio: 'ignore', windowsHide: true });
    child.on('exit', () => { child = null; url = ''; });
    url = `http://127.0.0.1:${port}/`;
    for (let i = 0; i < 40; i++) { // up in well under a second; wait at most 4 s
      const up = await new Promise((ok) => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); ok(true); }); s.once('error', () => ok(false)); });
      if (up) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return state();
  }

  function stop() { if (child) { try { child.kill(); } catch (_) { /* gone */ } } child = null; url = ''; return state(); }

  /** The quick change review of the demo change: the same thing a push gets, in seconds. */
  function review() {
    if (hosted) throw Object.assign(new Error('The demo shop runs in a local install only.'), { code: 403 });
    const { origin, branch } = built();
    const diff = execFileSync('git', ['--git-dir', origin, 'diff', '--no-color', '--no-ext-diff', '-U12', 'develop', branch], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const ticket = ticketText();
    const r = ci.submit({ diff, title: 'Demo: discount codes in the cart', description: ticket.slice(0, 4000), repo: 'demo/shop', ref: branch, provider: 'other', failOn: 'critical' }, { name: 'Demo' });
    reviewId = r.id;
    return { ...state(), reviewId: r.id };
  }

  return { state, start, stop, review };
}

module.exports = { create };
