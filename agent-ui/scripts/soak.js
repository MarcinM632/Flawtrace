#!/usr/bin/env node
// A long run without a person: many Full tests one after another in the mode "Without you", while the app is killed
// again and again (kill -9), the tracker sometimes fails or answers too late, and the model sometimes breaks. No tokens:
// a stand-in for the model makes real calls to a small application with three known defects.
//
//   node scripts/soak.js [--tests 40] [--kill 6] [--keep]     --kill: seconds between two kills on average, 0 = never
//
// It ends with an error when: a test never ends, a defect is filed twice or not at all, or a record stays on the
// application that Test data does not list (one is made while the app is killed: nobody knows its id).
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const APP = path.resolve(__dirname, '..');
const opt = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : Number(process.argv[i + 1]); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = /** @type {any} */ (s.address()).port; s.close(() => r(p)); }); });
const KINDS = [['an empty name is accepted', { name: '' }], ['a negative price is accepted', { price: -5 }], ['an unknown status is accepted', { status: 'flying' }]];

/* ---- the stand-in for the model: node scripts/soak.js --model ... ---- */
async function model() {
  let prompt = ''; for await (const c of process.stdin) prompt += c;
  const argv = process.argv.slice(3), out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  await sleep(150 + Math.random() * 700);
  if (argv.includes('--system-prompt-file') && argv.includes('json')) { out({ type: 'result', is_error: false, result: JSON.stringify({ checked: 3, findings: [] }), total_cost_usd: 0.002, num_turns: 1 }); return; }
  if (Math.random() < 0.05) { process.stderr.write('overloaded\n'); process.exit(1); }
  const api = /through the qa MCP server/.test(prompt) || argv.includes('--resume') && /execution/.test(argv.join(' '));
  const kept = /soak-(?:design|execution)-(\d+)/.exec(argv.join(' ')); // a correction turn goes on with its session
  const n = Number((kept || /SOAK-(\d+)/.exec(prompt) || [])[1] || 0);
  let text = `## 1. The rules of a pet [EP]\n- add a pet with a wrong value => 400 (src: SOAK-${n})\n## Summary\n| 1 | EP | 1 |`;
  let status = 'PROJEKT OK';
  if (api) {
    const [what, wrong] = KINDS[n % KINDS.length];
    const body = { name: `autotest-x-api${String(n).padStart(3, '0')}`, price: 5, status: 'available', ...wrong };
    const url = process.env.SOAK_APP + '/pet';
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    fs.appendFileSync(path.join(process.env.WORK_DIR, 'calls.jsonl'), JSON.stringify({ ref: 'c1', tool: 'general_call_endpoint', endpoint: 'add_pet', args: { body }, response: { status: r.status, url: '/pet', body: await r.json() } }) + '\n');
    await sleep(Math.random() * 600);
    status = 'BŁĄD';
    text = `WYNIK: 1 of 1 checks failed.\nZLECENIE:\n- [ZROBIONO] the rules of a pet\nKROKI:\n1. Added a pet with a wrong value (status 200) [c1].\nBŁĘDY:\n### High: ${what}\nKROK: 1\nENDPOINT: \`add_pet\`\nOCZEKIWANO: 400 for the wrong value\nOTRZYMANO: 200 [c1]\nRODZAJ: PRODUKT\nBRAMKA: the rule is in the ticket.\nSTAN KOŃCOWY: one pet left.`;
  }
  const kind = api ? 'execution' : 'design';
  out({ type: 'system', subtype: 'init', session_id: `soak-${kind}-${n}` });
  out({ type: 'result', subtype: 'success', is_error: false, session_id: `soak-${kind}-${n}`, result: `STATUS: ${status}\n--- TREŚĆ ---\n${text}\n--- KONIEC TREŚCI ---`, total_cost_usd: 0.01, num_turns: 2 });
}

/* ---- the application under test and the tracker ---- */
const read = async (q) => { let s = ''; for await (const c of q) s += c; try { return s ? JSON.parse(s) : {}; } catch (_) { return {}; } };
const listen = (h) => new Promise((r) => { const s = http.createServer((q, w) => { Promise.resolve(h(q, w)).catch(() => { try { w.destroy(); } catch (_) { /* gone */ } }); }); s.listen(0, '127.0.0.1', () => r({ s, url: `http://127.0.0.1:${/** @type {any} */ (s.address()).port}` })); });

async function main() {
  const tests = opt('tests', 40), kill = opt('kill', 6), log = (m) => console.log(new Date().toISOString().slice(11, 19), m);
  const pets = new Map(); let seq = 0, made = 0;
  const pet = await listen(async (q, w) => {
    const send = (c, b) => { w.writeHead(c, { 'content-type': 'application/json' }); w.end(JSON.stringify(b)); };
    const id = (/^\/pet\/(\d+)$/.exec(q.url) || [])[1];
    if (q.method === 'POST' && q.url === '/pet') { const b = await read(q), n = ++seq; made++; pets.set(String(n), { ...b, id: n }); await sleep(Math.random() * 300); return send(200, { ...b, id: n }); } // made first, answered later
    if (id && q.method === 'GET') return pets.has(id) ? send(200, pets.get(id)) : send(404, {});
    if (id && q.method === 'DELETE') return send(pets.delete(id) ? 200 : 404, {});
    return send(200, {});
  });
  const issues = []; const jiraFaults = { refused: 0, lost: 0 };
  const jira = await listen(async (q, w) => {
    const send = (c, b) => { w.writeHead(c, { 'content-type': 'application/json' }); w.end(JSON.stringify(b)); };
    if (q.method === 'POST' && q.url === '/rest/api/2/issue') {
      if (Math.random() < 0.3) { jiraFaults.refused++; return send(503, { message: 'busy' }); }
      const b = await read(q); issues.push({ key: `SOAK-${1000 + issues.length}`, fields: b.fields });
      if (Math.random() < 0.4) { jiraFaults.lost++; q.socket.destroy(); return undefined; } // made, but the answer never arrives
      return send(201, { key: issues[issues.length - 1].key });
    }
    if (/\/search/.test(q.url)) { const label = (/labels = "([^"]+)"/.exec(decodeURIComponent(q.url).replace(/\+/g, ' ')) || [])[1]; return send(200, { issues: issues.filter((i) => label && i.fields.labels.includes(label)).map((i) => ({ key: i.key, fields: { summary: i.fields.summary, status: { name: 'Open' } } })), isLast: true }); }
    return send(200, {});
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-soak-')), port = await freePort(), base = 'http://127.0.0.1:' + port;
  fs.mkdirSync(path.join(dir, 'knowledge')); fs.mkdirSync(path.join(dir, 'runs')); fs.writeFileSync(path.join(dir, 'bugs.json'), '[]');
  fs.writeFileSync(path.join(dir, 'jira-sync.json'), JSON.stringify({ lastTry: Date.now(), lastOk: Date.now(), lastComments: Date.now() }));
  fs.writeFileSync(path.join(dir, 'autopilot.json'), JSON.stringify({ mode: 'on', fileTo: 'jira' }));
  fs.writeFileSync(path.join(dir, 'sources.json'), JSON.stringify({ knowledgeDir: path.join(dir, 'knowledge'), repos: [], jira: { url: jira.url, email: 'soak@example.com', token: 't', projects: 'SOAK' }, api: { baseUrl: pet.url, authHeader: 'Authorization', authValue: '', specs: [], readOnly: false } }));
  const model = path.join(dir, 'model.js');
  fs.writeFileSync(model, `#!/usr/bin/env node\nprocess.argv.splice(2, 0, '--model');\nrequire(${JSON.stringify(__filename)});\n`); fs.chmodSync(model, 0o755);
  const appLog = fs.openSync(path.join(dir, 'app.log'), 'a');
  let proc = null, kills = 0, stopping = false, peak = 0;
  const up = async () => {
    proc = spawn(process.execPath, ['server.js'], { cwd: APP, stdio: ['ignore', appLog, appLog], env: { ...process.env, PORT: String(port), QA_DATA_DIR: dir, QA_SOURCES_FILE: '', JIRA_SYNC_MINUTES: '999999', QA_CLAUDE_CMD: model, SOAK_APP: pet.url, QA_RETRY_S: '1,2,3,4,5', QA_TICK_MS: '300', QA_OSV: '0' } });
    for (let i = 0; i < 300; i++) { try { await fetch(base + '/api/fulltest'); return; } catch (_) { await sleep(100); } }
    throw new Error('the app did not start');
  };
  const call = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined, signal: AbortSignal.timeout(10000) }); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status }); return j; };
  const again = async (f) => { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (e.status || i > 200) throw e; await sleep(200); } } };
  const cases = async () => (await again(() => call('GET', '/api/fulltest'))).cases;
  const t0 = Date.now(), problems = [];
  try {
    await up();
    await again(() => call('POST', '/api/sources/specs/upload', { name: 'pets', text: JSON.stringify({ openapi: '3.0.0', info: { title: 'Pets' }, paths: { '/pet': { post: { operationId: 'addPet', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' }, price: { type: 'number' }, status: { type: 'string' } } } } } } } }, '/pet/{petId}': { parameters: [{ name: 'petId', in: 'path', required: true, schema: { type: 'integer' } }], get: { operationId: 'getPet' }, delete: { operationId: 'deletePet' } } } }) }));
    const killer = (async () => { while (kill && !stopping) { await sleep(kill * 1000 * (0.4 + Math.random() * 1.2)); if (stopping) return; proc.kill('SIGKILL'); kills++; await sleep(200); await up(); } })();
    const started = new Set();
    for (let n = 0; n < tests;) {
      const list = await cases();
      if (list.filter((c) => ['running', 'paused'].includes(c.status)).length >= 3) { await sleep(300); continue; }
      const ticket = `SOAK-${n}: the rules of a pet`;
      // The app may be killed between making the test and answering: the list says whether it is there.
      if (!list.some((c) => c.ticket === ticket)) { try { await call('POST', '/api/fulltest', { task: ticket, stages: { static: false, whitebox: false, design: true, api: true, ui: false } }); } catch (e) { if (e.status) throw e; continue; } }
      started.add(ticket); n++;
      try { peak = Math.max(peak, Number((/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${proc.pid}/status`, 'utf8')) || [])[1] || 0)); } catch (_) { /* not Linux, or just killed */ }
      if (n % 10 === 0) log(`${n} of ${tests} started, ${kills} kill(s), ${issues.length} issue(s)`);
    }
    const end = Date.now() + 120000; let list = await cases();
    while (Date.now() < end && list.some((c) => ['running', 'paused'].includes(c.status))) { await sleep(500); list = await cases(); }
    stopping = true; await killer.catch(() => {});
    const ended = Date.now() + 45000; // the last filings and the clean-up
    const views = [], listed = async () => (await again(() => call('GET', '/api/test-data'))).batches.flatMap((b) => b.records).filter((r) => r.unsure).length;
    let unsure = 0;
    for (;;) { const d = (await again(() => call('GET', '/api/defects'))).defects; unsure = await listed(); if ((pets.size <= unsure && !d.some((x) => x.filing)) || Date.now() > ended) break; await sleep(500); }
    list = await cases(); for (const c of list) views.push(await again(() => call('GET', '/api/fulltest/' + c.id)));
    const count = (f) => views.filter(f).length;
    if (list.length !== tests) problems.push(`${tests} tests were asked for, ${list.length} are there`);
    const stuck = views.filter((v) => ['running', 'paused'].includes(v.status)); if (stuck.length) problems.push(`${stuck.length} never ended: ${stuck.map((v) => `${v.ticket} ${v.status} ${(v.pause || {}).reason || JSON.stringify(Object.fromEntries(Object.entries(v.stages).map(([k, s]) => [k, s.status])))}`).slice(0, 3).join(' | ')}`);
    const quiet = views.filter((v) => v.status === 'done' && v.outcome === 'passed'); if (quiet.length) problems.push(`${quiet.length} look passed although the defect is there`);
    for (const [what] of KINDS) { const n = issues.filter((i) => i.fields.summary.toLowerCase().includes(what)).length; if (n !== 1) problems.push(`"${what}" was filed ${n} time(s)`); }
    if (pets.size > unsure) problems.push(`${pets.size} of ${made} records stayed on the application and ${unsure} are listed in Test data: ${[...pets.keys()].join(', ')}`);
    log(`${tests} tests in ${Math.round((Date.now() - t0) / 1000)} s, the app killed ${kills} time(s), tracker refused ${jiraFaults.refused} and lost ${jiraFaults.lost} answer(s)`);
    log(`ended without a person ${count((v) => v.status === 'done')} (defects ${count((v) => v.outcome === 'defects')}, incomplete ${count((v) => v.outcome === 'incomplete')}), wait for a person ${count((v) => v.status === 'waiting')}; issues ${issues.length}; records made ${made}, left ${pets.size} (listed as unsure ${unsure}); memory ${Math.round(peak / 1024)} MB`);
    for (const v of views.filter((x) => x.status === 'waiting').slice(0, 3)) log(`waits: ${v.ticket}: ${v.confirm.items.map((i) => i.because || i.title).join('; ') || JSON.stringify(v.gaps)}`);
  } finally { stopping = true; if (proc) proc.kill('SIGKILL'); pet.s.closeAllConnections(); pet.s.close(); jira.s.closeAllConnections(); jira.s.close(); if (process.argv.includes('--keep') || problems.length) console.log('Kept: ' + dir); else { await sleep(300); fs.rmSync(dir, { recursive: true, force: true }); } }
  for (const p of problems) console.log('PROBLEM: ' + p);
  if (problems.length) process.exitCode = 1; else console.log('OK');
}

(process.argv[2] === '--model' ? model() : main()).catch((e) => { console.error(e.stack || e); process.exitCode = 1; });
