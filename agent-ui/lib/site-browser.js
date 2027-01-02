// A browser window for a site the tester enters by hand (lib/ui-access.js): the Chrome installed on this computer, with
// a profile of its own per site, started like any other program. The person passes the site's check and signs in there.
// Runs attach to it over the local debugging port and work in sessions of their own. The app attaches only after the
// person is through: until then it reads the titles of the tabs from the port's list and touches nothing.
// Local install only. The port listens on 127.0.0.1 and exists only while the window is open.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { sameSite } = require('./ui-site');

const IDLE_MS = Number(process.env.QA_UI_WINDOW_IDLE_MIN || 5) * 60000;
/** @type {Map<string, any>} site -> { proc, port, users:Set, timer, byPerson } */
const open = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profileDir = (dataDir, site) => path.join(dataDir, 'ui-profiles', site.replace(/[^a-z0-9.-]/gi, '_'));

/** The browser to start: QA_CHROME_PATH, Chrome or Edge where they are usually installed, then Playwright's Chromium. */
function chromePath() {
  const e = process.env, home = os.homedir();
  const list = process.platform === 'win32'
    ? [e.PROGRAMFILES, e['PROGRAMFILES(X86)'], e.LOCALAPPDATA].filter(Boolean).flatMap((d) => [path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')]).concat([e['PROGRAMFILES(X86)'], e.PROGRAMFILES].filter(Boolean).map((d) => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')))
    : process.platform === 'darwin'
      ? ['/Applications', path.join(home, 'Applications')].flatMap((d) => [path.join(d, 'Google Chrome.app/Contents/MacOS/Google Chrome'), path.join(d, 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'), path.join(d, 'Chromium.app/Contents/MacOS/Chromium')])
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge'];
  const found = [e.QA_CHROME_PATH, ...list].find((p) => p && fs.existsSync(p));
  if (found) return found;
  try { const p = require('./pentest-browser').loadPlaywright().chromium.executablePath(); return fs.existsSync(p) ? p : ''; } catch (_) { return ''; }
}

const alive = (b) => !!b && b.proc.exitCode === null && b.proc.signalCode === null;
const endpointOf = (b) => `http://127.0.0.1:${b.port}`;
const http = (b, p, method = 'GET') => fetch(endpointOf(b) + p, { method, signal: AbortSignal.timeout(3000) });

/** The tabs of the window: [{ title, url }], read without attaching to any page. */
async function tabs(site) {
  const b = open.get(site);
  if (!alive(b)) return [];
  try { return (await (await http(b, '/json/list')).json()).filter((t) => t.type === 'page').map((t) => ({ title: t.title || '', url: t.url || '' })); } catch (_) { return []; }
}

/** Opens the window of a site at an address (a new tab when it is open already). Returns its endpoint. */
async function show({ dataDir, site, url, byPerson = false }) {
  let b = open.get(site);
  if (b && b.starting) { if (byPerson) b.byPerson = true; return b.starting; }
  if (alive(b)) {
    if (byPerson) b.byPerson = true;
    if (!(await tabs(site)).some((t) => sameSite(t.url, url))) await http(b, '/json/new?' + encodeURIComponent(url), 'PUT').catch(() => {});
    return endpointOf(b);
  }
  const exe = chromePath();
  if (!exe) throw new Error('No Chrome, Edge or Chromium was found on this computer. Install Chrome, or set QA_CHROME_PATH to the browser to use.');
  const dir = profileDir(dataDir, site);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const portFile = path.join(dir, 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  // Extensions that come with the browser stay off, as in the windows of Playwright: it fails now and then on joining while one of them starts.
  const proc = spawn(exe, [`--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-component-extensions-with-background-pages', '--window-size=1280,900', ...(process.env.QA_UI_WINDOW_HEADLESS === '1' ? ['--headless=new'] : []), // tests only: a computer without a screen
   
    ...(process.env.QA_PLAYWRIGHT_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), url], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: false });
  let err = '';
  proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  proc.on('error', (e) => { err = e.message; });
  b = { proc, port: 0, users: new Set(), timer: null, byPerson, starting: null };
  open.set(site, b);
  proc.on('exit', () => { if (open.get(site) === b) open.delete(site); });
  b.starting = (async () => {
    for (let i = 0; i < 100; i++) {
      await sleep(150);
      let port = 0;
      try { port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]); } catch (_) { /* not ready */ }
      if (port) { b.port = port; if ((await tabs(site)).length) return endpointOf(b); }
      if (!alive(b)) break;
    }
    proc.kill();
    open.delete(site);
    throw new Error(/display|ozone|x server/i.test(err) ? 'The browser window could not open: this computer has no screen (a server or a container). Use an access header instead.' : 'The browser window did not open' + (err ? ': ' + err.trim().split('\n').pop().slice(0, 200) : '. If another window with this profile is open, close it and try again.'));
  })();
  try { return await b.starting; } finally { b.starting = null; }
}

/** Runs fn with the window's own (default) context, then detaches. */
async function withContext(site, fn) {
  const b = open.get(site);
  if (!alive(b)) throw new Error('The browser window is closed. Open it again.');
  const pw = require('./pentest-browser').loadPlaywright();
  if (!pw) throw new Error('The browser library (Playwright) is not installed on this computer. Run npx playwright-mcp once, or see docs/UI-TESTS.md.');
  const br = await pw.chromium.connectOverCDP(endpointOf(b), { timeout: 15000 });
  try { return await fn(br.contexts()[0]); } finally { await br.close().catch(() => {}); }
}

/** A run uses the window until release(); after the last one an idle window closes by itself. */
function acquire(site, user) { const b = open.get(site); if (b) { b.users.add(user); clearTimeout(b.timer); b.timer = null; } }
function release(site, user) {
  const b = open.get(site);
  if (!b || !b.users.delete(user) || b.users.size || b.byPerson) return;
  b.timer = setTimeout(() => { if (!b.users.size && !b.byPerson) close(site); }, IDLE_MS);
  b.timer.unref();
}
/** The person is done: the window may close when no run uses it. */
function done(site) { const b = open.get(site); if (b) { b.byPerson = false; if (!b.users.size) return close(site); } return Promise.resolve(); }

/** Closes the window the way a person does, so the profile is written; a window that does not answer is ended. */
async function close(site) {
  const b = open.get(site);
  if (!alive(b)) return;
  clearTimeout(b.timer);
  const gone = new Promise((r) => { b.proc.once('exit', r); });
  try {
    const { webSocketDebuggerUrl } = await (await http(b, '/json/version')).json();
    const pw = require('./pentest-browser').loadPlaywright();
    if (pw && webSocketDebuggerUrl) { const br = await pw.chromium.connectOverCDP(endpointOf(b), { timeout: 5000 }); const s = await br.newBrowserCDPSession(); await s.send('Browser.close').catch(() => {}); }
  } catch (_) { /* ended below */ }
  if (await Promise.race([gone.then(() => true), sleep(5000).then(() => false)])) return;
  b.proc.kill();
  await Promise.race([gone, sleep(3000)]);
}

const state = (site) => { const b = open.get(site); return { open: alive(b), runs: b ? b.users.size : 0 }; };
/** Forgets the profile of a site: cookies, saved sign-in, everything the window kept. */
async function forget(dataDir, site) { await close(site); fs.rmSync(profileDir(dataDir, site), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }

process.on('exit', () => { for (const b of open.values()) { try { b.proc.kill(); } catch (_) { /* gone */ } } });

module.exports = { acquire, chromePath, close, done, forget, profileDir, release, show, state, tabs, withContext };
