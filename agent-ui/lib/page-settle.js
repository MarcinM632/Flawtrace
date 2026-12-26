// Waits until a page has finished its work. Playwright's 'networkidle' is a state of a document: once reached it answers
// at once, so after a route change or a form sent by the page itself (a single-page app) it waits for nothing and the
// page would be read before the answer of the server is shown. This counts the open requests of the page instead.
const pages = new WeakMap();
const LONG = /^(websocket|eventsource)$/;
// A live connection kept up by asking again and again (Socket.IO, SockJS, SignalR without a WebSocket): it never ends,
// so it is not the page loading. The same for the script of a shared worker: the browser never says that it has come.
const LIVE = /\/(socket\.io|engine\.io|sockjs(-node)?|signalr|_blazor)(\/|\?|$)|[?&]transport=(polling|longpolling)\b|shared-?worker[^/]*\.m?js/i;

/** Starts counting the requests of a page. Call it when the page is created; settled() does it at the latest. */
function watch(page) {
  let s = pages.get(page);
  if (s) return s;
  s = { open: new Set(), last: 0, live: false };
  pages.set(page, s);
  page.on('request', (r) => {
    if (LONG.test(r.resourceType()) || LIVE.test(r.url())) { s.live = true; return; }
    // A new document: what the last one left open is gone with it, and the browser does not always say so.
    try { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) { s.open.clear(); s.live = false; } } catch (_) { /* a page that is only now opening */ }
    s.open.add(r); s.last = Date.now();
  });
  const done = (r) => { if (s.open.delete(r)) s.last = Date.now(); };
  // The page got the answer and does not read it (a save that only looks at the status): the browser never says that this
  // request has finished. A small answer that has come is over soon after its headers.
  page.on('response', (res) => {
    const r = res.request(), n = Number(res.headers()['content-length']);
    if (s.open.has(r) && /^(xhr|fetch)$/.test(r.resourceType()) && n >= 0 && n < 100000) setTimeout(() => done(r), 400).unref();
  });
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
  // The browser counts a live connection too and would never call such a page idle: there the own count decides alone.
  let idle = false;
  page.waitForLoadState('networkidle', { timeout: ms }).catch(() => {}).then(() => { idle = true; });
  while (!page.isClosed()) {
    const now = Date.now();
    if ((idle || s.live) && !s.open.size && now - Math.max(s.last, start) >= (idle ? quiet : Math.max(quiet, 500))) return true;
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

/** Is there something on the page to use, and no sign that it is still loading? */
const shown = (page) => page.evaluate(LOOK).catch(() => false);

module.exports = { LIVE, drawn, settled, shown, watch };
