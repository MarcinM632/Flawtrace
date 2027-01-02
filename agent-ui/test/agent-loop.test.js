// The agent loop for API-key providers, against local fake providers (Anthropic, OpenAI and Gemini wire formats)
// and a fake MCP server. No real model is called.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runLoop, allowedBy, providerName, fileTools, spentOf, trimContext } = require('../lib/agent-loop');
const { geminiSchema } = require('../lib/llm/chat');

const FAKE = { command: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-mcp.js')] };
let server, base, script, seen, tmp;

// A scripted provider: `script` is a list of replies per wire format; every request is recorded in `seen`.
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-loop-'));
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'line one\nline two needle\nline three\n');
  fs.mkdirSync(path.join(tmp, 'sub')); fs.writeFileSync(path.join(tmp, 'sub', 'b.java'), 'class B { /* needle */ }\n');
  server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const j = JSON.parse(body || '{}'); seen.push({ url: req.url, headers: req.headers, body: j });
      const reply = typeof script === 'function' ? script(j) : script.shift();
      if (!reply) { res.writeHead(500); return res.end('{"error":{"message":"script exhausted"}}'); }
      if (reply.status) { res.writeHead(reply.status, { 'content-type': 'application/json', ...(reply.headers || {}) }); return res.end(JSON.stringify(reply.json || { error: { message: 'fail' } })); }
      setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(reply)); }, reply.delay || 0);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => { server.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* temp */ } });

const anth = (blocks, stop) => ({ content: blocks, stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } });
const run = (extra) => { seen = []; return runLoop({ provider: { id: 'anthropic', key: 'sk-secret', model: 'm', baseUrl: base }, system: 'SYS', prompt: 'do it', mcpServers: { fake: FAKE }, cwd: tmp, allow: ['mcp__fake__echo', 'mcp__fake__boom', 'mcp__fake__big'], timeoutMs: 20000, ...extra }); };

test('Anthropic: tool call, result goes back, final report is returned', async () => {
  script = [
    anth([{ type: 'text', text: 'Calling' }, { type: 'tool_use', id: 't1', name: 'mcp__fake__echo', input: { text: 'hi' } }], 'tool_use'),
    anth([{ type: 'text', text: '## Report\nall good' }], 'end_turn'),
  ];
  const uses = [], results = [];
  const r = await run({ onToolUse: (t) => uses.push(t), onToolResult: (t) => results.push(t) });
  assert.equal(r.error, null);
  assert.equal(r.stopReason, 'end_turn');
  assert.equal(r.lastText, '## Report\nall good');
  assert.equal(uses[0].name, 'mcp__fake__echo');
  assert.equal(results[0].text, 'echo:hi');
  assert.equal(r.usage.input, 20); assert.equal(r.usage.output, 10);
  // The second request carries the tool result, and the key travels only in the header.
  const second = seen[1].body.messages;
  assert.equal(second[2].content[0].type, 'tool_result');
  assert.equal(second[2].content[0].tool_use_id, 't1');
  assert.equal(seen[0].headers['x-api-key'], 'sk-secret');
});

test('only allowlisted tools are offered, and a call to another one is refused', async () => {
  script = [
    anth([{ type: 'tool_use', id: 't1', name: 'mcp__fake__secret_tool', input: {} }], 'tool_use'),
    anth([{ type: 'text', text: 'done' }], 'end_turn'),
  ];
  const results = [];
  await run({ onToolResult: (t) => results.push(t) });
  const offered = seen[0].body.tools.map((t) => t.name);
  assert.deepEqual(offered.sort(), ['mcp__fake__big', 'mcp__fake__boom', 'mcp__fake__echo']);
  assert.match(results[0].text, /Unknown tool/);
  assert.equal(results[0].error, true);
});

test('a failing tool is reported to the model as an error, not a crash', async () => {
  script = [anth([{ type: 'tool_use', id: 't1', name: 'mcp__fake__boom', input: {} }], 'tool_use'), anth([{ type: 'text', text: 'ok' }], 'end_turn')];
  const results = [];
  const r = await run({ onToolResult: (t) => results.push(t) });
  assert.equal(r.error, null);
  assert.equal(results[0].error, true);
  assert.match(results[0].text, /boom happened/);
  assert.equal(seen[1].body.messages[2].content[0].is_error, true);
});

test('a huge tool answer is cut before it reaches the model', async () => {
  script = [anth([{ type: 'tool_use', id: 't1', name: 'mcp__fake__big', input: {} }], 'tool_use'), anth([{ type: 'text', text: 'ok' }], 'end_turn')];
  const results = [];
  await run({ onToolResult: (t) => results.push(t) });
  assert.ok(results[0].text.length < 45000);
  assert.match(results[0].text, /cut/);
});

test('step limit stops a loop that never ends', async () => {
  script = Array.from({ length: 10 }, (_, i) => anth([{ type: 'tool_use', id: 't' + i, name: 'mcp__fake__echo', input: { text: 'again' } }], 'tool_use'));
  const r = await run({ maxSteps: 3 });
  assert.equal(r.stopReason, 'max_steps');
  assert.match(r.error, /3 steps/);
  assert.equal(r.steps, 3);
});

test('near a limit of time or steps the agent is told to finish, so what it found is reported and not lost', async () => {
  // A run of 1,000 seconds on a clock of its own: every answer moves it on. What the computer really needs does not count.
  const clock = Date.now, limit = 1000000; let ahead = 0, told = 0; Date.now = () => clock() + ahead;
  // A model that goes on checking until it is told to stop.
  const until = (words, end, takes = 40000) => { let n = 0; ahead = told = 0; return (j) => {
    const now = words.test(JSON.stringify(j.messages.at(-1))); if (now && !told) told = ahead;
    n++; ahead += takes; return now ? end : anth([{ type: 'tool_use', id: 't' + n, name: 'mcp__fake__echo', input: { text: 'again' } }], 'tool_use');
  }; };
  const report = anth([{ type: 'text', text: 'STATUS: FAILED\nseven characters are accepted' }], 'end_turn');
  const late = anth([{ type: 'text', text: 'STATUS: FAILED\nlate report' }, { type: 'tool_use', id: 'z', name: 'mcp__fake__echo', input: { text: 'more' } }], 'tool_use');
  try {
    const said = [], onStatus = (t) => said.push(t);
    script = until(/Time notice from Flawtrace/, report);
    const obeys = await run({ timeoutMs: limit, onStatus });
    assert.equal(obeys.error, null); assert.equal(obeys.timedOut, false); assert.equal(obeys.stopReason, 'end_turn');
    assert.match(obeys.lastText, /seven characters are accepted/); assert.equal(obeys.early, 'time');
    assert.match(said.join('\n'), /Time of this run at 8\d% \(15 of 17 min\): asking the agent to wrap up/);
    // One that does not listen gets one last turn, in which its tools are not run. Its report is there before the time is
    // up, also when one turn takes a good part of the time, as with a model on a computer without a graphics card.
    for (const share of [0.01, 0.04, 0.09, 0.13, 0.19]) {
      const uses = []; script = until(/The time of this run is almost up/, late, limit * share);
      const deaf = await run({ timeoutMs: limit, onToolUse: (t) => uses.push(t.id) });
      assert.equal(deaf.error, null); assert.match(deaf.lastText, /late report/); assert.equal(deaf.early, 'time'); assert.equal(deaf.budgetStop, false); assert.ok(!uses.includes('z'));
      assert.deepEqual([deaf.messages.at(-1).role, deaf.messages.at(-1).results.map((x) => x.id)], ['tool', ['z']], 'its last call has an answer, so the conversation can go on');
      assert.equal(Math.round(deaf.slowest / 1000), limit * share / 1000);
      assert.ok(ahead <= limit && ahead > limit * 0.7, `a turn of ${share * 100}% of the time: the report came after ${ahead / limit * 100}%`);
    }
    // The same at the last step.
    script = until(/This is the last step of this run/, report, 0);
    const steps = await run({ maxSteps: 4 });
    assert.equal(steps.error, null); assert.equal(steps.steps, 4); assert.equal(steps.early, 'steps'); assert.match(steps.lastText, /seven characters/);
    // A slow model needs more of its time for the report: told after 60% of the time instead of 85%.
    script = until(/Time notice from Flawtrace/, report, limit * 0.14);
    assert.equal((await run({ timeoutMs: limit })).early, 'time'); assert.ok(told >= limit * 0.5 && told < limit * 0.7, 'told after ' + told + ' ms');
    script = [anth([{ type: 'text', text: 'ok' }], 'end_turn')];
    assert.equal((await run({})).early, '');
  } finally { Date.now = clock; }
});

test('a final answer that is being written at the time limit is finished, and nothing else is', async () => {
  // The second answer takes 5 seconds, the run may take 3. With two steps it is the final one.
  script = (j) => (j.messages.length === 1 ? anth([{ type: 'tool_use', id: 't1', name: 'x', input: {} }], 'tool_use') : { ...anth([{ type: 'text', text: 'the report' }], 'end_turn'), delay: 5000 });
  const go = (extra) => run({ mcpServers: {}, timeoutMs: 3000, ...extra });
  const [finished, noGrace, tooLong, notFinal] = await Promise.all([go({ maxSteps: 2, graceMs: 30000 }), go({ maxSteps: 2 }), go({ maxSteps: 2, graceMs: 200 }), go({ graceMs: 30000 })]);
  assert.deepEqual([finished.timedOut, finished.error, finished.stopReason, finished.lastText], [false, null, 'end_turn', 'the report']);
  for (const r of [noGrace, tooLong, notFinal]) assert.deepEqual([r.timedOut, r.lastText], [true, '']);
});

test('token limit stops the run', async () => {
  script = Array.from({ length: 10 }, (_, i) => anth([{ type: 'tool_use', id: 't' + i, name: 'mcp__fake__echo', input: { text: 'x' } }], 'tool_use'));
  const r = await run({ maxTokens: 20 });
  assert.equal(r.stopReason, 'max_tokens');
});

test('token budget: what a server on the own network has read before counts a tenth, as cached tokens do; a server far away counts whole', async () => {
  const turn = (read, last, cached) => ({ choices: [last ? { finish_reason: 'stop', message: { content: 'report' } } : { finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c' + read, function: { name: 'mcp__fake__echo', arguments: '{"text":"x"}' } }] } }], usage: { prompt_tokens: read, completion_tokens: 10, ...(cached == null ? {} : { prompt_tokens_details: { cached_tokens: cached } }) } });
  const local = (answers) => { seen = []; script = answers; const said = []; return runLoop({ provider: { id: 'openai-compatible', key: '', model: 'm', baseUrl: base }, system: 'S', prompt: 'go', mcpServers: { fake: FAKE }, cwd: tmp, allow: ['mcp__fake'], timeoutMs: 20000, maxTokens: 3000, onStatus: (t) => said.push(t) }).then((r) => ({ r, said: said.join('\n') })); };
  // Five turns of a conversation of 1,000 to 1,400 tokens: 6,000 in all, 1,400 of them new.
  const { r, said } = await local([turn(1000), turn(1100), turn(1200), turn(1300), turn(1400, true)]);
  assert.equal(r.error, null); assert.equal(r.lastText, 'report'); assert.doesNotMatch(said, /budget/i);
  assert.deepEqual([r.usage.input, r.usage.cached, r.usage.reread], [6000, 0, 1010 + 1110 + 1210 + 1310], 'the figures of the run stay as the server reports them');
  assert.equal(spentOf(r.usage), 6000 - 4640 + 50 + 464);
  const told = await local([turn(1000, false, 0), turn(1100, false, 900), turn(1200, true, 1000)]);
  assert.equal(told.r.usage.reread || 0, 0, 'a server that reports its cache is believed');
  // Too much new text ends the run, and the reason stays.
  const over = await local([turn(4000), { choices: [{ finish_reason: 'stop', message: { content: '' } }], usage: { prompt_tokens: 4100, completion_tokens: 1 } }]);
  assert.match(over.r.error, /token budget of this run was used up \(3,000 tokens\)/); assert.match(over.r.stderr + over.r.error, /used up/);
  assert.equal(spentOf({ input: 100, cached: 40, output: 5 }), 69);
});

test('429 is retried, and the key never appears in an error', async () => {
  script = [{ status: 429, headers: { 'retry-after': '0' }, json: { error: { message: 'slow down' } } }, anth([{ type: 'text', text: 'after retry' }], 'end_turn')];
  const r = await run({});
  assert.equal(r.lastText, 'after retry');
  script = [{ status: 401, json: { error: { message: 'bad key sk-secret' } } }];
  const bad = await run({});
  assert.match(bad.error, /HTTP 401/);
  assert.ok(!bad.error.includes('sk-secret'), bad.error);
});

test('cancel stops the loop', async () => {
  script = Array.from({ length: 50 }, (_, i) => anth([{ type: 'tool_use', id: 't' + i, name: 'mcp__fake__echo', input: { text: 'x' } }], 'tool_use'));
  let n = 0;
  const r = await run({ isCancelled: () => n > 2, onToolUse: () => { n++; } });
  assert.equal(r.cancelled, true);
  assert.ok(r.steps < 50);
});

test('OpenAI format: tool_calls round trip', async () => {
  seen = [];
  script = [
    { choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'mcp__fake__echo', arguments: '{"text":"yo"}' } }] } }], usage: { prompt_tokens: 7, completion_tokens: 3 } },
    { choices: [{ finish_reason: 'stop', message: { content: 'final' } }], usage: { prompt_tokens: 9, completion_tokens: 1 } },
  ];
  const r = await runLoop({ provider: { id: 'openai-compatible', key: '', model: 'm', baseUrl: base }, system: 'SYS', prompt: 'go', mcpServers: { fake: FAKE }, cwd: tmp, allow: ['mcp__fake'], timeoutMs: 20000 });
  assert.equal(r.lastText, 'final');
  assert.equal(seen[1].body.messages.at(-1).role, 'tool');
  assert.match(seen[1].body.messages.at(-1).content, /^<<UNTRUSTED nonce=[0-9a-f]{16} source=mcp__fake__echo>>\necho:yo\n<<END nonce=[0-9a-f]{16}>>$/);
  assert.equal(seen[1].body.messages.at(-2).tool_calls[0].function.arguments, '{"text":"yo"}');
  assert.equal(seen[0].headers.authorization, undefined);
});

test('Gemini format: functionCall parts are replayed exactly and the schema is simplified', async () => {
  seen = [];
  const callParts = [{ functionCall: { name: 'mcp__fake__echo', args: { text: 'g' } }, thoughtSignature: 'SIG' }];
  script = [
    { candidates: [{ content: { role: 'model', parts: callParts } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } },
    { candidates: [{ content: { role: 'model', parts: [{ text: 'gemini done' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 2 } },
  ];
  const r = await runLoop({ provider: { id: 'gemini', key: 'gk', model: 'gm', baseUrl: base }, system: 'SYS', prompt: 'go', mcpServers: { fake: FAKE }, cwd: tmp, allow: ['mcp__fake__echo'], timeoutMs: 20000 });
  assert.equal(r.lastText, 'gemini done');
  assert.equal(seen[0].headers['x-goog-api-key'], 'gk');
  const modelTurn = seen[1].body.contents.find((c) => c.role === 'model');
  assert.equal(modelTurn.parts[0].thoughtSignature, 'SIG');
  assert.match(seen[1].body.contents.at(-1).parts[0].functionResponse.response.result, /^<<UNTRUSTED nonce=[0-9a-f]{16} source=mcp__fake__echo>>\necho:g\n<<END nonce=[0-9a-f]{16}>>$/);
});

test('geminiSchema flattens unions and drops unsupported keywords', () => {
  const s = geminiSchema({ type: 'object', $schema: 'x', additionalProperties: false, properties: { a: { type: ['string', 'null'] }, b: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, c: { type: 'array' } }, required: ['a', 'zzz'] });
  assert.equal(s.additionalProperties, undefined);
  assert.equal(s.properties.a.nullable, true); assert.equal(s.properties.a.type, 'string');
  assert.equal(s.properties.b.type, 'integer'); assert.equal(s.properties.b.nullable, true);
  assert.deepEqual(s.properties.c.items, { type: 'string' });
  assert.deepEqual(s.required, ['a']);
});

test('the conversation goes on: an earlier pass is sent again in front of the new question, to the provider that answered last', async () => {
  script = [anth([{ type: 'text', text: 'no form' }], 'end_turn')];
  const first = await run({});
  script = [anth([{ type: 'text', text: 'the form' }], 'end_turn')];
  const said = [];
  const r = await run({ prompt: 'and the form?', history: first.messages, from: first.providerIndex, onStatus: (t) => said.push(t) });
  assert.equal(r.lastText, 'the form');
  assert.deepEqual(seen[0].body.messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.equal(r.messages.length, 4);
  assert.equal(first.messages.length, 2, 'the kept conversation is not changed by the next pass');
  assert.deepEqual(said, []);
  // The second provider of the chain answered: the next pass starts with it, not with the one that failed.
  script = [{ status: 401, json: { error: { message: 'invalid x-api-key' } } }, anth([{ type: 'text', text: 'from the backup' }], 'end_turn')];
  const over = await run({ fallbacks: [{ id: 'anthropic', key: 'k2', model: 'm2', baseUrl: base }] });
  assert.equal(over.providerIndex, 1);
  script = [anth([{ type: 'text', text: 'again' }], 'end_turn')];
  const next = await run({ prompt: 'more', history: over.messages, from: over.providerIndex, fallbacks: [{ id: 'anthropic', key: 'k2', model: 'm2', baseUrl: base }] });
  assert.equal(next.provider, 'anthropic/m2');
  assert.equal(seen[0].body.model, 'm2');
});

test('a model with a smaller context: the conversation is made shorter and asked again; a task that never fits says so', async () => {
  const full = { status: 400, json: { error: { type: 'exceed_context_size_error', message: 'request (70000 tokens) exceeds the available context size (65536 tokens), try increasing it' } } };
  const call = (id) => anth([{ type: 'tool_use', id, name: 'mcp__fake__big', input: {} }], 'tool_use');
  script = [call('t1'), call('t2'), full, anth([{ type: 'text', text: 'fits now' }], 'end_turn')];
  const said = [];
  const r = await run({ allow: ['mcp__fake'], onStatus: (t) => said.push(t) });
  assert.equal(r.error, null);
  assert.equal(r.lastText, 'fits now');
  assert.match(said.join('\n'), /longer than the context of m: 1 tool answer/);
  const size = (i) => JSON.stringify(seen[i].body.messages).length;
  assert.ok(size(3) < size(2) * 0.6, 'the older answer is gone');
  assert.match(JSON.stringify(seen[3].body.messages), /older tool answer removed/);
  script = [full];
  const no = await run({});
  assert.match(no.error, /does not fit the context of m .*70000 tokens.*larger context/);
  assert.equal(seen.length, 1, 'nothing to shorten: not asked again');
});

test('a local server that reads only a part of the task is told apart from a weak model', async () => {
  const answer = (read) => ({ choices: [{ finish_reason: 'stop', message: { content: 'hm' } }], usage: { prompt_tokens: read, completion_tokens: 1 } });
  const ask = (read, extra) => { seen = []; script = [answer(read)]; const said = []; return runLoop({ provider: { id: 'openai-compatible', key: '', model: 'm', baseUrl: base }, system: 'word '.repeat(12000), prompt: 'go', mcpServers: { fake: FAKE }, cwd: tmp, allow: ['mcp__fake'], timeoutMs: 20000, onStatus: (t) => said.push(t), ...extra }).then((r) => ({ r, said: said.join('\n') })); };
  const cut = await ask(4096);
  assert.equal(cut.r.shortContext.read, 4096);
  assert.ok(cut.r.shortContext.sent > 10000);
  assert.match(cut.said, /read only 4,096 tokens of a task of more than .*OLLAMA_CONTEXT_LENGTH/);
  const whole = await ask(13000);
  assert.equal(whole.r.shortContext, null);
  assert.doesNotMatch(whole.said, /read only/);
  assert.equal((await ask(0)).r.shortContext, null, 'a server that counts no tokens says nothing about its context');
});

test('names: long and odd names get a valid alias, allowlist prefixes work', () => {
  const used = new Set();
  const long = 'mcp__qa__' + 'x'.repeat(80);
  const n = providerName(long, used);
  assert.ok(/^[A-Za-z0-9_-]{1,64}$/.test(n));
  assert.notEqual(providerName(long, used), n);
  const ok = allowedBy(['mcp__qa', 'mcp__sources__knowledge_*', 'mcp__web__exact']);
  assert.ok(ok('mcp__qa__anything'));
  assert.ok(!ok('mcp__qax__anything'));
  assert.ok(ok('mcp__sources__knowledge_search'));
  assert.ok(!ok('mcp__sources__jira_get'));
  assert.ok(ok('mcp__web__exact'));
});

test('file tools read inside the allowed folder only', () => {
  const t = fileTools([tmp], tmp);
  assert.match(t.Read.run({ path: 'a.txt' }), /2\tline two needle/);
  assert.throws(() => t.Read.run({ path: path.join(tmp, '..') }), /Outside/);
  assert.throws(() => t.Read.run({ path: '../../etc/passwd' }), /Outside|Not found/);
  assert.match(t.Grep.run({ pattern: 'needle' }), /a\.txt:2:/);
  assert.match(t.Grep.run({ pattern: 'needle', glob: '*.java' }), /b\.java:1/);
  assert.ok(!/a\.txt/.test(t.Grep.run({ pattern: 'needle', glob: '*.java' })));
  assert.match(t.Glob.run({ pattern: '**/*.java' }), /sub\/b\.java/);
});

test('old tool answers are dropped when the conversation is long, the newest stay', () => {
  const msgs = [{ role: 'user', text: 'x' }];
  for (let i = 0; i < 20; i++) msgs.push({ role: 'tool', results: [{ id: 'i' + i, name: 'n', text: 'y'.repeat(60000) }] });
  const dropped = trimContext(msgs);
  assert.ok(dropped > 0);
  assert.equal(msgs.at(-1).results[0].text.length, 60000);
  assert.match(msgs[1].results[0].text, /removed/);
});

test('the run is priced from the token counts of the model that answered; a model with no known price stays unknown', async () => {
  const turn = (blocks, stop) => ({ content: blocks, stop_reason: stop, usage: { input_tokens: 1000, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, output_tokens: 500 } });
  script = [turn([{ type: 'tool_use', id: 't1', name: 'mcp__fake__echo', input: { text: 'a' } }], 'tool_use'), turn([{ type: 'text', text: 'done' }], 'end_turn')];
  const r = await run({ provider: { id: 'anthropic', key: 'k', model: 'claude-sonnet-5-5', baseUrl: base } });
  // Per turn: 1000 x $2 + 2000 x $2 x 1.25 + 10000 x $0.10 + 500 x $10, per million = $0.013
  assert.ok(Math.abs(r.usage.usd - 0.026) < 1e-9, String(r.usage.usd)); assert.ok(!r.usage.usdUnknown);
  script = [anth([{ type: 'text', text: 'done' }], 'end_turn')];
  const u = await run({ provider: { id: 'anthropic', key: 'k', model: 'some-private-model', baseUrl: base } });
  assert.equal(u.usage.usdUnknown, true);
  const { priceOf } = require('../lib/llm/prices');
  assert.deepEqual(priceOf('anthropic', 'claude-sonnet-4-6-20260101'), priceOf('anthropic', 'claude-sonnet-4-6'), 'a dated id uses its base price');
  assert.equal(priceOf('openai', 'gpt-x'), null);
});
