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
  /** The rows of a list the run acted in (lib/ui-row.js) as they read now, where it is clear which record an id is of. */
  const rows = (list) => {
    const now = (t) => { const all = texts(code(t)); return all.length === 2 ? all[1] : all[0]; };
    return list.map((r) => (r && Array.isArray(r.says) ? { ...r, says: r.says.map(now), ...(r.fields ? { fields: r.fields.map(now) } : {}), ...(r.holds ? { holds: r.holds.map(now) } : {}) } : r));
  };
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
  return { add, any: () => byPath.size > 0, code, has: (v) => hits(v).length > 0, moved: (v) => hits(v).map((r) => r.now), now: () => [...byPath.values()].map((r) => String(r.now)), known, params, rows, sql, texts, value };
}

/** A code made for one record: a random one ("RqAhdPFH...", a token) or a number with a prefix ("INV-42"). A date, a word or a price is none. */
const CODE = /^[\w.~+/=-]{8,4000}$/, NUMBERED = /^([A-Za-z]\w{0,11}[-_/.#]|#)\d{1,12}$/;
const AMOUNT = /^(\d{4}-\d{2}-\d{2}.*|[A-Za-z]{0,4}[-+]?\d+[.,]\d+[A-Za-z]{0,4}|\d+[A-Za-z]{1,3}|P[T\d][\dA-Z]*)$/; // a date, "130.99PLN", "500000ms", a length of time
function isCode(a, b) {
  if (a === b || AMOUNT.test(a)) return false;
  const p = (a.match(NUMBERED) || [])[1];
  if (p && p === (b.match(NUMBERED) || [])[1]) return true;
  const random = (s) => CODE.test(s) && /[A-Za-z]/.test(s), digit = (s) => /\d/.test(s);
  return random(a) && random(b) && ((digit(a) && digit(b)) || (a.length === b.length && (digit(a) || digit(b))));
}
/** The codes of a record in two answers that differ in them: [[old, now]]. */
function codes(a, b, out = [], depth = 0) {
  if (depth > 5 || !a || !b || typeof a !== 'object' || typeof b !== 'object') return out;
  for (const k of Object.keys(a).slice(0, 200)) {
    if (typeof a[k] === 'string' && typeof b[k] === 'string') { if (isCode(a[k], b[k])) out.push([a[k], b[k]]); } else codes(a[k], b[k], out, depth + 1);
  }
  return out;
}
/**
 * Learns how a record the replay has just made is called now, from the answer of the run and the answer now: its id, and
 * the codes the application gave it, because a later call may name it by one (/shares/{hash}/auth). about: the text of
 * the defect; a short code it quotes is what the defect is about, so it is compared as it is. Was a record made?
 */
function learn(tr, endpoint, at, was, now, about = '') {
  if (endpoint.method !== 'POST' && endpoint.method !== 'PUT') return false; // some APIs create with PUT; an id that is in the path already is no new record
  const s = model.segs(endpoint.path), name = s.filter((x) => !model.isParam(x)).pop() || '', base = String(at).split('?')[0];
  const a = plan.idOf(was, { name }), b = plan.idOf(now, { name }), made = a !== undefined && b !== undefined && !model.segs(at).includes(enc(a));
  if (made) tr.add(`${base}/${enc(a)}`, a, b);
  for (const [x, y] of codes(was, now)) if (!tr.has(x) && (x.length >= 16 || !about.includes(x))) tr.add(`${base}/${enc(x)}`, x, y);
  return made;
}

/** Numbers the application counts up for each new record (index 5, then 6) say nothing about a defect that does not quote them. */
const COUNTER = /(^|_)(index|position|number|nr|seq|sequence|sort|rank|counter)$|(Index|Position|Number|Nr|Seq|Sequence|Rank|Counter)$/;
function counted(a, b, about = '', depth = 0) {
  if (depth > 5 || !a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return [a, b];
  if (Array.isArray(a)) { const both = a.map((x, i) => (i < b.length ? counted(x, b[i], about, depth + 1) : [x])); return [both.map((x) => x[0]), b.map((y, i) => (i < a.length ? both[i][1] : y))]; }
  const x = { ...a }, y = { ...b }, word = (w) => new RegExp(`(^|[^A-Za-z\\d])${rx(String(w))}([^A-Za-z\\d]|$)`, 'i').test(about);
  for (const k of Object.keys(a)) {
    if (!(k in b)) continue;
    if (typeof a[k] === 'number' && typeof b[k] === 'number' && COUNTER.test(k) && !(word(k) && word(a[k]))) { delete x[k]; delete y[k]; } else [x[k], y[k]] = counted(a[k], b[k], about, depth + 1);
  }
  return [x, y];
}

const TOTAL = /(^|_)(total|count|pages?|size)$|(Total|Count|Pages?|Size)$/;
/**
 * Two answers with a list, reduced to the records the run made itself (and made again now): the environment has other
 * records too, and other people add and delete them. A list without such records stays as it is. Where a record made
 * again stands (its index, its position) depends on these others, in a list and on its own.
 */
function ownRows(a, b, ids, about = '') {
  const id = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? plan.idOf(x, {}) : undefined);
  const cut = (x, y) => {
    const mine = x.filter((r) => id(r) !== undefined && ids.moved(id(r)).length); if (!mine.length) return null;
    const now = new Set(mine.flatMap((r) => ids.moved(id(r)).map(String))), left = y.filter((r) => now.has(String(id(r))));
    const order = new Map(mine.flatMap((r, i) => ids.moved(id(r)).map((n) => [String(n), i])));
    return counted(mine, left.sort((p, q) => order.get(String(id(p))) - order.get(String(id(q)))), about);
  };
  if (Array.isArray(a) && Array.isArray(b)) return cut(a, b) || [a, b];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return [a, b];
  if (id(a) !== undefined && ids.moved(id(a)).length) return counted(a, b, about);
  const k = Object.keys(a).find((x) => Array.isArray(a[x]) && Array.isArray(b[x])), rows = k && cut(a[k], b[k]);
  if (!rows) return [a, b];
  const x = { ...a, [k]: rows[0] }, y = { ...b, [k]: rows[1] };
  for (const t of Object.keys(a)) if (typeof a[t] === 'number' && typeof b[t] === 'number' && TOTAL.test(t) && !new RegExp(`\\b${rx(t)}\\b`, 'i').test(about)) { delete x[t]; delete y[t]; }
  return [x, y];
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
 * Different names stay different: each character moves on by a number that depends only on what stands before it.
 */
function fresh(value, salt) {
  const crypto = require('crypto');
  const rename = (s) => s.replace(/(autotest[-_])([a-z0-9]+(?:[-_][a-z0-9]+)*)/gi, (_, head, tail) => {
    let out = '';
    for (let i = 0; i < tail.length; i++) {
      const ch = tail[i];
      if (/[-_]/.test(ch)) { out += ch; continue; }
      const n = crypto.createHash('sha1').update(`${salt}|${tail.slice(0, i).toLowerCase()}`).digest().readUInt16BE(0), all = /\d/.test(ch) ? '0123456789' : 'abcdefghijklmnopqrstuvwxyz';
      const now = all[(all.indexOf(ch.toLowerCase()) + (i ? n % all.length : 1 + (n % (all.length - 1)))) % all.length]; // the first one always changes
      out += /[A-Z]/.test(ch) ? now.toUpperCase() : now;
    }
    return head + out;
  });
  const walk = (v) => (typeof v === 'string' ? rename(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  return walk(value);
}

module.exports = { counted, fresh, learn, ownRows, same, translator };
