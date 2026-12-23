// Reads the log of the tested application: a file, the newest log of a folder, or a Docker container. A mark is set before
// something is done; read() gives what was written since. Lines are joined into entries (a stack trace belongs to its
// error), and entries that differ only in numbers and ids count as one.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const hidden = require('./hidden');

const MOST = 2e6; // bytes read at once: the newest ones
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** "docker:shop-api", a file or a folder. */
function parse(target) {
  const t = String(target || '').trim().replace(/^"(.*)"$/, '$1');
  if (!t) throw new Error('No address of the log.');
  const d = /^docker:(?:\/\/)?(.*)$/i.exec(t);
  if (d) { if (!/^[A-Za-z0-9][\w.-]*$/.test(d[1])) throw new Error('Write the container like docker:shop-api.'); return { kind: 'docker', name: d[1] }; }
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(t) && !/^file:/i.test(t)) throw new Error('The log can be a file, a folder or docker:<container>.');
  return { kind: 'file', path: /^file:/i.test(t) ? require('url').fileURLToPath(t) : t };
}

function newest(dir) {
  let best = null;
  for (const n of fs.readdirSync(dir)) {
    if (!/(\.(log|out|err|txt|jsonl?|ndjson)|log)$/i.test(n)) continue;
    let s; try { s = fs.statSync(path.join(dir, n)); } catch (_) { continue; }
    if (s.isFile() && (!best || s.mtimeMs > best.at)) best = { file: path.join(dir, n), at: s.mtimeMs };
  }
  if (!best) throw new Error(`There is no log file in ${dir}.`);
  return best.file;
}
const docker = (args) => new Promise((resolve, reject) => execFile('docker', args, { timeout: 15000, maxBuffer: 3e7, windowsHide: true }, (e, out, err) => {
  if (!e) return resolve(out + err); // an application writes its errors to the second stream
  const m = String(err || e.message);
  reject(new Error(e.code === 'ENOENT' ? 'Docker is not installed on this computer.' : /No such container/i.test(m) ? 'There is no such container.' : /daemon/i.test(m) ? 'Docker is not running.' : m.split('\n')[0].slice(0, 200)));
}));

/** reader(target) -> { mark(), read(), tail() }. */
function reader(target) {
  const t = parse(target);
  if (require('./hosted').HOSTED) throw new Error('Flawtrace Cloud cannot read a log on your computer.');
  /** @type {Promise<any>} */ let turn = Promise.resolve(); let file = '', pos = 0, since = Date.now(), seen = new Set();
  const current = () => { let s; try { s = fs.statSync(t.path); } catch (_) { throw new Error(`There is no file or folder ${t.path}.`); } return s.isDirectory() ? newest(t.path) : t.path; };
  function slice(f, from) {
    const fd = fs.openSync(f, 'r');
    try {
      const size = fs.fstatSync(fd).size, head = Buffer.alloc(2); fs.readSync(fd, head, 0, 2, 0);
      const wide = head[0] === 0xff && head[1] === 0xfe; // UTF-16, as PowerShell writes "> app.log"
      let start = from > size ? 0 : from, cut = false; // shorter than before: a new file under the old name
      if (size - start > MOST) { start = size - MOST; cut = true; if (wide) start -= start % 2; }
      const b = Buffer.alloc(size - start); fs.readSync(fd, b, 0, b.length, start);
      let text = b.toString(wide ? 'utf16le' : 'utf8').replace(/^\ufeff/, ''); if (cut) text = text.slice(text.indexOf('\n') + 1);
      return { text, size };
    } finally { fs.closeSync(fd); }
  }
  async function fromDocker() {
    const raw = await docker(['logs', '--timestamps', '--since', new Date(since).toISOString(), t.name]);
    let last = since; /** @type {Array<[string, string]>} */ const lines = []; const now = new Set();
    for (const l of raw.split('\n')) {
      const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) ?(.*)$/.exec(l.replace(/\r$/, '')); if (!m) continue;
      now.add(l); if (seen.has(l)) continue; // the newest moment is read twice
      last = Math.max(last, Date.parse(m[1])); lines.push([m[1], m[2]]);
    }
    seen = now; since = last;
    return lines.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((x) => x[1]).join('\n');
  }
  return {
    where: t.kind === 'docker' ? `container ${t.name}` : t.path,
    /** From here on. at: a moment in the past, for a container only. */
    mark(at = Date.now()) { if (t.kind === 'docker') { since = at; seen = new Set(); } else { try { file = current(); pos = fs.statSync(file).size; } catch (_) { file = ''; pos = 0; } } return this; },
    /** What was written since the mark or the last read; one read at a time. */
    read() { const job = turn.then(() => this.take()); turn = job.catch(() => {}); return job; },
    async take() {
      if (t.kind === 'docker') return fromDocker();
      const f = current();
      if (f !== file) { // the log moved on to a new file: the rest of the old one first
        let rest = ''; if (file) { try { rest = slice(file, pos).text; } catch (_) { /* removed */ } }
        const r = slice(f, 0); file = f; pos = r.size; return rest + r.text;
      }
      const r = slice(f, pos); pos = r.size; return r.text;
    },
    /** The end of the log, whenever it was written. */
    async tail(bytes = 60000) {
      if (t.kind === 'docker') return docker(['logs', '--tail', '300', t.name]);
      const f = current(); return slice(f, Math.max(0, fs.statSync(f).size - bytes)).text;
    },
  };
}

const LEVEL = /\b(TRACE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERROR|FATAL|CRITICAL|SEVERE|PANIC|EMERG(?:ENCY)?|ALERT)\b/;
const BAD = /^(error|err|fatal|crit(ical)?|severe|panic|emerg(ency)?|alert|fail)$/i;
/** Is the first line of an entry an error? */
function levelOf(line) {
  const head = line.slice(0, 240);
  const named = /\blevel["']?\s*[=:]\s*["']?(\w+)/i.exec(head) || /\[(error|fatal|crit|critical|alert|emerg|warn|warning|info|notice|debug|trace)\]/i.exec(head) || /^(fail|crit|info|warn|dbug|trce): /.exec(head);
  if (named) return BAD.test(named[1]) ? 'error' : 'other';
  const l = LEVEL.exec(head); if (l) return BAD.test(l[1]) ? 'error' : 'other';
  if (/^(\S+ )?(Uncaught|Unhandled|panic:|fatal(?: error)?:|error:)/i.test(head) || /\bUnhandled ?(Promise ?Rejection|exception|rejection)/i.test(head)) return 'error';
  if (/^[\w.$]*(Error|Exception)\b(\s*[:[]|$)/.test(head) || /^Traceback \(most recent call last\)/.test(head) || /\bPHP (Fatal|Parse) error\b|\bpanic(:| serving )/.test(head)) return 'error';
  return 'other';
}
/** A line of a JSON log as { level, text }, or null. */
function fromJson(line) {
  if (line[0] !== '{') return null;
  let o; try { o = JSON.parse(line); } catch (_) { return null; }
  if (!o || typeof o !== 'object') return null;
  const l = o.level ?? o.severity ?? o.lvl ?? o['log.level'] ?? o['@l'] ?? o.Level ?? (o.log && o.log.level);
  const e = o.err || o.error || o.exception || o.exc_info || o['@x'] || o.Exception || (o.stack && { stack: o.stack });
  const detail = e ? (typeof e === 'string' ? e : e.stack || e.stack_trace || [e.type || e.name, e.message].filter(Boolean).join(': ')) : o.stack_trace || '';
  const msg = String(o.msg ?? o.message ?? o['@m'] ?? o['@mt'] ?? o.Message ?? o.RenderedMessage ?? o.event ?? '');
  const bad = typeof l === 'number' ? l >= 50 : l != null ? BAD.test(String(l)) : !!detail;
  return { level: bad ? 'error' : 'other', text: [msg, detail && detail !== msg ? detail : ''].filter(Boolean).join('\n') || line };
}

/** The text of a log as entries: { level: 'error'|'other', text }. */
function entries(text) {
  const out = []; let last = null, lines = 0;
  for (const raw of String(text).replace(ANSI, '').split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const j = fromJson(raw.trim());
    if (j) { out.push(j); last = null; continue; }
    const inside = /^\s/.test(raw) || /^(Caused by:|\.{3} \d+ (more|common)|[)\]}]|During handling of the above|The above exception|Stack ?trace:|\[stacktrace\]|#\d+ |goroutine \d+ |[\w./*()]+\(.*\)$)/i.test(raw)
      || (last && lines > 1 && /Traceback \(most recent/.test(last.text) && !/^[\w.]+(Error|Exception|Exit|Interrupt|Warning)?\b.*\n?$/.test(last.text.split('\n').pop()) && /^[\w.]+(:|$)/.test(raw)) // the last line of a Python trace
      || (last && lines === 1 && last.level === 'error' && /^([\w.$]*(Error|Exception)\b(\s*[:[]|$)|Traceback \(most recent)/.test(raw) && LEVEL.test(last.text.slice(0, 240))); // ERROR … then the exception itself
    if (inside) { if (last) { if (lines++ < 80) last.text += '\n' + raw; } continue; } // its first line was before the mark
    last = { level: levelOf(raw), text: raw }; lines = 1; out.push(last);
  }
  return out;
}

/** What stays the same when an error comes again: without times, numbers and ids. */
const signature = (text) => String(text).split('\n').slice(0, 3).join(' ').replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '#').replace(/\d{4}-\d\d-\d\d[T ][\d:.,]+(Z|[+-]\d\d:?\d\d)?/g, '').replace(/0x[0-9a-f]+|\b(?=[a-f]*\d)[0-9a-f]{8,}\b/gi, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 300);
/** The first line of an error without its time, for a list. */
const headline = (text) => String(text).split('\n')[0].replace(/^\[?\d{2,4}[-/][\w-]+[-/]?\d*[T ]\d\d:\d\d:\d\d[\d.,]*(?: ?(?:Z|UTC|[+-]\d\d:?\d\d))?\]?\s*/, '').slice(0, 200);
const short = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
/** The errors of a log text, each once with how often it came: [{ text, title, times, sig }]. */
function errors(text, { most = 20, chars = 1500 } = {}) {
  const by = new Map();
  for (const e of entries(text)) { if (e.level !== 'error') continue; const sig = signature(e.text); const o = by.get(sig); if (o) o.times++; else { const t = short(hidden.text(e.text), chars); by.set(sig, { text: t, title: headline(t), times: 1, sig }); } }
  return [...by.values()].slice(0, most);
}

module.exports = { entries, errors, parse, reader, signature };
