// Reads OpenAPI 3 and Swagger 2 documents into one flat endpoint list.
// Used by the Tools tab (catalogue and change tracking) and by the API MCP server (calls on the test environment).
const fs = require('fs');
const path = require('path');
const { alternatives, deref, flat, requestBody, wire } = require('./schema');

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'api';
const ident = (s) => String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();

/** A short type label for a schema, for example "string", "integer", "Order", "array of Order". */
function typeOf(doc, schema) {
  if (!schema) return 'any';
  if (schema.$ref) return schema.$ref.split('/').pop();
  const s = flat(doc, schema);
  if (s.type === 'array') return 'array of ' + typeOf(doc, s.items);
  return s.type || (s.properties ? 'object' : 'any');
}

/** Expands a schema into a compact example-like outline (depth limited), so an agent can build a request body. */
function outline(doc, schema, depth = 0) {
  if (!schema || depth > 4) return typeOf(doc, schema);
  const s = flat(doc, schema);
  if (s.enum) return s.enum.slice(0, 20).join(' | ');
  if (s.type === 'array') return [outline(doc, s.items, depth + 1)];
  const props = s.properties || {}, alts = alternatives(doc, s);
  if (!Object.keys(props).length) return alts.length > 1 && depth < 4 ? { 'one of': alts.slice(0, 6).map((x) => outline(doc, x.raw, depth + 1)) } : s.type || 'any';
  const req = new Set(s.required || []);
  const out = {};
  for (const [k, v] of Object.entries(props)) out[k + (req.has(k) ? '' : '?')] = outline(doc, v, depth + 1);
  return out;
}

/**
 * What a POST or PUT answers when it worked, as documented: 'created' (201), 'record' (it carries an id), 'message' (it
 * does not), or '' when the specification does not say. "POST /user/deletion/request" that answers a message makes no record.
 */
function answers(doc, op) {
  const ok = Object.keys(op.responses || {}).filter((k) => /^2/.test(k));
  if (ok.includes('201')) return 'created';
  if (ok.length && ok.every((k) => k === '204')) return 'message'; // an empty answer
  const all = ok.map((k) => deref(doc, op.responses[k]) || {}).flatMap((r) => [r.schema, ...Object.values(r.content || {}).map((c) => c && c.schema)]).filter(Boolean);
  const hasId = (raw, depth) => {
    const s = flat(doc, raw), props = Object.entries(s.properties || {});
    if (!props.length) return /^(string|number|integer|boolean)$/.test(String(s.type)) ? false : undefined; // a list, a file, "any"
    return props.some(([k]) => /^_?(id|uuid)$|[a-z]_(id|uuid)$|[a-z]I[dD]$/.test(k) && !/^(request|trace|correlation)/i.test(k)) || (depth > 0 && props.some(([, v]) => hasId(v, depth - 1)));
  };
  const said = all.map((x) => hasId(x, 1));
  return said.includes(true) ? 'record' : !said.length || said.includes(undefined) ? '' : 'message';
}

/** @typedef {{ name: string, method: string, path: string, group: string, groupLabel: string, source: string, summary: string, read: boolean, params: any[], body: any, answers?: string, contentType?: string, deep?: string[], files?: string[] }} Endpoint */
/**
 * Parses one specification. `source` names the specification (shown as the group of its endpoints when an
 * operation has no tag). Returns { title, version, servers, endpoints, webhooks? }; webhooks counts the requests the
 * application sends itself (OpenAPI 3.1), when the specification has nothing else.
 */
function parseSpec(doc, source) {
  const v2 = !!doc.swagger;
  const servers = v2
    ? (doc.host ? [(doc.schemes && doc.schemes[0] ? doc.schemes[0] : 'https') + '://' + doc.host + (doc.basePath || '')] : [doc.basePath].filter((p) => p && p !== '/'))
    : (doc.servers || []).map((s) => s.url).filter(Boolean);
  const endpoints = /** @type {Endpoint[]} */ ([]);
  const used = new Set();
  for (const [p, raw] of Object.entries(doc.paths || {})) {
    const item = deref(doc, raw);
    const shared = (item && item.parameters) || [];
    for (const m of METHODS) {
      const op = item && item[m];
      if (!op) continue;
      const params = [];
      for (const raw of [...shared, ...(op.parameters || [])]) {
        const q = deref(doc, raw);
        if (!q || !q.name) continue;
        if (q.in === 'body' || q.in === 'formData') continue; // below, as the request body
        const sch = q.schema ? deref(doc, q.schema) : q;
        params.push({ name: q.name, in: q.in, required: !!q.required, type: typeOf(doc, sch), ...(sch.enum ? { enum: sch.enum.slice(0, 30) } : {}) });
      }
      const rb = requestBody(doc, op, shared);
      if (rb) params.push({ name: 'body', in: 'body', required: rb.required, type: rb.schema ? typeOf(doc, rb.schema) : 'any' });
      const tag = (op.tags && op.tags[0]) || source;
      let name = ident(op.operationId || (m + '_' + p));
      if (!name) name = ident(m + '_' + p);
      let n = name;
      for (let i = 2; used.has(n); i++) n = name + '_' + i;
      used.add(n);
      const said = m === 'post' || m === 'put' ? answers(doc, op) : '';
      endpoints.push({
        name: n,
        method: m.toUpperCase(),
        path: p,
        group: slug(source + '-' + tag),
        groupLabel: tag,
        source,
        summary: String(op.summary || op.description || '').split('\n')[0].slice(0, 200),
        read: m === 'get' || m === 'head' || m === 'options',
        params,
        body: rb && rb.schema ? outline(doc, rb.schema) : null,
        ...(said ? { answers: said } : {}),
        ...wire(rb),
      });
    }
  }
  const webhooks = endpoints.length ? 0 : Object.keys(doc.webhooks || {}).length;
  return { title: (doc.info && doc.info.title) || source, version: (doc.info && doc.info.version) || '', servers, endpoints, ...(webhooks ? { webhooks } : {}) };
}

const read = new Map(); // folder -> { sign, cat }: several specifications of a few MB take a second to read, and pages ask often
/** Loads every *.json specification in a folder, again only when a file changed. A file that does not parse is reported, not thrown. */
function loadFolder(dir, base = '') {
  let sign = ''; const id = dir + '\n' + base;
  try { sign = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'sources.json').sort().map((f) => { const s = fs.statSync(path.join(dir, f), { bigint: true }); return `${f} ${s.size} ${s.mtimeNs} ${s.ctimeNs} ${s.ino}`; }).join('\n'); } catch (_) { sign = ''; }
  const old = read.get(id);
  let cat = old && sign && old.sign === sign ? old.cat : null;
  if (!cat) { cat = readFolder(dir, base); if (read.size > 20) read.clear(); read.set(id, { sign, cat }); }
  return { specs: [...cat.specs], errors: [...cat.errors], endpoints: [...cat.endpoints] };
}
/** The documents of a folder: [{ source, doc } or { source, error }]. base: the address of the test environment (Sources). */
function readDocs(dir, base = '') {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'sources.json').sort(); } catch (_) { /* no folder yet */ }
  return fitObserved(files.map((f) => { const source = f.replace(/\.json$/, ''); try { return { source, doc: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }; } catch (e) { return { source, error: e.message }; } }), base);
}
/**
 * A Quick test writes down the whole path of what it saw (/api/v1/orders), while calls go to the address of the test
 * environment, which may end in a part of that path (https://test.example/api/v1): called as they are, such operations
 * answer 404. So their paths are told from that address. Left out is what lies outside it or belongs to another
 * application, and what a specification of the team already describes. Without an address nothing changes.
 */
function fitObserved(files, base) {
  const url = (u) => { try { return new URL(u); } catch (_) { return null; } }, b = url(base);
  if (!b) return files;
  const host = (u) => (u ? u.host.replace(/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(?=:|$)/, 'local') : ''), bare = (p) => String(p).replace(/\{[^}]*\}/g, '{}');
  const seen = (f) => !!f.doc && f.source.startsWith('observed-'), here = (f) => (f.doc.servers || []).some((s) => s && host(url(s.url)) === host(b));
  const at = b.pathname.replace(/\/+$/, ''), known = new Set();
  for (const f of files) if (f.doc && !seen(f)) for (const [p, item] of Object.entries(f.doc.paths || {})) for (const m of Object.keys(item || {})) known.add(`${m} ${bare(p)}`);
  const other = known.size > 0 || files.some((f) => seen(f) && here(f));
  return files.map((f) => {
    if (!seen(f)) return f;
    const mine = here(f), paths = /** @type {any} */ ({}); let left = 0;
    for (const [p, item] of Object.entries(f.doc.paths || {})) {
      const under = !at || p === at || p.startsWith(at + '/');
      const own = mine || !other ? (under ? p.slice(at.length) || '/' : mine ? '' : p) : '';
      for (const [m, op] of Object.entries(item || {})) { if (own && !known.has(`${m} ${bare(own)}`)) (paths[own] = paths[own] || {})[m] = op; else left++; }
    }
    return { ...f, left, doc: { ...f.doc, paths, ...(mine ? { servers: [{ url: base }] } : {}) } };
  });
}
function readFolder(dir, base) {
  const specs = [];
  const errors = [];
  for (const f of readDocs(dir, base)) {
    try { if (f.error) throw new Error(f.error); specs.push({ source: f.source, ...parseSpec(f.doc, f.source), ...(f.left ? { left: f.left } : {}) }); }
    catch (e) { errors.push({ source: f.source, error: e.message }); }
  }
  // Two specifications may use one operation name (list_users): the later one gets the name of its specification added,
  // so a name always means one endpoint.
  const names = new Set();
  for (const s of specs) for (const e of s.endpoints) {
    const own = e.name; let n = own;
    for (let i = 1; names.has(n); i++) n = `${own}_${ident(s.source)}${i > 1 ? '_' + i : ''}`;
    e.name = n; names.add(n);
  }
  return { specs, errors, endpoints: specs.flatMap((s) => s.endpoints) };
}

module.exports = { loadFolder, parseSpec, readDocs, slug };
