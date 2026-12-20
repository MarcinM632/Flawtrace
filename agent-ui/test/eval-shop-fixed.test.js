// The reference shop (eval/shop/fixed): every seeded API defect of the benchmark shows on the shop the agents test and
// is gone on the fixed one. It is the oracle of eval/autotest-check.js: a good generated test fails on the first and
// passes on the second; a test that fails on the fixed shop asserts something the tickets do not ask.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { buildApp, buildFixed } = require('../eval/build-shop');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-oracle-'));
const shops = {};
async function start(name, dir) {
  const port = 47000 + Math.floor(Math.random() * 2000) + (name === 'fixed' ? 2500 : 0);
  const p = spawn(process.execPath, [path.join(dir, 'server.js')], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((ok, no) => { p.stdout.on('data', (d) => /Shop on/.test(String(d)) && ok()); p.on('exit', (c) => no(new Error(name + ' exited ' + c))); setTimeout(() => no(new Error(name + ' did not start')), 10000); });
  shops[name] = { proc: p, base: 'http://127.0.0.1:' + port };
}
before(async () => { await start('defective', buildApp(path.join(tmp, 'app'))); await start('fixed', buildFixed(path.join(tmp, 'fixed'))); });
after(() => { for (const s of Object.values(shops)) s.proc.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

const call = async (shop, method, p, body, token) => {
  const r = await fetch(shops[shop].base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
let n = 0;
const email = () => `oracle${++n}${Date.now()}@mail.test`;
const signIn = async (shop) => (await call(shop, 'POST', '/api/auth/login', { email: 'demo@shop.test', password: 'Demo12345' })).body.token;
async function cartWith(shop, productId, quantity = 1) {
  const t = await signIn(shop);
  const c = await call(shop, 'GET', '/api/cart', null, t);
  for (const i of c.body.items) await call(shop, 'DELETE', '/api/cart/items/' + i.productId, null, t);
  await call(shop, 'POST', '/api/cart/items', { productId, quantity }, t);
  return t;
}
const price = async (shop, name) => (await call(shop, 'GET', '/api/products?q=' + encodeURIComponent(name) + '&pageSize=50')).body.items.find((p) => p.name === name);

/** Each check returns true when the shop behaves as the ticket asks. */
const CHECKS = {
  R1: async (s) => { const e = email(); await call(s, 'POST', '/api/auth/register', { email: e, password: 'Secret123', name: 'A' }); return (await call(s, 'POST', '/api/auth/register', { email: e.toUpperCase(), password: 'Secret123', name: 'A' })).status === 409; },
  R2: async (s) => (await call(s, 'POST', '/api/auth/register', { email: email(), password: 'Secret12', name: 'A' })).status === 201,
  R3: async (s) => !('passwordHash' in (await call(s, 'POST', '/api/auth/register', { email: email(), password: 'Secret123', name: 'A' })).body),
  R4: async (s) => (await call(s, 'POST', '/api/auth/login', { email: email(), password: 'Secret123' })).status === 401,
  R5: async (s) => { const e = email(); await call(s, 'POST', '/api/auth/register', { email: e, password: 'Secret123', name: 'A' }); for (let i = 0; i < 5; i++) await call(s, 'POST', '/api/auth/login', { email: e, password: 'Wrong1234' }); return (await call(s, 'POST', '/api/auth/login', { email: e, password: 'Secret123' })).status === 423; },
  P1: async (s) => (await call(s, 'GET', '/api/products?q=MUG')).body.items.length > 0,
  P2: async (s) => (await call(s, 'GET', '/api/products?pageSize=51')).status === 400,
  P3: async (s) => { const r = (await call(s, 'GET', '/api/products?q=zzz')).body; return r.total === 0; },
  P4: async (s) => (await call(s, 'GET', '/api/products')).body.items[6].name === 'eco bag',
  W1: async (s) => { const p = await price(s, 'Desk lamp'); const t = await cartWith(s, p.id); const c = (await call(s, 'POST', '/api/cart/discount', { code: 'SAVE10' }, t)).body; return c.discount === Math.round(p.price * 10) / 100; },
  W3: async (s) => { const p = await price(s, 'Desk lamp'); const t = await cartWith(s, p.id, 2); await call(s, 'POST', '/api/cart/discount', { code: 'SAVE10' }, t); const c = (await call(s, 'POST', '/api/cart/discount', { code: 'WINTER15' }, t)).body; return c.codes.length === 1; },
  W4: async (s) => { const p = await price(s, 'Desk lamp'); const t = await cartWith(s, p.id); return (await call(s, 'POST', '/api/cart/discount', { code: 'save10' }, t)).status === 200; },
  W5: async (s) => { const p = await price(s, 'Desk lamp'); const t = await cartWith(s, p.id, 2); const c = (await call(s, 'GET', '/api/cart', null, t)).body; return c.subtotal >= 200 && c.subtotal < 300 && c.shipping === 0; },
  W6: async (s) => { const p = await price(s, 'Desk lamp'); const t = await cartWith(s, p.id); const c = (await call(s, 'POST', '/api/cart/discount', { code: 'SAVE10' }, t)).body; const o = (await call(s, 'POST', '/api/orders', null, t)).body; return o.total === c.total; },
  W7: async (s) => { const p = await price(s, 'Desk lamp'); const t = await cartWith(s, p.id); const c = (await call(s, 'POST', '/api/cart/discount', { code: 'WINTER15' }, t)).body; return c.discount === Math.round(c.subtotal * 15) / 100 && !Number.isInteger(c.discount); },
};
// W2 (the last valid day) needs the clock on 2026-12-31 and is left out; the UI defects need a browser.

for (const [id, check] of Object.entries(CHECKS)) {
  test(`${id}: the defect shows on the shop under test and is gone on the reference shop`, async () => {
    assert.equal(await check('defective'), false, id + ' should be broken on the shop the agents test');
    assert.equal(await check('fixed'), true, id + ' should work as the ticket asks on the fixed shop');
  });
}
