// Defects confirmed by the tester: filed in Jira with the evidence, and retested after the fix without a model.
//
// A defect is born when the tester confirms a result of a Full test as a defect. It keeps what is needed to show the
// failure again, copied at that moment (the run's work folder is pruned later):
//   UI   the recorded browser actions of the run and the texts the page showed as the evidence of the failure
//   API  the calls of the run, in order, up to the failing one, with the answers the environment gave then
// Retest = the same steps again, by the app: the UI actions through the replay engine of lib/ui-confirm.js, the API calls
// straight over HTTP. The verdict is about the faulty behaviour itself, read the same way every time:
//   reproduces      the page shows the same evidence again / the failing call gives the same answer again
//   not reproduced  the replay went through and the evidence is gone / the failing call now answers differently
//   inconclusive    the replay did not get as far as the failure, its setup went differently than in the run, or the
//                   answer is no answer to the call (no access any more, an error of the server, a limit on the pace)
// A retest starts by hand, when the Jira issue moves to a done status, or when a push names the issue and its commit is
// deployed (lib/env-check.js). Each result is written to the Jira issue as a comment.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { encode, howOf, withBody } = require('./schema');
const appLogs = require('./app-logs');
const inside = require('./inside');
const clocks = require('./clock');
const pace = require('./pace');
const sentCalls = require('./sent-calls');
const { counted, fresh, learn, ownRows, same: sameAnswer, translator } = require('./retest-data');

const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const DONE_STATUS = /resolved|fixed|done|closed|ready for (qa|test)|in (qa|test)|to verify|verif/i;
const VOLATILE = /(^|_)(id|uuid|created|updated|modified|timestamp|time|date|at|token|etag|version)$|At$|Id$/;

/** A JSON value without the fields that differ on every call (ids, times), for "the same answer again". */
function stable(v, depth = 0) {
  if (depth > 6) return null;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => stable(x, depth + 1));
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) if (!VOLATILE.test(k)) out[k] = stable(v[k], depth + 1);
    return out;
  }
  return v;
}
const statusClass = (s) => (s == null ? 'none' : String(s)[0] + 'xx');

const INSIDE = new Set(['data_query', 'logs_read', 'time_set']); // the numbered calls that are no endpoint (mcp/api-server.js)
const logSigs = (body) => ((body && body.entries) || []).filter((e) => e.level === 'error').map((e) => appLogs.signature(e.text));
/** The steps of an API defect: the calls of the run in order (c1, c2, …) up to the last call named in its evidence. */
function apiSteps(calls, refs) {
  const num = (r) => Number(String(r).replace(/^c/, '')) || 0;
  const last = Math.max(0, ...(refs || []).map(num));
  if (!calls || !last) return [];
  return Object.values(calls).filter((c) => c && c.ref && num(c.ref) <= last).sort((a, b) => num(a.ref) - num(b.ref)).slice(-60)
    .map((c) => ({ ref: c.ref, endpoint: c.endpoint || '', args: c.args || {}, status: c.response ? c.response.status : null, body: c.response ? c.response.body : undefined, error: c.error || '',
      ...(INSIDE.has(c.tool) ? { tool: c.tool, status: null } : {}), ...(c.log ? { log: c.log.map((e) => e.sig) } : {}) }))
    .filter((s) => (s.tool === 'time_set' ? !s.error : !s.tool || refs.includes(s.ref))); // a look into the database or the log changes nothing: only the evidence is repeated
}

/**
 * Replays API steps over HTTP. endpoints: name -> { method, path, read }. Returns { results: [{ ref, status, body, error }], stop }.
 */
async function replayApi(steps, { endpoints, baseUrl, headers = {}, readOnly = false, fetchImpl = fetch, timeoutMs = 30000, ids = translator(), database = null, logs = null, clock = null, onSent = null, about = '', limited = pace.create() }) {
  const out = { results: [], stop: '' };
  if (!baseUrl) return { ...out, stop: 'no API address of the test environment under Sources' };
  if (require('./hosted').HOSTED) await require('./net-guard').assertPublicUrl(baseUrl); // in the cloud: never an internal host
  const deleted = []; // what the replay itself deleted: asking for it again is the point of such a check
  if (logs) logs.mark();
  const logged = []; // the signatures of the errors since the replay began
  const newLog = async () => { const e = appLogs.errors(await logs.read(), { most: 50 }).map((x) => x.sig); logged.push(...e); return e; };
  for (const s of steps) {
    if (s.tool) {
      try {
        if (s.tool === 'time_set') {
          if (!clock || !clock.kind) { out.stop = `call ${s.ref} moved the time of the application, which is no longer set under Sources`; break; }
          await clock.move(s.args.to); out.results.push({ ref: s.ref, status: null });
        } else if (s.tool === 'data_query') {
          if (!database) { out.stop = `call ${s.ref} read the database, which is no longer set under Sources`; break; }
          const r = await database.query(ids.sql(s.args.sql)); out.results.push({ ref: s.ref, status: null, body: { rows: r.rows } });
        } else {
          if (!logs) { out.stop = `call ${s.ref} read the log of the application, which is no longer set under Sources`; break; }
          await new Promise((r) => setTimeout(r, 300)); await newLog(); out.results.push({ ref: s.ref, status: null, sigs: [...logged] });
        }
      } catch (x) { out.stop = `call ${s.ref}: ${clip((x && x.message) || x, 200)}`; break; }
      continue;
    }
    const e = endpoints.get(s.endpoint);
    if (!e) { out.stop = `the endpoint ${s.endpoint} of call ${s.ref} is no longer in the specification`; break; }
    if (readOnly && !e.read) { out.stop = `call ${s.ref} writes (${e.method}), and the environment is read only under Sources`; break; }
    const a = s.args || {};
    const pp = a.path_params || {};
    let p, was;
    try { was = e.path.replace(/\{([^}]+)\}/g, (_, k) => encodeURIComponent(String(pp[k]))); const now = ids.params(e.path, pp); p = e.path.replace(/\{([^}]+)\}/g, (_, k) => { if (now[k] === undefined) throw new Error('missing path parameter ' + k); return encodeURIComponent(String(now[k])); }); }
    catch (x) { out.stop = `call ${s.ref}: ${x.message}`; break; }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(ids.value(a.query || {}))) { if (Array.isArray(v)) v.forEach((x) => qs.append(k, String(x))); else if (v != null) qs.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v)); }
    const given = Object.fromEntries(Object.entries(a.headers || {}).map(([k, v]) => [k, ids.code(String(v))])); // a token the replay itself was given
    const h = { Accept: 'application/json', ...headers, ...(clock ? clock.headers() : {}), ...given };
    const enc = encode(['GET', 'HEAD'].includes(e.method) || a.body === undefined ? undefined : typeof a.body === 'string' ? a.body : ids.value(a.body), howOf(e), a.headers);
    const call = { ref: s.ref, endpoint: s.endpoint, tool: 'general_call_endpoint', args: { ...a, path_params: ids.params(e.path, pp) } };
    try {
      const { res } = await sentCalls.noted(e.read ? null : onSent, call, () => limited.send(() => fetchImpl(String(baseUrl).replace(/\/+$/, '') + p + (qs.toString() ? '?' + qs : ''), { method: e.method, headers: withBody(h, enc), body: enc.body, signal: AbortSignal.timeout(timeoutMs) }), { atOnce: s.status === 429 }));
      const text = await res.text();
      let data = text; try { data = text ? JSON.parse(text) : null; } catch (_) { /* not JSON */ }
      const made = res.ok && s.status >= 200 && s.status < 300 && learn(ids, e, was, s.body, data, about);
      if (e.method === 'DELETE' && res.ok) deleted.push(p);
      // The record this call asks for was there in the run, is not there now, and neither made again nor deleted by the replay.
      const gone = [404, 410].includes(res.status) && s.status >= 200 && s.status < 300 && /\{/.test(e.path) && !ids.known(was) && !deleted.some((x) => p === x || p.startsWith(x + '/'));
      let log; if (logs && s.log) { try { log = await newLog(); if (!log.length) { await new Promise((r) => setTimeout(r, 300)); log = await newLog(); } } catch (_) { /* judged without it */ } }
      if (onSent) onSent({ ...call, args: { ...a, path_params: ids.params(e.path, pp) }, response: { status: res.status, url: p, body: data } });
      out.results.push({ ref: s.ref, status: res.status, body: data, ...(['GET', 'HEAD'].includes(e.method) ? { read: true } : {}), ...(made ? { made } : {}), ...(gone ? { gone: was } : {}), ...(res.status === 405 || (res.status === 404 && !/\{/.test(e.path)) ? { nowhere: true } : {}), ...(log ? { log } : {}) });
    } catch (x) { out.results.push({ ref: s.ref, status: null, error: clip((x && x.message) || x, 160) }); out.stop = `call ${s.ref} got no answer`; break; }
  }
  return out;
}

const STATUS = /(?<![\d.,#])(20[0-8]|30[0-8]|4(?:0\d|1[0-8]|2[1-9]|31|51)|50[0-8])(?!\d|[.,]\d)/g;
const ACCESS = new Set([401, 403, 404, 410]);
/**
 * The statuses the text of a defect says were expected: "expected: Status 412", "201 instead of the expected 409",
 * "expects 4xx". named: is this one of them; near: or of their kind (another 4xx for a refused value, 404 for 403).
 */
function expected(text) {
  const say = [...String(text || '').matchAll(/\b(?:expect\w*|instead of|should)\b([^|;\n]{0,80})/gi)].map((m) => m[1].split(/\b(?:got|gave|gives|but|actual\w*|returned|answered|was|were)\b/i)[0]).join(' | ');
  const one = [...say.matchAll(STATUS)].map((m) => Number(m[1])), kinds = [...say.matchAll(/\b([2-5])xx\b/gi)].map((m) => Number(m[1]));
  const kind = (s) => (ACCESS.has(s) ? 'access' : Math.floor(s / 100)), named = (s) => one.includes(s) || kinds.includes(Math.floor(s / 100));
  return { any: one.length + kinds.length > 0, named, near: (s) => named(s) || one.some((x) => kind(x) === kind(s)), text: [...new Set([...one.map((x) => `HTTP ${x}`), ...kinds.map((k) => `${k}xx`)])].join(' or ') };
}
const NO_KEY = /^(authorization|x-api-key|api-key|cookie)$/i;
/** Why another answer than in the run is no sign of a fix, or ''. */
function noSign(s, r, want) {
  const now = `${s.ref} ${s.endpoint} now ${r.status == null ? 'gets no answer' : `answers HTTP ${r.status}`}`;
  if (s.body && typeof s.body === 'object' && typeof r.body === 'string' && /^\s*</.test(r.body)) return `${now} with a web page instead of data (a sign-in page, or another address)`;
  if (r.status === s.status || want.named(r.status)) return '';
  const anonymous = Object.entries((s.args || {}).headers || {}).some(([k, v]) => NO_KEY.test(k) && !String(v == null ? '' : v).trim());
  if (r.status == null) return `${now}${r.error ? ` (${r.error})` : ''}`;
  if (r.status === 429) return `${now}: the application limits the pace of the requests`;
  if (r.status >= 500) return `${now}, an error of the server and no sign of a fix (the run got HTTP ${s.status})`;
  if (r.status === 407 || (r.status === 401 && !anonymous)) return `${now}: the key or token of this call is not accepted any more. Check the API key under Sources`;
  if (r.nowhere) return `${now}: this address of the API is not there. Check the address under Sources`;
  if (want.any && !want.near(r.status)) return `${now}, which is neither the answer of the run (HTTP ${s.status}) nor the expected one (${want.text})`;
  return '';
}

/** Does a call use what another one made: the id of its record, a code from its answer, or a name it gave? */
function uses(s, x) {
  const of = (v, out = [], depth = 0) => { if (v && typeof v === 'object') { if (depth < 6) for (const y of Object.values(v)) of(y, out, depth + 1); } else if (v !== undefined && v !== null) out.push(String(v)); return out; };
  const id = require('./test-data-plan').idOf(x.body, {}), own = (t) => t.length >= 6 && /\d/.test(t) && !/^\d{4}-\d{2}-\d{2}/.test(t), old = of((x.args || {}).path_params);
  const made = new Set([...(id === undefined ? [] : [String(id)]), ...[...of((x.args || {}).body), ...of(x.body)].filter(own)].filter((t) => !old.includes(t)));
  return of(s.args).some((t) => made.has(t) || made.has(t.replace(/^\w+\s+/, ''))); // "Bearer <token>"
}

/**
 * The verdict of an API retest: setup calls must go as in the run, the evidence calls are compared with the faulty
 * answers. about: the text of the defect. Several examples of a failure ("7 bytes gave 201 [c10], 1 byte gave 201 [c14]"):
 * one that still fails is enough. A look at the result beside them ("no link was created [c19]") does not decide.
 */
function judgeApi(steps, replay, evidenceRefs, days = null, ids = null, about = '') {
  /** @type {any[]} */
  const other = []; // calls before the evidence that went another way than in the run
  const v = judgeCalls(steps, replay, evidenceRefs, days, ids, about, other);
  if (!other.length) return { result: v.result, why: v.why };
  // The run tried the same endpoint with other values too, and one of them is refused (or accepted) now, with all that hung
  // on its record. That is another check and no setup: the verdict stands when the evidence calls use nothing of it and
  // answer what the defect asks for (a missing record or right gives 401 to 404 by itself), or the same error of the server.
  const now = new Map(replay.results.map((r) => [r.ref, r.status])), want = expected(about), plain = (n) => n >= 200 && n < 500 && !ACCESS.has(n);
  const first = other.filter((x, i) => !other.slice(0, i).some((y) => uses(x.step, y.step)));
  const apart = v.by && v.by.every((s) => !s.tool && !other.some((x) => uses(s, x.step))) && first.every((x) => plain(now.get(x.step.ref)) && v.by.some((s) => s.endpoint === x.step.endpoint));
  if (apart && (v.result === 'not reproduced' ? v.by.every((s) => plain(now.get(s.ref)) && now.get(s.ref) !== s.status && want.named(now.get(s.ref))) : v.result === 'reproduces' && v.by.some((s) => s.status >= 500 && now.get(s.ref) === s.status))) return { result: v.result, why: v.why };
  return { result: 'inconclusive', why: other[0].why };
}

/** The comparison itself: { result, why, by: the calls that decided }. other: gets the calls before them that went another way. */
function judgeCalls(steps, replay, evidenceRefs, days, ids, about, other) {
  const gone = (r) => ({ result: 'inconclusive', why: `${r.gone} answers HTTP ${r.status}: the record of the run is no longer there, so there is nothing to show the defect on` });
  const ev = new Set(evidenceRefs);
  const got = new Map(replay.results.map((r) => [r.ref, r])), want = expected(about);
  // A failing call that now ends in another kind of answer (a value that was accepted is refused): the record it made in
  // the run does not exist, so what the run did with that record afterwards cannot go as it did then.
  const turned = (s, r) => !s.tool && r && r.status != null && statusClass(r.status) !== statusClass(s.status);
  let after = false;
  for (const s of steps) {
    const r = got.get(s.ref);
    if (ev.has(s.ref)) { after = after || turned(s, r); continue; }
    if (!r || after) break;
    if (r.gone) return gone(r);
    if (statusClass(r.status) !== statusClass(s.status)) other.push({ step: s, why: `the setup went differently than in the run: call ${s.ref} (${s.endpoint}) answered ${r.status == null ? 'nothing' : 'HTTP ' + r.status}, the run got HTTP ${s.status}` });
  }
  const evidence = steps.filter((x) => ev.has(x.ref) && x.tool !== 'time_set'), looked = evidence.some((s) => s.tool), reads = (s) => !!(got.get(s.ref) || {}).read;
  // The calls whose status is the failure decide alone, when there are such; first those that did something.
  const bad = looked ? [] : evidence.filter((s) => (want.any ? s.status != null && !want.named(s.status) : s.status >= 500)), acts = bad.filter((s) => !reads(s));
  const decide = acts.length ? acts : bad.length ? bad : evidence;
  const by = decide, same = [], changed = [], quiet = [], unclear = [], sameCalls = new Set();
  let settled = false; // a call before this one is refused now, plainly: whatever came of its record in the run cannot come now
  after = false;
  for (const s of decide) {
    const r = got.get(s.ref);
    if (!r) return { result: 'inconclusive', why: replay.stop ? `the replay stopped before ${s.ref}: ${replay.stop}` : `call ${s.ref} was not replayed` };
    // A missing record says nothing about the defect that was seen on it, unless its making is what is refused now.
    if (r.gone && after) continue;
    if (r.gone) return gone(r);
    after = after || turned(s, r);
    if (s.tool === 'logs_read') {
      const was = logSigs(s.body); if (!was.length) return { result: 'inconclusive', why: `call ${s.ref} found no error in the log, so there is nothing to look for again` };
      const again = was.some((x) => r.sigs.includes(x));
      (again ? same : changed).push(again ? `${s.ref} the application logged the same error again` : `${s.ref} the application did not log the error of the run`);
      continue;
    }
    if (s.tool) {
      const was = (s.body && s.body.rows) || [], now = r.body.rows;
      if (sameAnswer(stable(was), stable(now), days, ids)) { same.push(`${s.ref} the database holds the same as in the run`); continue; }
      if (!/\bwhere\b/i.test(s.args.sql)) return { result: 'inconclusive', why: `call ${s.ref} read a whole table, which other tests change too: look at it yourself` };
      if (was.length && !now.length && !(ids && ids.any())) return { result: 'inconclusive', why: `call ${s.ref} finds no row now: the record of the run is no longer there, so there is nothing to show the defect on` };
      changed.push(`${s.ref} the database now holds ${clip(JSON.stringify(now), 200)} (the run found ${clip(JSON.stringify(was), 200)})`); continue;
    }
    const off = noSign(s, r, want);
    if (off) { if (!settled) unclear.push(off); continue; }
    settled = settled || turned(s, r);
    const sameStatus = r.status === s.status, byStatus = bad.includes(s);
    let was = s.body, now = r.body;
    if (r.read && ids) [was, now] = ownRows(was, now, ids, about); // of a list, the records of the run itself
    [was, now] = [stable(was), stable(now)];
    if (r.made) [was, now] = counted(was, now, about);
    const equal = sameAnswer(was, now, days, ids), sameBody = equal || (sameStatus && byStatus);
    if (sameStatus && sameBody && s.status < 400 && s.log && r.log && !s.log.some((x) => r.log.includes(x))) quiet.push(s.ref);
    if (sameStatus && sameBody) { sameCalls.add(s); same.push(`${s.ref} ${s.endpoint} answered HTTP ${r.status} ${equal ? 'with the same content as in the run' : `again${want.any ? ` (expected: ${want.text})` : ', with another text'}`}`); } else changed.push(`${s.ref} ${s.endpoint} now answers HTTP ${r.status}${sameStatus ? ' with different content' : ''} (the run got HTTP ${s.status})`);
  }
  if (unclear.length && (looked || !same.length)) return { result: 'inconclusive', why: unclear.join('; '), by };
  if (!same.length && !changed.length) return { result: 'inconclusive', why: 'the defect names no call of the run to compare' };
  // Seen from the inside: the defect is the difference between the answer and what was stored or logged, so it is gone when either changed.
  if (looked && changed.length) return { result: 'not reproduced', why: changed.join('; '), by };
  if (!looked && quiet.length) return { result: 'inconclusive', why: `${quiet.join(', ')} answered as in the run, but the application did not log the error of the run this time: check whether the defect was the answer or the error`, by };
  // "The change is accepted [c3], but it is not there [c4]": the first call answers the same before and after a fix.
  if (!looked && same.length && changed.length && decide === evidence) {
    const did = evidence.filter((s) => !reads(s)), saw = evidence.filter(reads);
    if (did.some((s) => turned(s, got.get(s.ref))) && !did.some((s) => sameCalls.has(s))) return { result: 'not reproduced', why: changed.join('; '), by };
    if (did.length && did.every((s) => sameCalls.has(s)) && !saw.some((s) => sameCalls.has(s))) return { result: 'inconclusive', why: `${same.join('; ')}, but ${changed.join('; ')}: look at it yourself`, by };
  }
  return same.length ? { result: 'reproduces', why: same.join('; '), by } : { result: 'not reproduced', why: changed.join('; '), by };
}

const inQuotes = (list, most = 3) => list.slice(0, most).map((q) => `"${q}"`).join(', ');
/**
 * The same for the failed lines of the run, each with what the repeat right after it saw (lib/ui-shown.js failed): the
 * texts and when they were on the page, those that were missing, the states of controls. One line that fails again is
 * enough. When a line did not fail in that repeat already, that it does not now says nothing about a fix.
 */
function judgeLines(lines, replay, ids, trouble) {
  const shown = require('./ui-shown'), st = shown.story(replay), stopped = !!replay.stop || replay.ran < replay.of;
  const all = lines.map((l) => ({ l, c: shown.compare(l, st, { texts: ids.texts, stopped, ran: replay.ran }) })), again = all.filter((x) => x.c.result === 'same'), known = all.filter((x) => x.l.result === 'reproduced');
  const only = (list) => [...new Set(list)], stateOf = (l) => Object.entries(l.states || {}).map(([q, s]) => `"${q}" is again ${shown.inWords(Object.values(s).pop() || [])}`);
  if (again.length) {
    const texts = only(again.flatMap((x) => x.c.again)), missing = only(again.flatMap((x) => (x.l.absent || []).filter((a) => a.no).map((a) => a.q)));
    return { result: 'reproduces', why: texts.length ? `the page shows again: ${inQuotes(texts)}` : missing.length ? `the page again does not show ${inQuotes(missing)}` : again.flatMap((x) => stateOf(x.l)).slice(0, 3).join('; ') };
  }
  const how = `the replay did ${stopped ? `${replay.ran} of ${replay.of}` : `all ${replay.of}`} action(s)`;
  if (!known.length) return { result: 'inconclusive', why: `${how}${replay.stop ? ': ' + replay.stop : ''}. The failure was not shown, but the repeat right after the test did not show it either, so that is no sign of a fix` };
  if (known.some((x) => x.c.result === 'late')) return { result: 'inconclusive', why: `${how}${replay.stop ? ': ' + replay.stop : ''}` };
  const gone = only(known.flatMap((x) => x.c.gone)), came = only(known.flatMap((x) => x.c.came)), states = only(known.flatMap((x) => x.c.states).map((s) => `"${s.q}" is now ${shown.inWords(s.now)} (in the test: ${shown.inWords(s.was)})`));
  const seen = [gone.length && `no longer shows ${inQuotes(gone)}${known.some((x) => x.c.gone.length && x.l.stays) ? ' where the test showed it' : ''}`, came.length && `now shows ${inQuotes(came)}, which was missing`].filter(Boolean);
  const text = [seen.length && `the page ${seen.join(' and ')}`, ...states.slice(0, 3)].filter(Boolean).join('; ');
  if (known.some((x) => x.c.result === 'unclear')) return { result: 'inconclusive', why: `${how}: ${text}. Only a part of the failure changed: look at it yourself` };
  const failed = (replay.trouble || []).filter((t) => !trouble.includes(t));
  if (failed.length) return { result: 'inconclusive', why: `${text}, but the application itself failed on the way (${failed.slice(0, 3).join('; ')}), so that is no sign of a fix` };
  return { result: 'not reproduced', why: `${how}${stopped ? ', past the one after which the test showed the failure,' : ''} and ${text}${replay.stop ? `. Then it stopped: ${replay.stop}` : ''}` };
}

/**
 * The verdict of a UI retest: the evidence texts the page showed when it failed, looked for in the replay.
 * after: how many actions of the run it took until the failure was on the page; trouble: how the application failed on
 * the way in the run already; lines: the failed lines of the run (a defect from before they were kept has none).
 */
function judgeUi(evidence, replay, seenBy = {}, ids = translator(), since = {}, { after = 0, trouble = [], lines = null } = {}) {
  if (lines && lines.length) return judgeLines(lines, replay, ids, trouble);
  // Several users: a text one of them saw is looked for on that user's pages only (an e-mail belongs to nobody).
  // A run that moved the time: a text that was right before the move is evidence only on the pages after it.
  const { BACK, story, track } = require('./ui-shown'), st = story(replay), level = new Map(evidence.map((q) => [q, track(st, ids.texts(q), { user: seenBy[q] || '', from: since[q] || 0 }).level]));
  const still = evidence.filter((q) => level.get(q) >= BACK), typed = evidence.filter((q) => level.get(q) && level.get(q) < BACK);
  if (still.length) return { result: 'reproduces', why: `the page shows again: ${inQuotes(still)}` };
  if (typed.length) return { result: 'inconclusive', why: `the page has ${inQuotes(typed)} only in the field it was typed into, which says nothing about the failure: look at it yourself` };
  const failed = (replay.trouble || []).filter((t) => !trouble.includes(t));
  if (failed.length) return { result: 'inconclusive', why: `the page did not show ${inQuotes(evidence, 2)} again, but the application itself failed on the way (${failed.slice(0, 3).join('; ')}), so that is no sign of a fix` };
  // Past the action after which the failure was on the page: what comes later may need the record that is refused now.
  if (after && replay.ran >= after && replay.ran < replay.of) return { result: 'not reproduced', why: `the replay did ${replay.ran} of ${replay.of} action(s), past the one after which the run showed ${inQuotes(evidence)}, and the page did not show it${replay.stop ? `. Then it stopped: ${replay.stop}` : ''}` };
  if (replay.stop || replay.ran < replay.of) return { result: 'inconclusive', why: `the replay did ${replay.ran} of ${replay.of} action(s)${replay.stop ? ': ' + replay.stop : ''}` };
  return { result: 'not reproduced', why: `the replay did all ${replay.of} action(s) and the page no longer shows ${inQuotes(evidence)}` };
}

/** The description of the Jira issue: what happened, how to see it, the evidence, built from the data (no model). */
function jiraText(d, appUrl = '') {
  const L = [];
  L.push(d.auto ? `Found by Flawtrace in a Full test and confirmed without a person: ${typeof d.auto === 'string' ? d.auto : 'the failure was repeated'}.` : 'Found by Flawtrace in a Full test and confirmed as a defect by the tester.', '');
  if (d.ticket) L.push(`*Tested ticket:* ${d.ticket}`);
  if (d.url) L.push(`*Page:* ${d.url}`);
  if (d.at) L.push(`*Time of the application in the test:* ${d.at}`);
  L.push(`*Layer:* ${d.layer === 'api' ? 'API' : 'UI'}${d.severity ? ` | *Severity:* ${d.severity}` : ''}`, '');
  if (d.detail) L.push('h3. What happens', d.detail, '');
  if (d.text && d.text !== d.title) L.push('h3. Result of the test', clip(d.text, 3000), '');
  if (d.layer === 'api' && d.steps.length) {
    L.push('h3. Steps (calls of the run, in order)');
    d.steps.forEach((s, i) => L.push(s.tool ? `# ${s.tool === 'data_query' ? `Database: ${clip(s.args.sql, 500)}` : s.tool === 'time_set' ? `Time of the application moved to ${clip(s.args.to, 40)}` : 'Log of the application'}${d.evidenceRefs.includes(s.ref) ? ' *(the evidence)*' : ''}` : `# ${s.endpoint} ${clip(JSON.stringify(s.args.body !== undefined ? s.args.body : s.args.query || s.args.path_params || {}), 300)} → HTTP ${s.status}${d.evidenceRefs.includes(s.ref) ? ' *(the failing call)*' : ''}`));
    L.push('');
    for (const s of d.steps.filter((x) => d.evidenceRefs.includes(x.ref) && x.tool !== 'time_set')) L.push(`{code:title=${s.ref} ${s.tool === 'data_query' ? 'rows' : s.tool ? 'log' : `answer (HTTP ${s.status})`}}${clip(JSON.stringify(s.body, null, 2), 2000)}{code}`);
  }
  if (d.layer === 'ui') {
    if (d.members && d.members.length) { L.push('h3. Failed checks'); d.members.forEach((m) => L.push(`* [${m.ref}] ${m.text}`)); L.push(''); }
    if (d.evidence.length) L.push('h3. What the page showed', ...d.evidence.map((q) => `* "${q}"`), '');
    if (d.steps.length) L.push(`The browser actions of the run (${d.steps.length}) are kept by Flawtrace: the retest replays them after the fix.`);
  }
  if (appUrl) L.push('', `Flawtrace: ${appUrl}/#fulltest`);
  L.push('', 'When this issue moves to a done status, Flawtrace retests it automatically and comments the result here.');
  return L.join('\n');
}

const pollMinutes = () => { const v = Number(process.env.QA_DEFECT_POLL_MIN); return process.env.QA_DEFECT_POLL_MIN && v >= 0 ? v : 5; };
const RESULT_TEXT = { reproduces: 'STILL REPRODUCES', 'not reproduced': 'NO LONGER REPRODUCES', inconclusive: 'INCONCLUSIVE' };

/**
 * deps: { dataDir, sources, runMeta(id), callsOf(runId), uiSteps(runId) -> navLines, replayUi(opts), envCheck, appUrl(),
 *         now?, fetchImpl?, endpoints?() -> Map, testData? (lib/test-data.js: the prepared data of a Full test is made again for a retest),
 *         tidyMs? (how long a retest waits until what it made is deleted; 5 s) }
 */
function create(deps) {
  const now = deps.now || Date.now;
  const store = path.join(deps.dataDir, 'defects.json');
  let list = [];
  try { list = JSON.parse(fs.readFileSync(store, 'utf8')); } catch (_) { /* none yet */ }
  for (const d of list) if (d.state === 'retesting') d.state = d.lastResult || 'open'; // a restart in the middle of a retest
  const save = () => { try { require('./safe-write').safeWrite(store, JSON.stringify(list)); } catch (_) { /* stays in memory */ } };
  /** The clock settings for a defect. A page on another environment has only the clock of the browser. */
  const clockSource = (d) => { const s = deps.sources.read(); return d.layer !== 'ui' || inside.sameEnvironment(d.url, (s.api || {}).baseUrl) ? s : { api: s.api, clock: {} }; };
  const usersLib = require('./ui-users');
  const creds = new Map(); // defect id -> UI login for retests: only in memory, never on disk
  const busy = new Set();
  let lastPoll = 0;

  const get = (id) => { const d = list.find((x) => x.id === id); if (!d) throw Object.assign(new Error('No such defect'), { status: 404 }); return d; };
  const view = (d) => ({ ...d, steps: undefined, lines: undefined, dataSet: d.dataSet ? { name: d.dataSet.name } : undefined, stepCount: d.steps.length, retestable: retestable(d), hasLogin: creds.has(d.id) });
  const retestable = (d) => (d.layer === 'ui' ? (d.steps.length ? (d.evidence.length || (d.lines || []).length ? '' : 'the failure quoted no text of the page to look for') : 'the browser actions of the run were not kept')
    : d.steps.length ? '' : 'the run kept no call log for this error');

  const shotDir = (id) => path.join(deps.dataDir, 'defect-shots', id);
  function copyShots(id, runId, names) {
    const out = [];
    for (const n of names.slice(0, 6)) {
      if (!/^fail-\d{1,4}\.jpeg$/.test(n)) continue;
      const src = deps.shotFile(runId, n);
      if (!src) continue;
      try { fs.mkdirSync(shotDir(id), { recursive: true }); fs.copyFileSync(src, path.join(shotDir(id), n)); out.push(n); } catch (_) { /* the defect stays without it */ }
    }
    return out;
  }
  /** The path of a kept failure screenshot of a defect, or ''. */
  function shotPath(id, name) {
    const d = get(id);
    if (!(d.shots || []).includes(name) || !/^fail-\d{1,4}\.jpeg$/.test(name)) return '';
    const p = path.join(shotDir(id), name);
    return fs.existsSync(p) ? p : '';
  }

  /** What is needed to show the failure of a result again, copied from its run. */
  function record(c, i, { shots = true } = {}) {
    const fp = c.id + ':' + i.id;
    const stage = c.stages[i.layer] || {};
    const runId = i.runId || stage.runId || '';
    const m = runId ? deps.runMeta(runId) : null;
    const d = {
      id: 'd' + crypto.randomBytes(4).toString('hex'), fingerprint: fp, caseId: c.id, ticket: c.ticket, layer: i.layer, title: i.title, detail: i.detail || '',
      text: i.text || '', severity: i.severity || '', runId, url: (m && m.url) || c.options.url || '', device: (m && m.device) || '', members: i.members || [],
      evidence: [], evidenceRefs: [], steps: [], state: 'open', lastResult: '', jira: null, retests: [], createdAt: now(), pending: null,
    };
    if (m && m.at) d.at = m.at; // the time the run started at
    if (c.data && c.data.snapshot) d.dataSet = c.data.snapshot;
    if (i.layer === 'ui') {
      const refs = new Set((i.members || []).map((x) => x.ref).concat([String(i.id).replace(/^ui:/, '').replace(/-\d+$/, '')]));
      const fails = (m && m.confirm && m.confirm.fails) || [];
      const own = fails.filter((f) => refs.has(f.ref));
      d.evidence = [...new Set(own.flatMap((f) => f.evidence || []))].slice(0, 6);
      const since = Object.fromEntries(own.filter((f) => f.since).flatMap((f) => (f.evidence || []).map((q) => [q, f.since])));
      if (Object.keys(since).length) d.since = since;
      const shown = own.filter((f) => (f.evidence || []).length);
      if (shown.length && shown.every((f) => f.after)) d.after = Math.max(...shown.map((f) => f.after));
      if (m && m.confirm && m.confirm.trouble) d.trouble = m.confirm.trouble;
      // The failed lines, each with what the repeat right after the run saw: a retest compares with that.
      const lines = own.filter((f) => f.result !== 'no evidence' && (f.acts || f.absent || f.states)).map(({ ref, result, evidence, user, since: from, after, acts, need, absent, states, stays }) => JSON.parse(JSON.stringify({ ref, result, evidence, user, since: from, after, acts, need, absent, states, stays })));
      if (lines.length) d.lines = lines;
      if (m && m.users) {
        d.users = m.users;
        const seenBy = Object.fromEntries(own.filter((f) => f.user).flatMap((f) => (f.evidence || []).map((q) => [q, f.user])));
        if (Object.keys(seenBy).length) d.seenBy = seenBy;
      }
      // Only texts the replay check found on the page of the run: a quote of the result may be the EXPECTED text.
      d.steps = (deps.uiSteps && runId ? deps.uiSteps(runId) : null) || [];
      // Its failure screenshots are copied to the defect, so the prune of old replays does not take them.
      if (shots && i.shots && i.shots.length && deps.shotFile) d.shots = copyShots(d.id, runId, i.shots);
    } else {
      d.evidenceRefs = (i.evidence || []).map((e) => e.ref).filter(Boolean);
      d.steps = apiSteps(deps.callsOf ? deps.callsOf(runId) : null, d.evidenceRefs);
    }
    return d;
  }

  /** Defects from the confirmed results of a Full test (decision "defect"). Idempotent per case and result. */
  function fromCase(c, login = null) {
    const added = [];
    for (const i of (c.confirm && c.confirm.items) || []) {
      if (i.decision !== 'defect') continue;
      // A step of the tester's own (System map draft) has no calls or page steps to retest: it stays in the case.
      if (i.layer === 'step') continue;
      const old = list.find((d) => d.fingerprint === c.id + ':' + i.id);
      if (old) { if (old.state === 'rejected') { old.state = old.lastResult || 'open'; added.push(old); } continue; }
      const d = record(c, i);
      if (i.auto === 'confirmed') {
        d.auto = i.because || true;
        const same = twin(d);
        if (same) d.sameAs = same.id; // seen before and not fixed: one issue is enough
        else if (deps.fileTo && deps.fileTo()) d.filing = { to: deps.fileTo(), tries: 0, nextAt: 0 };
      }
      list.push(d); added.push(d);
      if (login) creds.set(d.id, login);
    }
    if (added.length) save();
    return added.map(view);
  }

  /** An open defect that is the same one: same layer and place, and the same evidence or nearly the same words. */
  function twin(d) {
    const words = (t) => new Set(String(t || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
    const alike = (a, b) => { const A = words(a), B = words(b); const both = [...A].filter((w) => B.has(w)).length; return both / (A.size + B.size - both || 1); };
    const calls = (x) => x.steps.filter((s) => x.evidenceRefs.includes(s.ref)).map((s) => `${s.endpoint} ${s.status}`).sort().join('|');
    const page = (x) => { try { const u = new URL(x.url); return u.origin + u.pathname.replace(/\/\d+(?=\/|$)/g, '/{id}'); } catch (_) { return x.url; } };
    return list.find((x) => {
      if (x.layer !== d.layer || ['fixed', 'rejected'].includes(x.state) || x.sameAs) return false;
      if (d.layer === 'api') return !!calls(d) && calls(x) === calls(d) && alike(x.title, d.title) >= 0.5;
      return page(x) === page(d) && (alike(x.title, d.title) >= 0.6 || (d.evidence.some((q) => x.evidence.includes(q)) && alike(x.title, d.title) >= 0.35));
    }) || null;
  }

  /** The app repeats an API result now, without a model and without keeping a defect: { result, why }. */
  async function check(c, i) {
    const d = record(c, i, { shots: false }), why = retestable(d);
    if (why) return { result: 'inconclusive', why };
    delete d.dataSet; // the prepared records of this test are still there
    return replayOf(d, null, translator(), { was: now(), now: now() }, false, noteIn(repeatLog(c.id)));
  }
  const repeatLog = (caseId) => path.join(deps.dataDir, 'repeat-calls', path.basename(String(caseId)) + '.jsonl');
  /** Each call is written down at once: the app may stop in the middle, and what was created is deleted all the same. */
  const noteIn = (file) => (x) => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify(x) + '\n'); } catch (_) { /* a record, never a condition */ } };
  /** What the calls of a retest created goes to the Test data page, and its log goes away. Was there any call? */
  function listRecords(mark, label) {
    const entries = sentCalls.read(repeatLog(mark));
    try { if (entries.length) deps.testData.addRun({ id: mark, label, base: (deps.sources.read().api || {}).baseUrl, entries }); fs.rmSync(repeatLog(mark), { force: true }); } catch (_) { /* a record, never a condition */ }
    return entries.length > 0;
  }
  /** After a start: the retests that the stop of the app cut off. The repeats of a Full test have logs of their own. */
  function recover() {
    let names = /** @type {string[]} */ ([]); try { names = fs.readdirSync(path.dirname(repeatLog('x'))); } catch (_) { /* none yet */ }
    for (const n of names) if (/^repeat-.+\.jsonl$/.test(n)) listRecords(n.slice(0, -6), 'Calls of a retest that was cut off');
  }

  /** A person says it is no defect after all: no more retests, and the issue filed for it says so. */
  function overrule(c, i) {
    const d = list.find((x) => x.fingerprint === c.id + ':' + i.id);
    if (!d) return;
    d.state = 'rejected'; d.pending = null; delete d.filing; save();
    if (d.jira && deps.sources.jiraRest()) Promise.resolve(deps.sources.jiraComment(d.jira.key, 'A person looked at this result in Flawtrace: it is *not a defect*. Please close the issue.')).catch(() => { /* shown in the app */ });
  }

  /** Project of the new issue: the tested ticket's project when it is one of Sources, else the first project there. */
  function projectFor(d) {
    const keys = deps.sources.jiraProjectKeys();
    const m = String(d.ticket || '').match(/\b([A-Z][A-Z0-9_]*)-\d+\b/);
    if (m && (keys.includes(m[1]) || !keys.length)) return m[1];
    return keys[0] || '';
  }

  async function file(id) {
    const d = get(id);
    if (d.jira) return view(d);
    if (!deps.sources.jiraRest()) throw Object.assign(new Error('Jira is not connected with a token under Sources, so the issue cannot be created from here.'), { status: 409 });
    const project = projectFor(d);
    if (!project) throw Object.assign(new Error('No Jira project: add one under Sources (Projects).'), { status: 409 });
    const ticket = (String(d.ticket).match(/\b[A-Z][A-Z0-9_]*-\d+\b/) || [])[0] || '';
    try {
      const r = await deps.sources.jiraCreateBug({ project, summary: d.title, description: jiraText(d, deps.appUrl ? deps.appUrl() : ''), labels: ['flawtrace', 'flawtrace-' + d.id], linkTo: ticket });
      d.jira = { key: r.key, url: r.url, status: '', category: '', filedAt: now(), linked: r.linked };
    } catch (e) { throw Object.assign(new Error('Jira refused the issue: ' + clip((e && e.message) || e, 300)), { status: 502 }); }
    save();
    return view(d);
  }

  /** The same defect as a Bug in Azure Boards, for a team that tracks there instead of (or beside) Jira. */
  async function fileAzure(id) {
    const d = get(id);
    if (d.azure) return view(d);
    const cfg = deps.azure ? deps.azure() : null;
    if (!cfg || !require('./test-management').ready('azure', cfg)) throw Object.assign(new Error('Azure DevOps is not set up: Sources > Test management.'), { status: 409 });
    try {
      const r = await require('./test-management').azureBug(cfg, { title: d.title, steps: jiraText(d, deps.appUrl ? deps.appUrl() : ''), severity: d.severity || 'major' }, { fetchImpl: deps.fetchImpl || fetch });
      d.azure = { id: r.id, url: r.url, filedAt: now() };
    } catch (e) { throw Object.assign(new Error('Azure DevOps refused the bug: ' + clip((e && e.message) || e, 300)), { status: 502 }); }
    save();
    return view(d);
  }

  /** The same defect as an issue in Linear. */
  async function fileLinear(id) {
    const d = get(id);
    if (d.linear) return view(d);
    const tm = require('./test-management');
    const cfg = deps.linear ? deps.linear() : null;
    if (!cfg || !tm.ready('linear', cfg)) throw Object.assign(new Error('Linear is not set up: Sources > Test management.'), { status: 409 });
    try {
      const r = await tm.linearIssue(cfg, { title: d.title, steps: jiraText(d, deps.appUrl ? deps.appUrl() : ''), severity: d.severity || 'major' }, { fetchImpl: deps.fetchImpl || fetch });
      d.linear = { id: r.id, url: r.url, filedAt: now() };
    } catch (e) { throw Object.assign(new Error('Linear refused the issue: ' + clip((e && e.message) || e, 300)), { status: 502 }); }
    save();
    return view(d);
  }

  /** The steps of a defect again, once, without a model: { result, why }. */
  function replayOf(d, cr, ids0, days0, held0 = false, onSent = null) {
    const about = [d.title, d.detail, d.text].filter(Boolean).join(' | ');
    const mark = !onSent && deps.testData && deps.testData.addRun ? `repeat-${d.caseId}-${crypto.randomBytes(3).toString('hex')}` : ''; // the log of its calls
    let made = false;
    // A run that worked at another time is repeated at that time (lib/clock.js). With prepared data the environment is held already.
    const again = (ids, days, held = false) => clocks.during({ source: clockSource(d), mark: clocks.markFile(deps.dataDir), at: d.at || '', moves: d.steps.some((s) => s.tool === 'time_set' || s.kind === 'time'), lock: held || process.env.QA_ENV_LOCK === '0' ? null : require('./env-lock'), label: 'Retest of ' + clip(d.title, 60), fetchImpl: deps.fetchImpl || fetch }, (clock) => once(ids, days, clock));
    const once = async (ids, days, clock) => {
      if (d.layer === 'ui') {
        const r = await deps.replayUi({ url: d.url, navLines: d.dataSet ? d.steps.map((l) => (l.code ? { ...l, code: ids.code(l.code), ...(l.rows ? { rows: ids.rows(l.rows) } : {}) } : l)) : d.steps, secrets: usersLib.secrets(cr), credentials: cr || null, runId: d.runId, device: d.device, tag: require('./uitest').dataTag(d.runId, JSON.stringify(d.steps)), allow: ids.now(), expect: d.lines ? require('./ui-shown').expectLines(d.lines, ids.texts) : null, ...(clock ? { time: clock, at: d.at || '' } : {}) });
        return judgeUi(d.evidence, r, d.seenBy, ids, d.since, { after: d.after, trouble: d.trouble, lines: d.lines });
      } else {
        const cfg = deps.sources.read().api || {};
        const src = deps.sources.read(), on = inside.usable(src), look = (tool) => d.steps.some((s) => s.tool === tool || (tool === 'logs_read' && s.log));
        const database = on.database && look('data_query') ? inside.open(src.database) : null;
        const steps = fresh(d.steps, crypto.randomBytes(4).toString('hex')); // names the environment has not seen yet
        let r;
        try { r = await replayApi(steps, { about, onSent: onSent || (mark ? noteIn(repeatLog(mark)) : null), clock, database, logs: on.logs && look('logs_read') ? inside.reader(src.logs.target) : null, endpoints: deps.endpoints(), baseUrl: cfg.baseUrl, headers: cfg.authValue ? { [cfg.authHeader || 'Authorization']: cfg.authValue } : {}, readOnly: !!cfg.readOnly, fetchImpl: deps.fetchImpl || fetch, ids }); } finally { if (database) database.close(); }
        if (mark) made = listRecords(mark, 'Repeated calls: ' + clip(d.title, 60));
        return judgeApi(steps, r, d.evidenceRefs, days, ids, about);
      }
    };
    // What the repeated calls created is deleted again; what cannot be deleted stays listed under Test data.
    return again(ids0, days0, held0).finally(async () => {
      if (!made || !deps.testData.tidy) return;
      // An environment held by another run is waited for in the background: the result is there already.
      const job = deps.testData.tidy((run) => run === mark).catch(() => { /* it stays listed */ });
      await Promise.race([job, new Promise((ok) => { setTimeout(ok, deps.tidyMs === undefined ? 5000 : deps.tidyMs).unref(); })]);
    });
  }

  /** The retest itself. Never throws for a failing replay: the result says what happened. */
  async function retest(id, { login = null, reason = 'by hand' } = {}) {
    const d = get(id);
    const why = retestable(d);
    if (why) throw Object.assign(new Error('This defect cannot be retested without a model: ' + why + '.'), { status: 409 });
    if (busy.has(id)) throw Object.assign(new Error('A retest of this defect is already running.'), { status: 409 });
    if (login) creds.set(id, login);
    busy.add(id); const before = d.state; d.state = 'retesting'; save();
    const t0 = now();
    let v;
    try {
      // The defect was seen on data prepared for the test: the same records are made again, and deleted afterwards.
      v = d.dataSet && deps.testData ? await deps.testData.withData(d.dataSet, (pairs, days) => replayOf(d, creds.get(id), translator(pairs), days, true)) : await replayOf(d, creds.get(id), translator(), { was: d.createdAt, now: now() });
    } catch (e) { v = { result: 'inconclusive', why: 'the retest could not run: ' + clip((e && e.message) || e, 200) }; }
    finally { busy.delete(id); }
    const entry = { at: now(), result: v.result, why: clip(v.why, 600), reason, seconds: Math.round((now() - t0) / 1000) };
    d.retests.unshift(entry); d.retests = d.retests.slice(0, 20);
    d.lastResult = v.result;
    d.state = v.result === 'not reproduced' ? 'fixed' : v.result === 'reproduces' ? 'reproduces' : (before === 'retesting' ? 'open' : before);
    d.pending = null;
    save();
    if (d.jira && deps.sources.jiraRest()) {
      const body = `Flawtrace retest (${reason}): *${RESULT_TEXT[v.result]}*.\n${v.why}.`
        + (v.result === 'not reproduced' ? '\nThe faulty behaviour seen in the test is gone. Verify the expected result before closing.' : v.result === 'reproduces' ? '\nThe same faulty behaviour as in the test.' : '\nThe retest did not get as far as the failure, so it says nothing about the fix.');
      try { await deps.sources.jiraComment(d.jira.key, body); entry.commented = true; save(); } catch (e) { entry.commentError = clip((e && e.message) || e, 200); save(); }
    }
    return view(d);
  }

  /**
   * Retests the confirmed defects of one Full test, one after another, without a model: each is queued as pending and
   * tick() replays them. Fixed ones, those already retesting and those that cannot be replayed are left out.
   */
  function retestCase(caseId, { login = null } = {}) {
    const all = list.filter((d) => d.caseId === caseId);
    if (!all.length) throw Object.assign(new Error('This test has no confirmed defects.'), { status: 404 });
    const ds = all.filter((d) => !['fixed', 'rejected'].includes(d.state) && !retestable(d) && !busy.has(d.id) && d.state !== 'retesting' && !d.pending);
    if (!ds.length) throw Object.assign(new Error('Nothing to retest: each defect of this test is fixed, already queued or being retested, or cannot be replayed without a model.'), { status: 409 });
    for (const d of ds) {
      if (login) creds.set(d.id, login);
      d.pending = { reason: 'retest of this test\'s defects', commit: '', since: now(), nextAt: 0 };
    }
    save();
    return { queued: ds.length, left: all.length - ds.length };
  }

  /** A push that names the issue (or the defect id) in a commit message: retest once its commit is deployed. */
  function onPush(e) {
    const text = (e.commits || []).map((c) => c.message || '').join('\n');
    const hit = [];
    for (const d of list) {
      if (['fixed', 'rejected'].includes(d.state) || retestable(d)) continue;
      const named = (d.jira && new RegExp('\\b' + d.jira.key + '\\b').test(text)) || new RegExp('\\b' + d.id + '\\b').test(text);
      if (named) { d.pending = { reason: `push ${String(e.after || '').slice(0, 7)} names it`, commit: e.after || '', since: now(), nextAt: 0 }; hit.push(d.id); }
    }
    if (hit.length) save();
    return hit;
  }

  const FILE = { jira: file, azure: fileAzure, linear: fileLinear };
  const FILE_WAIT = require('./autopilot').waits([60000, 5 * 60000, 15 * 60000, 60 * 60000]);
  /** Files what the app confirmed itself. A tracker that does not answer is tried again later; one issue per defect. */
  async function fileWaiting() {
    for (const d of list.filter((x) => x.filing && !x[x.filing.to] && now() >= x.filing.nextAt)) {
      const f = d.filing;
      try {
        // The app may have stopped between the answer of Jira and the note of it: the label tells.
        if (f.to === 'jira' && f.tries && deps.sources.jiraSearch) {
          const had = await deps.sources.jiraSearch(`labels = "flawtrace-${d.id}"`, 1);
          const hit = (had && (had.issues || had)[0]) || null;
          if (hit && hit.key) { d.jira = { key: hit.key, url: `${String((deps.sources.read().jira || {}).url || '').replace(/\/+$/, '')}/browse/${hit.key}`, status: '', category: '', filedAt: now(), linked: false }; delete d.filing; save(); continue; }
        }
        f.tries += 1; save();
        await FILE[f.to](d.id); delete d.filing; save();
      } catch (e) {
        f.error = clip((e && e.message) || e, 200);
        if (f.tries > FILE_WAIT.length) { d.fileError = f.error; delete d.filing; if (deps.onStuck) deps.onStuck(d); } else f.nextAt = now() + FILE_WAIT[f.tries - 1];
        save();
      }
    }
  }

  /** Called every few seconds: deploy checks of pushed fixes, the Jira status poll, the retests they start. */
  async function tick() {
    await fileWaiting();
    for (const d of list.filter((x) => x.pending && !busy.has(x.id))) {
      if (now() < (d.pending.nextAt || 0)) continue;
      const api = deps.sources.read().api || {};
      if (d.pending.commit && deps.envCheck && (d.layer === 'ui' ? d.url : api.baseUrl)) {
        const target = d.layer === 'ui' ? { ui: { url: d.url } } : { api: { baseUrl: api.baseUrl, headers: api.authValue ? { [api.authHeader || 'Authorization']: api.authValue } : {}, probes: [] } };
          const r = await deps.envCheck({ ...target, expect: { commit: d.pending.commit } }).catch(() => null);
        if (r && r.status === 'old-version' && now() - d.pending.since < 15 * 60000) { d.pending.nextAt = now() + 30000; d.pending.note = 'waiting for the deploy of ' + d.pending.commit.slice(0, 7); continue; }
      }
      if (d.dataSet && deps.testData && deps.testData.busy()) { d.pending.nextAt = now() + 15000; d.pending.note = 'waiting for the environment'; continue; }
      const reason = d.pending.reason;
      await retest(d.id, { reason }).catch((e) => { d.pending = null; d.retests.unshift({ at: now(), result: 'inconclusive', why: clip(e.message, 300), reason }); save(); });
    }
    // Jira: an issue that moved to a done status is retested once per move.
    const filed = list.filter((d) => d.jira && !['fixed', 'rejected'].includes(d.state) && !busy.has(d.id));
    if (!filed.length || !deps.sources.jiraRest() || now() - lastPoll < pollMinutes() * 60000) return;
    lastPoll = now();
    let st = {};
    try { st = await deps.sources.jiraStatuses(filed.map((d) => d.jira.key)); } catch (_) { return; }
    for (const d of filed) {
      const s = st[d.jira.key];
      if (!s) continue;
      const moved = s.status !== d.jira.status;
      d.jira.status = s.status; d.jira.category = s.category;
      if (moved && (s.category === 'done' || DONE_STATUS.test(s.status)) && !retestable(d)) d.pending = { reason: `Jira status ${s.status}`, commit: '', since: now(), nextAt: 0 };
    }
    save();
  }

  const listView = (filter = {}) => list.filter((d) => !filter.caseId || d.caseId === filter.caseId).sort((a, b) => b.createdAt - a.createdAt).map(view);

  return { fromCase, check, repeatLog, recover, overrule, shotPath, file, fileAzure, fileLinear, retest, retestCase, onPush, tick, list: listView, get: (id) => view(get(id)), all: () => list };
}

module.exports = { expected, create, apiSteps, replayApi, judgeApi, judgeUi, jiraText, stable };
