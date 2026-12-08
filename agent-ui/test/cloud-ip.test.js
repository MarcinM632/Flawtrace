// The gateway's per-address limits (sign-up, sign-in, password reset, CI) key on the client's address: with a proxy in
// front it is the entry the proxy added (from the right), never one the client wrote into X-Forwarded-For itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.CLOUD_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-ip-'));
const { clientIp } = require('../cloud/server');
const req = (xff, remote = '10.0.0.9') => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: remote } });

test('gateway: the client address comes from our own proxy, not from the client', () => {
  const prev = process.env.TRUST_PROXY;
  try {
    process.env.TRUST_PROXY = '1';
    assert.equal(clientIp(req('203.0.113.7')), '203.0.113.7');
    assert.equal(clientIp(req('1.2.3.4, 203.0.113.7')), '203.0.113.7', 'a spoofed first entry is ignored');
    assert.equal(clientIp(req(undefined)), '10.0.0.9');
    process.env.TRUST_PROXY = '2';
    assert.equal(clientIp(req('1.2.3.4, 203.0.113.7, 10.0.0.2')), '203.0.113.7');
    assert.equal(clientIp(req('203.0.113.7')), '10.0.0.9', 'fewer entries than proxies: the socket address');
    delete process.env.TRUST_PROXY;
    assert.equal(clientIp(req('1.2.3.4')), '10.0.0.9', 'no proxy trusted: the header is ignored');
  } finally { if (prev === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = prev; }
});
