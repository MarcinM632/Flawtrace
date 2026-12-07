// Get started: where each setup step stands, the documents dropped on the page, and the whole path end to end on a
// real server — connect an AI (a local OpenAI-compatible stand-in), add a document, teach the agents, and the knowledge
// files every agent reads are written from that document.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const gs = require('../lib/getstarted');

const LLM = { selected: 'anthropic', chosen: true, keySet: true, keyHint: 'sk-a…1234', model: '', providers: [{ id: 'anthropic', needsKey: true }, { id: 'claude-cli', needsKey: false }] };

test('status: required steps, optional sources, what comes next', () => {
  let s = gs.status({ llm: { ...LLM, chosen: false, keySet: false } });
  assert.equal(s.done, 0); assert.equal(s.total, 3); assert.equal(s.next, 'ai'); assert.equal(s.ready, false);
  // Claude Code needs no key: choosing it is enough.
  s = gs.status({ llm: { ...LLM, selected: 'claude-cli', keySet: false } });
  assert.equal(s.steps[0].done, true); assert.equal(s.next, 'app');
  // A key provider without a key is not connected.
  assert.equal(gs.status({ llm: { ...LLM, keySet: false } }).steps[0].done, false);
  // Exploring: step 2 runs, a failed exploration does not count, a done one does.
  s = gs.status({ llm: LLM, quick: [{ id: 'a', status: 'running', url: 'https://t.example', progress: 'Page 3' }] });
  assert.equal(s.steps[1].running, true); assert.equal(s.steps[1].done, false); assert.equal(s.app.quick.progress, 'Page 3');
  assert.equal(gs.status({ llm: LLM, quick: [{ id: 'a', status: 'failed', url: 'x' }] }).steps[1].done, false);
  s = gs.status({ llm: LLM, quick: [{ id: 'b', status: 'failed', url: 'x' }, { id: 'a', status: 'done', url: 'https://t.example', stats: { pages: 7 }, findings: 2 }] });
  assert.equal(s.steps[1].done, true); assert.equal(s.app.url, 'https://t.example'); assert.equal(s.next, 'teach');
  // Sources are optional; any one of them counts.
  assert.equal(gs.status({ llm: LLM, docs: [{ path: 'docs/a.md' }] }).steps[2].done, true);
  assert.equal(gs.status({ llm: LLM, sources: { jira: true } }).steps[2].done, true);
  // Ready: AI + (app or a source) + knowledge written. Knowledge from a failed run does not count.
  const ob = { status: 'done', files: [{ path: 'product/overview.md', generated: true }, { path: 'lessons/x.md', generated: false }] };
  s = gs.status({ llm: LLM, docs: [{ path: 'docs/a.md' }], onboarding: ob });
  assert.equal(s.ready, true); assert.deepEqual(s.onboarding.files, ['product/overview.md']); assert.equal(s.next, 'test');
  assert.equal(gs.status({ llm: LLM, docs: [{ path: 'docs/a.md' }], onboarding: { ...ob, status: 'failed' } }).ready, false);
  assert.equal(gs.status({ llm: LLM, onboarding: ob }).ready, false, 'nothing to learn from: not ready');
});

test('documents: safe names, text only, size and emptiness checked, listed and removed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-'));
  assert.equal(gs.docName('../../etc/passwd'), 'passwd.md');
  assert.equal(gs.docName('Spec Checkout (v2).MD'), 'spec-checkout-v2.md');
  assert.equal(gs.docName('C:\\x\\rules.markdown'), 'rules.md');
  assert.equal(gs.docName('Zażółć.txt'), 'zazolc.txt');
  assert.equal(gs.docName(''), 'notes.md');
  const long = 'The checkout accepts at most 10 items per order and rejects an empty cart.';
  const saved = gs.saveDocs(dir, [{ name: 'checkout.md', content: long }, { name: 'cases.feature', content: 'Feature: cart\n  Scenario: empty cart is rejected' }]);
  assert.deepEqual(saved.map((x) => x.path), ['docs/checkout.md', 'docs/cases.feature']);
  assert.equal(fs.readFileSync(path.join(dir, 'docs', 'checkout.md'), 'utf8'), long);
  assert.throws(() => gs.saveDocs(dir, [{ name: 'spec.pdf', content: long }]), /not a text document/);
  assert.throws(() => gs.saveDocs(dir, [{ name: 'a.md', content: 'short' }]), /too short/);
  assert.throws(() => gs.saveDocs(dir, [{ name: 'a.md', content: 'x'.repeat(1024 * 1024 + 1) }]), /larger than 1 MB/);
  assert.throws(() => gs.saveDocs(dir, [{ name: 'a.txt', content: 'binary\u0000' + long }]), /binary/);
  assert.throws(() => gs.saveDocs(dir, []), /at least one/);
  assert.equal(gs.listDocs(dir).length, 2);
  assert.throws(() => gs.removeDoc(dir, 'docs/../../x.md'), /Not a document/);
  gs.removeDoc(dir, 'docs/checkout.md');
  assert.deepEqual(gs.listDocs(dir).map((d) => d.path), ['docs/cases.feature']);
});

/** An OpenAI-compatible stand-in: answers the ping, extracts one fact per call citing the first source, writes it. */
function fakeLlm() {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const j = JSON.parse(b || '{}');
      const sys = (j.messages.find((m) => m.role === 'system') || {}).content || '';
      const user = (j.messages.filter((m) => m.role === 'user').pop() || {}).content || '';
      const text = typeof user === 'string' ? user : JSON.stringify(user);
      calls.push(sys.slice(0, 40));
      const id = (text.match(/\[?(S\d+)\]?/) || [])[1] || 'S1';
      let out = 'OK';
      if (/Extract ONLY/.test(sys)) out = JSON.stringify({ facts: [{ type: 'rule', text: 'The checkout accepts at most 10 items per order.', src: [id] }, { type: 'module', text: 'Checkout turns a cart into an order.', src: [id] }] });
      else if (/You write one document/.test(sys)) out = `## Checkout\n- The checkout accepts at most 10 items per order. [${id}]`;
      else if (/briefing/.test(sys)) out = `Checkout limits orders to 10 items [${id}].`;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: out } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${srv.address().port}/v1`, calls, close: () => srv.close() })));
}

test('end to end: AI → document → teach the agents → ready, knowledge files written from the document', { timeout: 120000 }, async () => {
  const llm = await fakeLlm();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gse-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), QA_DATA_DIR: dir, QA_NO_BROWSER_OPEN: '1', QA_LLM: '' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const get = async (p) => (await fetch(base + p)).json();
  const send = async (p, b, method = 'POST') => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json() }; };
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/getstarted')).status) break; } catch (_) { /* starting */ } await new Promise((r) => setTimeout(r, 150)); }
    // The knowledge folder of this test only, never the one in the repository.
    const kdir = path.join(dir, 'kb');
    assert.equal((await send('/api/sources', { knowledgeDir: kdir })).status, 200);
    let s = await get('/api/getstarted');
    assert.equal(s.ready, false); assert.equal(s.steps[2].done, false); assert.equal(s.steps[3].done, false);

    let r = await send('/api/llm', { provider: 'openai-compatible', baseUrl: llm.url, model: 'stand-in' });
    assert.equal(r.status, 200, JSON.stringify(r.j));
    r = await send('/api/llm/test', {});
    assert.equal(r.j.ok, true, JSON.stringify(r.j));
    s = await get('/api/getstarted');
    assert.equal(s.steps[0].done, true); assert.equal(s.next, 'app');

    r = await send('/api/getstarted/docs', { files: [{ name: 'Checkout rules.md', content: '# Checkout\nThe checkout accepts at most 10 items per order. An empty cart cannot be ordered. Orders above 500 EUR need a second approval.' }] });
    assert.equal(r.status, 200, JSON.stringify(r.j)); assert.deepEqual(r.j.docs.map((d) => d.path), ['docs/checkout-rules.md']);
    r = await send('/api/getstarted/docs', { files: [{ name: 'deck.pptx', content: 'x'.repeat(100) }] });
    assert.equal(r.status, 400); assert.match(r.j.error, /not a text document/);
    s = await get('/api/getstarted');
    assert.equal(s.steps[2].done, true); assert.equal(s.connected.docs, 1);

    r = await send('/api/onboarding/start', { depth: 'quick' });
    assert.equal(r.status, 202, JSON.stringify(r.j));
    for (let i = 0; i < 300; i++) { s = await get('/api/getstarted'); if (!s.steps[3].running) break; await new Promise((x) => setTimeout(x, 200)); }
    assert.equal(s.onboarding.status, 'done', JSON.stringify(s.onboarding));
    assert.equal(s.steps[3].done, true); assert.equal(s.ready, true); assert.equal(s.next, 'test');
    assert.ok(s.onboarding.files.includes('product/digest.md'), s.onboarding.files.join());
    const rules = fs.readdirSync(path.join(kdir, 'product'));
    assert.ok(rules.includes('business-rules.md'));
    assert.ok(llm.calls.some((c) => /You build a product knowledge/.test(c)), 'the document was read by the AI');

    r = await send('/api/getstarted/docs', { path: 'docs/checkout-rules.md' }, 'DELETE');
    assert.equal(r.status, 200); assert.equal(r.j.docs.length, 0);
  } finally { srv.kill(); llm.close(); }
});
