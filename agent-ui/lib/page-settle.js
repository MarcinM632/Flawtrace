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
  page.on('request', (r) => { if (LONG.test(r.resourceType())) return; s.open.add(r); s.last = Date.now(); });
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

module.exports = { settled, watch };
