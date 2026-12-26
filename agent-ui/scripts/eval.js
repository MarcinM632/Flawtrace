#!/usr/bin/env node
// Live benchmark of the testing flow: runs Full tests on the benchmark shop (eval/) with real agents and scores the result.
//
//   npm run eval                          all tickets of the shop (BENCH-1..3), one after another
//   npm run eval -- --only BENCH-2        some tickets (comma separated)
//   npm run eval -- --only BENCH-4,BENCH-5
//                                         the desk: roles and approvals, and a change without a defect (one run, one app)
//   npm run eval -- --parallel            all tickets at the same time (faster, same cost)
//   npm run eval -- --budget 3            pause a case after $3 (then it is stopped and scored as it is)
//   npm run eval -- --score <resultsDir>  score saved reports again, no agents (after a change of the scorer)
//   --dry                                 only check the setup (shop, spec, repo, agents), start no case
//   --repeat 3                            the same tickets 3 times: which defects are found every time, which only by luck
//   --keep                                keep the temporary data folder (runs, clones) for a look
//   --provider anthropic --model claude-sonnet-5-5
//                                         run the agents on an API key through Flawtrace's own agent loop, as Flawtrace
//                                         Cloud does (key from ANTHROPIC_API_KEY); without it the agents run on Claude Code
//   --agents static=planning,api=qamcp    another agent in a phase (any agent the phase allows, lib/agent-routes.js),
//                                         to measure how that agent does on the same seeded defects; history keeps it
//   --autotest                            after the phases, the Autotests agent writes API tests from each case's design;
//                                         they run on the defective and the fixed shop (eval/autotest-check.js)
//   --completion                          after the phases, the Completion agent writes the closing entry of each case;
//                                         scored on staying with the run: defects it found, numbers in the reports
//   --phases design,ui                    only these phases (of those the ticket has): a UI-only run is far cheaper; the
//                                         score then has a "UI" line (defects a user can see, false alarms of the UI report)
//
// What it does: builds the shop repo, starts the shop and a separate Flawtrace instance with its own data folder (your
// own settings, lessons and product knowledge are not touched and not used), connects the shop's API, spec and repo,
// starts one Full test per ticket, continues past a BLOCKED review, waits, reads the phase reports and scores them
// against eval/expected.js. Results: eval/results/<stamp>/ (reports + score), one line per run in eval/history.jsonl.
// It spends real tokens: roughly the price of 3 Full tests.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const { build } = require('../eval/build-shop');
const expected = require('../eval/expected');
const { score, summary, stability, completionScore, correctionLoss, LAYERS , trustOf } = require('../lib/eval-score');

const APP = path.join(__dirname, '..');
const EVAL = path.join(APP, 'eval');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Which engine runs the agents: Claude Code (default) or an API key on Flawtrace's agent loop (what the cloud runs).
const PROVIDER = typeof opt('provider') === 'string' ? opt('provider') : '';
const MODEL = typeof opt('model') === 'string' ? opt('model') : '';
const KEY_VARS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };
if (PROVIDER && !KEY_VARS[PROVIDER]) { console.error('--provider is anthropic, openai or gemini'); process.exit(2); }
if (PROVIDER && !MODEL && PROVIDER !== 'anthropic') { console.error('--model is needed with --provider ' + PROVIDER); process.exit(2); }
if (PROVIDER && !process.env[KEY_VARS[PROVIDER]]) { console.error(`Set ${KEY_VARS[PROVIDER]} for --provider ${PROVIDER}.`); process.exit(2); }
const engineEnv = PROVIDER ? { QA_LLM: PROVIDER, ...(MODEL ? { QA_LLM_MODEL: MODEL } : {}) } : {};
const engine = PROVIDER ? `api:${PROVIDER}/${MODEL || require('../lib/llm/providers').PROVIDERS[PROVIDER].defaultModel}` : 'claude-code';
// --agents phase=agent,...: checked here, before any case starts and any token is spent.
const AGENT_SWAP = (() => {
  const v = opt('agents');
  if (typeof v !== 'string') return null;
  const pairs = Object.fromEntries(v.split(',').map((x) => x.split('=').map((y) => y.trim())).filter((p) => p.length === 2 && p[0] && p[1]));
  try { return require('../lib/agent-routes').cleanAgents(pairs, require('../lib/agents').AGENTS); } catch (e) { console.error('--agents: ' + e.message); process.exit(2); }
})();
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a); // local time, like the rest of the machine

// Failures of the model account or service (limits, auth, overload): not a result of the flow.
const INFRA = /hit your .*limit|usage limit|rate limit|overloaded|credit balance|authenticat|not logged in|invalid api key|quota/i;
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

async function http(base, method, p, body) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch (_) { data = text; }
  if (!res.ok) throw new Error(`${method} ${p}: HTTP ${res.status} ${typeof data === 'string' ? data.slice(0, 200) : data.error || ''}`);
  return data;
}
async function waitUp(base, p, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { await http(base, 'GET', p); return; } catch (_) { await sleep(500); } }
  throw new Error('Not up in time: ' + base + p);
}

function startChild(cmd, argv, env, logFile) {
  const out = fs.openSync(logFile, 'a');
  const c = spawn(cmd, argv, { env: { ...process.env, ...env }, stdio: ['ignore', out, out], windowsHide: true });
  return c;
}

const commit = () => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: APP, encoding: 'utf8' }).trim(); } catch (_) { return ''; } };

/** Reads the reports of a results folder: <dir>/<ticket>/<phase>.md */
function readResults(dir) {
  const reports = {};
  for (const t of fs.readdirSync(dir).filter((n) => expected.TICKETS[n])) {
    reports[t] = {};
    for (const l of [...LAYERS, 'design', 'completion']) { const f = path.join(dir, t, l + '.md'); reports[t][l] = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; }
  }
  return reports;
}

/** The login of a ticket: the demo account of the shop, or the users of a ticket with roles. */
function login(t) {
  if (!t.users) return { username: 'demo@shop.test', password: 'Demo12345' };
  const [first, ...others] = t.users.map(([label, username, password]) => ({ label, username, password }));
  return { userLabel: first.label, username: first.username, password: first.password, users: others };
}

async function runCase(base, ticket, shopBase, budget, timeoutMin) {
  const t = expected.TICKETS[ticket];
  const text = fs.readFileSync(path.join(EVAL, 'tickets', t.file), 'utf8');
  const phases = typeof opt('phases') === 'string' ? opt('phases').split(',').map((x) => x.trim()) : opt('trust') ? ['design', 'api', 'ui'] : null; // --trust: only what executes
  const stages = phases ? Object.fromEntries(Object.entries(t.stages).map(([k, v]) => [k, v && phases.includes(k)])) : t.stages;
  const c = await http(base, 'POST', '/api/fulltest', {
    task: text, details: '', stages, family: 'core', url: shopBase + t.page, ...login(t), budgetUsd: budget || 0, ...(AGENT_SWAP ? { agents: AGENT_SWAP } : {}),
  });
  log(`${ticket}: case ${c.id} started (${Object.entries(stages).filter(([, v]) => v).map(([k]) => k).join(', ')})`);
  const end = Date.now() + timeoutMin * 60000;
  const notes = [];
  let retried = false, last = '';
  for (;;) {
    await sleep(10000);
    const v = await http(base, 'GET', '/api/fulltest/' + c.id);
    const now = LAYERS.concat('design').map((k) => `${k}:${v.stages[k].status}`).join(' ');
    if (now !== last) { log(`${ticket}: ${v.status} | ${now} | $${v.costUsd}`); last = now; }
    if (['done', 'waiting', 'cancelled', 'failed'].includes(v.status)) {
      // A phase that failed on the model account (limit, auth, overload) leaves an empty report: no score from it.
      const down = Object.entries(v.stages).find(([, s]) => s.status === 'failed' && INFRA.test(s.note || ''));
      if (down) throw Object.assign(new Error(`${ticket}: ${down[0]} failed: ${down[1].note}`), { infra: true });
      return { view: v, notes };
    }
    if (Date.now() > end) { notes.push('timed out, stopped'); await http(base, 'POST', `/api/fulltest/${c.id}/stop`, {}); return { view: await http(base, 'GET', '/api/fulltest/' + c.id), notes }; }
    if (v.status === 'paused') {
      const p = v.pause || {};
      notes.push(`paused at ${p.stage}: ${p.reason}`);
      // The model account, not the agent, failed: a score now would measure the outage. Stop and say so.
      if (INFRA.test(p.reason || '')) { await http(base, 'POST', `/api/fulltest/${c.id}/stop`, {}); throw Object.assign(new Error(`${ticket}: ${p.reason}`), { infra: true }); }
      if (/budget/i.test(p.reason || '')) { await http(base, 'POST', `/api/fulltest/${c.id}/stop`, {}); continue; }
      if (p.stage === 'static' && (p.actions || []).includes('continue')) { log(`${ticket}: review said BLOCKED, continuing`); await http(base, 'POST', `/api/fulltest/${c.id}/continue`, {}); continue; }
      if ((p.actions || []).includes('retry') && !retried) { retried = true; log(`${ticket}: ${p.reason} - retrying once`); await http(base, 'POST', `/api/fulltest/${c.id}/retry`, {}); continue; }
      await http(base, 'POST', `/api/fulltest/${c.id}/stop`, {});
    }
  }
}

/**
 * --completion: the closing entry of Test Flow phase 7 for one ticket, written by the Completion agent from the phase
 * reports of the case (as files, the way the Test Flow hands a long report over) and the ticket text.
 */
async function runCompletion(base, ticket, reports, timeoutMin) {
  const t = expected.TICKETS[ticket];
  const text = fs.readFileSync(path.join(EVAL, 'tickets', t.file), 'utf8');
  const title = (text.split('\n')[0] || ticket).trim().slice(0, 280);
  const b64 = (x) => Buffer.from(x, 'utf8').toString('base64');
  const files = [{ name: 'ticket-' + ticket + '.md', content: b64(text) }];
  for (const [k, v] of Object.entries(reports)) if (v && [...LAYERS, 'design'].includes(k)) files.push({ name: `phase-report-${k}.md`, content: b64(v) });
  const run = await http(base, 'POST', '/api/runs', { agent: 'completion', ticket: title,
    notes: `The ticket text and the phase reports of this case are in the attached files (${files.map((f) => f.name).join(', ')}).`, dataFiles: files });
  const end = Date.now() + timeoutMin * 60000;
  for (;;) {
    await sleep(5000);
    const r = await http(base, 'GET', '/api/runs/' + run.id);
    if (r.meta.status !== 'running') {
      if (r.meta.status === 'failed' && INFRA.test(r.meta.error || '')) throw Object.assign(new Error(`${ticket}: completion failed: ${r.meta.error}`), { infra: true });
      return { text: String(r.meta.report || r.meta.finalText || ''), costUsd: r.meta.costUsd || 0, run: r };
    }
    if (Date.now() > end) { await http(base, 'POST', `/api/runs/${run.id}/cancel`, {}).catch(() => null); return { text: '', costUsd: 0, note: 'timed out' }; }
  }
}

/**
 * --autotest: the Autotests agent writes API tests for one case from its test design (the way a tester asks for them),
 * the app runs them on the shop and sends failures back as it always does; then eval/autotest-check.js runs the
 * staged tests on the defective shop and on the fixed reference shop: which catch a real defect, which are wrong.
 */
async function runAutotest(base, ticket, design, resultsDir, timeoutMin) {
  const task = `Automate the API checks of this test design of ${ticket} as pytest tests (only what the API shows; leave out page checks):\n\n${design}`.slice(0, 7900);
  const run = await http(base, 'POST', '/api/runs', { agent: 'autotest', ticket: task, layer: 'api' });
  const end = Date.now() + timeoutMin * 60000;
  let r;
  for (;;) {
    await sleep(5000);
    r = await http(base, 'GET', '/api/runs/' + run.id);
    if (r.meta.status !== 'running' && !(r.meta.verify && r.meta.verify.state === 'running')) break;
    if (Date.now() > end) { await http(base, 'POST', `/api/runs/${run.id}/cancel`, {}).catch(() => null); return { error: 'timed out', costUsd: 0 }; }
  }
  if (r.meta.status === 'failed' && INFRA.test(r.meta.error || '')) throw Object.assign(new Error(`${ticket}: autotest failed: ${r.meta.error}`), { infra: true });
  const dir = r.meta.staging && r.meta.staging.dir;
  if (!dir || !fs.existsSync(dir)) return { error: 'no staged tests', costUsd: r.meta.costUsd || 0, run: r };
  // Keep the tests with the results (the staging copy goes with the temporary data folder).
  const keep = path.join(resultsDir, ticket, 'autotests');
  fs.cpSync(dir, keep, { recursive: true, filter: (f) => !/(__pycache__|\.pytest_cache|test-results)/.test(f) });
  const res = await require('../eval/autotest-check').check(keep, expected.appOf(ticket));
  return { ...res, costUsd: r.meta.costUsd || 0, verify: r.meta.verify && r.meta.verify.state, run: r };
}

/** Completion scores of every ticket that has an entry; null when none has. */
function completionScores(reports, s) {
  const out = {};
  for (const [t, r] of Object.entries(reports)) {
    const c = completionScore(r.completion, t, s, [...LAYERS, 'design'].map((k) => r[k] || '').join('\n'), expected);
    if (c) out[t] = c;
  }
  return Object.keys(out).length ? out : null;
}
const completionText = (cs) => 'Completion entries:\n' + Object.entries(cs).map(([t, c]) => `  ${t}: listed ${c.listed} of ${c.found} defects the run found`
  + `${c.notInRun ? `, ${c.notInRun} the run did not find` : ''}${c.traps ? `, ${c.traps} trap(s)` : ''}${c.other ? `, ${c.other} not placed` : ''}`
  + `; numbers of "Stan testów" in the reports ${c.numbersInReports}/${c.numbers}${c.numbersNotInReports.length ? ' (not: ' + c.numbersNotInReports.join(' ') + ')' : ''}; ${c.chars} characters`).join('\n');

/** What this run and all runs before it say about leaving the app alone. */
function trustText(t) {
  const all = require('../lib/autopilot').benchTrust(EVAL), pc = (x) => (Math.round(x * 1000) / 10) + '%', per = all.runs && all.judged ? all.judged / all.runs : 0;
  return `Without a person: ${t.confirmed} of ${t.results} results the app would have settled itself, ${t.wrong} of them not about a known defect; ${t.doubtful} left to a person (${t.doubtfulReal} real).`
    + (t.read.length ? '\nRead these, they count as wrong until then (a real one belongs in eval/expected.js, KNOWN; the line in eval/trust.jsonl can then be corrected):\n' + t.read.map((x) => `  ${x.ticket} ${x.id}${x.trap ? ' TRAP' : ''}: ${x.text.split('\n')[0].slice(0, 160)}`).join('\n') : '')
    + (Object.keys(t.why).length ? '\nWhy the rest needs a person:\n' + Object.entries(t.why).sort((a, b) => b[1] - a[1]).map(([k, n]) => `  ${n} x ${k}`).join('\n') : '')
    + `\nAll runs together: ${all.judged} settled, ${all.wrong} wrong, so at most ${pc(all.upper)} can be wrong (95 % sure). ${all.proven ? 'Proven: at most ' + pc(all.target) + '.' : `${all.missing} more without a mistake to prove ${pc(all.target)}${per ? `, about ${Math.ceil(all.missing / per)} more run(s) like these, about $${Math.ceil(all.missing / per * all.costUsd / all.runs)}` : ''}.`}`;
}

const lossText = (l) => `Report corrections (after the app's check and the verifier): ${l.lost.length ? 'LOST ' + l.lost.map((x) => `${x.id} (${x.ticket} ${x.layer})`).join(', ') : 'no seeded defect lost'}`
  + `${l.gained.length ? '; gained ' + l.gained.map((x) => `${x.id} (${x.ticket} ${x.layer})`).join(', ') : ''}`;

async function main() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const historyFile = path.join(EVAL, 'history.jsonl');

  if (opt('score')) {
    const dir = path.resolve(String(opt('score')));
    const rs = readResults(dir);
    const s = score(rs, expected);
    const cs = completionScores(rs, s);
    const before = {};
    for (const t of Object.keys(rs)) for (const l of LAYERS) { const f = path.join(dir, t, l + '.before.md'); if (fs.existsSync(f)) (before[t] || (before[t] = {}))[l] = fs.readFileSync(f, 'utf8'); }
    const loss = Object.keys(before).length ? correctionLoss(before, rs, expected) : null;
    fs.writeFileSync(path.join(dir, 'score.json'), JSON.stringify({ ...s, ...(cs ? { completion: cs } : {}), ...(loss ? { correction: loss } : {}) }, null, 2));
    console.log(summary(s) + (cs ? '\n' + completionText(cs) : '') + (loss ? '\n' + lossText(loss) : ''));
    return;
  }

  const only = typeof opt('only') === 'string' ? opt('only').split(',').map((x) => x.trim().toUpperCase()) : expected.ticketsOf('shop');
  for (const t of only) if (!expected.TICKETS[t]) throw new Error('Unknown ticket ' + t + '. Known: ' + Object.keys(expected.TICKETS).join(', '));
  const apps = [...new Set(only.map(expected.appOf))];
  if (apps.length > 1) throw new Error('One run tests one application: ' + apps.map((a) => `${a} (${expected.ticketsOf(a).join(', ')})`).join(' or ') + '.');
  const app = apps[0];
  const budget = Number(opt('budget', 0)) || 0;
  const timeoutMin = Number(opt('timeout', 75)) || 75;
  const resultsDir = path.join(EVAL, 'results', stamp);
  fs.mkdirSync(resultsDir, { recursive: true });

  // The long form of the temp folder: the 8.3 short form (PCGAME~1) does not match the agents' permission rules.
  const work = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'flawtrace-eval-'));
  const dataDir = path.join(work, 'data');
  const knowledge = path.join(work, 'knowledge');
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(knowledge, { recursive: true });
  // Only the generic testing know-how of the app; product knowledge and lessons of your own work stay out of the benchmark.
  for (const f of fs.readdirSync(path.join(APP, '..', 'knowledge')).filter((n) => n.endsWith('.md'))) fs.copyFileSync(path.join(APP, '..', 'knowledge', f), path.join(knowledge, f));

  const shop = build(path.join(work, app), app);
  const shopPort = await freePort(), appPort = await freePort();
  const shopBase = `http://127.0.0.1:${shopPort}`, base = `http://127.0.0.1:${appPort}`;
  const children = [];
  const cleanup = () => { for (const c of children) { try { c.kill(); } catch (_) { /* gone */ } } };
  process.on('SIGINT', () => { cleanup(); process.exit(130); });

  try {
    children.push(startChild(process.execPath, [path.join(shop.app, 'server.js')], { PORT: String(shopPort) }, path.join(resultsDir, app + '.log')));
    await waitUp(shopBase, '/openapi.json');
    log(`${app === 'shop' ? 'Shop' : 'Desk'} on ${shopBase}`);

    fs.writeFileSync(path.join(dataDir, 'sources.json'), JSON.stringify({
      repos: [{ name: app, url: shop.originUrl, branch: 'develop' }], knowledgeDir: knowledge,
      api: { baseUrl: shopBase, authHeader: 'Authorization', authValue: '', specs: [], readOnly: false },
    }, null, 2));
    // The app writes down what it would have settled without a person; the run itself is not changed by it.
    fs.writeFileSync(path.join(dataDir, 'autopilot.json'), JSON.stringify({ mode: 'compare', fileTo: '' }));
    children.push(startChild(process.execPath, [path.join(APP, 'server.js')], { PORT: String(appPort), QA_DATA_DIR: dataDir, QA_SOURCES_FILE: '', HOST: '127.0.0.1', ...engineEnv }, path.join(resultsDir, 'app.log')));
    await waitUp(base, '/api/sources');
    await http(base, 'POST', '/api/sources/specs/upload', { name: app, text: fs.readFileSync(path.join(shop.app, 'openapi.json'), 'utf8') });
    const sync = await http(base, 'POST', '/api/sources/repos/sync', {});
    if (!sync.results.every((r) => r.ok)) throw new Error('Repo sync failed: ' + JSON.stringify(sync.results));
    const ft = await http(base, 'GET', '/api/fulltest');
    if (!ft.agents.api) throw new Error('The API track is not available in the eval instance (spec or base URL not taken).');
    log(`Flawtrace (eval instance) on ${base}, data in ${dataDir}`);
    if (opt('dry')) { log(`Dry run: setup works (spec, repo, API track, whitebox: ${ft.agents.whitebox.join(',') || 'none'}, UI: ${ft.agents.ui}). No case started.`); fs.rmSync(resultsDir, { recursive: true, force: true }); return; }

    // --repeat N: the same tickets N times. A defect found in only some rounds is luck, not detection (point 5).
    const repeat = Math.max(1, Math.min(5, Number(opt('repeat', 1)) || 1));
    const rounds = [];
    for (let k = 1; k <= repeat; k++) {
      if (repeat > 1) log(`Round ${k} of ${repeat}`);
      const res = await round(repeat > 1 ? path.join(resultsDir, 'run-' + k) : resultsDir);
      if (res.infra) {
        console.log(`\nNo score${rounds.length ? ' for round ' + k : ''}: the run hit a problem of the model account, not of the agents (${res.infra}).\nThis round was not written to eval/history.jsonl. Run the benchmark again when the account works.`);
        process.exitCode = 2;
        break;
      }
      rounds.push(res);
      console.log('\n' + (repeat > 1 ? `Round ${k}: ` : '') + res.text + '\n\nReports and score: ' + res.dir);
    }
    if (rounds.length > 1) {
      const st = stability(rounds.map((r) => r.s));
      fs.writeFileSync(path.join(resultsDir, 'stability.json'), JSON.stringify(st, null, 2));
      fs.appendFileSync(historyFile, JSON.stringify({ at: new Date().toISOString(), commit: commit(), kind: 'stability', tickets: only, rounds: rounds.length, always: st.always.length, sometimes: st.sometimes.length, never: st.never.length, flaky: st.sometimes.map((d) => d.id) }) + '\n');
      console.log(`\nRepeatability over ${rounds.length} rounds: found every time ${st.always.length}, only sometimes ${st.sometimes.length}${st.sometimes.length ? ' (' + st.sometimes.map((d) => `${d.id} ${d.found}/${d.rounds}`).join(', ') + ')' : ''}, never ${st.never.length}.`);
    }
  } finally {
    cleanup();
    if (!opt('keep')) { await sleep(1000); try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) { console.log('Could not remove ' + work); } }
    else console.log('Kept: ' + work);
  }

  /** One round: every ticket once, reports saved under dir, scored, one line in the history. */
  async function round(resultsDir) {
    fs.mkdirSync(resultsDir, { recursive: true });
    const started = Date.now();
    const outcomes = {};
    let infra = '';
    const one = async (t) => {
      if (infra) return;
      try { outcomes[t] = await runCase(base, t, shopBase, budget, timeoutMin); } catch (e) { outcomes[t] = { error: e.message, notes: [] }; log(`${t}: ${e.message}`); if (e.infra) infra = e.message; }
    };
    if (opt('parallel')) await Promise.all(only.map(one)); else for (const t of only) await one(t);
    if (infra) return { infra };

    // Reports of every phase, saved as files so they can be read and scored again.
    const reports = {};
    let cost = 0;
    const cases = {};
    const uiNav = {}; // ticket -> how the UI agent moved through the shop (lib/ui-nav.js)
    const eff = {}; // ticket -> stage -> efficiency of the phase run
    const efficiency = require('../lib/stage-efficiency');
    const before = {}; // ticket -> layer -> the report before its correction
    const uiApp = {}; // ticket -> browser signals and the replay of FAIL lines (lib/ui-signals.js, lib/ui-confirm.js)
    for (const t of only) {
      reports[t] = Object.fromEntries(LAYERS.map((l) => [l, '']));
      const o = outcomes[t];
      fs.mkdirSync(path.join(resultsDir, t), { recursive: true });
      if (!o || !o.view) { cases[t] = { error: (o && o.error) || 'no case' }; continue; }
      cost += o.view.costUsd || 0;
      cases[t] = { id: o.view.id, status: o.view.status, costUsd: o.view.costUsd, notes: o.notes, stages: Object.fromEntries(Object.entries(o.view.stages).map(([k, s]) => [k, { status: s.status, note: s.note, costUsd: s.costUsd, seconds: s.finishedAt && s.startedAt ? Math.round((s.finishedAt - s.startedAt) / 1000) : null }])) };
      for (const k of [...LAYERS, 'design']) {
        const id = o.view.stages[k].runId;
        if (!id) continue;
        const r = await http(base, 'GET', '/api/runs/' + id).catch(() => null);
        // How efficiently the phase worked (lib/stage-efficiency.js): tokens, turns, tool calls, skills, problems left.
        if (r && r.meta) try { (eff[t] || (eff[t] = {}))[k] = efficiency.fromRun(r); } catch (_) { /* the figures are extra; never lose the round */ }
        const text = r && r.meta ? String(r.meta.report || r.meta.finalText || '') : '';
        fs.writeFileSync(path.join(resultsDir, t, k + '.md'), text);
        // The first report, when the report check made the agent correct it: what the correction dropped is measured.
        if (r && r.meta && r.meta.reportBefore && LAYERS.includes(k)) { fs.writeFileSync(path.join(resultsDir, t, k + '.before.md'), r.meta.reportBefore); (before[t] || (before[t] = {}))[k] = r.meta.reportBefore; }
        if (k === 'ui' && r && r.meta && r.meta.nav) uiNav[t] = r.meta.nav;
        // What the app itself saw in the UI run (and its parts): browser signals, FAIL lines replayed without the model.
        if (k === 'ui' && r && r.meta) {
          const metas = [r.meta];
          for (const p of r.meta.parts || []) { const x = p.id && await http(base, 'GET', '/api/runs/' + p.id).catch(() => null); if (x && x.meta) metas.push(x.meta); }
          const sum = (f) => metas.reduce((n, m) => n + (f(m) || 0), 0);
          uiApp[t] = { signals: sum((m) => (m.signals || []).length), fails: sum((m) => m.confirm && m.confirm.fails.length), reproduced: sum((m) => m.confirm && m.confirm.reproduced), notReproduced: sum((m) => m.confirm && m.confirm.notReproduced), notReached: sum((m) => m.confirm && m.confirm.notReached), partial: metas.some((m) => m.partial) };
        }
        if (LAYERS.includes(k) || k === 'design') reports[t][k] = text;
      }
    }
    if (opt('completion')) for (const t of only) {
      if (infra || !cases[t] || cases[t].error) continue;
      try {
        const c = await runCompletion(base, t, reports[t], Math.min(timeoutMin, 20));
        reports[t].completion = c.text; cost += c.costUsd;
        fs.writeFileSync(path.join(resultsDir, t, 'completion.md'), c.text);
        if (c.run && c.run.meta) try { (eff[t] || (eff[t] = {})).completion = efficiency.fromRun(c.run); } catch (_) { /* extra */ }
        log(`${t}: completion ${c.note || 'done'}`);
      } catch (e) { log(`${t}: completion: ${e.message}`); if (e.infra) infra = e.message; }
    }
    const auto = {};
    if (opt('autotest')) for (const t of only) {
      if (infra || !reports[t].design) continue;
      try {
        const a = await runAutotest(base, t, reports[t].design, resultsDir, Math.min(timeoutMin, 30));
        cost += a.costUsd || 0;
        if (a.run && a.run.meta) try { (eff[t] || (eff[t] = {})).autotest = efficiency.fromRun(a.run); } catch (_) { /* extra */ }
        delete a.run; auto[t] = a;
        log(`${t}: ${require('../eval/autotest-check').text(a)}`);
      } catch (e) { log(`${t}: autotest: ${e.message}`); if (e.infra) infra = e.message; }
    }
    if (infra) return { infra };
    const s = score(reports, expected);
    const cs = completionScores(reports, s);
    const loss = Object.keys(before).length ? correctionLoss(before, reports, expected) : null;
    const minutes = Math.round((Date.now() - started) / 60000);
    const effTotals = efficiency.sum(Object.values(eff));
    fs.writeFileSync(path.join(resultsDir, 'score.json'), JSON.stringify({ ...s, cases, uiNav, uiApp, efficiency: eff, ...(cs ? { completion: cs } : {}), ...(loss ? { correction: loss } : {}), ...(Object.keys(auto).length ? { autotest: auto } : {}) }, null, 2));
    const left = LAYERS.filter((l) => !s.phase[l].ran && s.missedList.some((d) => d.primary === l));
    const text = (left.length ? `Not run here: ${left.join(', ')}. Their defects count as missed below, so read the lines per phase, not the total.\n` : '') + summary(s, { costUsd: cost, minutes }) + (cs ? '\n' + completionText(cs) : '') + (loss ? '\n' + lossText(loss) : '')
      + Object.entries(auto).map(([t, a]) => `\n${t}: ${require('../eval/autotest-check').text(a)}`).join('');
    fs.writeFileSync(path.join(resultsDir, 'summary.txt'), text + '\n');
    // How far the app could be left alone (lib/autopilot.js): one line per run, added up over all runs.
    const tr = trustOf(Object.fromEntries(only.filter((t) => outcomes[t] && outcomes[t].view).map((t) => [t, outcomes[t].view])), reports, expected);
    if (tr.results) {
      fs.writeFileSync(path.join(resultsDir, 'trust.json'), JSON.stringify(tr, null, 2));
      fs.appendFileSync(path.join(EVAL, 'trust.jsonl'), JSON.stringify({ at: new Date().toISOString(), commit: commit(), engine, tickets: only, results: tr.results, confirmed: tr.confirmed, wrong: tr.wrong, doubtful: tr.doubtful, doubtfulReal: tr.doubtfulReal, costUsd: Math.round(cost * 100) / 100 }) + '\n');
      console.log('\n' + trustText(tr));
    }
    if (!opt('trust')) fs.appendFileSync(historyFile, JSON.stringify({ at: new Date().toISOString(), commit: commit(), engine, tickets: only, recall: s.recall, found: s.found, total: s.total, falseAlarms: s.falseAlarms, precision: s.precision, problems: s.review.problems, problemsMatched: s.review.matched, uiDoubted: s.review.doubted, uiDoubtedMatched: s.review.doubtedMatched,
      ...(typeof opt('phases') === 'string' ? { phases: opt('phases') } : {}), ...(s.ui ? { ui: { found: s.ui.found, expected: s.ui.expected, falseAlarms: s.ui.falseAlarms, missed: s.ui.missed } } : {}), ...(Object.keys(uiApp).length ? { uiApp } : {}),
      ...(s.clean ? { clean: s.clean.problems } : {}), phase: Object.fromEntries(LAYERS.map((l) => [l, s.phase[l].ran ? `${s.phase[l].found}/${s.phase[l].expected}` : null])), costUsd: Math.round(cost * 100) / 100, minutes, missed: s.missedList.map((d) => d.id),
      ...(s.design && s.design.expected ? { design: `${s.design.covered}/${s.design.expected}`, designMissed: s.design.missed } : {}), problemsKnown: s.review.known,
      ...(Object.keys(auto).length ? { autotest: Object.fromEntries(Object.entries(auto).map(([t, a]) => [t, a.error ? { error: a.error } : { tests: a.tests, catches: a.catches, wrong: a.wrong, weak: a.weak, defects: a.defects }])) } : {}),
      ...(loss ? { correctionLost: loss.lost.map((x) => `${x.id}:${x.layer}`), correctionGained: loss.gained.map((x) => `${x.id}:${x.layer}`) } : {}),
      ...(cs ? { completion: Object.fromEntries(Object.entries(cs).map(([t, c]) => [t, { listed: c.listed, found: c.found, notInRun: c.notInRun, traps: c.traps, other: c.other, numbers: `${c.numbersInReports}/${c.numbers}`, chars: c.chars }])) } : {}),
      ...(Object.keys(effTotals).length ? { efficiency: effTotals } : {}), ...(AGENT_SWAP ? { agents: AGENT_SWAP } : {}),
      ...(Object.keys(uiNav).length ? { uiNav: Object.fromEntries(Object.entries(uiNav).map(([t, n]) => [t, { actions: n.actions, reads: n.reads, checks: n.checks, actionsPerCheck: n.actionsPerCheck, wasted: n.wasted, pages: n.pages, returns: n.returns, seconds: n.seconds, ...(n.memory ? { memory: n.memory } : {}) }])) } : {}) }) + '\n');
    if (Object.keys(effTotals).length) console.log('\nPer phase (all tickets):\n' + efficiency.text(effTotals));
    if (Object.keys(uiApp).length) console.log('\nUI, seen by the app:\n' + Object.entries(uiApp).map(([t, a]) => `  ${t}: ${a.signals} browser signal(s), FAIL lines replayed: ${a.reproduced}/${a.fails} reproduced${a.notReproduced ? `, ${a.notReproduced} not` : ''}${a.notReached ? `, ${a.notReached} not reached` : ''}${a.partial ? ', partial' : ''}`).join('\n'));
    if (Object.keys(uiNav).length) console.log('\nUI navigation:\n' + Object.entries(uiNav).map(([t, n]) => `  ${t}: ${require('../lib/ui-nav').text(n).replace(/^Navigation: /, '')}`).join('\n'));
    return { s, text, dir: resultsDir };
  }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
