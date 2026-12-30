// A model on the user's own computer is asked without the five-minute limit of fetch; everything else goes the usual way.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const own = require('../lib/llm/own-server');
const { chatTurn } = require('../lib/llm/chat');
const { CALLS } = require('../lib/llm/providers');

let server, base, answer;
before(async () => {
  server = http.createServer((q, r) => { let raw = ''; q.on('data', (c) => { raw += c; }); q.on('end', () => answer(r, { url: q.url, headers: q.headers, body: JSON.parse(raw) })); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + server.address().port + '/v1';
});
after(() => server.close());
const says = (r, text) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: text } }], usage: { prompt_tokens: 5, completion_tokens: 1 } })); };
const turn = (extra) => chatTurn({ provider: 'openai-compatible', key: '', model: 'm', baseUrl: base, system: 's', messages: [{ role: 'user', text: 'zażółć' }], tools: [], ...extra });

test('own network: this computer, private addresses and names without a public domain; nothing on a hosted deployment', () => {
  for (const u of ['http://localhost:11434/v1', 'http://127.0.0.1:1234', 'http://[::1]:8080/v1', 'http://192.168.1.20:11434', 'http://10.1.2.3', 'http://ollama:11434/v1', 'http://box.local:1234', 'http://host.docker.internal:11434']) assert.equal(own.onOwnNetwork(u), true, u);
  for (const u of ['https://api.openai.com/v1', 'https://openrouter.ai/api/v1', 'http://8.8.8.8/v1', 'https://localhost.example.com', 'not an address']) assert.equal(own.onOwnNetwork(u), false, u);
  process.env.QA_HOSTED = '1';
  try { assert.equal(own.onOwnNetwork('http://127.0.0.1:1234'), false, 'there every call goes through the guarded fetch'); } finally { delete process.env.QA_HOSTED; }
});

test('the agents and the single questions reach an own server without fetch, and a public address with it', async () => {
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = /** @type {any} */ (async (u) => { asked.push(String(u)); return new Response(JSON.stringify({ choices: [{ message: { content: 'from fetch' } }] })); });
  try {
    let got; answer = (r, q) => { got = q; says(r, 'hello'); };
    assert.equal((await turn()).text, 'hello');
    assert.equal(got.url, '/v1/chat/completions'); assert.equal(got.body.messages[1].content, 'zażółć'); assert.equal(got.headers['content-type'], 'application/json');
    assert.equal((await CALLS['openai-compatible']({ key: 'k', model: 'm', baseUrl: base, system: 's', input: 'i', timeoutMs: 5000 })).text, 'hello');
    assert.equal(got.headers.authorization, 'Bearer k');
    assert.deepEqual(asked, []);
    assert.equal((await turn({ baseUrl: 'https://models.example.com/v1' })).text, 'from fetch');
    assert.deepEqual(asked, ['https://models.example.com/v1/chat/completions']);
  } finally { globalThis.fetch = real; }
});

test('an own server: cancelling stops the wait, an error keeps its message, a broken answer is asked again', async () => {
  const ctl = new AbortController(); answer = () => setTimeout(() => ctl.abort(), 20); // no answer
  await assert.rejects(turn({ signal: ctl.signal }), (e) => /** @type {any} */ (e).cancelled === true);
  answer = (r) => { r.statusCode = 400; r.end('{"error":{"message":"model not found"}}'); };
  await assert.rejects(turn(), (e) => /** @type {any} */ (e).status === 400 && /HTTP 400: model not found/.test(String(e)));
  let n = 0; answer = (r) => { if (n++) return says(r, 'second try'); r.writeHead(200, { 'content-length': '500' }); r.write('{"choices"'); setTimeout(() => r.destroy(), 10); };
  assert.equal((await turn()).text, 'second try');
});
