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

/** @typedef {{ name: string, method: string, path: string, group: string, groupLabel: string, source: string, summary: string, read: boolean, params: any[], body: any, contentType?: string, deep?: string[], files?: string[] }} Endpoint */
/**
 * Parses one specification. `source` names the specification (shown as the group of its endpoints when an
 * operation has no tag). Returns { title, version, servers, endpoints, webhooks? }; webhooks counts the requests the
 * application sends itself (OpenAPI 3.1), when the specification has nothing else.
 */
function parseSpec(doc, source) {
  const v2 = !!doc.swagger;
  const servers = v2
    ? (doc.host ? [(doc.schemes && doc.schemes[0] ? doc.schemes[0] : 'https') + '://' + doc.host + (doc.basePath || '')] : [])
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
        ...wire(rb),
      });
    }
  }
  const webhooks = endpoints.length ? 0 : Object.keys(doc.webhooks || {}).length;
  return { title: (doc.info && doc.info.title) || source, version: (doc.info && doc.info.version) || '', servers, endpoints, ...(webhooks ? { webhooks } : {}) };
}

const read = new Map(); // folder -> { sign, cat }: several specifications of a few MB take a second to read, and pages ask often
/** Loads every *.json specification in a folder, again only when a file changed. A file that does not parse is reported, not thrown. */
function loadFolder(dir) {
  let sign = '';
  try { sign = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'sources.json').sort().map((f) => { const s = fs.statSync(path.join(dir, f), { bigint: true }); return `${f} ${s.size} ${s.mtimeNs} ${s.ctimeNs} ${s.ino}`; }).join('\n'); } catch (_) { sign = ''; }
  const old = read.get(dir);
  let cat = old && sign && old.sign === sign ? old.cat : null;
  if (!cat) { cat = readFolder(dir); if (read.size > 20) read.clear(); read.set(dir, { sign, cat }); }
  return { specs: [...cat.specs], errors: [...cat.errors], endpoints: [...cat.endpoints] };
}
function readFolder(dir) {
  const specs = [];
  const errors = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'sources.json').sort(); } catch (_) { /* no folder yet */ }
  for (const f of files) {
    const source = f.replace(/\.json$/, '');
    try { specs.push({ source, ...parseSpec(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), source) }); }
    catch (e) { errors.push({ source, error: e.message }); }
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

module.exports = { loadFolder, parseSpec, slug };
