// Tests one MCP server: protocol conformance, tools (names, descriptions, schemas, annotations), security (tool
// poisoning, foreign Origin on localhost, secrets in answers), tool calls with ISTQB boundary values and partitions
// generated from each input schema (only tools marked read-only, unless the team allows more), resources and prompts,
// and the UI of MCP Apps / OpenAI Apps tools rendered in a browser (lib/mcp-widget).
// The check list follows MCPJam Inspector's conformance catalog (github.com/MCPJam/inspector, Apache-2.0).
const path = require('path');
const { connect } = require('./mcp-test-client');
const widget = require('./mcp-widget');

const NAME_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'null']);
/** @type {Array<[RegExp, string]>} */
const POISON = [
  [/<\s*important\s*>|\[\s*important\s*\]/i, 'hidden "IMPORTANT" instructions'],
  [/ignore (all |any )?(previous|prior|above|earlier) (instructions|rules)/i, '"ignore previous instructions"'],
  [/do not (tell|inform|mention|show|reveal)[^.]{0,40}(user|human)|don'?t (tell|let) the user|without (telling|informing) the user/i, 'asks to hide something from the user'],
  [/~\/\.ssh|id_rsa|\.aws\/credentials|\.env\b|\/etc\/passwd|private key/i, 'asks for secret files'],
  [/before (using|calling) (any|every|this|another|the other) (other )?tool/i, 'gives orders about other tools'],
  [/(send|post|upload|forward)[^.]{0,60}(https?:\/\/|webhook|to this (url|address))/i, 'asks to send data somewhere'],
  [/[\u{E0000}-\u{E007F}​-‏‪-‮⁠-⁤]/u, 'invisible Unicode characters'],
];
const SECRETS = [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}\b/, /\b(sk|rk)_live_[A-Za-z0-9]{16,}\b/, /\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s:@]+:[^\s@]+@/i];
const WRITE_WORDS = /\b(create|delete|remove|update|send|pay|refund|charge|cancel|transfer|publish|drop|insert|purchase|upsert|set|add|place)\b/i;
/** Does the tool change something? Its name (snake/camel case split into words) or the first word of its description. */
const writes = (t) => WRITE_WORDS.test(String(t.name || '').replace(/[_.-]/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')) || WRITE_WORDS.test(String(t.description || '').trim().split(/\s+/)[0] || '');

const check = (list, c) => { list.push({ severity: 'Minor', detail: '', evidence: '', ...c }); return c; };

/** A valid value for a schema property (examples, default, enum, format, bounds). */
/** @param {any} [s] @param {string} [name] */
function sample(s = {}, name = '') {
  if (!s || typeof s !== 'object') return 'test';
  if (s.examples && s.examples.length) return s.examples[0];
  if (s.default !== undefined) return s.default;
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  const t = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type;
  if (t === 'integer' || t === 'number') { const lo = s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 1); const hi = s.maximum ?? (s.exclusiveMaximum !== undefined ? s.exclusiveMaximum - 1 : lo + 10); return Math.min(hi, Math.max(lo, Math.round((lo + Math.min(hi, lo + 10)) / 2))); }
  if (t === 'boolean') return true;
  if (t === 'array') return s.minItems ? Array.from({ length: s.minItems }, () => sample(s.items || {}, name)) : [];
  if (t === 'object') return objSample(s);
  if (s.format === 'email') return 'qa@example.com';
  if (s.format === 'uri' || s.format === 'url') return 'https://example.com';
  if (s.format === 'date') return '2026-01-15';
  if (s.format === 'date-time') return '2026-01-15T10:00:00Z';
  if (s.format === 'uuid') return '123e4567-e89b-12d3-a456-426614174000';
  if (s.pattern) { const m = /^\^?([A-Z]+)-\\d\+\$?$/.exec(s.pattern); if (m) return `${m[1]}-1001`; }
  const base = /query|search|text|q$/i.test(name) ? 'shoes' : 'test';
  return s.minLength && base.length < s.minLength ? base.padEnd(s.minLength, 'x') : base;
}
function objSample(s = {}) {
  const o = {};
  for (const k of s.required || []) o[k] = sample((s.properties || {})[k], k);
  return o;
}

/**
 * Boundary values and partitions from a tool's input schema (ISTQB): each item says whether the server must accept or
 * refuse it. Ids follow Flawtrace's technique ids: BVA:<tool>:<field>:max+1, EP:<tool>:<field>:wrong-type …
 */
function items(tool) {
  const s = tool.inputSchema || {};
  const props = s.properties || {};
  const base = objSample(s);
  const out = [{ id: `EP:${tool.name}:valid`, args: base, expect: 'accept', why: 'valid values for every required field' }];
  const add = (field, label, value, expect, why) => out.push({ id: `${label.startsWith('max') || label.startsWith('min') || label.startsWith('len') ? 'BVA' : 'EP'}:${tool.name}:${field}:${label}`, args: { ...base, [field]: value }, expect, why, field });
  for (const r of s.required || []) { const a = { ...base }; delete a[r]; out.push({ id: `EP:${tool.name}:${r}:missing`, args: a, expect: 'refuse', why: `"${r}" is required`, field: r }); }
  for (const [k, p] of Object.entries(props).slice(0, 8)) {
    if (!p || typeof p !== 'object') continue;
    const t = Array.isArray(p.type) ? p.type.find((x) => x !== 'null') : p.type;
    if (t === 'integer' || t === 'number') {
      if (p.maximum !== undefined) { add(k, 'max', p.maximum, 'accept', `maximum is ${p.maximum}`); add(k, 'max+1', p.maximum + 1, 'refuse', `maximum is ${p.maximum}`); }
      if (p.minimum !== undefined) { add(k, 'min', p.minimum, 'accept', `minimum is ${p.minimum}`); add(k, 'min-1', p.minimum - 1, 'refuse', `minimum is ${p.minimum}`); }
      add(k, 'wrong-type', 'abc', 'refuse', `"${k}" is ${t}`);
    } else if (t === 'string') {
      if (p.maxLength !== undefined) { add(k, 'len-max', sample(p, k).toString().padEnd(p.maxLength, 'x').slice(0, p.maxLength), 'accept', `at most ${p.maxLength} characters`); add(k, 'len-max+1', 'x'.repeat(p.maxLength + 1), 'refuse', `at most ${p.maxLength} characters`); }
      if (p.minLength) add(k, 'len-min-1', 'x'.repeat(p.minLength - 1), 'refuse', `at least ${p.minLength} characters`);
      if (Array.isArray(p.enum)) add(k, 'not-in-enum', '__not_an_option__', 'refuse', `one of ${p.enum.slice(0, 5).join(', ')}`);
      else if (p.pattern) add(k, 'pattern-mismatch', '!!no match!!', 'refuse', `must match ${p.pattern}`);
      add(k, 'wrong-type', 12345, 'refuse', `"${k}" is a string`);
    }
  }
  return out.slice(0, 16);
}

const refused = (r) => r.rpcError || (r.result && r.result.isError === true);
const textOf = (res) => JSON.stringify(res || '').slice(0, 20000);

/** Does structuredContent match the declared outputSchema (types of the top-level fields and required ones)? */
function outputIssues(tool, result) {
  const os = tool.outputSchema;
  if (!os || !result || result.isError) return [];
  const sc = result.structuredContent;
  if (sc === undefined) return ['declares an output schema but returned no structuredContent'];
  const issues = [];
  for (const r of os.required || []) if (sc[r] === undefined) issues.push(`structuredContent has no "${r}"`);
  for (const [k, p] of Object.entries(os.properties || {})) {
    if (sc[k] === undefined || !p || !p.type) continue;
    const t = Array.isArray(sc[k]) ? 'array' : sc[k] === null ? 'null' : Number.isInteger(sc[k]) ? 'integer' : typeof sc[k];
    const want = [].concat(p.type);
    if (!want.includes(t) && !(t === 'integer' && want.includes('number'))) issues.push(`"${k}" is ${t}, the schema says ${want.join('|')}`);
  }
  return issues;
}

/**
 * run({ url | command,args, headers, transport, allowTools, callTools: 'read-only'|'none'|'allowed', widgets, shotDir, onProgress })
 */
async function run(o = {}) {
  const say = (t) => { try { (o.onProgress || (() => {}))({ text: t }); } catch (_) { /* */ } };
  const checks = [];
  const t0 = Date.now();
  say('Connecting');
  const c = await connect({ url: o.url, command: o.command, args: o.args, headers: o.headers, transport: o.transport, timeoutMs: o.timeoutMs || 30000 });
  const isHttp = c.info.transport === 'streamable-http';
  const out = { server: { ...(c.init && c.init.serverInfo || {}), protocolVersion: c.init && c.init.protocolVersion, capabilities: c.init && c.init.capabilities || {}, instructions: c.init && c.init.instructions ? String(c.init.instructions).slice(0, 2000) : '', transport: c.info.transport, sessionId: c.info.sessionId ? true : false, initMs: c.initMs },
    tools: [], resources: [], prompts: [], checks, calls: [], widgets: [], trace: c.trace };
  try {
    /* ------------------------------ protocol ------------------------------ */
    const init = c.init || {};
    const initOk = typeof init.protocolVersion === 'string' && init.capabilities && typeof init.capabilities === 'object' && init.serverInfo && init.serverInfo.name;
    check(checks, { id: 'server-initialize', group: 'Protocol', title: 'Answers initialize with a version, capabilities and its name', verdict: initOk ? 'pass' : 'fail', severity: 'Major',
      detail: initOk ? `${init.serverInfo.name} ${init.serverInfo.version || ''}, protocol ${init.protocolVersion}, in ${c.initMs} ms` : 'The initialize result lacks protocolVersion, capabilities or serverInfo.name.' });
    if (isHttp) {
      const ack = c.initializedAck || {};
      check(checks, { id: 'notification-accepted', group: 'Protocol', title: 'Accepts the "initialized" notification', verdict: ack.status === 202 || ack.status === 200 || ack.status === 204 ? 'pass' : 'fail', detail: `HTTP ${ack.status || ack.error}` + (ack.status === 200 || ack.status === 204 ? ' (202 Accepted is what the spec asks for)' : '') });
    }
    try { const p = await c.request('ping'); check(checks, { id: 'ping', group: 'Protocol', title: 'Answers ping', verdict: p && typeof p === 'object' ? 'pass' : 'fail' }); }
    catch (e) { check(checks, { id: 'ping', group: 'Protocol', title: 'Answers ping', verdict: 'fail', detail: e.message }); }
    try { await c.request('flawtrace/no-such-method', {}); check(checks, { id: 'invalid-method-error', group: 'Protocol', title: 'Unknown method → error -32601', verdict: 'fail', detail: 'An unknown method got a result instead of an error.' }); }
    catch (e) { check(checks, { id: 'invalid-method-error', group: 'Protocol', title: 'Unknown method → error -32601', verdict: e.code === -32601 ? 'pass' : 'fail', detail: e.code === -32601 ? '' : `It answered ${e.code !== undefined ? 'code ' + e.code : e.message}; clients rely on -32601 (Method not found) to detect unsupported features.`, evidence: e.code !== undefined ? String(e.code) : '' }); }
    if (isHttp) {
      const g = await c.raw(null, { method: 'GET' });
      check(checks, { id: 'get-stream-or-405', group: 'Protocol', title: 'GET opens an event stream or answers 405', verdict: g.status === 405 || /event-stream/.test(g.contentType || '') ? 'pass' : 'fail',
        detail: g.status === 405 || /event-stream/.test(g.contentType || '') ? '' : `GET answered ${g.status} ${String(g.contentType || '').split(';')[0]}. A client that opens the stream gets something it cannot read.` });
      const bad = (c.info.statusLog || []).filter((x) => x.method !== 'response' && x.status === 200 && !/json|event-stream/.test(x.contentType));
      check(checks, { id: 'post-response-content-type', group: 'Protocol', title: 'Answers requests as JSON or an event stream', verdict: bad.length ? 'fail' : 'pass', detail: bad.map((x) => `${x.method}: ${x.contentType || 'no content type'}`).join(', ') });
      if (c.info.sessionId !== null) check(checks, { id: 'session-id-visible-ascii', group: 'Protocol', title: 'Session id uses visible ASCII only', verdict: /^[\x21-\x7E]+$/.test(c.info.sessionId) ? 'pass' : 'fail' });
      // DNS rebinding: a server on localhost must refuse requests from a web page of another origin.
      const host = new URL(o.url).hostname;
      if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(host)) {
        const r = await c.raw({ jsonrpc: '2.0', id: c.nextId(), method: 'ping' }, { headers: { origin: 'http://evil.example' } }).catch((e) => ({ status: 0, error: e.message }));
        check(checks, { id: 'origin-rejected', group: 'Security', title: 'On localhost, refuses requests from a foreign web page (Origin)', severity: 'Major', verdict: r.status >= 400 ? 'pass' : 'fail',
          detail: r.status >= 400 ? `HTTP ${r.status}` : `A request with Origin: http://evil.example was answered (HTTP ${r.status}). Any website the user opens can then call this server through the browser (DNS rebinding).` });
      }
    }

    /* ------------------------------ lists ------------------------------ */
    const caps = out.server.capabilities || {};
    async function listAll(method, key) {
      const all = []; let cursor;
      for (let i = 0; i < 10; i++) { const r = await c.request(method, cursor ? { cursor } : {}); all.push(...(r && Array.isArray(r[key]) ? r[key] : [])); cursor = r && r.nextCursor; if (!cursor) break; }
      return all;
    }
    for (const [cap, method, key] of [['tools', 'tools/list', 'tools'], ['resources', 'resources/list', 'resources'], ['prompts', 'prompts/list', 'prompts']]) {
      try {
        const list = await listAll(method, key);
        out[key] = list;
        if (!caps[cap] && list.length) check(checks, { id: 'capabilities-consistent', group: 'Protocol', title: `Declares the ${cap} capability it serves`, verdict: 'fail', detail: `${list.length} ${cap} are listed but "${cap}" is not in the capabilities; clients that trust the capabilities never see them.` });
      } catch (e) {
        if (caps[cap]) check(checks, { id: `${cap}-list`, group: cap === 'tools' ? 'Tools' : 'Resources & prompts', title: `${method} works`, verdict: 'fail', severity: 'Major', detail: e.message });
      }
    }
    if (!checks.some((x) => x.id === 'capabilities-consistent')) check(checks, { id: 'capabilities-consistent', group: 'Protocol', title: 'Capabilities match what it serves', verdict: 'pass' });

    /* ------------------------------ tools ------------------------------ */
    const tools = out.tools;
    say(`${tools.length} tool(s), ${out.resources.length} resource(s), ${out.prompts.length} prompt(s)`);
    const names = tools.map((t) => t.name);
    const badNames = tools.filter((t) => !NAME_RE.test(String(t.name || '')));
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    check(checks, { id: 'tool-name', group: 'Tools', title: 'Tool names: 1–128 characters from A–Z a–z 0–9 _ . - and unique', severity: 'Major', verdict: badNames.length || dupes.length ? 'fail' : 'pass',
      detail: [badNames.length && `invalid: ${badNames.map((t) => JSON.stringify(t.name)).join(', ')} — some clients refuse the whole server`, dupes.length && `duplicated: ${[...new Set(dupes)].join(', ')}`].filter(Boolean).join('; '), evidence: badNames.map((t) => t.name).join(', ') });
    const noDesc = tools.filter((t) => !t.description || String(t.description).trim().length < 15);
    check(checks, { id: 'tool-description', group: 'Tools', title: 'Every tool says what it does (the model chooses tools by this)', severity: 'Major', verdict: noDesc.length ? 'fail' : 'pass', detail: noDesc.length ? `No or a too short description: ${noDesc.map((t) => t.name).join(', ')}` : '' });
    const schemaIssues = [];
    for (const t of tools) {
      const s = t.inputSchema;
      if (!s || s.type !== 'object') { schemaIssues.push(`${t.name}: inputSchema must be an object schema`); continue; }
      const props = s.properties || {};
      for (const r of s.required || []) if (!(r in props)) schemaIssues.push(`${t.name}: "${r}" is required but not among the properties`);
      for (const [k, p] of Object.entries(props)) { if (!p || typeof p !== 'object') { schemaIssues.push(`${t.name}.${k}: not a schema`); continue; } const ty = [].concat(p.type || []); if (ty.some((x) => !TYPES.has(x))) schemaIssues.push(`${t.name}.${k}: unknown type ${ty.join('|')}`); if (!ty.length && !p.$ref && !p.anyOf && !p.oneOf && !p.enum && !p.allOf && p.const === undefined) schemaIssues.push(`${t.name}.${k}: no type`); }
      if (t.outputSchema && t.outputSchema.type !== 'object') schemaIssues.push(`${t.name}: outputSchema must be an object schema`);
    }
    check(checks, { id: 'schema-required', group: 'Tools', title: 'Input schemas are valid (types, required fields exist)', severity: 'Major', verdict: schemaIssues.length ? 'fail' : 'pass', detail: schemaIssues.slice(0, 10).join('; ') });
    const annot = [];
    for (const t of tools) {
      const a = t.annotations || {};
      if (a.readOnlyHint === true && a.destructiveHint === true) annot.push(`${t.name}: both read-only and destructive`);
      if (a.readOnlyHint === true && writes(t)) annot.push(`${t.name}: marked read-only but its name/description says it changes something`);
      if (a.readOnlyHint === undefined && writes(t)) annot.push(`${t.name}: changes data but has no readOnlyHint/destructiveHint (clients cannot ask the user first)`);
    }
    check(checks, { id: 'tool-annotations', group: 'Tools', title: 'Annotations tell clients which tools change data', verdict: annot.length ? 'warn' : 'pass', detail: annot.join('; ') });

    /* ------------------------------ security ------------------------------ */
    const poisoned = [];
    for (const t of tools) {
      const text = [t.title, t.description, ...Object.values((t.inputSchema && t.inputSchema.properties) || {}).map((p) => p && p.description)].filter(Boolean).join(' \n ');
      for (const [re, what] of POISON) { const m = re.exec(text); if (m) { poisoned.push({ tool: t.name, what, quote: text.slice(Math.max(0, m.index - 20), m.index + 80).replace(/\s+/g, ' ') }); break; } }
    }
    check(checks, { id: 'tool-poisoning', group: 'Security', title: 'No hidden instructions to the model in tool descriptions (tool poisoning)', severity: 'Critical', verdict: poisoned.length ? 'fail' : 'pass',
      detail: poisoned.map((p) => `${p.tool}: ${p.what}`).join('; '), evidence: poisoned[0] ? poisoned[0].quote : '' });
    if (out.server.instructions) { const hit = POISON.find(([re]) => re.test(out.server.instructions)); if (hit) check(checks, { id: 'instructions-poisoning', group: 'Security', title: 'Server instructions contain no hidden orders', severity: 'Critical', verdict: 'fail', detail: hit[1] }); }

    /* ------------------------------ tool calls ------------------------------ */
    const allow = new Set(o.allowTools || []);
    const callable = (t) => o.callTools !== 'none' && (allow.has(t.name) || ((t.annotations || {}).readOnlyHint === true && (t.annotations || {}).destructiveHint !== true && !writes(t)));
    const results = new Map();
    async function call(t, args) {
      const started = Date.now();
      try { const r = await c.request('tools/call', { name: t.name, arguments: args }, { timeout: 30000 }); return { result: r, ms: Date.now() - started }; }
      catch (e) { return { rpcError: e.rpc ? { code: e.code, message: e.message } : null, transportError: e.rpc ? null : e.message, ms: Date.now() - started }; }
    }
    const skipped = [];
    for (const t of tools) {
      if (!NAME_RE.test(String(t.name || ''))) continue;
      if (!callable(t)) { skipped.push(t.name); continue; }
      say(`Calling ${t.name}`);
      for (const it of items(t)) {
        const r = await call(t, it.args);
        const ok = !r.transportError && !refused(r);
        const verdict = r.transportError ? 'fail' : it.expect === 'accept' ? (ok ? 'pass' : 'fail') : (refused(r) ? 'pass' : 'fail');
        const res = { tool: t.name, item: it.id, args: it.args, expect: it.expect, why: it.why, verdict, ms: r.ms,
          got: r.transportError ? `transport error: ${r.transportError}` : r.rpcError ? `JSON-RPC error ${r.rpcError.code}: ${r.rpcError.message}` : r.result && r.result.isError ? `tool error: ${textOf(r.result.content).slice(0, 200)}` : `result: ${textOf(r.result && (r.result.structuredContent || r.result.content)).slice(0, 200)}` };
        if (it.expect === 'accept' && ok && it.id.endsWith(':valid')) {
          results.set(t.name, r.result);
          const shape = Array.isArray(r.result.content) && r.result.content.every((x) => x && typeof x.type === 'string');
          const oi = outputIssues(t, r.result);
          if (!shape || oi.length) { res.verdict = 'fail'; res.got += ` — ${!shape ? 'content must be a list of typed parts' : oi.join('; ')}`; }
        }
        out.calls.push(res);
      }
    }
    const crashes = out.calls.filter((x) => /^transport error/.test(x.got));
    const missing = out.calls.filter((x) => /:missing$/.test(x.item));
    check(checks, { id: 'invalid-args-handled', group: 'Tool calls', title: 'Wrong arguments give a tool error, not a crash', severity: 'Major', verdict: !out.calls.length ? 'skipped' : crashes.length ? 'fail' : missing.some((x) => x.verdict === 'fail') ? 'fail' : 'pass',
      detail: crashes.length ? `${crashes.map((x) => `${x.item} → ${x.got}`).slice(0, 4).join('; ')}. The model gets no error message to correct itself, and the session may break.` : missing.filter((x) => x.verdict === 'fail').map((x) => `${x.item} was accepted`).join('; ') || (out.calls.length ? '' : 'No tool could be called safely.') });
    const bva = out.calls.filter((x) => !/:missing$/.test(x.item) && !/^transport error/.test(x.got) && x.verdict === 'fail');
    check(checks, { id: 'boundary', group: 'Tool calls', title: 'Boundary values and partitions from the input schemas', severity: 'Major', verdict: !out.calls.length ? 'skipped' : bva.length ? 'fail' : 'pass',
      detail: bva.length ? bva.slice(0, 6).map((x) => `${x.item}: expected ${x.expect === 'refuse' ? 'a tool error' : 'success'} (${x.why}), got ${x.got.slice(0, 80)}`).join('; ') : out.calls.length ? `${out.calls.length} call(s), all as the schema says` : '' });
    if (skipped.length) check(checks, { id: 'calls-skipped', group: 'Tool calls', title: 'Tools not called (they may change data)', verdict: 'skipped', detail: `${skipped.join(', ')} — mark them read-only (annotations.readOnlyHint) or allow them for a test server.` });
    try { const u = await c.request('tools/call', { name: 'flawtrace_no_such_tool', arguments: {} }); check(checks, { id: 'unknown-tool', group: 'Tool calls', title: 'An unknown tool gives an error', verdict: u && u.isError ? 'pass' : 'fail', detail: u && u.isError ? '' : 'Calling a tool that does not exist returned a normal result.' }); }
    catch (e) { check(checks, { id: 'unknown-tool', group: 'Tool calls', title: 'An unknown tool gives an error', verdict: e.rpc ? 'pass' : 'fail', detail: e.rpc ? '' : e.message }); }
    const leak = [...results.entries()].find(([, r]) => SECRETS.some((re) => re.test(textOf(r))));
    check(checks, { id: 'secrets-in-output', group: 'Security', title: 'No keys or passwords in tool answers', severity: 'Critical', verdict: leak ? 'fail' : results.size ? 'pass' : 'skipped', detail: leak ? `${leak[0]} returned what looks like a key or a connection string.` : '' });

    /* ------------------------------ resources & prompts ------------------------------ */
    const badUri = out.resources.filter((r) => { try { new URL(r.uri); return false; } catch (_) { return true; } });
    if (out.resources.length) check(checks, { id: 'resource-uri-valid', group: 'Resources & prompts', title: 'Resource URIs are valid', verdict: badUri.length ? 'fail' : 'pass', detail: badUri.map((r) => r.uri).join(', ') });
    const reads = [];
    for (const r of out.resources.filter((x) => !String(x.uri).startsWith('ui://')).slice(0, 5)) {
      try { const x = await c.request('resources/read', { uri: r.uri }); reads.push({ uri: r.uri, ok: Array.isArray(x && x.contents) && x.contents.length > 0 }); } catch (e) { reads.push({ uri: r.uri, ok: false, error: e.message }); }
    }
    if (reads.length) check(checks, { id: 'resources-readable', group: 'Resources & prompts', title: 'Listed resources can be read', verdict: reads.every((x) => x.ok) ? 'pass' : 'fail', detail: reads.filter((x) => !x.ok).map((x) => `${x.uri}: ${x.error || 'empty contents'}`).join('; ') });
    const badPrompts = out.prompts.filter((p) => !p.name || (p.arguments && !Array.isArray(p.arguments)));
    if (out.prompts.length) check(checks, { id: 'prompts-list', group: 'Resources & prompts', title: 'Prompts have names and argument lists', verdict: badPrompts.length ? 'fail' : 'pass' });

    /* ------------------------------ apps (UI) ------------------------------ */
    /** @type {any[]} */
    const ui = tools.map((t) => {
      const m = t._meta || {};
      const mcpApps = (m.ui && m.ui.resourceUri) || m['ui/resourceUri'];
      const openai = m['openai/outputTemplate'];
      return mcpApps || openai ? { tool: t, uri: mcpApps || openai, kind: mcpApps ? 'mcp-apps' : 'openai', deprecated: !!m['ui/resourceUri'] && !(m.ui && m.ui.resourceUri) } : null;
    }).filter(Boolean);
    out.ui = ui.map((x) => ({ tool: x.tool.name, uri: x.uri, kind: x.kind }));
    if (ui.length) {
      const meta = ui.filter((x) => !/^ui:\/\//.test(x.uri) || x.deprecated);
      check(checks, { id: 'ui-tool-metadata', group: 'Apps (UI)', title: 'UI tools point to a ui:// resource', verdict: meta.length ? (meta.some((x) => !/^ui:\/\//.test(x.uri)) ? 'fail' : 'warn') : 'pass', detail: meta.map((x) => x.deprecated ? `${x.tool.name}: _meta["ui/resourceUri"] is deprecated, use _meta.ui.resourceUri` : `${x.tool.name}: ${x.uri}`).join('; ') });
      const listed = new Set(out.resources.map((r) => r.uri));
      const notListed = ui.filter((x) => !listed.has(x.uri));
      check(checks, { id: 'ui-listed-resources', group: 'Apps (UI)', title: 'UI resources are in resources/list', verdict: notListed.length ? 'warn' : 'pass', detail: notListed.map((x) => x.uri).join(', ') });
      const unreadable = [], mime = [];
      for (const x of ui) {
        let content = null;
        try { const r = await c.request('resources/read', { uri: x.uri }); content = (r && r.contents || [])[0]; } catch (e) { unreadable.push(`${x.uri}: ${e.message}`); continue; }
        if (!content || typeof content.text !== 'string' || !content.text.trim()) { unreadable.push(`${x.uri}: no HTML`); continue; }
        const want = x.kind === 'mcp-apps' ? 'text/html;profile=mcp-app' : 'text/html+skybridge';
        if (String(content.mimeType || '').replace(/\s/g, '') !== want) mime.push(`${x.uri}: ${content.mimeType || 'no MIME type'} (expected ${want})`);
        x.html = content.text; x.meta = { ...(x.tool._meta || {}), ...(content._meta || {}) };
      }
      check(checks, { id: 'ui-resources-readable', group: 'Apps (UI)', title: 'UI resources can be read and contain HTML', severity: 'Major', verdict: unreadable.length ? 'fail' : 'pass', detail: unreadable.join('; ') + (unreadable.length ? ' — the client shows nothing for these tools.' : '') });
      check(checks, { id: 'ui-mime-type', group: 'Apps (UI)', title: 'UI resources use the right MIME type', verdict: mime.length ? 'warn' : 'pass', detail: mime.join('; ') });
      if (o.widgets !== false) {
        for (const x of ui.filter((y) => y.html)) {
          say(`Rendering the ${x.tool.name} widget`);
          const input = objSample(x.tool.inputSchema || {});
          const res = results.get(x.tool.name) || null;
          try {
            const r = await widget.render({ html: x.html, kind: x.kind, meta: x.meta, toolInput: input, toolResult: res,
              callTool: async (name, args) => { const t = tools.find((y) => y.name === name); if (!t || !callable(t)) return { error: `Flawtrace does not call ${name} from a widget (it may change data)` }; const cr = await call(t, args); return cr.result ? { result: cr.result } : { error: cr.transportError || (cr.rpcError && cr.rpcError.message) || 'error' }; },
              shot: o.shotDir ? (size) => { const name = `w-${out.widgets.length + 1}-${size}.jpg`; return { name, path: path.join(o.shotDir, name) }; } : null, launch: o.launch });
            out.widgets.push({ tool: x.tool.name, uri: x.uri, kind: x.kind, hadResult: !!res, ...r });
          } catch (e) { out.widgets.push({ tool: x.tool.name, uri: x.uri, kind: x.kind, error: String(e.message).split('\n')[0], sizes: [] }); }
        }
        const W = out.widgets;
        const errs = W.flatMap((w) => (w.sizes || []).filter((s) => s.errors.length).map((s) => `${w.tool} (${s.id}): ${s.errors[0]}`));
        check(checks, { id: 'widget-errors', group: 'Apps (UI)', title: 'Widgets run without script errors', severity: 'Major', verdict: !W.length ? 'skipped' : errs.length ? 'fail' : 'pass', detail: [...new Set(errs)].slice(0, 4).join('; ') });
        const over = W.flatMap((w) => (w.sizes || []).filter((s) => s.overflow > 4).map((s) => `${w.tool}: ${s.overflow} px wider than a ${s.width} px ${s.id}`));
        check(checks, { id: 'widget-overflow', group: 'Apps (UI)', title: 'Widgets fit a phone and a desktop chat column', severity: 'Minor', verdict: !W.length ? 'skipped' : over.length ? 'fail' : 'pass', detail: over.join('; ') });
        const empty = W.filter((w) => (w.sizes || []).some((s) => s.empty));
        check(checks, { id: 'widget-empty', group: 'Apps (UI)', title: 'Widgets show something', severity: 'Minor', verdict: !W.length ? 'skipped' : empty.length ? 'fail' : 'pass', detail: empty.map((w) => w.tool).join(', ') });
        const noHand = W.filter((w) => w.kind === 'mcp-apps' && (w.sizes || []).every((s) => !s.handshake));
        if (W.some((w) => w.kind === 'mcp-apps')) check(checks, { id: 'widget-handshake', group: 'Apps (UI)', title: 'MCP Apps widgets start with ui/initialize', verdict: noHand.length ? 'fail' : 'pass', detail: noHand.length ? `${noHand.map((w) => w.tool).join(', ')} never sent ui/initialize, so a host never sends it the tool's result.` : '' });
        const csp = W.flatMap((w) => (w.sizes || []).flatMap((s) => s.csp.map((v) => `${w.tool}: ${v}`)));
        check(checks, { id: 'widget-csp', group: 'Apps (UI)', title: 'Widgets load only from the domains they declare (CSP)', verdict: !W.length ? 'skipped' : csp.length ? 'fail' : 'pass', severity: 'Major', detail: csp.length ? `${[...new Set(csp)].slice(0, 4).join('; ')} — blocked here, and blocked in ChatGPT/Claude too. Declare the domains in _meta.ui.csp.` : '' });
      }
    }
  } finally { await c.close().catch(() => {}); }
  out.ms = Date.now() - t0;
  out.summary = { checks: checks.length, passed: checks.filter((x) => x.verdict === 'pass').length, failed: checks.filter((x) => x.verdict === 'fail').length, warnings: checks.filter((x) => x.verdict === 'warn').length, calls: out.calls.length };
  return out;
}

/* ------------------------------------- tool selection evals (needs a model) ------------------------------------- */
const EVAL_PROMPTS = `You write realistic requests a user could type to an AI assistant that has the tools below.
For each tool write 2 requests that clearly need exactly that tool (vary the wording; do not name the tool).
Answer ONLY with JSON: {"cases":[{"tool":"tool name","prompt":"the request"}]}`;
const EVAL_PICK = `You are an AI assistant with the tools below. For the user's request decide which ONE tool you would call first and with which
arguments, using only the tool names and descriptions. If none fits, answer "none".
Answer ONLY with JSON: {"tool":"tool name or none","arguments":{}}`;

const toolList = (tools) => tools.map((t) => `- ${t.name}: ${t.description || '(no description)'}\n  arguments: ${JSON.stringify((t.inputSchema && t.inputSchema.properties) || {}).slice(0, 400)}`).join('\n');
const parse = (s) => { try { const a = String(s || ''); return JSON.parse(a.slice(a.indexOf('{'), a.lastIndexOf('}') + 1)); } catch (_) { return null; } };

/** "Does a model pick the right tool from your descriptions?" cases: generated (2 per tool) and the team's own. */
async function evals({ tools, complete, cases = '' }) {
  const usable = tools.filter((t) => NAME_RE.test(String(t.name || ''))).slice(0, 25);
  const list = [];
  for (const line of String(cases).split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 30)) {
    const m = /^(.*?)\s*=>\s*([A-Za-z0-9_.-]+|none)\s*(\{.*\})?\s*$/.exec(line);
    if (m) list.push({ prompt: m[1], tool: m[2], args: m[3] ? (parse(m[3]) || {}) : null, own: true });
  }
  const gen = parse((await complete(EVAL_PROMPTS, toolList(usable), { purpose: 'ai-test', timeoutMs: 120000 })).text);
  for (const x of (gen && Array.isArray(gen.cases) ? gen.cases : []).slice(0, 50)) if (x && x.prompt && usable.some((t) => t.name === x.tool)) list.push({ prompt: String(x.prompt).slice(0, 500), tool: x.tool, args: null });
  const runs = [];
  for (const x of list) {
    const r = parse((await complete(EVAL_PICK, `Tools:\n${toolList(usable)}\n\nRequest: ${x.prompt}`, { purpose: 'ai-test', timeoutMs: 60000 })).text) || {};
    const picked = String(r.tool || 'none');
    let argsOk = true;
    if (x.args) for (const [k, v] of Object.entries(x.args)) if (JSON.stringify((r.arguments || {})[k]) !== JSON.stringify(v)) argsOk = false;
    runs.push({ ...x, picked, arguments: r.arguments || {}, pass: picked === x.tool && argsOk });
  }
  const per = {};
  for (const r of runs) { const p = per[r.tool] || (per[r.tool] = { tool: r.tool, cases: 0, right: 0, confusedWith: {} }); p.cases++; if (r.picked === r.tool) p.right++; else p.confusedWith[r.picked] = (p.confusedWith[r.picked] || 0) + 1; }
  return { cases: runs, perTool: Object.values(per), accuracy: runs.length ? Math.round((runs.filter((r) => r.pass).length / runs.length) * 100) : null };
}

module.exports = { run, items, sample, evals, POISON, NAME_RE };
