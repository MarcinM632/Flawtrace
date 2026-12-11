// Onboarding: sources -> facts with sources -> knowledge files. Driven with a fake source set and a fake model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ob = require('../lib/onboarding');
const lessons = require('../lib/lessons');

const ids = (...a) => new Set(a);

test('parseFacts: keeps valid facts, drops those without a real source, survives fences and chatter', () => {
  const answer = 'Here you go:\n```json\n' + JSON.stringify({ facts: [
    { type: 'rule', text: 'A limit order above 5 is rejected', src: ['S1'] },
    { type: 'rule', text: 'No source at all here', src: [] },
    { type: 'rule', text: 'Wrong source id used', src: ['S9'] },
    { type: 'banana', text: 'Unknown type of fact', src: ['S1'] },
    { type: 'term', text: 'SKU means stock keeping unit', src: 'S2' },
  ] }) + '\n```';
  const out = ob.parseFacts(answer, ids('S1', 'S2'));
  assert.equal(out.facts.length, 2); assert.equal(out.dropped, 3); assert.deepEqual(out.facts[1].src, ['S2']);
  assert.equal(ob.parseFacts('sorry, no', ids('S1')).bad, true);
});

test('dedupe merges the same statement and unions the sources', () => {
  const d = ob.dedupe([{ type: 'rule', text: 'Limit is 5.', src: ['S1'] }, { type: 'rule', text: 'limit is 5', src: ['S2'] }, { type: 'term', text: 'limit is 5', src: ['S3'] }]);
  assert.equal(d.length, 2); assert.deepEqual(d[0].src, ['S1', 'S2']);
});

test('checkCitations removes unknown ids and drops a bullet that cites nothing real', () => {
  const c = ob.checkCitations('## Rules\n- Real rule [S1]\n- Made up rule [S7]\n- Uncited rule\nPlain paragraph without a bullet.\n- Mixed [S1][S8]', ids('S1'));
  assert.match(c.text, /Real rule \[S1\]/); assert.doesNotMatch(c.text, /Made up/); assert.doesNotMatch(c.text, /Uncited/);
  assert.match(c.text, /Mixed \[S1\]$/m); assert.equal(c.unsourced, 2); assert.ok(c.removed >= 2); assert.deepEqual([...c.cited], ['S1']);
});

test('batches never split a document and respect the limit', () => {
  const d = (n, len) => ({ id: 'S' + n, title: 't', text: 'x'.repeat(len) });
  const b = ob.batches([d(1, 500), d(2, 500), d(3, 500), d(4, 2000)], 1200);
  assert.deepEqual(b.map((x) => x.length), [2, 1, 1]);
});

function rig(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ob-'));
  const kn = path.join(dir, 'knowledge'); fs.mkdirSync(kn, { recursive: true });
  fs.writeFileSync(path.join(kn, 'how-we-test.md'), '# How we test\nWe test on staging. Test accounts have the prefix AUTOTEST. Orders above the limit of 5 are rejected by billing.');
  const calls = [];
  const sources = {
    status: () => ({ jira: false, confluence: true, repos: 0, api: false, knowledge: 1 }),
    knowledgeFiles: () => ({ dir: kn, files: [{ path: 'how-we-test.md', size: 150 }, { path: 'README.md', size: 10 }] }),
    confluenceList: async () => [{ id: '1' }, { id: '2' }],
    confluencePage: async (id) => ({ title: 'Page ' + id, url: 'https://c/' + id, text: 'The limit service rejects an order when open orders exceed maxOpenOrders. '.repeat(3) + id }),
    repoList: () => [], jiraProjectKeys: () => [],
  };
  const llm = {
    current: () => ({ id: 'anthropic' }),
    complete: async (system, input) => {
      calls.push({ system, input });
      if (over.llm) return over.llm(system, input, calls);
      if (/Extract ONLY/.test(system)) return { text: JSON.stringify({ facts: [{ type: 'rule', text: 'An order is rejected when open orders exceed maxOpenOrders', src: ['S2'] }, { type: 'term', text: 'maxOpenOrders is the open order limit', src: ['S3'] }, { type: 'rule', text: 'Invented rule', src: ['S99'] }] }), costUsd: 0.01 };
      if (/You write one document/.test(system)) return { text: '## Limits\n- Orders above maxOpenOrders are rejected [S2][S50]\n- A line the model made up\n- The glossary term [S3]' };
      return { text: 'A trading back office. The limit service rejects orders above maxOpenOrders. [S2]' };
    },
  };
  const P = ob.create({ sources, llm, knowledgeDir: () => kn, dataDir: path.join(dir, 'data'), runs: () => (over.runs || []), now: () => 1700000000000 });
  return { P, kn, calls, dir };
}

test('full run: scan -> facts -> files with checked citations -> briefing', async () => {
  const t = rig();
  t.P.start({ depth: 'quick' }); await t.P.whenDone();
  const v = t.P.view();
  assert.equal(v.status, 'done', v.error);
  assert.equal(v.scan.counts.knowledge, 1); assert.equal(v.scan.counts.confluence, 2);
  assert.equal(v.facts.count, 2);
  const rules = fs.readFileSync(path.join(t.kn, 'product', 'business-rules.md'), 'utf8');
  assert.ok(rules.startsWith(ob.MARK)); assert.match(rules, /maxOpenOrders are rejected \[S2\]/);
  assert.doesNotMatch(rules, /\[S50\]/); assert.doesNotMatch(rules, /made up/); assert.match(rules, /## Sources[\s\S]*\[S2\] confluence: Page 1/);
  assert.ok(fs.existsSync(path.join(t.kn, 'product', 'glossary.md')));
  assert.ok(!fs.existsSync(path.join(t.kn, 'product', 'known-defects.md')), 'no facts of that kind, no file');
  const digest = fs.readFileSync(path.join(t.kn, 'product', 'digest.md'), 'utf8');
  assert.doesNotMatch(digest, /\[S\d+\]/);
  assert.ok(v.outputs.some((o) => o.path === 'product/digest.md')); assert.ok(v.costUsd > 0);
});

test('a file the user took over is kept; the new draft goes beside it', async () => {
  const t = rig();
  t.P.start({}); await t.P.whenDone();
  const f = path.join(t.kn, 'product', 'business-rules.md');
  fs.writeFileSync(f, '# My own rules\n- Mine.\n');
  t.P.start({}); await t.P.whenDone();
  assert.equal(fs.readFileSync(f, 'utf8'), '# My own rules\n- Mine.\n');
  assert.ok(fs.existsSync(path.join(t.kn, 'product', 'business-rules.new.md')));
  assert.equal(t.P.view().outputs.find((o) => o.path === 'product/business-rules.new.md').kept, true);
});

test('scan only costs no model call and says how many calls a full run needs', async () => {
  const t = rig();
  t.P.start({ scanOnly: true }); await t.P.whenDone();
  const v = t.P.view();
  assert.equal(v.status, 'done'); assert.equal(t.calls.length, 0); assert.ok(v.scan.estimatedCalls >= 3);
});

test('unreadable model answers do not crash the run; nothing readable fails with words', async () => {
  const t = rig({ llm: async () => ({ text: 'I cannot help with that.' }) });
  t.P.start({}); await t.P.whenDone();
  const v = t.P.view();
  assert.equal(v.status, 'failed'); assert.match(v.error, /did not answer|No facts/);
});

test('an ACP provider (e.g. ChatGPT through Codex) may run it now; a second start while running is refused', async () => {
  const t = rig();
  const acp = ob.create({ sources: { status: () => ({}), knowledgeFiles: () => ({ files: [] }) }, llm: { current: () => ({ id: 'acp' }) }, knowledgeDir: () => t.kn, dataDir: path.join(t.dir, 'd2'), runs: () => [] });
  assert.doesNotThrow(() => acp.start({})); await acp.whenDone().catch(() => {});
  t.P.start({}); assert.throws(() => t.P.start({}), /already running/); await t.P.whenDone();
});

test('readFile only serves product/ and lessons/ markdown', () => {
  const t = rig();
  assert.throws(() => t.P.readFile('../secrets.md'), /Not an onboarding file/);
  assert.throws(() => t.P.readFile('how-we-test.md'), /Not an onboarding file/);
});

test('lessons: confirmed defects and false alarms are kept once, and reach the digest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ls-'));
  const items = [{ layer: 'api', title: 'Limit off by one', detail: 'allowed at 5', decision: 'defect' }, { layer: 'ui', title: 'Tooltip typo', decision: 'not-defect' }];
  assert.equal(lessons.record(dir, { ticket: 'DEMO-1', items, note: 'known' }), 2);
  assert.equal(lessons.record(dir, { ticket: 'DEMO-2', items }), 0, 'the same lesson is not added twice');
  const d = lessons.digest(dir); assert.match(d, /Confirmed defects[\s\S]*Limit off by one/); assert.match(d, /False alarms[\s\S]*Tooltip typo/);
  fs.writeFileSync(path.join(dir, 'lessons', 'false-alarms.md'), '# mine\n');
  assert.equal(lessons.record(dir, { ticket: 'DEMO-3', items: [{ layer: 'ui', title: 'Another', decision: 'not-defect' }] }), 0, 'a file the user took over is left alone');
});

test('grounding: a statement naming what its sources do not contain is caught; plain words and list numbers are not', () => {
  const hay = 'An order is CANCELLED when the payment fails three times. The field maxRetries is 3. POST /api/orders/{id}/cancel.';
  assert.equal(ob.grounded('Order status becomes `CANCELLED` after 3 failed payments', hay).ok, true);
  assert.equal(ob.grounded('1. Retries are limited by maxRetries', hay).ok, true, 'a list number is not an anchor');
  assert.equal(ob.grounded('Retries are limited by three attempts (3)', hay).ok, true);
  assert.equal(ob.grounded('The call is POST /api/orders/:id/cancel', hay).ok, true, 'path parameters compare by their fixed parts');
  const bad = ob.grounded('Order status becomes `REFUNDED` after 5 failed payments', hay);
  assert.equal(bad.ok, false); assert.deepEqual(bad.missing.sort(), ['5', 'REFUNDED']);
  assert.equal(ob.grounded('A `RefundPolicy` decides it', hay, new Set(['refundpolicy'])).ok, true, 'a name the code defines is real');
});

test('facts: each belongs to one service, a fact from one service\'s documents cannot be moved to another, ungrounded ones are rejected', () => {
  const docsById = new Map([['S1', { id: 'S1', title: 'orders.js', text: 'Orders over 5000 need approval. Status PENDING_APPROVAL.', service: 'shop/orders' }], ['S2', { id: 'S2', title: 'Wiki', text: 'Billing charges cards. Orders call billing on checkout.' }]]);
  const ctx = { docsById, services: new Set(['shop/orders', 'shop/billing']), known: new Set() };
  const answer = JSON.stringify({ facts: [
    { type: 'rule', text: 'Orders over 5000 go to `PENDING_APPROVAL`', src: ['S1'], service: 'billing', layer: 'api' },
    { type: 'rule', text: 'Orders over 9000 are blocked', src: ['S1'], service: 'orders' },
    { type: 'integration', text: 'Orders call billing on checkout', src: ['S2'], service: 'shop/orders' },
    { type: 'term', text: 'Approval is a manual step', src: ['S1'], term: 'Approval' },
    { type: 'purpose', text: 'Billing charges cards', src: ['S2'], service: 'nonsense' },
  ] });
  const p = ob.parseFacts(answer, new Set(['S1', 'S2']), ctx);
  assert.equal(p.facts.length, 4); assert.equal(p.ungrounded, 1); assert.match(p.rejected[0].why, /9000/);
  assert.equal(p.facts[0].service, 'shop/orders', 'moved back to the service its source belongs to'); assert.equal(p.reassigned, 1); assert.equal(p.facts[0].layer, 'api');
  assert.equal(p.facts[1].service, 'shop/orders');
  assert.equal(p.facts[2].term, 'Approval');
  assert.equal(p.facts[3].service, 'shared', 'an unknown service name falls back to shared');
});

test('checkCitations with the sources drops a written line whose names its sources do not contain', () => {
  const byId = new Map([['S1', { id: 'S1', title: 't', text: 'Limit maxOpenOrders is 5.' }]]);
  const c = ob.checkCitations('## orders\n- `maxOpenOrders` is 5 [S1]\n- `maxOpenOrders` is 50 [S1]\n- Plain sentence [S1]', new Set(['S1']), byId);
  assert.match(c.text, /is 5 \[S1\]/); assert.doesNotMatch(c.text, /is 50/); assert.equal(c.ungrounded, 1);
});

test('with repositories: the service map is a cited source, each service gets its own file and the gaps are written down', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ob-repo-'));
  const w = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  w('orders/package.json', JSON.stringify({ name: 'orders', dependencies: { express: '4' } }));
  w('orders/README.md', '# Orders\nThe orders service takes orders from shops. An order above 5000 PLN waits for approval in status PENDING_APPROVAL.');
  w('orders/src/routes/orders.js', "router.post('/orders', create);\nrouter.post('/orders/:id/approve', approve);\n");
  w('orders/src/models/status.ts', "export enum OrderStatus { NEW = 'NEW', PENDING_APPROVAL = 'PENDING_APPROVAL', APPROVED = 'APPROVED' }\n");
  w('web/package.json', JSON.stringify({ name: 'web', dependencies: { react: '18' } }));
  w('web/README.md', '# Web\nThe shop front end used by clerks in the back office. Clerks approve orders on the Approvals screen.');
  w('web/src/router.tsx', "<Route path=\"/approvals\" element={<A/>} />\nfetch('/orders/1/approve')\n");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ob-svc-'));
  const kn = path.join(dir, 'knowledge'); fs.mkdirSync(kn, { recursive: true });
  const llm = async (system, input) => {
    if (/Extract ONLY/.test(system)) {
      assert.match(system, /shop\/orders \(API\)/); assert.match(system, /shop\/web \(UI\)/);
      const id = (re) => { const m = new RegExp('### \\[(S\\d+)\\][^\\n]*' + re).exec(input); return m ? m[1] : null; };
      const o = id('orders/README'), wb = id('web/README');
      const facts = [];
      if (o) facts.push({ type: 'rule', text: 'An order above 5000 PLN waits in `PENDING_APPROVAL`', src: [o], service: 'shop/web', layer: 'api' }, { type: 'purpose', text: 'The orders service takes orders from shops', src: [o], service: 'shop/orders' }, { type: 'rule', text: 'An order above 9999 is refused', src: [o], service: 'shop/orders' }, { type: 'flow', text: 'Create an order, then approve it', src: [o], service: 'shop/orders' });
      if (wb) facts.push({ type: 'screen', text: 'Clerks approve orders on the Approvals screen', src: [wb], service: 'shop/web', layer: 'ui' });
      return { text: JSON.stringify({ facts }) };
    }
    if (/ONE service/.test(system)) { const id = /\[(S\d+)\]/.exec(input)[1]; return { text: `## Purpose\n- Takes orders from shops [${id}]\n- Refunds end in \`REFUNDED\` [${id}]` }; }
    if (/You write one document/.test(system)) { const id = /\[(S\d+)\]/.exec(input)[1]; return { text: `## Section\n- A line from the facts [${id}]` }; }
    return { text: 'Shop with orders and web.' };
  };
  const P = ob.create({
    sources: { status: () => ({ jira: false, confluence: false, repos: 1, api: false }), knowledgeFiles: () => ({ dir: kn, files: [] }), repoList: () => [{ name: 'shop', path: root, ready: true }], jiraProjectKeys: () => [] },
    llm: { current: () => ({ id: 'anthropic' }), complete: llm },
    knowledgeDir: () => kn, dataDir: path.join(dir, 'data2'), runs: () => [], now: () => 1700000000000,
  });
  P.start({ depth: 'quick' }); await P.whenDone();
  const v = P.view();
  assert.equal(v.status, 'done', v.error);
  assert.equal(v.map.services, 2); assert.equal(v.scan.counts.map, 1);
  assert.equal(v.facts.ungrounded, 1, '9999 is in no source'); assert.equal(v.facts.reassigned, 1, 'a rule from the orders README stays with orders');
  const facts = JSON.parse(fs.readFileSync(path.join(dir, 'data2', 'onboarding', 'facts.json'), 'utf8'));
  assert.equal(facts.find((f) => /5000/.test(f.text)).service, 'shop/orders');
  const svcFile = fs.readFileSync(path.join(kn, 'product', 'service-orders.md'), 'utf8');
  assert.match(svcFile, /Takes orders from shops/); assert.doesNotMatch(svcFile, /REFUNDED/, 'a written line naming something the sources do not say is removed');
  const gaps = fs.readFileSync(path.join(kn, 'product', 'gaps.md'), 'utf8');
  assert.match(gaps, /\*\*shop\/web\*\* \(UI\): 1 fact\(s\)\. nothing found about its purpose, business rules, flows, terms/);
  assert.match(gaps, /\*\*shop\/orders\*\* \(API\): 3 fact\(s\)\. nothing found about terms/);
  assert.ok(fs.existsSync(path.join(kn, 'services', 'map.md'))); assert.ok(P.files().some((f) => f.path === 'services/map.md'));
  assert.match(P.readFile('services/map.md'), /# Service map/);
  const map = JSON.parse(fs.readFileSync(path.join(kn, 'services', 'map.json'), 'utf8'));
  assert.ok(map.edges.some((e) => e.from === 'shop/web' && e.to === 'shop/orders' && e.via === 'http'));
});

test('meaning check: a fact its source does not state is removed; an unreadable check keeps the facts; it can be turned off', async () => {
  const mk = (verifyAnswer, opts = {}) => rig({ llm: async (system, input) => {
    if (/Extract ONLY/.test(system)) return { text: JSON.stringify({ facts: [{ type: 'rule', text: 'An order is rejected when open orders exceed maxOpenOrders', src: ['S2'] }, { type: 'rule', text: 'An order is accepted when open orders exceed maxOpenOrders', src: ['S3'] }] }) };
    if (/You check statements/.test(system)) { assert.match(input, /\[S2\] The limit service rejects/); return { text: verifyAnswer }; }
    if (/You write one document/.test(system)) return { text: '## Limits\n- Orders above maxOpenOrders are rejected [S2]' };
    return { text: 'Briefing.' };
  } });
  let t = mk('{"v":[{"i":1,"a":"yes"},{"i":2,"a":"no"}]}');
  t.P.start({}); await t.P.whenDone();
  let v = t.P.view();
  assert.equal(v.status, 'done', v.error); assert.equal(v.facts.count, 1); assert.equal(v.facts.refuted, 1); assert.equal(v.facts.verified, 0.5);
  assert.match(v.steps.find((s) => s.key === 'verify').note, /1 confirmed, 0 in part, 1 removed/);
  t = mk('no idea'); t.P.start({}); await t.P.whenDone(); v = t.P.view();
  assert.equal(v.facts.count, 2); assert.match(v.steps.find((s) => s.key === 'verify').note, /not checked/);
  t = mk('{"v":[]}'); t.P.start({ verify: false }); await t.P.whenDone(); v = t.P.view();
  assert.ok(!v.steps.some((s) => s.key === 'verify')); assert.equal(v.facts.count, 2);
});

test('excerpt picks the part of a long source that matches the statement', () => {
  const text = 'Intro text about nothing in particular. '.repeat(60) + 'The refund window is 14 days after delivery. ' + 'Closing words. '.repeat(80);
  assert.match(ob.excerpt(text, 'Refunds are possible for 14 days after delivery'), /refund window is 14 days/);
});

test('a second run reads only what changed: unchanged documents keep their facts and ids, unchanged files are not rewritten', async () => {
  const t = rig();
  t.P.start({}); await t.P.whenDone();
  assert.equal(t.P.view().status, 'done', t.P.view().error);
  const first = t.calls.length;
  // Nothing changed: no extraction, no check, no writing.
  t.P.start({}); await t.P.whenDone();
  let v = t.P.view();
  assert.equal(v.status, 'done', v.error);
  assert.equal(t.calls.length, first, 'no model call when nothing changed: ' + t.calls.slice(first).map((c) => c.system.slice(0, 60) + ' | ' + c.input.slice(0, 200)).join(' ## '));
  assert.deepEqual(v.incremental, { changed: 0, unchanged: v.scan.docs, reusedFacts: 2, removed: 0 });
  assert.equal(v.facts.count, 2);
  assert.ok(v.outputs.every((o) => o.unchanged || /gaps/.test(o.path)), 'files kept as they are');
  // One document changes: only it is read again, and the same ids stay.
  fs.writeFileSync(path.join(t.kn, 'how-we-test.md'), '# How we test\nWe test on staging and on a second environment. Test accounts have the prefix AUTOTEST. Orders above the limit of 5 are rejected.');
  const before = t.calls.length;
  t.P.start({}); await t.P.whenDone();
  v = t.P.view();
  assert.equal(v.status, 'done', v.error);
  const extracts = t.calls.slice(before).filter((c) => /Extract ONLY/.test(c.system));
  assert.equal(extracts.length, 1); assert.match(extracts[0].input, /second environment/); assert.doesNotMatch(extracts[0].input, /limit service rejects/);
  assert.equal(v.incremental.changed, 1);
  // From scratch on request.
  const b2 = t.calls.length;
  t.P.start({ full: true }); await t.P.whenDone();
  assert.ok(!t.P.view().incremental); assert.ok(t.calls.slice(b2).filter((c) => /Extract ONLY/.test(c.system)).length >= 1);
});

test('mapping: a Jira component the team mapped files the issue under that service, and only real services are accepted', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ob-map-'));
  const w = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  w('orders/package.json', JSON.stringify({ name: 'orders', dependencies: { express: '4' } }));
  w('orders/src/routes/orders.js', "router.post('/orders', create);\n");
  w('web/package.json', JSON.stringify({ name: 'web', dependencies: { react: '18' } }));
  w('web/src/router.tsx', "<Route path=\"/approvals\" element={<A/>} />\n");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ob-mapd-'));
  const kn = path.join(dir, 'knowledge'); fs.mkdirSync(kn, { recursive: true });
  const issue = { key: 'SHOP-1', fields: { summary: 'Refund is booked twice', description: 'When a customer asks for a refund, the money is returned twice to the card. Seen on two refunds last week.', components: [{ name: 'Payments' }], labels: [], status: { name: 'Open' }, updated: '2026-11-02T10:00:00.000+0000' } };
  const P = ob.create({
    sources: { status: () => ({ jira: true, confluence: false, repos: 1, api: false }), knowledgeFiles: () => ({ dir: kn, files: [] }), repoList: () => [{ name: 'shop', path: root, ready: true }],
      jiraProjectKeys: () => ['SHOP'], jql: (...p) => p.filter(Boolean).join(' '), jiraSearchAll: async (q) => (/Bug/.test(q) ? [issue] : []), adfText: (x) => String(x || '') },
    llm: { current: () => ({ id: 'anthropic' }), complete: async () => ({ text: '' }) },
    knowledgeDir: () => kn, dataDir: path.join(dir, 'data'), runs: () => [], now: () => 1700000000000,
  });
  const lim = { docs: 50, jira: 10, batch: 20000, chars: 200000 };
  assert.throws(() => P.saveMapping({ Payments: 'shop/orders' }), /Build product knowledge first/);
  const before = await P.scan({}, lim);
  assert.notEqual(before.docs.find((d) => d.ref === 'SHOP-1').service, 'shop/orders', 'nothing in the issue names the orders service');
  assert.throws(() => P.saveMapping({ Payments: 'billing' }), /not a service of the map/);
  assert.deepEqual(P.saveMapping({ Payments: 'shop/orders', ' ': 'shop/web' }).mapping, { Payments: 'shop/orders' });
  const after = await P.scan({}, lim);
  assert.equal(after.docs.find((d) => d.ref === 'SHOP-1').service, 'shop/orders');
  assert.equal(after.docs.find((d) => d.ref === 'SHOP-1').updated, Date.parse('2026-11-02T10:00:00.000+0000'), 'the issue keeps its date');
  assert.deepEqual(P.mappingView().services.sort(), ['shop/orders', 'shop/web']);
});

test('people check the facts: a fact marked wrong is left out of the next run, and the share found true is counted', async () => {
  const t = rig();
  t.P.start({ depth: 'quick', full: true }); await t.P.whenDone();
  const l = t.P.factsList({ state: 'open' });
  assert.equal(l.total, 2); assert.deepEqual(l.stats, { reviewed: 0, true: 0, wrong: 0, share: null });
  const [a, b] = l.facts;
  t.P.reviewFact(a.id, 'true');
  const r = t.P.reviewFact(b.id, 'wrong');
  assert.deepEqual(r.stats, { reviewed: 2, true: 1, wrong: 1, share: 0.5 });
  assert.equal(t.P.factsList({ state: 'open' }).total, 0);
  assert.equal(t.P.factsList({ state: 'wrong' }).facts[0].text, b.text);
  assert.equal(t.P.view().reviews.reviewed, 2);
  assert.ok(fs.existsSync(path.join(t.kn, 'services', 'fact-reviews.json')), 'kept in the knowledge folder, for the team');
  assert.throws(() => t.P.reviewFact(a.id, 'maybe'), /true, wrong or empty/);
  assert.throws(() => t.P.reviewFact('0000000000000000', 'true'), /No such fact/);

  t.P.start({ depth: 'quick', full: true }); await t.P.whenDone();
  const v = t.P.view();
  assert.equal(v.status, 'done', v.error);
  assert.equal(v.facts.byPeople, 1);
  assert.ok(!t.P.factsList({}).facts.some((f) => f.text === b.text), 'the wrong fact did not come back');
  t.P.reviewFact(b.id, ''); // forgetting a review of a fact no longer in the run still works
  assert.equal(t.P.factsList({}).stats.reviewed, 1);
});

test('coverage: the newest source about a service is its latest dated document', () => {
  const map = { services: [{ name: 'a', kind: 'api' }, { name: 'b', kind: 'api' }] };
  const rows = ob.coverage(map, [], [{ service: 'a', updated: 100 }, { service: 'a', updated: 300 }, { service: 'a' }, { service: 'b' }]);
  assert.equal(rows.find((r) => r.service === 'a').newest, 300);
  assert.equal(rows.find((r) => r.service === 'b').newest, null);
});
