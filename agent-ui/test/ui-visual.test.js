// Regresja wizualna bez modelu (lib/png.js, lib/ui-visual.js): punkty kontrolne odtworzenia porównywane piksel po
// pikselu ze wzorcem; zmienne miejsca maskowane, szum wycięty przy tworzeniu wzorca.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const png = require('../lib/png');

const img = (w, h, f) => { const data = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = f(x, y); data.set([r, g, b, 255], (y * w + x) * 4); } return { width: w, height: h, data }; };

test('PNG: encode and decode give the same pixels; the difference finds the changed area and skips ignored ones', () => {
  const a = img(100, 60, (x, y) => [x * 2, y * 4, 128]);
  const back = png.decode(png.encode(a));
  assert.deepEqual([back.width, back.height], [100, 60]);
  assert.deepEqual(Buffer.from(back.data), Buffer.from(a.data));
  const b = img(100, 60, (x, y) => (x >= 40 && x < 60 && y >= 10 && y < 20 ? [255, 0, 0] : [x * 2, y * 4, 128]));
  const d = png.diff(a, b);
  assert.equal(d.changed, 200);
  assert.deepEqual(d.regions, [{ x: 32, y: 0, w: 32, h: 32 }]);
  assert.equal(png.diff(a, b, { ignore: [{ x: 35, y: 5, w: 30, h: 20 }] }).changed, 0);
  assert.equal(png.diff(a, img(100, 60, (x, y) => [x * 2 + 10, y * 4, 128])).changed, 0, 'a small shift of colour is within the tolerance');
  const di = png.decode(png.encode(png.diffImage(b, d)));
  assert.deepEqual([...di.data.slice((15 * 100 + 50) * 4, (15 * 100 + 50) * 4 + 3)], [230, 30, 40], 'a changed pixel is red');
  assert.throws(() => png.diff(a, img(10, 10, () => [0, 0, 0])), /size/);
  assert.throws(() => png.decode(Buffer.from('nope')), /not a PNG/);
});

let pw = null;
try { pw = require('../lib/pentest-browser').loadPlaywright(); } catch (_) { /* none */ }

test('a real scenario: a clock, the data tag and a random order number do not count; a real CSS change does, and can be accepted', { skip: pw ? false : 'Playwright is not installed', timeout: 180000 }, async () => {
  let css = 'button{background:#2a6;color:#fff;padding:8px 16px;border:0}';
  const home = () => `<!doctype html><html lang="en"><title>Reg</title><style>body{font:16px sans-serif;margin:20px}${css}</style>
<h1>Register</h1><div id="clock"></div><form action="/done"><label>Name <input name="n"></label> <button>Register</button></form>
<script>setInterval(() => { document.getElementById('clock').textContent = 'Server load ' + Math.random().toFixed(6); }, 60);</script>`;
  const done = (n) => `<!doctype html><html lang="en"><title>Done</title><style>body{font:16px sans-serif;margin:20px}</style>
<h1>Welcome, ${n}</h1><p>Order #${Math.floor(10000 + Math.random() * 89999)} placed on ${new Date().toISOString().slice(0, 16)}</p><p>Thank you.</p>`;
  const server = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); res.setHeader('content-type', 'text/html'); res.end(u.pathname === '/done' ? done(u.searchParams.get('n')) : home()); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vis-'));
  const bl = require('../lib/ui-baseline');
  const vis = require('../lib/ui-visual');
  const baseline = {
    runId: 'abc123', at: Date.now(), goal: 'Register', url: base + '/',
    report: '[s1] PASS — open the page, it shows "Register"\n[a1] PASS — after "Register" the page says "Welcome, anna_ftabc123"',
    steps: [
      { kind: 'action', tool: 'browser_navigate', code: `await page.goto('${base}/');` },
      { kind: 'action', tool: 'browser_type', code: "await page.getByRole('textbox', { name: 'Name' }).fill('anna_ftabc123');" },
      { kind: 'action', tool: 'browser_click', code: "await page.getByRole('button', { name: 'Register' }).click();" },
    ],
  };
  const key = '0123456789abcdef0123';
  const run = (runId) => bl.check({ baseline, url: base + '/', visual: { dir, key, runId } });
  try {
    const first = await run('r1');
    assert.equal(first.allHeld, true, first.stop);
    assert.equal(first.visual.created, true);
    assert.deepEqual(first.visual.points.map((p) => p.path), ['/', '/done']);
    assert.ok(first.visual.points[0].noise > 0, 'the clock that changes between the two shots is ignored from now on');
    assert.match(vis.text(first.visual), /baseline made/);

    const same = await run('r2');
    assert.deepEqual(same.visual.points.map((p) => p.status), ['same', 'same'], JSON.stringify(same.visual));
    assert.equal(same.visual.changed, 0, 'a new tag, a new order number and time, the clock: masked or ignored');

    css = 'button{background:#c22;color:#fff;padding:14px 40px;border:0}';
    const changed = await run('r3');
    assert.equal(changed.allHeld, true, 'the functional checks still hold: the look is reported apart');
    assert.deepEqual(changed.visual.points.map((p) => p.status), ['changed', 'same']);
    assert.ok(changed.visual.points[0].regions.length >= 1);
    for (const kind of ['base', 'now', 'diff']) assert.ok(vis.imageFile(dir, key, { kind, n: 0, runId: 'r3' }), kind);
    assert.equal(vis.imageFile(dir, key, { kind: 'diff', n: 1, runId: 'r3' }), null, 'nothing saved for a point that looks the same');
    assert.match(vis.text(changed.visual), /1 of 2 checkpoint\(s\) look different: \/ \(changed/);

    assert.deepEqual(vis.acceptRun(dir, key, 'r3'), { accepted: 1 });
    const after = await run('r4');
    assert.deepEqual(after.visual.points.map((p) => p.status), ['same', 'same'], 'the accepted look is the new baseline');

    // The routes: the images and accepting.
    const { createRouter } = require('../lib/router');
    const { json } = require('../lib/http');
    const r = createRouter();
    require('../routes/visual').register(r, { dir, runs: new Map() });
    const call = async (method, p, body) => {
      const { Readable } = require('node:stream');
      const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
      Object.assign(req, { method, url: p, headers: { 'content-type': 'application/json' } });
      const chunks = []; let status = 0, type = '';
      const res = new (require('node:stream').Writable)({ write(c, e, cb) { chunks.push(c); cb(); } });
      res.writeHead = (s, h) => { status = s; type = (h && h['Content-Type']) || type; };
      res.setHeader = (k, v) => { if (/content-type/i.test(k)) type = v; };
      const endOrig = res.end.bind(res);
      res.end = (b) => { if (b) chunks.push(Buffer.from(b)); return endOrig(); };
      await r.dispatch(req, res, { p: p.split('?')[0], url: new URL(p, 'http://x'), json, hosted: false });
      await new Promise((ok) => (res.writableFinished ? ok() : res.on('finish', ok)));
      return { status, type, body: Buffer.concat(chunks) };
    };
    const im = await call('GET', `/api/ui-visual/${key}/diff/0?run=r3`);
    assert.deepEqual([im.status, im.type], [200, 'image/png']);
    assert.equal(png.decode(im.body).width > 0, true);
    assert.equal((await call('GET', `/api/ui-visual/${key}/diff/1?run=r3`)).status, 404);
    assert.equal((await call('GET', `/api/ui-visual/${key}/now/0?run=../../x`)).status, 404, 'the run id cannot leave the folder');
    assert.equal((await call('POST', `/api/ui-visual/${key}/accept`, { run: 'nope' })).status, 404);
  } finally { server.close(); }
});
