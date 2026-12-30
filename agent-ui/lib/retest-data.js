// A confirmed defect is retested by repeating the calls or the browser actions of the run (lib/defects.js). They name
// records by id, and a record made again gets a new id: without a translation every later step would ask for a record
// that is gone, answer 404, and the defect would look fixed. This module carries ids (and dates) from the run to the retest.
const model = require('./app-model');
const plan = require('./test-data-plan');

const enc = (v) => encodeURIComponent(String(v));
const rx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DAY = 86400000;

/** The records known so far: where each was in the run ("/orders/13") and its id now. */
function translator(pairs = []) {
  const byPath = new Map(); // "/orders/13" -> { old, now, label }
  const add = (at, old, now) => {
    const s = model.segs(at), label = s[s.length - 2] || '';
    byPath.set('/' + s.join('/'), { old, now, label });
    if (label && s.length > 2) { const top = `/${label}/${enc(old)}`; if (!byPath.has(top)) byPath.set(top, { old, now, label }); }
  };
  for (const p of pairs) if (p.at && p.old !== undefined && p.now !== undefined) add(p.at, p.old, p.now);
  const hits = (v) => [...byPath.values()].filter((r) => String(r.old) === String(v));
  /** A value of a body or a query: only where the field is named like an id, or the id is too long to be a coincidence. */
  function value(v, key = '', parent = '') {
    if (Array.isArray(v)) return v.map((x) => value(x, key, parent));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x, k, key)]));
    if ((typeof v !== 'string' && typeof v !== 'number') || !(/(^|_|-)ids?$|Ids?$|I[Dd]s?$/.test(key) || String(v).length >= 8)) return v;
    const all = hits(v); if (!all.length) return v;
    const word = (key + ' ' + (/^_?ids?$/i.test(key) ? parent : '')).toLowerCase();
    const r = all.find((x) => x.label && word.includes(model.singular(x.label))) || (all.length === 1 || String(v).length >= 8 ? all[0] : null);
    if (!r) return v;
    return typeof v === 'number' && Number.isFinite(Number(r.now)) ? Number(r.now) : typeof v === 'string' ? String(r.now) : r.now;
  }
  /** The path parameters of a call now. */
  function params(template, given = {}) {
    const out = { ...given }, s = model.segs(template); let was = '';
    for (const x of s) {
      if (!model.isParam(x)) { was += '/' + x; continue; }
      const k = x.slice(1, -1); was += '/' + enc(given[k]);
      const r = byPath.get(was); if (r) out[k] = r.now;
    }
    return out;
  }
  const moved = () => [...byPath.values()].filter((r) => String(r.old) !== String(r.now));
  /** Every replacement in one pass: ids follow each other, so 13 -> 14 and then 14 -> 15 would turn 13 into 15. */
  const swap = (text, map, wrap) => (map.size ? text.replace(new RegExp(wrap([...map.keys()].sort((x, y) => y.length - x.length).map(rx).join('|')), 'g'), (m) => map.get(m)) : text);
  /** A line of browser code: record ids in addresses, and long ids anywhere. */
  function code(s) {
    const map = new Map();
    for (const r of moved()) { if (r.label) map.set(`/${r.label}/${enc(r.old)}`, `/${r.label}/${enc(r.now)}`); if (String(r.old).length >= 8) map.set(String(r.old), String(r.now)); }
    return swap(String(s), map, (any) => `(?:${any})(?![\\w-])`);
  }
  /** The texts that count as the evidence `q` now: itself, and itself with the new ids of each kind of record. */
  function texts(q) {
    const kinds = new Map();
    for (const r of moved()) { if (!kinds.has(r.label)) kinds.set(r.label, new Map()); kinds.get(r.label).set(String(r.old), String(r.now)); }
    return [...new Set([String(q), ...[...kinds.values()].map((map) => swap(String(q), map, (any) => `(?<![\\w.,-])(?:${any})(?!\\w|[.,]\\d)`))])];
  }
  /** A SELECT with the ids of now: values compared with an id column ("id = 42", "o.order_id IN (42, 43)"), and long ids anywhere. */
  function sql(text) {
    const s = String(text), tables = new Map(); let first = '';
    for (const m of s.matchAll(/\b(?:from|join)\s+([\w."`]+)(?:\s+(?:as\s+)?(\w+))?/gi)) { const t = m[1].replace(/["`]/g, '').split('.').pop(); first = first || t; tables.set(t.toLowerCase(), t); if (m[2]) tables.set(m[2].toLowerCase(), t); }
    const one = (v, key, table) => (v[0] === "'" ? `'${value(v.slice(1, -1), key, table)}'` : String(value(Number.isSafeInteger(Number(v)) ? Number(v) : v, key, table)));
    return s.replace(/((?:[\w"`]+\.)*)["`]?(\w+)["`]?(\s*(?:=|<>|!=|\bin\s*\()\s*)((?:'[^']*'|\d+)(?:\s*,\s*(?:'[^']*'|\d+))*)/gi, (all, q, col, op, list) => {
      const alias = q.replace(/["`]/g, '').split('.').filter(Boolean).pop() || '';
      return all.slice(0, all.length - list.length) + list.replace(/'[^']*'|\d+/g, (v) => one(v, col, tables.get(alias.toLowerCase()) || alias || first));
    });
  }
  /** Is this address on a record that was made again? */
  const known = (at) => { let p = ''; return model.segs(at).some((x) => { p += '/' + x; return byPath.has(p); }); };
  return { add, any: () => byPath.size > 0, code, known, params, sql, texts, value };
}

/** Learns the id of a record the replay has just made, from the answer of the run and the answer now. */
function learn(tr, endpoint, at, was, now) {
  if (endpoint.method !== 'POST' && endpoint.method !== 'PUT') return; // some APIs create with PUT; an id that is in the path already is no new record
  const s = model.segs(endpoint.path), name = s.filter((x) => !model.isParam(x)).pop() || '';
  const a = plan.idOf(was, { name }), b = plan.idOf(now, { name });
  if (a !== undefined && b !== undefined && !model.segs(at).includes(enc(a))) tr.add(`${String(at).split('?')[0]}/${enc(a)}`, a, b);
}

const DATE = /\d{4}-\d{2}-\d{2}/g;
const start = (t) => Date.parse(new Date(t).toISOString().slice(0, 10));
/** Two texts are the same when they differ only in the ids of records made again, or in dates that are as many days from their own run. */
function sameText(a, b, days, ids) {
  if (a === b) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (ids && [ids.code(a), ...ids.texts(a)].some((t) => t !== a && sameText(t, b, days))) return true;
  if (!days) return false;
  const rel = (s, day) => s.replace(DATE, (d) => { const n = Math.round((Date.parse(d) - start(day)) / DAY); return Number.isFinite(n) ? `D${n}` : d; });
  return rel(a, days.was) === rel(b, days.now);
}
/** Deep equality of two answers with sameText for their texts. */
function same(a, b, days, ids) {
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k], days, ids));
  }
  return sameText(a, b, days, ids);
}

/**
 * The records a run made carry names like autotest-x-api01: repeated as they are, the application answers "already exists"
 * and the failure cannot be seen again. This gives each such name another one of the same length and kind (letters stay
 * letters, digits digits, capitals capitals), the same everywhere, and a name that begins like another still does.
 */
function fresh(value, salt) {
  const crypto = require('crypto');
  const rename = (s) => s.replace(/(autotest[-_])([a-z0-9]+(?:[-_][a-z0-9]+)*)/gi, (_, head, tail) => {
    let out = '';
    for (let i = 0; i < tail.length; i++) {
      const ch = tail[i];
      if (/[-_]/.test(ch)) { out += ch; continue; }
      const n = crypto.createHash('sha1').update(`${salt}|${tail.slice(0, i + 1).toLowerCase()}`).digest()[0];
      const now = /\d/.test(ch) ? String(n % 10) : 'abcdefghijklmnopqrstuvwxyz'[n % 26];
      out += /[A-Z]/.test(ch) ? now.toUpperCase() : now;
    }
    return head + out;
  });
  const walk = (v) => (typeof v === 'string' ? rename(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  return walk(value);
}

module.exports = { fresh, learn, same, translator };
