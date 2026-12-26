// What changes when Flawtrace runs as one customer's process behind the Flawtrace Cloud gateway (QA_HOSTED=1).
// The process is never reachable from outside: it listens on loopback and answers only requests that carry the
// gateway's secret (QA_GATEWAY_TOKEN). Anything that could run code or touch the host is switched off.
const crypto = require('crypto');

const HOSTED = process.env.QA_HOSTED === '1';

/** True when the request came through the gateway. Not hosted: always true (a local install has no gateway). */
function gatewayOk(req) {
  if (!HOSTED) return true;
  const want = process.env.QA_GATEWAY_TOKEN || '';
  const got = String(req.headers['x-flawtrace-gateway'] || '');
  if (!want || want.length < 24 || got.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

// Domyślnie zabronione: w chmurze istnieje tylko to, co jest tu jawnie wymienione. Nowa trasa w server.js pod nowym
// /api/<obszar> odpowiada tam 403, dopóki ktoś świadomie nie doda jej tutaj (test/hosted-routes.test.js pilnuje, żeby
// każdy obszar z server.js był albo tu, albo w HOSTED_DENIED_AREAS). Obszary w tabeli tras (routes/*.js) mają własną
// flagę `hosted` i są sprawdzane przez router.
const HOSTED_AREAS = new Set([
  'accuracy', 'agent-routes', 'agents', 'aitest', 'autopilot', 'autotest-meta', 'bugs', 'costs', 'coverage', 'defects', 'environment', 'estimate', 'fulltest', 'gateway', 'getstarted', 'impact',
  'guide', 'jira', 'jobs', 'knowledge', 'llm', 'mcpprompt', 'mcptest', 'metrics', 'notify', 'process-metrics', 'spend', 'improvements', 'metric-builder', 'onboarding', 'pentest', 'env-status',
  'prompt-engineer', 'quicktest', 'release-watch', 'run-summary', 'runs', 'sources', 'structure', 'system-map', 'test-flow', 'tools',
  'workspace',
]);
// Obszary, których w chmurze świadomie nie ma: restart procesu, uruchamianie kodu klienta (pytest) na serwerze,
// zewnętrzne API integracji (bramka ma własne).
const HOSTED_DENIED_AREAS = new Set(['admin', 'autotests', 'benchmark', 'integration', 'integrations', 'suite', 'v1']);
// Pojedyncze trasy wyłączone w dozwolonym obszarze: logowanie narzędzia CLI, przeszukiwanie hosta.
const DENIED = [/^\/api\/llm\/(login|detect)$/, /^\/api\/tools\/rescan$/];

/** True, gdy w chmurze tej ścieżki nie ma. router: tabela tras (jej obszary decydują same). */
function blocked(method, p, router) {
  if (!HOSTED) return false;
  if (p !== '/api' && !p.startsWith('/api/')) return false; // strona i pliki statyczne
  if (router && router.areaFor(p)) return false; // router sam odpowie 403 dla obszaru bez `hosted: true`
  const area = p.split('/')[2] || '';
  if (!HOSTED_AREAS.has(area)) return true;
  return DENIED.some((re) => re.test(p));
}

/** Async check of every address a customer can type into the Sources settings. Returns an error text, or '' when fine. */
async function checkSources(patch) {
  if (!HOSTED || !patch) return '';
  const { assertPublicUrl } = require('./net-guard');
  const list = [];
  for (const k of ['jira', 'confluence']) if (patch[k] && patch[k].url) list.push([k, patch[k].url, ['https:']]);
  if (patch.api && patch.api.baseUrl) list.push(['The test API', patch.api.baseUrl, ['http:', 'https:']]);
  for (const s of (patch.api && patch.api.specs) || []) if (s && s.url) list.push(['A specification address', s.url, ['http:', 'https:']]);
  for (const r of patch.repos || []) if (r && r.url) list.push(['A repository address', r.url, ['https:']]);
  if (patch.git && patch.git.url) list.push(['The Git server', patch.git.url, ['https:']]);
  if (patch.database && patch.database.url) { // a database has its own scheme: its host is checked like that of an address
    const db = require('./db-read');
    try { const p = db.parse(db.split(patch.database.url).url); if (p.kind !== 'sqlite') list.push(['The database', db.httpOf(p), ['http:']]); } catch (_) { /* sources.save says what is wrong */ }
  }
  for (const [what, url, schemes] of list) {
    try { await assertPublicUrl(url, { schemes }); } catch (e) { return `${what}: ${e.message}`; }
  }
  return '';
}

module.exports = { HOSTED, HOSTED_AREAS, HOSTED_DENIED_AREAS, blocked, checkSources, gatewayOk };
