// How the app reads the schemas and request bodies of a specification: references, allOf, "X or null", and which media
// type a request takes. Used by the catalogue, the test techniques, the test data and everything that sends a request.

const unref = (k) => { let s = k; try { s = decodeURIComponent(k); } catch (_) { /* a plain % */ } return s.replace(/~1/g, '/').replace(/~0/g, '~'); };
/** Follows a local $ref such as "#/components/schemas/Order". External references are left as they are. */
function deref(doc, node, seen = new Set()) {
  if (!node || typeof node !== 'object' || typeof node.$ref !== 'string' || !node.$ref.startsWith('#/')) return node;
  if (seen.has(node.$ref)) return {};
  seen.add(node.$ref);
  return deref(doc, node.$ref.slice(2).split('/').reduce((o, k) => (o ? o[unref(k)] : undefined), doc) || {}, seen);
}

const merge = (parts, own) => {
  const all = [...parts, own], out = Object.assign({}, ...all);
  const props = all.filter((x) => x.properties);
  if (props.length) out.properties = Object.assign({}, ...props.map((x) => x.properties));
  const required = all.flatMap((x) => (Array.isArray(x.required) ? x.required : []));
  if (required.length) out.required = [...new Set(required)];
  return out;
};
const isNull = (s) => !!s && (s.type === 'null' || (Array.isArray(s.enum) && s.enum.length === 1 && s.enum[0] === null) || s.const === null);
/** Alternatives of a schema without the one that only says null. */
const alternatives = (doc, s) => [...(s.oneOf || []), ...(s.anyOf || [])].map((raw) => ({ raw, s: deref(doc, raw) || {} })).filter((x) => !isNull(x.s));

/**
 * A schema ready to read: the reference followed, allOf merged with everything it says (not only properties), one type
 * instead of ["string", "null"], const as an enum, and "X or null" written with anyOf as X that may be null.
 */
function flat(doc, schema, depth = 0) {
  let s = deref(doc, schema) || {};
  if (typeof s !== 'object' || depth > 12) return {};
  if (Array.isArray(s.allOf)) { const { allOf, ...own } = s; s = merge(allOf.map((x) => flat(doc, x, depth + 1)), own); }
  const alts = s.oneOf || s.anyOf ? alternatives(doc, s) : [];
  if (alts.length === 1) {
    const { oneOf, anyOf, ...own } = s, hadNull = (oneOf || []).length + (anyOf || []).length > 1;
    s = merge([flat(doc, alts[0].raw, depth + 1)], own);
    if (hadNull) s.nullable = true;
  }
  if (Array.isArray(s.type)) { const t = s.type.filter((x) => x !== 'null'); s = { ...s, type: t[0] || 'null', ...(t.length < s.type.length ? { nullable: true } : {}) }; }
  if ('const' in s && !s.enum) s = { ...s, enum: [s.const] };
  if (!s.type && s.properties) s = { ...s, type: 'object' };
  return s;
}

/**
 * A field the application fills itself. Often one schema describes both what is sent and what comes back, without
 * readOnly, and only the name or the words tell: `created`, "You cannot change this value." A field that cannot be
 * changed later is still sent when the record is made.
 */
const STAMP = /^(?:last_?)?(?:created|updated|deleted|modified|changed)_?(?:at|by|on|date|time|timestamp)?$/i;
const FILLED = /\b(?:cannot|can not|can't) (?:be )?(?:change|set|modif|edit)|\bread[- ]?only\b|\bonly (?:be )?read\b|\bsystem[- ]controlled\b|\b(?:set|calculated|computed|generated) (?:by the (?:server|system|application)|per|automatically)\b|\bonly (?:be )?(?:present|populated|returned) when\b/i;
const LATER = /\b(?:after|afterwards|later|once|anymore)\b/i;
const byServer = (name, s) => { const d = String((s && s.description) || ''); return !!s && (s.readOnly === true || STAMP.test(name) || (FILLED.test(d) && !LATER.test(d))); };
/** True for an object (or a list of objects) with an id of its own: another record, not a part of this one. */
const isRecord = (doc, s) => { const o = s && s.type === 'array' ? flat(doc, s.items) : s; return !!(o && o.properties && o.properties.id); };

/* ------------------------------------------------ request bodies ------------------------------------------------ */
const FORM = 'application/x-www-form-urlencoded', MULTI = 'multipart/form-data';
const isJson = (t) => /[/+]json\b/i.test(t) || /^(\*|application)\/\*/.test(t); // "anything" takes JSON too
const isFile = (s) => !!s && (s.type === 'file' || s.format === 'binary' || !!s.contentMediaType);

/** What an operation takes as its body, or null: { type, schema, required, deep, files }. JSON is chosen where there is a choice. */
function requestBody(doc, op, shared = []) {
  if (op.requestBody) {
    const rb = deref(doc, op.requestBody) || {}, content = rb.content || {}, types = Object.keys(content);
    if (!types.length) return null;
    const type = types.find((t) => /^application\/json\b/i.test(t)) || types.find(isJson) || types.find((t) => /^application\/x-www-form-urlencoded/i.test(t)) || types.find((t) => /^multipart\/form-data/i.test(t)) || types[0];
    const c = content[type] || {}, wild = type.includes('*'), form = type.toLowerCase().startsWith(FORM) || type.toLowerCase().startsWith(MULTI);
    const props = form ? flat(doc, c.schema).properties || {} : {};
    return {
      type: wild ? 'application/json' : type, schema: c.schema || null, required: !!rb.required,
      deep: Object.entries(c.encoding || {}).filter(([, e]) => e && e.style === 'deepObject').map(([k]) => k),
      files: Object.keys(props).filter((k) => { const p = flat(doc, props[k]); return isFile(p) || (p.type === 'array' && isFile(flat(doc, p.items))); }),
    };
  }
  const ps = [...(op.parameters || []), ...shared].map((x) => deref(doc, x)).filter(Boolean);
  const body = ps.find((x) => x.in === 'body'), form = ps.filter((x) => x.in === 'formData' && x.name);
  const takes = op.consumes || doc.consumes || [];
  if (body) return { type: takes.find((t) => isJson(t) && !t.includes('*')) || (takes.length && !takes.some(isJson) ? takes[0] : 'application/json'), schema: body.schema || null, required: !!body.required, deep: [], files: [] };
  if (!form.length) return null;
  const files = form.filter((x) => x.type === 'file').map((x) => x.name);
  return {
    type: files.length || (takes.some((t) => t.startsWith(MULTI)) && !takes.some((t) => t.startsWith(FORM))) ? MULTI : FORM, required: form.some((x) => x.required), deep: [], files,
    schema: { type: 'object', properties: Object.fromEntries(form.map(({ name, in: _in, required: _r, ...s }) => [name, s])), required: form.filter((x) => x.required).map((x) => x.name) },
  };
}

/** The pairs of a form. A property the specification calls deepObject is written with brackets: items[0][price]=5. */
function pairs(body, deep = []) {
  const out = /** @type {Array<[string, string]>} */ ([]);
  const brackets = (k, v) => { if (v === undefined || v === null) return; if (typeof v === 'object') Object.entries(v).forEach(([i, x]) => brackets(`${k}[${i}]`, x)); else out.push([k, String(v)]); };
  for (const [k, v] of Object.entries(body || {})) {
    if (v === undefined || v === null) continue;
    if (deep.includes(k)) brackets(k, v);
    else if (Array.isArray(v)) v.forEach((x) => out.push([k, x && typeof x === 'object' ? JSON.stringify(x) : String(x)]));
    else out.push([k, typeof v === 'object' ? JSON.stringify(v) : String(v)]);
  }
  return out;
}

/**
 * A body as it goes over the wire: { body, headers }. how: { type, deep, files } (an endpoint of the catalogue carries it
 * as contentType, deep and files); a Content-Type in `given` wins. A text is sent as it is.
 */
function encode(value, how = {}, given = {}) {
  if (value === undefined) return { body: undefined, headers: {} };
  const own = Object.entries(given || {}).find(([k]) => k.toLowerCase() === 'content-type');
  const type = String((own && own[1]) || how.type || 'application/json'), h = own ? {} : { 'Content-Type': type };
  // A form given as a JSON text is still a form.
  if (typeof value === 'string' && /^\s*\{/.test(value) && [FORM, MULTI].some((t) => type.toLowerCase().startsWith(t))) { try { value = JSON.parse(value); } catch (_) { /* sent as it is */ } }
  if (typeof value === 'string') return { body: value, headers: type.startsWith(MULTI) && !own ? { 'Content-Type': 'text/plain' } : h };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (type.toLowerCase().startsWith(FORM)) return { body: new URLSearchParams(pairs(value, how.deep)).toString(), headers: h };
    if (type.toLowerCase().startsWith(MULTI) && !/boundary=/i.test(type)) {
      const f = new FormData();
      for (const [k, v] of pairs(value, how.deep)) if ((how.files || []).includes(k)) f.append(k, new Blob([v]), 'test.txt'); else f.append(k, v);
      return { body: f, headers: {}, drop: true }; // fetch writes the header, with the boundary
    }
  }
  return { body: JSON.stringify(value), headers: h };
}
/** The headers of a request with an encoded body: for multipart a Content-Type given by hand must not stay, it has no boundary. */
const withBody = (headers, enc) => ({ ...(enc.drop ? Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== 'content-type')) : headers), ...enc.headers });
/** How the catalogue keeps it; nothing for plain JSON. */
const wire = (b) => (b && (!isJson(b.type) || b.type !== 'application/json') ? { contentType: b.type, ...(b.deep.length ? { deep: b.deep } : {}), ...(b.files.length ? { files: b.files } : {}) } : {});
const howOf = (e) => ({ type: (e && e.contentType) || '', deep: (e && e.deep) || [], files: (e && e.files) || [] });

module.exports = { FORM, MULTI, alternatives, byServer, deref, encode, flat, howOf, isJson, isRecord, requestBody, wire, withBody };
