// Reads the YAML that specifications and configuration files are written in: block and flow collections, plain and quoted
// scalars, block scalars (| and >), comments, anchors with aliases and merge keys. Types follow the JSON-like core schema.
// Anything else (tags, complex keys, several documents) is an error with the line number, never a guess.

const MAX_BYTES = 8 * 1024 * 1024;
const fail = (line, what) => { throw new Error(`YAML line ${line}: ${what}`); };

/** A plain scalar as a value. Dates stay texts. */
function scalar(t) {
  if (t === '' || t === '~' || /^(null|Null|NULL)$/.test(t)) return null;
  if (/^(true|True|TRUE)$/.test(t)) return true;
  if (/^(false|False|FALSE)$/.test(t)) return false;
  if (/^[-+]?\d+$/.test(t)) { const n = Number(t); return Number.isSafeInteger(n) ? n : t; }
  if (/^0o[0-7]+$/.test(t)) return parseInt(t.slice(2), 8);
  if (/^0x[0-9a-fA-F]+$/.test(t)) return parseInt(t.slice(2), 16);
  if (/^[-+]?(\.\d+|\d+(\.\d*)?)([eE][-+]?\d+)?$/.test(t)) return Number(t);
  return t;
}
const ESC = { 0: '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0' };

/** @param {string} text */
function parse(text) {
  text = String(text).replace(/^\uFEFF/, '');
  if (text.length > MAX_BYTES) throw new Error('YAML: the file is too large');
  const lines = text.split(/\r\n|\r|\n/);
  const anchors = new Map();
  let n = 0; // the current line
  const indentOf = (l) => l.length - l.trimStart().length;
  const blank = (l) => /^\s*(#.*)?$/.test(l);
  const isMark = (l) => /^(---|\.\.\.)(\s|$)/.test(l);
  /** Moves to the next line with content; false at the end of the document. */
  function next() {
    while (n < lines.length && blank(lines[n])) n++;
    if (n >= lines.length || isMark(lines[n])) return false;
    if (/^ *\t/.test(lines[n])) fail(n + 1, 'a tab in the indentation');
    return true;
  }
  /** Cuts a comment (" #...") off text that is not inside quotes. */
  const cut = (s) => { const m = s.match(/(^|\s)#/); return (m ? s.slice(0, m.index) : s).trimEnd(); };

  /* ---- a value inside a line: quoted, flow or plain; it may go on over the next lines ---- */
  let src = '', pos = 0, line = 0; // the text being read, for flow collections and quoted scalars
  const more = () => { n++; if (n >= lines.length) fail(line, 'a quote or bracket is not closed'); return lines[n]; };
  function quoted(q) {
    let out = ''; pos++;
    for (;;) {
      if (pos >= src.length) { // folded over the line end
        out = out.replace(/[ \t]+$/, '');
        let empty = 0, l = more();
        while (/^\s*$/.test(l)) { empty++; l = more(); }
        out += empty ? '\n'.repeat(empty) : ' ';
        src = l; pos = indentOf(l);
        continue;
      }
      const c = src[pos];
      if (c === q) {
        if (q === "'" && src[pos + 1] === "'") { out += "'"; pos += 2; continue; }
        pos++; return out;
      }
      if (c === '\\' && q === '"') {
        const e = src[pos + 1];
        if (e === undefined) { const l = more(); src = l; pos = indentOf(l); continue; }
        const len = { x: 2, u: 4, U: 8 }[e];
        if (len) { const h = src.slice(pos + 2, pos + 2 + len); if (!/^[0-9a-fA-F]+$/.test(h) || h.length !== len) fail(n + 1, 'a wrong escape'); out += String.fromCodePoint(parseInt(h, 16)); pos += 2 + len; continue; }
        if (!(e in ESC)) fail(n + 1, `the escape \\${e} is not known`);
        out += ESC[e]; pos += 2; continue;
      }
      out += c; pos++;
    }
  }
  function flowSpace() {
    for (;;) {
      while (pos < src.length && /\s/.test(src[pos])) pos++;
      if (pos < src.length && !(src[pos] === '#' && (pos === 0 || /\s/.test(src[pos - 1])))) return;
      src = more(); pos = 0;
    }
  }
  function flow(depth = 0) {
    if (depth > 100) fail(n + 1, 'nested too deep');
    flowSpace();
    const c = src[pos];
    if (c === '[') {
      const out = []; pos++;
      for (;;) {
        flowSpace();
        if (src[pos] === ']') { pos++; return out; }
        const v = flow(depth + 1); flowSpace();
        if (src[pos] === ':') { pos++; out.push({ [String(v)]: flow(depth + 1) }); flowSpace(); } else out.push(v);
        if (src[pos] === ',') pos++; else if (src[pos] !== ']') fail(n + 1, 'a comma or ] is missing');
      }
    }
    if (c === '{') {
      const out = {}; pos++;
      for (;;) {
        flowSpace();
        if (src[pos] === '}') { pos++; return out; }
        const k = flow(depth + 1); flowSpace();
        let v = null;
        if (src[pos] === ':') { pos++; flowSpace(); v = /[,}]/.test(src[pos]) ? null : flow(depth + 1); flowSpace(); }
        put(out, k, v);
        if (src[pos] === ',') pos++; else if (src[pos] !== '}') fail(n + 1, 'a comma or } is missing');
      }
    }
    if (c === '"' || c === "'") return quoted(c);
    if (c === '*') { const m = src.slice(pos).match(/^\*([^\s,\[\]{}]+)/); pos += m[0].length; return alias(m[1]); }
    if (c === '&' || c === '!') fail(n + 1, `"${c}" inside brackets is not supported`);
    let t = '';
    for (;;) { // a plain text can go on over the line end
      if (pos >= src.length) { const l = more(); src = l; pos = indentOf(l); if (/^\s*(#.*)?$/.test(l)) { flowSpace(); break; } t = t.trimEnd() + ' '; continue; }
      if (/[,\[\]{}]/.test(src[pos]) || (src[pos] === ':' && (pos + 1 >= src.length || /[\s,\[\]{}]/.test(src[pos + 1]))) || (src[pos] === '#' && /\s/.test(src[pos - 1] || ''))) break;
      t += src[pos++];
    }
    t = t.trim();
    if (!t && src[pos] !== ':') fail(n + 1, 'a value is missing');
    return scalar(t);
  }
  const alias = (name) => { if (!anchors.has(name)) fail(n + 1, `the anchor &${name} is not defined`); return anchors.get(name); };
  function put(map, k, v) {
    const key = k === null ? 'null' : String(k);
    if (key === '<<') { // merge: keys already there win
      for (const m of Array.isArray(v) ? v : [v]) { if (!m || typeof m !== 'object') fail(n + 1, '<< needs a mapping'); for (const [a, b] of Object.entries(m)) if (!Object.hasOwn(map, a)) define(map, a, b); }
      return;
    }
    define(map, key, v);
  }
  // "__proto__" in a file is a key like any other.
  const define = (map, key, value) => Object.defineProperty(map, key, { value, enumerable: true, configurable: true, writable: true });

  /** Text after ": " or "- " (or a whole line). parent: the indentation of the collection it belongs to; more deeply indented lines go on with it. */
  function value(rest, parent, inSeq = false) {
    line = n + 1;
    let name = '';
    for (let m; (m = rest.match(/^&([^\s,\[\]{}]+)(\s+|$)/));) { name = m[1]; rest = rest.slice(m[0].length); }
    if (rest.startsWith('!')) fail(line, 'tags (!) are not supported');
    const v = valueOf(rest, parent, inSeq);
    if (name) anchors.set(name, v);
    return v;
  }
  function valueOf(rest, parent, inSeq) {
    if (cut(rest) === '') { // on the next lines, or nothing
      n++;
      if (!next()) return null;
      const ind = indentOf(lines[n]);
      if (ind > parent || (!inSeq && ind === parent && /^\s*-(\s|$)/.test(lines[n]))) return block(ind);
      return null;
    }
    const c = rest[0];
    if (c === '|' || c === '>') return literal(rest, parent);
    if (c === '*') { const m = cut(rest).match(/^\*(\S+)$/); if (!m) fail(line, 'text after an alias'); n++; return alias(m[1]); }
    if (c === '"' || c === "'" || c === '[' || c === '{') {
      src = rest; pos = 0;
      const v = c === '"' || c === "'" ? quoted(c) : flow();
      if (cut(src.slice(pos)).trim()) fail(n + 1, 'text after a closed value');
      n++;
      return v;
    }
    if (/^[%@`]/.test(c)) fail(line, `a value cannot start with ${c}`);
    if (/^[?](\s|$)/.test(rest)) fail(line, 'complex keys (?) are not supported');
    // A plain scalar, folded with the more deeply indented lines that follow.
    let t = cut(rest), open = t === rest.trimEnd();
    if (/:(\s|$)/.test(t)) fail(line, 'a second ":" in one line; put the text in quotes');
    n++;
    for (let empty = 0; open && n < lines.length; n++) {
      const l = lines[n];
      if (/^\s*$/.test(l)) { empty++; continue; }
      if (indentOf(l) <= parent || isMark(l) || /^\s*#/.test(l)) break;
      const part = cut(l.trim());
      if (/:(\s|$)/.test(part)) fail(n + 1, 'a key in the middle of a text');
      t += (empty ? '\n'.repeat(empty) : ' ') + part; empty = 0;
      open = part === l.trim();
      if (!open) { n++; break; }
    }
    return scalar(t);
  }
  function literal(head, parent) {
    const m = cut(head).match(/^([|>])(?:([+-])?([1-9])?|([1-9])([+-]))$/);
    if (!m) fail(line, 'a wrong block text header');
    const keep = m[2] || m[5] || '', given = Number(m[3] || m[4]) || 0;
    const body = []; n++;
    let ind = given ? Math.max(parent, 0) + given : 0;
    for (; n < lines.length; n++) {
      const l = lines[n];
      if (/^ *$/.test(l)) { body.push(ind ? l.slice(ind) : ''); continue; }
      if (!ind) { ind = indentOf(l.replace(/\t/g, 'x')); if (ind <= parent) break; }
      if (l.slice(0, ind).trim() || (parent < 0 && isMark(l))) break;
      body.push(l.slice(ind));
    }
    let tail = 0; while (body.length && body[body.length - 1] === '') { body.pop(); tail++; }
    let out = '';
    if (m[1] === '|') out = body.join('\n');
    else {
      const deep = (s) => /^[ \t]/.test(s);
      for (let i = 0; i < body.length; i++) {
        if (!i) { out = body[0]; continue; }
        if (body[i] === '') { let k = i; while (body[k] === '') k++; const wrap = i > 0 && !deep(body[i - 1]) && !deep(body[k]) && body[i - 1] !== ''; out += '\n'.repeat(k - i + (wrap ? 0 : 1)) + body[k]; i = k; continue; }
        out += (deep(body[i]) || deep(body[i - 1]) ? '\n' : ' ') + body[i];
      }
    }
    if (keep === '-') return out;
    if (keep === '+') return out + '\n'.repeat(tail + (body.length ? 1 : 0));
    return body.length ? out + '\n' : '';
  }
  /** The key of "key: value" at the start of a text: { key, rest } or null. */
  function keyOf(t) {
    if (t[0] === '"' || t[0] === "'") {
      const re = t[0] === '"' ? /^"((?:[^"\\]|\\.)*)"\s*:(?=\s|$)/ : /^'((?:[^']|'')*)'\s*:(?=\s|$)/;
      const m = t.match(re);
      if (!m) return null;
      const s = { src, pos }; src = t; pos = 0; const key = quoted(t[0]); src = s.src; pos = s.pos;
      return { key, rest: t.slice(m[0].length).trimStart() };
    }
    if (/^[\[{]/.test(t)) return null;
    const m = t.match(/^(.*?)\s*:(?=\s|$)/);
    if (!m || /(^|\s)#/.test(m[1])) return null;
    if (/^[&*!?](?!\S*$)/.test(m[1]) || /^[&!]/.test(m[1])) fail(n + 1, 'this kind of key is not supported');
    return { key: m[1], rest: t.slice(m[0].length).trimStart() };
  }
  let depth = 0;
  function block(ind) {
    if (++depth > 200) fail(n + 1, 'nested too deep');
    try {
      const t = lines[n].slice(ind);
      if (/^-(\s|$)/.test(t)) return sequence(ind);
      if (/^\?(\s|$)/.test(t)) fail(n + 1, 'complex keys (?) are not supported');
      if (keyOf(t)) return mapping(ind);
      return value(t, ind - 1);
    } finally { depth--; }
  }
  function sequence(ind) {
    const out = [];
    while (next() && indentOf(lines[n]) === ind && /^-(\s|$)/.test(lines[n].slice(ind))) {
      const after = lines[n].slice(ind + 1), rest = after.trimStart(), at = ind + 1 + (after.length - rest.length);
      const anchored = rest.match(/^&(\S+)\s+/);
      if (!anchored && rest && (keyOf(rest) || /^-(\s|$)/.test(rest))) { lines[n] = ' '.repeat(at) + rest; out.push(block(at)); } // "- key: value": the dash is indentation
      else out.push(value(rest, ind, true));
    }
    if (next() && indentOf(lines[n]) > ind) fail(n + 1, 'wrong indentation');
    return out;
  }
  function mapping(ind) {
    const out = {}, seen = new Set(), merges = [];
    while (next() && indentOf(lines[n]) === ind) {
      const t = lines[n].slice(ind);
      if (/^-(\s|$)/.test(t)) break;
      const k = keyOf(t);
      if (!k) fail(n + 1, 'a "key: value" was expected');
      if (seen.has(k.key) && k.key !== '<<') fail(n + 1, `the key "${k.key}" is there twice`);
      seen.add(k.key);
      const v = value(k.rest, ind);
      if (k.key === '<<') merges.push(v); else put(out, k.key, v);
    }
    for (const m of merges) put(out, '<<', m);
    if (next() && indentOf(lines[n]) > ind) fail(n + 1, 'wrong indentation');
    return out;
  }

  while (n < lines.length && (blank(lines[n]) || /^%/.test(lines[n]))) n++;
  if (/^---(\s|$)/.test(lines[n] || '')) { const rest = lines[n].slice(3).trim(); if (rest && !rest.startsWith('#')) fail(n + 1, 'text after --- is not supported'); n++; }
  if (!next()) return null;
  const out = block(indentOf(lines[n]));
  if (next()) fail(n + 1, 'wrong indentation');
  while (n < lines.length && (blank(lines[n]) || /^\.\.\.(\s|$)/.test(lines[n]))) n++;
  if (n < lines.length && !/^---\s*$/.test(lines[n])) fail(n + 1, 'several documents in one file are not supported');
  if (n < lines.length) { n++; if (next()) fail(n + 1, 'several documents in one file are not supported'); }
  return out;
}

/** JSON or YAML text as an object. */
function read(text) {
  const t = String(text).replace(/^\uFEFF/, '').trimStart();
  if (t[0] === '{' || t[0] === '[') { try { return JSON.parse(t); } catch (e) { if (!/^\{\s*[A-Za-z_]/.test(t)) throw e; } }
  return parse(text);
}

module.exports = { parse, read };
