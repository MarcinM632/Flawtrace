// Lokalny UI do zlecania analiz agentom QA (claudeAgent / claudeAgentB / claudeAgentMcp).
// Zero zależności: node server.js  ->  http://localhost:4317
// Ten plik to tylko router HTTP; logika siedzi w lib/.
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
const sources = require('./lib/sources');
const { AGENTS_ROOT, AGENT_DIRS, AUTOTEST_REPO, DATA_DIR, HOST, MODEL, PORT, ROOT, RUNS_DIR, TICKET_KEY } = require('./lib/config');
const { chatBatteries, chatCases, parseAnalysis, parseDesign, parseReport } = require('./lib/report-format');
const { PE_TARGETS, autotestsFromRun, bgJobs, claudeOnce, parsePE, peBusyRuns, peRun, peSystem, startJob, stripTag, unknownToolsIn } = require('./lib/pe');
const { SEVERITIES, jira, jiraSync, saveBugs, syncBugs } = require('./lib/bugs');
const { loadAll, persist, runs } = require('./lib/store');
const uiTestLib = require('./lib/uitest');
const uiRun = require('./lib/ui-run');
const uiFix = require('./lib/ui-fix');
const uiMutation = require('./lib/ui-mutation');
const apiMutation = require('./lib/api-mutation');
const runReport = require('./lib/run-report');
const ciExport = require('./lib/ci-export');
const selfHeal = require('./lib/self-heal');
const environment = require('./lib/environment');
const { pruneWork, pushToNext, startRun } = require('./lib/run-agent');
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
const demo = require('./lib/demo').create({ dataDir: DATA_DIR, ci, hosted: require('./lib/hosted').HOSTED });
process.on('exit', () => { try { demo.stop(); } catch (_) { /* gone */ } });
const ciLimit = new Map(); // token id -> [timestamps]: reviews a pipeline may start per hour
const quickTest = require('./lib/quicktest').create({ dataDir: DATA_DIR, specsDir: () => sources.SPECS_DIR, knowledgeDir: () => sources.knowledgeDir() });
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
const fullTests = require('./lib/pipeline').create({
  callsOf,
  lessons: { record: (x) => lessonsLib.record(sources.knowledgeDir(), x) },
  dir: path.join(DATA_DIR, 'fulltests'), runs, AGENTS, agentAvailable, startRun, autotestsFromRun, persistRun: persist, uiTest: uiTestLib,
  sources, parseAnalysis, parseDesign, parseReport,
  cancelRun: (r) => { r.meta.status = 'cancelled'; if (r.proc) { killTree(r.proc); } },
});
// Checks on push: a push to GitHub/GitLab (webhook or the pipeline file) starts the agents a rule in CI/CD selects.
const pushChecks = require('./lib/push-checks').create({
  dataDir: DATA_DIR, workspaceId: ci.workspaceId, ci, fullTests, sources, repoPublish: require('./lib/repo-publish'),
  autotests: require('./lib/push-autotests').create({ autotestRepo: AUTOTEST_REPO, dataDir: DATA_DIR, suiteLib, uiRun: require('./lib/ui-run'), scrub: require('./lib/uitest').scrub }),
  publicUrl: () => String(process.env.QA_APP_URL || process.env.QA_PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, ''),
  caseSummary: (id) => {
    const c = fullTests.cases.get(id);
    if (!c) return null;
    const v = fullTests.view(c);
    const wr = v.stages.whitebox.runId && runs.get(v.stages.whitebox.runId);
    const white = wr && wr.meta.report ? parseAnalysis(String(wr.meta.report), '').cases.length : 0;
    const confirm = (v.confirm.items || []).length;
    const parts = [];
    for (const k of ['static', 'whitebox', 'design', 'api', 'ui']) { const s = v.stages[k]; if (s.status !== 'skipped') parts.push(`${k} ${s.status}${s.note ? ' (' + s.note + ')' : ''}`); }
    const text = (v.status === 'paused' ? `needs a decision in Flawtrace: ${(v.pause && v.pause.reason) || ''}; ` : '') + `agents: ${white} whitebox finding(s), ${confirm} result(s) to confirm; ` + parts.join(', ');
    return { status: v.status, problems: white + confirm, text, costUsd: v.costUsd };
  },
});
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
  apiAuth: () => { const a = sources.read().api || {}; return a.authValue ? { header: a.authHeader || 'Authorization', value: a.authValue } : null; },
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
  if (!lastStatic || lastStatic.status !== 'done') missing.push('Static test (CORE/SVC/mcp quick check) not done');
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
const runChatCache = new Map(); // run id -> { stamp, report, data }: wyniki czatu MCP w widoku runu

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
      if (hostedLib.blocked(req.method, p)) return json(res, 403, { error: 'This is not available in Flawtrace Cloud.' });
    }
    // Hosted: the gateway asks whether this customer's process is working, so it never stops one in the middle of a run.
    if (hostedLib.HOSTED && req.method === 'GET' && p === '/api/gateway/busy') {
      const busy = [...runs.values()].some((r) => r.meta.status === 'running') || fullTests.list().some((c) => c.status === 'running')
        || !!onboarding.view().running || [...bgJobs.values()].some((j) => j && j.status === 'running');
      return json(res, 200, { busy });
    }
    // Checks on push: GitHub/GitLab webhooks. They carry no CI token; the signature (GitHub) or secret (GitLab) is checked instead.
    if ((m = p.match(/^\/api\/ci\/hook\/([A-Za-z0-9_-]{1,40})\/(github|gitlab)$/))) {
      if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
      if (m[1] !== ci.workspaceId) return json(res, 404, { error: 'Not found' });
      const raw = await new Promise((ok) => { const ch = []; let n = 0; req.on('data', (c) => { n += c.length; if (n <= 25e6) ch.push(c); }); req.on('end', () => ok(n > 25e6 ? null : Buffer.concat(ch))); req.on('error', () => ok(null)); });
      if (!raw) return json(res, 413, { error: 'The webhook body is too large.' });
      try { return json(res, 202, await pushChecks.webhook(m[2], req.headers, raw)); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    // CI/CD: called by a pipeline with a CI token (Bearer), never with a browser session.
    if (p.startsWith('/api/ci/')) {
      const tok = ci.authenticate(req);
      if (!tok) return json(res, 401, { error: 'A valid CI token is required (Authorization: Bearer ftci_…). Create one in Flawtrace > CI/CD.' });
      if (req.method === 'GET' && p === '/api/ci/script') { res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(ciLib.script()); }
      if (req.method === 'POST' && p === '/api/ci/review') {
        const now = Date.now(), seen = (ciLimit.get(tok.id) || []).filter((t) => now - t < 3600000);
        if (seen.length >= 60) return json(res, 429, { error: 'Too many reviews from this token in the last hour.' });
        // The slot is taken before the body is read: parallel requests all see it and cannot slip past the limit.
        seen.push(now); ciLimit.set(tok.id, seen);
        const unreserve = () => { const i = seen.indexOf(now); if (i >= 0) seen.splice(i, 1); };
        const b = await body(req, 12e6);
        if (!b || b.__tooLarge) { unreserve(); return json(res, 413, { error: 'The change is too large to review (over 12 MB of diff).' }); }
        try { return json(res, 202, ci.submit(b, tok)); } catch (e) { unreserve(); return json(res, e.code || 500, { error: e.message }); }
      }
      // AI testing in a pipeline: an MCP server test, or a saved AI assistant test repeated (regression).
      if (req.method === 'POST' && p === '/api/ci/mcp') {
        const b = await body(req, 64 * 1024) || {};
        try { const r = await mcpTest.start({ url: b.url, token: b.token, widgets: b.widgets !== false, evals: !!b.evals }); return json(res, 202, r); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      }
      if (req.method === 'GET' && (m = p.match(/^\/api\/ci\/mcp\/([a-f0-9]{12})$/))) {
        try {
          const j = mcpTest.get(m[1]);
          const failOn = ['critical', 'major', 'minor'].includes(url.searchParams.get('failOn')) ? url.searchParams.get('failOn') : 'major';
          const rank = { Critical: 0, Major: 1, Minor: 2 }, limit = { critical: 0, major: 1, minor: 2 }[failOn];
          const failing = (j.checks || []).filter((c) => c.verdict === 'fail' && rank[c.severity] <= limit);
          return json(res, 200, { ...mcpTest.summary(j), verdict: j.status !== 'done' ? null : failing.length ? 'fail' : 'pass', failing: failing.map((c) => ({ id: c.id, severity: c.severity, title: c.title, detail: c.detail })), junit: j.status === 'done' ? require('./lib/mcptest').junit(j) : null });
        } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      }
      if (req.method === 'POST' && (m = p.match(/^\/api\/ci\/mcp-prompts\/([a-f0-9]{12})\/rerun$/))) {
        const b = await body(req, 8192) || {};
        try { return json(res, 202, await mcpPrompt.rerun(m[1], { token: b.token })); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      }
      if (req.method === 'GET' && (m = p.match(/^\/api\/ci\/mcp-prompts\/([a-f0-9]{12})$/))) {
        try {
          const j = mcpPrompt.get(m[1]);
          const min = Math.max(0, Math.min(1, Number(url.searchParams.get('min')) || 0.9));
          let verdict = null, why = '';
          if (j.status === 'done') {
            const c = j.result.overall.correct;
            // Worse than required, or clearly worse than last time (below the previous result's 95% interval).
            if (c.p < min) { verdict = 'fail'; why = `P(correct) ${(c.p * 100).toFixed(1)}% is below ${(min * 100).toFixed(0)}%`; }
            else if (j.compare && j.compare.loBefore !== undefined && c.p < j.compare.loBefore) { verdict = 'fail'; why = `P(correct) ${(c.p * 100).toFixed(1)}% fell below last time's interval (${(j.compare.loBefore * 100).toFixed(0)}–${(j.compare.hiBefore * 100).toFixed(0)}%)`; }
            else verdict = 'pass';
          }
          return json(res, 200, { ...mcpPrompt.summary(j), verdict, why, markdown: j.markdown || null });
        } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      }
      if (req.method === 'POST' && (m = p.match(/^\/api\/ci\/aitest\/([a-f0-9]{12})\/rerun$/))) {
        try { return json(res, 202, await aiTest.rerun(m[1], {})); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      }
      if (req.method === 'GET' && (m = p.match(/^\/api\/ci\/aitest\/([a-f0-9]{12})$/))) {
        try {
          const j = aiTest.get(m[1]);
          // A pipeline fails on what got worse (newly failing) and on any critical failure.
          const failing = (j.results || []).filter((r) => r.verdict === 'fail' && (r.severity === 'Critical' || (j.compare && j.compare.newlyFailing.includes(r.id))));
          return json(res, 200, { ...aiTest.summary(j), verdict: j.status !== 'done' ? null : failing.length ? 'fail' : 'pass', failing: failing.map((r) => ({ id: r.id, severity: r.severity, title: r.title, reason: r.reason })) });
        } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      }
      if (req.method === 'POST' && p === '/api/ci/push') {
        const b = await body(req, 12e6);
        if (!b || b.__tooLarge) return json(res, 413, { error: 'The push is too large (over 12 MB of diff).' });
        try { return json(res, 202, await pushChecks.fromPipeline(b)); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
      }
      if (req.method === 'GET' && (m = p.match(/^\/api\/ci\/push\/([a-f0-9]{12})$/))) {
        const ev = pushChecks.events().find((x) => x.id === m[1]);
        return ev ? json(res, 200, ev) : json(res, 404, { error: 'No such push' });
      }
      if (req.method === 'GET' && (m = p.match(/^\/api\/ci\/review\/([a-f0-9]{12})$/))) { try { return json(res, 200, ci.get(m[1], { reportUrl: ciPublicUrl(req) + '/#cicd/review/' + m[1] })); } catch (e) { return json(res, e.code || 500, { error: e.message }); } }
      return json(res, 404, { error: 'Not found' });
    }
    // Demo shop: the first result before anything is connected (local install only).
    if (p === '/api/demo' || p.startsWith('/api/demo/')) try {
      if (req.method === 'GET' && p === '/api/demo') return json(res, 200, demo.state());
      if (req.method === 'POST' && p === '/api/demo/start') return json(res, 200, await demo.start());
      if (req.method === 'POST' && p === '/api/demo/stop') return json(res, 200, demo.stop());
      if (req.method === 'POST' && p === '/api/demo/review') return json(res, 202, demo.review());
      return json(res, 404, { error: 'Not found' });
    } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    // CI/CD settings in the app: tokens (shown once), pipeline files, recent reviews.
    if (p === '/api/cicd' || p.startsWith('/api/cicd/')) try {
      if (req.method === 'GET' && p === '/api/cicd') {
        const url = ciPublicUrl(req);
        return json(res, 200, { url, reachable: !/^http:\/\/(localhost|127\.|\[::1\])/.test(url), tokens: ci.listTokens(), reviews: ci.list(), publish: require('./lib/repo-publish').view(), push: pushChecks.view() });
      }
      // Checks on push: rules, the webhook secret, a run from the app, the list of pushes.
      if (req.method === 'PUT' && p === '/api/cicd/push/rules') return json(res, 200, pushChecks.saveRule(await body(req, 16384) || {}));
      if (req.method === 'DELETE' && (m = p.match(/^\/api\/cicd\/push\/rules\/([a-f0-9]{12})$/))) return json(res, 200, pushChecks.removeRule(m[1]));
      if (req.method === 'POST' && p === '/api/cicd/push/secret') return json(res, 200, pushChecks.regenerateSecret());
      if (req.method === 'POST' && p === '/api/cicd/push/notify-test') { const b = await body(req, 4096) || {}; return json(res, 200, await pushChecks.testNotify(String(b.ruleId || ''))); }
      if (req.method === 'POST' && p === '/api/cicd/push/run') { const b = await body(req, 4096) || {}; return json(res, 202, await pushChecks.runNow(String(b.ruleId || ''), String(b.branch || ''))); }
      if (req.method === 'DELETE' && (m = p.match(/^\/api\/cicd\/push\/events\/([a-f0-9]{12})$/))) return json(res, 200, pushChecks.removeEvent(m[1]));
      if (req.method === 'POST' && p === '/api/cicd/tokens') return json(res, 201, ci.createToken((await body(req, 4096) || {}).name));
      if (req.method === 'DELETE' && (m = p.match(/^\/api\/cicd\/tokens\/([a-f0-9]{12})$/))) return json(res, 200, ci.revokeToken(m[1]));
      if (req.method === 'GET' && p === '/api/cicd/workflow') {
        const other = ciLib.OTHER_CI[url.searchParams.get('provider')];
        if (other) {
          const fo = ['critical', 'major', 'minor', 'never'].includes(url.searchParams.get('failOn')) ? url.searchParams.get('failOn') : 'critical';
          return json(res, 200, { provider: url.searchParams.get('provider'), path: other.path, text: other.make({ url: ciPublicUrl(req), failOn: fo }) });
        }
        const provider = url.searchParams.get('provider') === 'gitlab' ? 'gitlab' : 'github';
        const failOn = ['critical', 'major', 'minor', 'never'].includes(url.searchParams.get('failOn')) ? url.searchParams.get('failOn') : 'critical';
        const push = url.searchParams.get('push') === '1';
        const text = provider === 'gitlab' ? ciLib.gitlabJob({ url: ciPublicUrl(req), failOn, push }) : ciLib.githubWorkflow({ url: ciPublicUrl(req), failOn, push });
        return json(res, 200, { provider, path: provider === 'gitlab' ? '.gitlab-ci.yml' : '.github/workflows/flawtrace-review.yml', text });
      }
      if (req.method === 'POST' && (m = p.match(/^\/api\/cicd\/reviews\/([a-f0-9]{12})\/feedback$/))) {
        const b = await body(req, 4096) || {};
        return json(res, 200, ci.feedback(m[1], String(b.fp || ''), b.verdict === null || b.verdict === '' ? null : String(b.verdict || ''), b.note));
      }
      // A test that exposes one finding: written by the model, then (optionally) sent as a PR into the change's own branch.
      if (req.method === 'POST' && (m = p.match(/^\/api\/cicd\/reviews\/([a-f0-9]{12})\/findings\/([a-f0-9]{12})\/test$/))) return json(res, 201, await ci.generateTest(m[1], m[2]));
      if (req.method === 'POST' && (m = p.match(/^\/api\/cicd\/reviews\/([a-f0-9]{12})\/findings\/([a-f0-9]{12})\/test\/publish$/))) {
        const rp = require('./lib/repo-publish');
        const j = ci.get(m[1]);
        const t = j.tests && j.tests[m[2]];
        if (!t) return json(res, 409, { error: 'Write the test first.' });
        const f = j.result.findings.find((x) => x.fp === m[2]) || {};
        const repoKey = (x) => String(x || '').toLowerCase().replace(/\.git$/, '');
        if (!rp.view().configured) return json(res, 409, { error: 'Set up "Send generated tests to a repository" in CI/CD > Settings first.' });
        if (!j.repo || repoKey(j.repo) !== rp.configuredRepo()) return json(res, 409, { error: `This review is of ${j.repo || 'a pasted diff'}; tests are sent to ${rp.view().repo}. Copy the test instead.` });
        const intoChange = !!j.ref && !/^[0-9a-f]{40}$/.test(j.ref);
        const out = await rp.publish({ files: [{ path: t.path, content: t.code }], rootPaths: true, base: intoChange ? j.ref : '', branchHint: 'test-' + m[2],
          title: `Add a test that exposes: ${String(f.title || 'a review finding').slice(0, 120)}`,
          body: `Flawtrace found this in ${j.prUrl ? `[the change](${j.prUrl})` : 'the change'}${f.file ? ` at \`${f.file}:${f.line}\`` : ''}:\n\n> ${String(f.why || f.title || '').replace(/\n/g, ' ')}\n\n${t.why}\n\nThe test is expected to **fail until the problem is fixed**.${t.run ? ` Run it with \`${t.run}\`.` : ''}${intoChange ? `\n\nThis pull request targets the change's branch \`${j.ref}\`, so the fix and its test land together.` : ''}\n\n<sub>Written by Flawtrace (${t.framework || 'test'}); not run by Flawtrace. Review it like any other change.</sub>` });
        return json(res, 201, out);
      }
      if (req.method === 'GET' && p === '/api/cicd/settings') return json(res, 200, ci.settings());
      if (req.method === 'PUT' && p === '/api/cicd/settings') return json(res, 200, ci.saveSettings(await body(req, 4096) || {}));
      if (req.method === 'GET' && p === '/api/cicd/feedback') return json(res, 200, ci.feedbackList());
      if ((m = p.match(/^\/api\/cicd\/reviews\/([a-f0-9]{12})$/))) {
        if (req.method === 'GET') return json(res, 200, ci.get(m[1]));
        if (req.method === 'DELETE') return json(res, 200, ci.remove(m[1]));
      }
      // Tests into the team's repository as a branch + PR/MR.
      if (req.method === 'PUT' && p === '/api/cicd/publish') return json(res, 200, await require('./lib/repo-publish').update(await body(req, 8192) || {}));
      if (req.method === 'POST' && p === '/api/cicd/publish/test') return json(res, 200, await require('./lib/repo-publish').test());
      if (req.method === 'POST' && p === '/api/cicd/publish') {
        const b = await body(req, 8192) || {};
        const rp = require('./lib/repo-publish');
        let files = [], title = '', hint = 'tests', what = '';
        if (b.source === 'run') {
          const r = runs.get(String(b.id || ''));
          if (!r) return json(res, 404, { error: 'No such run' });
          const st = r.meta.staging;
          if (r.meta.status === 'running') return json(res, 409, { error: 'Wait until the run has finished.' });
          if (st && st.state === 'pending' && !r.meta.stack && !(r.meta.verify && r.meta.verify.state === 'passed')) return json(res, 409, { error: 'Only tests that passed on the environment can be sent.' });
          const root = st && st.state === 'pending' && fs.existsSync(st.dir) ? st.dir : AUTOTEST_REPO;
          for (const f of r.meta.files || []) {
            const full = path.join(root, f.path);
            if (!full.startsWith(root + path.sep) || !fs.existsSync(full)) continue;
            files.push({ path: f.path, content: fs.readFileSync(full, 'utf8') });
          }
          title = `Add Flawtrace tests: ${String(r.meta.ticket || r.meta.title || r.meta.id).slice(0, 80)}`; hint = String(r.meta.ticket || 'tests');
          what = `Generated by Flawtrace from run ${r.meta.id}${r.meta.verify && r.meta.verify.state === 'passed' ? ' and checked on the environment (passed)' : ''}.`;
        } else if (b.source === 'saved') {
          files = rp.filesUnder(AUTOTEST_REPO);
          title = 'Add Flawtrace tests'; what = 'All tests saved in Flawtrace.';
        } else if (b.source === 'quicktest') {
          const j = quickTest.get(String(b.id || ''));
          const host = (() => { try { return new URL(j.url).hostname; } catch (_) { return 'app'; } })();
          files = [{ path: `quicktest/${host.replace(/[^a-z0-9.-]/gi, '_')}.spec.ts`, content: require('./lib/quicktest-export').spec(j) }];
          title = `Add Flawtrace Quick test checks for ${host}`; hint = 'quicktest-' + host; what = `Playwright checks from a Quick test of ${j.url}.`;
        } else return json(res, 400, { error: 'source is run, saved or quicktest' });
        if (!files.length) return json(res, 409, { error: 'There are no test files to send.' });
        // With a pipeline that runs them in the team's own CI (GitHub: a workflow; GitLab: a file to include).
        const pipe = b.withPipeline === false || !rp.view().pipeline ? null : require('./lib/ci-export').testsPipeline(rp.configuredProvider(), rp.view().folder, files);
        const pipeNote = !pipe ? '' : pipe.include ? `\n\nTo run them in GitLab CI, add to \`.gitlab-ci.yml\`:\n\`\`\`yaml\ninclude:\n  - local: '${pipe.path}'\n\`\`\`\nand set the CI/CD variable \`BASE_URL\`.` : `\n\n\`${pipe.path}\` runs them on every push and pull request; set the repository secret \`BASE_URL\`.`;
        const out = await rp.publish({ files, title, branchHint: hint, extraFiles: pipe ? [{ path: pipe.path, content: pipe.content }] : [], body: `${what}\n\nFiles are in \`${rp.view().folder}/\`. Review them like any other change before merging.${pipeNote}\n\n<sub>Sent from Flawtrace</sub>` });
        return json(res, 201, out);
      }
      if (req.method === 'POST' && p === '/api/cicd/review') { // a review started by hand from the app: paste a diff
        const b = await body(req, 12e6);
        if (!b || b.__tooLarge) return json(res, 413, { error: 'The change is too large to review (over 12 MB of diff).' });
        return json(res, 202, ci.submit({ ...b, provider: 'other' }, { name: 'Flawtrace app' }));
      }
      return json(res, 404, { error: 'Not found' });
    } catch (e) { return json(res, e.code || e.status || 500, { error: e.message }); }
    // Integration API for outside LLMs (Claude, ChatGPT, ...): /api/v1, always behind an API key.
    if (await integration.handle(req, res, p, { body, json })) return;
    // Restart the Node process itself — picks up a code change in server.js/lib/*.js, which (unlike
    // public/ static files) is only ever read once, at process start.
    if (req.method === 'POST' && p === '/api/admin/restart') { restartServer(res); return; }
    if (req.method === 'GET' && p === '/api/agents') {
      return json(res, 200, Object.entries(AGENTS).map(([key, a]) => ({
        key, label: a.label, hint: a.hint, mode: a.mode || 'qa', freeform: !!a.freeform,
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
    // Przełącznik środowiska (przycisk w UI): GET stan, POST zmiana. Zawsze startuje na test-env przy
    // uruchomieniu apki (stan tylko w pamięci) — eks-test-env trzeba wybrać jawnie w każdej sesji.
    if (req.method === 'GET' && p === '/api/environment') {
      return json(res, 200, { current: environment.get(), profiles: environment.list() });
    }
    if (req.method === 'POST' && p === '/api/environment') {
      const b = await body(req);
      try {
        environment.set(String(b.key || ''));
        return json(res, 200, { current: environment.get(), profiles: environment.list() });
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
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
    if (p === '/api/fulltest' || p.startsWith('/api/fulltest/')) {
      const fail = (e) => json(res, e.status || 500, { error: String((e && e.message) || e) });
      try {
        if (req.method === 'GET' && p === '/api/fulltest') return json(res, 200, { cases: fullTests.list(), confluence: sources.confluencePublishTarget(), agents: { whitebox: ['core', 'svc', 'mcp'].filter((k) => agentAvailable(AGENTS[k])), api: agentAvailable(AGENTS.execution), ui: agentAvailable(AGENTS.uitest) } });
        // Is the task ready to be tested? Plain rules, no model, nothing spent (lib/readiness.js).
        if (req.method === 'POST' && p === '/api/fulltest/readiness') {
          const b = await body(req, 2 * 1024 * 1024);
          return json(res, 200, require('./lib/readiness').assess({ task: b.task, details: b.details, stages: b.stages || {}, url: b.url, sources: sources.status() }));
        }
        if (req.method === 'POST' && p === '/api/fulltest') {
          const b = await body(req, 2 * 1024 * 1024);
          return json(res, 201, fullTests.createCase(b.task, b.details, { whitebox: b.whitebox, stages: b.stages, family: b.family, api: b.api, ui: b.ui, url: b.url, budgetUsd: b.budgetUsd, username: b.username, password: b.password }));
        }
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)$/)) && req.method === 'GET') return json(res, 200, fullTests.view(fullTests.get(m[1])));
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/(continue|retry|stop|confirm)$/)) && req.method === 'POST') return json(res, 200, fullTests.act(m[1], m[2], await body(req).catch(() => ({}))));
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/autotests$/)) && req.method === 'POST') { const b = await body(req).catch(() => ({})); return json(res, 200, await fullTests.autotests(m[1], b.layer, String(b.comment || '').slice(0, 1000))); }
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/docs$/)) && req.method === 'GET') return json(res, 200, fullTests.docsDraft(m[1]));
        if ((m = p.match(/^\/api\/fulltest\/([\w-]+)\/publish$/)) && req.method === 'POST') return json(res, 200, await fullTests.publish(m[1]));
      } catch (e) { return fail(e); }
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
        if (req.method === 'POST' && p === '/api/onboarding/start') { const b = (await body(req, 1e4).catch(() => ({}))) || {}; return json(res, 202, onboarding.start({ depth: b.depth, language: b.language, scanOnly: !!b.scanOnly })); }
        if (req.method === 'POST' && p === '/api/onboarding/stop') return json(res, 200, onboarding.stop());
        if (req.method === 'GET' && p === '/api/onboarding/file') return json(res, 200, { path: url.searchParams.get('path'), text: onboarding.readFile(url.searchParams.get('path')) });
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    // Sources: Jira, Confluence, repositories, knowledge base and the API of the test environment.
    if (req.method === 'GET' && p === '/api/guide') {
      try { return json(res, 200, { text: fs.readFileSync(path.join(ROOT, 'GETTING_STARTED.md'), 'utf8') }); } catch (_) { return json(res, 404, { error: 'GETTING_STARTED.md not found' }); }
    }
    if (req.method === 'GET' && p === '/api/plat-status') {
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
    if (req.method === 'POST' && p === '/api/sources/repos/sync') {
      try { return json(res, 200, { results: await sources.syncRepos(), view: sources.view() }); } catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/sources/specs/upload') {
      const b = await body(req, 3e7);
      if (!b || b.__tooLarge) return json(res, 413, { error: 'The file is too large' });
      try { const r = sources.uploadSpec(b.name, b.text); await toolsLib.refresh(); return json(res, 200, r); } catch (e) { return json(res, 400, { error: e.message }); }
    }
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
    // Zakładka Tools: katalog endpointów mcp-server po serwisach; rescan odświeża specyfikacje i porównuje wszystkie endpointy.
    if (req.method === 'GET' && p === '/api/tools') {
      try { return json(res, 200, await toolsLib.getTools()); } catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/tools/rescan') {
      try { return json(res, 200, await toolsLib.rescan()); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (p === '/api/bugs' || p.startsWith('/api/bugs/')) syncBugs();
    if (req.method === 'POST' && p === '/api/bugs/jira-sync') {
      jiraSync(true, url.searchParams.get('full') === '1');
      return json(res, 202, { state: jira.state });
    }
    if (req.method === 'GET' && p === '/api/bugs') {
      jiraSync(false); // w tle; nowe wpisy widać przy kolejnym odczycie
      return json(res, 200, { bugs: bugsLib.bugs, severities: SEVERITIES, jira: { state: jira.state, lastOk: jira.lastOk, added: jira.added, error: jira.error } });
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
    if (req.method === 'GET' && p === '/api/costs') {
      // ?days=N zawęża do ostatnich N dni (domyślnie wszystkie). Czyta tylko meta, nie zdarzenia.
      const days = Number(url.searchParams.get('days')) || 0;
      const since = days ? Date.now() - days * 86400000 : 0;
      return json(res, 200, require('./lib/costs').summarize([...runs.values()].map((r) => r.meta).filter((m) => m.startedAt >= since)));
    }
    if (req.method === 'GET' && p === '/api/runs') {
      // Lista na liście wystarczy kilka pól; raport, tekst końcowy i poczekalnia testów są w /api/runs/:id. Pełne meta: ?full=1.
      const full = url.searchParams.get('full') === '1';
      const slim = (m) => ({ id: m.id, agent: m.agent, label: m.label, layer: m.layer, ticket: String(m.ticket).slice(0, 300), startedAt: m.startedAt, finishedAt: m.finishedAt, status: m.status, costUsd: m.costUsd, pushedTo: m.pushedTo || null });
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
      if (a.mode === 'uitest') {
        // UI Tests: the page is required; the login (user name and password) is optional and lives only in memory of this run.
        let u; try { u = new URL(String(b.url || '').trim()); } catch (_) { return json(res, 400, { error: 'Enter the address of the page to test, for example https://test.example.com/login.' }); }
        if (!/^https?:$/.test(u.protocol) || u.username || u.password) return json(res, 400, { error: 'Use an http(s) link without a user name or password in it. Type the login in the fields below.' });
        // Hosted: the agent's browser must not be pointed at the cloud metadata service or the internal network.
        // Its Playwright MCP stays on this origin (--allowed-origins), so checking the origin here covers the run.
        if (hostedLib.HOSTED) { try { await require('./lib/net-guard').assertPublicUrl(u.href); } catch (e) { return json(res, 400, { error: e.message }); } }
        extra.url = u.href;
        const username = String(b.username || '').slice(0, 200), password = String(b.password || '').slice(0, 200);
        if (username || password) extra.credentials = { username, password };
        // Mobile: the tester can pick an emulated device for this run (e.g. "iphone"). Empty stays desktop.
        // Unknown values drop to '' via parseDevices, so the picker can never inject an arbitrary engine name.
        extra.device = require('./lib/browsers').parseDevices(b.device)[0] || '';
      }
      if (a.mode === 'qamcp' || a.mode === 'execution') extra.scope = b.scope === 'all' ? 'all' : 'auto';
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
      return json(res, 200, { ...l, last: suite.last, run: suiteSummary(suiteLib.suiteRun) });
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
    if (req.method === 'GET' && p === '/api/suite/health') return json(res, 200, require('./lib/suite-health').buildHealth(suite, (await listSuite().catch(() => ({ tests: [] }))).tests || []));
    if (req.method === 'GET' && p === '/api/suite/history') return json(res, 200, suite.runs.map(({ results, messages, output, ...s }) => s));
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
      return json(res, 200, { running, steps });
    }
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/replay\/(replay-\d{1,4}\.jpeg)$/)) && req.method === 'GET') {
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
        const creds = { username: String(b.username || '').slice(0, 200), password: String(b.password || '').slice(0, 200) };
        return json(res, 202, uiRun.startTestRun(src, creds));
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    // UI Tests: does the passing test catch a broken app? Mutation check through a proxy that breaks one API answer at a time.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/mutation-test$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      try {
        const b = await body(req);
        // The Python API autotests run through the proxy in front of the test environment; the Playwright UI tests in front of the page.
        if (src.meta.agent === 'autotest' && !src.meta.stack) return json(res, 202, apiMutation.startApiMutation(src));
        return json(res, 202, uiMutation.startMutation(src, { username: String(b.username || '').slice(0, 200), password: String(b.password || '').slice(0, 200) }));
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    // UI Tests: repair of a failing test. The agent proposes, the app checks the patch and proves it, the user decides.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/test-fix(?:\/(apply|reject))?$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      try {
        if (m[2] === 'apply') return json(res, 200, uiFix.applyFix(src));
        if (m[2] === 'reject') return json(res, 200, uiFix.rejectFix(src));
        const b = await body(req);
        return json(res, 202, uiFix.startFix(src, { username: String(b.username || '').slice(0, 200), password: String(b.password || '').slice(0, 200) }));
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
      const pl = selfHeal.plan(action, { url, hasSource: !!orig });
      const username = String(b.username || '').slice(0, 200), password = String(b.password || '').slice(0, 200);
      if (pl.kind === 'patch') return json(res, 202, uiFix.startFix(src, { username, password }));
      if (pl.kind === 'redrive') {
        let u; try { u = new URL(url); } catch (_) { return json(res, 409, { error: 'Cannot re-drive: the original page URL is invalid.' }); }
        if (hostedLib.HOSTED) { try { await require('./lib/net-guard').assertPublicUrl(u.href); } catch (e) { return json(res, 400, { error: e.message }); } }
        const goal = String((orig && orig.meta.ticket) || selfHeal.intentFrom(src.meta) || src.meta.ticket || '').slice(0, 300);
        const device = (orig && orig.meta.device) || src.meta.device || '';
        const extra = { url: u.href, ...(device ? { device } : {}), ...(username || password ? { credentials: { username, password } } : {}) };
        const run = startRun('uitest', goal, '', extra);
        run.meta.selfHealOf = src.meta.id;
        src.meta.selfHealRun = run.id; persist(src);
        return json(res, 201, run);
      }
      return json(res, 409, { error: pl.reason });
    }
    // UI Tests: the user accepts a fully passed run, and only then the TypeScript Playwright test is written from it.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/uitest-accept$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      const blocker = uiTestLib.acceptBlocker(src.meta);
      if (blocker) return json(res, 409, { error: blocker });
      if (!agentAvailable(AGENTS.autotest)) return json(res, 409, { error: 'autotests/ was not found next to the app (no README.md in ' + AGENTS.autotest.absDir + ')' });
      const flow = uiTestLib.buildFlow(src.meta, src.events);
      const run = startRun('autotest', src.meta.ticket.slice(0, 300), '', { stack: 'ts-playwright', url: src.meta.url, source: src.meta.id, flow, device: src.meta.device || '' });
      // Keep the natural-language intent with the generated test, so a later failure can be self-healed by re-driving
      // from it (the UI changed) instead of only patching the frozen code. See lib/self-heal.js.
      if (run && run.meta) run.meta.intent = flow;
      src.meta.accepted = { at: Date.now(), testRun: run.id, intent: flow };
      persist(src);
      return json(res, 201, run);
    }
    // Zatwierdzenie wyniku Autotests: pliki ze zweryfikowanego runu z poczekalni do prawdziwego autotests/.
    if ((m = p.match(/^\/api\/runs\/([\w-]+)\/autotests\/(save|discard)$/)) && req.method === 'POST') {
      const src = runs.get(m[1]); if (!src) return json(res, 404, { error: 'Not found' });
      try {
        if (m[2] === 'save') { const files = saveStaged(src); return json(res, 200, { ok: true, files }); }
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
      // QA MCP: wiadomości wysłane do testowanego czatu MCP, z dziennika wywołań (dokładny tekst, wywołania narzędzi, odpowiedź).
      const workDir = path.join(RUNS_DIR, 'work', r.meta.id);
      // Dziennik wywołań i baterie (setki odpowiedzi) czytane i liczone raz; ponownie tylko, gdy w katalogu runu coś przybyło.
      let stamp = '';
      try { stamp = fs.readdirSync(workDir).map((n) => n + ':' + fs.statSync(path.join(workDir, n)).mtimeMs).join('|'); } catch (_) { /* brak katalogu */ }
      const cached = runChatCache.get(r.meta.id);
      if (cached && cached.stamp === stamp && cached.report === r.meta.report) return json(res, 200, { meta: r.meta, events: r.events, view, ...cached.data });
      const chat = mode === 'qamcp' || mode === 'execution' ? chatCases(view, workDir) : [];
      const batteries = mode === 'qamcp' || mode === 'execution' ? chatBatteries(workDir) : [];
      // Jakość czatu w całym runie: wszystkie przypadki z werdyktem mcp-server (baterie i pojedyncze pytania z expect),
      // liczona tym samym kodem i z tymi samymi kryteriami akceptacji co w mcp-server.
      let quality = null;
      const scored = [...batteries.flatMap((b) => b.cases), ...chat.filter((c) => c.evaluation).map((c) => ({
        outcome: c.evaluation.outcome, intent: (c.expect && c.expect.tool) || '', expectClass: (c.expect && c.expect.class) || 'answer', latencyMs: c.latencyMs,
        attempts: c.evaluation.attempts || 1, pass: c.evaluation.pass, consistentAfterMs: c.evaluation.consistentAfterMs }))];
      if (scored.length) {
        try {
          const ev = await import(require('url').pathToFileURL(path.join(ROOT, 'mcp-server', 'src', 'mcp', 'tools', 'chat-eval.js')).href);
          quality = ev.metrics(scored, ev.loadAcceptance());
        } catch (e) { quality = { error: e.message }; }
      }
      // Widok pokazuje macierze i tylko błędne pytania, więc pozostałe (setki odpowiedzi z wynikami narzędzi) nie idą do UI.
      const slim = (c) => ({ ...c, toolCalls: (c.toolCalls || []).map(({ output, ...t }) => t) });
      const failed = batteries.map(({ cases, ...b }) => ({ ...b, total: cases.length, cases: cases.filter((c) => !c.pass).map(slim) }));
      const data = { chat: chat.map(slim), batteries: failed, quality };
      runChatCache.set(r.meta.id, { stamp, report: r.meta.report, data });
      if (runChatCache.size > 50) runChatCache.delete(runChatCache.keys().next().value);
      return json(res, 200, { meta: r.meta, events: r.events, view, ...data });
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

loadAll();
fullTests.start();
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
