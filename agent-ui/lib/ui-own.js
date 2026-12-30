// A replay of recorded page steps runs on an environment other people use too. Whatever it clicks, it may delete only
// what it made itself, or what was prepared for it: a request that deletes another record is held back and the replay
// ends there. lib/ui-row.js looks for the right row on the page; this looks at what goes out, however the page is built.
// It also notes when the application itself failed on the way (an error of its server, a limit on the pace, an ended
// session): then a failure that is not shown again is no sign of a fix.
const model = require('./app-model');
const plan = require('./test-data-plan');
const { sameSite } = require('./ui-site');

const ID_KEY = /(^|[_-])(id|ids|uuid|guid|key|hash|slug|code)$|[a-z](Id|Ids|ID|IDs|Uuid|Guid|Key|Hash|Slug)$/;
const OWN_CODE = /^(uuid|guid|hash|slug|key|code|identifier)$/i;
const VERB = '(delete|remove|destroy|erase|purge|trash)';
const REMOVES = new RegExp(`(^|[/_.:-])${VERB}([/_.:?-]|$)|(^|[/_.:?&=-])${VERB}(?=[A-Z])`);
const ACTION = /^(add|create|new|insert|save|store|bulk|batch)$/i;
const LOOKUP = /^(search|query|find|lookup|filter|list|export|report|reports|preview|validate|check|login|log-?in|sign-?in|auth|token|sessions?|refresh)$/i;
const SESSION = /(^|[/_-])(sessions?|log-?out|sign-?out|auth|tokens?)([/_.?-]|$)/i;
/** A part of an address that names a record: a number, a uuid or another code, not a word. */
const isId = (s) => /^\d{1,20}$/.test(s) || (/\d/.test(s) && /^[\w.~=-]{6,200}$/.test(s) && !/^v\d+$/i.test(s)) || /^(?=.*[a-z])(?=.*[A-Z])[\w=-]{16,200}$/.test(s);
const decode = (s) => { try { return decodeURIComponent(s); } catch (_) { return s; } };
const partsOf = (u) => { try { return new URL(u, 'http://x').pathname.split('/').filter(Boolean).map(decode); } catch (_) { return []; } };
/** The address of a collection without the word of the action: "/cart/add" and "/cart/remove" are both "/cart". */
const baseOf = (parts) => parts.filter((p) => !ACTION.test(p) && !REMOVES.test('/' + p + '/')).join('/');

/** The values of the fields that are named like an id: [[name, value]]. */
function idsIn(v, out = [], depth = 0) {
  if (depth > 6 || !v || typeof v !== 'object' || out.length > 5000) return out;
  for (const [k, x] of Object.entries(v)) {
    const named = !Array.isArray(v) && ID_KEY.test(k);
    if (x && typeof x === 'object') { if (named && Array.isArray(x)) for (const i of x) if (typeof i !== 'object') out.push([k, String(i)]); idsIn(x, out, depth + 1); } else if (named && (typeof x === 'number' || (typeof x === 'string' && x && x.length <= 300))) out.push([k, String(x)]);
  }
  return out;
}
/** The body of a request as data: JSON or the fields of a form. */
function bodyOf(text) {
  const s = String(text || '').trim(); if (!s) return null;
  if (/^[[{]/.test(s)) { try { const v = JSON.parse(s); return Array.isArray(v) ? { ids: v } : v; } catch (_) { return null; } }
  if (/^[\w.[\]%+-]+=/.test(s)) { const o = {}; for (const [k, v] of new URLSearchParams(s)) o[k.replace(/\[\]$/, '')] = v; return o; }
  return null;
}
/** What a request deletes: { ids, base: the address without them }, or null when it deletes nothing. type: Document, XHR, Image … */
function deletes({ method, url, body = '', type = '' }) {
  let u; try { u = new URL(url); } catch (_) { return null; }
  if (method === 'OPTIONS' || method === 'HEAD' || (method === 'GET' && type !== 'Document')) return null;
  const data = bodyOf(body), graph = data && typeof data.query === 'string' ? data.query : '';
  const gone = method === 'DELETE' || (data && /^delete$/i.test(String(data._method || ''))) || REMOVES.test(u.pathname) || (method !== 'GET' && REMOVES.test(u.search)) || new RegExp(`\\bmutation\\b[^{]*\\{\\s*(\\w+\\s*:\\s*)?${VERB}`, 'i').test(graph);
  if (!gone || SESSION.test(u.pathname)) return null;
  const parts = partsOf(url), left = parts.filter((p) => !REMOVES.test('/' + p + '/')), last = left[left.length - 1] || '';
  const named = [...idsIn(Object.fromEntries(u.searchParams)), ...(data ? idsIn(graph ? data.variables || {} : data) : [])].flatMap(([, x]) => x.split(',')).map((x) => x.trim()).filter((x) => x && !parts.includes(x));
  // The record is the last part of the address; an id further to the left only says where it is ("/tasks/5/favourite").
  return { ids: [...new Set(isId(last) ? [last, ...named] : named)], base: baseOf(isId(last) ? left.slice(0, -1) : left) };
}

/**
 * What a write made: own (ids of new records) and under (ids it put into the collection at `base`: a member, a product
 * in a cart). An id that is in the address or that the request names as the record's own is no new record.
 */
function made({ url, sent = null, answer = null, location = '' }) {
  const parts = partsOf(url), words = parts.filter((p) => !isId(p) && !ACTION.test(p)), name = words[words.length - 1] || '', one = model.singular(name);
  const own = new Set(), under = new Set();
  if (LOOKUP.test(name) || SESSION.test('/' + name)) return { own, under, base: baseOf(parts) };
  const old = new Set([...parts.filter(isId), ...['id', '_id', 'uuid'].map((k) => sent && sent[k]).filter((x) => x !== undefined && x !== null).map(String)]);
  const put = (v) => { if (v !== undefined && v !== null && v !== '' && !old.has(String(v))) own.add(String(v)); };
  const take = (o) => {
    if (!o || typeof o !== 'object') return;
    const id = plan.idOf(o, { name, location }); put(id);
    if (id === undefined || old.has(String(id))) return;
    for (const x of [o, o.data, o.result, o.item, o.metadata, o[one]]) if (x && typeof x === 'object' && !Array.isArray(x) && plan.idOf(x, { name }) === id) for (const [k, v] of Object.entries(x)) if (OWN_CODE.test(k) && typeof v === 'string') put(v);
  };
  if (sent && typeof sent.query === 'string') { if (/\bmutation\b/.test(sent.query)) for (const v of Object.values((answer && answer.data) || {})) { take(v); if (v && typeof v === 'object') Object.values(v).forEach(take); } } else if (Array.isArray(answer)) { if (sent) answer.forEach(take); } else {
    take(answer || {});
    // An answer with the whole collection (a cart): each of its records.
    for (const [k, v] of Object.entries(answer || {})) if (Array.isArray(v) && (k === name || model.singular(k) === one)) v.forEach(take);
  }
  if (!sent || typeof sent.query !== 'string' || /\bmutation\b/.test(sent.query)) for (const [k, v] of [...idsIn(sent), ...idsIn(answer)]) if (!old.has(v) && !parts.includes(v) && (!own.size || k.replace(/[_-]?(id|ids)$/i, '').toLowerCase() === one.toLowerCase())) under.add(v);
  return { own, under, base: baseOf(parts) };
}

/**
 * allow: ids the replay may delete too (data prepared for it); steps: the recorded steps, whose own addresses name
 * records of the run; tag: what the names of the replay's own records begin with; signedIn: it started signed in.
 */
function create({ url, allow = [], steps = [], tag = '', signedIn = false }) {
  const own = new Set(allow.map(String)), under = new Set(), reading = new Set(), trouble = new Set();
  for (const s of steps) if (s.kind === 'page' && s.call.name === 'goto') { const p = partsOf(s.call.args[0]).pop() || ''; if (isId(p)) own.add(p); }
  let sure = 0, held = '', blind = 0; // blind: writes that were accepted and whose answers named no record
  const learn = (w) => { const m = made(w); for (const i of m.own) own.add(i); for (const i of m.under) under.add(m.base + ' ' + i); if (!m.own.size && !m.under.size) blind++; };
  return {
    /**
     * The step acts on something that bears the name of the replay's own record: what it, or the question that follows
     * it, deletes is its own too. Asked only where the application does not say what it made.
     */
    sure() { sure = 3; },
    step(goto = false) { sure = goto ? 0 : Math.max(0, sure - 1); },
    /** Why a request may not go out, or ''. req: { method, url, body, type } */
    async check(req) {
      const x = sameSite(req.url, url) ? deletes(req) : null;
      if (!x || !x.ids.length) return '';
      if (held) return held;
      await Promise.race([Promise.allSettled([...reading]), new Promise((r) => { setTimeout(r, 2000).unref(); })]);
      if (x.ids.every((i) => own.has(i) || under.has(x.base + ' ' + i) || (tag && i.toLowerCase().includes(tag.toLowerCase())))) return '';
      if (sure && blind) return '';
      held = `the step would have deleted a record this replay did not make (${req.method} ${new URL(req.url).pathname.slice(0, 80)}), so the request was held back`;
      return held;
    },
    /** Why the replay has to stop, or ''. */
    held: () => held,
    trouble: () => [...trouble],
    /** Reads what the replay makes from the answers to its own writes. */
    watch(page) {
      page.on('response', (r) => {
        try {
          const q = r.request(), method = q.method(), at = r.url(), code = r.status();
          if (/^(GET|HEAD|OPTIONS)$/.test(method) || !sameSite(at, url)) return;
          if (code >= 500 || code === 429 || (code === 401 && signedIn)) trouble.add(`HTTP ${code} to ${method} /${partsOf(at).map((s) => (isId(s) ? '{id}' : s)).join('/')}`);
          if (code >= 400 || method === 'DELETE') return;
          const h = r.headers(), w = { url: at, sent: bodyOf(q.postData()), location: h.location || '' };
          if (!/json/i.test(h['content-type'] || '')) return learn(w);
          const p = r.text().then((t) => { if (t.length < 2e6) learn({ ...w, answer: JSON.parse(t) }); }).catch(() => { /* gone with its page, or not JSON */ }).finally(() => reading.delete(p));
          reading.add(p);
        } catch (_) { /* the page is gone */ }
      });
    },
  };
}

module.exports = { create, deletes, made };
