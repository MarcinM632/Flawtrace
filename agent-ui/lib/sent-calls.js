// A call that writes is noted before it goes. When the run is cut off, or no answer comes in time, the application may
// have made a record whose id nobody knows. With the note it is listed under Test data (leftovers in
// lib/test-data-plan.js) instead of being forgotten.
// A note is { ref, endpoint, args, sending: true }; { ref, unsent: true } takes it back.
const fs = require('fs');

/** The notes of an agent's run stand beside its log of calls: the log stays what its report is checked against. */
const beside = (log) => log.replace(/(\.jsonl)?$/, '.sent.jsonl');

const lines = (file) => {
  try { return fs.readFileSync(file, 'utf8').split('\n').map((l) => { try { return JSON.parse(l); } catch (_) { return null; /* a cut line */ } }).filter(Boolean); } catch (_) { return []; }
};
/** All calls of a log, the notes first. Empty when nothing was called. */
const read = (log) => [...lines(beside(log)), ...lines(log)];

/** Nobody took the request, so nothing was made. After any other error (no answer in time, a cut connection) it may have been. */
function notTaken(e) {
  const code = String((e && ((e.cause && e.cause.code) || e.code)) || '');
  return /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPROTO|ERR_INVALID_URL|UND_ERR_CONNECT_TIMEOUT)$|CERT|SSL|TLS|SIGNATURE/.test(code) || (e instanceof TypeError && !e.cause);
}

/** Sends a call. note: writes a line down, or null for a call that only reads. */
async function noted(note, call, send) {
  if (note) note({ ...call, sending: true });
  try { return await send(); } catch (e) { if (note && notTaken(e)) note({ ref: call.ref, unsent: true }); throw e; }
}

module.exports = { beside, noted, notTaken, read };
