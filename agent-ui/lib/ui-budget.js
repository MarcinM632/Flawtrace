// The browser budget of one UI Tests run. Actions (click, type, navigate) and reads (snapshot, network, console, wait)
// are counted apart. A used-up budget refuses the call and tells the agent to write its report, so the work already
// done is kept and the run ends normally, with its real cost. Used by mcp/ui-budget-proxy.js.
const READ = /^(browser_)?(snapshot|wait_for|take_screenshot|console_messages|network_requests?)$/;
const LAST_READS = 5; // reads still allowed after the last action, to see what it did

const WRAP_UP = 'Do not call the browser again. Write the report now from what you really did and saw: every performed step and check as PASS or FAIL, '
  + 'and every planned check you did not perform under "## Not checked" (not as PASS or FAIL). STATUS is FAILED when something failed, otherwise BLOCKED.';

function budget({ actions, reads, exhausted = '' }) {
  let a = 0, r = 0, lastReads = LAST_READS, why = exhausted;
  const refuse = () => ({ ok: false, reason: why, text: `${why} ${WRAP_UP}` });
  return {
    /** Counts one call. { ok, note } or { ok: false, reason, text } */
    take(tool) {
      if (READ.test(tool)) {
        if (why || r >= reads) { why = why || `The browser budget is used up (${reads} page reads).`; return refuse(); }
        if (a >= actions && lastReads-- <= 0) { why = `The browser budget is used up (${actions} actions).`; return refuse(); }
        r++; return { ok: true, note: '' };
      }
      if (tool === 'browser_close') return { ok: true, note: '' };
      if (!why && a >= actions) why = `The browser budget is used up (${actions} actions).`;
      if (why) return refuse();
      a++;
      const left = actions - a;
      return { ok: true, note: left <= 15 && left % 5 === 0 ? `[app] ${left} browser action(s) left in this run. Do the most important remaining checks first; list the others under "## Not checked".` : '' };
    },
  };
}

module.exports = { READ, WRAP_UP, budget };
