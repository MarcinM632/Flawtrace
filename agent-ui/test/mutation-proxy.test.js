// Mutation testing autotestów (lib/mutation-proxy.js): proxy mutuje odpowiedzi API, suita biegnie dla każdego
// mutanta. Suita sprawdzająca pola i stan zabija mutanty; suita sprawdzająca tylko kody statusu je przepuszcza.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const shop = require('../bench/shop-app');
const mut = require('../lib/mutation-proxy');

// Dwie suity tej samej aplikacji: te same wywołania, różne asercje.
const SUITE = (strong) => `
const B = process.env.BASE_URL;
const j = (m, p, b) => fetch(B + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then(async (r) => ({ s: r.status, b: await r.json() }));
const ok = (c, msg) => { if (!c) { console.error('FAIL ' + msg); process.exit(1); } };
(async () => {
  const o = await j('POST', '/orders', { customerId: 'C1', quantity: 5, currency: 'EUR', note: 'leave at door', express: true });
  ok(o.s === 201, 'create');
  const g = await j('GET', '/orders/' + o.b.id);
  ok(g.s === 200, 'get');
  ${strong ? "ok(g.b.quantity === 5 && g.b.currency === 'EUR' && g.b.note === 'leave at door' && g.b.express === true && g.b.state === 'created' && g.b.customerId === 'C1', 'stored order');" : ''}
  const bad = await j('POST', '/orders', { customerId: 'C1', quantity: 101, currency: 'EUR' });
  ${strong ? "ok(bad.s === 400, 'reject 101');" : "ok(bad.s < 500, 'no crash');"}
  const d = await j('POST', '/discounts/quote', { premium: true, total: 100 });
  ok(d.s === 200, 'quote');
  ${strong ? "ok(d.b.discount === 10, 'discount');" : ''}
  const l = await j('GET', '/orders');
  ${strong ? "ok(Array.isArray(l.b) && l.b.some((x) => x.id === o.b.id && x.quantity === 5), 'list');" : "ok(l.s === 200, 'list');"}
})();
`;

test('mutation testing: mocna suita zabija mutanty, suita "tylko status" je przepuszcza i dostaje listę luk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-'));
  fs.writeFileSync(path.join(dir, 'strong.js'), SUITE(true));
  fs.writeFileSync(path.join(dir, 'weak.js'), SUITE(false));
  const scores = {};
  for (const kind of ['strong', 'weak']) {
    const app = await shop.start({ bugs: false });
    try {
      const r = await mut.run({ target: app.url, cmd: `node ${kind}.js`, cwd: dir, timeoutMs: 20000, max: 30 });
      scores[kind] = r;
    } finally { await app.close(); }
  }
  const s = scores.strong, w = scores.weak;
  assert.ok(s.baseline.ok && w.baseline.ok);
  assert.ok(s.mutants.length >= 20, String(s.mutants.length));
  // Wynik mówi prawdę o asercjach, nie o "sile" suity w ogóle:
  const res = (r, ep) => r.mutants.filter((m) => m.endpoint === ep).map((m) => m.result);
  // — mocna suita sprawdza zapisane zamówienie (GET /orders/{id}) i rabat: każdy mutant tych odpowiedzi zabity,
  for (const ep of ['GET /orders/{id}', 'POST /discounts/quote']) assert.ok(res(s, ep).length && res(s, ep).every((x) => x === 'killed'), `${ep}: ${res(s, ep)}`);
  // — ale nie sprawdza ciała odpowiedzi POST /orders (tylko status), więc te mutanty przeżywają i są wypisane,
  assert.ok(s.survivors['POST /orders'].some((x) => /quantity: 5 → 6/.test(x)), JSON.stringify(s.survivors));
  assert.ok(!s.survivors['POST /orders'].some((x) => /400 error → 200 OK/.test(x)), 'odrzucenie 101 jest sprawdzane');
  // — suita "tylko status" nie zabija niczego: każda zmiana danych przechodzi niezauważona.
  assert.equal(w.score, 0);
  assert.ok(s.score > 40 && s.score > w.score + 40, `strong ${s.score} weak ${w.score}`);
  assert.ok(w.survivors['POST /orders'].some((x) => /400 error → 200 OK/.test(x)));
});

test('mutanty: pola identyfikatorów i dat nie są mutowane, kolejność stała, szablon ścieżki', () => {
  const rec = { 'GET /orders/{id}': { ok: { status: 200, body: { id: '7', createdAt: 'x', total: 3, items: [{ sku: 'a', qty: 1 }], paid: false } } } };
  const a = mut.generate(rec), b = mut.generate(rec);
  assert.deepEqual(a, b);
  assert.ok(!a.some((m) => /^(id|createdAt)$/.test(m.path)));
  assert.ok(a.some((m) => m.op === 'num+1' && m.path === 'items[0].qty'));
  assert.equal(mut.template('/orders/42/items/3fa85f64-5717-4562-b3fc-2c963f66afa6?x=1'), '/orders/{id}/items/{id}');
  assert.deepEqual(mut.apply({ op: 'num+1', path: '[0].qty' }, 200, [{ qty: 1 }, { qty: 2 }]).body, [{ qty: 2 }, { qty: 3 }]);
  assert.equal(mut.apply({ op: 'num+1', path: 'total' }, 404, { total: 1 }), null);
});

test('suita zależna od stanu danych (pada przy powtórce): brak wyniku zamiast zawyżonej liczby', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-state-'));
  fs.writeFileSync(path.join(dir, 'stateful.js'), `fetch(process.env.BASE_URL + '/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ customerId: 'C', quantity: 1, currency: 'PLN' }) })
    .then(() => fetch(process.env.BASE_URL + '/orders')).then((r) => r.json()).then((l) => process.exit(l.length === 1 ? 0 : 1));`);
  const app = await shop.start({ bugs: false });
  try {
    const r = await mut.run({ target: app.url, cmd: 'node stateful.js', cwd: dir, timeoutMs: 10000 });
    assert.equal(r.baseline.repeatable, false);
    assert.match(r.error, /depends on state left by an earlier run/);
  } finally { await app.close(); }
});

test('suita czerwona bez mutantów: brak wyniku zamiast mylącej liczby', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-red-'));
  fs.writeFileSync(path.join(dir, 'red.js'), 'process.exit(1)');
  const app = await shop.start({ bugs: false });
  try {
    const r = await mut.run({ target: app.url, cmd: 'node red.js', cwd: dir, timeoutMs: 10000 });
    assert.equal(r.baseline.ok, false);
    assert.match(r.error, /fails without any mutant/);
  } finally { await app.close(); }
});

/** An application whose page calls its API by the full address, and an API on another host. */
async function absoluteApp() {
  const http = require('node:http');
  const seen = []; let page = '', api = '', signIns = 0;
  const handler = (side) => (req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      seen.push({ side, method: req.method, url: req.url, origin: req.headers.origin || '', referer: req.headers.referer || '', host: req.headers.host, body: b });
      const send = (status, type, body, h = {}) => { res.writeHead(status, { 'content-type': type, ...h }); res.end(body); };
      if (req.url === '/') return send(200, 'text/html', `<script integrity="sha384-abc" src="${page}/app.js"></script><script>window.API="${page}/api";window.OTHER="${api.replace(/\//g, '\\/')}"</script>zażółć`, { 'content-security-policy': `connect-src 'self' ${api}` });
      if (req.url.startsWith('/go')) return send(302, 'text/plain', '', { location: page + '/home', 'set-cookie': ['sid=1; Domain=127.0.0.1; Path=/; HttpOnly', 'a=b'] });
      if (req.url === '/stream') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: one\n\n'); return; }
      if (req.url === '/login') return ++signIns % 3 ? send(200, 'application/json', '{"ok":true}') : send(429, 'application/json', '{"message":"Too Many Requests"}', { 'retry-after': '1' });
      return send(200, 'application/json', JSON.stringify({ total: 5, self: page + req.url }), { 'access-control-allow-origin': req.headers.origin || '*' });
    });
  };
  const up = async (side) => { const s = http.createServer(handler(side)); await new Promise((r) => s.listen(0, '127.0.0.1', () => r(null))); return s; };
  const a = await up('page'), c = await up('api');
  page = `http://127.0.0.1:${a.address().port}`; api = `http://127.0.0.1:${c.address().port}`;
  a.on('upgrade', (req, socket) => { seen.push({ side: 'ws', url: req.url, origin: req.headers.origin }); socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\nhello'); socket.on('error', () => {}); });
  return { page, api, seen, close: () => { for (const s of [a, c]) { s.closeAllConnections(); s.close(); } } };
}

test('the proxy covers a page that calls its API by the full address, also on another host, and the app sees a usual visit', async () => {
  const app = await absoluteApp(), px = await mut.startProxy(app.page, [app.api]);
  try {
    const html = await (await fetch(px.url + '/')).text(), csp = (await fetch(px.url + '/')).headers.get('content-security-policy');
    assert.ok(html.includes(`window.API="${px.url}/api"`), html); assert.ok(!html.includes(app.page) && !html.includes('integrity='), html); assert.match(html, /zażółć/, 'other bytes stay as they are');
    const other = html.match(/OTHER="([^"]+)"/)[1].replace(/\\\//g, '/');
    assert.match(other, /^http:\/\/127\.0\.0\.1:\d+$/); assert.ok(other !== app.api && other !== px.url && csp.includes(other), 'the API on another host has its own local address');
    const r = await fetch(other + '/api/orders?next=' + encodeURIComponent(px.url + '/home'), { method: 'POST', headers: { origin: px.url, referer: px.url + '/x', 'content-type': 'application/json' }, body: JSON.stringify({ back: px.url + '/done ą' }) });
    assert.deepEqual([(await r.json()).self.startsWith(px.url), r.headers.get('access-control-allow-origin')], [true, px.url]);
    const got = app.seen.at(-1);
    assert.deepEqual([got.side, got.origin, got.referer, got.host], ['api', app.page, app.page + '/x', new URL(app.api).host]);
    assert.equal(got.url, '/api/orders?next=' + encodeURIComponent(app.page + '/home')); assert.equal(JSON.parse(got.body).back, app.page + '/done ą');
    assert.ok(px.state.recorded['POST /api/orders'], 'its answers can be changed');
    const go = await fetch(px.url + '/go', { redirect: 'manual' });
    assert.equal(go.headers.get('location'), px.url + '/home'); assert.deepEqual(go.headers.getSetCookie(), ['sid=1; Path=/; HttpOnly', 'a=b']);
    const stream = await fetch(px.url + '/stream'), rd = stream.body.getReader();
    assert.match(Buffer.from((await rd.read()).value).toString(), /data: one/, 'a stream that never ends is passed on at once'); await rd.cancel();
    const hello = await new Promise((resolve, reject) => { const s = require('node:net').connect(Number(new URL(px.url).port), '127.0.0.1', () => s.write(`GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: x\r\nConnection: Upgrade\r\nOrigin: ${px.url}\r\n\r\n`)); let t = ''; s.on('data', (d) => { t += d; if (/hello/.test(t)) { s.destroy(); resolve(t); } }); s.on('error', reject); });
    assert.match(hello, /^HTTP\/1\.1 101/); assert.equal(app.seen.find((x) => x.side === 'ws').origin, app.page);
  } finally { await px.close(); app.close(); }
});

test('an address that only begins the same way is another application', async () => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); const p = srv.address().port; res.end(`http://127.0.0.1:${p}/a http://localhost:${p}/b http://127.0.0.1:${p}9/c http%3A%2F%2F127.0.0.1%3A${p}%2Fd ws://127.0.0.1:${p}/e https://127.0.0.1:${p}/f`); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(null)));
  const p = srv.address().port, px = await mut.startProxy(`http://127.0.0.1:${p}`), q = new URL(px.url).port;
  try { assert.equal(await (await fetch(px.url)).text(), `http://127.0.0.1:${q}/a http://127.0.0.1:${q}/b http://127.0.0.1:${p}9/c http%3A%2F%2F127.0.0.1%3A${q}%2Fd ws://127.0.0.1:${q}/e https://127.0.0.1:${p}/f`); } finally { await px.close(); srv.close(); }
});

test('a refusal for the pace (429) is no caught mutant: the run waits and starts again, and what stays refused is not counted', async () => {
  const app = await absoluteApp(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-'));
  fs.writeFileSync(path.join(dir, 's.js'), `const B = process.env.BASE_URL; (async () => { const l = await fetch(B + '/login', { method: 'POST' }); if (l.status !== 200) process.exit(1); const o = await (await fetch(B + '/api/total')).json(); if (process.argv[2] && o.total !== 5) process.exit(1); })();`);
  try {
    const log = [], r = await mut.run({ target: app.page, cmd: 'node s.js strong', cwd: dir, timeoutMs: 20000, max: 4, only: 'GET /api/total', log: (l) => log.push(l) });
    assert.ok(log.some((l) => /HTTP 429.*waiting 1 s/.test(l)), log.join('\n'));
    assert.deepEqual([r.killed, r.survived, r.refused], [2, 0, 0], JSON.stringify(r.mutants));
    const weak = await mut.run({ target: app.page, cmd: 'node s.js', cwd: dir, timeoutMs: 20000, max: 4, only: 'GET /api/total' });
    assert.deepEqual([weak.killed, weak.survived], [0, 2], 'without the wait every third run would count as a caught mutant');
  } finally { app.close(); }
  // The limit never ends: no number at all, and the reason.
  const http = require('node:http'), wall = http.createServer((req, res) => { res.writeHead(429, { 'retry-after': '1', 'content-type': 'application/json' }); res.end('{}'); });
  await new Promise((r) => wall.listen(0, '127.0.0.1', () => r(null)));
  try { const r = await mut.run({ target: `http://127.0.0.1:${wall.address().port}`, cmd: 'node s.js', cwd: dir, timeoutMs: 20000 }); assert.match(r.error, /HTTP 429/); assert.equal(r.score, undefined); } finally { wall.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a page: only what belongs to the scenario is broken: its writes, the values they sent, and what changed because of them', () => {
  const link = { id: 1, name: 'Link for Anna', permission: 0, hash: 'x9', shared_by: { name: 'Anna', language: 'en' }, $schema: 'http://x/s', avatar: 'https://cdn/x.png' };
  const here = { from: ['/orders/7/share'] };
  const recorded = {
    'GET /api/info': { ok: { status: 200, body: { version: '2.8.0', limit: 5 } }, from: ['/', '/orders/7/share'] },
    'GET /api/shares': { ok: { status: 200, body: { items: [link], total: 1, page: 1, kinds: ['a'] } }, fields: ['items', 'total'], ...here },
    'GET /api/teams': { ok: { status: 200, body: { teams: [{ title: 'A' }], total: 1 } }, ...here },
    'POST /api/shares': { ok: { status: 201, body: link }, error: { status: 412 }, ...here },
    'DELETE /api/shares/{id}': { ok: { status: 204, body: null }, ...here },
    'POST /api/login': { ok: { status: 200, body: { token: 'x' } }, from: ['/login'] },
  };
  const sent = [['name', 'Link for Anna'], ['permission', '0'], ['password', 'exactly8'], ['hash', '']], page = '/orders/7/share';
  const of = (some, o) => mut.generate(some, { page, max: 50, ...o }).map((m) => [m.endpoint, m.op, m.path].join(' ').trim());
  assert.deepEqual(of(recorded, { sent }), ['DELETE /api/shares/{id} refuse', 'GET /api/shares empty items', 'POST /api/shares error-to-success', 'GET /api/shares str items[0].name', 'POST /api/shares refuse', 'GET /api/shares num+1 items[0].permission', 'GET /api/shares num+1 total']);
  assert.deepEqual(mut.generate(recorded, { page, sent }).filter((m) => !m.main).map((m) => m.path), ['items[0].permission', 'total'], 'the rest is what every test of the scenario must notice');
  // The list is read only once, after the save: it is known by the text that was sent.
  const once = { ...recorded, 'GET /api/shares': { ...recorded['GET /api/shares'], fields: undefined } };
  assert.deepEqual(of(once, { sent }).filter((x) => /^GET/.test(x)), ['GET /api/shares empty items', 'GET /api/shares str items[0].name', 'GET /api/shares num+1 items[0].permission']);
  // A scenario that writes nothing: the answers that only the page under test asks for.
  const reads = { 'GET /api/info': recorded['GET /api/info'], 'GET /api/teams': recorded['GET /api/teams'], 'POST /api/login': recorded['POST /api/login'] };
  assert.ok(!mut.generate(reads, { page }).some((m) => m.main), 'nobody knows which of them the page shows');
  assert.deepEqual(of(reads), ['GET /api/teams empty teams', 'GET /api/teams str teams[0].title', 'GET /api/teams num+1 total']);
  // The application hides which page asks (its Referer has no path): nothing that is read may be left out.
  const hidden = Object.fromEntries(Object.entries(reads).map(([k, v]) => [k, { ...v, from: ['/'] }]));
  assert.ok(of(hidden).some((x) => /info/.test(x)));
  // An API suite (no page) is checked as before: the answer to a write, a missing field, a shorter list.
  const api = of(recorded, { page: '' });
  for (const x of ['POST /api/shares str name', 'POST /api/shares remove name', 'GET /api/shares drop-last items', 'GET /api/info num+1 limit']) assert.ok(api.includes(x), x + '\n' + api.join('\n'));
  assert.ok(!api.some((x) => /refuse|empty|\$schema|avatar/.test(x)), 'what a framework adds and links are not data');
});

test('what a page sends and what changes meanwhile is noted while the suite passes', async () => {
  const http = require('node:http'); let n = 0;
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { if (req.method === 'POST') n++; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ count: n, city: 'Gdynia', paid: n > 1, seenAt: 'x' + Math.random(), updated_at: 'x' + Math.random(), rows: Array(n).fill({ who: 'Ola' }) })); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(null)));
  const px = await mut.startProxy(`http://127.0.0.1:${srv.address().port}`); px.state.page = '/orders';
  const ask = (p, o) => fetch(px.url + p, { headers: { referer: px.url + '/orders' }, ...o });
  try {
    await ask('/api/orders'); await ask('/api/orders?page=2');
    await ask('/api/orders', { method: 'POST', headers: { referer: px.url + '/orders', 'content-type': 'application/json' }, body: JSON.stringify({ order: { who: 'Ola', lines: [{ qty: 2 }, { qty: 3 }] } }) });
    await ask('/api/form', { method: 'POST', body: new URLSearchParams({ who: 'Jan Nowak' }) }); await ask('/api/login', { method: 'POST', body: new URLSearchParams({ password: 'pw' }) });
    await ask('/api/orders');
    assert.deepEqual(px.state.sent, [['who', 'Ola'], ['qty', '2'], ['qty', '3'], ['who', 'Jan Nowak']], 'without what was typed to sign in');
    const r = px.state.recorded['GET /api/orders'];
    assert.deepEqual(r.fields, ['count', 'paid', 'rows'], 'the same address answered another way; dates do not count'); assert.equal(r.ok.body.rows.length, 3, 'the fullest answer');
  } finally { await px.close(); srv.close(); }
});

test('one change covers every record of a list, also of a list inside an answer', () => {
  const body = { items: [{ n: 1, tags: [{ t: 'a' }, { t: 'b' }] }, { n: 2, tags: [] }, { n: 3 }] };
  assert.deepEqual(mut.apply({ op: 'num+1', path: 'items[0].n' }, 200, body).body.items.map((x) => x.n), [2, 3, 4]);
  assert.deepEqual(mut.apply({ op: 'str', path: 'items[0].tags[0].t' }, 200, body).body.items[0].tags.map((x) => x.t), ['~mut~a', '~mut~b']);
  const name = mut.apply({ op: 'str', path: '[0].name' }, 200, [{ name: 'Order 1 of Anna' }]).body[0].name;
  assert.ok(name !== 'Order 1 of Anna' && !name.includes('Order 1 of Anna'), 'a test that looks for a part of the text sees it: ' + name);
  assert.deepEqual(mut.apply({ op: 'empty', path: 'items' }, 200, body).body, { items: [] });
  assert.deepEqual(mut.apply({ op: 'empty', path: '' }, 200, [1, 2]).body, []);
  assert.equal(mut.apply({ op: 'empty', path: 'items' }, 200, { items: [] }), null, 'an empty list cannot get emptier: such a run proves nothing');
  assert.equal(body.items[0].n, 1, 'the original answer stays');
});

test('what a stopped test created is removed the way the suite removes it, and nothing else', () => {
  const made = (key, path, ids) => ({ key, path, ids });
  const rules = mut.learnRemovals([
    made('POST /projects/{id}/tasks', '/projects/3/tasks', [['id', '55']]),
    made('POST /projects/{id}/tasks', '/projects/3/tasks', [['id', '56']]),
    made('POST /orders', '/orders', [['id', '5']]), // the project with the same number is removed, not the order
    made('POST /shares/create', '/shares/create', [['share.hash', 'a b'], ['id', '7']]),
    made('POST /notes', '/notes', [['id', '1']]), made('POST /notes', '/notes', [['id', '2']]), // the suite keeps one of the two
    made('PUT /tasks/{id}', '/tasks/55', [['id', '55']]), // a change, not a creation
  ], ['/tasks/55', '/tasks/56?force=1', '/projects/5', '/shares/a%20b', '/notes/1']);
  assert.deepEqual([...rules.keys()], ['POST /projects/{id}/tasks', 'POST /shares/create']);
  assert.equal(mut.removalOf(rules, made('POST /projects/{id}/tasks', '/projects/4/tasks', [['id', '90']])), '/tasks/90');
  assert.equal(mut.removalOf(rules, made('POST /shares/create', '/shares/create', [['share.hash', 'c/d'], ['id', '8']])), '/shares/c%2Fd');
  assert.equal(mut.removalOf(rules, made('POST /orders', '/orders', [['id', '9']])), '');
  assert.equal(mut.removalOf(rules, made('POST /shares/create', '/shares/create', [['id', '8']])), '', 'without the known identifier nothing is removed');
  const nested = mut.learnRemovals([made('POST /projects/{id}/shares', '/api/projects/3/shares', [['id', '3']])], ['/api/projects/3/shares/3']);
  assert.equal(nested.size, 0, 'the identifier is in the address of the creation too, so it is not certain');
  const shares = mut.learnRemovals([made('POST /projects/{id}/shares', '/api/projects/3/shares', [['id', '401']])], ['/api/projects/3/shares/401']);
  assert.equal(mut.removalOf(shares, made('POST /projects/{id}/shares', '/api/projects/8/shares', [['id', '402']])), '/api/projects/8/shares/402');
});

/** An application with records and accounts, and a suite that creates a record, looks at it and removes it. */
async function notesApp() {
  const http = require('node:http'), notes = new Map([['1', 'somebody else\'s']]), log = [];
  let next = 1;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      const send = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(o === undefined ? undefined : JSON.stringify(o)); };
      log.push(`${req.method} ${req.url} ${req.headers.authorization || '-'}`);
      const id = (/^\/notes\/(\d+)/.exec(req.url) || [])[1];
      if (req.method === 'POST' && req.url === '/notes') { notes.set(String(++next), JSON.parse(b).text); return send(201, { id: next, text: JSON.parse(b).text }); }
      if (/archive$/.test(req.url)) { notes.delete(id); return send(200, { done: true }); }
      if (req.method === 'DELETE') return notes.delete(id) ? send(204) : send(404, { message: 'no such note' });
      if (id) return notes.has(id) ? send(200, { id: Number(id), text: notes.get(id), stars: 3 }) : send(404, { message: 'no such note' });
      return send(200, { total: notes.size });
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(null)));
  return { url: `http://127.0.0.1:${srv.address().port}`, notes, log, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const NOTES_SUITE = (rest) => `const B = process.env.BASE_URL, h = { 'content-type': 'application/json', authorization: 'Bearer anna' }, is = (x) => { if (!x) process.exit(1); };
(async () => {
  const before = (await (await fetch(B + '/notes', { headers: h })).json()).total;
  const n = await (await fetch(B + '/notes', { method: 'POST', headers: h, body: JSON.stringify({ text: 'mine' }) })).json();
  const got = await (await fetch(B + '/notes/' + n.id, { headers: h })).json(); is(got.text === 'mine' && got.stars === 3);
  ${rest}
})();`;

test('after a run stopped halfway the environment is as before, so the next faults are judged on the same data', async () => {
  const app = await notesApp(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-'));
  try {
    fs.writeFileSync(path.join(dir, 's.js'), NOTES_SUITE(`await fetch(B + '/notes/' + n.id, { method: 'DELETE', headers: h }); is(before === 1);`));
    const log = [], r = await mut.run({ target: app.url, cmd: 'node s.js', cwd: dir, timeoutMs: 20000, only: 'GET /notes/{id}', log: (l) => log.push(l) });
    assert.equal(r.error, undefined, r.error); assert.deepEqual([r.killed, r.survived, r.tidied], [4, 0, 4]); // text and stars: changed, missing
    assert.deepEqual([...app.notes.keys()], ['1'], 'the record of somebody else stays, those of the stopped runs are gone');
    assert.ok(log.some((l) => /removed 4 record\(s\) that a stopped test left behind/.test(l)));
    assert.ok(app.log.filter((l) => /^DELETE/.test(l)).every((l) => / Bearer anna$/.test(l)), 'removed by the account that created it');
  } finally { app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a suite that a stopped run has spoilt gets no score, and the reason is said', async () => {
  const app = await notesApp(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-'));
  try { // it removes its record in a way that cannot be learned (no DELETE), and needs a clean start
    fs.writeFileSync(path.join(dir, 's.js'), NOTES_SUITE(`await fetch(B + '/notes/' + n.id + '/archive', { method: 'POST', headers: h }); console.log('notes before: ' + before); is(before === 1);`));
    const r = await mut.run({ target: app.url, cmd: 'node s.js', cwd: dir, timeoutMs: 20000, only: 'GET /notes/{id}', max: 2 });
    assert.match(r.error, /After the check the suite fails without any mutant.*no score/); assert.equal(r.score, undefined);
    assert.deepEqual(r.mutants.map((m) => m.result), ['killed', 'killed']); assert.match(r.baseline.tail, /notes before: 3/);
  } finally { app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('GraphQL: every operation is its own endpoint, a query is a read and a mutation is a write', async () => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"data":{"count":2}}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(null)));
  const px = await mut.startProxy(`http://127.0.0.1:${srv.address().port}`); px.state.page = '/orders';
  const ask = (o, headers = {}) => fetch(px.url + '/graphql', { method: 'POST', headers: { 'content-type': 'application/json', referer: px.url + '/orders', ...headers }, body: JSON.stringify(o) });
  try {
    await ask({ query: 'query Orders($n: Int) { orders(first: $n) { id } }' }); await ask({ query: '# all\n{ me { name } }' });
    await ask({ operationName: 'AddOrder', query: 'mutation AddOrder { add { id } }' }); await ask([{ query: 'query A { a }' }]); await ask({ text: 'no "query" here' });
    assert.deepEqual(Object.keys(px.state.recorded).sort(), ['POST /graphql', 'POST /graphql mutation AddOrder', 'POST /graphql query A', 'POST /graphql query Orders', 'POST /graphql query me']);
    const of = (keys) => mut.generate(Object.fromEntries(keys.map((k) => [k, px.state.recorded[k]])), { page: '/orders' }).map((m) => m.endpoint + ' ' + m.op);
    assert.deepEqual(of(['POST /graphql mutation AddOrder', 'POST /graphql query Orders']), ['POST /graphql mutation AddOrder refuse']);
    assert.deepEqual(of(['POST /graphql query Orders']), ['POST /graphql query Orders num+1']);
    // The test's own call, past the page, is never broken: a browser says how it fetches, a plain client does not.
    px.state.mode = 'mutate'; px.state.mutant = { op: 'refuse', endpoint: 'POST /graphql mutation AddOrder', path: '' };
    const body = JSON.stringify({ query: 'mutation AddOrder { add { id } }' });
    const own = await new Promise((resolve, reject) => { const q = http.request(px.url + '/graphql', { method: 'POST', headers: { 'content-type': 'application/json' } }, (a) => { a.resume(); resolve(a.statusCode); }); q.on('error', reject); q.end(body); });
    assert.deepEqual([own, (await ask({ query: 'mutation AddOrder { add { id } }' })).status, px.state.applied], [200, 500, 1]);
  } finally { await px.close(); srv.close(); }
});
