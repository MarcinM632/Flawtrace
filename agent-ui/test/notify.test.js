// Notifications: a Full test that needs the tester or is done reaches the page feed, a team chat and (in the cloud) e-mail.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const notifyLib = require('../lib/notify');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qa-notify-'));
const recorder = () => { const calls = []; const f = async (url, o) => { calls.push({ url, body: JSON.parse(o.body), headers: o.headers }); return { ok: true, status: 200 }; }; f.calls = calls; return f; };

test('notify: settings keep the chat address secret and check what is typed', () => {
  const n = notifyLib.create({ dataDir: tmp(), mailUrl: '' });
  assert.deepEqual(n.view().on, { 'needs-you': true, done: true, failed: true });
  const v = n.save({ chatUrl: 'https://hooks.slack.com/services/T/B/x', on: { done: false } });
  assert.equal(v.chatUrl, '********');
  assert.equal(v.on.done, false);
  assert.equal(v.emailAvailable, false);
  assert.equal(n.save({ chatUrl: '********' }).chatUrl, '********', 'the mask keeps the address');
  assert.throws(() => n.save({ chatUrl: 'http://example.com/hook' }), /https/);
  assert.throws(() => n.save({ emails: ['not-a-mail'] }), /e-mail/);
  assert.equal(n.save({ chatUrl: '' }).chatUrl, '');
});

test('notify: Full test status changes become events, in the feed, the chat and the mail', async () => {
  const f = recorder();
  const n = notifyLib.create({ dataDir: tmp(), fetchImpl: f, publicUrl: () => 'https://app.example.com', mailUrl: 'http://127.0.0.1:9', mailToken: 'tok' });
  n.save({ chatUrl: 'https://hooks.slack.com/services/T/B/x', emails: ['Tester@Example.com'] });
  assert.deepEqual(n.list(), { last: 0, events: [] }, 'a new page starts at the latest event');

  await n.fromCase({ ticket: 'PRJ-7 Card limit', status: 'waiting', confirm: { items: [{}, {}] } }, 'running');
  await n.fromCase({ ticket: 'PRJ-7', status: 'paused', pause: { reason: 'Static review failed: no basis.' } }, 'running');
  await n.fromCase({ ticket: 'PRJ-7', status: 'done', confirm: { items: [{ decision: 'defect' }, { decision: 'not-defect' }] } }, 'waiting');
  assert.equal(await n.fromCase({ ticket: 'PRJ-7', status: 'running' }, 'paused'), null, 'running again says nothing');
  assert.equal(await n.fromCase({ ticket: 'PRJ-7', status: 'done', sample: true }, 'waiting'), null, 'sample cases say nothing');

  const feed = n.list(0).events;
  assert.deepEqual(feed.map((e) => e.kind), ['needs-you', 'needs-you', 'done']);
  assert.match(feed[0].title, /PRJ-7 Card limit: results to confirm/);
  assert.match(feed[0].text, /2 results/);
  assert.match(feed[2].text, /1 confirmed defect\./);
  assert.equal(feed[0].link, 'https://app.example.com/#fulltest');
  assert.deepEqual(n.list(2).events.map((e) => e.id), [3]);

  const chat = f.calls.filter((c) => c.url.startsWith('https://hooks.slack.com'));
  assert.equal(chat.length, 3);
  assert.ok(chat[0].body.blocks, 'Slack gets blocks');
  assert.equal(chat[0].body.blocks.at(-1).elements[0].url, 'https://app.example.com/#fulltest');
  const mail = f.calls.filter((c) => c.url === 'http://127.0.0.1:9/slot');
  assert.equal(mail.length, 3);
  assert.deepEqual(mail[0].body.to, ['tester@example.com']);
  assert.equal(mail[0].body.op, 'mail');
  assert.equal(mail[0].headers['x-flawtrace-gateway'], 'tok');
});

test('notify: a kind switched off stays in the page feed only; a failing chat is noted, never thrown', async () => {
  const calls = [];
  const n = notifyLib.create({ dataDir: tmp(), mailUrl: '', fetchImpl: async (url, o) => { calls.push(url); return { ok: false, status: 404 }; } });
  n.save({ chatUrl: 'https://chat.googleapis.com/v1/spaces/x/messages?key=k', on: { done: false } });
  await n.fromCase({ ticket: 'A-1', status: 'done', confirm: { auto: true, items: [] } }, 'running');
  assert.equal(calls.length, 0);
  assert.equal(n.list(0).events.length, 1);
  await n.fromCase({ ticket: 'A-1', status: 'failed' }, 'running');
  assert.equal(calls.length, 1);
  assert.match(n.view().lastNote, /HTTP 404/);
  const t = await n.test();
  assert.match(t.chat, /HTTP 404/);
  await assert.rejects(notifyLib.create({ dataDir: tmp(), mailUrl: '' }).test(), /Set a chat address/);
});
