// Wykonanie elementów pokrycia technik (lib/test-techniques.js) na żywym API — deterministycznie, bez modelu.
//
// EP/BVA wykonuje się sam: poprawne ciało żądania z ograniczeń specyfikacji, jedno pole zmienione na wartość
// elementu (albo pominięte), wysyłka i porównanie z wyrocznią. Asercja jest na STANIE, nie tylko na statusie:
// - wartość przyjęta musi być zapisana tak, jak ją wysłano (odczyt zwrotny GET <ścieżka>/{id}),
// - wartość odrzucona nie może niczego zapisać (liczność listy GET <ścieżka> przed i po),
// - 5xx to zawsze defekt (wejście niepoprawne ma dostać 4xx, nie awarię).
// DT/ST/PW potrzebują wiedzy, jak ustawić warunki i odczytać wynik — to wiązanie (bind) podaje wywołujący.
const tech = require('./test-techniques');
const { deref, encode, requestBody, withBody } = require('./schema');
const { SECRET_FIELD } = require('./secrets');

const getPath = (o, p) => String(p).split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
function setPath(o, p, v, omit) {
  const ks = String(p).split('.');
  let cur = o;
  for (const k of ks.slice(0, -1)) { if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {}; cur = cur[k]; }
  if (omit) delete cur[ks[ks.length - 1]]; else cur[ks[ks.length - 1]] = v;
}
/** Poprawne ciało żądania operacji: każde pole z wartością typową (tech.validValue). */
function validBody(fields) {
  const body = {};
  for (const f of fields) if (f.in === 'body' && f.type !== 'object' && f.type !== 'array') setPath(body, f.name, tech.validValue(f));
  return body;
}
/**
 * The fields a request cannot do without: the required ones, or, where the specification marks none, those that may not
 * be empty. Null when that leaves nothing out.
 */
function neededFields(fields) {
  const body = fields.filter((f) => f.in === 'body' && f.type !== 'object' && f.type !== 'array'), must = body.filter((f) => f.required);
  const core = must.length ? must : body.filter((f) => (f.minLength || 0) > 0 && !f.name.includes('.'));
  return core.length && core.length < body.length ? core : null;
}
/** True when nothing in the specification says what a right value looks like, so the one that was sent is a guess. */
function madeUp(f, value) {
  if (f.pattern) { try { return !new RegExp(f.pattern, 'u').test(String(value)); } catch (_) { return true; } }
  return f.example === undefined && f.default === undefined && !(f.enum && f.enum.length) && !tech.FORMAT_OK[f.format] && f.type !== 'boolean' && ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'].every((k) => f[k] === undefined);
}
/** Equal as data: one moment written in two ways is one moment. */
const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;
const same = (a, b) => (typeof a === 'number' || typeof b === 'number' ? Number(a) === Number(b)
  : typeof a === 'string' && typeof b === 'string' && MOMENT.test(a) && MOMENT.test(b) ? Date.parse(a) === Date.parse(b) : JSON.stringify(a) === JSON.stringify(b));
const good = (r) => r.status >= 200 && r.status < 300;
/** True when one schema describes both the request and the answer, so that it cannot say which fields may be sent. */
function oneSchema(o) {
  const ref = (s) => (s && (s.$ref || (Array.isArray(s.allOf) && s.allOf.length === 1 && s.allOf[0].$ref))) || '', want = ref((requestBody(o.doc, o.op, o.shared || []) || {}).schema);
  return !!want && Object.entries(o.op.responses || {}).some(([code, raw]) => {
    const r = /^2|^default$/.test(code) ? deref(o.doc, raw) || {} : {};
    return [r.schema, ...Object.values(r.content || {}).map((c) => c && c.schema)].some((s) => ref(s) === want);
  });
}

/** Klient HTTP. onCall(wpis) → numer dowodu (np. "c7"), gdy wywołujący prowadzi log wywołań. */
function client({ baseUrl, headers = {}, fetchImpl = fetch, timeoutMs = 10000, onCall = null, readOnly = false }) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return async function call(method, p, body, how) {
    if (readOnly && !['GET', 'HEAD'].includes(method)) return { status: 0, json: null, text: `the environment is read only, ${method} is not allowed`, ref: null, refused: true };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const started = Date.now();
    /** @type {any} */
    let out;
    try {
      const enc = encode(body, how || {}, headers);
      const res = await fetchImpl(base + p, { method, headers: withBody({ accept: 'application/json', ...headers }, enc), body: enc.body, signal: ctl.signal });
      const text = await res.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch (_) { /* nie JSON */ }
      out = { status: res.status, json, text: text.slice(0, 500) };
    } catch (e) { out = { status: 0, json: null, text: String(e && e.message || e) }; } finally { clearTimeout(timer); }
    out.ref = onCall ? onCall({ method, path: p, body, status: out.status, response: out.json != null ? out.json : out.text, ms: Date.now() - started }) : null;
    return out;
  };
}

const deepMerge = (a, b) => {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b;
  const out = { ...(a && typeof a === 'object' ? a : {}) };
  for (const [k, v] of Object.entries(b)) out[k] = deepMerge(out[k], v);
  return out;
};
const fillPath = (tpl, params) => {
  /** @type {string|null} */
  let missing = null;
  const p = tpl.replace(/\{([^}]+)\}/g, (_, k) => { if (params[k] === undefined) { missing = missing || k; return ''; } return encodeURIComponent(String(params[k])); });
  return missing ? { missing } : { path: p };
};

/**
 * Żądanie kontrolne: poprawne ciało (wygenerowane + baseBody od wywołującego) musi zostać przyjęte, zanim cokolwiek
 * zostanie uznane za defekt. Na prawdziwym środowisku wygenerowany wzorzec bywa odrzucony z powodów spoza
 * specyfikacji (klient musi istnieć, unikalny e-mail) — wtedy przypadki endpointu są "blocked", nie fałszywe "fail".
 */
async function control(o, ctx) {
  const key = `${o.method} ${o.path}`;
  if (ctx.controls.has(key)) return ctx.controls.get(key);
  const fp = fillPath(o.path, ctx.pathParams || {});
  let res;
  if (fp.missing) res = { ok: false, why: `path parameter "${fp.missing}" is needed (pass path_params)` };
  else {
    const fields = tech.endpointFields(o), given = (ctx.baseBody || {})[key], needed = neededFields(fields);
    const send = (body) => ctx.call(o.method, fp.path, ['GET', 'DELETE'].includes(o.method) ? undefined : body, requestBody(o.doc, o.op, o.shared) || {});
    let body = deepMerge(validBody(fields), given), r = await send(body);
    // A value made up for a field that nobody has to send must not stop the tests of the whole request.
    if (needed && r.status >= 400 && r.status !== 401 && r.status !== 429) {
      const less = deepMerge(validBody(needed), given), again = await send(less);
      if (good(again)) { body = less; r = again; }
    }
    res = r.refused ? { ok: false, why: r.text }
      : good(r) ? { ok: true, path: fp.path, body, ref: r.ref }
      : { ok: false, ref: r.ref, why: `the control request with a valid body was refused (${r.status}${r.json && (r.json.error || r.json.message) ? ': ' + String(r.json.error || r.json.message).slice(0, 120) : ''}) — pass base_body with real values for ${key}` };
  }
  ctx.controls.set(key, res);
  return res;
}

/** Jeden element EP/BVA. */
async function runField(item, ctx) {
  const { docs, call, readBack } = ctx;
  const o = tech.findOperation(docs, item.endpoint);
  if (!o) return { verdict: 'skip', why: `${item.endpoint} not in the specification` };
  const fields = tech.endpointFields(o);
  const f = fields.find((x) => x.name === item.field);
  if (!f) return { verdict: 'skip', why: `field ${item.field} not found` };
  const ctl = await control(o, ctx);
  if (!ctl.ok) return { verdict: 'blocked', why: ctl.why, calls: ctl.ref ? [ctl.ref] : [] };
  const calls = [];
  const track = async (...a) => { const r = await call(...a); if (r.ref) calls.push(r.ref); return r; };
  const key = `${o.method} ${o.path}`, own = (ctx.baseBody || {})[key], given = getPath(own, item.field), name = `${key}#${item.field}`;
  const value = item.label === 'valid' && given !== undefined ? given : item.value; // a real value beats a made-up one
  const how = requestBody(o.doc, o.op, o.shared) || {}, noBody = ['GET', 'DELETE'].includes(o.method);
  /** The control request with this field set to v, or without it. */
  const request = async (v, omit = false) => {
    const body = JSON.parse(JSON.stringify(ctl.body));
    let query = '';
    if (f.in === 'query') { if (!omit) query = `?${encodeURIComponent(f.name)}=${encodeURIComponent(v)}`; } else setPath(body, item.field, v, omit);
    // An application takes an e-mail once: every request has a new one, where the e-mail itself is not under test.
    for (const x of fields) if ((x.name !== item.field || (item.label === 'valid' && !omit)) && x.in !== 'query' && x.format === 'email' && getPath(body, x.name) !== undefined && getPath(own, x.name) === undefined) setPath(body, x.name, `qa-${Date.now().toString(36)}${ctx.n = (ctx.n || 0) + 1}@example.com`);
    return { sent: f.in === 'query' ? v : getPath(body, item.field), res: await track(o.method, ctl.path + query, noBody ? undefined : body, how) };
  };
  const gets = readBack ? tech.operations(docs).filter((x) => x.method === 'GET') : [], norm = (p) => p.replace(/\/+$/, '').replace(/\{[^}]+\}/g, '{}');
  const at = o.path.replace(/\/+$/, ''), top = at.slice(at.lastIndexOf('/')), items = (p) => gets.some((x) => norm(x.path) === norm(p) + '/{}');
  // A record made under another one (POST /customers/{id}/orders) is often read at its own address, /orders/{id}.
  const home = items(at) ? ctl.path.replace(/\/+$/, '') : at.includes('{') && !top.includes('{') && items(top) ? top : '';
  /** What the application keeps in the field of the record this answer is about, or null when that cannot be read. */
  const keeps = async (r) => {
    if (!home || !r.json || r.json.id == null) return null;
    const g = await track('GET', home + '/' + encodeURIComponent(r.json.id));
    return good(g) ? { value: getPath(g.json, item.field) } : home === top || [401, 403, 429].includes(g.status) ? null : { value: undefined, gone: g.status };
  };
  /**
   * True when the kept value does not depend on what is sent: it is the same without the field, or a new one every time.
   * Asked only where one schema describes both the request and the answer, so the specification does not say which fields
   * may be sent. Elsewhere an ignored field is a defect.
   */
  const ignored = async (kept) => {
    if (f.in === 'query' || kept.gone || !oneSchema(o)) return false;
    const seen = ctx.unsent.get(name) || [];
    ctx.unsent.set(name, seen);
    const without = async (i) => { if (seen[i] === undefined) { const r = await request(null, true); seen[i] = good(r.res) ? await keeps(r.res) : null; } return seen[i]; };
    const first = await without(0);
    if (!first || first.gone) return false;
    if (same(first.value, kept.value)) return true;
    const second = first.value ? await without(1) : null;
    return !!second && !second.gone && !same(first.value, second.value);
  };
  /** Whether a made-up value of this field is taken at all. If not, a refusal says nothing about its length or range. */
  const typical = async () => {
    const v = tech.validValue(f);
    if (same(getPath(ctl.body, item.field), v)) return true;
    if (item.label === 'valid') return false;
    if (!ctx.typical.has(name)) ctx.typical.set(name, good((await request(v)).res));
    return ctx.typical.get(name);
  };
  const listOp = gets.some((x) => norm(x.path) === norm(o.path));
  const count = async () => { if (!listOp) return null; const r = await track('GET', ctl.path); return Array.isArray(r.json) ? r.json.length : Array.isArray(r.json && r.json.items) ? r.json.items.length : null; };
  const before = item.expect === 'reject' ? await count() : null;
  const { res, sent } = await request(value, item.omit);
  const out = { status: res.status, sent: item.omit ? `${item.field} omitted` : { [item.field]: value }, calls };
  const byItself = { ...out, verdict: 'skip', why: `the application fills "${item.field}" itself or ignores it: what it keeps does not depend on what is sent. The specification has one schema for the request and the answer, so it does not say which fields may be sent; ask before calling it a defect` };
  if (res.status === 429) return { ...out, verdict: 'blocked', why: 'the application limits the pace of the requests (429), which says nothing about the value: run it again later' };
  if (res.status >= 500 || res.status === 0) return { ...out, verdict: 'fail', why: `server error ${res.status} for ${item.omit ? 'a missing' : 'the'} value — invalid input must get a 4xx` };
  if (item.expect === 'reject') {
    if (good(res)) {
      const kept = item.omit ? null : await keeps(res);
      if (kept && !same(kept.value, sent) && await ignored(kept)) return byItself;
      return { ...out, verdict: 'fail', why: `accepted a value the specification forbids (${item.oracle})` };
    }
    const after = before == null ? null : await count();
    if (before != null && after != null && after > before) return { ...out, verdict: 'fail', why: `answered ${res.status} but stored a record anyway (${before} → ${after})` };
    return { ...out, verdict: 'pass' };
  }
  if (res.status === 409) return { ...out, verdict: 'blocked', why: 'refused as already there or in conflict (409), which says nothing about the value: pass base_body with other values' };
  if (!good(res)) {
    if (madeUp(f, value) && (f.pattern || !(await typical()))) return { ...out, verdict: 'blocked', why: `refused (${res.status}), but the value was made up: the specification does not say what a right one looks like. Pass one in base_body` };
    return { ...out, verdict: 'fail', why: `rejected (${res.status}) a value the specification allows (${item.oracle})` };
  }
  // A password does not come back, so what is kept cannot be compared.
  const kept = f.writeOnly || SECRET_FIELD.test(item.field.split('.').pop()) ? null : await keeps(res);
  if (kept && !same(kept.value, sent)) {
    if (await ignored(kept)) return byItself;
    const told = (x) => String(x).trim().toLowerCase(), alike = typeof sent === 'string' && typeof kept.value === 'string' && told(sent) === told(kept.value);
    return { ...out, verdict: 'fail', why: kept.gone ? `accepted ${JSON.stringify(value)}, but the new record cannot be read (${kept.gone})` : `accepted ${JSON.stringify(value)} but stored ${JSON.stringify(kept.value)}${alike ? '. Only the letter case or spaces differ, which may be on purpose: check the documentation' : ''}`, observed: kept.value };
  }
  return { ...out, verdict: 'pass' };
}

/**
 * Wykonuje elementy pokrycia po kolei (bez równoległości: odczyty licznika muszą być spójne).
 * @param {object} o { baseUrl, docs, items, headers, bind: { DT, ST, PW: async (item, {call}) => {verdict, why} }, readBack=true, fetchImpl }
 */
async function runItems({ baseUrl, docs, items, headers, bind = {}, readBack = true, fetchImpl, timeoutMs, onCall, readOnly, baseBody, pathParams } = {}) {
  const call = client({ baseUrl, headers, fetchImpl, timeoutMs, onCall, readOnly });
  const ctx = { docs, call, readBack, baseBody, pathParams, controls: new Map(), unsent: new Map(), typical: new Map() };
  const results = [];
  for (const it of items || []) {
    let r;
    try {
      if (it.expect === 'unknown') r = { verdict: 'skip', why: 'no expected result in the source (To confirm)' };
      else if (it.technique === 'EP' || it.technique === 'BVA') r = await runField(it, ctx);
      else if (bind[it.technique]) r = await bind[it.technique](it, { call, readBack });
      else r = { verdict: 'skip', why: `no binding for ${it.technique}` };
    } catch (e) { r = { verdict: 'fail', why: 'executor error: ' + String(e && e.message || e) }; }
    results.push({ id: it.id, technique: it.technique, required: it.required, ...r });
  }
  const sum = (v) => results.filter((x) => x.verdict === v).length;
  return { results, summary: { total: results.length, pass: sum('pass'), fail: sum('fail'), blocked: sum('blocked'), skip: sum('skip') } };
}

module.exports = { runItems, validBody, client, setPath, getPath, deepMerge };
