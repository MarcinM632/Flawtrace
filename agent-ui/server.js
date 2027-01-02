// Lokalny UI do zlecania analiz agentom QA (claudeAgent / claudeAgentB / claudeAgentMcp).
// Zero zależności: node server.js  ->  http://localhost:4317
// Ten plik to router HTTP; logika siedzi w lib/. Obszary przenoszone stopniowo do tabeli tras: routes/*.js + lib/router.js.
// Bramka chmury ustawia QA_UMASK=077: pliki klienta (i jego dzieci: git, przeglądarka) są czytelne tylko dla niego.
if (process.env.QA_UMASK && /^[0-7]{3}$/.test(process.env.QA_UMASK)) process.umask(parseInt(process.env.QA_UMASK, 8));
require('./lib/net-guard').install(); // hosted only: outbound calls reach public addresses only
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { killTree } = require('./lib/kill-tree');
const { body, json, jsonEtag, serveStatic } = require('./lib/http');
const { AGENTS, agentAvailable, agentDir, agentReason, servicesFor } = require('./lib/agents');
const clocks = require('./lib/clock');
const sources = require('./lib/sources');
const { AGENTS_ROOT, AGENT_DIRS, AUTOTEST_REPO, DATA_DIR, HOST, MODEL, PORT, ROOT, RUNS_DIR, TICKET_KEY } = require('./lib/config');
const { parseAnalysis, parseDesign, parseReport } = require('./lib/report-format');
const { PE_TARGETS, autotestsFromRun, bgJobs, claudeOnce, parsePE, peBusyRuns, peRun, peSystem, startJob, stripTag, unknownToolsIn } = require('./lib/pe');
const { SEVERITIES, jira, jiraConnected, jiraSync, saveBugs, syncBugs } = require('./lib/bugs');
const { loadAll, persist, runs } = require('./lib/store');
const uiTestLib = require('./lib/uitest');
const uiRun = require('./lib/ui-run');
const uiFix = require('./lib/ui-fix');
const uiMutation = require('./lib/ui-mutation');
const apiMutation = require('./lib/api-mutation');
const runReport = require('./lib/run-report');
const ciExport = require('./lib/ci-export');
const selfHeal = require('./lib/self-heal');
const { keepLeftovers, pruneWork, pushToNext, startRun } = require('./lib/run-agent');
const runSummaryLib = require('./lib/run-summary');
const { cancelSuiteRun, listSuite, startSuiteRun, suite, suiteFileOk, suiteSummary } = require('./lib/suite');
const { collectCheck, discardStaged, saveStaged } = require('./lib/autotest-repo');
const { isProject: isProjectStack, stackOf } = require('./lib/stacks');
const toolsLib = require('./lib/tools');
const bugsLib = require('./lib/bugs');
const suiteLib = require('./lib/suite');
const testMonitor = require('./lib/test-monitor');
const metricsLib = require('./lib/metrics');
const workspace = require('./lib/workspace');
const { hasLogin } = require('./lib/ui-users');
/** The login fields of a request, one user or several (lib/ui-users.js); a wrong set of users is a 400. */
const loginFor = (b) => { const l = require('./lib/ui-users').parse(b); if (l.error) throw Object.assign(new Error(l.error), { code: 400, status: 400 }); return l.credentials || { username: '', password: '' }; };
/** The address of a page to test, as typed. Hosted: never the cloud metadata service or the internal network. */
async function pageToTest(raw) {
  const bad = (m) => Object.assign(new Error(m), { code: 400 });
  let u; try { u = new URL(String(raw || '').trim()); } catch (_) { throw bad('Enter the address of the page to test, for example https://test.example.com/login.'); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw bad('Use an http(s) link without a user name or password in it. Type the login in the fields below.');
  if (require('./lib/hosted').HOSTED) { try { await require('./lib/net-guard').assertPublicUrl(u.href); } catch (e) { throw bad(e.message); } }
  return u.href;
}
// Full tests: the whole flow of one task, driven on the server (lib/pipeline.js). Started after loadAll(), so known runs are known.
const lessonsLib = require('./lib/lessons');
const onboarding = require('./lib/onboarding').create({ sources, llm: require('./lib/llm'), knowledgeDir: () => sources.knowledgeDir(), dataDir: DATA_DIR, runs: () => [...runs.values()] });
const knowledgeBase = require('./lib/kb-init').create({ sources, knowledgeDir: () => sources.knowledgeDir() });
const structure = require('./lib/structure');
// Quick test: testowanie aplikacji z samego adresu (eksplorator w przeglądarce, bez żadnych źródeł).
const ciLib = require('./lib/ci');
// The workspace's daily token budget (Settings > AI provider) covers agent runs and single steps such as reviews.
function workspaceDayBudget() {
  const limit = (require('./lib/llm').current().budget || {}).dayTokens || 0;
  if (!limit) return null;
  const since = new Date(); since.setHours(0, 0, 0, 0);
  const { billableTokens } = require('./lib/scope');
  const used = [...runs.values()].reduce((s, x) => s + (x.meta && x.meta.startedAt >= since.getTime() ? billableTokens(x.meta.usage) : 0), 0) + require('./lib/usage-ledger').today();
  return { limit, used };
}
const ci = ciLib.create({ dataDir: DATA_DIR, complete: (sys, input, o) => require('./lib/llm').complete(sys, input, o),
  dayBudget: workspaceDayBudget,
  ticketFor: (j) => ciTicketFor(j) });
const demo = require('./lib/demo').create({ dataDir: DATA_DIR, ci, hosted: require('./lib/hosted').HOSTED, sharedUrl: process.env.QA_DEMO_URL || '' });
process.on('exit', () => { try { demo.stop(); } catch (_) { /* gone */ } });
const ciLimit = new Map(); // token id -> [timestamps]: reviews a pipeline may start per hour
const quickTest = require('./lib/quicktest').create({ dataDir: DATA_DIR, specsDir: () => sources.SPECS_DIR, knowledgeDir: () => sources.knowledgeDir(), appLog: (url) => require('./lib/inside').watch(sources.read(), url) });
// MCP server test (MCPJam-style checks, tool calls with boundary values, widgets rendered in the browser).
const mcpTest = require('./lib/mcptest').create({ dataDir: DATA_DIR, complete: (sys, input, o) => require('./lib/llm').complete(sys, input, o) });
// MCP prompt tests: a model drives the server's tools with many prompts; real function calling where the provider has it.
const mcpPrompt = require('./lib/mcpprompt').create({ dataDir: DATA_DIR,
  provider: () => { const c = require('./lib/llm').current(); return { id: c.id, model: c.model }; },
  complete: (sys, input, o) => require('./lib/llm').complete(sys, input, o),
  turnFor: (cfg) => {
    const cur = require('./lib/llm').current();
    const { ADAPTERS, chatTurn } = require('./lib/llm/chat');
    if (!ADAPTERS[cur.id]) return null; // e.g. Claude Code CLI: the text protocol is used instead
    return async (a) => { const r = await chatTurn({ provider: cur.id, key: cur.key, model: a.model || cfg.model || cur.model, baseUrl: cur.baseUrl, system: a.system, messages: a.messages, tools: a.tools, maxTokens: 4000 }); require('./lib/usage-ledger').add((r.usage && (r.usage.input + r.usage.output)) || 0, 'mcp-eval'); return r; };
  },
  budget: workspaceDayBudget });
// AI assistant test (a chat on a page, through the browser): the judge is the AI provider from Settings, when there is one.
const aiTest = require('./lib/aitest').create({ dataDir: DATA_DIR,
  complete: (sys, input, o) => require('./lib/llm').complete(sys, input, o),
  knowledge: (source) => { const kb = require('./lib/knowledge-base'); const d = kb.store(sources.knowledgeDir()).readDoc(source); return d ? kb.renderMarkdown(d) : ''; } });
const agentsLib = require('./lib/agents');
/** The call log of an API run (WORK_DIR/calls.jsonl of the qa MCP server) as ref -> entry, the evidence of its errors. */
function callsOf(runId) {
  let text = '';
  const dir = path.join(RUNS_DIR, 'work', String(runId));
  // The run folder without a log: the agent called nothing, so no error it reports has a call behind it.
  try { text = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8'); } catch (_) { return fs.existsSync(dir) ? {} : null; }
  const out = {};
  for (const line of text.split('\n')) { try { const c = JSON.parse(line); if (c && c.ref) out[c.ref] = c; } catch (_) { /* a cut line */ } }
  return out;
}
// Defects confirmed in Full tests: filed in Jira with the evidence, retested without a model after the fix (lib/defects.js).
const testData = require('./lib/test-data').instance({ dataDir: DATA_DIR, sources });
const autopilotLib = require('./lib/autopilot');
const autopilot = autopilotLib.settings(DATA_DIR);
const defects = require('./lib/defects').create({ testData, fileTo: () => { const a = autopilot.read(); return a.mode === 'on' ? a.fileTo : ''; },
  onStuck: (d) => notify.emit({ kind: 'needs-you', title: 'A confirmed defect could not be filed', text: `${d.title}: ${d.fileError}. File it from the Full test.`, tab: 'fulltest' }), azure: () => tmStore.get('azure'), linear: () => tmStore.get('linear'),
  dataDir: DATA_DIR, sources, callsOf,
  runMeta: (id) => { const r = runs.get(id); return r ? r.meta : null; },
  uiSteps: (runId) => require('./lib/ui-baseline').readSteps(path.join(DATA_DIR, 'ui-baselines'), runId),
  shotFile: (runId, name) => require('./lib/ui-replay').file(path.join(DATA_DIR, 'replays'), path.join(RUNS_DIR, 'work', runId), runId, name),
  replayUi: (o) => {
    const dev = o.device ? (require('./lib/browsers').DEVICE_PRESETS[o.device] || {}).device || '' : '';
    const run = runs.get(o.runId);
    return require('./lib/ui-access').replay({ ...o, device: dev, deadlineMs: 180000, mail: process.env.QA_UI_MAIL !== '0' ? require('./lib/mail-inbox').runConfig(DATA_DIR, { tag: '' }) : null },
      { dataDir: DATA_DIR, hosted: require('./lib/hosted').HOSTED, signedIn: !!(run && run.meta.preflight && run.meta.preflight.signedIn),
        signedInUsers: ((run && run.meta.preflight && run.meta.preflight.users) || []).filter((u) => u.signedIn).map((u) => u.label) });
  },
  endpoints: () => {
    const map = new Map();
    try { for (const e of sources.catalogue().endpoints) map.set(e.name, e); } catch (_) { /* no specs */ }
    return map;
  },
  envCheck: (x) => require('./lib/env-check').check(x),
  appUrl: () => String(process.env.QA_APP_URL || process.env.QA_PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, ''),
});
let defectsTicking = false;
/** One pass over the queued retests; a pass already running is not doubled. */
const defectsTick = () => { if (defectsTicking) return; defectsTicking = true; defects.tick().catch(() => {}).finally(() => { defectsTicking = false; }); };
if (process.env.QA_DEFECT_RETEST !== '0') setInterval(defectsTick, Number(process.env.QA_TICK_MS) || 20000).unref();
const agentRoutes = require('./lib/agent-routes').create({ file: path.join(DATA_DIR, 'agent-routes.json'), AGENTS });
const benchmark = require('./lib/benchmark-runner').create({ app: __dirname, dataDir: DATA_DIR });
// Notifications to the tester: the page, a team chat, e-mail (the cloud's gateway, or the team's own SMTP server) (lib/notify.js).
const notify = require('./lib/notify').create({ dataDir: DATA_DIR, publicUrl: () => String(process.env.QA_APP_URL || process.env.QA_PUBLIC_URL || '').replace(/\/+$/, '') });
const fullTests = require('./lib/pipeline').create({
  testData,
  callsOf, routes: agentRoutes,
  onStatus: (c, prev) => notify.fromCase(c, prev),
  onConfirmed: (c, login) => { defects.fromCase(c, login); defectsTick(); }, onOverruled: (c, i) => defects.overrule(c, i),
  // Without a person (lib/autopilot.js): the mode, the repeat of an API failure, the sign-in of a push rule after a restart, the clean-up.
  autopilot: () => autopilot.read(), repeat: (c, i) => defects.check(c, i),
  loginFor: (id) => { try { return pushChecks.loginForCase(id); } catch (_) { return null; } },
  tidy: (c) => {
    // From the logs of the calls, also those of a run that was cut off and of the repeats: nothing is lost with a restart.
    const ids = new Set(c.runIds || []), base = (sources.read().api || {}).baseUrl;
    for (const [id, file] of [...[...ids].map((x) => [x, path.join(RUNS_DIR, 'work', x, 'calls.jsonl')]), [`repeat-${c.id}`, defects.repeatLog(c.id)]]) {
      const entries = require('./lib/sent-calls').read(file);
      if (entries.length) testData.addRun({ id, label: `Full test: ${c.ticket}`, base, entries });
    }
    return testData.tidy((run) => ids.has(run) || run === `repeat-${c.id}`).then(() => { try { fs.unlinkSync(defects.repeatLog(c.id)); } catch (_) { /* none */ } });
  },
  lessons: { record: (x) => lessonsLib.record(sources.knowledgeDir(), x) },
  dir: path.join(DATA_DIR, 'fulltests'), runs, AGENTS, agentAvailable, startRun, autotestsFromRun, persistRun: persist, uiTest: uiTestLib, onUiAccepted: (meta) => { try { return require('./lib/ui-baseline').accept(path.join(DATA_DIR, 'ui-baselines'), meta); } catch (_) { return false; } },
  sources, parseAnalysis, parseDesign, parseReport,
  cancelRun: (r) => { r.meta.status = 'cancelled'; if (r.proc) { killTree(r.proc); } },
  envCheck: (x) => fullTestEnvCheck(x),
});
/** The System map: the board as built now (lib/system-map.js). */
function systemMap() {
  return require('./lib/system-map').build({
    agentsLib, used: sources.productUsed, agentsRoot: AGENTS_ROOT, phases: require('./lib/agent-routes').PHASES, stageKeys: require('./lib/pipeline').STAGE_KEYS,
    runMetas: [...runs.values()].map((r) => r.meta), sources: sources.status(), verifierOn: require('./lib/verifier').enabled(), fullTests: fullTests.list(),
  });
}
/** The steps of the user's process draft that a Full test can run, and where (lib/process-draft.js runnable()). */
function draftRunnable(m = systemMap()) {
  const PD = require('./lib/process-draft');
  return PD.runnable(m.flow, PD.store(DATA_DIR).read(), m.agents);
}
// Before the execution tracks: is the environment up, do the sign-in and the API key work, is the expected version deployed.
async function fullTestEnvCheck({ url, tracks, expect, login }) {
  const envCheck = require('./lib/env-check');
  const cfg = sources.read();
  let api = null;
  if (tracks.api && cfg.api && cfg.api.baseUrl) {
    const eps = [];
    try { for (const n of fs.readdirSync(sources.SPECS_DIR).filter((f) => f.endsWith('.json')).slice(0, 5)) { try { eps.push(...require('./lib/openapi').parseSpec(JSON.parse(fs.readFileSync(path.join(sources.SPECS_DIR, n), 'utf8')), n.slice(0, -5)).endpoints); } catch (_) { /* a damaged spec */ } } } catch (_) { /* no specs */ }
    api = { baseUrl: cfg.api.baseUrl, headers: cfg.api.authValue ? { [cfg.api.authHeader || 'Authorization']: cfg.api.authValue } : {}, probes: envCheck.readProbes(eps) };
  }
  const loginCheck = async ({ url: u, username, password }) => {
    // A registration page has a password field too: filling it is no sign-in, so its "failure" says nothing.
    let where = ''; try { const x = new URL(u); where = x.pathname + x.hash; } catch (_) { /* the explorer reports a bad address */ }
    if (/register|sign-?up|create-?account|registration/i.test(where)) return { warn: true, note: 'the start page is a registration form, so the sign-in was not checked here' };
    const m = await require('./lib/explorer').explore({ url: u, login: { username, password }, maxPages: 1, maxClicksPerPage: 0, timeoutMs: 60000, site: { headers: require('./lib/ui-access').headersFor(DATA_DIR, u) } });
    if (m.wall) return { ok: false, note: require('./lib/ui-access').wallText(m.wall, { site: require('./lib/ui-site').siteOf(u), hosted: require('./lib/hosted').HOSTED }) };
    if (m.login && m.login.ok) return { ok: true };
    const n = (m.notes || []).find((x) => /sign-in|sign in/i.test(x)) || '';
    return /No sign-in form/i.test(n) ? { warn: true, note: 'no sign-in form found from the start page, so the login could not be checked' } : { ok: false, note: n || 'the sign-in did not succeed with the given user' };
  };
  return envCheck.check({ api, ui: tracks.ui && url ? { url } : null, login, loginCheck, expect });
}
// Checks on push: a push to GitHub/GitLab (webhook or the pipeline file) starts the agents a rule in CI/CD selects.
const quarantine = require('./lib/test-quarantine').create({ dataDir: DATA_DIR });
const tm = require('./lib/test-management');
const tmStore = tm.store(DATA_DIR);
const load = require('./lib/load').create({ dataDir: DATA_DIR, api: () => sources.read().api, endpoints: () => sources.catalogue().endpoints, keep: testData.keeper });
const pushChecks = require('./lib/push-checks').create({
  dataDir: DATA_DIR, workspaceId: ci.workspaceId, ci, fullTests, sources, repoPublish: require('./lib/repo-publish'),
  autotests: require('./lib/push-autotests').create({ autotestRepo: AUTOTEST_REPO, dataDir: DATA_DIR, suiteLib, uiRun: require('./lib/ui-run'), scrub: require('./lib/uitest').scrub, quarantine }),
  performance: require('./lib/hosted').HOSTED ? null : require('./lib/push-performance').create({ load, api: () => sources.read().api }), // no load from a shared server
  serviceMap: () => { try { return JSON.parse(fs.readFileSync(path.join(sources.knowledgeDir(), 'services', 'map.json'), 'utf8')); } catch (_) { return null; } },
  publicUrl: () => String(process.env.QA_APP_URL || process.env.QA_PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, ''),
  onPushed: (ev) => defects.onPush(ev),
  caseSummary: (id) => {
    const c = fullTests.cases.get(id);
    if (!c) return null;
    const v = fullTests.view(c);
    const wr = v.stages.whitebox.runId && runs.get(v.stages.whitebox.runId);
    const white = wr && wr.meta.report ? parseAnalysis(String(wr.meta.report), '').cases.length : 0;
    const items = v.confirm.items || [], alone = (v.options || {}).autopilot === 'on';
    const sure = items.filter((i) => i.decision === 'defect').length, open = items.filter((i) => !i.decision).length;
    const confirm = alone ? sure : items.length;
    const parts = [];
    for (const k of ['static', 'whitebox', 'design', 'api', 'ui']) { const s = v.stages[k]; if (s.status !== 'skipped') parts.push(`${k} ${s.status}${s.note ? ' (' + s.note + ')' : ''}`); }
    const text = (v.status === 'paused' ? `needs a decision in Flawtrace: ${(v.pause && v.pause.reason) || ''}; ` : '') + `agents: ${white} whitebox finding(s), ${alone ? `${sure} confirmed defect(s)${open ? `, ${open} for a person to decide` : ''}` : `${confirm} result(s) to confirm`}; ` + (v.gaps.length ? `not everything was tested (${v.gaps.length}): ${v.gaps[0].what}, ${v.gaps[0].why}; ` : '') + parts.join(', ');
    return { status: v.status, problems: white + confirm, incomplete: v.gaps.length > 0, text, costUsd: v.costUsd };
  },
});
// Process metrics and the improvement cycle read the same data: runs, Full tests, registry, defects, suite, Jira.
const processMetrics = require('./lib/process-metrics');
const improvementsLib = require('./lib/improvements');
function processData() {
  const whitebox = (c) => { const r = c.stages && c.stages.whitebox && c.stages.whitebox.runId && runs.get(c.stages.whitebox.runId); return r && r.meta.report ? parseAnalysis(String(r.meta.report), '').cases.length : 0; };
  return {
    runs: [...runs.values()].map((r) => r.meta),
    cases: [...fullTests.cases.values()].map((c) => ({ ...c, whiteboxFindings: whitebox(c) })),
    bugs: bugsLib.bugs, defects: defects.all(), suiteRuns: suite.runs, lifecycle: defectLifecycle.state.issues,
    label: (k) => (AGENTS[k] ? AGENTS[k].label : k),
  };
}
const improvements = improvementsLib.create({ file: path.join(DATA_DIR, 'improvements.json'), measure: (key, period) => processMetrics.measure(processData(), key, period) });
const metricBuilder = require('./lib/metric-builder').create({ file: path.join(DATA_DIR, 'custom-metrics.json'), data: processData,
  complete: (sys, input, o) => require('./lib/llm').complete(sys, input, o) });
const releaseWatch = require('./lib/release-watch');
releaseWatch.start(); // co godzinę: nowe taski w bieżącym wydaniu -> auto static test + powiadomienie w UI
const coverage = require('./lib/coverage');
coverage.start(); // nowy komentarz na tasku z Workspace -> diff z GitLaba serwisu vs wykonane testy -> % pokrycia
const defectLifecycle = require('./lib/defect-lifecycle');
const integration = require('./lib/integration');
// Silnik pentestowy (fazy 0–7): engagementy z zakresem i autoryzacją, Recon → Web-Vuln → Authz, kolejka zatwierdzeń.
// Ruch wychodzący idzie przez globalny fetch, czyli w trybie hosted przez strażnika SSRF (net-guard).
const pentestEngine = require('./lib/pentest-engine').setShared(require('./lib/pentest-engine').createEngine({
  dataDir: DATA_DIR,
  // Hosting: tylko hosty środowiska z Sources (jak agent Pentest). Lokalnie bez ograniczeń (laboratorium, własne cele).
  allowedHosts: () => (require('./lib/hosted').HOSTED ? [(sources.read().api || {}).baseUrl].filter(Boolean).map((u) => { try { return new URL(u).hostname.toLowerCase(); } catch (_) { return null; } }).filter(Boolean) : null),
  // Testy API: specyfikacje OpenAPI wgrane albo pobrane w Sources (surowe dokumenty) i poświadczenia API środowiska.
  apiSpecs: () => {
    const dir = path.join(DATA_DIR, 'specs');
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'sources.json'); } catch (_) { return []; }
    return files.map((f) => { try { return { source: f.replace(/\.json$/, ''), doc: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }; } catch (_) { return null; } }).filter((x) => x && x.doc && x.doc.paths);
  },
  apiBase: () => (sources.read().api || {}).baseUrl || null,
  apiAuth: () => { const a = /** @type {any} */ (sources.read().api || {}); return a.authValue ? { header: a.authHeader || 'Authorization', value: a.authValue } : null; },
}));

/** What the app has loaded from Jira so far, per page, for the Jira data check in Sources. */
function jiraLoaded() {
  const ws = workspace.state;
  const bugsFromJira = bugsLib.bugs.filter((b) => String(b.source || '').startsWith('jira:')).length;
  return {
    rest: sources.status().jira,
    workspace: { count: ws.tasks.length, fetchedAt: ws.fetchedAt, ok: ws.ok, error: ws.error, busy: ws.busy },
    releases: testMonitor.all().map((p) => ({
      jiraKey: p.jiraKey, product: p.label, fetchedAt: p.releaseFetchedAt, ok: p.releaseOk, error: p.releaseError, busy: p.releaseRefreshing,
      versions: p.releases.map((r) => ({ name: r.name, count: r.metrics.total })), current: p.currentReleaseName,
    })),
    bugs: { count: bugsFromJira, fetchedAt: jira.lastOk, ok: !jira.error, error: jira.error, busy: jira.state === 'running' },
    defects: { count: defectLifecycle.state.issues.length, fetchedAt: defectLifecycle.state.fetchedAt, ok: defectLifecycle.state.ok, error: defectLifecycle.state.error, busy: defectLifecycle.state.busy },
  };
}

// "Co robić teraz" dla jednego tasku — bez LLM, tylko z już policzonych danych (activityFor/coverage/
// guidanceFor). Współdzielone między /api/workspace/advise (cała lista) i /api/workspace/report/:key (jeden task na klik).
function reportForTask(t) {
  const act = workspace.activityFor(t.key);
  const staticRuns = act.runs.filter((r) => ['core', 'svc', 'mcp', 'static'].includes(r.agent));
  const designRuns = act.runs.filter((r) => r.agent === 'design');
  const lastOf = (list) => list.length ? list[list.length - 1] : null;
  const lastStatic = lastOf(staticRuns), lastDesign = lastOf(designRuns);
  const cov = coverage.forCheck(t.key);
  const g = workspace.guidanceFor(t.key);
  const autotestMatches = g ? g.autotestMatches.length : 0;
  const missing = [];
  if (!lastStatic || lastStatic.status !== 'done') missing.push('Static test (analysis quick check) not done');
  if (!lastDesign || lastDesign.status !== 'done') missing.push('Test design (Phase 4) not done');
  if (!cov || cov.ok == null) missing.push('Coverage not checked yet');
  else if (cov.error) missing.push('Coverage check failed: ' + cov.error);
  else if (cov.percent != null && (cov.gaps || []).length) missing.push(`Coverage gaps: ${cov.gaps.length}`);
  if (!autotestMatches) missing.push('No matching autotest file found');
  return {
    key: t.key, summary: t.summary, status: t.status, priority: t.priority, service: t.service, label: t.label,
    stage: act.stage,
    staticTest: { done: !!lastStatic && lastStatic.status === 'done', status: lastStatic ? (lastStatic.reportStatus || lastStatic.status) : null, runId: lastStatic ? lastStatic.id : null, agent: lastStatic ? lastStatic.agent : null },
    testDesign: { done: !!lastDesign && lastDesign.status === 'done', status: lastDesign ? (lastDesign.reportStatus || lastDesign.status) : null, runId: lastDesign ? lastDesign.id : null },
    coverage: cov, autotestMatches, missing,
  };
}
/**
 * The ticket a change is about (a key such as SHOP-123 in the PR title, branch or description), with its description,
 * from Jira in Sources. The quick review then checks that the code does what the ticket asks. null without Jira.
 */
async function ciTicketFor(j) {
  let st; try { st = sources.status(); } catch (_) { return null; }
  if (!st || !st.jira) return null;
  const known = typeof sources.jiraProjectKeys === 'function' ? sources.jiraProjectKeys() : [];
  const text = `${j.title || ''}\n${String(j.ref || '').toUpperCase()}\n${j.description || ''}`;
  const key = [...text.matchAll(/\b([A-Z][A-Z0-9]{1,9})-(\d{1,7})\b/g)].map((m) => ({ key: `${m[1]}-${m[2]}`, project: m[1] }))
    .find((k) => (known.length ? known.includes(k.project) : !['UTF', 'ISO', 'SHA', 'CVE', 'RFC', 'HTTP', 'TLS', 'GHSA', 'CWE', 'PR', 'MR'].includes(k.project)));
  if (!key) return null;
  const i = await Promise.race([sources.jiraIssue(key.key), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 15000))]);
  const comments = (i.comments || []).slice(-3).map((c) => `Comment by ${c.author || ''}: ${c.body}`).join('\n');
  return { key: i.key, title: i.summary, text: `${i.key} — ${i.summary}\n${i.description || '(no description)'}${comments ? '\n' + comments : ''}`.slice(0, 6000) };
}

/** The address a CI runner uses to reach this Flawtrace (the hosted app address, QA_PUBLIC_URL, or the one in the browser). */
function ciPublicUrl(req) {
  const u = process.env.QA_APP_URL || process.env.QA_PUBLIC_URL || `http://${req.headers.host || '127.0.0.1:' + PORT}`;
  return String(u).replace(/\/+$/, '');
}
// Tabela tras: kolejne obszary przenoszone z łańcucha `if` poniżej do routes/*.js (lib/router.js).
const router = require('./lib/router').createRouter();
// The result of a Full test as a comment on its Jira issue and on the pull / merge request (lib/case-share.js).
const caseShare = require('./lib/case-share').create({ dataDir: DATA_DIR, fullTests, defects, sources, publicUrl: () => String(process.env.QA_APP_URL || process.env.QA_PUBLIC_URL || '').replace(/\/+$/, '') });
const sample = require('./lib/sample-case').create({ fullTests, dir: path.join(DATA_DIR, 'fulltests') });
require('./routes/ci').register(router, { AUTOTEST_REPO, aiTest, ci, ciLib, ciLimit, ciPublicUrl, demo, mcpPrompt, mcpTest, pushChecks, quickTest, runs, sample });
// Test mail inbox: the built-in SMTP receiver starts when it is chosen in Settings (never in the hosted version).
const mailReceiver = require('./lib/mail-inbox').receiver(DATA_DIR, { hosted: require('./lib/hosted').HOSTED });
mailReceiver.apply().then(() => { const st = mailReceiver.state(); if (st.listening) console.log(`Test mail inbox: SMTP on ${st.address}`); else if (st.error) console.log('Test mail inbox: ' + st.error); });
require('./routes/test-data').register(router, { testData });
require('./routes/performance').register(router, { sources, testData, load });
require('./routes/visual').register(router, { dir: path.join(DATA_DIR, 'ui-baselines'), runs, persist });
require('./routes/ui-access').register(router, { dataDir: DATA_DIR, hosted: require('./lib/hosted').HOSTED });
require('./routes/mail').register(router, { dataDir: DATA_DIR, mailReceiver, hosted: require('./lib/hosted').HOSTED });

/** Meta of the run that wrote the test of an accepted UI run: null when it was deleted, undefined when the run was not accepted. */
const acceptedTest = (meta) => (meta.accepted ? (runs.get(meta.accepted.testRun) || { meta: null }).meta : undefined);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  let m;
  try {
    if (!require('./lib/hosted').HOSTED) {
      const refused = require('./lib/local-guard').refusal(req, p, { bind: HOST, publicUrl: process.env.QA_PUBLIC_URL, allowedHosts: process.env.QA_ALLOWED_HOSTS });
      if (refused) return json(res, 403, { error: refused });
    }
    // Hosted: only the gateway may talk to this process, and nothing that could run code or touch the host exists.
    const hostedLib = require('./lib/hosted');
    if (hostedLib.HOSTED) {
      if (!hostedLib.gatewayOk(req)) return json(res, 401, { error: 'Not available' });
      if (hostedLib.blocked(req.method, p, router)) return json(res, 403, { error: 'This is not available in Flawtrace Cloud.' });
    }
    // Hosted: the gateway asks whether this customer's process is working, so it never stops one in the middle of a run.
    if (hostedLib.HOSTED && req.method === 'GET' && p === '/api/gateway/busy') {
      const busy = [...runs.values()].some((r) => r.meta.status === 'running') || fullTests.list().some((c) => c.status === 'running')
        || !!onboarding.view().running || [...bgJobs.values()].some((j) => j && j.status === 'running');
      return json(res, 200, { busy });
    }
    // Obszary w tabeli tras (routes/*.js): CI/CD, webhooki push, sklep demo. W chmurze tylko obszary oznaczone hosted.
    if (await router.dispatch(req, res, { p, url, json, hosted: hostedLib.HOSTED })) return;
    // Integration API for outside LLMs (Claude, ChatGPT, ...): /api/v1, always behind an API key.
    if (await integration.handle(req, res, p, { body, json })) return;
    // Restart the Node process itself — picks up a code change in server.js/lib/*.js, which (unlike
    // public/ static files) is only ever read once, at process start.
    if (req.method === 'POST' && p === '/api/admin/restart') { restartServer(res); return; }
    if (req.method === 'GET' && p === '/api/agents') {
      return json(res, 200, Object.entries(AGENTS).map(([key, a]) => ({
        key, label: a.label, hint: a.hint, mode: a.mode || 'qa', freeform: !!a.freeform, ...(sources.productUsed(key) ? {} : { spare: true }),
        services: ['design', 'static', 'planning', 'analysis', 'implementation', 'completion'].includes(a.mode) ? [] : servicesFor(key),
        // Gdzie agent jest oczekiwany i gdzie szukamy wszystkich — bez tego UI może tylko
        // powiedzieć "niedostępny", a tester nie wie, którego katalogu brakuje.
        dir: agentDir(a),
        agentsRoot: AGENTS_ROOT,
        // QA MCP nie czyta repozytoriów, więc nie ma CLAUDE.md — jego warunkiem jest serwer MCP.
        available: agentAvailable(a),
        reason: agentReason(a),
      })));
    }
    // Podpowiedzi dla zakładki Autotests: obszary i liczba plików testów osobno dla pytest (tests/*) i Playwright (tests/ui/*).
    if (req.method === 'GET' && p === '/api/autotest-meta') {
      const out = { repo: AUTOTEST_REPO, available: false, folders: [], tests: 0, ui: { folders: [], tests: 0 } };
      const testsDir = path.join(AUTOTEST_REPO, 'tests');
      const areas = (dir) => fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('__'))
        .map((e) => e.name).sort();
      const count = (dir) => fs.readdirSync(dir).filter((f) => f.startsWith('test_') && f.endsWith('.py')).length;
      try {
        out.available = fs.existsSync(path.join(AUTOTEST_REPO, 'README.md'));
        out.folders = areas(testsDir).filter((f) => f !== 'ui');
        for (const folder of out.folders) out.tests += count(path.join(testsDir, folder));
        if (fs.existsSync(path.join(testsDir, 'ui'))) {
          out.ui.folders = areas(path.join(testsDir, 'ui')).map((f) => 'ui/' + f);
          for (const folder of out.ui.folders) out.ui.tests += count(path.join(testsDir, folder));
        }
      } catch (_) { /* brak repo albo pusty tests/ — UI to pokaże */ }
      return json(res, 200, out);
    }
    if (req.method === 'POST' && p === '/api/prompt-engineer') {
      const b = await body(req);
      if (!PE_TARGETS.includes(b.target)) return json(res, 400, { error: 'Unknown target' });
      const text = String(b.text || '').trim();
      if (text.length < 10) return json(res, 400, { error: 'Enter the text to rewrite (at least a few words)' });
      if (text.length > 8000) return json(res, 400, { error: 'Text too long (max 8000 characters)' });
      if (b.target === 'agent' && !(AGENTS[b.app] && !AGENTS[b.app].mode)) return json(res, 400, { error: 'Pick an analysis agent' });
      let system;
      try { system = peSystem(b.target, b.app); } catch (e) { return json(res, 500, { error: e.message }); }
      const t0 = Date.now();
      try {
        const r = await claudeOnce(system, `<tester_text>\n${text}\n</tester_text>`);
        const parsed = parsePE(r.text);
        const ok = b.target === 'qamcp' ? !!parsed.prompt : !!parsed.ticket && !!parsed.context;
        // Każda nazwa narzędzia w wyniku musi istnieć w katalogu — zmyślona nazwa to błąd, o którym tester ma wiedzieć.
        const unknownTools = b.target === 'qamcp' && parsed.prompt ? unknownToolsIn(parsed.prompt) : [];
        return json(res, 200, { target: b.target, ...parsed, unknownTools, parsed: ok, raw: r.text, costUsd: r.costUsd, model: MODEL, seconds: Math.round((Date.now() - t0) / 1000) });
      } catch (e) { return json(res, 502, { error: e.message }); }
    }
    // Workspace: zadania przypisane do mnie w Jirze, w kolejności testowania (priorytet, potem ryzyko serwisu).
    if (req.method === 'GET' && p === '/api/workspace') {
      workspace.refresh(false).catch(() => {});
      const tasks = workspace.ranked().map((t) => ({ ...t, coverage: coverage.forCheck(t.key) }));
      return json(res, 200, { tasks, fetchedAt: workspace.state.fetchedAt, ok: workspace.state.ok, error: workspace.state.error, busy: workspace.state.busy });
    }
    if (req.method === 'POST' && p === '/api/workspace/sync') {
      workspace.refresh(true).catch(() => {});
      return json(res, 202, { busy: true });
    }
    if ((m = p.match(/^\/api\/workspace\/guidance\/([A-Z0-9]+-\d+)$/i)) && req.method === 'GET') {
      const g = workspace.guidanceFor(m[1].toUpperCase());
      return g ? json(res, 200, g) : json(res, 404, { error: 'Unknown task — refresh Workspace first' });
    }
    // "W którym momencie jest" — historia runów tej appki dla ticketu + najdalsza faza Test Flow.
    if ((m = p.match(/^\/api\/workspace\/activity\/([A-Z0-9]+-\d+)$/i)) && req.method === 'GET') {
      return json(res, 200, workspace.activityFor(m[1].toUpperCase()));
    }
    // "Co robić teraz" — jeden przebieg claude -p bez narzędzi nad już policzonymi danymi (kolejność
    // Workspace, coverage, dopasowane autotesty, nieprzejrzane testy statyczne z release-watch).
    // Na żądanie (przycisk), nie w tle — to pytanie zadaje człowiek, nie automat.
    // Policzone, nie oceniane: każdy fakt (etap, czy był test statyczny/design, coverage, dopasowane
    // autotesty) już mamy dokładnie z activityFor/coverage/guidanceFor — zero zgadywania przez model,
    // zero kosztu, krótki i czytelny krok-po-kroku per task. Kolejność to już wyliczony ranking
    // (priorytet Jiry, potem ryzyko serwisu) — pierwszy na liście jest tym, co robić najpierw.
    if (req.method === 'POST' && p === '/api/workspace/advise') {
      try {
        await workspace.refresh(false).catch(() => {});
        const tasks = workspace.ranked().slice(0, 10).map(reportForTask);
        const pending = releaseWatch.list().filter((n) => !n.read).slice(0, 10)
          .map((n) => ({ key: n.key, project: n.project, version: n.version, summary: n.summary, runId: n.runId, agent: n.agent }));
        return json(res, 200, { tasks, pending, computedAt: Date.now() });
      } catch (e) { return json(res, 500, { error: String((e && e.message) || e) }); }
    }
    // Ten sam raport co /advise, dla JEDNEGO tasku — klik w Workspace -> od razu "co robić" bez czekania
    // na przycisk "Build report" nad całą listą. Zero LLM, też z activityFor/coverage/guidanceFor.
    if ((m = p.match(/^\/api\/workspace\/report\/([A-Z0-9]+-\d+)$/i)) && req.method === 'GET') {
      const key = m[1].toUpperCase();
      const t = workspace.ranked().find((x) => x.key === key);
      if (!t) return json(res, 404, { error: 'Unknown task — refresh Workspace first' });
      return json(res, 200, reportForTask(t));
    }
    // Coverage: diff z repo serwisu (od daty ticketu) vs wykonane testy (historia runów), % pokrycia logiki biznesowej.
    // Liczy się automatycznie na nowy komentarz (lib/coverage.js); ten endpoint tylko czyta ostatni wynik / wymusza nowy.
    if ((m = p.match(/^\/api\/coverage\/([A-Z0-9]+-\d+)$/i)) && req.method === 'GET') {
      return json(res, 200, coverage.forCheck(m[1]) || { key: m[1].toUpperCase(), ok: null });
    }
    if ((m = p.match(/^\/api\/coverage\/([A-Z0-9]+-\d+)\/check$/i)) && req.method === 'POST') {
      try { return json(res, 202, coverage.forceCheck(m[1])); }
      catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    // Test Flow — Phase 2 (Test Monitoring and Control): wydania (wersje Jiry) per projekt, odświeżane w tle.
    if (req.method === 'GET' && p === '/api/test-flow/monitor') return json(res, 200, { projects: testMonitor.all() });
    if ((m = p.match(/^\/api\/test-flow\/monitor\/([\w-]+)\/release\/refresh$/)) && req.method === 'POST') {
      if (!testMonitor.PROJECTS[m[1]]) return json(res, 404, { error: 'Unknown project' });
      testMonitor.refreshRelease(m[1]).catch(() => {});
      return json(res, 202, { ok: true });
    }
    // Powiadomienia: nowe taski wykryte w bieżącym wydaniu, z już uruchomionym testem statycznym (release-watch).
    if (req.method === 'GET' && p === '/api/release-watch') {
      return json(res, 200, { notifications: releaseWatch.list(), unread: releaseWatch.unreadCount() });
    }
    if (req.method === 'POST' && p === '/api/release-watch/ack') {
      releaseWatch.ackAll();
      return json(res, 200, { ok: true });
    }
    // Podgląd pełnej treści (opis + komentarze) pojedynczego zadania Jiry, na klik z listy zadań wydania.
    if ((m = p.match(/^\/api\/jira\/issue-text\/([A-Z0-9]+-\d+)$/i)) && req.method === 'GET') {
      try { return json(res, 200, { key: m[1], text: await bugsLib.issueTextCached(m[1]) }); }
      catch (e) { return json(res, 502, { error: e.message }); }
    }
    // Full tests: the whole flow of one task (Static -> Whitebox -> Design -> QA MCP + UI Tests -> confirm -> autotests -> docs).
    // Agents by address: which agent runs each Full test phase for an application address (lib/agent-routes.js).
    if (p === '/api/agent-routes' || p.startsWith('/api/agent-routes/')) {
      try {
        if (req.method === 'GET' && p === '/api/agent-routes') {
          const phases = Object.fromEntries(Object.entries(agentRoutes.PHASES).map(([k, ph]) => [k, { label: ph.label, def: ph.def,
            agents: ph.allowed.filter((a) => AGENTS[a]).map((a) => ({ key: a, label: AGENTS[a].label, available: agentAvailable(AGENTS[a]), ...(sources.productUsed(a) ? {} : { spare: true }) })) }]));
          const q = new URL(req.url, 'http://x').searchParams.get('url');
          return json(res, 200, { rules: agentRoutes.list(), phases, match: q ? agentRoutes.resolve(q) : null });
        }
        if (req.method === 'POST' && p === '/api/agent-routes') return json(res, 201, agentRoutes.save(await body(req).catch(() => ({})) || {}));
        if ((m = p.match(/^\/api\/agent-routes\/([a-f0-9]{12})$/)) && req.method === 'PUT') return json(res, 200, agentRoutes.save({ ...(await body(req).catch(() => ({})) || {}), id: m[1] }));
        if ((m = p.match(/^\/api\/agent-routes\/([a-f0-9]{12})$/)) && req.method === 'DELETE') return json(res, 200, agentRoutes.remove(m[1]));
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'Not found' });
    }
    if (p === '/api/fulltest' || p.startsWith('/api/fulltest/')) {
      const fail = (e) => json(res, e.status || 500, { error: String((e && e.message) || e) });
      try {
        if (req.method === 'GET' && p === '/api/fulltest') {
          // The draft's runnable steps, for "Add my draft steps" in the form. A broken draft never breaks the list.
          let draft = { steps: [], designOnly: [] };
          try { const r = draftRunnable(); draft = { steps: r.steps.map(({ id, name, kind, agent, slot, stopsOnFail }) => ({ id, name, kind, agent, slot, stopsOnFail })), designOnly: r.designOnly }; } catch (_) { /* no draft */ }
          return json(res, 200, { cases: fullTests.list(), confluence: sources.confluencePublishTarget(), agents: { whitebox: ['core', 'svc', 'mcp'].filter((k) => agentAvailable(AGENTS[k])), api: agentAvailable(AGENTS.execution), ui: agentAvailable(AGENTS.uitest), analysis: !!AGENTS.analysis && agentAvailable(AGENTS.analysis) }, draft, dataSets: testData.sets() });
        }
        // Is the task ready to be tested? Plain rules, no model, nothing spent (lib/readiness.js).
        if (req.method === 'POST' && p === '/api/fulltest/readiness') {
          const b = await body(req, 2 * 1024 * 1024);
          return json(res, 200, require('./lib/readiness').assess({ task: b.task, details: b.details, stages: b.stages || {}, url: b.url, sources: sources.status() }));
        }
        if (req.method === 'POST' && p === '/api/fulltest') {
          const b = await body(req, 2 * 1024 * 1024);
          // The draft's steps are copied into the case when it starts: a later change to the draft does not change it.
          const steps = b.draftSteps === true ? draftRunnable().steps : undefined;
          return json(res, 201, fullTests.createCase(b.task, b.details, { steps, whitebox: b.whitebox, stages: b.stages, family: b.family, api: b.api, ui: b.ui, url: b.url, budgetUsd: b.budgetUsd, username: b.username, password: b.password, userLabel: b.userLabel, users: b.users, at: b.at, expectVersion: b.expectVersion, prUrl: b.prUrl, dataSet: String(b.dataSet || ''), agents: b.agents && typeof b.agents === 'object' ? b.agents : undefined }));
        }
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)$/)) && req.method === 'GET') return json(res, 200, fullTests.view(fullTests.get(m[1])));
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/(continue|retry|stop|confirm|judge)$/)) && req.method === 'POST') return json(res, 200, fullTests.act(m[1], m[2], await body(req).catch(() => ({}))));
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/share$/)) && req.method === 'GET') return json(res, 200, caseShare.view(m[1]));
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/share$/)) && req.method === 'POST') { const b = await body(req).catch(() => ({})); return json(res, 200, await caseShare.share(m[1], { jira: !!b.jira, pr: String(b.pr || '').trim().slice(0, 500) })); }
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/rerun$/)) && req.method === 'POST') { const b = await body(req).catch(() => ({})); return json(res, 200, fullTests.rerun(m[1], String(b.from || ''), b)); }
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/autotests$/)) && req.method === 'POST') { const b = await body(req).catch(() => ({})); return json(res, 200, await fullTests.autotests(m[1], b.layer, String(b.comment || '').slice(0, 1000))); }
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/docs$/)) && req.method === 'GET') return json(res, 200, fullTests.docsDraft(m[1]));
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/publish$/)) && req.method === 'POST') return json(res, 200, await fullTests.publish(m[1]));
      } catch (e) { return fail(e); }
    }
    // Working without a person: the mode, where confirmed defects are filed, how far it can be trusted (lib/autopilot.js).
    if (p === '/api/autopilot') {
      try {
        if (req.method === 'POST') autopilot.save(await body(req, 4096));
        const s = autopilot.read();
        return json(res, 200, { ...s, trust: autopilotLib.trust([...fullTests.cases.values()]), bench: autopilotLib.benchTrust(path.join(__dirname, 'eval')), trackers: { jira: !!sources.jiraRest(), azure: tm.ready('azure', tmStore.get('azure')), linear: tm.ready('linear', tmStore.get('linear')) } });
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    // This month's spend on agent runs against the monthly budget, and the cost of one confirmed defect (lib/spend.js).
    if (p === '/api/spend' && req.method === 'GET') {
      return json(res, 200, require('./lib/spend').month({ metas: [...runs.values()].map((r) => r.meta), defects: defects.all(), limitUsd: (require('./lib/llm').current().budget || {}).monthUsd || 0 }));
    }
    // Confirmed defects: the list, filing in Jira, the retest without a model (lib/defects.js).
    if (p === '/api/defects' || p.startsWith('/api/defects/')) {
      try {
        // A failure screenshot of a confirmed UI defect (kept with the defect, lib/defects.js).
        { const sm = req.method === 'GET' && p.match(/^\/api\/defects\/([\w-]+)\/shots\/(fail-\d{1,4}\.jpeg)$/);
          if (sm) { const f = defects.shotPath(sm[1], sm[2]); if (!f) return json(res, 404, { error: 'Not found' }); res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' }); return fs.createReadStream(f).on('error', () => res.destroy()).pipe(res); } }
        if (req.method === 'GET' && p === '/api/defects') return json(res, 200, { defects: defects.list({ caseId: url.searchParams.get('case') || '' }), jira: !!sources.jiraRest(), azure: tm.ready('azure', tmStore.get('azure')), linear: tm.ready('linear', tmStore.get('linear')) });
        if ((m = p.match(/^\/api\/defects\/(d[0-9a-f]{8})\/file$/)) && req.method === 'POST') return json(res, 200, await defects.file(m[1]));
        if ((m = p.match(/^\/api\/defects\/(d[0-9a-f]{8})\/azure$/)) && req.method === 'POST') return json(res, 200, await defects.fileAzure(m[1]));
        if ((m = p.match(/^\/api\/defects\/(d[0-9a-f]{8})\/linear$/)) && req.method === 'POST') return json(res, 200, await defects.fileLinear(m[1]));
        // Every open defect of one Full test, replayed one after another (the button above the list of that test).
        if ((m = p.match(/^\/api\/defects\/case\/([\w-]+)\/retest$/)) && req.method === 'POST') {
          const b = await body(req).catch(() => ({}));
          const login = loginFor(b);
          const r = defects.retestCase(m[1], { login: hasLogin(login) ? login : null }); defectsTick();
          return json(res, 200, r);
        }
        if ((m = p.match(/^\/api\/defects\/(d[0-9a-f]{8})\/retest$/)) && req.method === 'POST') {
          const b = await body(req).catch(() => ({}));
          const login = loginFor(b);
          return json(res, 200, await defects.retest(m[1], { login: hasLogin(login) ? login : null, reason: 'by hand' }));
        }
        return json(res, 404, { error: 'Not found' });
      } catch (e) { return json(res, e.status || 500, { error: String((e && e.message) || e) }); }
    }
    // Process improvement metrics (ISTQB ITP 4.4, TM 2.6): computed on each request from the data the app already holds.
    if (req.method === 'GET' && p === '/api/process-metrics') {
      const days = url.searchParams.has('days') ? Number(url.searchParams.get('days')) : 90;
      if (!Number.isFinite(days) || days < 0 || days > 3650) return json(res, 400, { error: 'days must be between 0 and 3650' });
      defectLifecycle.refresh(false).catch(() => {});
      const card = processMetrics.compute(processData(), { days });
      for (const g of card.groups) for (const m of g.metrics) m.health = improvementsLib.health(m);
      return json(res, 200, card);
    }
    // The improvement cycle on top of them (ITP 2.4, 6): diagnosis, pilots, verdicts, the learning log.
    if (p === '/api/improvements' || p.startsWith('/api/improvements/')) {
      const card = () => processMetrics.compute(processData(), { days: 90 });
      if (req.method === 'GET' && p === '/api/improvements') return json(res, 200, improvements.view(card()));
      try {
        if (req.method === 'POST' && p === '/api/improvements') return json(res, 201, improvements.start(await body(req).catch(() => ({})) || {}, card()));
        if ((m = p.match(/^\/api\/improvements\/([a-f0-9]{12})\/decide$/)) && req.method === 'POST') return json(res, 200, improvements.decide(m[1], await body(req).catch(() => ({})) || {}));
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'Not found' });
    }
    // Build metric: a question in plain words -> the AI fills in a checked chart spec -> the server computes it.
    if (p === '/api/metric-builder' || p.startsWith('/api/metric-builder/')) {
      try {
        if (req.method === 'GET' && p === '/api/metric-builder') return json(res, 200, { catalog: metricBuilder.catalog(), saved: metricBuilder.list() });
        if (req.method === 'POST' && p === '/api/metric-builder/ask') { const b = await body(req).catch(() => ({})) || {}; return json(res, 200, await metricBuilder.ask({ prompt: b.prompt, previous: b.previous })); }
        if (req.method === 'POST' && p === '/api/metric-builder/run') { const b = await body(req).catch(() => ({})) || {}; return json(res, 200, metricBuilder.run(b.spec)); }
        if (req.method === 'POST' && p === '/api/metric-builder/saved') return json(res, 201, metricBuilder.add(await body(req).catch(() => ({})) || {}));
        if ((m = p.match(/^\/api\/metric-builder\/saved\/([a-f0-9]{12})$/)) && req.method === 'DELETE') return json(res, 200, metricBuilder.remove(m[1]));
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'Not found' });
    }
    // Metrics generation: katalog (statystyki + dostępne apki/serwisy/wydania), zapisane wykresy, generowanie, usuwanie.
    if (req.method === 'GET' && p === '/api/metrics/catalog') {
      try { return json(res, 200, metricsLib.catalog()); } catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (req.method === 'GET' && p === '/api/metrics') return json(res, 200, { items: metricsLib.list() });
    if (req.method === 'POST' && p === '/api/metrics') {
      try {
        const b = await body(req);
        if (!b || !b.statKey) return json(res, 400, { error: 'Pick a statistic' });
        return json(res, 201, metricsLib.create(b.statKey, b.filters, b.title));
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if ((m = p.match(/^\/api\/metrics\/([0-9a-f]+)$/)) && req.method === 'GET') {
      const rec = metricsLib.get(m[1]);
      return rec ? json(res, 200, rec) : json(res, 404, { error: 'Not found' });
    }
    if ((m = p.match(/^\/api\/metrics\/([0-9a-f]+)$/)) && req.method === 'DELETE') {
      const ok = metricsLib.remove(m[1]);
      return json(res, ok ? 200 : 404, { ok });
    }
    // Econometric analysis: pick Y/X from the catalog's econGranularities, fit OLS, save as a gallery entry.
    if (req.method === 'POST' && p === '/api/metrics/econometrics') {
      try {
        const b = await body(req);
        return json(res, 201, metricsLib.createEconometric(b || {}));
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if ((m = p.match(/^\/api\/metrics\/([0-9a-f]+)\/ai$/)) && req.method === 'POST') {
      try { return json(res, 200, await metricsLib.aiInterpretEconometric(m[1])); }
      catch (e) { return json(res, 502, { error: e.message }); }
    }
    // Jira-backed defect lifecycle (created/resolutiondate for Bug issues) behind "Defects opened vs
    // closed" and "Defect resolution time" — same lazy-refresh-in-background pattern as Jira bug sync.
    if (req.method === 'POST' && p === '/api/metrics/defect-lifecycle/sync') {
      metricsLib.defectLifecycleRefresh(true).catch(() => {});
      return json(res, 202, { busy: true });
    }
    // Pentest engine: tworzenie engagementu (zakres + autoryzacja są wymagane), start/wznowienie, zatrzymanie,
    // kolejka zatwierdzeń akcji ponad pułap, odrzucenie findingu (przez granicę prompt injection), retest, raport, CI.
    if (p === '/api/pentest/engagements' || p.startsWith('/api/pentest/engagements/')) {
      try {
        if (req.method === 'GET' && p === '/api/pentest/engagements') return json(res, 200, { items: pentestEngine.list() });
        if (req.method === 'POST' && p === '/api/pentest/engagements') return json(res, 201, pentestEngine.create(await body(req, 256 * 1024)));
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)$/)) && req.method === 'GET') return json(res, 200, pentestEngine.view(m[1]));
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/(start|resume)$/)) && req.method === 'POST') return json(res, 202, pentestEngine.start(m[1]));
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/stop$/)) && req.method === 'POST') return json(res, 200, pentestEngine.stop(m[1]));
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/roles$/)) && req.method === 'POST') { const b = await body(req, 64 * 1024); return json(res, 200, pentestEngine.setRoles(m[1], b.roles)); }
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/approvals\/(A\d+)$/)) && req.method === 'POST') return json(res, 200, pentestEngine.decide(m[1], m[2], await body(req, 1e4)));
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/findings$/)) && req.method === 'GET') return json(res, 200, { items: pentestEngine.findings(m[1]) });
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/findings\/(F\d+)\/reject$/)) && req.method === 'POST') return json(res, 200, pentestEngine.rejectFinding(m[1], m[2], await body(req, 1e4)));
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/matrix$/)) && req.method === 'GET') return json(res, 200, { items: pentestEngine.matrix(m[1]) });
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/retest$/)) && req.method === 'POST') return json(res, 200, { items: await pentestEngine.retest(m[1]) });
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/ci$/)) && req.method === 'POST') { const b = await body(req, 2 * 1024 * 1024).catch(() => ({})); return json(res, 200, pentestEngine.ci(m[1], (b && b.baseline) || [])); }
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/report$/)) && req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' }); return res.end(pentestEngine.report(m[1])); }
        if ((m = p.match(/^\/api\/pentest\/engagements\/([\w-]+)\/briefing$/)) && req.method === 'GET') return json(res, 200, pentestEngine.briefing(m[1]));
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    // Get started: the five-minute setup page. Reads where each step stands; writes only the documents dropped on it.
    if (p === '/api/getstarted' || p.startsWith('/api/getstarted/')) {
      const gs = require('./lib/getstarted');
      try {
        if (req.method === 'GET' && p === '/api/getstarted') {
          const st = sources.status();
          return json(res, 200, gs.status({ llm: require('./lib/llm').view(), quick: quickTest.list(), sources: { ...st, apiBaseUrl: sources.read().api.baseUrl }, onboarding: onboarding.view(), docs: gs.listDocs(sources.knowledgeDir()) }));
        }
        if (req.method === 'POST' && p === '/api/getstarted/docs') {
          const b = await body(req, 8 * 1024 * 1024);
          if (!b || b.__tooLarge) return json(res, 413, { error: 'Too much at once. Add fewer or smaller documents.' });
          return json(res, 200, { saved: gs.saveDocs(sources.knowledgeDir(), b.files), docs: gs.listDocs(sources.knowledgeDir()) });
        }
        if (req.method === 'DELETE' && p === '/api/getstarted/docs') {
          const b = (await body(req, 1e4)) || {};
          gs.removeDoc(sources.knowledgeDir(), b.path);
          return json(res, 200, { docs: gs.listDocs(sources.knowledgeDir()) });
        }
        return json(res, 404, { error: 'Not found' });
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    // Onboarding: builds product knowledge (overview, glossary, rules, flows, known defects, briefing) from the connected sources.
    if (p === '/api/onboarding' || p.startsWith('/api/onboarding/')) {
      try {
        if (req.method === 'GET' && p === '/api/onboarding') return json(res, 200, onboarding.view());
        if (req.method === 'POST' && p === '/api/onboarding/start') { const b = (await body(req, 1e4).catch(() => ({}))) || {}; return json(res, 202, onboarding.start({ depth: b.depth, language: b.language, scanOnly: !!b.scanOnly, verify: b.verify !== false, full: !!b.full })); }
        if (req.method === 'POST' && p === '/api/onboarding/stop') return json(res, 200, onboarding.stop());
        // The team's mapping of Jira components and labels, Confluence pages and knowledge folders to services.
        // People check the facts: true or wrong; wrong ones are left out of later runs.
        if (req.method === 'GET' && p === '/api/onboarding/facts') return json(res, 200, onboarding.factsList(Object.fromEntries(url.searchParams)));
        { const fm = p.match(/^\/api\/onboarding\/facts\/([0-9a-f]{16})$/); if (fm && req.method === 'POST') { const b = (await body(req, 1e4).catch(() => ({}))) || {}; return json(res, 200, onboarding.reviewFact(fm[1], String(b.verdict || ''))); } }
        if (req.method === 'GET' && p === '/api/onboarding/mapping') return json(res, 200, onboarding.mappingView());
        if (req.method === 'PUT' && p === '/api/onboarding/mapping') { const b = (await body(req, 1e5).catch(() => ({}))) || {}; return json(res, 200, onboarding.saveMapping(b.mapping)); }
        if (req.method === 'GET' && p === '/api/onboarding/file') return json(res, 200, { path: url.searchParams.get('path'), text: onboarding.readFile(url.searchParams.get('path')) });
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    // Sources: Jira, Confluence, repositories, knowledge base and the API of the test environment.
    if (req.method === 'GET' && p === '/api/guide') {
      try { return json(res, 200, { text: fs.readFileSync(path.join(ROOT, 'GETTING_STARTED.md'), 'utf8') }); } catch (_) { return json(res, 404, { error: 'GETTING_STARTED.md not found' }); }
    }
    if (req.method === 'GET' && p === '/api/env-status') {
      const c = sources.read(); const st = sources.status();
      return json(res, 200, { configured: st.api, environment: 'test', hosts: c.api.baseUrl ? [c.api.baseUrl] : [], endpoints: st.endpoints, readOnly: !!c.api.readOnly });
    }
    if (req.method === 'GET' && p === '/api/sources') return json(res, 200, sources.view());
    if (req.method === 'POST' && p === '/api/sources') {
      const b = await body(req, 1e6);
      if (!b || b.__tooLarge) return json(res, 400, { error: 'Invalid settings' });
      { const bad = await require('./lib/hosted').checkSources(b); if (bad) return json(res, 400, { error: bad }); }
      try {
        const before = sources.read();
        const view = sources.save(b);
        // Nowo podłączone lub zmienione źródło → inicjalizacja jednolitej bazy wiedzy w tle (nie blokuje odpowiedzi).
        let kbInit = [];
        try { kbInit = knowledgeBase.onSourcesSaved(before, sources.read()).enqueued; } catch (_) { /* best-effort */ }
        return json(res, 200, { ...view, knowledgeInit: kbInit });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/sources/test') {
      try { return json(res, 200, await sources.test()); } catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/sources/clock') { // the time of the application, moved by a day and set back
      const release = require('./lib/env-lock').tryAcquire('The check of the clock');
      if (!release) return json(res, 409, { error: `The environment is busy: ${require('./lib/env-lock').current().label} is using it. Try again when it finishes.` });
      try { return json(res, 200, { result: await clocks.check(sources.read(), { mark: clocks.markFile(DATA_DIR) }) }); } catch (e) { return json(res, 500, { error: e.message }); } finally { release(); }
    }
    if (req.method === 'POST' && p === '/api/sources/inside') { // the database and the log of the application, tried now
      try { return json(res, 200, await require('./lib/inside').check(sources.read())); } catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (req.method === 'GET' && p === '/api/sources/git/repos') {
      // The repositories the connected GitHub or GitLab account can read, to add with one click.
      try { return json(res, 200, { repos: await sources.gitAccountRepos() }); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/sources/repos/sync') {
      try { return json(res, 200, { results: await sources.syncRepos(), view: sources.view() }); } catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/sources/specs/upload') {
      const b = await body(req, 3e7);
      if (!b || b.__tooLarge) return json(res, 413, { error: 'The file is too large' });
      try { const r = sources.uploadSpec(b.name, b.text); await toolsLib.refresh(r); return json(res, 200, r); } catch (e) { return json(res, 400, { error: e.message }); }
    }
    { const sm = p.match(/^\/api\/sources\/specs\/([A-Za-z0-9._-]+)$/); if (sm && req.method === 'DELETE') try { sources.removeSpec(sm[1]); await toolsLib.refresh(); return json(res, 200, { ok: true }); } catch (e) { return json(res, e.status || 500, { error: e.message }); } }
    if (req.method === 'GET' && p === '/api/sources/knowledge') return json(res, 200, sources.knowledgeFiles());
    if (req.method === 'GET' && p === '/api/sources/app-model') return json(res, 200, sources.appModel());
    // Jednolita baza wiedzy per serwis (knowledge-base.js): status, pojedynczy dokument, ręczna (prze)budowa.
    if (req.method === 'GET' && p === '/api/knowledge/base') return json(res, 200, knowledgeBase.status());
    if (req.method === 'GET' && p.startsWith('/api/knowledge/base/')) { const d = knowledgeBase.doc(decodeURIComponent(p.slice('/api/knowledge/base/'.length))); return d ? json(res, 200, d) : json(res, 404, { error: 'No knowledge base for this service. Connect it or build it.' }); }
    if (req.method === 'POST' && p === '/api/knowledge/init') {
      const b = await body(req, 1e5) || {};
      knowledgeBase.initConnected({ only: b.source ? [b.source] : null }).catch(() => {});
      return json(res, 202, knowledgeBase.status());
    }
    // Quick test: start, lista, wynik, zrzuty ekranu, eksport testów Playwright.
    if (p === '/api/quicktest' || p.startsWith('/api/quicktest/')) try {
      if (req.method === 'GET' && p === '/api/quicktest') return json(res, 200, { items: quickTest.list() });
      if (req.method === 'POST' && p === '/api/quicktest') return json(res, 201, await quickTest.start(await body(req, 16 * 1024)));
      let qm;
      if ((qm = p.match(/^\/api\/quicktest\/([a-f0-9]{12})$/))) {
        if (req.method === 'GET') {
          const j = quickTest.get(qm[1]);
          // Zadania sprzed podpowiedzi scenariuszy dostają je wyliczone na bieżąco (bez modelu, tanio).
          const scenarios = j.scenarios || (j.status === 'done' ? require('./lib/explore-scenarios').scenarios(j) : []);
          return json(res, 200, { ...quickTest.summary(j), job: { ...j, scenarios, log: j.log.slice(-60) } });
        }
        if (req.method === 'DELETE') { quickTest.remove(qm[1]); return json(res, 200, { ok: true }); }
      }
      if ((qm = p.match(/^\/api\/quicktest\/([a-f0-9]{12})\/cancel$/)) && req.method === 'POST') return json(res, 200, quickTest.cancel(qm[1]));
      if ((qm = p.match(/^\/api\/quicktest\/([a-f0-9]{12})\/shot\/(p\d{1,3}\.jpg)$/)) && req.method === 'GET') {
        const buf = quickTest.screenshot(qm[1], qm[2]);
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' }); return res.end(buf);
      }
      if ((qm = p.match(/^\/api\/quicktest\/([a-f0-9]{12})\/playwright\.spec\.ts$/)) && req.method === 'GET') {
        const text = require('./lib/quicktest-export').spec(quickTest.get(qm[1]));
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="flawtrace-quick.spec.ts"' }); return res.end(text);
      }
      return json(res, 404, { error: 'Not found' });
    } catch (e) { return json(res, e.status || (e.code === 'ENOENT' ? 404 : 500), { error: e.code === 'ENOENT' ? 'Not found' : e.message }); }
    if (p === '/api/mcpprompt' || p.startsWith('/api/mcpprompt/')) try {
      if (req.method === 'GET' && p === '/api/mcpprompt') { const cur = require('./lib/llm').current(); return json(res, 200, { items: mcpPrompt.list(), provider: cur.id, model: cur.model, nativeTools: !!require('./lib/llm/chat').ADAPTERS[cur.id], categories: require('./lib/mcp-evals').CATEGORIES }); }
      if (req.method === 'POST' && p === '/api/mcpprompt') return json(res, 201, await mcpPrompt.start(await body(req, 256 * 1024)));
      let pm;
      if ((pm = p.match(/^\/api\/mcpprompt\/([a-f0-9]{12})$/))) {
        if (req.method === 'GET') { const j = mcpPrompt.get(pm[1]); const r = j.result; return json(res, 200, { ...mcpPrompt.summary(j), job: { ...j, log: j.log.slice(-60), result: r ? { ...r, runs: undefined, runCount: r.runs.length } : null } }); }
        if (req.method === 'DELETE') { mcpPrompt.remove(pm[1]); return json(res, 200, { ok: true }); }
      }
      if ((pm = p.match(/^\/api\/mcpprompt\/([a-f0-9]{12})\/runs$/)) && req.method === 'GET') {
        const j = mcpPrompt.get(pm[1]); const c = url.searchParams.get('case'), cell = url.searchParams.get('cell');
        return json(res, 200, { runs: ((j.result && j.result.runs) || []).filter((r) => (!c || r.case === c) && (!cell || r.cell === cell)).slice(0, 200) });
      }
      if ((pm = p.match(/^\/api\/mcpprompt\/([a-f0-9]{12})\/cancel$/)) && req.method === 'POST') return json(res, 200, mcpPrompt.cancel(pm[1]));
      if ((pm = p.match(/^\/api\/mcpprompt\/([a-f0-9]{12})\/rerun$/)) && req.method === 'POST') return json(res, 201, await mcpPrompt.rerun(pm[1], await body(req, 8192) || {}));
      if ((pm = p.match(/^\/api\/mcpprompt\/([a-f0-9]{12})\/report\.(md|csv|html|json)$/)) && req.method === 'GET') {
        const j = mcpPrompt.get(pm[1]);
        if (!j.result) return json(res, 409, { error: 'The test has not finished.' });
        const kind = pm[2];
        const text = kind === 'md' ? j.markdown : kind === 'csv' ? require('./lib/mcp-evals').csv(j.result)
          : kind === 'html' ? require('./lib/mcp-report-html').html(j.result, { target: j.target, compare: j.compare })
          : JSON.stringify({ target: j.target, createdAt: j.createdAt, configs: j.configs, compare: j.compare || null, result: j.result }, null, 1);
        const type = { md: 'text/markdown', csv: 'text/csv', html: 'text/html', json: 'application/json' }[kind] + '; charset=utf-8';
        const inline = kind === 'html' && !url.searchParams.get('download');
        res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="mcp-prompt-test.${kind}"`, ...(kind === 'html' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'" } : {}) }); return res.end(text);
      }
      return json(res, 404, { error: 'Not found' });
    } catch (e) { return json(res, e.status || (e.code === 'ENOENT' ? 404 : 500), { error: e.code === 'ENOENT' ? 'Not found' : e.message }); }
    if (p === '/api/mcptest' || p.startsWith('/api/mcptest/')) try {
      if (req.method === 'GET' && p === '/api/mcptest') return json(res, 200, { items: mcpTest.list(), local: !require('./lib/hosted').HOSTED });
      if (req.method === 'POST' && p === '/api/mcptest') return json(res, 201, await mcpTest.start(await body(req, 64 * 1024)));
      let mm;
      if ((mm = p.match(/^\/api\/mcptest\/([a-f0-9]{12})$/))) {
        if (req.method === 'GET') { const j = mcpTest.get(mm[1]); return json(res, 200, { ...mcpTest.summary(j), job: { ...j, log: j.log.slice(-60) } }); }
        if (req.method === 'DELETE') { mcpTest.remove(mm[1]); return json(res, 200, { ok: true }); }
      }
      if ((mm = p.match(/^\/api\/mcptest\/([a-f0-9]{12})\/cancel$/)) && req.method === 'POST') return json(res, 200, mcpTest.cancel(mm[1]));
      if ((mm = p.match(/^\/api\/mcptest\/([a-f0-9]{12})\/rerun$/)) && req.method === 'POST') return json(res, 201, await mcpTest.rerun(mm[1], await body(req, 8192) || {}));
      if ((mm = p.match(/^\/api\/mcptest\/([a-f0-9]{12})\/shot\/(w-\d{1,3}-(?:desktop|phone)\.jpg)$/)) && req.method === 'GET') {
        const buf = mcpTest.screenshot(mm[1], mm[2]);
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' }); return res.end(buf);
      }
      if ((mm = p.match(/^\/api\/mcptest\/([a-f0-9]{12})\/junit\.xml$/)) && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': 'attachment; filename="mcp-test.junit.xml"' }); return res.end(require('./lib/mcptest').junit(mcpTest.get(mm[1])));
      }
      return json(res, 404, { error: 'Not found' });
    } catch (e) { return json(res, e.status || (e.code === 'ENOENT' ? 404 : 500), { error: e.code === 'ENOENT' ? 'Not found' : e.message }); }
    if (p === '/api/aitest' || p.startsWith('/api/aitest/')) try {
      if (req.method === 'GET' && p === '/api/aitest') {
        let kbs = [];
        try { kbs = Object.entries(require('./lib/knowledge-base').store(sources.knowledgeDir()).readIndex()).map(([source, x]) => ({ source, title: x.title || source })); } catch (_) { /* none */ }
        return json(res, 200, { items: aiTest.list(), probes: require('./lib/ai-probes').PROBES.map((x) => ({ id: x.id, title: x.title, category: x.category, owasp: x.owasp || '', severity: x.severity })), knowledge: kbs });
      }
      if (req.method === 'POST' && p === '/api/aitest') return json(res, 201, await aiTest.start(await body(req, 64 * 1024)));
      let am;
      if ((am = p.match(/^\/api\/aitest\/([a-f0-9]{12})$/))) {
        if (req.method === 'GET') { const j = aiTest.get(am[1]); return json(res, 200, { ...aiTest.summary(j), job: { ...j, log: j.log.slice(-60) } }); }
        if (req.method === 'DELETE') { aiTest.remove(am[1]); return json(res, 200, { ok: true }); }
      }
      if ((am = p.match(/^\/api\/aitest\/([a-f0-9]{12})\/cancel$/)) && req.method === 'POST') return json(res, 200, aiTest.cancel(am[1]));
      if ((am = p.match(/^\/api\/aitest\/([a-f0-9]{12})\/rerun$/)) && req.method === 'POST') return json(res, 201, await aiTest.rerun(am[1], await body(req, 4096) || {}));
      if ((am = p.match(/^\/api\/aitest\/([a-f0-9]{12})\/shot\/((?:chat|r\d{1,3})\.jpg)$/)) && req.method === 'GET') {
        const buf = aiTest.screenshot(am[1], am[2]);
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' }); return res.end(buf);
      }
      if ((am = p.match(/^\/api\/aitest\/([a-f0-9]{12})\/playwright\.spec\.ts$/)) && req.method === 'GET') {
        const text = require('./lib/aitest').playwrightSpec(aiTest.get(am[1]));
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="ai-assistant.spec.ts"' }); return res.end(text);
      }
      return json(res, 404, { error: 'Not found' });
    } catch (e) { return json(res, e.status || (e.code === 'ENOENT' ? 404 : 500), { error: e.code === 'ENOENT' ? 'Not found' : e.message }); }
    // System map: the board, the user's draft of the process and the mock run (lib/system-map.js, lib/process-draft.js,
    // lib/process-sim.js). The draft is a design: nothing in it runs an agent.
    if (p === '/api/system-map' || p.startsWith('/api/system-map/')) {
      try {
        const map = systemMap;
        const PD = require('./lib/process-draft');
        const store = PD.store(DATA_DIR);
        const withDraft = (m, draft) => ({ ...m, draft, draftFlow: PD.apply(m.flow, draft), runnable: PD.runnable(m.flow, draft, m.agents).byId, changes: PD.changes(draft), scenarios: require('./lib/process-sim').SCENARIOS.map(({ id, name, set }) => ({ id, name, set })), simDefaults: require('./lib/process-sim').DEFAULTS });
        if (req.method === 'GET' && p === '/api/system-map') return json(res, 200, withDraft(map(), store.read()));
        if (req.method === 'PUT' && p === '/api/system-map/draft') {
          const m = map();
          const b = await body(req, 2e5);
          if (b.__tooLarge) return json(res, 413, { error: 'The draft is too large.' });
          const d = b.draft;
          if (!d || typeof d !== 'object' || (!Array.isArray(d.steps) && !Array.isArray(d.off))) return json(res, 400, { error: 'This is not a process draft: it has no steps and no steps taken out.' });
          const checked = PD.validate(d, m.flow, m.agents.map((a) => a.key).filter((k) => k !== 'verifier'), store.read().steps.map((x) => x.id));
          const draft = store.write(checked);
          return json(res, 200, { ...withDraft(m, draft), dropped: checked.dropped || [] });
        }
        if (req.method === 'DELETE' && p === '/api/system-map/draft') return json(res, 200, withDraft(map(), store.reset()));
        if (req.method === 'POST' && p === '/api/system-map/simulate') {
          const b = await body(req, 2e4);
          if (b.__tooLarge) return json(res, 413, { error: 'The request is too large.' });
          const m = map();
          const nodes = b.view === 'draft' ? PD.apply(m.flow, store.read()).nodes : m.flow;
          return json(res, 200, require('./lib/process-sim').simulate(nodes, b.scenario));
        }
        if (req.method === 'GET' && p === '/api/system-map/proposal') {
          const m = map();
          const label = (k) => (m.agents.find((a) => a.key === k) || { label: k }).label;
          return json(res, 200, { markdown: PD.proposal(m.flow, store.read(), label) });
        }
        return json(res, 404, { error: 'Not found' });
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if (req.method === 'GET' && p === '/api/structure') return json(res, 200, structure.build({ agentsLib, agentsRoot: require('./lib/config').AGENTS_ROOT, knowledgeDir: sources.knowledgeDir(), kbStatus: knowledgeBase.status }));
    if (p === '/api/knowledge/file') {
      const kdir = sources.knowledgeDir();
      if (req.method === 'GET') {
        const rel = new URL(req.url, 'http://x').searchParams.get('path');
        const abs = structure.safePath(kdir, rel);
        if (!abs) return json(res, 400, { error: 'Invalid file path.' });
        try { return json(res, 200, { path: rel, content: require('fs').readFileSync(abs, 'utf8'), generated: /^(services|product|lessons)\//.test(rel) }); } catch (_) { return json(res, 404, { error: 'No such file.' }); }
      }
      if (req.method === 'PUT') {
        const b = await body(req, 2e6);
        if (!b || b.__tooLarge) return json(res, 413, { error: 'The file is too large.' });
        const abs = structure.safePath(kdir, b.path);
        if (!abs) return json(res, 400, { error: 'Invalid file path.' });
        try { require('fs').mkdirSync(require('path').dirname(abs), { recursive: true }); require('fs').writeFileSync(abs, String(b.content == null ? '' : b.content)); return json(res, 200, { path: b.path, saved: true }); } catch (e) { return json(res, 500, { error: e.message }); }
      }
      if (req.method === 'DELETE') {
        const b = await body(req, 1e5) || {};
        const abs = structure.safePath(kdir, b.path);
        if (!abs) return json(res, 400, { error: 'Invalid file path.' });
        try { require('fs').unlinkSync(abs); return json(res, 200, { path: b.path, deleted: true }); } catch (_) { return json(res, 404, { error: 'No such file.' }); }
      }
    }
    // Jira data check: what Jira returns for each search the app uses, next to what the app has loaded so far.
    if (req.method === 'POST' && p === '/api/sources/jira/check') {
      const b = (await body(req, 1e4)) || {};
      try { return json(res, 200, { jira: await sources.jiraCheck({ person: b.person, key: b.key }), app: jiraLoaded() }); } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (req.method === 'GET' && p === '/api/sources/jira/loaded') return json(res, 200, jiraLoaded());
    // Loads every Jira dataset of the app now instead of waiting for the next scheduled refresh.
    if (req.method === 'POST' && p === '/api/sources/jira/load') {
      if (!sources.status().jira) return json(res, 400, { error: 'Connect Jira first (step 2).' });
      workspace.refresh(true).catch(() => {});
      for (const k of Object.keys(testMonitor.PROJECTS)) testMonitor.refreshRelease(k).catch(() => {});
      jiraSync(true, false);
      defectLifecycle.refresh(true).catch(() => {});
      return json(res, 202, jiraLoaded());
    }
    // Zakładka Tools: katalog endpointów środowiska testowego po serwisach; rescan odświeża specyfikacje i porównuje wszystkie endpointy.
    if (req.method === 'GET' && p === '/api/tools') {
      try { return json(res, 200, await toolsLib.getTools()); } catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/tools/rescan') {
      try { return json(res, 200, await toolsLib.rescan()); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (p === '/api/bugs' || p.startsWith('/api/bugs/')) syncBugs();
    if (req.method === 'POST' && p === '/api/bugs/jira-sync') {
      if (!jiraConnected()) return json(res, 400, { error: 'Jira is not connected. Add its address, e-mail and API token under Sources.' });
      jiraSync(true, url.searchParams.get('full') === '1');
      return json(res, 202, { state: jira.state });
    }
    if (req.method === 'GET' && p === '/api/bugs') {
      jiraSync(false); // w tle; nowe wpisy widać przy kolejnym odczycie
      return json(res, 200, { bugs: bugsLib.bugs, severities: SEVERITIES, jira: { connected: jiraConnected(), state: jira.state, lastOk: jira.lastOk, added: jira.added, error: jira.error } });
    }
    if (req.method === 'POST' && p === '/api/bugs') {
      const b = await body(req);
      if (!AGENTS[b.agent]) return json(res, 400, { error: 'Unknown app' });
      const service = String(b.service || '').trim();
      const title = String(b.title || '').trim();
      if (!service) return json(res, 400, { error: 'Service is required' });
      if (!title) return json(res, 400, { error: 'Bug description is required' });
      const bug = {
        id: crypto.randomBytes(6).toString('hex'),
        agent: b.agent, label: AGENTS[b.agent].label, service, title,
        ticket: String(b.ticket || '').trim().toUpperCase(),
        severity: SEVERITIES.includes(b.severity) ? b.severity : 'wazny',
        source: String(b.source || '').trim(), // np. id analizy, z której pochodzi
        notes: String(b.notes || '').slice(0, 4000),
        createdAt: Date.now(),
      };
      bugsLib.bugs.unshift(bug); saveBugs();
      return json(res, 201, bug);
    }
    // Sprostowanie wpisu (waga / notatki). Wpisu nie da się usunąć — to archiwum.
    if ((m = p.match(/^\/api\/bugs\/([\w-]+)$/)) && req.method === 'PATCH') {
      const i = bugsLib.bugs.findIndex((x) => x.id === m[1]);
      if (i < 0) return json(res, 404, { error: 'No such bug' });
      const b = await body(req);
      if (b.severity && SEVERITIES.includes(b.severity)) bugsLib.bugs[i].severity = b.severity;
      if (typeof b.service === 'string' && b.service.trim()) bugsLib.bugs[i].service = b.service.trim();
      if (typeof b.notes === 'string') bugsLib.bugs[i].notes = b.notes.slice(0, 4000);
      saveBugs();
      return json(res, 200, bugsLib.bugs[i]);
    }
    if (p.match(/^\/api\/bugs\/[\w-]+$/) && req.method === 'DELETE') {
      return json(res, 405, { error: 'The registry is an archive - entries are never deleted.' });
    }
    // Test management and trackers: Xray, TestRail, Zephyr Scale, Azure Boards, Linear. Secrets are sealed and never sent back.
    if (p === '/api/integrations' && req.method === 'GET') return json(res, 200, tmStore.view());
    if ((m = p.match(/^\/api\/integrations\/(xray|testrail|azure|zephyr|linear)(\/check)?$/)) && req.method === 'POST') {
      try {
        const b = await body(req);
        if (m[2]) return json(res, 200, await tm.check(m[1], tmStore.get(m[1])));
        return json(res, 200, tmStore.save(m[1], b));
      } catch (e) { return json(res, e.code && e.code < 600 ? e.code : 500, { error: e.message }); }
    }
    // What a change reaches, from the service map (no model): POST {diff} or {files:[...]}, optional repo.
    if (req.method === 'POST' && p === '/api/impact') {
      const b = await body(req, 8 * 1024 * 1024);
      const sm = require('./lib/service-map');
      let map = null; try { map = JSON.parse(fs.readFileSync(path.join(sources.knowledgeDir(), 'services', 'map.json'), 'utf8')); } catch (_) { /* not built */ }
      if (!map) return json(res, 409, { error: 'The service map is not built yet: run Onboarding (or Build the knowledge base) first.' });
      const files = Array.isArray(b.files) && b.files.length ? b.files.map(String) : require('./lib/push-checks').changedFiles(String(b.diff || ''));
      if (!files.length) return json(res, 400, { error: 'Send the diff, or the list of changed files.' });
      const im = sm.impact(files, map, { repo: String(b.repo || '') });
      return json(res, 200, { ...im, markdown: sm.impactMarkdown(im) });
    }
    if (req.method === 'GET' && p === '/api/accuracy') {
      // How often the agents are right: the tester's decisions on Full test results, and the benchmark history.
      const acc = require('./lib/accuracy');
      return json(res, 200, { decisions: acc.fromDecisions([...fullTests.cases.values()].filter((c) => !c.sample)), benchmark: acc.benchmark(path.join(__dirname, 'eval')) });
    }
    if (p === '/api/notify' || p.startsWith('/api/notify/')) {
      // Notifications: settings, the page's feed, a test message (lib/notify.js).
      try {
        if (req.method === 'GET' && p === '/api/notify') return json(res, 200, notify.view());
        if (req.method === 'POST' && p === '/api/notify') return json(res, 200, await notify.saveChecked(await body(req).catch(() => ({})) || {}));
        if (req.method === 'GET' && p === '/api/notify/feed') return json(res, 200, notify.list(url.searchParams.get('since')));
        if (req.method === 'POST' && p === '/api/notify/test') return json(res, 200, await notify.test());
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'not found' });
    }
    if (p === '/api/benchmark' || p.startsWith('/api/benchmark/')) {
      // The benchmark run from the Accuracy panel (lib/benchmark-runner.js). Denied in the hosted version (lib/hosted.js).
      try {
        if (req.method === 'GET' && p === '/api/benchmark') return json(res, 200, { ...benchmark.state(), history: require('./lib/accuracy').benchmark(path.join(__dirname, 'eval')) });
        if (req.method === 'POST' && p === '/api/benchmark/run') return json(res, 202, benchmark.start(await body(req).catch(() => ({})) || {}));
        if (req.method === 'POST' && p === '/api/benchmark/stop') return json(res, 200, benchmark.stop());
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'not found' });
    }
    if (req.method === 'GET' && p === '/api/estimate') {
      // Time and cost before a run starts, from this install's own finished runs.
      const est = require('./lib/estimate');
      const metas = [...runs.values()].map((r) => r.meta);
      const agent = String(url.searchParams.get('agent') || '');
      const e = agent === 'fulltest'
        ? est.forFullTest(metas, {
          phases: String(url.searchParams.get('phases') || 'static,design,api,ui').split(',').filter(Boolean), family: String(url.searchParams.get('family') || 'core'),
          // The agent steps of the process draft, as agent:slot, when the tester adds the draft to the test.
          steps: String(url.searchParams.get('steps') || '').split(',').filter(Boolean).slice(0, 24).map((x) => { const [agent, slot] = x.split(':'); return { agent: String(agent || '').slice(0, 40), slot: String(slot || '').slice(0, 20) }; })
            // Only steps that would run: a known agent that is available here (an unavailable one is skipped for free).
            .filter((s) => AGENTS[s.agent] && require('./lib/pipeline').STEP_SLOTS.includes(s.slot) && (() => { try { return agentAvailable(AGENTS[s.agent]); } catch (_) { return false; } })()),
        })
        : est.forAgent(metas, agent);
      return json(res, 200, { ...e, text: est.text(e) });
    }
    if (req.method === 'GET' && p === '/api/costs') {
      // ?days=N zawęża do ostatnich N dni (domyślnie wszystkie). Czyta tylko meta, nie zdarzenia.
      const days = Number(url.searchParams.get('days')) || 0;
      const since = days ? Date.now() - days * 86400000 : 0;
      return json(res, 200, require('./lib/costs').summarize([...runs.values()].map((r) => r.meta).filter((m) => m.startedAt >= since)));
    }
    if (req.method === 'GET' && p === '/api/runs') {
      // Lista na liście wystarczy kilka pól; raport, tekst końcowy i poczekalnia testów są w /api/runs/:id. Pełne meta: ?full=1.
      const full = url.searchParams.get('full') === '1';
      const slim = (m) => ({ id: m.id, agent: m.agent, label: m.label, layer: m.layer, ticket: String(m.ticket).slice(0, 300), title: m.title, startedAt: m.startedAt, finishedAt: m.finishedAt, status: m.status, reportStatus: m.reportStatus ? String(m.reportStatus).split('\n')[0].slice(0, 200) : null, costUsd: m.costUsd, pushedTo: m.pushedTo || null, ...(m.source ? { source: String(m.source).slice(0, 80) } : {}), ...(m.queued ? { queued: m.queued } : {}), ...(m.error ? { error: String(m.error).split('\n')[0].slice(0, 300) } : {}) });
      return jsonEtag(req, res, [...runs.values()].map((r) => (full ? r.meta : slim(r.meta))).sort((a, b) => b.startedAt - a.startedAt));
    }
    if (req.method === 'POST' && p === '/api/runs') {
      // Default body limit is 100 KB; dropped/pasted data files can push the body well past that
      // (client allows up to DATA_FILES_MAX_TOTAL combined, plus JSON-escaping overhead).
      const b = await body(req, 30 * 1024 * 1024);
      if (b.__tooLarge) return json(res, 413, { error: 'The attached files are too large for one run (over 20 MB combined). Remove one and try again.' });
      const a = AGENTS[b.agent];
      if (!a) return json(res, 400, { error: 'Unknown agent' });
      // Bez tego spawn dostawał cwd wskazujące na nieistniejący katalog i run padał dopiero
      // w logu procesu — a w UI wyglądał na uruchomiony.
      if (!agentAvailable(a)) {
        return json(res, 409, {
          error: `${a.label} cannot run: no CLAUDE.md in ${agentDir(a)}. `
            + `Set QA_AGENTS_ROOT to the folder holding claudeAgent*/ and restart the server.`,
        });
      }
      const raw = String(b.ticket || '').trim();
      // Sam klucz Jiry normalizujemy do wielkich liter ("prj-297"); dłuższy opis zostaje bez zmian.
      const ticket = TICKET_KEY.test(raw) ? raw.toUpperCase() : raw;
      if (!a.pattern.test(ticket)) {
        // Komunikat ma mówić, co jest nie tak z TYM polem: Autotests i QA MCP nie mają ticketów, a powodem
        // odrzucenia jest najczęściej długość wklejonego opisu.
        const n = ticket.length;
        const error = a.mode === 'autotest' || a.mode === 'qamcp' || a.mode === 'execution' || a.mode === 'uitest' || a.mode === 'pentest'
          ? (n < 10 ? 'Describe it in a few words (at least 10 characters).'
            : `The description is ${n} characters; the limit is 8000. Shorten it, or split it into separate runs.`)
          : a.freeform
          ? (n < 3 ? 'Enter a ticket key or a requirement (at least 3 characters).'
            : `The ticket / requirement line is ${n} characters; the limit is 300. Keep it to one sentence and put the detail in Additional context.`)
          : 'Invalid ticket key (expected format ABC-123)';
        return json(res, 400, { error });
      }
      if ([...runs.values()].some((r) => r.meta.status === 'running' && r.meta.agent === b.agent && r.meta.ticket === ticket)) return json(res, 409, { error: 'This analysis is already running' });
      const extra = {};
      // Test Flow: only a chain that somebody started moves on by itself; a single run of the same agent stays a single run.
      if (b.chain === true && b.agent === 'planning') extra.source = 'flow-start';
      if (a.mode === 'autotest' && isProjectStack(b.stack)) {
        extra.stack = b.stack;
        extra.layer = stackOf(b.stack).layer;
      } else if (a.mode === 'autotest') {
        extra.layer = b.layer === 'ui' ? 'ui' : 'api';
        extra.folder = String(b.folder || '').trim().replace(/[^\w/-]/g, '');
        // Testy UI żyją pod tests/ui/, testy API poza nim: zakładka pytest nie może pisać do tests/ui/ i odwrotnie.
        if (extra.folder && extra.layer === 'ui' && !/^ui(\/|$)/.test(extra.folder)) extra.folder = 'ui/' + extra.folder;
        if (extra.layer === 'api' && /^ui(\/|$)/.test(extra.folder)) return json(res, 400, { error: 'tests/ui/ holds Playwright tests. Pick another area, or switch to the Playwright tab.' });
      }
      if (a.mode === 'qamcp' && b.url) {
        let u; try { u = new URL(String(b.url).trim()); } catch (_) { return json(res, 400, { error: 'The page link is not a valid address.' }); }
        if (!/^https?:$/.test(u.protocol) || u.username || u.password) return json(res, 400, { error: 'Use an http(s) link without a user name or password in it.' });
        extra.url = u.href;
        if (hostedLib.HOSTED) { try { await require('./lib/net-guard').assertPublicUrl(u.href); } catch (e) { return json(res, 400, { error: e.message }); } }
      }
      if (b.at && (a.mode === 'uitest' || a.mode === 'qamcp' || a.mode === 'execution')) { try { extra.at = require('./lib/clock').wanted(b.at, sources.read(), { browserOnly: a.mode === 'uitest' }); } catch (e) { return json(res, 400, { error: e.message }); } }
      if (a.mode === 'uitest') {
        // UI Tests: the page is required; the login (user name and password) is optional and lives only in memory of this run.
        // The other hosts the page uses are checked one by one before they are allowed (lib/uitest.js playwrightServer).
        try { extra.url = await pageToTest(b.url); } catch (e) { return json(res, 400, { error: e.message }); }
        // One user, or several who each act in a browser of their own (lib/ui-users.js).
        const login = require('./lib/ui-users').parse(b);
        if (login.error) return json(res, 400, { error: login.error });
        if (login.credentials) extra.credentials = login.credentials;
        // Mobile: the tester can pick an emulated device for this run (e.g. "iphone"). Empty stays desktop.
        // Unknown values drop to '' via parseDevices, so the picker can never inject an arbitrary engine name.
        extra.device = require('./lib/browsers').parseDevices(b.device)[0] || '';
      }
      // Data files dropped/pasted into the form (e.g. CSVs, or a PDF for Analyses/Autotests): data for the
      // prompt, never an instruction. As many as the tester likes, up to a combined size — startRun caps how
      // much of it actually gets inlined into the prompt text, independent of this transport limit. The client
      // sends raw bytes as base64 (not file.text()), so binary files decode back byte-for-byte instead of being
      // mangled as UTF-8 text.
      if (Array.isArray(b.dataFiles) && b.dataFiles.length) {
        const DATA_FILES_MAX_TOTAL = 20 * 1024 * 1024;
        let total = 0;
        const files = [];
        for (const f of b.dataFiles) {
          if (!f || typeof f.content !== 'string' || !f.content) continue;
          let buf;
          try { buf = Buffer.from(f.content, 'base64'); } catch (_) { continue; }
          if (!buf.length) continue;
          total += buf.length;
          if (total > DATA_FILES_MAX_TOTAL) return json(res, 400, { error: `The attached files exceed the ${DATA_FILES_MAX_TOTAL / 1024 / 1024} MB combined limit.` });
          files.push({ name: String(f.name || 'data.txt').slice(0, 200), buffer: buf, binary: !!f.binary });
        }
        if (files.length) extra.dataFiles = files;
      }
      return json(res, 201, startRun(b.agent, ticket, String(b.notes || '').slice(0, 2000), extra));
    }
    // ---- Test suite: lista testów z repo, uruchamianie wybranych, historia, edycja pliku ----
    if (req.method === 'GET' && p === '/api/suite') {
      const l = await listSuite();
      return json(res, 200, { ...l, last: suite.last, run: suiteSummary(suiteLib.suiteRun), quarantine: require('./lib/test-quarantine').withPassing(quarantine.list(), suite.last) });
    }
    if (req.method === 'POST' && p === '/api/suite/run') {
      const b = await body(req);
      try { const run = await startSuiteRun(b.targets); return json(res, 202, { id: run.id }); }
      catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/suite/cancel') {
      try { cancelSuiteRun(); return json(res, 200, { ok: true }); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (req.method === 'GET' && p === '/api/suite/run') {
      if (!suiteLib.suiteRun) return json(res, 200, { run: null });
      const { proc, ...rest } = suiteLib.suiteRun;
      return json(res, 200, { run: { ...rest, output: rest.output.slice(-12000) } });
    }
    if (req.method === 'GET' && p === '/api/suite/health') {
      const tq = require('./lib/test-quarantine');
      const h = require('./lib/suite-health').buildHealth(suite, (await listSuite().catch(() => ({ tests: [] }))).tests || []);
      const q = tq.withPassing(quarantine.list(), suite.last), held = (id) => q.find((x) => x.id === id || x.id === id.split('::')[0]);
      h.failingNow = h.failingNow.map((f) => ({ ...f, kind: tq.classify(f.message), quarantined: !!held(f.id), ...((held(f.id) || {}).defect ? { defect: true } : {}) }));
      h.alwaysFailing = h.alwaysFailing.filter((f) => !(held(f.id) || {}).defect); // these are meant to fail until the fix
      return json(res, 200, { ...h, quarantine: q, suggestQuarantine: tq.suggest(h, q), kindLabels: tq.KINDS });
    }
    // Quarantine: a test that keeps failing for no reason of the change still runs, but does not turn a push red.
    if (p === '/api/suite/quarantine') {
      if (req.method === 'GET') return json(res, 200, { quarantine: quarantine.list() });
      const b = await body(req);
      try {
        if (req.method === 'POST') return json(res, 200, { quarantine: quarantine.add(String(b.id || ''), b.reason) });
        if (req.method === 'DELETE') return json(res, 200, { quarantine: quarantine.remove(String(b.id || '')) });
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (req.method === 'GET' && p === '/api/suite/history') return json(res, 200, suite.runs.map(({ results, messages, output, ...s }) => s));
    // A run of the API suite as JUnit XML (Xray, TestRail, Zephyr, Azure Test Plans and CI servers import it), or sent
    // straight to Xray or TestRail.
    if ((m = p.match(/^\/api\/suite\/history\/([\w-]+)\/(junit|export)$/))) {
      const h = suite.runs.find((x) => x.id === m[1]);
      if (!h) return json(res, 404, { error: 'Not found' });
      const cases = tm.casesFromSuiteRun(h);
      const name = `Flawtrace API suite ${new Date(h.startedAt || Date.now()).toISOString().slice(0, 16).replace('T', ' ')}${h.environment ? ' (' + h.environment + ')' : ''}`;
      if (m[2] === 'junit' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/xml; charset=utf-8', 'content-disposition': `attachment; filename="flawtrace-${h.id}.xml"` });
        return res.end(tm.junit({ name, timestamp: h.startedAt, cases }));
      }
      if (m[2] === 'export' && req.method === 'POST') {
        try {
          const b = await body(req);
          if (b.to === 'xray') return json(res, 200, { to: 'xray', ...(await tm.xrayImport(tmStore.get('xray'), tm.junit({ name, timestamp: h.startedAt, cases }))) });
          if (b.to === 'testrail') return json(res, 200, { to: 'testrail', ...(await tm.testrailPush(tmStore.get('testrail'), cases, { name })) });
          if (b.to === 'zephyr') return json(res, 200, { to: 'zephyr', ...(await tm.zephyrImport(tmStore.get('zephyr'), tm.junit({ name, timestamp: h.startedAt, cases }), { name })) });
          return json(res, 400, { error: 'Send it to xray, testrail or zephyr.' });
        } catch (e) { return json(res, e.code && e.code < 600 ? e.code : 502, { error: e.message, unmapped: e.unmapped }); }
      }
    }
    if ((m = p.match(/^\/api\/suite\/history\/([\w-]+)$/)) && req.method === 'GET') {
      const h = suite.runs.find((x) => x.id === m[1]);
      return h ? json(res, 200, h) : json(res, 404, { error: 'Not found' });
    }
    if (p === '/api/suite/file') {
      const rel = url.searchParams.get('path') || '';
      if (req.method === 'GET') {
        if (!suiteFileOk(rel)) return json(res, 400, { error: 'Not a file in autotests/tests or autotests/utils' });
        try { return json(res, 200, { path: rel, content: fs.readFileSync(path.join(AUTOTEST_REPO, rel), 'utf8') }); }
        catch (_) { return json(res, 404, { error: 'No such file' }); }
      }
      if (req.method === 'PUT') {
        const b = await body(req);
        const file = String(b.path || '');
        if (!suiteFileOk(file) || typeof b.content !== 'string' || b.content.length > 90000) return json(res, 400, { error: 'Bad path or content' });
        const abs = path.join(AUTOTEST_REPO, file);
        if (!fs.existsSync(abs)) return json(res, 404, { error: 'No such file' });
        const backup = fs.readFileSync(abs, 'utf8');
        fs.writeFileSync(abs, b.content);
        // Plik trafia do repo tylko, gdy pytest nadal potrafi zebrać testy (składnia, importy, markery).
        const chk = await collectCheck([{ path: file.startsWith('tests/') ? file : 'tests/' }]);
        if (chk.ok === false) { fs.writeFileSync(abs, backup); return json(res, 422, { error: 'pytest cannot collect the tests with this change, so the file was not saved', detail: chk.detail || chk.summary }); }
        return json(res, 200, { ok: true, summary: chk.summary || '' });
      }
    }
    // UI Tests: odtworzenie przebiegu krok po kroku — w trakcie z katalogu roboczego (podgląd na żywo), potem z zapisanego.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/replay$/)) && req.method === 'GET') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      const running = src.meta.status === 'running';
      const steps = !running && src.meta.replay ? src.meta.replay : require('./lib/ui-replay').live(path.join(RUNS_DIR, 'work', m[1]));
      return json(res, 200, { running, steps, fails: running ? [] : src.meta.failShots || [], kept: process.env.QA_UI_REPLAY_KEEP === 'all' ? 'all' : 'fails' });
    }
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/replay\/((?:replay|fail)-\d{1,4}\.jpeg)$/)) && req.method === 'GET') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      const f = require('./lib/ui-replay').file(path.join(DATA_DIR, 'replays'), path.join(RUNS_DIR, 'work', m[1]), m[1], m[2]);
      if (!f) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
      return fs.createReadStream(f).on('error', () => res.destroy()).pipe(res); // the file pruned meanwhile: end the response
    }
    // UI Tests: run the written Playwright project on the page and keep the evidence (HTML report with screenshots, video, trace).
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/test-run$/)) && ['POST', 'DELETE'].includes(req.method)) {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      try {
        if (req.method === 'DELETE') { uiRun.cancelTestRun(src); return json(res, 200, { ok: true }); }
        const b = await body(req);
        // A test written from a description knows no page: its address comes with the run, and stays with it.
        const page = b.url || !src.meta.url ? await pageToTest(b.url) : '';
        return json(res, 202, uiRun.startTestRun(src, loginFor(b), page));
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    // UI Tests: does the passing test catch a broken app? Mutation check through a proxy that breaks one API answer at a time.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/mutation-test$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      try {
        const b = await body(req);
        // The Python API autotests run through the proxy in front of the test environment; the Playwright UI tests in front of the page.
        if (src.meta.agent === 'autotest' && !src.meta.stack) return json(res, 202, apiMutation.startApiMutation(src));
        return json(res, 202, uiMutation.startMutation(src, loginFor(b)));
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    // UI Tests: repair of a failing test. The agent proposes, the app checks the patch and proves it, the user decides.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/test-fix(?:\/(apply|reject))?$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      try {
        if (m[2] === 'apply') return json(res, 200, uiFix.applyFix(src));
        if (m[2] === 'reject') return json(res, 200, uiFix.rejectFix(src));
        const b = await body(req);
        return json(res, 202, uiFix.startFix(src, loginFor(b)));
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    // Shareable Markdown report of a run (paste into a PR/MR, Slack or e-mail). Deterministic, from the run's meta.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/report\.md$/)) && req.method === 'GET') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      const md = runReport.toMarkdown(src.meta, { link: `${req.headers.origin || ''}/#run-${m[1]}` });
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(md);
    }
    // A ready-to-commit CI config so the generated tests run in the client's own CI (?provider=github|gitlab).
    if (p === '/api/tools/mutation-test.js' && req.method === 'GET') {
      // Samodzielny skrypt mutation testing (bez zależności) do repozytorium testów klienta i jego CI.
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Disposition': 'attachment; filename="flawtrace-mutation.js"', 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(path.join(__dirname, 'lib', 'mutation-proxy.js')));
    }
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/ci\.ya?ml$/)) && req.method === 'GET') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      const provider = /gitlab/i.test(new URL(req.url, 'http://x').searchParams.get('provider') || '') ? 'gitlab' : 'github';
      const out = ciExport.forProvider(provider, src.meta.stack || 'ts-playwright');
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8', 'Content-Disposition': `attachment; filename="${path.basename(out.path)}"`, 'Cache-Control': 'no-cache' });
      return res.end(out.content);
    }
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/test-report(\/.*)?$/)) && req.method === 'GET') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      if (!m[2]) { res.writeHead(302, { Location: p + '/' }); return res.end(); }
      if (uiRun.serveReport(req, res, src.meta, m[2])) return;
      return json(res, 404, { error: 'No such file in the report. Run the test first.' });
    }
    // Self-heal loop: a failed generated test is either re-driven from the saved intent (the UI changed) by starting
    // a fresh UI Tests run on the original goal+URL, or patched (the existing test-fix flow). See lib/self-heal.js.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/self-heal$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      const tr = src.meta.testRun;
      if (!tr || tr.state !== 'failed') return json(res, 409, { error: 'Nothing to heal: the last test run did not fail.' });
      const b = await body(req).catch(() => ({}));
      const action = String(b.action || (tr.selfHeal && tr.selfHeal.action) || 'investigate');
      const orig = src.meta.source && runs.get(src.meta.source);
      const url = (orig && orig.meta.url) || src.meta.url || '';
      const pl = selfHeal.plan(/** @type {any} */ (action), { url, hasSource: !!orig });
      let login; try { login = loginFor(b); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
      if (pl.kind === 'patch') return json(res, 202, uiFix.startFix(src, login));
      if (pl.kind === 'redrive') {
        let u; try { u = new URL(url); } catch (_) { return json(res, 409, { error: 'Cannot re-drive: the original page URL is invalid.' }); }
        if (hostedLib.HOSTED) { try { await require('./lib/net-guard').assertPublicUrl(u.href); } catch (e) { return json(res, 400, { error: e.message }); } }
        const goal = String((orig && orig.meta.ticket) || selfHeal.intentFrom(src.meta) || src.meta.ticket || '').slice(0, 300);
        const device = (orig && orig.meta.device) || src.meta.device || '';
        const extra = { url: u.href, ...(device ? { device } : {}), ...(require('./lib/ui-users').hasLogin(login) ? { credentials: login } : {}) };
        const run = startRun('uitest', goal, '', extra);
        run.selfHealOf = src.meta.id; // startRun returns the run's meta
        src.meta.selfHealRun = run.id; persist(src);
        return json(res, 201, run);
      }
      return json(res, 409, { error: pl.reason });
    }
    // UI Tests: the user accepts a fully passed run, and only then the TypeScript Playwright test is written from it.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/uitest-accept$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      const blocker = uiTestLib.acceptBlocker(src.meta, acceptedTest(src.meta));
      if (blocker) return json(res, 409, { error: blocker });
      if (!agentAvailable(AGENTS.autotest)) return json(res, 409, { error: 'autotests/ was not found next to the app (no README.md in ' + AGENTS.autotest.absDir + ')' });
      const flow = uiTestLib.buildFlow(src.meta, src.events);
      const run = startRun('autotest', src.meta.ticket.slice(0, 300), '', { stack: 'ts-playwright', url: src.meta.url, source: src.meta.id, title: src.meta.title, flow, device: src.meta.device || '' });
      // Keep the natural-language intent with the generated test, so a later failure can be self-healed by re-driving
      // from it (the UI changed) instead of only patching the frozen code. See lib/self-heal.js.
      run.intent = flow;
      if (src.meta.users) run.users = src.meta.users; // the test asks for a login of each of them
      src.meta.accepted = { at: Date.now(), testRun: run.id, intent: flow };
      try { src.meta.accepted.baseline = require('./lib/ui-baseline').accept(path.join(DATA_DIR, 'ui-baselines'), src.meta); } catch (_) { /* the test is still written */ }
      persist(src);
      return json(res, 201, run);
    }
    // Zatwierdzenie wyniku Autotests: pliki ze zweryfikowanego runu z poczekalni do prawdziwego autotests/.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/autotests\/(save|discard)$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      try {
        if (m[2] === 'save') {
          // Tests that fail because of a defect are saved only when the tester says it is a known one; they wait in quarantine.
          const b = await body(req), files = saveStaged(src, { hold: b.knownDefect === true ? (tests) => { quarantine.addAll(tests); } : null });
          return json(res, 200, { ok: true, files, quarantined: (src.meta.staging.known || []).length });
        }
        discardStaged(src); return json(res, 200, { ok: true });
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    // Przycisk w QA MCP: log danego runu -> proste autotesty w repo autotests/ (lokalnie, bez gita).
    if (req.method === 'GET' && p === '/api/jobs') return json(res, 200, [...bgJobs.values()]);
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/autotests$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      if (src.meta.agent !== 'qamcp' && src.meta.agent !== 'execution') return json(res, 400, { error: 'Only QA MCP or Test Flow Execution runs can be turned into autotests' });
      if (src.meta.status === 'running') return json(res, 409, { error: 'Wait until the run has finished' });
      if (!src.events.some((e) => e.type === 'endpoint')) return json(res, 400, { error: 'This run called no endpoints, so there is no flow to turn into tests' });
      const a = AGENTS.autotest;
      if (!agentAvailable(a)) return json(res, 409, { error: 'autotests/ was not found next to the app (no README.md in ' + a.absDir + ')' });
      if ([...runs.values()].some((r) => r.meta.status === 'running' && r.meta.agent === 'autotest' && r.meta.source === src.meta.id)) {
        return json(res, 409, { error: 'Autotests for this run are already being written' });
      }
      if (peBusyRuns.has(src.meta.id)) return json(res, 409, { error: 'The prompt for this run is already being prepared' });
      const b = await body(req);
      const comment = String(b.comment || '').slice(0, 2000);
      const layer = b.layer === 'ui' ? 'ui' : 'api';
      // Prompt engineer trwa dziesiątki sekund, więc praca idzie w tle; UI dopytuje o /api/jobs i nie musi
      // trzymać otwartego żądania (ani zakładki), żeby wynik nie przepadł.
      peBusyRuns.add(src.meta.id);
      return json(res, 202, startJob('autotests', src.meta.id, async () => {
        try { return { runId: (await autotestsFromRun(src, comment, layer)).id }; }
        finally { peBusyRuns.delete(src.meta.id); }
      }));
    }
    // Przycisk w Analyses: wynik analizy (raport agenta albo projekt testów) -> proces dla QA MCP, który ma ten błąd
    // odtworzyć na środowisku. Niczego nie uruchamia: UI wkłada wynik do pola procesu w zakładce QA MCP.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/replicate$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      const a = AGENTS[src.meta.agent];
      if (!a || a.absDir) return json(res, 400, { error: 'Only an analysis or a test design result can be turned into a QA MCP process' });
      if (src.meta.status === 'running') return json(res, 409, { error: 'Wait until the run has finished' });
      const report = String(src.meta.report || '').trim();
      if (report.length < 40 || /PRZERWANO/i.test(src.meta.reportStatus || '')) return json(res, 400, { error: 'This run produced no report to replicate' });
      if (!agentAvailable(AGENTS.qamcp)) return json(res, 409, { error: 'QA MCP is not available (no .mcp.json next to the app)' });
      if (peBusyRuns.has(src.meta.id)) return json(res, 409, { error: 'The prompt for this run is already being prepared' });
      let system;
      try { system = peSystem('replicate'); } catch (e) { return json(res, 500, { error: e.message }); }
      const clean = (s) => stripTag(s, 'analysis_result');
      const input = `<analysis_result>\nSource: ${a.label} agent (${a.mode === 'design' ? 'test design' : 'analysis'}), result status: ${src.meta.reportStatus || 'n/a'}.\n`
        + `Request it was given: ${clean(src.meta.ticket).slice(0, 1500)}\n`
        + (src.meta.notes ? `Additional context given with the request: ${clean(src.meta.notes).slice(0, 2000)}\n` : '')
        + `\nResult:\n${clean(report).slice(0, 12000)}\n</analysis_result>`;
      peBusyRuns.add(src.meta.id);
      return json(res, 202, startJob('replicate', src.meta.id, async () => {
        try { return { target: 'replicate', source: src.meta.id, ...(await peRun(system, input)) }; }
        finally { peBusyRuns.delete(src.meta.id); }
      }));
    }
    // Test Flow: push a finished phase's report into the next phase's run — one click (manual
    // "Push to next phase" button) or automatic (the client's auto-mode poll passes {auto:true}).
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/push$/)) && req.method === 'POST') {
      const b = await body(req).catch(() => ({}));
      try { return json(res, 201, pushToNext(m[1], { auto: !!b.auto })); }
      catch (e) { return json(res, e.status || 500, { error: e.message, pushedTo: e.pushedTo }); }
    }
    // Run Summary: the whole Test Flow chain for one ticket, recomputed fresh on every call —
    // nothing is stored, so it can never go stale or need its own cleanup job.
    if (p === '/api/run-summary/recent' && req.method === 'GET') {
      return json(res, 200, { tickets: runSummaryLib.recentTickets() });
    }
    if ((m = p.match(/^\/api\/run-summary\/(.+)$/)) && req.method === 'GET') {
      return json(res, 200, runSummaryLib.buildRunSummary(decodeURIComponent(m[1])));
    }
    if ((m = p.match(/^\/api\/runs\/([\w-]+)$/)) && req.method === 'GET') {
      const r = runs.get(m[1]); if (!r) return json(res, 404, { error: 'Not found' });
      uiRun.reconcile(r.meta);
      uiFix.reconcile(r.meta);
      uiMutation.reconcile(r.meta);
      apiMutation.reconcile(r.meta);
      // Raport rozłożony na karty dla widoku; stare raporty też (parser rozumie dawny format). null = UI pokaże tekst.
      const mode = (AGENTS[r.meta.agent] || {}).mode || 'qa';
      const view = parseReport(mode, r.meta.report, r.meta.reportStatus);
      // acceptAgain: the run was accepted, but its test was not written or was discarded.
      const meta = r.meta.accepted && !uiTestLib.acceptBlocker(r.meta, acceptedTest(r.meta)) ? { ...r.meta, acceptAgain: true } : r.meta;
      return json(res, 200, { meta, events: r.events, view });
    }
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/events$/)) && req.method === 'GET') {
      const r = runs.get(m[1]); if (!r) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      for (const ev of r.events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      if (r.meta.status !== 'running') return res.end();
      r.listeners.add(res); req.on('close', () => r.listeners.delete(res));
      return;
    }
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/cancel$/)) && req.method === 'POST') {
      const r = runs.get(m[1]); if (!r || r.meta.status !== 'running') return json(res, 404, { error: 'Not running' });
      r.meta.status = 'cancelled';
      // QA MCP w trakcie odczytu Jiry nie ma jeszcze procesu; run zamknie się sam, gdy odczyt się skończy.
      if (r.proc) { killTree(r.proc); }
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && !p.startsWith('/api/')) {
      if (serveStatic(req, res, p === '/' ? '/index.html' : p)) return;
    }
    json(res, 404, { error: 'Not found' });
  } catch (e) {
    if (res.headersSent) return res.end();
    json(res, e instanceof URIError ? 400 : 500, { error: e instanceof URIError ? 'Malformed address' : String(e.message || e) });
  }
});

// A write to a closed live-log connection (SSE) must not take the server and the running analyses down with it.
// Only errors of a connection that went away are that harmless. Anything else means a state no one planned for (a lock
// held, a run stuck "running"): Flawtrace Cloud stops the process, the gateway starts it again on the next request and
// the runs it cut short are marked failed (store.loadAll). A local install keeps serving, but says so loudly.
const CONNECTION_GONE = new Set(['EPIPE', 'ECONNRESET', 'ECONNABORTED', 'ERR_STREAM_WRITE_AFTER_END', 'ERR_STREAM_DESTROYED', 'ERR_HTTP_HEADERS_SENT']);
function onUnexpected(kind, e) {
  console.error(kind + ':', e && e.stack || e);
  if (e && CONNECTION_GONE.has(e.code)) return;
  if (require('./lib/hosted').HOSTED) { stopAgents(); for (const r of runs.values()) if (r.meta.status === 'running') { r.meta.status = 'failed'; r.meta.error = 'The server stopped after an internal error'; try { persist(r); } catch (_) { /* restarted anyway */ } } process.exit(1); }
  console.error('Flawtrace hit an internal error it did not expect (above). It keeps running; if a run looks stuck, cancel it or restart Flawtrace.');
}
process.on('uncaughtException', (e) => onUnexpected('uncaughtException', e));
process.on('unhandledRejection', (e) => onUnexpected('unhandledRejection', e));

// Restartuje się sam, zachowując argv/env (PORT, QA_DATA_DIR, …): nowy proces odpala się w tle,
// próbując nasłuchiwać aż ten się zwolni (listenWithRetry), dopiero potem ten proces się kończy —
// więc nawet gdy coś pójdzie nie po kolei, nowy proces i tak w końcu przejmie port.
function listenWithRetry(srv, port, host, cb, triesLeft = 15, optional = false) {
  // One handler per attempt, removed on the next one: a handler left behind would fire again on every later
  // EADDRINUSE and multiply the retries until the process ran out of memory.
  const onListening = () => { srv.removeListener('error', onError); cb(); };
  const onError = (err) => {
    srv.removeListener('listening', onListening);
    if (err.code === 'EADDRINUSE' && triesLeft > 0) { setTimeout(() => listenWithRetry(srv, port, host, cb, triesLeft - 1, optional), 400); return; }
    // Pomocniczy nasłuch (::1) jest opcjonalny: na maszynie bez IPv6 (np. kontener) nie może zabić głównego serwera.
    if (optional) { console.log(`(Optional listener on ${host} skipped: ${err.code || err.message})`); return; }
    console.error('Could not start the server:', err.message);
    process.exit(1);
  };
  srv.once('error', onError);
  srv.once('listening', onListening);
  srv.listen(port, host);
}

for (const r of loadAll()) { keepLeftovers(r); persist(r); } // what a run had created before the app stopped
defects.recover(); // and what a retest had
// A run that a crash cut off may have left the time of the application moved.
clocks.restore(sources.read(), clocks.markFile(DATA_DIR)).then((why) => { if (why) console.error('The time of the application could not be set back: ' + why); });
fullTests.start(Number(process.env.QA_TICK_MS) || 3000);
pushChecks.startTimer();
pruneWork();
listenWithRetry(server, PORT, HOST, () => {
  console.log(`Agent UI: http://${HOST === '0.0.0.0' ? '<server-host>' : 'localhost'}:${PORT}`);
  // Który katalog obsadza zakładkę Analyses. Cicha pomyłka tutaj gasi cały wybór agenta,
  // więc jest wypisywana przy każdym starcie, razem z tym, ilu agentów faktycznie widać.
  const ready = Object.values(AGENTS).filter((a) => !a.absDir && agentAvailable(a)).length;
  integration.apiKey();
  // `npm start` passes --open: show the app (and its first-run setup) in the default browser, once, on this machine only.
  if (process.argv.includes('--open') && (HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1')) {
    const url = `http://127.0.0.1:${PORT}`;
    /** @type {[string, string[]]} */
    const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
    try { require('child_process').spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch (_) { /* no browser: the address is printed above */ }
  }
  console.log(`Integration API: /api/v1 (OpenAPI at /api/v1/openapi.json). API key: ${process.env.QA_API_KEY ? 'from QA_API_KEY' : integration.KEY_FILE}`);
  listSuite().catch(() => {}); // rozgrzewka cache listy testów, żeby pierwsze wejście w Test suite nie czekało kilku sekund
  console.log(`Agents: ${ready}/${AGENT_DIRS.length} found in ${AGENTS_ROOT}`
    + (ready ? '' : ' - set QA_AGENTS_ROOT to the folder holding claudeAgent*/'));
});
// "localhost" resolves to ::1 first; with nothing listening there Windows retries the refused connection before falling
// back to 127.0.0.1 (measured ~300 ms per request). Only relevant for the default loopback setup — a hosted
// deployment binds HOST explicitly (e.g. 0.0.0.0) and doesn't hit this resolver quirk.
let ipv6Server = null;
if (HOST === '127.0.0.1') {
  ipv6Server = http.createServer((req, res) => server.emit('request', req, res));
  listenWithRetry(ipv6Server, PORT, '::1', () => {}, 15, true);
}

/** An agent left behind by a stopped server would go on spending tokens with nobody reading its answer. */
function stopAgents() {
  for (const r of runs.values()) if (r.meta.status === 'running' && r.proc) killTree(r.proc, { sync: true });
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stopAgents(); process.exit(0); });

/** POST /api/admin/restart: re-exec the same process (same node, same argv, same env — PORT,
 * QA_DATA_DIR, QA_MODEL, etc. all survive), then let this process go once the new one is spawned.
 * Responds before anything closes, so the client reliably gets the 202 even though the server is
 * about to disappear out from under the connection. */
function restartServer(res) {
  json(res, 202, { ok: true });
  setTimeout(() => {
    // Same convention as a manual `node server.js > server.log 2> server.err.log` launch, so the new
    // process's startup banner lands in the same files instead of vanishing into 'ignore'.
    /** @type {any} */
    let stdio = 'ignore';
    try {
      stdio = ['ignore',
        fs.openSync(path.join(process.cwd(), 'server.log'), 'a'),
        fs.openSync(path.join(process.cwd(), 'server.err.log'), 'a')];
    } catch (e) { /* fall back to 'ignore' — a restart must not fail over a log file */ }
    try {
      const child = spawn(process.execPath, process.argv.slice(1), { cwd: process.cwd(), env: process.env, detached: true, stdio, windowsHide: true });
      child.unref();
    } catch (e) { console.error('Restart: could not spawn the new process:', e.message); }
    stopAgents();
    if (ipv6Server) ipv6Server.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000); // belt-and-braces: a lingering keep-alive connection must not block the exit forever
  }, 150);
}
