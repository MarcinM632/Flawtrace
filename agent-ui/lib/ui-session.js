// The part of a sign-in that Playwright's storage state leaves out: sessionStorage. Many single-page apps keep the token
// there (Microsoft's sign-in library does by default), so without it the agent would start signed out.
// It travels in the same private file or object as the rest of the state, as state.sessionStorage:
// [{ origin, items: [{ name, value }] }], and is written into the tab once, before the first page. Nothing puts it back
// later: after a sign-out the user stays signed out.
const fs = require('fs');
const { sameSite } = require('./ui-site');

const MAX_CHARS = 2e6;
const BLANK = '/__flawtrace_session';

/** The sessionStorage of the pages, one entry per origin; only origins of the site under test. */
async function read(pages, url) {
  const out = [];
  for (const page of pages) {
    if (!/^https?:/.test(page.url()) || !sameSite(page.url(), url)) continue;
    const got = await page.evaluate(() => ({ origin: location.origin, items: Object.keys(sessionStorage).map((name) => ({ name, value: String(sessionStorage.getItem(name)) })) })).catch(() => null);
    if (!got || !got.items.length || out.some((o) => o.origin === got.origin)) continue;
    if (got.items.reduce((n, i) => n + i.name.length + i.value.length, 0) <= MAX_CHARS) out.push(got);
  }
  return out;
}

/** The state with the sessionStorage added; without any it stays as it is. */
const withSession = (state, list) => (state && list && list.length ? { ...state, sessionStorage: list } : state);
const listOf = (state) => (state && Array.isArray(state.sessionStorage) ? state.sessionStorage.filter((o) => o && /^https?:\/\//.test(o.origin) && Array.isArray(o.items) && o.items.length) : []);

/** Writes the sessionStorage of a state into a new tab. The site is not asked: an empty page is served in its place. */
async function seed(page, state) {
  for (const { origin, items } of listOf(state)) {
    const at = origin + BLANK;
    const blank = (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title></title>' });
    await page.route(at, blank);
    try {
      await page.goto(at, { waitUntil: 'commit', timeout: 10000 });
      await page.evaluate((list) => { for (const i of list) sessionStorage.setItem(i.name, i.value); }, items);
    } catch (_) { /* the run starts as it did without this: the agent signs in itself */ } finally { await page.unroute(at, blank).catch(() => {}); }
  }
  if (listOf(state).length) await page.goto('about:blank').catch(() => {});
}

/** Writes the session of a page into its file, as it is now, for the next browser. */
async function save(file, page, url) {
  fs.writeFileSync(file, JSON.stringify(withSession(await page.context().storageState({ indexedDB: true }), await read([page], url))), { mode: 0o600 });
}

/** The state in a session file, or null. */
function load(file) { try { return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch (_) { return null; } }
/** The session file a Playwright MCP server was started with. */
const fileOf = (argv) => { const i = argv.indexOf('--storage-state'); return i < 0 ? '' : argv[i + 1] || ''; };

module.exports = { fileOf, listOf, load, read, save, seed, withSession };
