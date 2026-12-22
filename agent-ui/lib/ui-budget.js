// The browser budget of one UI Tests run. Actions (click, type, navigate) and reads (snapshot, network, console, wait)
// are counted apart. A used-up budget refuses the call and tells the agent to write its report, so the work already
// done is kept and the run ends normally, with its real cost. Used by mcp/ui-budget-proxy.js.
const READ = /^(browser_)?(snapshot|wait_for|take_screenshot|console_messages|network_requests?|find|verify_\w+|generate_locator)$/;
const LAST_READS = 5; // reads still allowed after the last action, to see what it did

const MAX_REPEAT = 5;
/** A screenshot saved as evidence of a FAIL (fail-<n>.jpeg): the proxy keeps the image from the model, so it costs no
 *  tokens and does not use the screenshots for looks; it has its own cap. failShot(input) is its file name, or ''. */
const MAX_FAIL_SHOTS = 10;
const failShot = (input) => { const m = String((input && input.filename) || '').split(/[\\/]/).pop().match(/^fail-(\d{1,3})\.(jpe?g|png)$/i); return m ? `fail-${Number(m[1])}.jpeg` : ''; };
const MAX_SHOTS = 6; // screenshots in one run: each one is an image the model reads, so they are for looks and evidence only // the same action this many times in a row is allowed (a quantity of 5); the next one is refused

const WRAP_UP = 'Do not call the browser again. Write the report now from what you really did and saw: every performed step and check as PASS or FAIL, '
  + 'and every planned check you did not perform under "## Not checked" (not as PASS or FAIL). STATUS is FAILED when something failed, otherwise BLOCKED.';

const { sameSite, strayed } = require('./ui-site');
const LEAVES = /^browser_(navigate|navigate_back|tabs)$/; // the ways back from another site
/** Origin of another site this call would open, or ''. */
const offSite = (input, origin) => {
  if (!origin || !input || !input.url) return '';
  // The site is the whole domain (lib/ui-site.js): example.com, www.example.com and app.example.com are one.
  try { const u = new URL(input.url); return u.origin === origin || sameSite(u.href, origin) ? '' : u.origin; } catch (_) { return ''; }
};

function budget({ actions, reads, exhausted = '', origin = '', shots = MAX_SHOTS }) {
  let last = '', repeat = 0, nShots = 0, nFail = 0;
  let a = 0, r = 0, lastReads = LAST_READS, why = exhausted;
  const refuse = () => ({ ok: false, kind: 'budget', reason: why, text: `${why} ${WRAP_UP}` });
  return {
    /** Another user acts (lib/ui-users.js): the same action in that browser is not a repetition. */
    switched() { last = ''; repeat = 0; },
    /** Counts one call. { ok, note } or { ok: false, text }, with a reason only when the whole budget is used up:
     *  a repeated or off-site call is refused alone and the run goes on. A refused call still costs one action.
     *  page: the address the browser is on. On another site that is no sign-in page nothing is clicked or typed. */
    take(tool, input, page = '') {
      if (READ.test(tool)) {
        const fail = /take_screenshot$/.test(tool) ? failShot(input) : '';
        if (fail && !why && ++nFail > MAX_FAIL_SHOTS) return { ok: false, kind: 'shots', text: `[app] Refused, NOT performed: the ${MAX_FAIL_SHOTS} failure screenshots of this run are used. Describe the failure in text and go on.` };
        // A failure screenshot is free: it uses neither the page reads nor the reads left after the last action.
        if (fail) return why ? refuse() : { ok: true, note: '' };
        if (/take_screenshot$/.test(tool) && !why && ++nShots > shots) return { ok: false, kind: 'shots', text: `[app] Refused, NOT performed: the ${shots} screenshots of this run are used. Use browser_snapshot (with boxes: true for positions and sizes) and go on.` };
        if (why || r >= reads) { why = why || `The browser budget is used up (${reads} page reads).`; return refuse(); }
        if (a >= actions && lastReads-- <= 0) { why = `The browser budget is used up (${actions} actions).`; return refuse(); }
        last = ''; repeat = 0; // the agent looked at the page, so going on is a decision and not a blind loop
        r++; return { ok: true, note: '' };
      }
      if (tool === 'browser_close') return { ok: true, note: '' };
      if (!why && a >= actions) why = `The browser budget is used up (${actions} actions).`;
      if (why) return refuse();
      a++;
      const site = offSite(input, origin);
      if (site) return { ok: false, kind: 'offsite', text: `[app] Refused, NOT performed: ${site} is outside the page under test. Stay on ${origin} and go on with the other checks.` };
      const other = LEAVES.test(tool) ? '' : strayed(page, origin);
      if (other) return { ok: false, kind: 'offsite', text: `[app] Refused, NOT performed: the browser is on ${other}, which is not the site under test. Go back with browser_navigate_back or open an address of ${origin}.` };
      const key = tool + JSON.stringify(input || {});
      repeat = key === last ? repeat + 1 : 1; last = key;
      if (repeat > MAX_REPEAT) return { ok: false, kind: 'repeat', text: `[app] Refused, NOT performed: the same action (${tool}) was already done ${MAX_REPEAT} times in a row. Take a snapshot to see what the page really did. If it did not react, report that; do not count this refusal as a FAIL.` };
      const left = actions - a;
      return { ok: true, note: left <= 15 && left % 5 === 0 ? `[app] ${left} browser action(s) left in this run. Do the most important remaining checks first; list the others under "## Not checked".` : '' };
    },
  };
}

module.exports = { MAX_REPEAT, MAX_SHOTS, MAX_FAIL_SHOTS, failShot, READ, offSite, WRAP_UP, budget };
