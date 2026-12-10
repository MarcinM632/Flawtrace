// The shared demo shop of Flawtrace Cloud: runs from plain files, answers through the gateway's proxy, sets no cookie,
// and a reset forgets everything people did in it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const demoShop = require('../cloud/demo-shop');
const demoLib = require('../lib/demo');

function call(port, method, p, body, headers = {}) {
  return new Promise((ok, no) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch (_) { /* text */ } ok({ status: res.statusCode, headers: res.headers, json: j, text: t }); });
    });
    r.on('error', no); if (body) r.write(JSON.stringify(body)); r.end();
  });
}

test('the shared shop answers through the proxy, passes no cookie either way, and a reset forgets the accounts', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-demo-cloud-'));
  const shop = demoShop.create({ dataDir: dir });
  const front = http.createServer((req, res) => shop.proxy(req, res));
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const port = front.address().port;
  t.after(() => { shop.stop(); front.closeAllConnections(); front.close(); });

  const list = await call(port, 'GET', '/api/products?q=mug', null, { cookie: 'flawtrace_session=secret' });
  assert.equal(list.status, 200, list.text);
  assert.ok(list.json.items.length > 0);
  assert.equal(list.headers['x-robots-tag'], 'noindex');
  assert.ok(!('set-cookie' in list.headers));
  assert.ok(fs.existsSync(path.join(dir, 'demo-shop', 'src', 'discounts.js')), 'the shop with the change, from plain files');
  const page = await call(port, 'GET', '/');
  assert.equal(page.status, 200); assert.match(page.text, /<html/i);

  const who = { email: 'reset@x.test', password: 'Secret123', name: 'Reset' };
  assert.equal((await call(port, 'POST', '/api/auth/register', who)).status, 201);
  assert.equal((await call(port, 'POST', '/api/auth/login', who)).status, 200);
  await shop.reset();
  assert.notEqual((await call(port, 'POST', '/api/auth/login', who)).status, 200, 'the account is gone after a reset');
  assert.equal(shop.state().running, true);
});

test('in the cloud the demo panel offers the shared shop: nothing to start, no change to review', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-demo-st-'));
  const shared = demoLib.create({ dataDir: dir, ci: null, hosted: true, sharedUrl: 'https://demo.example.test/' });
  assert.deepEqual(shared.state(), { available: true, shared: true, running: true, url: 'https://demo.example.test/', reviewId: '' });
  assert.equal(demoLib.create({ dataDir: dir, ci: null, hosted: true }).state().available, false, 'no shared shop: no demo in the cloud');
  assert.throws(() => shared.review(), /local install only/);
});
