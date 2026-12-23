// The inside of the tested application: its database and its log (lib/inside.js, db-read.js, app-logs.js, hidden.js),
// the tools of the agents over them (mcp/api-server.js) and the retest of what they found (lib/defects.js).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-inside-'));
process.env.QA_SOURCES_FILE = path.join(dir, 'settings.json'); // before the modules: the test must never write the settings of this computer
const db = require('../lib/db-read');
const D = require('../lib/defects');
const hidden = require('../lib/hidden');
const inside = require('../lib/inside');
const logs = require('../lib/app-logs');
const { translator } = require('../lib/retest-data');

let sqlite = null; try { sqlite = require('node:sqlite'); } catch (_) { /* an older Node 22 */ }
const skip = sqlite ? false : 'this Node has no SQLite';
const FILE = path.join(dir, 'shop.db'), LOG = path.join(dir, 'app.log');
const op = (operationId, extra = {}) => ({ operationId, responses: { 200: { description: 'ok' } }, ...extra });
const id = { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }] };
const SPEC = { openapi: '3.0.0', info: { title: 'Shop' }, paths: {
  '/orders': { post: op('createOrder', { requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { total: { type: 'number' } } } } } } }) },
  '/orders/{id}': { ...id, get: op('getOrder') }, '/orders/{id}/cancel': { ...id, post: op('cancelOrder') }, '/report': { get: op('report') } } };

/** Saves one less than it answers, and says "cancelled" when the refund failed; `fixed` puts both right. */
const app = { fixed: false, base: '', srv: null };
const line = (s) => fs.appendFileSync(LOG, s + '\n');
before(async () => {
  if (!sqlite) return;
  const d = new sqlite.DatabaseSync(FILE);
  d.exec("CREATE TABLE users(id INTEGER PRIMARY KEY, email TEXT, password TEXT, password_changed_at TEXT); INSERT INTO users VALUES (1,'a@example.com','hunter22','2026-01-01'); CREATE TABLE orders(id INTEGER PRIMARY KEY AUTOINCREMENT, total REAL, status TEXT, created_at TEXT)");
  line('2026-12-01 10:00:00 ERROR an old error');
  app.srv = http.createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const say = (s, b) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify(b)); }, m = /^\/orders\/(\d+)/.exec(q.url);
    line(`2026-12-23 10:00:00 INFO ${q.method} ${q.url}`);
    if (q.url === '/report') { line('2026-12-23 10:00:01 ERROR report failed for token=abcdef123456\nTypeError: rows is undefined\n    at report (/app/report.js:10:5)'); return say(500, { error: 'Internal error' }); }
    if (q.url === '/orders') { const total = JSON.parse(raw).total, x = d.prepare("INSERT INTO orders(total,status,created_at) VALUES (?,'new',datetime('now'))").run(app.fixed ? total : total - 1); return say(201, { id: Number(x.lastInsertRowid), total }); }
    if (/cancel$/.test(q.url)) { if (!app.fixed) line(`2026-12-23 10:00:02 ERROR refund of order ${m[1]} failed: gateway timeout`); return say(200, { status: 'cancelled' }); }
    return say(200, d.prepare('SELECT * FROM orders WHERE id=?').get(m[1]));
  });
  await new Promise((k) => app.srv.listen(0, '127.0.0.1', () => k(0)));
  app.base = `http://127.0.0.1:${app.srv.address().port}`;
  fs.mkdirSync(path.join(dir, 'specs')); fs.writeFileSync(path.join(dir, 'specs', 'shop.json'), JSON.stringify(SPEC));
  fs.writeFileSync(path.join(dir, 'sources.json'), JSON.stringify({ api: { baseUrl: app.base }, database: { url: FILE }, logs: { target: LOG } }));
});
after(() => { if (app.srv) app.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** The qa server over stdio, as an agent uses it. */
function agent(env = {}) {
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'api-server.js')], { env: { ...process.env, QA_SPECS_DIR: path.join(dir, 'specs'), QA_SOURCES_FILE: path.join(dir, 'sources.json'), QA_CALL_LOG: path.join(dir, 'calls.jsonl'), QA_INSIDE: '1', ...env } });
  const waiting = new Map(); let buf = '', n = 0;
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const j = JSON.parse(l); (waiting.get(j.id) || (() => {}))(j); } catch (_) { /* not a message */ } } });
  const ask = (method, params) => new Promise((resolve) => { const k = ++n; waiting.set(k, resolve); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: k, method, params }) + '\n'); });
  return { ask, stop: () => p.kill(), call: async (name, args = {}) => { const j = await ask('tools/call', { name, arguments: args }); const t = j.error ? j.error.message : j.result.content[0].text; try { return JSON.parse(t); } catch (_) { return t; } } };
}

test('an address is read as it is written, and its password is kept apart', () => {
  assert.deepEqual(db.split('postgres://u:p%40ss@h:5433/shop?sslmode=require'), { url: 'postgres://u@h:5433/shop?sslmode=require', password: 'p@ss' });
  assert.deepEqual(db.split('mysql://u:a@b@h/shop'), { url: 'mysql://u@h/shop', password: 'a@b' });
  assert.equal(db.split('jdbc:mysql://h/shop?user=u&password=x').password, 'x');
  const p = db.parse('jdbc:postgresql://h/shop?user=u'); assert.deepEqual([p.kind, p.host, p.port, p.user], ['postgres', 'h', 5432, 'u']);
  assert.equal(db.parse('sqlite:C:\\shop\\app.db').file, 'C:\\shop\\app.db'); assert.equal(db.parse('./app.sqlite3').kind, 'sqlite');
  for (const bad of ['', 'localhost', 'mongodb://u@h/x', 'postgres://h/x']) assert.throws(() => db.parse(bad), undefined, bad);
});

test('only one reading statement is accepted', () => {
  for (const ok of ["SELECT 1;", "with a as (select 1) select * from a", "select 'a;b -- update' as x", 'select "update" from t', 'SHOW TABLES']) assert.ok(db.statement(ok), ok);
  for (const no of ['', 'update t set a=1', 'delete from t', 'select 1; drop table t', 'select * from t for update', "select * from t into outfile '/x'", "select pg_read_file('/etc/passwd')", "select load_file('/x')", '/*!50000 drop table t */ select 1', 'pragma writable_schema=1']) assert.throws(() => db.statement(no), undefined, no);
});

test('secrets are named by kind and length, also inside texts', () => {
  assert.equal(hidden.describe('hunter22'), '‹hidden: no known hash or token format, 8 characters›');
  assert.match(String(hidden.describe('$2b$10$' + 'a'.repeat(53))), /bcrypt hash, 60/);
  assert.ok(hidden.isSecret('user_password')); assert.ok(!hidden.isSecret('password_changed_at'));
  assert.ok(!/hunter22|abcdef123456/.test(hidden.text('password=hunter22 token: abcdef123456')));
});

test('SQLite: tables, rows, hidden values, no write', { skip }, async () => {
  const d = db.open({ url: FILE });
  assert.match(await inside.tables(d, 'mail'), /1 of 2 tables\nusers\(id INTEGER, email TEXT/);
  const { rows } = await d.query('SELECT *, password AS p FROM users');
  assert.equal(rows[0].email, 'a@example.com'); assert.match(rows[0].password, /hidden.*8 characters/); assert.match(rows[0].p, /hidden/); assert.equal(rows[0].password_changed_at, '2026-01-01');
  const two = await d.query('SELECT o.id, u.id FROM (SELECT 7 AS id) o JOIN users u'); assert.deepEqual(two.rows.map((r) => Object.values(r).map(Number)), [[7, 1]]);
  await assert.rejects(d.query('WITH x AS (SELECT 1) INSERT INTO users(id) SELECT 9'), /readonly|read-only/i);
  await assert.rejects(d.query('SELECT nope FROM users'), /nope/);
  d.close();
});

test('errors of many logs: one entry with its stack, the same error counted', () => {
  const n = (t) => logs.errors(t).map((e) => [e.times, e.text.split('\n').length]);
  const java = (s) => `2026-12-23 10:00:0${s}.123 ERROR 1 --- [nio-${s}] o.a.Servlet : threw exception\njava.lang.NullPointerException: x\n\tat com.shop.A.b(A.java:4${s})\nCaused by: java.lang.IllegalStateException: y\n\t... 12 more`;
  assert.deepEqual(n(`2026-12-23 10:00:01 INFO Started the ERROR page\n${java(1)}\n${java(2)}\n2026-12-23 10:00:09 WARN slow`), [[2, 5]]);
  assert.deepEqual(n('INFO: "GET /errors" 200\nERROR:    Exception in ASGI application\nTraceback (most recent call last):\n  File "a.py", line 3\nZeroDivisionError: division by zero\nINFO: "GET /x" 500'), [[1, 4]]);
  assert.deepEqual(logs.errors('2026-12-23 10:00:02,1 ERROR a 1\n[23-Dec-2026 10:00:00 UTC] PHP Fatal error: b\nERROR c').map((e) => e.title), ['ERROR a 1', 'PHP Fatal error: b', 'ERROR c']);
  assert.deepEqual(n('{"level":30,"msg":"error page"}\n{"level":50,"msg":"failed","err":{"stack":"Error: boom 1\\n    at a"}}\n{"level":50,"msg":"failed","err":{"stack":"Error: boom 2\\n    at a"}}'), [[2, 3]]);
  assert.deepEqual(n('fail: Kestrel[13]\n      An unhandled exception\n         at Program.Main()\ninfo: Host[0]\n      ok'), [[1, 3]]);
  assert.deepEqual(n('[23-Dec-2026] PHP Fatal error:  Uncaught Error: x\nStack trace:\n#0 {main}\n  thrown in /a.php\nlevel=info msg="no error"\nlevel=error msg="failed"\nerror count: 0'), [[1, 4], [1, 1]]);
});

test('a log is read from the mark on: new lines, a new file under the old name, a newer file, UTF-16', async () => {
  const one = path.join(dir, 'rot'); fs.mkdirSync(one); const a = path.join(one, 'a.log');
  fs.writeFileSync(a, 'before\n'); const r = logs.reader(one).mark();
  fs.appendFileSync(a, 'first\n'); assert.equal(await r.read(), 'first\n'); assert.equal(await r.read(), '');
  fs.writeFileSync(a, 'new\n'); assert.equal(await r.read(), 'new\n');
  fs.appendFileSync(a, 'rest\n'); const b = path.join(one, 'b.log'); fs.writeFileSync(b, 'second\n'); fs.utimesSync(b, new Date(), new Date(Date.now() + 5000));
  assert.equal(await r.read(), 'rest\nsecond\n');
  const w = path.join(dir, 'ps.log'); fs.writeFileSync(w, Buffer.from('\ufeffERROR zażółć\r\n', 'utf16le'));
  assert.equal(logs.errors(await logs.reader(w).tail())[0].text, 'ERROR zażółć');
  assert.throws(() => logs.reader('docker:a b')); assert.throws(() => logs.reader('https://x/log'));
  await assert.rejects(logs.reader(path.join(dir, 'none.log')).read(), /no file or folder/);
});

test('the check on the page says what was found, or what is wrong', { skip }, async () => {
  const ok = await inside.check({ database: { url: FILE }, logs: { target: LOG } });
  assert.deepEqual(ok.database, { ok: true, message: 'SQLite, 2 tables.' }); assert.match(ok.logs.message, /^Found: .*app\.log\. /);
  const no = await inside.check({ database: { url: 'postgres://u@127.0.0.1:1/x' }, logs: { target: path.join(dir, 'nope') } });
  assert.equal(no.database.ok || no.logs.ok, false); assert.match(no.database.message, /Nothing answers at 127\.0\.0\.1:1/);
  assert.deepEqual(await inside.check({ database: { url: '' }, logs: { target: '' } }), {});
});

test('a run on another application does not read this log', () => {
  assert.ok(inside.sameEnvironment('http://localhost:3000/a', 'http://127.0.0.1:8080/api')); assert.ok(inside.sameEnvironment('https://www.shop.example', 'https://api.shop.example/v1'));
  assert.ok(!inside.sameEnvironment('https://other.example', 'https://shop.test')); assert.equal(inside.watch({ api: { baseUrl: 'https://shop.test' }, logs: { target: LOG } }, 'https://other.example'), null);
});

test('ids in a statement are those of now', () => {
  const t = translator([{ at: '/orders/42', old: 42, now: 77 }, { at: '/users/42', old: 42, now: 5 }]);
  assert.equal(t.sql("SELECT * FROM orders o JOIN users AS u ON u.id = o.user_id WHERE o.id = 42 AND o.user_id IN (42, 43) AND total = 42 AND name = '42'"), "SELECT * FROM orders o JOIN users AS u ON u.id = o.user_id WHERE o.id = 77 AND o.user_id IN (5, 43) AND total = 42 AND name = '42'");
  assert.equal(t.sql('select "total" from public."orders" where "id"=42'), 'select "total" from public."orders" where "id"=77');
});

test('an agent finds what the API does not say, and the retest finds it again until it is fixed', { skip }, async () => {
  const a = agent();
  try {
    const status = await a.call('general_get_status'); assert.match(status.database, /^SQLite/); assert.ok(status.applicationLog);
    const made = await a.call('general_call_endpoint', { method: 'POST', path: '/orders', body: { total: 100 } });
    assert.equal(made._log, undefined, 'the error from before the run is not shown');
    assert.match(await a.call('data_read_tables'), /orders\(id INTEGER, total REAL/);
    const row = await a.call('data_query', { sql: `SELECT total, status FROM orders WHERE id = ${made.body.id}` });
    assert.equal(row._call, 'c2'); assert.deepEqual(row.body.rows, [{ total: 99, status: 'new' }]);
    const cancel = await a.call('general_call_endpoint', { method: 'POST', path: '/orders/{id}/cancel', path_params: { id: made.body.id } });
    assert.equal(cancel.status, 200); assert.match(cancel._log.errors[0].text, /refund of order 1 failed/);
    const bad = await a.call('general_call_endpoint', { method: 'GET', path: '/report' });
    assert.match(bad._log.errors[0].text, /rows is undefined\n {4}at report/); assert.ok(!bad._log.errors[0].text.includes('abcdef123456'));
    assert.deepEqual((await a.call('logs_read', { contains: 'refund' })).body.total, 1); assert.equal((await a.call('logs_read', { contains: 'old error', before_run: true })).body.total, 1);
    assert.match(String(await a.call('data_query', { sql: 'DELETE FROM orders' })), /\[c7\] Only one reading statement/);
    const calls = Object.fromEntries(fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => { const c = JSON.parse(l); return [c.ref, c]; }));
    const endpoints = new Map(require('../lib/openapi').loadFolder(path.join(dir, 'specs')).endpoints.map((e) => [e.name, e]));
    const again = async (refs) => {
      const steps = JSON.parse(JSON.stringify(D.apiSteps(calls, refs))), ids = translator(), database = db.open({ url: FILE });
      const r = await D.replayApi(steps, { endpoints, baseUrl: app.base, ids, database, logs: logs.reader(LOG) }); database.close();
      return D.judgeApi(steps, r, refs, null, ids);
    };
    assert.equal((await again(['c1', 'c2'])).result, 'reproduces'); assert.equal((await again(['c5'])).result, 'reproduces'); assert.equal((await again(['c3'])).result, 'reproduces');
    app.fixed = true;
    const fixed = await again(['c1', 'c2']); assert.equal(fixed.result, 'not reproduced'); assert.match(fixed.why, /now holds \[\{"total":100/);
    assert.equal((await again(['c5'])).result, 'not reproduced'); assert.match((await again(['c3'])).why, /did not log the error of the run/);
    const text = D.jiraText({ title: 't', layer: 'api', steps: D.apiSteps(calls, ['c1', 'c2']), evidenceRefs: ['c1', 'c2'] });
    assert.match(text, /# Database: SELECT total, status FROM orders WHERE id = 1 \*\(the evidence\)\*/); assert.match(text, /code:title=c2 rows/);
  } finally { a.stop(); }
});

test('a run that may not look inside has no such tools', { skip }, async () => {
  const a = agent({ QA_INSIDE: '' });
  try { const names = (await a.ask('tools/list', {})).result.tools.map((t) => t.name); assert.ok(names.includes('general_call_endpoint')); assert.ok(!names.some((n) => /^data_|^logs_/.test(n))); } finally { a.stop(); }
});

test('the settings keep the password apart, masked, and only for the same server and user', () => {
  const s = require('../lib/sources'), save = (database, l) => s.save({ database, ...(l !== undefined ? { logs: { target: l } } : {}) });
  try {
    let v = save({ url: 'postgres://u:top-secret@h1/shop' }, 'docker:shop');
    assert.equal(v.database.url, 'postgres://u@h1/shop'); assert.ok(!JSON.stringify(v).includes('top-secret')); assert.equal(s.read().database.password, 'top-secret');
    v = save({ url: v.database.url, password: v.database.password }); assert.equal(s.read().database.password, 'top-secret', 'the mask keeps it'); assert.equal(v.logs.target, 'docker:shop');
    save({ url: 'postgres://u@h2/shop', password: v.database.password }); assert.equal(s.read().database.password, '', 'another server never gets it');
    save({ url: 'postgres://u@h2/shop', password: 'new' }); assert.equal(s.read().database.password, 'new');
    assert.match(s.brief('qamcp', { inside: true }), /data_query runs one SELECT/); assert.ok(!s.brief('qamcp').includes('data_query'), 'the pentest agent has no such tools');
    assert.throws(() => save({ url: 'mongodb://u@h/x' }), /not supported/); assert.throws(() => save({ url: '' }, 'https://x'), /file, a folder or docker/);
  } finally { save({ url: '' }, ''); }
  assert.ok(fs.existsSync(process.env.QA_SOURCES_FILE));
  assert.deepEqual([s.read().database, s.read().logs], [{ url: '', password: '' }, { target: '' }]);
});

test('the cloud refuses an internal database, a file and a log', () => {
  const run = (code) => require('node:child_process').execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env: { ...process.env, QA_HOSTED: '1', QA_GUARD_ALLOW_LOOPBACK: '' }, encoding: 'utf8' });
  assert.match(run("require('./lib/hosted').checkSources({database:{url:'postgres://u:p@127.0.0.1:5432/x'}}).then(console.log)"), /The database: This address is private/);
  assert.match(run("require('./lib/db-read').open({url:'mysql://u@10.0.0.5/x'}).version().catch(e=>console.log(e.message))"), /private or internal/);
  for (const patch of ["{database:{url:'/x/app.db'}}", "{logs:{target:'docker:shop'}}"]) assert.match(run(`try{require('./lib/sources').save(${patch})}catch(e){console.log(e.message)}`), /Flawtrace Cloud cannot read/);
});
