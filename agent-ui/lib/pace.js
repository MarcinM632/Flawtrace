// An application that limits the pace of the requests answers 429 and says when to come back. An agent has no clock and
// no way to wait, so the answer looked like the result of its check ("the link does not open: 429"). Here the call waits
// as the application asks and is sent again: a refused request changed nothing, so that is safe for every method.
const MOST_ONCE = 65, MOST_RUN = 600; // seconds
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The seconds the answer asks to wait: Retry-After (seconds or a date) or X-RateLimit-Reset (a time or seconds). Null: it does not say. */
function asked(headers, now = Date.now()) {
  const get = (n) => { const v = headers.get(n); return v == null || !String(v).trim() ? null : String(v).trim(); };
  const until = (v) => { const n = Number(v); if (Number.isFinite(n)) return n > 1e12 ? n / 1000 - now / 1000 : n > 1e9 ? n - now / 1000 : n; const d = Date.parse(v); return Number.isFinite(d) ? (d - now) / 1000 : NaN; };
  for (const v of [get('retry-after'), get('ratelimit-reset'), get('x-ratelimit-reset'), get('x-rate-limit-reset')]) if (v != null) { const s = until(v); if (Number.isFinite(s)) return Math.max(0, Math.ceil(s)); }
  return null;
}
const span = (s) => (s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`);

/** One run: `spent` is the time it has waited so far, so an application that refuses everything cannot hold it for hours. */
function create({ wait = pause, mostOnce = MOST_ONCE, mostRun = MOST_RUN } = {}) {
  let spent = 0;
  /** Sends a request; 429 is waited out and sent again, twice at most. -> { res, note, waited (ms) } */
  async function send(go, { atOnce = false } = {}) {
    let res = await go(), here = 0;
    for (let i = 0; res.status === 429 && !atOnce && i < 2; i++) {
      const want = asked(res.headers), s = Math.max(1, want == null ? 10 * (i + 1) : want + 1);
      if (s > mostOnce || spent + s > mostRun) return { res, waited: here * 1000, note: `429: the application limits the pace of the requests${want == null ? '' : ` and asks to wait ${span(want)}`}. That is a limit of the environment, not the result of this check. Leave the check open.` };
      if (res.body && res.body.cancel) await res.body.cancel().catch(() => {});
      await wait(s * 1000); spent += s; here += s;
      res = await go();
    }
    const note = !here ? '' : res.status === 429 ? `429 again after ${here} s: the application limits the pace of the requests. That is a limit of the environment, not the result of this check.` : `The application answered 429 (too many requests) first, so the call waited ${here} s and was sent again.`;
    return { res, note, waited: here * 1000 };
  }
  return { send };
}

/**
 * The sign-in on a page. Applications limit it more than anything else (ten a minute), and the page then says little or
 * nothing, so a refusal for the pace looked like a wrong password. Such an attempt is made again when the application
 * allows it, twice at most. go(): one attempt -> is the user signed in; ours(url): is it an address of the application;
 * -> { ok, waited (s), refused: the last attempt was refused for its pace }
 */
async function signIn(page, go, { user = '', ours = (url) => !!url, wait = pause, onWait = (_s) => {} } = {}) {
  let last = null, waited = 0;
  const see = (r) => {
    try { const q = r.request(); if (r.status() === 429 && !/^(GET|HEAD|OPTIONS)$/.test(q.method()) && (ours(r.url()) || (user && (q.postData() || '').includes(user)))) last = r.headers(); } catch (_) { /* the page is gone */ }
  };
  page.on('response', see);
  try {
    for (let i = 0; ; i++) {
      last = null;
      const ok = await go();
      if (ok || !last || i === 2) return { ok, waited, refused: !ok && !!last };
      const want = asked({ get: (n) => last[n] }), s = Math.max(1, want == null ? 15 : want + 1);
      if (s > MOST_ONCE) return { ok, waited, refused: true };
      onWait(s); await wait(s * 1000); waited += s;
    }
  } finally { page.off('response', see); }
}

/**
 * Does the output of a failing test show an answer 429? Then the pace of the run was refused and the test says nothing
 * about the application. "assert 200 == 429" is the other way round: a test of the limit itself that found no limit.
 */
const inOutput = (text) => /<Response \[429\]>|\b429 (?:Client Error|Too Many Requests)\b|\bHTTP Error 429\b|\bassert 429 (?:==|!=|<|>|in )|\bReceived: +429\b/i.test(String(text || ''));

module.exports = { asked, create, inOutput, signIn };
