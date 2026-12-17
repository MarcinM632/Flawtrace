// One Flawtrace process per workspace ("tenant"), started on demand and stopped when idle.
// Each process has: its own data folder (CLOUD_DATA/orgs/<id>), its own master key (derived from the gateway secret and
// the workspace id, so one key opens one workspace only), a random gateway token (only the gateway can call it), loopback
// as its only address, a memory ceiling, and a trimmed environment (no payment, mail or session secrets reach it).
// The proxy in server.js is the only way in. Upgrade path: replace `spawn` by `docker run` with CPU/memory/disk limits.
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const cfg = require('./config');
const slots = require('./slots');
let slotUrl = ''; // internal address where workspace processes ask for run slots (server.js sets it)
const setSlotUrl = (u) => { slotUrl = u; };

const tenants = new Map(); // orgId -> { proc, port, token, lastUsed, starting, startedAt }
let secret = cfg.MASTER_SECRET;
let timer = null;

function init() {
  fs.mkdirSync(cfg.DATA, { recursive: true });
  if (cfg.TENANT_ISOLATION === 'uid' && !isolated()) console.warn('TENANT_ISOLATION=uid needs the gateway to run as root: workspaces now run as the gateway user and can read each other\'s files.');
  else if (!isolated() && process.platform !== 'win32') console.warn('TENANT_ISOLATION is off: all workspaces run as one OS user. Fine for development, not for real customers (see docs/CLOUD.md).');
  if (!secret) {
    const f = path.join(cfg.DATA, '.master-secret');
    if (fs.existsSync(f)) secret = fs.readFileSync(f, 'utf8').trim();
    else { secret = cfg.randomSecret(); fs.writeFileSync(f, secret, { mode: 0o600 }); console.warn('CLOUD_MASTER_SECRET is not set: a random one was written to ' + f + '. Set it in the environment and back it up, or customers lose their saved keys.'); }
  }
}

// --- Izolacja w systemie: każdy workspace jako osobny użytkownik (uid/gid), folder 0700 tylko dla niego. ---
// Bez tego jeden proces klienta (albo agent, który w nim działa) mógłby czytać pliki innego klienta, bo wszystkie
// działały jako ten sam użytkownik. uid przydzielony raz na workspace i zapisany (stały między restartami bramki).
const isolated = () => cfg.TENANT_ISOLATION === 'uid' && typeof process.getuid === 'function' && process.getuid() === 0;
const uidFile = () => path.join(cfg.DATA, 'tenant-uids.json');
let uidMap = null;
function uidFor(orgId) {
  if (!uidMap) { try { uidMap = JSON.parse(fs.readFileSync(uidFile(), 'utf8')); } catch (_) { uidMap = {}; } }
  const key = String(orgId);
  if (uidMap[key]) return uidMap[key];
  const used = new Set(Object.values(uidMap));
  let uid = cfg.TENANT_UID_BASE;
  while (used.has(uid)) uid++;
  if (uid >= cfg.TENANT_UID_BASE + cfg.TENANT_UID_COUNT) throw Object.assign(new Error('No free workspace user ids left on this server.'), { code: 503, tell: true });
  uidMap[key] = uid;
  const tmp = uidFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(uidMap), { mode: 0o600 });
  fs.renameSync(tmp, uidFile());
  return uid;
}
/** chown -R bez podążania za dowiązaniami (lchown): dowiązanie od klienta nie przeniesie cudzego pliku na niego. */
function chownTree(dir, uid) {
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const f = path.join(d, e.name);
      try { fs.lchownSync(f, uid, uid); } catch (_) { /* gone */ }
      if (e.isDirectory()) walk(f);
    }
  };
  fs.lchownSync(dir, uid, uid);
  walk(dir);
}
/** Folder workspace należy do jego uid, z prawami 0700; dane bramki (gateway.db, sekret) zostają tylko dla roota. */
function prepareOwner(orgId, dir) {
  const uid = uidFor(orgId);
  // Klient musi przejść przez CLOUD_DATA i orgs/ do swojego folderu, ale nie może wylistować innych (0711).
  fs.chmodSync(cfg.DATA, 0o711);
  fs.chmodSync(path.join(cfg.DATA, 'orgs'), 0o711);
  for (const f of ['gateway.db', 'gateway.db-wal', 'gateway.db-shm', '.master-secret', 'tenant-uids.json']) { try { fs.chmodSync(path.join(cfg.DATA, f), 0o600); } catch (_) { /* absent */ } }
  // Pełne przejście drzewa tylko przy pierwszym starcie (albo po migracji ze starego układu bez izolacji).
  if (fs.statSync(dir).uid !== uid) chownTree(dir, uid);
  else for (const f of ['home', 'tmp', 'server.log']) { try { fs.lchownSync(path.join(dir, f), uid, uid); } catch (_) { /* absent */ } }
  fs.chmodSync(dir, 0o700);
  return uid;
}

const orgDir = (orgId) => path.join(cfg.DATA, 'orgs', String(orgId).replace(/[^\w-]/g, ''));
/** The per-workspace master key: HMAC of the workspace id under the gateway secret. */
const keyFor = (orgId) => crypto.createHmac('sha256', secret).update('tenant:' + orgId).digest('hex');

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const p = /** @type {import('net').AddressInfo} */ (s.address()).port; s.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function dirSize(dir, limitBytes) {
  let total = 0;
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (total > limitBytes) return;
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f); else { try { total += fs.statSync(f).size; } catch (_) { /* gone */ } }
    }
  };
  walk(dir);
  return total;
}
// Ta sama suma, ale bez blokowania serwera: synchroniczny przegląd folderu do 2 GB przy starcie workspace zatrzymywał
// obsługę wszystkich innych klientów. Wynik jest pamiętany kilka minut (start, zatrzymanie, start nie liczy od nowa).
const sizeCache = new Map(); // orgId -> { at, bytes }
async function dirSizeAsync(dir, limitBytes) {
  let total = 0;
  const walk = async (d) => {
    let ents; try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (total > limitBytes) return;
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f); else { try { total += (await fs.promises.stat(f)).size; } catch (_) { /* gone */ } }
    }
  };
  await walk(dir);
  return total;
}
async function usedBytes(orgId, limitBytes) {
  const c = sizeCache.get(orgId);
  if (c && Date.now() - c.at < 5 * 60000) return c.bytes;
  const bytes = await dirSizeAsync(orgDir(orgId), limitBytes);
  sizeCache.set(orgId, { at: Date.now(), bytes });
  if (sizeCache.size > 10000) sizeCache.clear();
  return bytes;
}

// Only what the product needs. Notably absent: CLOUD_MASTER_SECRET, STRIPE_*, RESEND_API_KEY, ADMIN_EMAILS.
const PASS = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'PLAYWRIGHT_BROWSERS_PATH', 'QA_PLAYWRIGHT_MCP_BIN', 'QA_PLAYWRIGHT_NO_SANDBOX', 'npm_config_cache', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'QA_GUARD_ALLOW_LOOPBACK', 'QA_GUARD_TEST_PUBLIC', 'QA_APP_ENV'];
function tenantEnv(orgId, port, token) {
  const base = {};
  for (const k of PASS) if (process.env[k] !== undefined) base[k] = process.env[k];
  const dir = orgDir(orgId);
  return {
    ...base, HOME: path.join(dir, 'home'), USERPROFILE: path.join(dir, 'home'),
    TMPDIR: path.join(dir, 'tmp'), TEMP: path.join(dir, 'tmp'), TMP: path.join(dir, 'tmp'),
    npm_config_cache: path.join(dir, 'home', '.npm'), QA_UMASK: '077',
    PORT: String(port), QA_HOST: '127.0.0.1', QA_DATA_DIR: dir, QA_HOSTED: '1', QA_GATEWAY_TOKEN: token, QA_ORG_ID: orgId, QA_APP_URL: cfg.appUrl, ...(cfg.demoUrl ? { QA_DEMO_URL: cfg.demoUrl } : {}), QA_MASTER_KEY: keyFor(orgId),
    QA_API_KEY: crypto.randomBytes(24).toString('hex'), JIRA_SYNC_MINUTES: '999999', ...(slotUrl ? { QA_SLOT_URL: slotUrl } : {}),
    NODE_OPTIONS: `--max-old-space-size=${cfg.TENANT_MEMORY_MB}`,
  };
}

async function waitReady(t, ms = 45000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (t.exited) throw new Error('The workspace process stopped while starting.');
    try { const r = await fetch(`http://127.0.0.1:${t.port}/api/gateway/busy`, { headers: { 'x-flawtrace-gateway': t.token }, signal: AbortSignal.timeout(2000) }); if (r.status === 200) return; } catch (_) { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('The workspace did not start in time.');
}

/** Makes sure the workspace's process runs; resolves { port, token }. Concurrent callers share one start. */
const launching = new Map(); // orgId -> promise of a start that has not yet registered its process
async function ensure(orgId) {
  const t = tenants.get(orgId);
  if (t) { t.lastUsed = Date.now(); if (t.starting) await t.starting; return { port: t.port, token: t.token }; }
  if (launching.has(orgId)) return launching.get(orgId);
  const p = launch(orgId).finally(() => launching.delete(orgId));
  launching.set(orgId, p);
  return p;
}
async function launch(orgId) {
  let t;
  if (tenants.size + launching.size > cfg.MAX_RUNNING_TENANTS) { await makeRoom(); if (tenants.size + launching.size > cfg.MAX_RUNNING_TENANTS) throw Object.assign(new Error('The service is busy right now. Try again in a minute.'), { code: 503, tell: true }); }
  const dir = orgDir(orgId);
  fs.mkdirSync(path.join(dir, 'home'), { recursive: true });
  // Pliki tymczasowe (profile przeglądarek, pobrania) na dysku workspace, nie we wspólnym /tmp (w kontenerze to
  // tmpfs liczony do RAM i dzielony przez wszystkich klientów); czyszczone przy każdym starcie.
  fs.rmSync(path.join(dir, 'tmp'), { recursive: true, force: true }); fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
  if (await usedBytes(orgId, cfg.TENANT_DISK_MB * 1048576) > cfg.TENANT_DISK_MB * 1048576) { sizeCache.delete(orgId); throw Object.assign(new Error(`This workspace uses more than ${cfg.TENANT_DISK_MB} MB of storage. Delete old runs or contact support.`), { code: 507, tell: true }); }
  const port = await freePort();
  const token = crypto.randomBytes(24).toString('hex');
  const logFd = fs.openSync(path.join(dir, 'server.log'), 'a', 0o600);
  const uid = isolated() ? prepareOwner(orgId, dir) : null;
  // Własna grupa procesów (poza Windows): stop() zabija cały proces klienta razem z jego dziećmi (przeglądarka, MCP…),
  // żeby nic nie zostało przy życiu i nie pisało do folderu klienta po zatrzymaniu albo usunięciu workspace.
  const proc = spawn(process.execPath, [path.join(cfg.APP_DIR, 'server.js')], { cwd: cfg.APP_DIR, env: tenantEnv(orgId, port, token), stdio: ['ignore', logFd, logFd], windowsHide: true, detached: process.platform !== 'win32', ...(uid !== null ? { uid, gid: uid } : {}) });
  fs.closeSync(logFd);
  t = /** @type {any} */ ({ proc, port, token, lastUsed: Date.now(), startedAt: Date.now(), exited: false });
  tenants.set(orgId, t);
  proc.on('exit', () => { t.exited = true; if (tenants.get(orgId) === t) { tenants.delete(orgId); slots.releaseOrg(orgId); } });
  proc.on('error', () => { t.exited = true; if (tenants.get(orgId) === t) tenants.delete(orgId); });
  t.starting = waitReady(t).finally(() => { t.starting = null; });
  try { await t.starting; } catch (e) { stop(orgId); throw Object.assign(e, { code: 503 }); }
  return { port, token };
}

const touch = (orgId) => { const t = tenants.get(orgId); if (t) t.lastUsed = Date.now(); };

/** Sygnał do całej grupy procesów klienta (detached), a gdy się nie da — do samego procesu. */
function killGroup(proc, sig) {
  try { process.kill(-proc.pid, sig); } catch (_) { try { proc.kill(sig); } catch (__) { /* gone */ } }
}

function stop(orgId) {
  const t = tenants.get(orgId);
  if (!t) return false;
  tenants.delete(orgId);
  slots.releaseOrg(orgId);
  try { process.platform === 'win32' ? spawn('taskkill', ['/pid', String(t.proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) : killGroup(t.proc, 'SIGTERM'); } catch (_) { /* gone */ }
  return true;
}

async function isBusy(t) {
  try { const r = await fetch(`http://127.0.0.1:${t.port}/api/gateway/busy`, { headers: { 'x-flawtrace-gateway': t.token }, signal: AbortSignal.timeout(3000) }); return !!(await r.json()).busy; }
  catch (_) { return false; }
}

/** Stops processes idle longer than the limit, never one that is working. */
async function sweep(maxIdleMs = cfg.IDLE_MINUTES * 60000) {
  for (const [orgId, t] of [...tenants]) {
    if (t.starting || Date.now() - t.lastUsed < maxIdleMs) continue;
    if (await isBusy(t)) { t.lastUsed = Date.now() - maxIdleMs + 5 * 60000; continue; } // look again in 5 minutes
    stop(orgId);
  }
}
/** Frees one slot by stopping the least recently used process that is not working. */
async function makeRoom() {
  const idle = [...tenants].filter(([, t]) => !t.starting).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [orgId, t] of idle) if (!(await isBusy(t))) { stop(orgId); await sleep(300); return; }
}

function startSweeper() { if (!timer) { timer = setInterval(() => sweep().catch(() => {}), 60000); timer.unref(); } }
function stopAll() { clearInterval(timer); timer = null; for (const id of [...tenants.keys()]) stop(id); }

/** Resolves when the process has really exited; after graceMs it is killed (SIGKILL) and given one more second. */
function waitExit(proc, graceMs = 4000) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t1); clearTimeout(t2); resolve(); };
    proc.once('exit', done);
    const t1 = setTimeout(() => { if (process.platform === 'win32') { try { proc.kill('SIGKILL'); } catch (_) { /* gone */ } } else killGroup(proc, 'SIGKILL'); }, graceMs);
    const t2 = setTimeout(done, graceMs + 1000);
  });
}

async function remove(orgId) {
  const t = tenants.get(orgId);
  stop(orgId);
  // Wait for the real exit, not a fixed pause: a process still shutting down under load could write a file after the
  // folder was removed and bring the customer's data folder back.
  await waitExit(t && t.proc);
  fs.rmSync(orgDir(orgId), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

/** The workspace that owns a gateway token (internal calls from workspace processes). */
const orgByToken = (token) => { if (!token) return null; for (const [id, t] of tenants) if (t.token === token) return id; return null; };

module.exports = { isolated, uidFor, orgByToken, setSlotUrl, dirSize, ensure, init, keyFor, orgDir, remove, running: () => tenants.size, startSweeper, stop, stopAll, sweep, tenants, touch };
