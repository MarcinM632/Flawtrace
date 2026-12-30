// How UI Tests get into a site that does not let a test browser in: a bot check (Cloudflare and others), a sign-in on
// another domain, a one-time code. Two ways, kept per site (lib/ui-site.js), and neither pretends to be a person:
//   by hand   a person opens the site in a browser window of this app (lib/site-browser.js), passes the check and signs
//             in; runs then start from that session, in the same browser. Local install only.
//   headers   the owner of the site lets the test browser in: a Cloudflare Access service token, or a header that a
//             firewall rule skips. Sent only to the site itself (lib/ui-net.js). Also in the cloud.
// Store: <data>/ui-access.json, 0600; header values and the saved session are encrypted when QA_MASTER_KEY is set.
const fs = require('fs');
const path = require('path');
const { sameSite, siteOf, looksLikeSignIn } = require('./ui-site');
const wall = require('./bot-wall');
const secrets = require('./secrets');
const session = require('./ui-session');

const MAX_HEADERS = 4;
const WAIT_MS = Number(process.env.QA_UI_ACCESS_WAIT_S || 180) * 1000;
// Headers the browser sets itself, or that would change what the request is.
const FORBIDDEN = /^(host|cookie|content-.*|connection|transfer-encoding|upgrade|origin|referer|user-agent|te|trailer|expect|sec-.*|proxy-.*|accept-.*|:.*)$/i;

const fail = (code, text) => Object.assign(new Error(text), { code });
const fileOf = (dataDir) => path.join(dataDir, 'ui-access.json');
const stateFile = (dataDir, site) => path.join(dataDir, 'ui-profiles', site.replace(/[^a-z0-9.-]/gi, '_') + '.session.json');
function readAll(dataDir) { try { const j = JSON.parse(fs.readFileSync(fileOf(dataDir), 'utf8')); return j && j.sites ? j : { sites: {} }; } catch (_) { return { sites: {} }; } }
function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function update(dataDir, site, patch) {
  const all = readAll(dataDir);
  const rec = { ...(all.sites[site] || {}), ...patch };
  if (!rec.byHand && !(rec.headers || []).length) delete all.sites[site]; else all.sites[site] = rec;
  writePrivate(fileOf(dataDir), JSON.stringify(all, null, 1));
}

function siteFor(url) {
  const site = siteOf(url);
  if (!site) throw fail(400, 'Enter the address of the page first, for example https://test.example.com.');
  return site;
}

/** Checks the headers typed in the form. A value left empty keeps the stored one of the same name. */
function cleanHeaders(list, old = []) {
  if (!Array.isArray(list)) throw fail(400, 'headers must be a list.');
  const out = [];
  for (const h of list) {
    const name = String((h && h.name) || '').trim(), value = String((h && h.value) || '').trim();
    if (!name && !value) continue;
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(name)) throw fail(400, `"${name.slice(0, 60)}" is not a header name.`);
    if (FORBIDDEN.test(name)) throw fail(400, `The header ${name} is set by the browser and cannot be used here.`);
    if (out.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw fail(400, `The header ${name} is listed twice.`);
    const kept = old.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!value && !kept) throw fail(400, `Enter the value of ${name}.`);
    if (/[^\x20-\x7e]/.test(value) || value.length > 4000) throw fail(400, `The value of ${name} has characters a header cannot carry.`);
    out.push({ name, value: value ? secrets.seal(value) : /** @type {any} */ (kept).value });
  }
  if (out.length > MAX_HEADERS) throw fail(400, `At most ${MAX_HEADERS} headers per site.`);
  return out;
}

/** What the form shows of a site. Never a value of a header or a cookie. */
function view(dataDir, url, { hosted = false } = {}) {
  const site = siteFor(url);
  const rec = readAll(dataDir).sites[site] || {};
  return {
    site, hosted, headers: (rec.headers || []).map((h) => ({ name: h.name, set: true })),
    byHand: rec.byHand ? { at: rec.byHand.at, signIn: !!rec.byHand.signIn } : null,
    window: hosted ? null : require('./site-browser').state(site),
  };
}
function setHeaders(dataDir, url, list) {
  const site = siteFor(url);
  const old = (readAll(dataDir).sites[site] || {}).headers || [];
  update(dataDir, site, { headers: cleanHeaders(list, old) });
}

/** Opens the window for the person. confirmed: the person said they may test this site. */
async function openWindow(dataDir, url, { confirmed = false } = {}) {
  const site = siteFor(url);
  if (!confirmed) throw fail(400, 'Confirm that you own this site or are allowed to test it.');
  await require('./site-browser').show({ dataDir, site, url, byPerson: true });
}

/** Does one of the site's tabs show a bot check (by its title)? null when no tab of the site is open. */
async function tabWall(site, url) {
  const own = (await require('./site-browser').tabs(site)).filter((t) => sameSite(t.url, url) || looksLikeSignIn(t.url));
  return own.length ? own.some((t) => wall.isWallTitle(t.title)) : null;
}

/** The state of the window's page and its session, read after the person is through. */
const readWindow = (site, url) => require('./site-browser').withContext(site, async (ctx) => {
  const page = ctx.pages().find((p) => sameSite(p.url(), url)) || ctx.pages().find((p) => looksLikeSignIn(p.url())) || null;
  const got = page ? await page.evaluate(wall.IN_PAGE).catch(() => ({})) : {};
  const form = page ? await page.locator('input[type=password]').locator('visible=true').count().catch(() => 0) > 0 : false;
  return {
    wall: page ? wall.detect({ ...got, status: 0 }) : null,
    signInPage: !!page && (form || !sameSite(page.url(), url)),
    state: session.withSession(await ctx.storageState({ indexedDB: true }), await session.read(ctx.pages(), url)),
  };
});

const cookieKey = (c) => `${c.name}\n${c.domain}\n${c.path}`;
/** Session cookies end with the window; the saved copy gives back those the reopened window no longer has. */
function mergeState(now, saved) {
  if (!saved) return now;
  const have = new Set(now.cookies.map(cookieKey));
  const t = Date.now() / 1000;
  const origins = new Set(now.origins.map((o) => o.origin));
  return session.withSession({ cookies: [...now.cookies, ...saved.cookies.filter((c) => !have.has(cookieKey(c)) && (c.expires === -1 || c.expires > t))], origins: [...now.origins, ...saved.origins.filter((o) => !origins.has(o.origin))] }, session.listOf(now).length ? session.listOf(now) : session.listOf(saved));
}
/** A reopened window has lost its sessionStorage: puts back the one saved with the sign-in and loads the page again. */
const restoreWindow = (site, url, saved) => require('./site-browser').withContext(site, async (ctx) => {
  const page = ctx.pages().find((p) => sameSite(p.url(), url));
  const at = page && session.listOf(saved).find((o) => o.origin === new URL(page.url()).origin);
  if (!at) return false;
  await page.evaluate((items) => { for (const i of items) if (sessionStorage.getItem(i.name) === null) sessionStorage.setItem(i.name, i.value); }, at.items);
  await page.goto(url, { waitUntil: 'load', timeout: 20000 });
  return true;
});
function readState(dataDir, site) { try { return JSON.parse(secrets.open(JSON.parse(fs.readFileSync(stateFile(dataDir, site), 'utf8')).state)); } catch (_) { return null; } }
const saveState = (dataDir, site, state) => writePrivate(stateFile(dataDir, site), JSON.stringify({ state: secrets.seal(JSON.stringify(state)) }));

/** The person is done: keeps the session and closes the window. */
async function saveWindow(dataDir, url) {
  const site = siteFor(url);
  if (await tabWall(site, url)) throw fail(409, 'The window still shows the bot check. Pass it there first.');
  const w = await readWindow(site, url).catch((e) => { throw fail(409, e.message); });
  if (w.wall) throw fail(409, 'The window still shows the bot check. Pass it there first.');
  saveState(dataDir, site, w.state);
  update(dataDir, site, { byHand: { at: Date.now(), signIn: !w.signInPage } });
  await require('./site-browser').done(site);
  return { signInPage: w.signInPage };
}
/** Forgets the sign-in by hand of a site: the session and the window's whole profile. */
async function forget(dataDir, url) {
  const site = siteFor(url);
  if (require('./site-browser').state(site).runs) throw fail(409, 'A run is using this browser. Wait until it ends.');
  await require('./site-browser').forget(dataDir, site);
  fs.rmSync(stateFile(dataDir, site), { force: true });
  update(dataDir, site, { byHand: null });
}

const headersOf = (rec) => Object.fromEntries((rec.headers || []).map((h) => [h.name, secrets.open(h.value)]).filter(([, v]) => v));

/**
 * How a run enters the site: { headers, endpoint, storageState, byHand, wall, notes }. For a site entered by hand the
 * window is opened, and when the check or the sign-in is back the run waits for the person.
 * signIn: the scenario starts signed in (false keeps only the cookies of the passed check).
 */
async function forRun({ dataDir, url, runId, hosted = false, signIn = true, status = (_t) => {}, cancelled = () => false, waitMs = WAIT_MS }) {
  const site = siteOf(url);
  const rec = readAll(dataDir).sites[site] || {};
  /** @type {any} */
  const out = { headers: headersOf(rec), endpoint: '', storageState: null, byHand: false, wall: null, notes: [] };
  if (Object.keys(out.headers).length) out.notes.push(`Access header(s) of ${site}: ${Object.keys(out.headers).join(', ')}.`);
  if (!rec.byHand || hosted) return out;
  const sb = require('./site-browser');
  out.endpoint = await sb.show({ dataDir, site, url });
  sb.acquire(site, runId);
  out.byHand = true;
  const end = Date.now() + waitMs;
  let told = false, restored = false;
  /** @type {any} */
  let w = null;
  for (;;) {
    if (cancelled()) return out;
    const t = await tabWall(site, url);
    w = null;
    if (t === false) {
      w = await readWindow(site, url).catch(() => null);
      if (w && !w.wall && !(signIn && rec.byHand.signIn && w.signInPage)) break;
      if (w && !w.wall && !restored) { restored = true; if (await restoreWindow(site, url, readState(dataDir, site)).catch(() => false)) continue; }
    } else if (t === null && sb.state(site).open && Date.now() < end) await sb.show({ dataDir, site, url });
    else if (!sb.state(site).open) { out.notes.push('The browser window was closed, so the run starts without the sign-in by hand.'); return { ...out, endpoint: '', byHand: false }; }
    if (Date.now() >= end) break;
    if (!told && (t || w)) { told = true; status(t || (w && w.wall) ? `The site asks to confirm that you are a person. Do it in the open browser window; the run waits up to ${Math.round(waitMs / 1000)} s.` : `The saved sign-in has ended. Sign in again in the open browser window; the run waits up to ${Math.round(waitMs / 1000)} s.`); }
    await new Promise((r) => setTimeout(r, t === false ? 3000 : 1000));
  }
  if (!w || w.wall) { out.wall = { by: (w && w.wall && w.wall.by) || '', status: 0 }; return out; }
  const state = mergeState(w.state, readState(dataDir, site));
  if (told) saveState(dataDir, site, w.state);
  out.storageState = signIn ? state : wall.checkOnly(state);
  out.signedIn = signIn && !!rec.byHand.signIn && !w.signInPage;
  out.notes.push(signIn ? `Uses the browser window of ${site}${out.signedIn ? ', signed in by hand' : ''}.` : `Uses the browser window of ${site}, signed out: the scenario is about signing in.`);
  return out;
}

const headersFor = (dataDir, url) => headersOf(readAll(dataDir).sites[siteOf(url)] || {});

/**
 * Replays recorded actions the way the run itself got in (the retest of a defect): through the site access, and signed
 * in before the first step when the run started signed in. Its steps then hold no sign-in of their own.
 * signedInUsers: in a run with several users (lib/ui-users.js), those the app had signed in.
 */
async function replay(o, { dataDir, hosted = false, signedIn = false, signedInUsers = [] }) {
  const { credentials, runId, ...rest } = o, time = o.time || null; // the clock, already at the time the run started at
  const usersLib = require('./ui-users');
  const names = [...new Set((o.navLines || []).map((l) => l.user).filter(Boolean))];
  const all = usersLib.list(credentials);
  const unknown = names.filter((n) => !all.some((u) => usersLib.same(u.label, n)));
  if (unknown.length) return { ran: 0, of: 0, texts: [], stop: `the run had several users (${names.join(', ')}), so the retest needs the login of each` };
  // Signed in before the replay: the users who act in it and whose run started signed in. The others start as the run did.
  const acts = (u) => names.some((n) => usersLib.same(n, u.label)) && signedInUsers.some((n) => usersLib.same(n, u.label));
  const others = all.length ? { ...credentials, others: credentials.others.map((u) => (acts(u) ? u : { ...u, username: '', password: '' })) } : null;
  const id = 'retest-' + runId, site = siteOf(o.url);
  const access = await forRun({ dataDir, url: o.url, runId: id, hosted, signIn: signedIn });
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ui-retest-'));
  try {
    if (access.wall) return { ran: 0, of: 0, texts: [], stop: wallText(access.wall, { site, hosted, byHand: access.byHand }) };
    const pre = require('./ui-preflight');
    let storageFile = '';
    const [p, rest2] = await Promise.all([signedIn || access.storageState ? pre.preflight({ url: o.url, credentials: signedIn ? credentials : null, workDir: dir, cacheDir: '', map: false, access, time }) : null,
      others ? pre.preflightOthers({ url: o.url, credentials: others, workDir: dir, access, time }) : []]);
    const out = rest2.find((u) => !u.signedIn && acts(u));
    if (p) {
      if (p.wall) return { ran: 0, of: 0, texts: [], stop: wallText(p.wall, { site, hosted }) };
      if (signedIn && !p.signedIn) return { ran: 0, of: 0, texts: [], stop: credentials && credentials.password ? `the sign-in before the replay did not work${p.why ? ` (${p.why})` : ''}` : 'the run started signed in, so the retest needs the user name and password' };
      storageFile = p.storageFile;
    }
    if (out) return { ran: 0, of: 0, texts: [], stop: `the sign-in of ${out.label} before the replay did not work${out.why ? ` (${out.why})` : ''}` };
    return await require('./ui-confirm').replay({ ...rest, storageFile, access, users: all.length ? [{ label: all[0].label, storageFile }, ...rest2] : [] });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); require('./site-browser').release(site, id); }
}

/** What a run that met the check says, with the next step. */
function wallText(w, { site, hosted = false, byHand = false }) {
  const who = `${site} shows a bot check${w && w.by ? ' (' + w.by + ')' : ''}${w && w.status ? ', HTTP ' + w.status : ''}, so the page itself was not reached and the agent did not start. This is the protection of the site, not a defect.`;
  return who + (byHand ? ' Nobody passed it in the browser window in time. Open Site access in UI Tests, pass the check there and run again.'
    : hosted ? ' If you run this site, let the test browser in with an access header (UI Tests, Site access), or test an environment without the protection.'
      : ' In UI Tests, open Site access: pass the check yourself in a browser window, or, if you run this site, add an access header.');
}

module.exports = { cleanHeaders, forRun, forget, headersFor, mergeState, openWindow, saveWindow, setHeaders, siteFor, replay, view, wallText };
