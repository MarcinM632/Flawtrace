#!/usr/bin/env node
// Mutation testing autotestów przez mutację odpowiedzi API (bez przebudowy aplikacji, dla każdego stosu).
//
// Proxy stoi między suitą a aplikacją (suita dostaje BASE_URL = adres proxy). Najpierw przebieg bazowy: suita musi
// przejść, a proxy zapisuje, jakie odpowiedzi widziała. Z nich powstają mutanty — każdy zmienia JEDNĄ rzecz w
// odpowiedziach jednego endpointu: liczbę o 1, tekst, wartość logiczną, usuwa pole, skraca listę albo zamienia
// odpowiedź błędu na sukces. Dla każdego mutanta suita biegnie od nowa:
//   killed      — suita padła: jakiś test sprawdza tę rzecz,
//   survived    — suita przeszła mimo zmiany: ŻADEN test tego nie sprawdza (konkretna luka w asercjach),
//   not-reached — w tym przebiegu nikt nie wywołał endpointu (nie liczy się do wyniku).
// Suita musi przejść dwa razy z rzędu bez mutanta (powtarzalność): inaczej porażki wynikają ze stanu danych, nie z
// mutacji, i wynik byłby zawyżony.
//   refused     — aplikacja odmówiła wywołań za tempo (429) także po odczekaniu: nie wiadomo, nie liczy się do wyniku.
// Wynik mutacyjny = killed / (killed + survived). Pola identyfikatorów, dat i linków nie są mutowane: ich zmiana
// psuje następne wywołania i "zabijałaby" mutanta sztucznie, zawyżając wynik.
//
// page (the path of the page under test): the suite is a browser. A page also loads what has nothing to do with the scenario
// (settings, the signed-in user, fields nobody sees). Breaking that says nothing about the test, so only what belongs to the
// scenario is broken: what the page writes, and in the answers the values it has sent, the values that changed meanwhile and
// the lists that hold them. A scenario that writes nothing is checked on the answers only the page under test asks for. A page
// rarely shows the answer to a write, so a write has one mutant: it is refused (HTTP 500) and never reaches the application.
// Calls the tests make themselves, past the page (to prepare data or clean up), are never broken. "main" marks what every
// test of the scenario must notice: a refused write, an accepted mistake, an empty list, another text than the one typed.
// A number or a flag may not be visible on the page, so a test that misses only those is not a bad one.
//
// A test that a mutant stops halfway does not reach its clean-up. What it created is then removed the way the suite removes it
// when it passes (learned from the passing run), so that the next run starts from the same data. At the end the suite runs once
// more without a mutant: when it fails, the "killed" mutants prove nothing and there is no score.
//
// CLI: node lib/mutation-proxy.js --target https://test.example.com --cmd "npx playwright test" [--env BASE_URL]
//      [--also https://api.example.com] [--max 40] [--only "GET /orders"] [--timeout 600] [--json]
// Bez zależności — plik można skopiować do repozytorium testów i uruchomić w CI.
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const { spawn } = require('child_process');

const SKIP_FIELD = /(^|_|\.)(id|uuid|guid|token|etag|href|url|uri|link|links|self|cursor|next|prev|created\w*|updated\w*|modified\w*|timestamp|date|time|expires\w*)$/i;
const SKIP_CAMEL = /[a-z0-9](?:I[dD]|At)$/; // orderId, createdAt, but not "paid", "valid" or "format"
const MAX_DEPTH = 3;
/** Fields that are not data of the application: identifiers, dates, links, and what a framework adds ($schema, _links, __typename). */
const skipped = (k) => SKIP_FIELD.test(k) || SKIP_CAMEL.test(k) || /^[$_]/.test(k);
/** A query sent with POST is a read as well: a GraphQL query, a search. */
const isRead = (key) => /^(?:GET|HEAD|OPTIONS)\b/.test(key) || /^POST \S+ query\b/.test(key) || /^POST \S*\/(?:search|find|filter|lookup|query)$/i.test(key);
const addressOf = (key) => key.split(' ')[1] || '';
const SIGN_IN = /(?:^|\/)(?:log-?in|sign-?in|sessions?|token|refresh|auth\w*|oauth2?)(?:\/|$)/i;
/** What a value says, without the fields that differ from call to call. */
const gist = (body) => JSON.stringify(body, (k, v) => (k && skipped(k) ? undefined : v)) || '';
/** All values in a request, with their names: [name, value]. A form counts too. */
function valuesIn(body, name = '', depth = 0) {
  if (body === null || body === undefined || depth > 5) return [];
  if (typeof body !== 'object') return [[name, String(body)]];
  return Object.entries(body).flatMap(([k, v]) => valuesIn(v, Array.isArray(body) ? name : k, depth + 1));
}
function sentIn(type, buf) {
  try {
    if (/json/i.test(type)) return valuesIn(JSON.parse(buf.toString('utf8')));
    if (/x-www-form-urlencoded/i.test(type)) return [...new URLSearchParams(buf.toString('utf8'))];
  } catch (_) { /* not what it says it is */ }
  return [];
}

/** /orders/42/items/3fa8... → /orders/{id}/items/{id} */
const template = (p) => String(p).split('?')[0].split('/').map((s) => (/^\d+$/.test(s) || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(s) || /^[0-9a-f]{24}$/i.test(s) ? '{id}' : s)).join('/');
/** All GraphQL calls share one address, so the operation is a part of the name: "POST /graphql query Orders". */
function operation(req, sent) {
  if (req.method !== 'POST' || !/json/i.test(req.headers['content-type'] || '') || !sent.includes('"query"')) return '';
  try {
    const o = [].concat(JSON.parse(sent.toString('utf8')))[0], text = String(o.query || '').replace(/#.*/g, '').trim();
    const m = /^(?:(query|mutation|subscription)\b\s*(\w*)|\{\s*(\w+))/.exec(text);
    return m ? ` ${m[1] || 'query'} ${o.operationName || m[2] || m[3] || ''}`.trimEnd() : '';
  } catch (_) { return ''; }
}

/* ------------------------------------------- what a run leaves behind ------------------------------------------- */
const ID_FIELD = /^(?:_?id|uuid|guid|key|hash|slug|code|number|identifier)$/i;
/** The identifiers of a created record: the fields named like one, at the top of the answer or one level below. */
function idsOf(body, prefix = '') {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return [];
  const own = Object.entries(body).filter(([k, v]) => ID_FIELD.test(k) && (typeof v === 'number' || typeof v === 'string') && String(v)).map(([k, v]) => [prefix + k, String(v)]);
  return prefix ? own : [...own, ...Object.entries(body).flatMap(([k, v]) => idsOf(v, k + '.'))];
}
const segments = (p) => String(p).split('?')[0].split('/').map((s) => { try { return decodeURIComponent(s); } catch (_) { return s; } });
/** What a creation makes, from its address: /projects/3/tasks and /tasks/create make "tasks". */
const kindOf = (path) => template(path).split('/').filter((s) => s && s !== '{id}' && !/^(?:create|new|add|register)$/i.test(s)).pop() || '';
/**
 * How the suite removes what it creates, learned from a passing run: Map(creation -> the parts of the address of its DELETE).
 * Two records of different kinds can have the same number, so the DELETE must name the kind just before the identifier
 * (/tasks/55). And only a creation whose every record was removed in that run counts: the suite would remove it again.
 */
function learnRemovals(made, removed) {
  const rules = new Map(), bad = new Set();
  for (const one of made) {
    const own = segments(one.path), kind = kindOf(one.path);
    const found = one.ids.filter(([, v]) => !own.includes(v)) // an identifier already in the address: a change of a record, not a creation
      .map(([field, v]) => ({ field, parts: removed.map(segments).find((p) => p.some((s, i) => i > 0 && s === v && p[i - 1] === kind)), v })).find((x) => x.parts);
    if (!found) { bad.add(one.key); continue; }
    if (!rules.has(one.key)) rules.set(one.key, found.parts.map((s, i) => (s === found.v && found.parts[i - 1] === kind ? { field: found.field } : s === own[i] ? { same: i } : s)));
  }
  for (const key of bad) rules.delete(key);
  return rules;
}
/** The address of the DELETE that removes one created record, or '' when it is not known. */
function removalOf(rules, one) {
  const parts = rules.get(one.key), own = segments(one.path), ids = new Map(one.ids);
  if (!parts || parts.some((p) => p.field && !ids.has(p.field))) return '';
  return parts.map((p) => encodeURIComponent(typeof p === 'string' ? p : p.field ? ids.get(p.field) : own[p.same])).join('/');
}

/* ------------------------------------------------ mutanty ------------------------------------------------ */
function paths(v, prefix = '', depth = 0, out = []) {
  if (depth > MAX_DEPTH || v == null || typeof v !== 'object') return out;
  if (Array.isArray(v)) {
    out.push({ path: prefix, kind: 'array', value: v });
    if (v.length && typeof v[0] === 'object') paths(v[0], `${prefix}[0]`, depth + 1, out);
    return out;
  }
  for (const [k, x] of Object.entries(v)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (skipped(k) || (typeof x === 'string' && /^(?:https?:)?\/\//.test(x))) continue;
    if (x !== null && typeof x === 'object') { paths(x, p, depth + 1, out); continue; }
    out.push({ path: p, kind: typeof x, value: x });
  }
  return out;
}
/** Mutanty z zapisanych odpowiedzi: { id, endpoint, op, path, describe } — kolejność stała. */
function generate(recorded, { max = 40, only = '', page = '', sent = [] } = {}) {
  const out = [];
  sent = sent.filter(([, v]) => v !== '');
  const texts = [...new Set(sent.map(([, v]) => v).filter((v) => v.length > 2))];
  /** Does this field of an answer belong to the scenario: it changed during the run, or it returns what the page has sent. */
  const own = (r, f) => (r.fields || []).includes(f.path) || (f.kind === 'array' ? texts.some((v) => JSON.stringify(f.value).includes(JSON.stringify(v)))
    : sent.some(([name, v]) => v === String(f.value) && (name === f.path.split('.').pop() || (f.kind === 'string' && v.length > 2))));
  const keys = Object.keys(recorded).filter((k) => !only || k.startsWith(only)).sort();
  for (const key of keys) {
    const r = recorded[key];
    // Najpierw "błąd → sukces": sprawdza, czy testy negatywne w ogóle coś weryfikują; nie może wypaść przez limit.
    if (r.error) out.push({ endpoint: key, op: 'error-to-success', path: '', describe: `${r.error.status} error → 200 OK (the API "accepts" what it refused)` });
    if (r.ok && page && !isRead(key)) { out.push({ endpoint: key, op: 'refuse', path: '', describe: `answers with a 500 error instead of ${r.ok.status} (the app could not do it)` }); continue; }
    if (r.ok) {
      const all = paths(r.ok.body), mine = page && !SIGN_IN.test(addressOf(key)) ? all.filter((f) => own(r, f)) : [];
      r.own = mine.length > 0;
      for (const f of mine.length ? mine : all) {
        const at = f.path || '(body)';
        if (f.kind === 'number') out.push({ endpoint: key, op: 'num+1', path: f.path, describe: `${at}: ${f.value} → ${f.value + 1}` });
        else if (f.kind === 'string') out.push({ endpoint: key, op: 'str', path: f.path, describe: `${at}: "${String(f.value).slice(0, 30)}" → changed text` });
        else if (f.kind === 'boolean') out.push({ endpoint: key, op: 'bool', path: f.path, describe: `${at}: ${f.value} → ${!f.value}` });
        else if (f.kind === 'array' && f.value.length && page) out.push({ endpoint: key, op: 'empty', path: f.path, describe: `${at}: list of ${f.value.length} → empty` }); // on a page nobody knows the place of the test's own record
        else if (f.kind === 'array' && f.value.length) out.push({ endpoint: key, op: 'drop-last', path: f.path, describe: `${at}: list of ${f.value.length} → ${f.value.length - 1} (last element dropped)` });
        if (f.path && f.kind !== 'array' && !page) out.push({ endpoint: key, op: 'remove', path: f.path, describe: `${at}: field removed` });
      }
    }
  }
  // Równomiernie po endpointach, gdy mutantów jest więcej niż limit (żeby nie zjeść limitu na jednym endpoincie).
  const evenly = (some) => {
    const byEp = new Map();
    for (const m of some) { if (!byEp.has(m.endpoint)) byEp.set(m.endpoint, []); byEp.get(m.endpoint).push(m); }
    const list = [...byEp.values()], most = Math.max(0, ...list.map((l) => l.length));
    return Array.from({ length: most }, (_, i) => list.map((l) => l[i]).filter(Boolean)).flat();
  };
  /** 0: a part of the scenario; 1: only the page under test asks for it; 2: every page does. */
  const same = (p) => String(p).replace(/\/+$/, '') === String(page).replace(/\/+$/, '');
  const told = keys.some((k) => (recorded[k].from || []).some(same)); // an application may hide which page asks (Referrer-Policy)
  const rank = (key) => {
    const r = recorded[key];
    if (r.own || (!isRead(key) && !SIGN_IN.test(addressOf(key)))) return 0;
    return !told || (r.from || []).every(same) ? 1 : 2;
  };
  const group = page ? [0, 1].map((n) => out.filter((m) => rank(m.endpoint) === n)).find((g) => g.length) : null;
  const pick = evenly(group || out).slice(0, max);
  if (group && rank(group[0].endpoint) === 0) for (const m of pick) if (['refuse', 'error-to-success', 'empty'].includes(m.op) || (m.op === 'str' && texts.includes(getAt(recorded[m.endpoint].ok.body, m.path)))) m.main = true;
  return pick.map((m, i) => ({ id: `M${i + 1}`, ...m }));
}
function getAt(o, p) { return p.split(/\.|\[(\d+)\]/).filter(Boolean).reduce((a, k) => (a == null ? undefined : a[k]), o); }
function parentOf(o, p) {
  const parts = p.split(/\.|\[(\d+)\]/).filter(Boolean);
  const last = parts.pop();
  return { parent: parts.reduce((a, k) => (a == null ? undefined : a[k]), o), key: last };
}
/** Every place a path with [0] stands for: the same field of each element of the list. */
function spots(o, p) {
  const i = p.indexOf('[0]');
  if (i < 0) return [p];
  const head = p.slice(0, i), rest = p.slice(i + 3).replace(/^\./, ''), arr = i ? getAt(o, head) : o;
  if (!Array.isArray(arr)) return [];
  return arr.flatMap((el, k) => (rest ? spots(el, rest).map((x) => `${head}[${k}]${x.startsWith('[') ? '' : '.'}${x}`) : [`${head}[${k}]`]));
}
/** Zastosuj mutanta do ciała JSON (kopia). Zwraca { body, status } albo null, gdy nie ma czego zmienić. */
function apply(m, status, body) {
  if (m.op === 'error-to-success') return status >= 400 && status < 500 ? { status: 200, body } : null;
  if (status < 200 || status >= 300 || body == null || typeof body !== 'object') return null;
  const b = JSON.parse(JSON.stringify(body));
  const targets = spots(b, m.path);
  let changed = false;
  for (const p of targets) {
    if (m.op === 'empty') { const arr = p ? getAt(b, p) : b; if (Array.isArray(arr) && arr.length) { arr.length = 0; changed = true; } continue; }
    if (m.op === 'drop-last') { const arr = p ? getAt(b, p) : b; if (Array.isArray(arr) && arr.length) { arr.pop(); changed = true; } continue; }
    const { parent, key } = parentOf(b, p);
    if (!parent || !(key in parent)) continue;
    const v = parent[key];
    if (m.op === 'remove') { delete parent[key]; changed = true; }
    else if (m.op === 'num+1' && typeof v === 'number') { parent[key] = v + 1; changed = true; }
    else if (m.op === 'str' && typeof v === 'string') { const half = v.length >> 1; parent[key] = `${v.slice(0, half)}~mut~${v.slice(half)}`; changed = true; } // inside the text: a test that looks for a part of it must see the change too
    else if (m.op === 'bool' && typeof v === 'boolean') { parent[key] = !v; changed = true; }
  }
  return changed ? { status, body: b } : null;
}

/* ------------------------------------------------ proxy ------------------------------------------------ */
/** The seconds to wait after a 429: Retry-After (seconds or a date), 30 when the answer does not say; at most 90. */
function waitOf(v) {
  const s = v == null || v === '' ? NaN : /^\d+$/.test(String(v)) ? Number(v) : (Date.parse(String(v)) - Date.now()) / 1000;
  return Number.isFinite(s) ? Math.min(90, Math.max(1, Math.ceil(s))) : 30;
}
const PACE_TRIES = 2;
const pathOf = (url) => { try { return new URL(url).pathname; } catch (_) { return ''; } };
/** Text answers, where a page can find the address of its API. */
const TEXT = /^(?:text\/(?!event-stream)|application\/(?:[\w.+-]*\+)?(?:json|javascript|x-javascript|ecmascript|xml)\b)/i;
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
/**
 * Replaces one address of the application with another in a text: written plainly, escaped as in JSON (http:\/\/ or
 * http:\u002F\u002F), or percent-encoded in a query string. An address that only begins the same way is another one:
 * http://host:80 is not http://host:8080, and http://host is not http://host.example.com.
 */
function swapper(from, to) {
  const f = new URL(from), t = new URL(to), COLON = '(?::|%3[aA])', SLASH = '(\\\\?/|\\\\u002[fF]|%2[fF])';
  const name = LOOPBACK.includes(f.hostname) ? `(?:${LOOPBACK.map(esc).join('|')})` : esc(f.hostname);
  const port = f.port ? COLON + f.port : `(?:${COLON}${f.protocol === 'https:' ? 443 : 80})?`;
  const scheme = f.protocol.slice(0, -1), socket = scheme === 'https' ? 'wss' : 'ws';
  const re = new RegExp(`\\b(${scheme}|${socket})(:|%3[aA])${SLASH}${SLASH}${name}${port}(?![\\w-]|\\.\\w|${COLON}\\d)`, 'g');
  return (text) => text.replace(re, (_, p, colon, s1, s2) => {
    const plain = t.protocol.slice(0, -1);
    return (p === socket ? plain.replace('http', 'ws') : plain) + colon + s1 + s2 + (colon === ':' ? t.host : t.host.replace(':', colon));
  });
}

/**
 * The proxy in front of the application: { url, state, close }. A page calls its API by a path or by its full address. A full
 * address leads around the proxy, so in what the browser gets the address of the application is replaced with the local one,
 * and in what the application gets it is put back (Origin, Referer, links in a request): the application sees a usual visit.
 * also: further addresses of the same application, for example its API on another host; each has its own local address.
 */
async function startProxy(target, also = []) {
  /** @type {any} paced: endpoint -> seconds to wait, for the calls of this run that the app refused for their pace */
  const state = { mode: 'record', mutant: null, applied: 0, recorded: {}, sent: [], paced: new Map(), made: [], removed: [] };
  const sides = [new URL(target), ...also.map((u) => new URL(u))].filter((u, i, all) => all.findIndex((x) => x.origin === u.origin) === i).map((t) => ({ t, url: '', server: http.createServer() }));
  const toLocal = [], toApp = [], open = new Set();
  const all = (list, text) => list.reduce((x, swap) => swap(x), text);
  /** A body as bytes: only the addresses in it change, whatever its character set. */
  const bytes = (list, buf) => Buffer.from(all(list, buf.toString('latin1')), 'latin1');
  const headersFor = (side, req) => ({ ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, typeof v === 'string' ? all(toApp, v) : v])), host: side.t.host });
  for (const side of sides) {
    const { t, server } = side, secure = t.protocol === 'https:', port = Number(t.port) || (secure ? 443 : 80);
    const basePath = t.pathname.replace(/\/+$/, '');
    server.on('request', (req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const got = Buffer.concat(chunks), path = all(toApp, req.url), key = `${req.method} ${template(path)}${operation(req, got)}`;
        const mode = state.page && !req.headers['sec-fetch-mode'] ? 'pass' : state.mode; // only a browser says how it fetches: a call without it is the test's own
        if (mode === 'mutate' && state.mutant && state.mutant.op === 'refuse' && state.mutant.endpoint === key) {
          state.applied++;
          res.writeHead(500, { 'content-type': 'application/json', 'access-control-allow-origin': req.headers.origin || '*', 'access-control-allow-credentials': 'true' });
          return res.end('{"message":"Internal Server Error"}');
        }
        /** @type {any} */
        const headers = { ...headersFor(side, req), 'accept-encoding': 'identity' };
        let sent = got;
        if (sent.length && (TEXT.test(req.headers['content-type'] || '') || /x-www-form-urlencoded/i.test(req.headers['content-type'] || ''))) { sent = bytes(toApp, sent); headers['content-length'] = sent.length; delete headers['transfer-encoding']; }
        const up = (secure ? https : http).request({ protocol: t.protocol, hostname: t.hostname, port, method: req.method, path: basePath + path, headers }, (ur) => {
          /** @type {any} */
          const h = Object.fromEntries(Object.entries(ur.headers).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => all(toLocal, x)) : all(toLocal, String(v))]));
          if (h['set-cookie']) h['set-cookie'] = [].concat(h['set-cookie']).map((c) => c.replace(/;\s*domain=[^;]*/i, '')); // a cookie of the application's host is refused on the local address
          const type = h['content-type'] || '';
          if (/event-stream/i.test(type)) { res.on('close', () => ur.destroy()); res.writeHead(ur.statusCode, h); return ur.pipe(res); } // it never ends, so it cannot be collected first
          const out = [];
          ur.on('data', (c) => out.push(c));
          ur.on('end', () => {
            let buf = Buffer.concat(out);
            let status = ur.statusCode;
            if (status === 429) state.paced.set(key, Math.max(state.paced.get(key) || 0, waitOf(h['retry-after'])));
            const isJson = /json/i.test(type);
            let body = null;
            if (isJson) { try { body = JSON.parse(buf.toString('utf8') || 'null'); } catch (_) { body = null; } }
            if (status >= 200 && status < 300) {
              if (req.method === 'DELETE') state.removed.push(path);
              else if (/^(?:POST|PUT)$/.test(req.method) && !SIGN_IN.test(template(path)) && idsOf(body).length) state.made.push({ key, path, ids: idsOf(body), headers, side });
            }
            if (mode === 'record' && (isJson || (state.page && !isRead(key)))) {
              const r = state.recorded[key] || (state.recorded[key] = { calls: 0 });
              r.calls++;
              if (state.page && !isRead(key) && !SIGN_IN.test(addressOf(key))) state.sent.push(...sentIn(req.headers['content-type'] || '', got));
              const by = pathOf(req.headers.referer);
              if (by && !(r.from = r.from || []).includes(by)) r.from.push(by);
              if (!isJson && status < 400) r.ok = r.ok || { status, body: null }; // a form of a page, or a delete: no body, still a write
              if (status >= 200 && status < 300 && body != null) {
                const first = (r.first = r.first || {})[path], now = paths(body).filter((x) => !x.path.includes('[0]'));
                if (!first) r.first[path] = Object.fromEntries(now.map((x) => [x.path, gist(x.value)]));
                else for (const x of now) if (first[x.path] !== gist(x.value) && !(r.fields = r.fields || []).includes(x.path)) r.fields.push(x.path);
                if (!r.ok || JSON.stringify(body).length > JSON.stringify(r.ok.body).length) r.ok = { status, body }; // the fullest answer: a list may begin empty
              }
              if (status >= 400 && status < 500 && status !== 429 && isJson && !r.error) r.error = { status };
            } else if (mode === 'mutate' && state.mutant && state.mutant.endpoint === key) {
              const m = apply(state.mutant, status, body);
              if (m) {
                state.applied++;
                status = m.status;
                buf = Buffer.from(JSON.stringify(m.body));
                h['content-type'] = 'application/json';
              }
            }
            if (TEXT.test(type)) {
              const was = buf;
              buf = bytes(toLocal, buf);
              if (/html/i.test(type) && !was.equals(buf)) buf = Buffer.from(buf.toString('latin1').replace(/\sintegrity=("[^"]*"|'[^']*')/gi, ''), 'latin1'); // a changed script no longer has its checksum
            }
            delete h['content-length']; delete h['transfer-encoding']; delete h['content-encoding'];
            h['content-length'] = buf.length;
            res.writeHead(status, h);
            res.end(buf);
          });
        });
        up.on('error', (e) => { if (res.headersSent) return res.destroy(); res.writeHead(502, { 'content-type': 'text/plain' }); res.end('mutation proxy: ' + e.message); });
        up.end(sent);
      });
    });
    // WebSocket: passed on as it is, so that a page that needs one works.
    server.on('upgrade', (req, socket, head) => {
      const go = () => {
        up.write(`${req.method} ${basePath + all(toApp, req.url)} HTTP/1.1\r\n${Object.entries(headersFor(side, req)).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
        if (head.length) up.write(head);
        up.pipe(socket); socket.pipe(up);
      };
      const up = secure ? tls.connect({ host: t.hostname, port, servername: t.hostname }, go) : net.connect({ host: t.hostname, port }, go);
      for (const [x, y] of [[up, socket], [socket, up]]) { open.add(x); x.on('error', () => y.destroy()); x.on('close', () => { open.delete(x); y.destroy(); }); }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)));
    side.url = `http://127.0.0.1:${/** @type {import('net').AddressInfo} */ (server.address()).port}`;
    toLocal.push(swapper(t.origin, side.url)); toApp.push(swapper(side.url, t.origin));
  }
  /** Removes what the last run created and did not remove, the way the suite does it. Returns how many records went. */
  const tidy = async (rules) => {
    let n = 0;
    for (const one of state.made.slice().reverse()) {
      const path = removalOf(rules, one), { t } = one.side;
      if (!path || state.removed.some((p) => segments(p).join('/') === segments(path).join('/'))) continue;
      const headers = Object.fromEntries(Object.entries(one.headers).filter(([k]) => !/^(?:content-|transfer-encoding|connection|expect|if-)/i.test(k)));
      n += await new Promise((resolve) => {
        const r = (t.protocol === 'https:' ? https : http).request({ protocol: t.protocol, hostname: t.hostname, port: t.port || (t.protocol === 'https:' ? 443 : 80), method: 'DELETE', path: t.pathname.replace(/\/+$/, '') + path, headers, timeout: 15000 }, (a) => { a.resume(); a.on('end', () => resolve(a.statusCode < 300 ? 1 : 0)); });
        r.on('timeout', () => r.destroy()); r.on('error', () => resolve(0)); r.end();
      });
    }
    return n;
  };
  return { url: sides[0].url, state, tidy, close: async () => { for (const x of open) x.destroy(); await Promise.all(sides.map(({ server }) => new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }))); } };
}

function runCommand(cmd, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const p = spawn(cmd, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out = (out + d).slice(-4000); });
    p.stderr.on('data', (d) => { out = (out + d).slice(-4000); });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; p.kill('SIGKILL'); }, timeoutMs);
    p.on('close', (code) => { clearTimeout(timer); resolve({ code: timedOut ? -1 : code, timedOut, tail: out }); });
  });
}

/**
 * @param {any} o { target, also (further addresses of the application, e.g. its API on another host), cmd, cwd, envVar='BASE_URL', max=40, only='', page='' (path of the page under test, for a browser suite), timeoutMs=600000, log }
 * @returns {Promise<any>} { baseline, score, killed, survived, notReached, refused, tidied, main: { killed, survived }, mutants, survivors }, or { baseline, error }
 */
async function run({ target, also = [], cmd, cwd = process.cwd(), envVar = 'BASE_URL', env = process.env, envFor: makeEnv = null, max = 40, only = '', page = '', timeoutMs = 600000, log = () => {} } = {}) {
  const proxy = await startProxy(target, also);
  proxy.state.page = page;
  try {
    // envFor(proxyUrl): the suite's environment once the proxy address is known (e.g. a rewritten .env file).
    const envFor = makeEnv ? await makeEnv(proxy.url) : { ...env, [envVar]: proxy.url };
    // One run of the suite. When it fails after the app refused some of its calls for their pace (a limit of sign-ins per
    // minute), the failure says nothing about the tests: the run waits and starts again. usual: the endpoints that are
    // refused in every passing run, because the suite tests the limit itself.
    let usual = null, removals = new Map(), left = 0;
    const suite = async () => {
      for (let i = 0; ; i++) {
        Object.assign(proxy.state, { applied: 0, paced: new Map(), made: [], removed: [] }, proxy.state.mode === 'record' ? { recorded: {}, sent: [] } : {});
        const r = await runCommand(cmd, { cwd, env: envFor, timeoutMs });
        left += await proxy.tidy(removals);
        const waits = [...proxy.state.paced].filter(([k]) => !(usual && usual.has(k))).map(([, s]) => s);
        if (r.code === 0 || r.timedOut || !waits.length) return r;
        if (i >= PACE_TRIES) return { ...r, paced: true };
        log(`the app refused calls for their pace (HTTP 429): waiting ${Math.max(...waits)} s, then the same run again`);
        await new Promise((done) => setTimeout(done, Math.max(...waits) * 1000));
      }
    };
    const PACED = 'The app refuses the calls of the suite for their pace (HTTP 429), also after a wait, so nothing can be measured. Raise the limit on the test environment.';
    const base = await suite();
    if (base.paced) return { baseline: { ok: false, code: base.code, tail: base.tail }, error: PACED };
    if (base.code !== 0) return { baseline: { ok: false, code: base.code, tail: base.tail }, error: 'The suite fails without any mutant — fix it first; a mutation score of a red suite means nothing.' };
    // Drugi przebieg bazowy, już bez zapisu: suita, która pada przy powtórce na tych samych danych (zależy od stanu
    // zostawionego przez poprzedni przebieg, np. od liczby rekordów), "zabijałaby" każdego mutanta sama — wynik
    // byłby zawyżony. Taka suita nie dostaje wyniku.
    proxy.state.mode = 'pass';
    removals = learnRemovals(proxy.state.made, proxy.state.removed);
    const first = proxy.state.paced;
    const again = await suite();
    if (again.paced) return { baseline: { ok: false, code: again.code, tail: again.tail }, error: PACED };
    usual = new Set([...first.keys()].filter((k) => proxy.state.paced.has(k)));
    if (again.code !== 0) return { baseline: { ok: false, repeatable: false, code: again.code, tail: again.tail }, error: 'The suite passes once but fails when run again on the same data — it depends on state left by an earlier run. Make the tests independent (create their own data, assert on it, not on totals), then measure.' };
    const endpoints = Object.keys(proxy.state.recorded).length;
    const mutants = generate(proxy.state.recorded, { max, only, page, sent: proxy.state.sent });
    log(`baseline passed, ${endpoints} endpoint(s) seen, ${mutants.length} mutant(s)`);
    proxy.state.mode = 'mutate';
    for (const m of mutants) {
      proxy.state.mutant = m;
      const r = await suite();
      m.result = r.paced ? 'refused' : !proxy.state.applied ? 'not-reached' : r.code !== 0 ? 'killed' : 'survived';
      if (r.timedOut) m.timeout = true;
      log(`${m.id} ${m.result.padEnd(11)} ${m.endpoint} ${m.describe}`);
    }
    const n = (k, some = mutants) => some.filter((m) => m.result === k).length, main = mutants.filter((m) => m.main);
    const killed = n('killed'), survived = n('survived');
    if (left) log(`removed ${left} record(s) that a stopped test left behind`);
    if (killed) {
      proxy.state.mode = 'pass'; proxy.state.mutant = null;
      let end = await suite();
      if (end.code !== 0 && !end.paced) end = await suite(); // twice: one unlucky run is no proof
      if (end.code !== 0 && !end.paced) return { baseline: { ok: false, code: end.code, tail: end.tail }, mutants, error: 'After the check the suite fails without any mutant: a test stopped halfway left something behind on the environment. It could also have failed the runs with a mutant, so there is no score. Let the tests create their own data and remove it also after a failure, clean the environment, then measure again.' };
    }
    const survivors = {};
    for (const m of mutants.filter((x) => x.result === 'survived')) (survivors[m.endpoint] = survivors[m.endpoint] || []).push(m.describe);
    return { baseline: { ok: true, endpoints }, score: killed + survived ? Math.round((killed / (killed + survived)) * 1000) / 10 : null, killed, survived, notReached: n('not-reached'), refused: n('refused'), tidied: left, main: { killed: n('killed', main), survived: n('survived', main) }, mutants, survivors };
  } finally { await proxy.close(); }
}

module.exports = { run, generate, apply, startProxy, template, paths, learnRemovals, removalOf };

if (require.main === module) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const target = arg('--target'), cmd = arg('--cmd');
  if (!target || !cmd) { console.error('usage: node mutation-proxy.js --target <app url> --cmd "<test command>" [--env BASE_URL] [--also <address of its API, when it is on another host>] [--max 40] [--only "GET /orders"] [--timeout 600] [--json]'); process.exit(2); }
  const json = process.argv.includes('--json');
  run({ target, cmd, also: arg('--also') ? String(arg('--also')).split(',') : [], envVar: arg('--env', 'BASE_URL'), max: Number(arg('--max', 40)), only: arg('--only', ''), timeoutMs: Number(arg('--timeout', 600)) * 1000, log: json ? () => {} : console.log }).then((r) => {
    if (json) { console.log(JSON.stringify(r, null, 2)); process.exit(r.error ? 1 : 0); }
    if (r.error) { console.error(r.error + '\n' + (r.baseline.tail || '')); process.exit(1); }
    console.log(`\nmutation score: ${r.score}% (${r.killed} killed, ${r.survived} survived, ${r.notReached} not reached${r.refused ? `, ${r.refused} refused for the pace` : ''})`);
    for (const [ep, list] of Object.entries(r.survivors)) console.log(`\nNo test fails when, in ${ep}:\n` + list.map((d) => '  - ' + d).join('\n'));
  }).catch((e) => { console.error(e); process.exit(2); });
}
