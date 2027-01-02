// An agent that ends without the agreed report has given no result. It is asked for the report once, in the same
// conversation; without one the run has failed. Checked on the built-in loop (an API key or a local model) and on Claude
// Code, both played by scripts: no model is called.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-report-'));
// Before the modules: never the settings of this computer.
Object.assign(process.env, { QA_DATA_DIR: dir, QA_SOURCES_FILE: path.join(dir, 'sources.json'), QA_VERIFIER: '0', QA_AGENT_MAX_STEPS: '12' });
fs.mkdirSync(path.join(dir, 'runs', 'work'), { recursive: true });
fs.mkdirSync(path.join(dir, 'specs'), { recursive: true });
fs.writeFileSync(path.join(dir, 'specs', 'shop.json'), JSON.stringify({ openapi: '3.0.0', info: { title: 'Shop' }, paths: { '/orders': { get: { operationId: 'getOrders', summary: 'All orders', responses: { 200: { description: 'ok' } } } } } }));
const llm = require('../lib/llm');
const { startRun } = require('../lib/run-agent');
const { runs } = require('../lib/store');

let server, base, script, seen;
before(async () => {
  server = http.createServer((q, r) => {
    let raw = ''; q.on('data', (c) => { raw += c; });
    q.on('end', () => {
      r.setHeader('content-type', 'application/json');
      if (q.url === '/orders') return r.end(JSON.stringify([{ id: 41, total: 12 }]));
      seen.push(JSON.parse(raw));
      const x = typeof script === 'function' ? script(text(seen.at(-1).messages.at(-1))) : script.shift();
      if (!x) { r.statusCode = 400; return r.end('{"error":{"message":"script exhausted"}}'); }
      if (x === 'silence') return; // no answer at all
      const call = typeof x === 'object';
      r.end(JSON.stringify({ choices: [{ finish_reason: call ? 'tool_calls' : 'stop', message: { content: call ? x.says || null : x, ...(call ? { tool_calls: [{ id: 'k' + seen.length, type: 'function', function: { name: x.tool, arguments: JSON.stringify(x.input) } }] } : {}) } }], usage: { prompt_tokens: 1e5, completion_tokens: 10 } }));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + server.address().port;
  fs.writeFileSync(process.env.QA_SOURCES_FILE, JSON.stringify({ api: { baseUrl: base } }));
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const local = (more = {}) => llm.update({ provider: 'openai-compatible', model: 'small', baseUrl: base + '/v1', ...more });
beforeEach(() => { seen = []; local(); });

const READ = { tool: 'mcp__qa__general_call_endpoint', input: { name: 'get_orders' } };
const report = (step) => `STATUS: SUKCES\n--- TREŚĆ ---\nWYNIK: the list of orders was read.\nZLECENIE:\n- [ZROBIONO] read the orders\nKROKI:\n1. ${step}\nSTAN KOŃCOWY: nothing was changed\n--- KONIEC TREŚCI ---`;
async function finished(agent = 'qamcp') {
  const meta = startRun(agent, 'Read the orders of the shop', '', {});
  for (let i = 0; i < 400 && ['running', 'queued'].includes(meta.status); i++) await new Promise((ok) => setTimeout(ok, 50));
  const r = runs.get(meta.id);
  return { meta, said: r.events.filter((e) => e.type === 'status').map((e) => e.text).join('\n') };
}
const text = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));

test('own key or local model: the agent is asked for the missing report, in the same conversation', async () => {
  script = [READ, 'I have read the orders and all is well.', report('The order 41 has the total 12 [c1].')];
  const { meta, said } = await finished();
  assert.equal(meta.status, 'done', meta.error);
  assert.equal(meta.reportStatus, 'SUKCES');
  assert.match(meta.report, /order 41 has the total 12/);
  assert.match(said, /no report in the agreed form/);
  assert.deepEqual((meta.audit || {}).issues, [], 'the report is checked like any other');
  // The question goes on with the conversation: the task, the call, its answer and the first text are all there.
  const roles = seen[2].messages.map((m) => m.role);
  assert.deepEqual(roles, ['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
  assert.match(text(seen[2].messages[3]), /"id": 41/);
  assert.match(text(seen[2].messages[5]), /--- TREŚĆ ---[\s\S]*never as passed/);
  assert.equal(meta.usage.input, 3e5, 'the tokens of both turns count');
});

test('a run without a report has failed, and what the agent wrote stays', async () => {
  script = [READ, 'All is well.', 'As I said, all is well.'];
  const { meta } = await finished();
  assert.equal(seen.length, 3, 'asked once, not again and again');
  assert.equal(meta.status, 'failed');
  assert.match(meta.error, /no report in the agreed form, so this run has no result/);
  assert.equal(meta.report, null);
  assert.equal(meta.finalText, 'All is well.');
});

test('own key or local model: a report that says more than the calls show is sent back once, and calls are numbered on', async () => {
  script = [READ, report('The order 41 has the total 99 [c1].'), READ, report('The order 41 has the total 12 [c2].')];
  const { meta, said } = await finished();
  assert.match(said, /Asking the agent to correct the report/);
  assert.match(meta.reportBefore, /total 99/);
  assert.match(meta.report, /total 12 \[c2\]/);
  assert.equal(meta.audit.corrected, true);
  assert.deepEqual(meta.audit.issues, [], 'c2 is the call of the second turn');
});

test('own key or local model: a run that ended because its token budget was used up says so', async () => {
  local({ budget: { runTokens: 90000 } }); // one turn of this server is 100,000 tokens
  try {
    script = [READ, READ];
    const { meta, said } = await finished();
    assert.equal(meta.status, 'failed'); assert.match(said, /asking the agent for its final answer/);
    assert.match(meta.error, /the token budget of this run was used up \(90,000 tokens\)/);
  } finally { local({ budget: { runTokens: 2000000 } }); }
});

/** Every call has its answer right after it, and no message of the user follows such an answer: a model refuses the conversation otherwise. */
const whole = (messages) => messages.every((m, i) => (!m.tool_calls || m.tool_calls.every((c, n) => (messages[i + 1 + n] || {}).tool_call_id === c.id)) && !(m.role === 'user' && messages[i - 1].role === 'tool'));

test('own key or local model at the limit of time: asked for its report only, it cannot use the whole time once more', async () => {
  // A run of 20 minutes on a clock of its own; every answer takes 3 of them. A weak model goes on testing whatever it is told.
  const clock = Date.now, turn = 3 * 60000; let ahead = 0; Date.now = () => clock() + ahead; process.env.QA_RUN_LIMIT_MIN = '20';
  try {
    for (const says of ['I will call the list once more.', '']) { // what comes with its last call: some words, or nothing at all
      let lasts = 0; ahead = 0; seen = [];
      script = (last) => { ahead += turn; return /No tool runs any more\. .* It starts with the line "STATUS: "/.test(last) && ++lasts === 2 ? report('The order 41 has the total 12 [c1].') : { ...READ, says }; };
      const { meta, said } = await finished();
      assert.equal(meta.status, 'done', meta.error); assert.equal(meta.reportStatus, 'SUKCES'); assert.match(meta.report, /order 41 has the total 12/);
      assert.match(meta.endedEarly, /the time limit of 20 min/); assert.equal(said.match(/Finished early, near a limit/g).length, 1);
      assert.match(said, says ? /no report in the agreed form\. Asking/ : /Time limit of 20 min reached\. Asking the agent for its report/);
      assert.equal(seen.length, 8, 'six turns of the run, and two for the report'); assert.equal(ahead, 24 * 60000);
      assert.ok(seen.every((x) => whole(x.messages)));
    }
    // It stopped too soon and goes on for the rest of the time: the report says that it was cut short.
    ahead = 0; seen = []; let first = true;
    script = (last) => { ahead += turn; if (first) { first = false; return 'I have looked at the order.'; } return /No tool runs any more/.test(last) ? report('The order 41 has the total 12 [c1].') : READ; };
    const late = await finished();
    assert.equal(late.meta.status, 'done', late.meta.error); assert.match(late.meta.endedEarly, /the time limit of 20 min/); assert.ok(ahead <= 20 * 60000);
    // A report that says more than the calls show: it is sent back, but not for the whole time once more. What the agent does not correct stays.
    ahead = 0; seen = []; let wrote = 0;
    script = (last) => { ahead += turn; return /No tool runs any more/.test(last) && !wrote++ ? report('The order 41 has the total 99 [c1].') : READ; };
    const wrong = await finished();
    assert.match(wrong.said, /Asking the agent to correct the report/); assert.equal(wrong.meta.status, 'done', wrong.meta.error);
    assert.match(wrong.meta.report, /total 99/); assert.ok(wrong.meta.audit.issues.length); assert.equal(ahead, 24 * 60000);
    // Still no report: the run has failed, and it says at which limit.
    ahead = 0; script = () => { ahead += turn; return READ; };
    const { meta } = await finished();
    assert.equal(meta.status, 'failed'); assert.match(meta.error, /^Stopped after 20 min \(time limit, QA_RUN_LIMIT_MIN\)$/); assert.ok(!meta.endedEarly);
  } finally { Date.now = clock; delete process.env.QA_RUN_LIMIT_MIN; }
});

test('own key or local model: a turn that the limit of time cuts off does not take the run with it', async () => {
  process.env.QA_RUN_LIMIT_MIN = '0.03';
  try {
    script = [READ, 'silence', report('The order 41 has the total 12 [c1].')];
    const { meta, said } = await finished();
    assert.equal(meta.status, 'done', meta.error); assert.match(meta.report, /order 41 has the total 12/); assert.ok(meta.endedEarly);
    assert.match(said, /Time limit of 0 min reached\. Asking the agent for its report/); assert.match(text(seen[2].messages.at(-1)), /^THE TIME OF THIS RUN IS UP/); assert.ok(whole(seen[2].messages));
  } finally { delete process.env.QA_RUN_LIMIT_MIN; }
});

test('own key or local model at the limit of steps: what it found until then is reported', async () => {
  script = (last) => (/THE TIME OF THIS RUN IS UP/.test(last) ? report('The order 41 has the total 12 [c1].') : READ);
  const { meta, said } = await finished();
  assert.equal(seen.length, 13); assert.equal(meta.status, 'done', meta.error); assert.match(meta.report, /order 41 has the total 12/);
  assert.match(said, /Step limit reached\. Asking the agent for its report/); assert.match(meta.endedEarly, /the step limit of a run/);
});

test('an interrupted run says why and needs no report', async () => {
  script = ['STATUS: PRZERWANO\nThe environment does not answer.'];
  const { meta } = await finished();
  assert.equal(seen.length, 1);
  assert.equal(meta.status, 'done', meta.error);
  assert.match(meta.reportStatus, /PRZERWANO/);
});

test('Claude Code: the same session is asked for the missing report', async () => {
  llm.update({ provider: 'claude-cli' });
  const cli = path.join(dir, 'cli.js'), log = path.join(dir, 'cli.log');
  fs.writeFileSync(cli, `const a = process.argv.slice(2); let p = ''; process.stdin.on('data', (c) => { p += c; }).on('end', () => {
    const again = a.includes('--resume'); require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ again, session: again && a[a.indexOf('--resume') + 1], p }) + '\\n');
    const text = again ? ${JSON.stringify(report('Read the orders.'))} : 'All is well.';
    console.log(JSON.stringify({ type: 'result', session_id: 's-7', result: text, total_cost_usd: 0.5, num_turns: 1, usage: { input_tokens: 10, output_tokens: 10 } })); });`);
  process.env.QA_CLAUDE_CMD = cli;
  try {
    const { meta } = await finished();
    const asked = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(meta.status, 'done', meta.error);
    assert.equal(meta.reportStatus, 'SUKCES');
    assert.equal(asked[1].session, 's-7');
    assert.match(asked[1].p, /NO REPORT IN THE REQUIRED FORM/);
    assert.ok(meta.costUsd >= 1, 'the cost of both turns counts');
  } finally { delete process.env.QA_CLAUDE_CMD; }
});
