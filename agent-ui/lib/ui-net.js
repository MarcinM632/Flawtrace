// The network rules of a test browser, on the browser protocol (CDP Fetch), one page at a time. Playwright's own routing
// is not enough here: it is not called for the hops of a redirect, and a header it adds goes along with a redirect to
// another site. The protocol pauses every hop and a header belongs to that one request.
//   headers  the access headers of the site (lib/ui-access.js) go only to the site itself, never over plain http when the
//            page under test is https
//   tab      a page of the site may not send the tab to another site by a link or a script; a redirect may (sign-in on
//            another domain), and so may the pages it leads to, until the tab is back on the site
//   hosted   every address is checked to be public, also the hops of a redirect
// policy: { url, headers: { name: value }, hosted }
const { sameSite } = require('./ui-site');

/** Applies the rules to a page, before its first navigation. */
async function attach(page, policy) {
  const { url, headers = {}, hosted = false } = policy;
  const own = Object.entries(headers);
  const https = new URL(url).protocol === 'https:';
  const cdp = await page.context().newCDPSession(page);
  const tree = await cdp.send('Page.getFrameTree').catch(() => null);
  const main = tree && tree.frameTree.frame.id;
  const send = (m, p) => cdp.send(m, p).catch(() => {}); // the page can close while a request is paused
  cdp.on('Fetch.requestPaused', async (e) => {
    const to = e.request.url;
    const web = /^https?:/i.test(to);
    const inSite = web && sameSite(to, url);
    if (web && e.resourceType === 'Document' && e.frameId === main && !inSite && !e.redirectedRequestId) {
      const from = page.url();
      if (sameSite(from, url)) return send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'Aborted' }); // the tab stays where it is
    }
    if (web && hosted) { try { await require('./net-guard').assertPublicUrl(to); } catch (_) { return send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }); } }
    if (!own.length || !inSite || (https && !/^https:/i.test(to))) return send('Fetch.continueRequest', { requestId: e.requestId });
    const names = new Set(own.map(([k]) => k.toLowerCase()));
    return send('Fetch.continueRequest', { requestId: e.requestId, headers: [...Object.entries(e.request.headers).filter(([k]) => !names.has(k.toLowerCase())), ...own].map(([name, value]) => ({ name, value: String(value) })) });
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
}

/** A page of a context with the rules on, for it and for every tab it opens. policy.state: the saved session, for its sessionStorage. */
async function newPage(ctx, policy) {
  const page = await ctx.newPage();
  await require('./ui-session').seed(page, policy.state);
  await attach(page, policy);
  ctx.on('page', (p) => { attach(p, policy).catch(() => {}); });
  return page;
}

/** The --init-page file of the Playwright MCP server: the same rules in the agent's browser. The policy is a separate
 *  file of the run (it can hold access headers), removed when the run ends. */
function initPageCode(policyFile) {
  return `const fs = require('fs');\nmodule.exports = { default: async ({ page }) => { const p = JSON.parse(fs.readFileSync(${JSON.stringify(policyFile)}, 'utf8')); const s = require(${JSON.stringify(require.resolve('./ui-session'))}); await s.seed(page, s.load(s.fileOf(process.argv))); await require(${JSON.stringify(__filename)}).attach(page, p); } };\n`;
}

module.exports = { attach, initPageCode, newPage };
