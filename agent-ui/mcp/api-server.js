#!/usr/bin/env node
// MCP server "qa": calls the test environment through the endpoints of the imported OpenAPI specifications.
// Every call is numbered (c1, c2, ...) and written in full to the call log, so a report can prove each value it states.
require('../lib/net-guard').install(); // hosted only: calls reach public addresses only
const fs = require('fs');
const path = require('path');
const { serve, clip } = require('./stdio');
const { loadFolder } = require('../lib/openapi');
const appModel = require('../lib/app-model');
const { encode, howOf, withBody } = require('../lib/schema');
const exact = require('../lib/exact-text');
const pace = require('../lib/pace');
const sentCalls = require('../lib/sent-calls');

const SPECS_DIR = process.env.QA_SPECS_DIR || path.join(__dirname, '..', 'specs');
const SOURCES_FILE = process.env.QA_SOURCES_FILE || path.join(__dirname, '..', 'sources.json');
const CALL_LOG = process.env.QA_CALL_LOG || '';

let settings = {};
try { settings = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8')).api || {}; } catch (_) { /* nothing configured */ }
const BASE = String(process.env.API_BASE_URL || settings.baseUrl || '').replace(/\/+$/, '');
const AUTH_HEADER = settings.authHeader || 'Authorization';
const AUTH_VALUE = process.env.API_AUTH_VALUE || require('../lib/secrets').open(settings.authValue || '') || '';
const READ_ONLY = !!settings.readOnly;

// The database and the log of the application (lib/inside.js), for the runs that check it from the inside too.
const inside = require('../lib/inside');
const secrets = require('../lib/secrets');
let within = { database: null, logs: null };
if (process.env.QA_INSIDE === '1') try {
  const s = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8')), on = inside.usable(s);
  within = { database: on.database ? inside.open({ url: s.database.url, password: secrets.open(s.database.password || '') }) : null, logs: on.logs ? inside.reader(s.logs.target).mark() : null };
} catch (_) { /* the tools say what is wrong when they are used */ }
const appLogs = require('../lib/app-logs');
const hidden = require('../lib/hidden');
const logged = []; // the entries of this run, oldest first
/** The errors logged since the last look; undefined when there are none. */
async function newErrors(status = 0) {
  if (!within.logs) return undefined;
  const look = async () => { try { const t = await within.logs.read(); logged.push(...appLogs.entries(t)); if (logged.length > 5000) logged.splice(0, logged.length - 5000); return appLogs.errors(t, { most: 5 }); } catch (_) { return []; } };
  let e = await look();
  if (!e.length && status >= 500) { await new Promise((r) => setTimeout(r, 300)); e = await look(); } // the answer can be faster than the log
  return e.length ? e : undefined;
}

// The time of the application (lib/clock.js), for the runs that may move it. Every call then says what time it was made at.
const clocks = require('../lib/clock');
let clock = null;
if (process.env.QA_CLOCK_MARK) try {
  clock = clocks.create({ clock: JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8')).clock, api: { baseUrl: BASE, authHeader: AUTH_HEADER, authValue: AUTH_VALUE } }, { mark: process.env.QA_CLOCK_MARK, offset: Number(process.env.QA_CLOCK_OFFSET) || 0 });
} catch (_) { /* the run says that the setting is wrong */ }
const timeHeaders = () => (clock ? clock.headers() : {});

const cat = loadFolder(SPECS_DIR, BASE);
const byName = new Map(cat.endpoints.map((e) => [e.name, e]));
// A run that goes on after its first answer (the correction turn) starts this server again: its calls are numbered on,
// so that [c1] in a report means one call.
let seq = 0;
if (CALL_LOG) try { for (const m of fs.readFileSync(CALL_LOG, 'utf8').matchAll(/^\{"ref":"c(\d+)"/gm)) seq = Math.max(seq, Number(m[1])); } catch (_) { /* a new run */ }
const called = new Map(); // endpoint name -> number of calls

function log(entry) {
  if (!CALL_LOG) return;
  try { fs.appendFileSync(CALL_LOG, JSON.stringify(entry) + '\n'); } catch (_) { /* the log is evidence, not a precondition */ }
}

/** Before a call that writes (lib/sent-calls.js). */
const note = CALL_LOG ? (x) => { try { fs.appendFileSync(sentCalls.beside(CALL_LOG), JSON.stringify(x) + '\n'); } catch (_) { /* as above */ } } : null;

const BASE_PATH = (() => { try { return new URL(BASE).pathname.replace(/\/+$/, ''); } catch (_) { return ''; } })();
/** The values a concrete path gives to the parameters of a template: /projects/3 on /projects/{id} -> { id: '3' }. Null when it is another path. */
function fits(template, given) {
  let p = String(given || '').split(/[?#]/)[0].replace(/\/+$/, '');
  if (BASE_PATH && p.startsWith(BASE_PATH + '/')) p = p.slice(BASE_PATH.length); // the whole path, as the documentation or the browser shows it
  const a = template.split('/'), b = p.split('/'), out = {};
  if (a.length !== b.length) return null;
  for (let i = 0; i < a.length; i++) {
    const m = a[i].match(/^\{([^}]+)\}$/);
    if (!m) { if (a[i] !== b[i]) return null; } else if (!b[i]) return null;
    else if (!/^\{.*\}$/.test(b[i])) try { out[m[1]] = decodeURIComponent(b[i]); } catch (_) { return null; }
  }
  return out;
}
function find(args) {
  if (args.name) {
    const e = byName.get(String(args.name));
    if (e) return e;
  }
  // The fixed path before the one with a parameter: /tasks/bulk before /tasks/{id}.
  const here = args.path ? cat.endpoints.filter((x) => x.path === args.path || fits(x.path, args.path)).sort((x, y) => (x.path.match(/\{/g) || []).length - (y.path.match(/\{/g) || []).length) : [];
  const m = String(args.method || '').toUpperCase(), e = here.find((x) => x.method === m);
  if (e) return e;
  // The address is right and the method is not: many applications create with PUT and change with POST.
  const bare = (n) => String(n || '').toLowerCase().replace(/^(get|post|put|patch|delete)_/, ''), same = here.length ? here : cat.endpoints.filter((x) => args.name && bare(x.name) === bare(args.name));
  const say = (x) => `${x.name} (${x.method} ${x.path}${x.summary ? ', ' + x.summary : ''})`;
  const hint = same.length ? ` This address has: ${same.slice(0, 6).map(say).join('; ')}.` : (() => { const l = cat.endpoints.filter((x) => args.name && x.name.includes(String(args.name).toLowerCase().slice(0, 12))).slice(0, 5).map(say); return l.length ? ` Similar: ${l.join('; ')}.` : ''; })();
  throw new Error(`Unknown endpoint ${args.name || (args.method + ' ' + args.path)}.${hint} Use general_read_list_endpoints.`);
}

const describe = (e) => ({
  name: e.name, method: e.method, path: e.path, group: e.groupLabel, summary: e.summary, read: e.read,
  params: e.params.filter((p) => p.in !== 'body'), body: e.body,
  ...(e.contentType ? { contentType: e.contentType, ...(e.files ? { files: e.files } : {}) } : {}),
});

const limited = pace.create(); // an application that limits the pace: the waiting of this run
async function call(given) {
  const args = exact.expand(given), e = find(args);
  const ref = 'c' + (++seq);
  const started = Date.now();
  const entry = { ref, tool: 'general_call_endpoint', endpoint: e.name, args, ok: false, at: new Date(started).toISOString() };
  try {
    if (!BASE) throw new Error('No base address of the test environment. Set it in the Sources tab.');
    if (READ_ONLY && !e.read) throw new Error(`The environment is read only in the Sources settings, so ${e.method} is not allowed.`);
    const pp = { ...(args.path ? fits(e.path, args.path) || {} : {}), ...(args.path_params || {}) };
    let p = e.path.replace(/\{([^}]+)\}/g, (_, k) => {
      if (pp[k] === undefined) throw new Error(`Missing path parameter "${k}" of ${e.path}. Send it in path_params, such as {"${k}": "3"}.`);
      return encodeURIComponent(String(pp[k]));
    });
    const missing = e.params.filter((x) => x.required && x.in === 'query' && (args.query || {})[x.name] === undefined).map((x) => x.name);
    if (missing.length) throw new Error('Missing required query parameters: ' + missing.join(', '));
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(args.query || {})) {
      if (Array.isArray(v)) v.forEach((x) => qs.append(k, String(x)));
      else if (v !== undefined && v !== null) qs.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    const url = BASE + p + (qs.toString() ? '?' + qs : '');
    const headers = { Accept: 'application/json', ...(AUTH_VALUE ? { [AUTH_HEADER]: AUTH_VALUE } : {}), ...timeHeaders(), ...(args.headers || {}) };
    const enc = encode(['GET', 'HEAD'].includes(e.method) ? undefined : args.body, howOf(e), args.headers);
    const send = () => fetch(url, { method: e.method, headers: withBody(headers, enc), body: enc.body, signal: AbortSignal.timeout(Number(args.timeout_ms) || 60000) });
    const { res, note: slow, waited } = await sentCalls.noted(e.read ? null : note, { ref, endpoint: e.name, args }, () => limited.send(send, { atOnce: args.return_429 === true }));
    const text = await res.text(), sent = exact.lengths(args.body);
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch (_) { /* not JSON */ }
    const response = {
      _call: ref, ...(clock && clock.offset ? { _time: clocks.iso(started + clock.offset) } : {}), status: res.status, ok: res.ok, ms: Date.now() - started - waited,
      ...(slow ? { _pace: slow } : {}), ...(Object.keys(sent).length ? { _sent: sent } : {}),
      url: url.replace(BASE, ''),
      contentType: res.headers.get('content-type') || '',
      body: data,
    };
    called.set(e.name, (called.get(e.name) || 0) + 1);
    const errors = await newErrors(res.status);
    Object.assign(entry, { ok: true, response, ...(errors ? { log: errors } : {}) });
    log(entry);
    const { body, ...head } = response; // the errors before the body: a long body is cut at the end
    const out = JSON.stringify(errors ? { ...head, _log: { note: 'The application logged these errors since the previous call.', errors: errors.map((x) => ({ times: x.times, text: x.text })) }, body } : response, null, 2);
    return clip(out);
  } catch (err) {
    entry.error = err.message;
    const errors = await newErrors(500); if (errors) entry.log = errors;
    log(entry);
    throw new Error(`[${ref}] ${err.message}${errors ? '\nThe application logged: ' + errors.map((x) => x.text).join('\n').slice(0, 3000) : ''}`);
  }
}

/** A look inside as a numbered call: a report cites it like any other. */
async function look(tool, args, fn) {
  const ref = 'c' + (++seq), started = Date.now(), entry = { ref, tool, endpoint: tool, args, ok: false, at: new Date(started).toISOString() };
  try { const body = await fn(); Object.assign(entry, { ok: true, response: { _call: ref, ms: Date.now() - started, body } }); log(entry); return clip(JSON.stringify(entry.response, null, 2)); } catch (err) { entry.error = err.message; log(entry); throw new Error(`[${ref}] ${err.message}`); }
}
const insideTools = [
  ...(clock && clock.kind ? [{
    ...clocks.TOOL,
    handler: async (a) => look('time_set', { to: String((a || {}).to || '') }, async () => {
      const m = await clock.move((a || {}).to), shown = await clock.shown().catch(() => null);
      return { time: m.time, ...(shown !== null ? { application_shows: clocks.iso(shown) } : {}), ...(clock.offset ? {} : { note: 'The real time again.' }) };
    }),
  }] : []),
  ...(within.database ? [{
    name: 'data_read_tables',
    description: 'The tables of the database behind the application, with their columns. Read it before the first data_query.',
    inputSchema: { type: 'object', properties: { filter: { type: 'string', description: 'Only tables with these words in their name or in the name of a column' } } },
    handler: async (a) => inside.tables(within.database, (a || {}).filter),
  }, {
    name: 'data_query',
    description: 'Reads the database of the application with one SELECT (at most 50 rows, 10 seconds). Read only: the database refuses a change. Use it to check what a call really saved, what must not have been saved, and links between records. The answer is a numbered call [cN] to cite. Passwords, tokens and card numbers come back as their kind and length.',
    inputSchema: { type: 'object', properties: { sql: { type: 'string', description: 'One statement in the dialect of the database, for example SELECT id, status, total FROM orders WHERE id = 42' } }, required: ['sql'] },
    handler: async (a) => look('data_query', { sql: String((a || {}).sql || '') }, async () => { const r = await within.database.query((a || {}).sql); return { rows: r.rows, ...(r.more ? { note: 'There are more rows: narrow the statement or count them.' } : {}) }; }),
  }] : []),
  ...(within.logs ? [{
    name: 'logs_read',
    description: 'The log of the application since this run started. general_call_endpoint already shows new errors under _log; use this for warnings, for lines about a record, or for errors of work done later in the background. A numbered call [cN] to cite.',
    inputSchema: { type: 'object', properties: { contains: { type: 'string', description: 'Only entries with this text' }, errors_only: { type: 'boolean' }, before_run: { type: 'boolean', description: 'The end of the log also from before this run' }, limit: { type: 'number', description: '30 by default, 100 at most' } } },
    handler: async (a) => look('logs_read', a || {}, async () => {
      const x = a || {}, limit = Math.min(Number(x.limit) || 30, 100), has = String(x.contains || '').toLowerCase();
      await newErrors();
      const all = (x.before_run ? appLogs.entries(await within.logs.tail()) : logged).filter((e) => (!x.errors_only || e.level === 'error') && (!has || e.text.toLowerCase().includes(has)));
      return { total: all.length, entries: all.slice(-limit).map((e) => ({ level: e.level, text: hidden.text(e.text).slice(0, 1500) })) };
    }),
  }] : []),
];

const listSchema = {
  type: 'object',
  properties: {
    filter: { type: 'string', description: 'Words to match in the name, path, group or summary' },
    group: { type: 'string', description: 'Only this group (tag of the specification)' },
    limit: { type: 'number', description: 'Maximum number of rows, 200 by default' },
  },
};

serve({
  name: 'qa',
  instructions: 'Calls the test environment through the endpoints of the imported OpenAPI specifications. Start with general_get_status, find endpoints with general_read_list_endpoints, read the contract with general_read_describe_endpoint and call it with general_call_endpoint. Every answer carries _call (c1, c2, ...), which is the evidence a report refers to.',
  tools: [
    {
      name: 'general_get_status',
      description: 'Which environment this server calls, how many endpoints it knows, the groups and whether writes are allowed.',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => {
        const groups = {};
        for (const e of cat.endpoints) groups[e.groupLabel] = (groups[e.groupLabel] || 0) + 1;
        return {
          baseUrl: BASE || '(not set)', endpoints: cat.endpoints.length, readOnly: READ_ONLY,
          specifications: cat.specs.map((s) => ({ source: s.source, title: s.title, version: s.version, endpoints: s.endpoints.length })),
          specErrors: cat.errors, loadedGroups: Object.keys(groups), groups, callsInThisRun: seq,
          ...(within.database ? { database: `${within.database.label}, read with data_read_tables and data_query` } : {}), ...(clock && clock.kind ? { time: `the application is at ${clocks.iso(Date.now() + clock.offset)}; move it with time_set` } : {}), ...(within.logs ? { applicationLog: 'new errors come under _log of every call; more with logs_read' } : {}),
        };
      },
    },
    {
      name: 'general_read_list_endpoints',
      description: 'Lists endpoints: name, method, path, group and summary. Filter by words or by group.',
      inputSchema: listSchema,
      handler: async (a) => {
        const words = String(a.filter || '').toLowerCase().split(/\s+/).filter(Boolean);
        const rows = cat.endpoints.filter((e) => (!a.group || e.groupLabel.toLowerCase() === String(a.group).toLowerCase() || e.group === a.group)
          && words.every((w) => (e.name + ' ' + e.path + ' ' + e.groupLabel + ' ' + e.summary).toLowerCase().includes(w)));
        const limit = Math.min(Number(a.limit) || 200, 1000);
        return { total: rows.length, shown: Math.min(limit, rows.length), endpoints: rows.slice(0, limit).map((e) => ({ name: e.name, method: e.method, path: e.path, group: e.groupLabel, summary: e.summary, loaded: true })) };
      },
    },
    {
      name: 'general_read_describe_endpoint',
      description: 'The contract of one endpoint: path, query and header parameters and the outline of the request body.',
      inputSchema: { type: 'object', properties: { name: { type: 'string' }, method: { type: 'string' }, path: { type: 'string' } } },
      handler: async (a) => describe(find(a)),
    },
    {
      name: 'general_read_app_model',
      description: 'What the specification says about the application: its resources, what each can do, which resource must exist before another (order to create test data in) and the life-cycle flow to test for each. Read it first when there is no ticket or documentation. For a large API it answers with the list of resources: ask again with a filter.',
      inputSchema: { type: 'object', properties: { filter: { type: 'string', description: 'Only resources with these words in the path or the group, for example "orders"' } } },
      handler: async (a) => {
        const m = appModel.build(cat.endpoints), title = cat.specs.map((s) => s.title).filter(Boolean).join(', ') || 'the application';
        const words = String((a || {}).filter || '').toLowerCase().split(/\s+/).filter(Boolean);
        const resources = m.resources.filter((r) => words.every((w) => `${r.path} ${r.name} ${r.groups.join(' ')}`.toLowerCase().includes(w)));
        const whole = appModel.markdown({ ...m, resources, order: m.order.filter((p) => resources.some((r) => r.path === p)) }, title);
        if (whole.length <= 40000) return whole;
        let rows = resources.map((r) => `${r.path} (${r.can.map((c) => c.split(':')[0]).join(', ')})`);
        if (rows.join('\n').length > 30000) { // too long even as a list: how many there are under each start of a path
          const n = new Map();
          for (const r of resources) { const k = '/' + appModel.segs(r.path).filter((x) => !appModel.isParam(x)).slice(0, 2).join(' … '); n.set(k, (n.get(k) || 0) + 1); }
          rows = [...n].sort((x, y) => y[1] - x[1]).map(([k, c]) => `${k}: ${c}`);
        }
        return clip(`${resources.length} resources${words.length ? ' match' : ''}, too many to describe at once. Ask again with a filter for the ones you test.\n${rows.join('\n')}`, 40000);
      },
    },
    {
      name: 'general_call_endpoint',
      description: 'Calls one endpoint on the test environment and returns status, time and body. Use the name from general_read_list_endpoints, or method and path. ' + exact.HOW,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Endpoint name from the list' },
          method: { type: 'string' },
          path: { type: 'string', description: 'Path template from the specification, for example /orders/{id}' },
          path_params: { type: 'object', description: 'Values for {placeholders} in the path' },
          query: { type: 'object', description: 'Query parameters' },
          body: { description: 'Request body as a JSON object, also for an endpoint that takes a form: the server writes it in the contentType of the endpoint. In a multipart form the value of a file field is the content of the file.' },
          headers: { type: 'object', description: 'Extra headers' },
          timeout_ms: { type: 'number' },
          return_429: { type: 'boolean', description: 'Only when the limit on the pace is what you test: an answer 429 (too many requests) comes back at once. Otherwise the call waits as the application asks and is sent again.' },
        },
      },
      handler: call,
    },
    {
      name: 'technique_run_items',
      description: 'Runs the equivalence-partition and boundary-value items of the test design (ids like "BVA:post-orders:quantity:max+1", computed by the application) against the test environment, deterministically. For each item: a valid body with only that field changed, then checks on the STATE, not only the status: an accepted value must be stored as sent (read back), a rejected one must not store anything (the list is counted before and after), and a 5xx is always a defect. A control request with a valid body runs first for every endpoint: when the environment refuses it, the items are "blocked" (pass base_body with real values, e.g. an existing customer), never false defects. Every HTTP call gets its own _call number in the call log, as evidence.',
      inputSchema: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' }, description: 'EP/BVA item ids from the design report ("ci: ..."). DT/ST/PW items need business steps: run those with general_call_endpoint.' },
          endpoints: { type: 'array', items: { type: 'string' }, description: 'Or every EP/BVA item of these endpoints, as "METHOD /path".' },
          base_body: { type: 'object', description: 'Real values merged into the generated valid body, per endpoint: {"POST /orders": {"customerId": "C-1001"}}.' },
          path_params: { type: 'object', description: 'Values of path parameters, e.g. {"id": "42"}.' },
          bva: { type: 'number', description: '2 (default) or 3.' },
        },
      },
      handler: async (a) => {
        if (!BASE) throw new Error('No base address of the test environment. Set it in the Sources tab.');
        const tech = require('../lib/test-techniques');
        const exec = require('../lib/technique-exec');
        const docs = tech.loadDocs(SPECS_DIR, BASE);
        const ids = (Array.isArray(a.ids) ? a.ids : []).map(String);
        const epFromIds = tech.operations(docs).filter((o) => ids.some((id) => id.split(':')[1] === tech.epSlug(o.method, o.path))).map((o) => `${o.method} ${o.path}`);
        const eps = [...new Set([...(Array.isArray(a.endpoints) ? a.endpoints : []), ...epFromIds])];
        const built = tech.build({ docs, endpoints: eps, bva: Number(a.bva) === 3 ? 3 : 2 });
        const items = built.items.filter((x) => (x.technique === 'EP' || x.technique === 'BVA') && (!ids.length || ids.includes(x.id)));
        const unknown = ids.filter((id) => !built.items.some((x) => x.id === id));
        const onCall = (c) => {
          const ref = 'c' + (++seq);
          const response = { _call: ref, status: c.status, ok: c.status >= 200 && c.status < 300, ms: c.ms, url: c.path, body: c.response };
          log({ ref, tool: 'technique_run_items', endpoint: `${c.method} ${c.path}`, args: { method: c.method, path: c.path, body: c.body }, ok: c.status > 0, response, at: new Date().toISOString() });
          return ref;
        };
        // One call after another, so the number of a call is known before it goes.
        const fetchImpl = async (u, o) => {
          let body; try { body = JSON.parse(o.body); } catch (_) { /* none, or a form */ }
          const call = { ref: 'c' + (seq + 1), endpoint: `${o.method} ${u.replace(BASE, '')}`, args: { method: o.method, path: u.replace(BASE, ''), body } };
          return (await sentCalls.noted(/^(GET|HEAD)$/.test(o.method) ? null : note, call, () => limited.send(() => fetch(u, { ...o, signal: AbortSignal.timeout(10000) })))).res;
        };
        const r = await exec.runItems({ baseUrl: BASE, docs, items, headers: { ...(AUTH_VALUE ? { [AUTH_HEADER]: AUTH_VALUE } : {}), ...timeHeaders() }, onCall, readOnly: READ_ONLY, fetchImpl, baseBody: exact.expand(a.base_body || {}), pathParams: a.path_params || {}, timeoutMs: 30000 });
        const errors = await newErrors();
        return clip(JSON.stringify({
          summary: r.summary,
          ...(errors ? { _log: { note: 'The application logged these errors while the items ran.', errors: errors.map((x) => ({ times: x.times, text: x.text })) } } : {}),
          unknownIds: unknown,
          note: 'fail = defect candidate (cite its _call numbers); blocked = could not run (fix base_body/path_params and run again), not a result; skip = not runnable here.',
          results: r.results.map((x) => ({ id: x.id, verdict: x.verdict, why: x.why, status: x.status, sent: x.sent, calls: x.calls })),
        }, null, 2));
      },
    },
    {
      name: 'general_read_get_coverage',
      description: 'Which endpoints were called in this run and how many of each group were not called.',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => {
        const groups = {};
        for (const e of cat.endpoints) {
          const g = groups[e.groupLabel] || (groups[e.groupLabel] = { total: 0, called: 0 });
          g.total++; if (called.has(e.name)) g.called++;
        }
        return { calledEndpoints: Object.fromEntries(called), groups };
      },
    },
    ...insideTools,
  ],
});
