// A run that reaches its time limit, through the real server: the process of the agent is stopped, its session is asked
// once for the report, and only a run that gives none has failed. No AI: a small script stands in for the claude CLI.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');
// The first turn starts, says what it found and never ends; a resumed one answers. The task tells which session it is.
const AGENT = `
const fs = require('fs'), path = require('path');
const argv = process.argv.slice(2), out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let prompt = ''; process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', () => {
  const at = argv.indexOf('--resume'), session = at >= 0 ? argv[at + 1] : /LIMIT-2/.test(prompt) ? 'mute' : 'talks';
  fs.appendFileSync(path.join(__dirname, 'prompts.jsonl'), JSON.stringify({ session, resumed: at >= 0, prompt }) + '\\n');
  out({ type: 'system', subtype: 'init', session_id: session });
  if (at < 0) {
    out({ type: 'assistant', session_id: session, message: { id: 'm1', usage: { input_tokens: 100, output_tokens: 7 }, content: [{ type: 'text', text: 'Found so far: the lock lasts 15 and 30 minutes.' }] } });
    return setInterval(() => {}, 1000);
  }
  const text = session === 'mute' ? 'Sorry, I was not finished.' : 'STATUS: STATIC OK\\n--- TREŚĆ ---\\nLIMIT-1 static review\\nRepo/mode: no repository connected\\n## Findings\\n1. [Consistency] [Major] The lock lasts 15 minutes in the description and 30 minutes in the criteria.\\n## Open questions\\n- Not checked: the length of the name.\\n## Verdict\\nSTATUS: NEEDS REWORK\\n--- KONIEC TREŚCI ---';
  out({ type: 'assistant', session_id: session, message: { content: [{ type: 'text', text }] } });
  out({ type: 'result', session_id: session, result: text, total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 20, output_tokens: 5 } });
});`;
let proc, base, dir;
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const call = async (method, p, body) => { const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, data: await res.json() }; };
async function finished(id) {
  for (let i = 0; i < 150; i++) { const r = (await call('GET', '/api/runs/' + id)).data; if (r.meta.status !== 'running') return r; await new Promise((f) => setTimeout(f, 200)); }
  throw new Error('run did not finish');
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-limit-'));
  fs.mkdirSync(path.join(dir, 'runs'));
  fs.writeFileSync(path.join(dir, 'agent.js'), AGENT);
  fs.writeFileSync(path.join(dir, 'bugs.json'), '[]');
  fs.writeFileSync(path.join(dir, 'jira-sync.json'), JSON.stringify({ lastTry: Date.now(), lastOk: Date.now(), lastComments: Date.now(), added: 0, found: 0, error: '' }));
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  proc = spawn(process.execPath, ['server.js'], { cwd: APP, env: { ...process.env, PORT: String(port), QA_DATA_DIR: dir, QA_SOURCES_FILE: '', QA_API_KEY: 'k', JIRA_SYNC_MINUTES: '999999',
    QA_CLAUDE_CMD: path.join(dir, 'agent.js'), QA_RUN_LIMIT_MIN: '0.04', QA_VERIFIER: '0', QA_OSV: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    proc.stdout.on('data', (c) => { if (String(c).includes('Agent UI:')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (code) => reject(new Error('server exited early: ' + code)));
  });
});
after(() => { if (proc) proc.kill(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* temp */ } });

test('the time limit: what the agent found is reported, and the run says that it ended early', async () => {
  const ids = [];
  for (const ticket of ['LIMIT-1: the account locks after 5 failed sign-ins', 'LIMIT-2: the account locks after 5 failed sign-ins']) { const r = await call('POST', '/api/runs', { agent: 'static', ticket }); assert.equal(r.status, 201, JSON.stringify(r.data)); ids.push(r.data.id); }
  const [kept, lost] = [await finished(ids[0]), await finished(ids[1])];
  assert.equal(kept.meta.status, 'done', kept.meta.error); assert.match(kept.meta.report, /15 minutes in the description and 30 minutes/); assert.match(kept.meta.reportStatus, /STATIC OK/);
  assert.match(kept.meta.endedEarly, /the time limit of \d+ min/); assert.equal(kept.meta.costUnknown, true, 'the price of the stopped part is not known');
  assert.ok(kept.meta.usage.input >= 120, 'the tokens of both parts count: ' + JSON.stringify(kept.meta.usage));
  assert.ok(kept.events.some((e) => /Time limit of \d+ min reached\. Asking the agent for its report/.test(e.text)) && kept.events.some((e) => /Finished early, near a limit/.test(e.text)));
  const asked = fs.readFileSync(path.join(dir, 'prompts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.resumed);
  assert.match(asked.find((x) => x.session === 'talks').prompt, /^THE TIME OF THIS RUN IS UP\. Do not go on with the work/);
  assert.equal(asked.filter((x) => x.session === 'mute').length, 1, 'asked once, not again and again');
  assert.equal(lost.meta.status, 'failed'); assert.match(lost.meta.error, /^Stopped after \d+ min \(time limit, QA_RUN_LIMIT_MIN\)$/); assert.ok(!lost.meta.endedEarly);
});
