// Texts of an exact length for the tests of a limit. A model miscounts a text of 73 letters that it types itself, so an
// agent writes {repeat:a:73} and the app makes the text. The answer of the call says the length that was really sent.
const RE = /\{repeat:([^{}]{1,40}):(\d{1,6})\}/g;
const MOST = 200000; // characters one text may get

const text = (s) => s.replace(RE, (_, what, n) => {
  if (what.length * Number(n) > MOST) throw new Error(`{repeat:${what}:${n}} is too long: at most ${MOST.toLocaleString('en')} characters.`);
  return what.repeat(Number(n));
});
/** The value with every {repeat:…} in its texts written out. What holds none stays the same object. */
function expand(v) {
  if (typeof v === 'string') return v.includes('{repeat:') ? text(v) : v;
  if (!v || typeof v !== 'object') return v;
  const l = Array.isArray(v) ? v.map(expand) : Object.entries(v).map(([k, x]) => [k, expand(x)]);
  const same = Array.isArray(v) ? l.every((x, i) => x === v[i]) : l.every(([k, x]) => x === v[k]);
  return same ? v : Array.isArray(v) ? l : Object.fromEntries(l);
}

const say = (s) => { const n = [...s].length, b = Buffer.byteLength(s); return `${n} characters${b === n ? '' : `, ${b} bytes`}`; };
/** The lengths a model cannot be trusted to count: texts from 20 characters on, and those with letters of several bytes. */
function lengths(v, at = '', out = {}) {
  if (typeof v === 'string') { if ([...v].length >= 20 || Buffer.byteLength(v) !== v.length) out[at || 'text'] = say(v); }
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (Object.keys(out).length < 20) lengths(x, at ? `${at}.${k}` : k, out); }
  return out;
}
/** Every length (characters and bytes) of the texts in a value: "a password of 73 bytes" can be checked against the call. */
function counts(v, out = new Set()) {
  if (typeof v === 'string') { out.add([...v].length); out.add(Buffer.byteLength(v)); }
  else if (v && typeof v === 'object') for (const x of Object.values(v)) counts(x, out);
  return out;
}

const HOW = 'A text of an exact length: write {repeat:a:73} in the value and the app sends 73 letters "a" ({repeat:a:60}@example.com works too). Do not type a long text yourself: it is easily miscounted.';

module.exports = { HOW, counts, expand, lengths, say };
