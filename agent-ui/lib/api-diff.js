// What a new version of an API breaks for those who already use it: two OpenAPI 3 or Swagger 2 documents compared, with
// no model. A request is judged from the side of the caller who sends it (a new required field breaks them, a new optional
// one does not), a response from the side of the caller who reads it (a removed field breaks them, a new one does not).
// Used by Tools > Rescan (lib/tools.js) and Checks on push (lib/push-checks.js).
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];
const MAX_DEPTH = 12;
const str = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
const list = (a) => a.map(str).join(', ');

const isSpec = (doc) => !!doc && typeof doc === 'object' && (typeof doc.openapi === 'string' || String(doc.swagger || '') === '2.0' || doc.swagger === 2) && !!doc.paths && typeof doc.paths === 'object';

function follow(doc, node) {
  for (let i = 0; node && typeof node === 'object' && typeof node.$ref === 'string' && i < 20; i++) {
    if (!node.$ref.startsWith('#/')) return {};
    node = node.$ref.slice(2).split('/').reduce((o, k) => (o && typeof o === 'object' ? o[decodeURIComponent(k).replace(/~1/g, '/').replace(/~0/g, '~')] : undefined), doc);
  }
  return node && typeof node === 'object' ? node : {};
}

/** One schema with its allOf parts merged: types (without null), nullable, enum, props, required, limits, variants. */
function shape(doc, schema, depth = 0) {
  const s = follow(doc, schema);
  /** @type {any} */
  const out = { types: null, nullable: false, enum: null, props: {}, required: new Set(), items: null, extra: undefined, limits: {}, variants: '', readOnly: !!s.readOnly, writeOnly: !!s.writeOnly, deprecated: !!s.deprecated };
  const add = (p) => {
    if (p.types) out.types = out.types ? out.types.filter((t) => p.types.includes(t)) : p.types;
    out.nullable = out.nullable || p.nullable;
    if (p.enum) out.enum = out.enum ? out.enum.filter((x) => p.enum.some((y) => str(y) === str(x))) : p.enum;
    Object.assign(out.props, p.props); for (const r of p.required) out.required.add(r);
    if (p.items) out.items = p.items;
    if (p.extra !== undefined) out.extra = p.extra;
    Object.assign(out.limits, p.limits); if (p.variants) out.variants += p.variants;
    if (p.format) out.format = p.format;
  };
  if (depth < MAX_DEPTH) for (const part of Array.isArray(s.allOf) ? s.allOf : []) add(shape(doc, part, depth + 1));
  let types = s.type === undefined ? null : Array.isArray(s.type) ? s.type : [s.type];
  const nullable = s.nullable === true || s['x-nullable'] === true || !!(types && types.includes('null')) || !!(Array.isArray(s.enum) && s.enum.includes(null));
  if (types) types = types.filter((t) => t !== 'null');
  if (!types && s.properties) types = ['object'];
  const limits = {};
  for (const k of ['minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern', 'multipleOf', 'minProperties', 'maxProperties']) if (s[k] !== undefined) limits[k] = s[k];
  // 3.0 says "exclusiveMinimum: true" beside minimum, 3.1 gives the number itself.
  for (const [ex, k] of [['exclusiveMinimum', 'minimum'], ['exclusiveMaximum', 'maximum']]) if (typeof s[ex] === 'number') { limits[ex] = s[ex]; } else if (s[ex] === true && s[k] !== undefined) { limits[ex] = s[k]; delete limits[k]; }
  // oneOf / anyOf: "X or null" is a nullable X; real alternatives are only compared as a whole.
  const alts = [...(Array.isArray(s.oneOf) ? s.oneOf : []), ...(Array.isArray(s.anyOf) ? s.anyOf : [])];
  const real = alts.filter((a) => !(a && a.type === 'null'));
  if (alts.length && depth < MAX_DEPTH) {
    if (real.length < alts.length) out.nullable = true;
    if (real.length === 1) add(shape(doc, real[0], depth + 1)); else out.variants = JSON.stringify(real.map((a) => (a && a.$ref ? a.$ref : a)));
  }
  add({ types: types && types.length ? types : null, nullable, enum: Array.isArray(s.enum) ? s.enum.filter((x) => x !== null) : 'const' in s ? [s.const] : null, props: s.properties || {}, required: Array.isArray(s.required) ? s.required : [], items: s.items || null, extra: s.additionalProperties, limits, variants: '', format: s.format });
  return out;
}

const refName = (s) => (s && typeof s.$ref === 'string' ? s.$ref.split('/').pop() : '');
const typeText = (x) => (x.types ? x.types.join(' or ') : 'any type');
/** Lower limits get stricter when they grow, upper ones when they shrink. */
const LIMITS = { minLength: 1, minimum: 1, exclusiveMinimum: 1, minItems: 1, minProperties: 1, maxLength: -1, maximum: -1, exclusiveMaximum: -1, maxItems: -1, maxProperties: -1 };

/**
 * Compares two schemas. dir: 'request' | 'response'. say(level, text) gets each change; at: the field, "" at the top.
 * Two named schemas inside are not entered but given to link(a, b): schemas refer to each other in circles, and following
 * every way through them would never end. compare() takes each pair once.
 */
function schemas(A, a, B, b, dir, say, link, at = '', depth = 0) {
  if (depth > MAX_DEPTH) return;
  if (depth && refName(a) && refName(b)) { link(a, b); return; }
  const x = shape(A, a), y = shape(B, b), req = dir === 'request';
  // The name of the schema and the field in it: the same change of a shared schema reads the same in every operation.
  const root = refName(b) || refName(a), field = at ? `"${at}"` : root ? root : req ? 'the request body' : 'the response';
  const breaking = (t) => say('breaking', t), other = (t) => say('other', t);

  if (x.variants !== y.variants) other(`${field}: the alternatives (oneOf / anyOf) changed; check them by hand`);
  if (x.types && y.types) {
    const fits = (from, to) => from.every((t) => to.includes(t) || (t === 'integer' && to.includes('number')));
    // The caller sends the old type (must still be taken); the caller reads by the old type (nothing else may come).
    if (!(req ? fits(x.types, y.types) : fits(y.types, x.types))) { breaking(`${field}: the type changed from ${typeText(x)} to ${typeText(y)}`); return; }
    if (x.types.join() !== y.types.join()) other(`${field}: the type changed from ${typeText(x)} to ${typeText(y)}`);
  } else if (!x.types !== !y.types && !x.variants && !y.variants) {
    // Any type is wider than one type: it breaks a sender when it narrows, a reader when it widens.
    if (req ? !x.types : !y.types) breaking(`${field}: the type changed from ${typeText(x)} to ${typeText(y)}`); else other(`${field}: the type changed from ${typeText(x)} to ${typeText(y)}`);
  }
  if (x.format !== y.format && x.types && y.types && !(x.types.includes('object'))) other(`${field}: the format changed from ${x.format || 'none'} to ${y.format || 'none'}`);
  if (x.nullable !== y.nullable) {
    if (req ? x.nullable : y.nullable) breaking(`${field}: ${req ? 'null is no longer accepted' : 'can now be null'}`); else other(`${field}: ${req ? 'null is now accepted' : 'is no longer null'}`);
  }
  if (x.enum || y.enum) {
    const has = (l, v) => l.some((w) => str(w) === str(v));
    const gone = x.enum && y.enum ? x.enum.filter((v) => !has(y.enum, v)) : [], fresh = x.enum && y.enum ? y.enum.filter((v) => !has(x.enum, v)) : [];
    if (gone.length) (req ? breaking : other)(`${field}: the value ${list(gone)} ${req ? 'is no longer accepted' : 'is no longer returned'}`);
    if (fresh.length) other(`${field}: the new value ${list(fresh)}${req ? '' : ' can come back; a caller with a closed list must learn it'}`);
    if (!x.enum && y.enum) (req ? breaking : other)(`${field}: only these values are ${req ? 'accepted' : 'returned'} now: ${list(y.enum.slice(0, 12))}`);
    if (x.enum && !y.enum) other(`${field}: the list of allowed values is gone`);
  }
  for (const [k, sign] of Object.entries(LIMITS)) {
    const f = x.limits[k], t = y.limits[k];
    if (f === t) continue;
    const stricter = t !== undefined && (f === undefined || (t - f) * sign > 0);
    // A lower limit of 0 where there was none forbids nothing for lengths and counts.
    if (f === undefined && t === 0 && /^min(Length|Items|Properties)$/.test(k)) continue;
    (req && stricter ? breaking : other)(`${field}: ${k} ${f === undefined ? `${t} is new` : t === undefined ? `${f} is gone` : `changed from ${f} to ${t}`}`);
  }
  for (const k of ['pattern', 'multipleOf']) if (x.limits[k] !== y.limits[k]) (req && y.limits[k] !== undefined ? breaking : other)(`${field}: ${k} ${x.limits[k] === undefined ? `${y.limits[k]} is new` : y.limits[k] === undefined ? 'is gone' : `changed from ${x.limits[k]} to ${y.limits[k]}`}`);

  const sub = (k) => (at ? `${at}.${k}` : root ? `${root}.${k}` : k);
  const names = new Set([...Object.keys(x.props), ...Object.keys(y.props)]);
  for (const k of names) {
    const inA = Object.hasOwn(x.props, k), inB = Object.hasOwn(y.props, k), name = `"${sub(k)}"`;
    const p = inA ? shape(A, x.props[k]) : null, q = inB ? shape(B, y.props[k]) : null;
    // A read-only field is no part of a request, a write-only one no part of a response.
    const out = (z) => z && (req ? z.readOnly : z.writeOnly);
    if ((!inA || out(p)) && (!inB || out(q))) continue;
    if (!inB || (out(q) && !out(p))) {
      if (!req) breaking(`${name}: the field is gone`);
      else if (y.extra === false) breaking(`${name}: the field is gone and no other fields are accepted`);
      else other(`${name}: the field is gone; what callers send in it is ignored or refused`);
      continue;
    }
    if (!inA || (out(p) && !out(q))) { if (req && y.required.has(k)) breaking(`${name}: a new required field`); else other(`${name}: a new ${req ? 'optional ' : ''}field`); continue; }
    if (x.required.has(k) !== y.required.has(k)) {
      if (req) (y.required.has(k) ? breaking : other)(`${name}: is ${y.required.has(k) ? 'now required' : 'no longer required'}`);
      else (y.required.has(k) ? other : breaking)(`${name}: ${y.required.has(k) ? 'is now always there' : 'can now be missing'}`);
    }
    if (!p.deprecated && q.deprecated) other(`${name}: is now deprecated`);
    schemas(A, x.props[k], B, y.props[k], dir, say, link, sub(k), depth + 1);
  }
  if (req && x.extra !== false && y.extra === false && Object.keys(y.props).length) other(`${field}: fields that are not described are now refused`);
  if (x.items && y.items) schemas(A, x.items, B, y.items, dir, say, link, `${at || root || 'the list'}[]`, depth + 1);
  if (x.extra && y.extra && typeof x.extra === 'object' && typeof y.extra === 'object') schemas(A, x.extra, B, y.extra, dir, say, link, `${at || root || 'the map'}.*`, depth + 1);
}

/** compare(a, b, dir, say, at): the changes of two schemas and of every named pair they reach; each pair is worked out once. */
function comparer(A, B) {
  const done = new Map();
  const pair = (a, b, dir) => {
    const key = `${dir} ${a.$ref} ${b.$ref}`;
    let r = done.get(key);
    if (!r) { r = { key, changes: [], next: [] }; done.set(key, r); schemas(A, a, B, b, dir, (l, t) => r.changes.push([l, t]), (x, y) => r.next.push([x, y])); }
    return r;
  };
  return (a, b, dir, say, at = '') => {
    const queue = [], seen = new Set();
    if (refName(a) && refName(b)) queue.push([a, b]); else schemas(A, a, B, b, dir, say, (x, y) => queue.push([x, y]), at);
    while (queue.length) {
      const [x, y] = queue.pop(), r = pair(x, y, dir);
      if (seen.has(r.key)) continue;
      seen.add(r.key); for (const [l, t] of r.changes) say(l, t); queue.push(...r.next);
    }
  };
}

/** The operations of a document in one form for 2.0 and 3.x, by "METHOD /path/{}". */
function operations(doc) {
  const v2 = !!doc.swagger, base = v2 ? String(doc.basePath || '').replace(/\/$/, '') : '';
  const out = new Map();
  for (const [p, item0] of Object.entries(doc.paths || {})) {
    if (!p.startsWith('/')) continue;
    const item = follow(doc, item0);
    for (const m of METHODS) {
      const op = item[m];
      if (!op || typeof op !== 'object') continue;
      const names = [...p.matchAll(/\{([^}]+)\}/g)].map((x) => x[1]);
      /** @type {any} */
      const o = { label: `${m.toUpperCase()} ${base}${p}`, deprecated: !!op.deprecated, params: new Map(), body: null, responses: {}, secured: null };
      const all = new Map(); // the parameters of an operation replace those of its path
      for (const raw of [...(item.parameters || []), ...(op.parameters || [])]) { const q = follow(doc, raw); if (q.name && q.in) all.set(q.in + ' ' + q.name, q); }
      const form = [];
      for (const q of all.values()) {
        if (q.in === 'body') { o.body = { required: !!q.required, content: Object.fromEntries((op.consumes || doc.consumes || ['application/json']).map((t) => [t, q.schema || {}])) }; continue; }
        if (q.in === 'formData') { form.push(q); continue; }
        if (/^(accept|content-type|authorization)$/i.test(q.name) && q.in === 'header') continue;
        const schema = q.schema || (q.content ? (Object.values(q.content)[0] || {}).schema : q) || {};
        // A path parameter is its place in the address: its name is nothing the caller sees.
        const at = q.in === 'path' ? names.indexOf(q.name) : -1;
        o.params.set(q.in === 'path' ? `path #${at}` : `${q.in} ${q.in === 'header' ? q.name.toLowerCase() : q.name}`, { name: q.name, in: q.in, required: !!q.required || q.in === 'path', schema: v2 ? { type: q.type, enum: q.enum, format: q.format, items: q.items, minimum: q.minimum, maximum: q.maximum, minLength: q.minLength, maxLength: q.maxLength, pattern: q.pattern } : schema });
      }
      if (form.length) o.body = { required: form.some((q) => q.required), content: { [(op.consumes || doc.consumes || ['application/x-www-form-urlencoded'])[0]]: { type: 'object', properties: Object.fromEntries(form.map((q) => [q.name, { type: q.type, enum: q.enum, format: q.format, items: q.items }])), required: form.filter((q) => q.required).map((q) => q.name) } } };
      if (op.requestBody) { const rb = follow(doc, op.requestBody); o.body = { required: !!rb.required, content: Object.fromEntries(Object.entries(rb.content || {}).map(([t, c]) => [t.toLowerCase().split(';')[0].trim(), (c && c.schema) || {}])) }; }
      for (const [code, raw] of Object.entries(op.responses || {})) {
        const r = follow(doc, raw);
        o.responses[code] = v2 ? (r.schema ? Object.fromEntries((op.produces || doc.produces || ['application/json']).map((t) => [t, r.schema])) : {})
          : Object.fromEntries(Object.entries(r.content || {}).map(([t, c]) => [t.toLowerCase().split(';')[0].trim(), (c && c.schema) || {}]));
      }
      const sec = op.security !== undefined ? op.security : doc.security;
      o.secured = Array.isArray(sec) && sec.length > 0 && !sec.some((s) => s && !Object.keys(s).length);
      out.set(`${m.toUpperCase()} ${(base + p).replace(/\{[^}]+\}/g, '{}')}`, o);
    }
  }
  return out;
}

/**
 * before, after: the parsed documents. Returns { breaking, other: [{ text, where: ['GET /orders', ...] }], operations }.
 * The same change in many operations (a shared schema) is one entry with all of them.
 */
function diff(before, after) {
  if (!isSpec(before) || !isSpec(after)) throw new Error('not an OpenAPI 3 or Swagger 2 document');
  const A = operations(before), B = operations(after), compare = comparer(before, after);
  const found = { breaking: new Map(), other: new Map() };
  const say = (where) => (level, text) => { const m = found[level]; if (!m.has(text)) m.set(text, new Set()); m.get(text).add(where); };
  for (const [k, a] of A) {
    const b = B.get(k);
    if (!b) { say(a.label)('breaking', 'the operation is gone' + (a.deprecated ? ' (it was deprecated)' : '')); continue; }
    const put = say(b.label);
    if (!a.deprecated && b.deprecated) put('other', 'the operation is now deprecated');
    if (!a.secured && b.secured) put('breaking', 'a sign-in is now required'); else if (a.secured && !b.secured) put('other', 'a sign-in is no longer required');
    for (const [pk, p] of a.params) {
      const q = b.params.get(pk), name = `${p.in} parameter "${p.name}"`;
      if (!q) { if (p.in !== 'path') put('other', `${name}: is gone; what callers send in it is ignored or refused`); continue; }
      if (!p.required && q.required) put('breaking', `${name}: is now required`); else if (p.required && !q.required) put('other', `${name}: is no longer required`);
      compare(p.schema, q.schema, 'request', put, `${p.in} parameter ${q.name}`);
    }
    for (const [pk, q] of b.params) if (!a.params.has(pk) && q.in !== 'path') put(q.required ? 'breaking' : 'other', `${q.in} parameter "${q.name}": is new${q.required ? ' and required' : ''}`);
    if (!a.body && b.body) put(b.body.required ? 'breaking' : 'other', `a request body is new${b.body.required ? ' and required' : ''}`);
    else if (a.body && !b.body) put('other', 'the request body is gone; what callers send in it is ignored or refused');
    else if (a.body && b.body) {
      if (!a.body.required && b.body.required) put('breaking', 'the request body is now required');
      for (const [t, s] of Object.entries(a.body.content)) { if (!(t in b.body.content)) { if (!('*/*' in b.body.content)) put('breaking', `the request body is no longer accepted as ${t}`); } else compare(s, b.body.content[t], 'request', put); }
    }
    const ok = (o) => Object.keys(o.responses).filter((c) => /^2/.test(c));
    for (const [code, content] of Object.entries(a.responses)) {
      const now = b.responses[code];
      if (!now) { if (/^2/.test(code)) put('breaking', `the answer ${code} is gone${ok(b).length ? ` (now ${ok(b).join(', ')})` : ''}`); else put('other', `the answer ${code} is no longer described`); continue; }
      for (const [t, s] of Object.entries(content)) { if (!(t in now)) { if (!('*/*' in now)) put('breaking', `the answer ${code} no longer comes as ${t}`); } else compare(s, now[t], 'response', put); }
    }
    for (const code of Object.keys(b.responses)) if (!a.responses[code] && code !== 'default') put('other', `the answer ${code} is new`);
  }
  for (const [k, b] of B) if (!A.has(k)) say(b.label)('other', 'a new operation');
  const rows = (m) => [...m].map(([text, where]) => ({ text, where: [...where] })).sort((x, y) => y.where.length - x.where.length);
  return { breaking: rows(found.breaking), other: rows(found.other), operations: { before: A.size, after: B.size } };
}

/** One change as a line: the operation first; many operations of a shared schema are counted. */
const line = (x) => (x.where.length > 3 ? `${x.text} (${x.where.length} operations: ${x.where.slice(0, 2).join(', ')}, …)` : `${x.where.join(', ')}: ${x.text}`);
/** What is kept with a scan or a push: the counts and the first lines. */
const brief = (d, max = 40) => ({ breaking: d.breaking.length, other: d.other.length, items: d.breaking.slice(0, max).map(line), others: d.other.slice(0, max).map(line) });

module.exports = { brief, diff, isSpec, line };
