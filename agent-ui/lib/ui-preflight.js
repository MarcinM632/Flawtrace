// @ts-check
// UI Tests pre-flight: what the app does in a plain browser, without a model, before the agent starts.
// 1. Sign in (when a login is given): the session goes into the agent's browser (Playwright MCP --storage-state), so the
//    agent does not spend its actions and minutes typing the login on every run. A scenario about the login itself
//    (start page /login or /register, or a short goal about signing in) starts signed out, as before.
// 2. A site map: pages, their headings and forms and the link that leads there, read by lib/explorer.js in its safe mode
//    (no writes). It is kept per site and user for a day, so the crawl runs once and later runs start knowing the site.
// Both are best effort: when the sign-in or the crawl fails, the agent works as it did without them.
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
    at: Date.now(), origin: map.origin, signedIn: !!(map.login && map.login.ok),
    pages: (map.pages || []).filter((p) => !p.error && (!p.status || p.status < 400)).map((p) => ({
      url: p.url, route: p.route, title: p.title || '',
      headings: (p.headings || []).filter((h) => h.level <= 2).map((h) => h.text).filter(Boolean).slice(0, 3),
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
    const res = tech.build({ forms: forms.map((f) => ({ name: slug(f.name), html: f.html })) });
    if (!res.items.length) return '';
    const lines = tech.render(res).split('\n').filter((l) => l.startsWith('- ') || l.startsWith('### '));
    const where = forms.map((f) => `form ${slug(f.name)} on ${f.page || '?'}`).join(', ');
    return `(${where})\n` + lines.slice(0, maxLines).join('\n') + (lines.length > maxLines ? `\n… (${lines.length - maxLines} more)` : '');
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
 * @returns {Promise<{ storageFile: string, signedIn: boolean, map: string, notes: string[] }>}
 *   storageFile: the session for the agent's browser ('' when none); it holds cookies, so the caller deletes it after the run.
 */
async function preflight({ url, credentials = null, goal = '', workDir, cacheDir, explore = null, now = Date.now(), map: wantMap = true }) {
  const out = { storageFile: '', signedIn: false, map: '', forms: '', notes: [] };
  const origin = new URL(url).origin;
  const login = credentials && credentials.username && credentials.password ? credentials : null;
  const signIn = !!login && !aboutLogin(goal, url);
  if (login && !signIn) out.notes.push('The scenario is about signing in, so the browser starts signed out.');
  const key = mapKey(origin, signIn ? login.username : '');
  const cached = wantMap ? readCache(cacheDir, key, now) : null;
  const needMap = wantMap && !cached;
  if (!signIn && !needMap) { out.map = mapText(cached); out.forms = formsText(cached); if (cached) out.notes.push(`Site map from an earlier run (${cached.pages.length} pages).`); return out; }
  const run = explore || require('./explorer').explore;
  let result;
  try {
    result = await run({
      url, login: signIn ? { username: login.username, password: login.password } : null, allowWrites: false,
      maxPages: needMap ? MAP_PAGES : 0, maxClicksPerPage: 4, timeoutMs: MAP_TIMEOUT_MS,
    });
  } catch (e) {
    out.notes.push('Pre-flight browser failed (' + String(e && e.message || e).split('\n')[0].slice(0, 160) + '); the agent starts without it.');
    out.map = mapText(cached); out.forms = formsText(cached);
    return out;
  }
  if (signIn) {
    if (result.login && result.login.ok && result.storageState) {
      out.storageFile = path.join(workDir, 'ui-session.json');
      fs.writeFileSync(out.storageFile, JSON.stringify(result.storageState), { mode: 0o600 });
      out.signedIn = true;
      out.notes.push(`Signed in as ${login.username} before the run; the agent's browser starts with that session.`);
    } else out.notes.push(`Sign-in before the run did not work${(result.notes || []).length ? ' (' + result.notes[result.notes.length - 1] + ')' : ''}; the agent signs in itself.`);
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

module.exports = { aboutLogin, compact, formsText, mapKey, mapText, preflight, MAP_TTL_MS };
