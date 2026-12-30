// UI Tests pre-flight: what the app does in a plain browser, without a model, before the agent starts.
// 1. Sign in (when a login is given): the session goes into the agent's browser (Playwright MCP --storage-state), so the
//    agent does not spend its actions and minutes typing the login on every run. A scenario about the login itself
//    (start page /login or /register, or a short goal about signing in) starts signed out, as before.
// 2. A site map: pages, their headings and forms and the link that leads there, read by lib/explorer.js in its safe mode
//    (no writes). It is kept per site and user for a day, so the crawl runs once and later runs start knowing the site.
// 3. The way in (lib/ui-access.js, `access`): a session made by hand or the access headers of the site. When the site
//    answers with a bot check, `wall` says so and the caller ends the run before the agent starts.
// The first two are best effort: when the sign-in or the crawl fails, the agent works as it did without them.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAP_TTL_MS = Number(process.env.QA_UI_MAP_TTL_MIN || 24 * 60) * 60000;
const MAP_PAGES = Number(process.env.QA_UI_MAP_PAGES) || 15;
const MAP_TIMEOUT_MS = 60000;
const MAX_LINES = 30;

/** Is the scenario about signing in itself? Then the browser starts signed out. "Log in as anna" is a precondition, not the subject. */
function aboutLogin(goal, url) {
  try { if (/(log-?in|sign-?in|sign-?up|register|registration|auth|password|zaloguj|rejestr)/i.test(new URL(url).pathname + new URL(url).hash)) return true; } catch (_) { /* bad url: decided by the goal */ }
  const g = String(goal || '');
  if (g.length > 600) return false; // a long design (Full test) starts on a page of its own; its login checks sign out through the page
  const subject = g.replace(/\b(log(ged)?[ -]?in|sign(ed)?[ -]?in|zaloguj( się)?|zalogowan\w*)\s+(as|jako)\s+\S+/gi, '').replace(/\bas an? (signed[ -]in|logged[ -]in) user\b/gi, '');
  return /\b(log[ -]?in|login|sign[ -]?in|sign[ -]?up|register|registration|password|log[ -]?out|sign[ -]?out|lockout|logowan\w*|zaloguj\w*|rejestr\w*|has[lł]\w*|wyloguj\w*)\b/i.test(subject);
}

const mapKey = (origin, user) => crypto.createHash('sha256').update(origin + '\n' + (user || '')).digest('hex').slice(0, 24);

/** What the agent needs of the explorer's map: address, title, headings, forms, how a user gets there. No page text. */
function compact(map) {
  return {
    at: Date.now(), hosts: (map.external || []).slice(0, 60), origin: map.origin, signedIn: !!(map.login && map.login.ok),
    pages: (map.pages || []).filter((p) => !p.error && (!p.status || p.status < 400)).map((p) => ({
      url: p.url, route: p.route, title: p.title || '',
      headings: (p.headings || []).filter((h) => h.level <= 2 || h.window).map((h) => h.text).filter(Boolean).slice(0, 3),
      forms: p.forms || [],
      from: (p.reachedBy || [])[0] || null,
    })),
    // The forms as the browser rendered them (also those a single-page app builds in JS, and those behind the login):
    // their fields and constraints give the boundary values of lib/test-techniques.js. Only the form code, no page text.
    forms: [...(map.forms || []), ...(map.looseFields || [])].slice(0, 12).map((f) => ({ name: String(f.name || 'form').slice(0, 60), page: f.page || '', html: String(f.html || '').slice(0, 20000) })),
  };
}

/**
 * The equivalence partitions and boundary values of the forms of the map, as lines for the prompt ('' when none).
 * Same output as lib/uitest.formHints, which reads only the server HTML of the start page.
 */
function formsText(m, maxLines = 40) {
  const forms = (m && m.forms || []).filter((f) => f.html && /<\s*(input|select|textarea)\b/i.test(f.html));
  if (!forms.length) return '';
  try {
    const tech = require('./test-techniques');
    const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'form';
    const { lines, where } = tech.formLines(forms.map((f) => ({ name: slug(f.name), page: f.page, html: f.html })));
    if (!lines.length) return '';
    return `(${where.map((f) => `form ${f.name} on ${f.page || '?'}`).join(', ')})\n` + lines.slice(0, maxLines).join('\n') + (lines.length > maxLines ? `\n… (${lines.length - maxLines} more)` : '');
  } catch (_) { return ''; }
}

/** The map as a few lines for the prompt. */
function mapText(m) {
  if (!m || !m.pages || !m.pages.length) return '';
  const lines = m.pages.slice(0, MAX_LINES).map((p) => {
    const bits = [`- ${p.url}`];
    if (p.title) bits.push(`title "${p.title}"`);
    if (p.headings.length) bits.push('headings ' + p.headings.map((h) => `"${h}"`).join(', '));
    if (p.forms.length) bits.push(`${p.forms.length} form${p.forms.length > 1 ? 's' : ''}`);
    if (p.from) bits.push(`reached from ${p.from.page} by ${p.from.click ? 'button' : 'link'} "${p.from.text}"`);
    return bits.join(' · ');
  });
  return lines.join('\n') + (m.pages.length > MAX_LINES ? `\n… (${m.pages.length - MAX_LINES} more pages)` : '');
}

function readCache(dir, key, now) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, key + '.json'), 'utf8'));
    return m && now - m.at < MAP_TTL_MS ? m : null;
  } catch (_) { return null; }
}

/**
 * @returns {Promise<{ storageFile: string, signedIn: boolean, byHand: boolean, map: string, forms: string, notes: string[], wall: any, hosts: string[], why: string }>}
 *   why: what the page said when the sign-in did not work
 *   hosts: the other origins the site's pages asked for (the cloud allows those, checked to be public)
 *   storageFile: the session for the agent's browser ('' when none); it holds cookies, so the caller deletes it after the run.
 */
async function preflight({ url, credentials = null, goal = '', workDir, cacheDir, explore = null, now = Date.now(), map: wantMap = true, access = null, file = 'ui-session.json', time = null }) {
  /** @type {any} */
  const out = { storageFile: '', signedIn: false, byHand: false, map: '', forms: '', notes: [], wall: null, hosts: [], why: '' };
  const keep = (state) => { out.storageFile = path.join(workDir, file); fs.writeFileSync(out.storageFile, JSON.stringify(state), { mode: 0o600 }); };
  const session = (access && access.storageState) || null;
  if (session) keep(session); // also when the pre-flight browser fails below
  out.signedIn = out.byHand = !!(access && access.signedIn);
  const origin = new URL(url).origin;
  const login = credentials && credentials.username && credentials.password ? credentials : null;
  const signIn = !!login && !out.byHand && !aboutLogin(goal, url);
  if (login && !signIn && !out.byHand) out.notes.push('The scenario is about signing in, so the browser starts signed out.');
  const key = mapKey(origin, signIn ? login.username : out.byHand ? '(by hand)' : '');
  const cached = wantMap ? readCache(cacheDir, key, now) : null;
  const needMap = wantMap && !cached;
  const run = explore || require('./explorer').explore;
  let result;
  try {
    result = await run({
      url, login: signIn ? { username: login.username, password: login.password } : null, allowWrites: false,
      maxPages: needMap ? MAP_PAGES : 0, maxClicksPerPage: 4, timeoutMs: MAP_TIMEOUT_MS,
      site: { headers: (access && access.headers) || {}, endpoint: (access && access.endpoint) || '', storageState: session, time },
    });
  } catch (e) {
    out.notes.push('Pre-flight browser failed (' + String(e && e.message || e).split('\n')[0].slice(0, 160) + '); the agent starts without it.');
    out.map = mapText(cached); out.forms = formsText(cached);
    return out;
  }
  if (result.wall) { out.wall = result.wall; return out; }
  out.hosts = [...new Set([...((cached && cached.hosts) || []), ...(result.external || [])])];
  for (const n of (result.notes || []).filter((x) => / answers from |did not open|sign-in worked after a wait/.test(x))) out.notes.push(n);
  if (!signIn && !out.signedIn && result.signInPage) out.notes.push(`The page asks for a sign-in${result.signInPage === origin ? '' : ' at ' + result.signInPage}.`);
  if (signIn) {
    if (result.login && result.login.ok && result.storageState) {
      keep(result.storageState);
      out.signedIn = true;
      out.notes.push(`Signed in as ${login.username} before the run; the agent's browser starts with that session.`);
    } else {
      const why = (result.notes || []).filter((n) => /sign-in|redirected outside/i.test(n)).pop() || '';
      out.why = why.replace(/:? *the map shows what an anonymous user sees\.?$/, '').replace(/\.$/, '');
      out.notes.push(`Sign-in before the run did not work${why ? ' (' + why + ')' : ''}; ${result.login && result.login.code ? 'sign in by hand under Site access to test behind it.' : 'the agent signs in itself.'}`);
    }
  }
  if (needMap) {
    const m = compact(result);
    if (m.pages.length) {
      try { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(path.join(cacheDir, key + '.json'), JSON.stringify(m)); } catch (_) { /* used for this run only */ }
      out.notes.push(`Site map read: ${m.pages.length} page(s).`);
    }
    out.map = mapText(m); out.forms = formsText(m);
  } else {
    out.map = mapText(cached); out.forms = formsText(cached);
    if (cached) out.notes.push(`Site map from an earlier run (${cached.pages.length} pages).`);
  }
  return out;
}

/** The site access without the sign-in made by hand: that one is the first user's. */
const accessOfOthers = (access) => (access ? { ...access, storageState: access.storageState ? require('./bot-wall').checkOnly(access.storageState) : null, signedIn: false } : null);

/**
 * The other users of a scenario with several (lib/ui-users.js): each is signed in, in a browser of its own, before the
 * run. The map is the first user's. Returns [{ label, storageFile, signedIn, why, notes }], in order.
 * The cookies of a passed bot check are the browser's, so they are kept; the session made by hand is the first user's.
 */
async function preflightOthers({ url, credentials, goal = '', workDir, access = null, explore = null, signIn = true, time = null }) {
  const others = require('./ui-users').list(credentials).slice(1);
  const own = accessOfOthers(access), check = own && own.storageState;
  return Promise.all(others.map(async (u) => {
    const file = `ui-session-${u.n}.json`;
    if (signIn && u.username && !aboutLogin(goal, url)) {
      const p = await preflight({ url, credentials: { username: u.username, password: u.password }, goal, workDir, cacheDir: '', explore, map: false, access: own, file, time })
        .catch((e) => ({ storageFile: '', signedIn: false, why: '', notes: ['Pre-flight failed: ' + String(e && e.message || e).slice(0, 160)] }));
      return { label: u.label, storageFile: p.storageFile, signedIn: p.signedIn, why: p.why, notes: p.notes.map((n) => `${u.label}: ${n}`) };
    }
    let storageFile = '';
    if (check) { storageFile = path.join(workDir, file); fs.writeFileSync(storageFile, JSON.stringify(check), { mode: 0o600 }); }
    return { label: u.label, storageFile, signedIn: false, why: '', notes: [] };
  }));
}

/**
 * The session of a sign-in made earlier, for the next browser. It may be over by now: it timed out, or the browser before
 * used it up (an application that gives a new refresh token for each old one takes the old one only once). So it is opened
 * once, and is kept as it is after that; when the page looks as it does to a stranger, or refuses a call with 401, the
 * user signs in again. The file stays in its place. Returns 'kept', 'renewed', or 'ended' when no new sign-in was possible.
 */
async function renew({ url, username, password, storageFile, access = null, time = null, explore = null }) {
  const pw = require('./pentest-browser').loadPlaywright();
  if (!pw) return 'kept';
  const { sameSite } = require('./ui-site'), context = require('./ui-context');
  const { browser, page } = await context.open({ url, access, pw, storageFile, time });
  const look = async (p) => { await p.goto(url, { timeout: 20000 }); await require('./page-settle').settled(p, 4000); return (await p.locator('body').innerText()).replace(/\s+/g, ' ').trim(); };
  try {
    let refused = false;
    page.on('response', (r) => { if (r.status() === 401 && sameSite(r.url(), url)) refused = true; });
    const [mine, stranger] = await Promise.all([look(page), context.session({ browser, url, access: accessOfOthers(access), pw, time }).then((s) => look(s.page)).catch(() => null)]);
    if (!refused && mine !== stranger) { await require('./ui-session').save(storageFile, page, url); return 'kept'; }
  } finally { await browser.close().catch(() => {}); }
  const p = await preflight({ url, credentials: { username, password }, workDir: path.dirname(storageFile), file: path.basename(storageFile), cacheDir: '', map: false, access, time, explore });
  return p.signedIn ? 'renewed' : 'ended';
}

/**
 * renew() for each user the app signed in before the run: storageFile is the one user's, users those of a run with several.
 * Returns the labels of those who had to sign in again. A session that cannot be looked at stays as it is.
 */
async function renewAll({ url, credentials, storageFile = '', users = [], signedIn = false, byHand = false, access = null, time = null, explore = null }) {
  const usersLib = require('./ui-users'), again = [];
  const list = users.length ? usersLib.list(credentials).map((c) => ({ ...users.find((u) => usersLib.same(u.label, c.label)), ...c })) : credentials ? [{ ...credentials, label: credentials.username, storageFile, signedIn }] : [];
  await Promise.all(list.map(async (u, i) => {
    if (!u.signedIn || !u.storageFile || !u.username || !u.password || (!i && byHand)) return;
    const how = await renew({ url, username: u.username, password: u.password, storageFile: u.storageFile, access: i ? accessOfOthers(access) : access, time, explore }).catch(() => 'kept');
    if (how === 'renewed') again.push(u.label);
  }));
  return again;
}

module.exports = { aboutLogin, compact, formsText, mapKey, mapText, preflight, preflightOthers, renewAll, MAP_TTL_MS };
