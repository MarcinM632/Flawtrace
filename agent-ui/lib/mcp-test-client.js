// An MCP client for TESTING servers (the agent loop's own stdio client is lib/mcp-client.js): Streamable HTTP
// (JSON or SSE answers, session id), the older HTTP+SSE transport, and stdio (local only). Every JSON-RPC message in
// and out is kept with its time, for the trace view. Written for Flawtrace from the MCP specification; the checks that
// use it follow MCPJam Inspector's conformance catalog (github.com/MCPJam/inspector, Apache-2.0).
const { spawn } = require('child_process');
const guard = require('./net-guard');

const CLIENT = { name: 'flawtrace', version: '1.0' };
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

class McpError extends Error { constructor(msg, extra = {}) { super(msg); Object.assign(this, extra); } }

/** Read Server-Sent Events from a fetch body: calls onEvent({ event, data }); returning false stops reading. */
async function readSse(body, onEvent, signal) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      if (signal && signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        let event = 'message'; const data = [];
        for (const line of chunk.split('\n')) { if (line.startsWith('event:')) event = line.slice(6).trim(); else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, '')); }
        if (data.length && onEvent({ event, data: data.join('\n') }) === false) { reader.cancel().catch(() => {}); return; }
      }
    }
  } catch (_) { /* stream closed */ }
}

/**
 * connect({ url | command, args, headers, transport: 'auto'|'http'|'sse', timeoutMs }) → client
 * client: request(method, params) → result (throws McpError with .code on a JSON-RPC error), notify(), raw(),
 *         trace, init (the initialize result), initMs, info (transport details), close().
 */
async function connect(o = {}) {
  const trace = [];
  const t0 = Date.now();
  const note = (dir, msg, extra = {}) => { if (trace.length < 2000) trace.push({ t: Date.now() - t0, dir, msg, ...extra }); };
  const timeoutMs = o.timeoutMs || 30000;
  let next = 1;
  let impl;
  if (o.command) {
    if (guard.hosted()) throw new McpError('Local (stdio) servers can only be tested in a local Flawtrace, not in Flawtrace Cloud.');
    impl = stdioTransport(o, note, timeoutMs);
  } else {
    let u;
    try { u = new URL(String(o.url || '')); } catch (_) { throw new McpError('Give the server\'s address, e.g. https://example.com/mcp'); }
    if (!/^https?:$/.test(u.protocol)) throw new McpError('Give the server\'s http(s) address, e.g. https://example.com/mcp');
    if (guard.hosted()) await guard.assertPublicUrl(u.toString());
    impl = o.transport === 'sse' ? await sseTransport(o, note, timeoutMs) : httpTransport(o, note, timeoutMs);
  }
  const client = {
    trace, info: impl.info,
    /** @param {any} method @param {any} params @param {any} [o2] */
    async request(method, params, { timeout = timeoutMs } = {}) {
      const id = next++;
      const msg = { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };
      const res = await impl.send(msg, { expectId: id, timeout });
      if (res.error) throw new McpError(res.error.message || 'JSON-RPC error', { code: res.error.code, data: res.error.data, rpc: true });
      return res.result;
    },
    async notify(method, params) { return impl.send({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }, { notification: true, timeout: timeoutMs }); },
    /** Send a message as is (protocol checks); HTTP: { status, contentType, headers, json }. opts.method: GET/DELETE without a body. */
    raw: (msg, opts) => impl.raw(msg, opts),
    nextId: () => next++,
    close: () => impl.close(),
  };
  const t1 = Date.now();
  try {
    client.init = await client.request('initialize', { protocolVersion: VERSIONS[0], capabilities: { roots: { listChanged: false }, elicitation: {} }, clientInfo: CLIENT });
  } catch (e) {
    // A server on the older HTTP+SSE transport answers a POST with 404/405: try that transport once.
    if (!o.command && !o.transport && /HTTP (400|404|405)/.test(e.message)) {
      await impl.close();
      return connect({ ...o, transport: 'sse' }).catch(() => { throw e; });
    }
    await impl.close();
    throw e;
  }
  client.initMs = Date.now() - t1;
  if (impl.setVersion) impl.setVersion(client.init && client.init.protocolVersion);
  try { client.initializedAck = await client.notify('notifications/initialized'); } catch (e) { client.initializedAck = { error: e.message }; }
  return client;
}

/* ------------------------------------------- Streamable HTTP ------------------------------------------- */
function httpTransport(o, note, timeoutMs) {
  const url = String(o.url);
  let session = null, version = null;
  /** @type {any} */
  const info = { transport: 'streamable-http', url, sessionId: null, statusLog: [] };
  const headersFor = (extra = {}) => ({ 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(o.headers || {}), ...(session ? { 'mcp-session-id': session } : {}), ...(version ? { 'mcp-protocol-version': version } : {}), ...extra });
  /** @param {any} msg @param {any} [o1] */
  async function post(msg, { expectId, timeout = timeoutMs, headers = {}, keepRaw = false } = {}) {
    note('out', msg);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    const started = Date.now();
    let r;
    try { r = await fetch(url, { method: 'POST', headers: headersFor(headers), body: JSON.stringify(msg), signal: ctl.signal, redirect: 'manual' }); }
    catch (e) { clearTimeout(timer); throw new McpError(ctl.signal.aborted ? `No answer within ${Math.round(timeout / 1000)} s (${msg.method || 'message'})` : `Cannot reach the server: ${String(e.cause && e.cause.code || e.message)}`); }
    const sid = r.headers.get('mcp-session-id');
    if (sid && !session) { session = sid; info.sessionId = sid; }
    const ct = String(r.headers.get('content-type') || '');
    info.statusLog.push({ method: msg.method || 'response', status: r.status, contentType: ct.split(';')[0], ms: Date.now() - started });
    const out = { status: r.status, contentType: ct, headers: Object.fromEntries(r.headers), json: null };
    try {
      if (expectId === undefined) { out.text = (await r.text().catch(() => '')).slice(0, 300); return out; }
      if (/text\/event-stream/.test(ct)) {
        let found = null;
        await readSse(r.body, ({ data }) => { let m; try { m = JSON.parse(data); } catch (_) { return true; } note('in', m, { sse: true }); if (m.id === expectId && (m.result !== undefined || m.error !== undefined)) { found = m; return false; } return true; }, ctl.signal);
        out.json = found;
      } else {
        const text = await r.text();
        try { out.json = JSON.parse(text); } catch (_) { out.json = null; out.text = text.slice(0, 500); }
        if (out.json) note('in', out.json);
        if (Array.isArray(out.json)) out.json = out.json.find((m) => m.id === expectId) || null;
      }
    } finally { clearTimeout(timer); }
    out.ms = Date.now() - started;
    if (keepRaw) return out;
    if (r.status === 401 || r.status === 403) throw new McpError(`The server refused the request (HTTP ${r.status})${o.headers && Object.keys(o.headers).length ? '' : ' — it may need an access token (Authorization header)'}.`, { status: r.status });
    if (!out.json) throw new McpError(`HTTP ${r.status}${ct ? ' ' + ct.split(';')[0] : ''}: no JSON-RPC answer to ${msg.method || 'the message'}${out.text ? ` (${out.text.slice(0, 120)})` : ''}`, { status: r.status });
    return out.json;
  }
  /** @param {any} o0 */
  async function other({ method, headers = {} }) {
    try {
      const r = await fetch(url, { method, headers: { ...headersFor(), accept: 'text/event-stream', ...headers }, signal: AbortSignal.timeout(5000), redirect: 'manual' });
      const ct = String(r.headers.get('content-type') || '');
      if (/event-stream/.test(ct)) r.body.cancel().catch(() => {}); else await r.text().catch(() => '');
      return { status: r.status, contentType: ct };
    } catch (e) { return { status: 0, error: String(e.message) }; }
  }
  return {
    info,
    setVersion: (v) => { version = v || null; info.protocolVersion = v; },
    /** @param {any} msg @param {any} [o1] */
    send: (msg, { expectId, timeout, notification } = {}) => post(msg, { expectId: notification ? undefined : expectId, timeout }),
    raw: (msg, opts = {}) => (opts.method && opts.method !== 'POST' ? other(opts) : post(msg, { ...opts, keepRaw: true, expectId: msg && msg.id !== undefined ? msg.id : undefined })),
    async close() { if (session) { try { await fetch(url, { method: 'DELETE', headers: headersFor(), signal: AbortSignal.timeout(5000) }); } catch (_) { /* optional */ } } },
  };
}

/* --------------------------------------- HTTP + SSE (2024-11-05) --------------------------------------- */
async function sseTransport(o, note, timeoutMs) {
  const ctl = new AbortController();
  const pending = new Map();
  let endpoint = null;
  const info = { transport: 'http+sse', url: String(o.url), statusLog: [] };
  const r = await fetch(String(o.url), { headers: { accept: 'text/event-stream', ...(o.headers || {}) }, signal: ctl.signal });
  if (!r.ok || !/event-stream/.test(r.headers.get('content-type') || '')) { ctl.abort(); throw new McpError(`HTTP ${r.status}: the server does not answer as MCP (neither Streamable HTTP nor HTTP+SSE).`, { status: r.status }); }
  await new Promise((ok, no) => {
    const timer = setTimeout(() => no(new McpError('The SSE stream sent no endpoint.')), timeoutMs);
    readSse(r.body, ({ event, data }) => {
      if (event === 'endpoint') { endpoint = new URL(data, o.url).toString(); clearTimeout(timer); ok(); return true; }
      let m; try { m = JSON.parse(data); } catch (_) { return true; }
      note('in', m, { sse: true });
      if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      return true;
    }, ctl.signal);
  });
  if (new URL(endpoint).origin !== new URL(o.url).origin) { ctl.abort(); throw new McpError('The SSE endpoint points to another origin; refused.'); }
  info.endpoint = endpoint;
  /** @param {any} msg @param {any} [o] */
  async function send(msg, { expectId, timeout = timeoutMs, notification } = {}) {
    note('out', msg);
    const wait = notification ? null : new Promise((ok, no) => { const t = setTimeout(() => { pending.delete(expectId); no(new McpError(`No answer within ${Math.round(timeout / 1000)} s (${msg.method})`)); }, timeout); pending.set(expectId, (m) => { clearTimeout(t); ok(m); }); });
    const p = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...(o.headers || {}) }, body: JSON.stringify(msg), signal: AbortSignal.timeout(timeout) });
    info.statusLog.push({ method: msg.method || 'response', status: p.status });
    await p.text().catch(() => '');
    return notification ? { status: p.status } : wait;
  }
  return { info, send, raw: async (msg, opts = {}) => (opts.method ? { status: 0 } : { status: 0, json: await send(msg, { expectId: msg.id }).catch(() => null) }), close: async () => ctl.abort() };
}

/* ------------------------------------------------ stdio ------------------------------------------------ */
function stdioTransport(o, note, timeoutMs) {
  const child = spawn(o.command, o.args || [], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...(o.env || {}) } });
  const pending = new Map();
  const info = { transport: 'stdio', command: [o.command, ...(o.args || [])].join(' '), stderr: '', nonJson: 0 };
  let buf = '';
  const failAll = (why) => { for (const f of pending.values()) f({ error: { code: -32000, message: why } }); pending.clear(); };
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch (_) { info.nonJson++; continue; }
      note('in', m);
      if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    }
  });
  child.stderr.on('data', (c) => { if (info.stderr.length < 4000) info.stderr += c; });
  child.stdin.on('error', () => {});
  const exited = new Promise((ok) => child.on('exit', (code) => { info.exitCode = code; failAll(`The server process exited (${code}).`); ok(); }));
  child.on('error', (e) => { info.spawnError = e.message; failAll('Cannot start the server: ' + e.message); });
  /** @param {any} msg @param {any} [o] */
  async function send(msg, { expectId, timeout = timeoutMs, notification } = {}) {
    note('out', msg);
    child.stdin.write(JSON.stringify(msg) + '\n');
    if (notification) return {};
    return new Promise((ok, no) => { const t = setTimeout(() => { pending.delete(expectId); no(new McpError(`No answer within ${Math.round(timeout / 1000)} s (${msg.method})`)); }, timeout); pending.set(expectId, (m) => { clearTimeout(t); ok(m); }); });
  }
  return { info, send, raw: async (msg, opts = {}) => (opts.method ? { status: 0 } : { status: 0, json: await send(msg, { expectId: msg.id }).catch(() => null) }), close: async () => { child.kill(); await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]); } };
}

module.exports = { connect, readSse, McpError, VERSIONS };
