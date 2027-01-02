// Test data without a model, the part that only computes: drafts a data set from the specification, checks an edited one,
// fills its placeholders, reads the id of a created record and finds what a QA MCP run left behind. The part that sends
// requests is lib/test-data.js.
const model = require('./app-model');
const tech = require('./test-techniques');
const { FORM, MULTI, alternatives, byServer, isJson, isRecord, requestBody } = require('./schema');
const { SECRET_FIELD } = require('./secrets');

const MAX_STEPS = 20, MAX_COUNT = 100, MAX_TOTAL = 300, MAX_BODY = 50000;
const RESERVED = /^(unique|n|now|today)$/;
const PLACE = /\{\{\s*([^{}]*?)\s*\}\}/g;
const err = (m, status = 400) => Object.assign(new Error(m), { status });
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

/* ------------------------------------------------ endpoints ------------------------------------------------ */
/** The endpoint a concrete path belongs to; the one with the fewest parameters wins (/orders/export before /orders/{id}). */
function match(endpoints, method, path) {
  const s = model.segs(String(path).split('?')[0]);
  const hits = endpoints.filter((e) => {
    if (e.method !== method) return false;
    const t = model.segs(e.path);
    return t.length === s.length && t.every((x, i) => x === s[i] || model.isParam(x));
  });
  const params = (e) => model.segs(e.path).filter(model.isParam).length;
  return hits.sort((a, b) => params(a) - params(b))[0] || null;
}
/** A sign-in makes no record, though it is a POST like the others. */
const SESSION = /^(log|sign)[-_]?(in|on|out|off)$|^(authenticate|authorize|refresh([-_]?token)?|token)$/i;
/** What a catalogue can do: which endpoints create a record, and how that record is deleted and read. */
function index(endpoints) {
  const g = model.group(endpoints);
  const creates = new Map(); // endpoint -> resource
  for (const r of g.all) for (const e of r.ops.create) creates.set(e, r);
  // POST /customers/{id}/orders without a list of its own looks like an action, yet it makes an order when /orders exists.
  for (const r of g.all) for (const e of r.ops.action) {
    const name = model.label(e.path), top = g.res.get('/' + name);
    const makes = e.method === 'POST' ? e.answers !== 'message' : e.method === 'PUT' && e.answers === 'created';
    if (makes && top && top !== r && !model.shape(e.path).item) creates.set(e, { path: e.path, name, ops: { create: [e], list: [], read: [], delete: [] } });
  }
  /** { path, param, own }: own is false for /customers/{id}/orders whose orders are deleted at /orders/{id}. */
  const item = (r, kind) => {
    if (r.ops[kind][0]) return { path: r.path, param: model.segs(r.ops[kind][0].path).pop().slice(1, -1), own: true };
    if (!model.segs(r.path).some(model.isParam)) return null;
    const top = g.all.find((x) => x !== r && x.path === '/' + r.name && x.ops[kind][0]);
    return top ? { path: top.path, param: model.segs(top.ops[kind][0].path).pop().slice(1, -1), own: false } : null;
  };
  // The resources, and the records that only an address under another one makes.
  const records = [...new Set([...g.all, ...creates.values()])];
  const creatable = (r) => !!(r && r.ops.create.length && !(SESSION.test(r.name) && !item(r, 'read') && !item(r, 'delete')));
  /** The resource whose records carry this word. /tasks may only read while PUT /projects/{id}/tasks makes the tasks. */
  const maker = (word, skip = (_) => false) => records.filter((r) => creatable(r) && !skip(r) && model.singular(r.name) === model.singular(word)).sort((a, b) => model.segs(a.path).length - model.segs(b.path).length)[0];
  return { ...g, creates, records, item, creatable, maker };
}

/* ------------------------------------------------ created record ------------------------------------------------ */
/** An id that may go into a path. Dots only would leave the item: DELETE /orders/.. is DELETE /. */
const goodId = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^[^\s\x00-\x1f]{1,200}$/.test(v) && !/^\.+$/.test(v));
/** The id of the record in the answer to its creation, or undefined. name: the resource, param: of its item path. */
function idOf(json, { name = '', param = '', location = '' } = {}) {
  const one = model.singular(name);
  // {customer_gid} and {Sid} name their key by the last word: gid, sid.
  const last = (param.match(/[A-Za-z][a-z]*$/) || [''])[0].toLowerCase();
  const keys = [param, param && param[0].toLowerCase() + param.slice(1), 'id', '_id', 'ID', 'Id', 'uuid', one + 'Id', one + '_id', one + 'ID', /id$/.test(last) ? last : ''].filter(Boolean);
  const from = (o) => { for (const k of keys) if (o && typeof o === 'object' && !Array.isArray(o) && goodId(o[k])) return o[k]; return undefined; };
  let id = from(json);
  if (id === undefined && json && typeof json === 'object') for (const k of ['data', 'result', 'item', 'metadata', one]) if (id === undefined) id = from(json[k]);
  if (id === undefined && location) {
    const s = model.segs(String(location).replace(/^https?:\/\/[^/]+/, '').split(/[?#]/)[0]);
    if (s.length > 1 && model.singular(s[s.length - 2]) === one) { let v = ''; try { v = decodeURIComponent(s[s.length - 1]); } catch (_) { /* not an id */ } if (goodId(v)) id = v; }
  }
  return id;
}
const values = (v, out = new Set()) => { if (v && typeof v === 'object') Object.values(v).forEach((x) => values(x, out)); else if (v !== undefined && v !== null) out.add(String(v)); return out; };

/** True when the id was in neither the path nor the body that was sent. */
const isNew = (id, at, sent) => !values(sent).has(String(id)) && !model.segs(String(at).split('?')[0]).includes(encodeURIComponent(String(id)));

/**
 * Where a record created by `endpoint` at the concrete path `at` is deleted and read. Null for what the API cannot do.
 * A nested creation deleted elsewhere counts only when the id is new: POST /teams/3/users { userId: 5 } answers user 5,
 * who was there before.
 */
function addresses(ix, endpoint, at, id, sent) { const r = ix.creates.get(endpoint); return where({ del: ix.item(r, 'delete'), read: ix.item(r, 'read') }, at, id, sent); }
function where(items, at, id, sent) {
  const base = String(at).split('?')[0].replace(/\/+$/, ''), fresh = isNew(id, base, sent);
  const path = (i) => (!i || (!i.own && !fresh) ? null : `${i.own ? base : i.path}/${encodeURIComponent(String(id))}`);
  return { del: path(items.del), read: path(items.read) };
}

/* ------------------------------------------------ values ------------------------------------------------ */
const typeOf = (s) => (Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type) || (s.properties ? 'object' : s.items ? 'array' : 'string');
const REF = /^(.+?)(?:_id|_ids|-id|Id|Ids|ID|IDs)$/;
const FIT = /** @type {Array<[RegExp, string]>} */ ([[/phone|mobile|^tel/i, '+48600100200'], [/country/i, 'PL'], [/currency/i, 'EUR'], [/zip|postal/i, '00-001'], [/locale|language|^lang$/i, 'en'], [/colou?r/i, '#336699']]);
/** Values for a field with a pattern: the first that fits is taken. */
const TRY = ['qa', 'QA', 'Test', '1', '10', '1000', '123456789', '123456789012345678', 'https://example.com/a', 'qa@example.com', '2026-01-15', '10:00', '1.0.0', '1.00', 'PL', 'EUR', 'en-GB', '00-001', '+48600100200', '#336699', '3fa85f64-5717-4562-b3fc-2c963f66afa6', '3fa85f6457174562b3fc2c963f66afa6', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', 'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'];
const fits = (s, v) => (s.maxLength == null || v.length <= s.maxLength) && (s.minLength == null || v.length >= s.minLength) && !(s.pattern && !safeTest(s.pattern, v));
const safeTest = (p, v) => { if (String(p).length > 200) return false; try { return new RegExp(p, 'u').test(v); } catch (_) { return false; } };

/** A valid value for a text field, new in every record where the name says it should be. */
function text(name, s, note, owner = '') {
  if (s.enum && s.enum.length) return tech.validValue(s);
  const past = /birth|dob|born/i.test(name), late = /(^|[_a-z])(end|to|until|expir|due|valid)/i.test(name);
  if (s.format === 'date') return past ? '1990-01-15' : `{{today+${late ? 8 : 1}}}`;
  if (s.format === 'date-time' || (!s.format && !s.pattern && !s.enum && s.example === undefined && s.maxLength == null && tech.DATE_NAME.test(name))) return past ? '1990-01-15T10:00:00Z' : `{{today+${late ? 8 : 1}}}T10:00:00Z`;
  const ex = s.example !== undefined ? s.example : Array.isArray(s.examples) ? s.examples[0] : undefined;
  const room = s.maxLength == null ? 200 : s.maxLength;
  if ((s.format === 'email' || /e-?mail/i.test(name)) && !s.pattern && room >= 24) return 'qa-{{unique}}@example.com';
  if (s.format === 'password' || /pass(word|wd)/i.test(name)) return ex !== undefined ? ex : 'Test-{{unique}}-Aa1!';
  if (!s.format && !s.pattern && !FIT.some(([re]) => re.test(name)) && /name|title|login|code|sku|slug|label|number|subject|description|comment|message|summary|^notes?$|^text$|^content$/i.test(name)) {
    const words = ex !== undefined ? String(ex) : 'Test ' + (/^(name|title)$/i.test(name) && owner ? model.words(owner) : model.words(name)).join(' ');
    for (const v of /user|login|code|sku|slug|number/i.test(name) ? ['qa-{{unique}}', '{{unique}}'] : [`${words} {{unique}}`, '{{unique}}']) if (v.replace('{{unique}}', 'ft0000-100').length <= room) return v;
  }
  if (ex !== undefined && typeof ex !== 'object') return String(ex);
  if (s.default !== undefined && typeof s.default !== 'object') return s.default;
  if (!s.format) for (const [re, v] of FIT) if (re.test(name) && fits(s, v)) return v;
  const v = s.pattern ? TRY.find((x) => fits(s, x)) || tech.validValue({ ...s, type: 'string', name }) : tech.validValue({ ...s, type: 'string', name });
  if (s.pattern && !fits(s, String(v))) note(`"${name}" must match ${String(s.pattern).slice(0, 80)}: enter a value that does.`);
  return v;
}

/* ------------------------------------------------ draft ------------------------------------------------ */
/**
 * Drafts the steps for the wanted resources and for what they need first.
 * want: [{ path: '/orders', count }] (collections) or [{ endpoint: 'POST /orders/{id}/cancel' }]; have: steps already in the set.
 * @returns {{ steps: any[], notes: string[] }} only the new steps
 */
function draft(docs, endpoints, want, have = []) {
  const ix = index(endpoints), ops = tech.operations(docs), steps = /** @type {any[]} */ ([]), notes = new Set();
  const byPath = new Map(), taken = new Set(have.map((s) => s.name));
  for (const s of have) { const e = match(endpoints, s.method, String(s.path).replace(PLACE, 'x')); const r = e && ix.creates.get(e); if (r && !byPath.has(r.path)) byPath.set(r.path, s.name); }
  const counts = new Map(want.filter((w) => w.path).map((w) => [w.path, Math.max(1, Math.min(MAX_COUNT, Math.round(Number(w.count)) || 1))]));
  const open = new Set();
  const nameFor = (r, e) => {
    const parts = model.segs(e.path).filter((s) => !model.isParam(s)).map((s) => s.replace(/[^A-Za-z0-9_-]/g, '-'));
    let n = parts[parts.length - 1] || 'step';
    if ((taken.has(n) || RESERVED.test(n)) && parts.length > 1) n = parts.slice(-2).join('-');
    n = n.slice(-34).replace(/^-+/, '') || 'step';
    const base = n; for (let i = 2; taken.has(n) || RESERVED.test(n); i++) n = `${base}-${i}`;
    taken.add(n); return n;
  };
  const maker = (word) => ix.maker(word, (r) => open.has(r.path));
  /** The placeholder of a record of this resource, drafted first when the set has none yet. */
  const refTo = (r) => {
    if (!r || !ix.creatable(r)) return null;
    if (byPath.has(r.path)) return `{{${byPath.get(r.path)}}}`;
    if (open.has(r.path)) return null; // each needs the other
    add(r.ops.create[0], r); return byPath.has(r.path) ? `{{${byPath.get(r.path)}}}` : null;
  };
  const add = (e, r) => {
    if (steps.length + have.length >= MAX_STEPS) { notes.add(`A set has at most ${MAX_STEPS} steps; the rest was left out.`); return; }
    if (r) open.add(r.path);
    const s = model.segs(e.path.split('#')[0]); // Box tells operations of one address apart with #
    const path = '/' + s.map((x, i) => {
      if (!model.isParam(x)) return x;
      const name = x.slice(1, -1), parent = ix.res.get('/' + s.slice(0, i).join('/')), m = name.match(REF);
      const v = refTo(parent) || (m && refTo(ix.byWord(model.words(m[1]).join('')))) || refTo(maker(m ? m[1] : name)) || (i && !model.isParam(s[i - 1]) ? refTo(maker(s[i - 1])) : null);
      if (!v) notes.add(`${e.method} ${e.path}: put a real value in place of ${x}.`);
      return v || x;
    }).join('/');
    const op = ops.find((o) => o.method === e.method && o.path === e.path);
    const body = op ? bodyOf(op, e) : null;
    const name = nameFor(r, e);
    steps.push({ name, method: e.method, path, count: (r && counts.get(r.path)) || 1, body });
    if (r) { byPath.set(r.path, name); open.delete(r.path); }
  };
  const bodyOf = (o, e) => {
    const p = [...(o.op.parameters || []), ...(o.shared || [])].map((x) => tech.flat(o.doc, x)), rb = requestBody(o.doc, o.op, o.shared || []);
    let schema = null;
    if (rb && (isJson(rb.type) || [FORM, MULTI].some((t) => rb.type.toLowerCase().startsWith(t)))) schema = rb.schema; else if (rb) notes.add(`${e.method} ${e.path} takes ${rb.type}; only JSON and forms can be sent here.`);
    if (rb && rb.files.length) notes.add(`${e.method} ${e.path}: ${rb.files.join(', ')} is a file; the text you enter is sent as its content.`);
    for (const q of p) if (q.in === 'query' && q.required) notes.add(`${e.method} ${e.path}: add the parameter ${q.name} to the path (?${q.name}=…).`);
    return schema ? sample(o.doc, schema, '', 0, e) : null;
  };
  const sample = (doc, raw, name, depth, e) => {
    let s = tech.flat(doc, raw);
    for (let i = 0; i < 4; i++) {
      const alts = alternatives(doc, s);
      if (alts.length < 2) break; // else: the first alternative, with the word that tells the server which one it is
      const { oneOf, anyOf, discriminator: d, ...own } = s, a = alts[0];
      s = tech.flat(doc, { ...own, allOf: [a.raw] });
      if (d && d.propertyName) {
        const ref = String(a.raw.$ref || ''), word = (Object.entries(d.mapping || {}).find(([, v]) => v === ref || ref.endsWith('/' + v)) || [ref.split('/').pop()])[0];
        const was = tech.flat(doc, (s.properties || {})[d.propertyName]);
        if (word && !(was.enum && was.enum.length === 1)) s = { ...s, properties: { ...s.properties, [d.propertyName]: { type: 'string', enum: [word] } }, required: [...new Set([...(s.required || []), d.propertyName])] };
      }
    }
    const t = typeOf(s), where = `${e.method} ${e.path}`;
    if (t === 'object') {
      if (depth > 5) return {};
      const req = new Set(s.required || []), out = {};
      const props = Object.entries(s.properties || {}).map(([k, v]) => ({ k, v, f: tech.flat(doc, v) })).filter(({ k, f }) => !f.readOnly && (req.has(k) || (!byServer(k, f) && (k !== 'id' || depth)))); // the rest is filled by the application
      // Where nothing is marked as required, the fields that may not be empty are the needed ones, and a body of nothing but references needs those.
      const must = req.size ? req : new Set(props.filter(({ f }) => f.minLength > 0 || f.minItems > 0).map(({ k }) => k));
      const isRef = ({ k }) => REF.test(k) || (k === 'id' && depth > 0 && !!name), onlyRefs = !req.size && !depth && props.length > 0 && props.every(isRef);
      for (const { k, v, f } of props) {
        const m = k.match(REF), idOfParent = k === 'id' && depth > 0 && name;
        if (m || idOfParent) {
          const target = ix.byWord(model.words(m ? m[1] : name).join(''));
          const inSet = target && (byPath.has(target.path) || counts.has(target.path));
          if (!req.has(k) && !inSet && !onlyRefs) continue;
          const ref = refTo(target) || refTo(maker(m ? m[1] : name));
          if (ref) { out[k] = typeOf(f) === 'array' ? [ref] : ref; continue; }
          if (!req.has(k) && !onlyRefs) continue;
          notes.add(`${where}: "${k}" needs the id of a record that exists; enter it.`);
        } else if (!must.has(k) && (must.size || (['object', 'array'].includes(typeOf(f)) && (depth > 2 || isRecord(doc, f) || (typeOf(f) === 'object' && !f.properties && !f.oneOf && !f.anyOf))))) continue;
        out[k] = sample(doc, v, k, depth + 1, e);
      }
      return out;
    }
    if (t === 'array') {
      if (s.example && Array.isArray(s.example) && !s.items) return s.example;
      const it = s.items && depth <= 5 ? sample(doc, s.items, model.singular(name), depth + 1, e) : null;
      return it === null ? [] : Array.from({ length: Math.max(1, Math.min(10, s.minItems || 1)) }, () => it);
    }
    if (t === 'string') return text(name, s, (x) => notes.add(`${where}: ${x}`), model.singular(model.label(e.path)));
    return tech.validValue({ ...s, type: t, name });
  };
  for (const w of want) {
    if (w.path) { const r = ix.res.get(w.path) || ix.records.find((x) => x.path === w.path); if (!ix.creatable(r)) throw err(`The specification has no way to create ${String(w.path).slice(0, 80)}.`); if (!byPath.has(w.path)) add(r.ops.create[0], r); } else {
      const [m, p] = String(w.endpoint || '').split(' ');
      const e = endpoints.find((x) => x.method === m && x.path === p);
      if (!e || !['POST', 'PUT', 'PATCH'].includes(m)) throw err('Choose a request of the specification that writes data.');
      const r = ix.creates.get(e);
      if (r && byPath.has(r.path)) { const old = byPath.get(r.path); byPath.delete(r.path); add(e, r); byPath.set(r.path, old); } else add(e, r || null);
    }
  }
  return { steps, notes: [...notes] };
}

/* ------------------------------------------------ check and fill ------------------------------------------------ */
const placeholders = (v) => [...String(typeof v === 'string' ? v : JSON.stringify(v === undefined ? null : v)).matchAll(PLACE)].map((m) => m[1]);
/** What is wrong with a path that may hold placeholders, or ''. */
function pathProblem(path) {
  const plain = path.replace(PLACE, 'x');
  if (!plain.startsWith('/') || plain.startsWith('//') || /[\s\\#]/.test(plain) || plain.length > 1000 || model.segs(plain.split('?')[0]).some((x) => /^(\.|%2e)+$/i.test(x))) return `"${path.slice(0, 60)}" is not a path. Write it as /orders.`;
  return /[{}]/.test(plain) ? `put a real value or {{step name}} in place of ${(plain.match(/\{[^}]*\}?/) || ['{…}'])[0]}.` : '';
}
/** A body as it is sent: JSON from the text of an editor, or null. */
function bodyFrom(b) {
  let body = b === undefined || b === '' ? null : b;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (x) { throw err('the body is not valid JSON: ' + x.message); } }
  if (body !== null && typeof body !== 'object') throw err('the body must be a JSON object or list.');
  if (JSON.stringify(body).length > MAX_BODY) throw err('the body is too long.');
  return body;
}
/** The steps as they are saved, or an error that says which step and what is wrong. */
function check(steps, endpoints) {
  if (!Array.isArray(steps) || !steps.length) throw err('Add at least one step.');
  if (steps.length > MAX_STEPS) throw err(`At most ${MAX_STEPS} steps in one set.`);
  const ix = index(endpoints), made = new Set(), names = new Set();
  let total = 0;
  const out = steps.map((s, i) => {
    s = s || {};
    const name = String(s.name || '').trim(), bad = (m) => err(`Step ${i + 1}${name ? ` (${name.slice(0, 40)})` : ''}: ${m}`);
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name) || RESERVED.test(name)) throw bad('give it a short name of letters, digits, "-" or "_", other than unique, n, now and today.');
    if (names.has(name)) throw bad('another step has this name.');
    names.add(name);
    const method = String(s.method || '').toUpperCase(), path = String(s.path || '').trim();
    if (!['POST', 'PUT', 'PATCH'].includes(method)) throw bad('only POST, PUT and PATCH prepare data.');
    const plain = path.replace(PLACE, 'x');
    if (pathProblem(path)) throw bad(pathProblem(path));
    const e = match(endpoints, method, plain);
    if (!e) throw bad(`the specification has no ${method} ${path.slice(0, 80)}.`);
    let body; try { body = bodyFrom(s.body); } catch (x) { throw bad(x.message); }
    for (const p of [...placeholders(path), ...placeholders(body)]) {
      if (/^(unique|n|now|today([+-]\d{1,4})?)$/.test(p) || made.has(p)) continue;
      throw bad(names.has(p) || steps.some((x) => x && x.name === p) ? `{{${p}}} must be a record created by an earlier step.` : `{{${p.slice(0, 40)}}} is not known. Use the name of an earlier step, unique, n, now or today+3.`);
    }
    const creates = ix.creates.has(e);
    if (!creates && !placeholders(path.split('?')[0]).some((p) => made.has(p))) throw bad(`${method} ${e.path} changes a record that exists. In a data set it must be a record of this set: use {{step name}} in the path.`);
    if (creates) made.add(name);
    const count = Math.max(1, Math.min(MAX_COUNT, Math.round(Number(s.count)) || 1));
    total += count;
    return { name, method, path, count, body };
  });
  if (total > MAX_TOTAL) throw err(`A set sends at most ${MAX_TOTAL} requests; this one sends ${total}.`);
  return out;
}

/** Fills the placeholders for the n-th (from 1) request of a step. ids: step name -> ids, used in turn. */
function fill(v, { n, tag, ids }, encode = false) {
  const one = (k) => {
    if (k === 'n') return n;
    if (k === 'unique') return `${tag}-${n}`;
    if (k === 'now') return new Date().toISOString();
    const d = k.match(/^today([+-]\d+)?$/); if (d) return day(Number(d[1] || 0));
    const list = ids[k] || []; return list.length ? list[(n - 1) % list.length] : '';
  };
  if (typeof v === 'string') {
    const whole = v.match(/^\{\{\s*([^{}]*?)\s*\}\}$/);
    if (whole && !encode) return one(whole[1]); // an id keeps its type
    return v.replace(PLACE, (_, k) => (encode ? encodeURIComponent(String(one(k))) : String(one(k))));
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, { n, tag, ids }));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, { n, tag, ids })]));
  return v;
}

/** A few plain fields that tell a person or an agent which record it is. Never a secret. */
function about(body) {
  return Object.entries(body && !Array.isArray(body) && typeof body === 'object' ? body : {})
    .filter(([k, v]) => !SECRET_FIELD.test(k) && (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v)))
    .slice(0, 3).map(([k, v]) => `${k}: ${String(v).replace(/\s+/g, ' ').slice(0, 60)}`).join(', ');
}

/* ------------------------------------------------ what a run left ------------------------------------------------ */
/** Records a QA MCP run created and did not delete, from its call log, in the order of creation. */
function leftovers(entries, endpoints) {
  const ix = index(endpoints), left = new Map(), seen = new Set(); // seen: "collection id" that was there before
  const open = /** @type {any[]} */ ([]); // calls that went out and have no answer so far (lib/sent-calls.js)
  for (const c of entries || []) {
    if (c && c.sending) { open.push(c); continue; }
    const res = c && c.response;
    if (c && (c.unsent || (res && res.status))) { const i = open.map((x) => x.ref).lastIndexOf(c.ref); if (i >= 0) open.splice(i, 1); }
    if (!res || !res.url) continue;
    const at = String(res.url).split('?')[0], ok = res.status >= 200 && res.status < 300, gone = res.status === 404 || res.status === 410;
    const known = endpoints.find((e) => e.name === c.endpoint);
    const method = known ? known.method : String((c.args && c.args.method) || '').toUpperCase();
    const e = known || match(endpoints, method, at);
    if (!e) continue;
    if (method === 'DELETE') { if (ok || gone) left.delete(at); continue; }
    if (method === 'GET') {
      if (gone) for (const [k, r] of left) if (r.read === at) left.delete(k); // deleted together with another record
      if (!ok) continue;
      const { collection, item } = model.shape(e.path), name = model.label(collection), b = res.body;
      const rows = Array.isArray(b) ? b : b && typeof b === 'object' ? (!item && Object.values(b).find(Array.isArray)) || [b] : [];
      for (const x of rows) { const id = idOf(x, { name }); if (id !== undefined && ![...left.values()].some((r) => String(r.id) === String(id))) seen.add(`${collection} ${id}`); }
      continue;
    }
    const r = ok ? ix.creates.get(e) : null, d = r && ix.item(r, 'delete');
    const id = d ? idOf(res.body, { name: r.name, param: d.param }) : undefined;
    if (id === undefined || seen.has(`${d.path} ${id}`)) continue;
    const a = addresses(ix, e, at, id, c.args && c.args.body);
    if (a.del && !left.has(a.del)) left.set(a.del, { step: r.name, id, ...a, about: about(c.args && c.args.body) });
  }
  const unsure = open.flatMap((c) => {
    const a = c.args || {}, r = ix.creates.get(endpoints.find((e) => e.name === c.endpoint) || match(endpoints, String(a.method || '').toUpperCase(), String(a.path || '').split('?')[0]));
    if (!r || !ix.item(r, 'delete')) return [];
    return [unanswered({ step: r.name, about: about(a.body) })];
  });
  return [...left.values(), ...unsure].slice(-500);
}

/** A record whose creation got no answer. Nobody knows its id, so the app never deletes it by guess. */
function unanswered(r) {
  return { ...r, id: null, del: null, read: null, unsure: true, why: `No answer came to its creation, so it may be there or not. Look for it in the application${r.about ? ` (${r.about})` : ''}, then take this off the list.` };
}

module.exports = { MAX_COUNT, PLACE, SESSION, about, addresses, bodyFrom, check, draft, fill, goodId, idOf, index, isNew, leftovers, match, pathProblem, placeholders, unanswered, where };
