// Waits until a page has finished its work. Playwright's 'networkidle' is a state of a document: once reached it answers
// at once, so after a route change or a form sent by the page itself (a single-page app) it waits for nothing and the
// page would be read before the answer of the server is shown. This counts the open requests of the page instead.
const pages = new WeakMap();
const LONG = /^(websocket|eventsource)$/;

/** Starts counting the requests of a page. Call it when the page is created; settled() does it at the latest. */
function watch(page) {
  let s = pages.get(page);
  if (s) return s;
  s = { open: new Set(), last: 0 };
  pages.set(page, s);
  page.on('request', (r) => {
    if (LONG.test(r.resourceType())) return;
    // A new document: what the last one left open is gone with it, and the browser does not always say so.
    try { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) s.open.clear(); } catch (_) { /* a page that is only now opening */ }
    s.open.add(r); s.last = Date.now();
  });
  const done = (r) => { if (s.open.delete(r)) s.last = Date.now(); };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return s;
}

/**
 * Resolves true when no request was open for `quiet` ms, false after `ms`. A request still open at the time limit
 * (long polling) is not waited for again.
 */
async function settled(page, ms = 5000, quiet = 300) {
  const s = watch(page);
  const start = Date.now(), end = start + ms;
  await page.waitForLoadState('networkidle', { timeout: ms }).catch(() => {});
  while (!page.isClosed()) {
    const now = Date.now();
    if (!s.open.size && now - Math.max(s.last, start) >= quiet) return true;
    if (now >= end) { s.open.clear(); return false; }
    await new Promise((r) => { setTimeout(r, 50); });
  }
  return false;
}

const LOOK = () => {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }, d = document;
  if (!d.scripts.length || !/html/.test(d.contentType)) return true;
  if ([...d.querySelectorAll('[aria-busy=true], .spinner, .loader, .loading, [class*=skeleton i]')].some(vis)) return false;
  return [...d.querySelectorAll('a[href], button, input, select, textarea, canvas, video, iframe, table')].some(vis) || (d.body ? d.body.innerText : '').trim().length > 200;
};
/**
 * A page that is drawn by its scripts can be quiet and still empty: it starts after a timer, or shows "Loading" first.
 * Waits until there is something to use on it, at most `ms`. A page without scripts, or with content, is not waited for.
 */
async function drawn(page, ms = 4000) {
  for (const end = Date.now() + ms; !page.isClosed(); await new Promise((r) => { setTimeout(r, 150); })) {
    if (await page.evaluate(LOOK).catch(() => false)) return settled(page, Math.max(500, end - Date.now()));
    if (Date.now() >= end) return false;
  }
  return false;
}

module.exports = { drawn, settled, watch };
