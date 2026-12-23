// What the models never see: values of columns and log lines that are sign-ins or card numbers. A hidden value is
// replaced by its kind and length, so a password kept as plain text can still be found.
const { SECRET_FIELD } = require('./secrets');

const PERSONAL = /card_?-?(number|no|num)$|^pan$|iban|\bcv[vc]2?\b|(^|_)ssn$|pesel/i;
// "password_changed_at", "tokenCount": about a secret, not the secret.
const ABOUT = /(_|-)(at|on|date|time|count|type|status|enabled|expires|expiry|attempts)$|[a-z](At|On|Date|Time|Count|Type|Status|Enabled|Expires|Expiry|Attempts)$/;
const isSecret = (name) => { const n = String(name || ''); return !ABOUT.test(n) && (SECRET_FIELD.test(n) || PERSONAL.test(n)); };

/** @type {Array<[RegExp, string]>} */
const KINDS = [
  [/^\$2[abxy]?\$\d\d\$/, 'bcrypt hash'], [/^\$argon2(id|i|d)\$/, 'argon2 hash'], [/^(\$scrypt\$|scrypt:|\{?scrypt)/i, 'scrypt hash'], [/^pbkdf2[_:$-]/i, 'pbkdf2 hash'],
  [/^\$[156]\$/, 'crypt hash'], [/^eyJ[\w-]+\.[\w-]+\.[\w-]*$/, 'JWT'], [/^[0-9a-f]{32}$/i, 'hex, like MD5'], [/^[0-9a-f]{40}$/i, 'hex, like SHA-1'], [/^[0-9a-f]{64}$/i, 'hex, like SHA-256'], [/^[0-9a-f]{128}$/i, 'hex, like SHA-512'],
];
/** A secret as its kind and length; null, empty, numbers of a count and yes/no stay readable. */
function describe(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return v;
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  const k = KINDS.find(([re]) => re.test(s));
  return `‹hidden: ${k ? k[1] : 'no known hash or token format'}, ${s.length} characters›`;
}

/** Secrets inside a free text: hashes, tokens, "password=…", a login in an address. */
function text(s) {
  return String(s)
    .replace(/\$2[abxy]?\$\d\d\$[./A-Za-z0-9]{53}|\$argon2(?:id|i|d)\$[^\s"',]+|\bpbkdf2_\w+\$[^\s"',]+/g, (m) => String(describe(m)))
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '‹hidden: JWT›')
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 ‹hidden›')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1‹hidden›@')
    .replace(/(["']?\b[\w-]*(?:password|passwd|pwd|secret|api[_-]?key|token|authorization|cvv|cvc)["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;&}"']+)/gi, (m, a, b) => (/^["']?(null|true|false|undefined|)["']?$/i.test(b) || /‹hidden/.test(b) || (/token["']?\s*[:=]\s*$/i.test(a) && b.length < 10) ? m : a + '‹hidden›'));
}

/** Any value of an answer: objects key by key, texts through text(). */
function value(name, v) {
  if (v === null || v === undefined || typeof v === 'boolean') return v;
  if (isSecret(name)) return describe(v);
  if (Array.isArray(v)) return v.map((x) => value('', x));
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(k, x)]));
  return typeof v === 'string' ? text(v) : v;
}

module.exports = { describe, isSecret, text, value };
