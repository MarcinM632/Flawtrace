// Demo shop: builds the benchmark shop once, runs it on a free local port, and reviews its change like a push.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const demoLib = require('../lib/demo');

test('demo shop: starts, answers, its change goes to the change review, stops; never in a hosted install', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-demo-'));
  const sent = [];
  const ci = { submit: (b, who) => { sent.push({ b, who }); return { id: 'abc123abc123', status: 'queued' }; } };
  const d = demoLib.create({ dataDir, ci });
  assert.equal(d.state().running, false);
  try {
    const s = await d.start();
    assert.equal(s.running, true);
    assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const res = await fetch(s.url);
    assert.equal(res.status, 200);
    assert.equal((await d.start()).url, s.url, 'a second start keeps the same shop');
    const r = d.review();
    assert.equal(r.reviewId, 'abc123abc123');
    assert.match(sent[0].b.diff, /src\/discounts\.js/, 'the review gets the developer change');
    assert.match(sent[0].b.description, /BENCH-3|discount/i);
  } finally { d.stop(); }
  assert.equal(d.state().running, false);
  const h = demoLib.create({ dataDir, ci, hosted: true });
  assert.equal(h.state().available, false);
  await assert.rejects(h.start(), /local install only/);
  assert.throws(() => h.review(), /local install only/);
});
