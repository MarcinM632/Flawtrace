// Hosted network guard: answers are checked at connect time too (DNS rebinding), and IPv6 forms that carry an internal
// IPv4 address are refused.
const test = require('node:test');
const assert = require('node:assert');
const dns = require('dns');

const fake = { 'rebind.example': '127.0.0.1', 'meta.example': '169.254.169.254', 'v6.example': '64:ff9b::a9fe:a9fe', 'public.example': '93.184.216.34' };
dns.lookup = function (host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  const a = fake[host];
  if (!a) return process.nextTick(cb, Object.assign(new Error('ENOTFOUND ' + host), { code: 'ENOTFOUND' }));
  const family = a.includes(':') ? 6 : 4;
  process.nextTick(() => (opts && opts.all ? cb(null, [{ address: a, family }]) : cb(null, a, family)));
};
const guard = require('../lib/net-guard');
guard.guardLookup();
const look = (host, opts = {}) => new Promise((ok) => dns.lookup(host, opts, (e, a) => ok(e ? e.message : a)));

test('net guard: a name that resolves to an internal address is refused when the connection is made', async () => {
  assert.match(await look('rebind.example'), /private or internal/);
  assert.match(await look('meta.example', { all: true }), /private or internal/);
  assert.match(await look('v6.example'), /private or internal/);
  assert.equal(await look('public.example'), '93.184.216.34');
  const viaFetch = await fetch('http://rebind.example:4555/').then(() => 'connected', (e) => String(e.cause && e.cause.message));
  assert.match(viaFetch, /private or internal/);
  const viaHttp = await new Promise((ok) => require('http').get('http://meta.example/latest/meta-data').on('error', (e) => ok(e.message)).on('response', () => ok('connected')));
  assert.match(viaHttp, /private or internal/);
});

test('net guard: IPv6 forms with an internal IPv4 inside are private', () => {
  for (const ip of ['::7f00:1', '::127.0.0.1', '2002:7f00:1::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', 'fec0::1']) assert.equal(guard.isPrivateIp(ip), true, ip);
  for (const ip of ['64:ff9b::808:808', '2606:4700::1111', '8.8.8.8']) assert.equal(guard.isPrivateIp(ip), false, ip);
});
