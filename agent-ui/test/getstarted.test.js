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
  const long = 'The checkout accepts at most 10 items per order and rejects an empty cart with a clear message.';
  const saved = gs.saveDocs(dir, [{ name: 'checkout.md', content: long }, { name: 'cases.feature', content: 'Feature: cart\n  Scenario: empty cart is rejected\n    When I pay with an empty cart\n    Then I see an error' }]);
  assert.deepEqual(saved.map((x) => x.path), ['docs/checkout.md', 'docs/cases.feature']);
  assert.equal(fs.readFileSync(path.join(dir, 'docs', 'checkout.md'), 'utf8'), long);
  assert.throws(() => gs.saveDocs(dir, [{ name: 'spec.pdf', content: long }]), /text files only/);
  assert.throws(() => gs.saveDocs(dir, [{ name: 'a.md', content: 'short' }]), /too short/);
  assert.throws(() => gs.saveDocs(dir, [{ name: 'a.md', content: 'x'.repeat(1024 * 1024 + 1) }]), /over 1 MB/);
  assert.throws(() => gs.saveDocs(dir, [{ name: 'a.txt', content: 'binary\u0000' + long }]), /not a text file/);
  assert.throws(() => gs.saveDocs(dir, []), /No document/);
  assert.equal(gs.listDocs(dir).length, 2);
  assert.throws(() => gs.removeDoc(dir, 'docs/../../x.md'), /Unknown document/);
  gs.removeDoc(dir, 'docs/checkout.md');
  assert.deepEqual(gs.listDocs(dir).map((d) => d.path), ['docs/cases.feature']);
});

/** An OpenAI-compatible stand-in: answers the ping, extracts one fact per call citing the first source, writes it. */
function fakeLlm() {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      // A wrong key: the provider refuses it, as a real one does.
      if (/wrong-key/.test(req.headers.authorization || '')) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'invalid api key' } })); }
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
    // Up to 60 s: on a busy CI runner the server can take longer than 15 s to start.
    for (let i = 0; i < 400; i++) { try { if ((await fetch(base + '/api/getstarted')).status) break; } catch (_) { /* starting */ } await new Promise((r) => setTimeout(r, 150)); }
    // The knowledge folder of this test only, never the one in the repository.
    const kdir = path.join(dir, 'kb');
    assert.equal((await send('/api/sources', { knowledgeDir: kdir })).status, 200);
    let s = await get('/api/getstarted');
    assert.equal(s.ready, false); assert.equal(s.steps[2].done, false); assert.equal(s.steps[3].done, false);

    // A refused key stays saved, but the step is not done and the reason is shown, until a test passes.
    let r = await send('/api/llm', { provider: 'openai-compatible', baseUrl: llm.url, model: 'stand-in', key: 'wrong-key' });
    assert.equal(r.status, 200, JSON.stringify(r.j));
    r = await send('/api/llm/test', {});
    assert.equal(r.j.ok, false, JSON.stringify(r.j));
    s = await get('/api/getstarted');
    assert.equal(s.steps[0].done, false); assert.equal(s.next, 'ai');
    assert.match((await get('/api/llm')).testFailed, /401|invalid/i);
    r = await send('/api/llm', { provider: 'openai-compatible', baseUrl: llm.url, model: 'stand-in', clearKey: true });
    assert.equal(r.status, 200, JSON.stringify(r.j));
    assert.equal(r.j.testFailed, '', 'other settings than the refused ones are not marked');
    r = await send('/api/llm/test', {});
    assert.equal(r.j.ok, true, JSON.stringify(r.j));
    s = await get('/api/getstarted');
    assert.equal(s.steps[0].done, true); assert.equal(s.next, 'app');

    r = await send('/api/getstarted/docs', { files: [{ name: 'Checkout rules.md', content: '# Checkout\nThe checkout accepts at most 10 items per order. An empty cart cannot be ordered. Orders above 500 EUR need a second approval.' }] });
    assert.equal(r.status, 200, JSON.stringify(r.j)); assert.deepEqual(r.j.docs.map((d) => d.path), ['docs/checkout-rules.md']);
    r = await send('/api/getstarted/docs', { files: [{ name: 'deck.pptx', content: 'x'.repeat(100) }] });
    assert.equal(r.status, 400); assert.match(r.j.error, /text files only/);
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

test('Jira and Confluence: any copied page address gives the site and the key', () => {
  const { atlassianUrl } = require('../lib/sources');
  assert.deepEqual(atlassianUrl('https://acme.atlassian.net/jira/software/projects/SHOP/boards/1', 'jira'), { base: 'https://acme.atlassian.net', key: 'SHOP' });
  assert.deepEqual(atlassianUrl('https://acme.atlassian.net/browse/SHOP-12/', 'jira'), { base: 'https://acme.atlassian.net', key: 'SHOP' });
  assert.deepEqual(atlassianUrl('https://jira.acme.com/jira/browse/AB-1', 'jira'), { base: 'https://jira.acme.com/jira', key: 'AB' });
  assert.deepEqual(atlassianUrl('https://jira.acme.com', 'jira'), { base: 'https://jira.acme.com', key: '' });
  assert.deepEqual(atlassianUrl('https://acme.atlassian.net/wiki/spaces/PROD/pages/12/Rules', 'confluence'), { base: 'https://acme.atlassian.net/wiki', key: 'PROD' });
  assert.deepEqual(atlassianUrl('https://intra.acme.com/confluence/display/QA/Home', 'confluence'), { base: 'https://intra.acme.com/confluence', key: 'QA' });
});

test('a key without a model: the newest general model from the provider\'s own list', async () => {
  const m = require('../lib/llm/models');
  assert.equal(m.pickOpenAI(['gpt-4o', 'chat-latest', 'gpt-6-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.2-sol-2026-11-17', 'text-embedding-3-large']), 'gpt-6.2-sol');
  assert.equal(m.pickOpenAI(['gpt-7', 'gpt-7-mini']), 'gpt-7');
  assert.equal(m.pickGemini(['models/gemini-flash-latest', 'models/gemini-3.6-flash']), 'gemini-flash-latest');
  assert.equal(m.pickGemini(['models/gemini-3.6-flash', 'models/gemini-3.5-flash', 'models/gemini-2.5-pro']), 'gemini-3.6-flash');
  const fake = async (url, o) => ({ ok: o.headers.authorization === 'Bearer k', json: async () => ({ data: [{ id: 'gpt-6-luna' }, { id: 'gpt-6-terra' }] }) });
  assert.equal(await m.pick('openai', 'k', 'https://api.openai.com/v1', { fetchImpl: fake }), 'gpt-6-terra');
  assert.equal(await m.pick('openai', 'bad', 'https://api.openai.com/v1', { fetchImpl: fake }), '');
});

test('your own agent (ACP, e.g. ChatGPT through Codex) answers single steps, with every tool denied', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsacp-'));
  const env = { ...process.env, QA_DATA_DIR: dir };
  const code = `const l=require('./lib/llm');l.update({provider:'acp',acpPreset:'custom',acpCommand:${JSON.stringify(`"${process.execPath}" ${path.join(__dirname, 'fixtures', 'fake-acp-answer.js')}`)}});
    l.complete('Reply with the single word OK.','ping',{timeoutMs:20000}).then(r=>console.log(JSON.stringify(r))).catch(e=>console.log(JSON.stringify({error:e.message})))`;
  const out = await new Promise((resolve) => { const p = spawn(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env }); let o = ''; p.stdout.on('data', (c) => { o += c; }); p.on('close', () => resolve(o)); });
  const r = JSON.parse(out.trim().split('\n').pop());
  assert.equal(r.text, 'OK', out); assert.equal(r.provider, 'acp');
});

test('private repository: the token is sent as a header, never in the address or .git/config; masked for the browser; errors say what to do', { timeout: 60000 }, async () => {
  const { execSync } = require('child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsgit-'));
  const work = path.join(root, 'w'); fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'README.md'), '# Shop\nThe checkout applies a coupon once per order.\n');
  execSync('git init -q -b main && git add -A && git -c user.email=a@b -c user.name=a commit -q -m init', { cwd: work });
  execSync(`git clone -q --bare "${work}" "${path.join(root, 'shop.git')}" && git -C "${path.join(root, 'shop.git')}" update-server-info`);
  const TOKEN = 'glpat-' + 'x'.repeat(20);
  const seen = [];
  const srv = http.createServer((req, res) => {
    const a = req.headers.authorization || '';
    seen.push(a);
    if (!a.startsWith('Basic ') || Buffer.from(a.slice(6), 'base64').toString().split(':').slice(1).join(':') !== TOKEN) { res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }); return res.end(); }
    try { res.end(fs.readFileSync(path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)))); } catch (_) { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/shop.git`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsgd-'));
  const run = (code) => new Promise((resolve) => { const p = spawn(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env: { ...process.env, QA_DATA_DIR: dir } }); let o = ''; p.stdout.on('data', (c) => { o += c; }); p.stderr.on('data', (c) => { o += c; }); p.on('close', () => resolve(o)); });
  try {
    let o = await run(`const s=require('./lib/sources');s.save({repos:[{url:${JSON.stringify(url)}}]});s.syncRepos().then(r=>console.log(JSON.stringify(r)))`);
    let r = JSON.parse(o.trim().split('\n').pop());
    assert.equal(r[0].ok, false); assert.match(r[0].message, /Private repository\. Add a token/);
    o = await run(`const s=require('./lib/sources');s.save({repos:[{url:${JSON.stringify(url)},token:'wrong'}]});s.syncRepos().then(r=>console.log(JSON.stringify(r)))`);
    r = JSON.parse(o.trim().split('\n').pop());
    assert.match(r[0].message, /Token refused/); assert.ok(!o.includes('wrong'.repeat(1) + '@'));
    o = await run(`const s=require('./lib/sources');s.save({repos:[{url:${JSON.stringify(url)},token:${JSON.stringify(TOKEN)}}]});s.syncRepos().then(r=>{console.log(JSON.stringify({r,view:s.view().repos,list:s.repoList()}))})`);
    const j = JSON.parse(o.trim().split('\n').pop());
    assert.equal(j.r[0].ok, true, o);
    assert.equal(j.view[0].token, '********'); assert.equal(j.list[0].token, undefined); assert.equal(j.list[0].private, true);
    const cfg = fs.readFileSync(path.join(j.list[0].path, '.git', 'config'), 'utf8');
    assert.ok(!cfg.includes(TOKEN) && !cfg.includes('extraHeader') && cfg.includes(url));
    // Saving again with the mask (as the browser sends it back) keeps the token; the update still authenticates.
    o = await run(`const s=require('./lib/sources');s.save({repos:s.view().repos});s.syncRepos().then(r=>console.log(JSON.stringify(r)))`);
    assert.equal(JSON.parse(o.trim().split('\n').pop())[0].ok, true, o);
    // A user name or password in the address is refused with what to do instead.
    o = await run(`const s=require('./lib/sources');try{s.save({repos:[{url:'https://me:secret@github.com/a/b.git'}]})}catch(e){console.log(e.message)}`);
    assert.match(o, /Remove the login from the URL/);
  } finally { srv.close(); }
});

test('Jira and Confluence checks say what to fix: wrong token, unknown project or space, wrong address', { timeout: 60000 }, async () => {
  const EMAIL = 'a@acme.test', TOK = 'good';
  const srv = http.createServer((req, res) => {
    const ok = req.headers.authorization === 'Basic ' + Buffer.from(EMAIL + ':' + TOK).toString('base64');
    const p = new URL(req.url, 'http://x').pathname;
    const send = (c, j) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (p.startsWith('/nothing')) return send(404, {});
    if (!ok) return send(401, {});
    if (p === '/rest/api/2/myself') return send(200, { displayName: 'Tester' });
    if (p === '/rest/api/2/project/SHOP') return send(200, { key: 'SHOP' });
    if (p.startsWith('/rest/api/2/project/')) return send(404, {});
    if (p === '/wiki/rest/api/space') return send(200, { results: [{ key: 'PROD' }], size: 1 });
    if (p === '/wiki/rest/api/space/PROD') return send(200, { key: 'PROD' });
    return send(404, {});
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsatl-'));
  const t = (patch) => new Promise((resolve) => { const p = spawn(process.execPath, ['-e', `const s=require('./lib/sources');s.save(${JSON.stringify(patch)});s.test().then(r=>console.log(JSON.stringify({r,v:s.read()})))`], { cwd: path.join(__dirname, '..'), env: { ...process.env, QA_DATA_DIR: dir } }); let o = ''; p.stdout.on('data', (c) => { o += c; }); p.on('close', () => resolve(JSON.parse(o.trim().split('\n').pop()))); });
  try {
    let x = await t({ jira: { url: base + '/browse/SHOP-1', email: EMAIL, token: 'bad', projects: '' } });
    assert.match(x.r.jira.message, /Wrong e-mail or token.*not your password/); assert.equal(x.v.jira.url, base); assert.equal(x.v.jira.projects, 'SHOP');
    x = await t({ jira: { url: base, email: EMAIL, token: TOK, projects: 'NOPE' } });
    assert.match(x.r.jira.message, /Project NOPE not found/);
    x = await t({ jira: { url: base + '/browse/SHOP-1', email: EMAIL, token: TOK, projects: '' }, confluence: { url: base + '/wiki/spaces/PROD/pages/1/X', spaces: '' } });
    assert.equal(x.r.jira.ok, true); assert.match(x.r.jira.message, /Connected as Tester, project SHOP/);
    assert.equal(x.r.confluence.ok, true); assert.match(x.r.confluence.message, /Connected, space PROD/); assert.equal(x.v.confluence.url, base + '/wiki');
    x = await t({ jira: { url: base + '/nothing', email: EMAIL, token: TOK, projects: '' }, confluence: { url: base + '/wiki', spaces: 'GONE' } });
    assert.match(x.r.jira.message, /No Jira at/);
    assert.match(x.r.confluence.message, /Space GONE not found/);
  } finally { srv.close(); }
});
