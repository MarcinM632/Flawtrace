// @ts-check
// The browser budget of one UI Tests run. Actions (click, type, navigate) and reads (snapshot, network, console, wait)
// are counted apart. A used-up budget refuses the call and tells the agent to write its report, so the work already
// done is kept and the run ends normally, with its real cost. Used by mcp/ui-budget-proxy.js.
const READ = /^(browser_)?(snapshot|wait_for|take_screenshot|console_messages|network_requests?|find|verify_\w+|generate_locator)$/;
const LAST_READS = 5; // reads still allowed after the last action, to see what it did

const MAX_REPEAT = 5;
const MAX_SHOTS = 6; // screenshots in one run: each one is an image the model reads, so they are for looks and evidence only // the same action this many times in a row is allowed (a quantity of 5); the next one is refused

const WRAP_UP = 'Do not call the browser again. Write the report now from what you really did and saw: every performed step and check as PASS or FAIL, '
  + 'and every planned check you did not perform under "## Not checked" (not as PASS or FAIL). STATUS is FAILED when something failed, otherwise BLOCKED.';

/** Origin of another site this call would open, or ''. */
const offSite = (input, origin) => {
  if (!origin || !input || !input.url) return '';
  try { const o = new URL(input.url).origin; return o === origin ? '' : o; } catch (_) { return ''; }
};

function budget({ actions, reads, exhausted = '', origin = '', shots = MAX_SHOTS }) {
  let last = '', repeat = 0, nShots = 0;
  let a = 0, r = 0, lastReads = LAST_READS, why = exhausted;
  const refuse = () => ({ ok: false, kind: 'budget', reason: why, text: `${why} ${WRAP_UP}` });
  return {
    /** Counts one call. { ok, note } or { ok: false, text }, with a reason only when the whole budget is used up:
     *  a repeated or off-site call is refused alone and the run goes on. A refused call still costs one action. */
    take(tool, input) {
      if (READ.test(tool)) {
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
      const key = tool + JSON.stringify(input || {});
      repeat = key === last ? repeat + 1 : 1; last = key;
      if (repeat > MAX_REPEAT) return { ok: false, kind: 'repeat', text: `[app] Refused, NOT performed: the same action (${tool}) was already done ${MAX_REPEAT} times in a row. Take a snapshot to see what the page really did. If it did not react, report that; do not count this refusal as a FAIL.` };
      const left = actions - a;
      return { ok: true, note: left <= 15 && left % 5 === 0 ? `[app] ${left} browser action(s) left in this run. Do the most important remaining checks first; list the others under "## Not checked".` : '' };
    },
  };
}

module.exports = { MAX_REPEAT, MAX_SHOTS, READ, offSite, WRAP_UP, budget };
