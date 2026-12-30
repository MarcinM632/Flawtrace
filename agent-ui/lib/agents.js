// Definicje agentów (zakładek) i odkrywanie ich katalogów.
const path = require('path');
const fs = require('fs');
const { AGENTS_ROOT, AUTOTEST_REPO, ROOT } = require('./config');

const product = (key) => require('./sources').productName(key);
const AGENTS = {
  // Agenci analiz biorą klucz ticketu ALBO zwykły opis zadania. Bez klucza weryfikują opis z Jirą,
  // Confluence i kodem (patrz OVERRIDE) — brak ticketu nie jest powodem do przerwania.
  // One analysis agent per product (Jira project), called by its key: see productName in lib/sources.js.
  core: { get label() { return product('core'); }, dir: 'claudeAgent', freeform: true, hint: 'Ticket key or task description', pattern: /^[\s\S]{3,300}$/ },
  svc: { get label() { return product('svc'); }, dir: 'claudeAgentB', freeform: true, hint: 'Ticket key or task description', pattern: /^[\s\S]{3,300}$/ },
  mcp: { get label() { return product('mcp'); }, dir: 'claudeAgentMcp', freeform: true, hint: 'Ticket key or task description', pattern: /^[\s\S]{3,300}$/ },
  // Static: recenzja samego taska (testowanie statyczne wg ISTQB) wobec istniejącego kodu i specyfikacji; nic nie uruchamia.
  static: {
    label: 'Static', dir: 'claudeAgentStatic', mode: 'static', freeform: true,
    hint: 'Ticket key or task description', pattern: /^[\s\S]{3,300}$/,
  },
  design: {
    label: 'Test design', dir: 'claudeAgentTestDesign', mode: 'design', freeform: true,
    hint: 'Ticket key or requirement',
    pattern: /^.{3,300}$/s,
  },
  // Wykonuje proces testowy napisany prozą na żywym środowisku testowym przez serwer MCP `qa`
  // (mcp/api-server.js nad API z Sources; nazwa klucza w .mcp.json).
  // Pracuje w ROOT, bo tam lezy .mcp.json - bez tego CLI nie zobaczy serwera.
  qamcp: {
    label: 'QA MCP', absDir: ROOT, mode: 'qamcp', freeform: true,
    hint: 'Test process to run',
    pattern: /^[\s\S]{10,8000}$/,
  },
  // Test Flow — Phase 6: wykonuje na żywo procedurę z Fazy 5 — dokładnie ten sam mechanizm co QA MCP
  // (ten sam serwer MCP, dziennik wywołań, pamięć procedur), osobna historia/zakładka i ramowanie promptu.
  execution: {
    label: 'Execution', absDir: ROOT, mode: 'execution', freeform: true,
    hint: 'Procedure to run',
    pattern: /^[\s\S]{10,8000}$/,
  },
  // Pentest: systematyczny test penetracyjny (OWASP WSTG / API Security Top 10 / ASVS) na żywym środowisku,
  // przez ten sam serwer MCP `qa` co QA MCP — ten sam mechanizm wykonania i ta sama dyscyplina dowodowa
  // ([cN], _readBack), inny prompt (metodyka + granice autoryzacji) i osobna historia/zakładka.
  pentest: {
    label: 'Pentest', absDir: ROOT, mode: 'pentest', freeform: true,
    hint: 'Area or feature to test (or "full sweep of the whole API")',
    pattern: /^[\s\S]{10,8000}$/,
  },
  // Test Flow — Phase 1: ryzyko, entry/exit criteria i static/white-box check, zanim backlog task
  // trafi do implementacji. Pełna architektura jak Test Design (subagenci jako role w CLAUDE.md,
  // istqb-library/test-manager.md, walidator test-planning), raport po angielsku (układ z CLAUDE.md, czytany też przez lib/eval-score.js).
  planning: {
    label: 'Planning', dir: 'claudeAgentTestFlowPlanning', mode: 'planning', freeform: true,
    hint: 'Ticket key or task description',
    pattern: /^[\s\S]{3,300}$/,
  },
  // Test Flow — Phase 3: dobiera i uzasadnia strategię testów, liczy lukę coverage i sprawdza zasięg
  // wpływu (blast radius) przez qa-git.sh find, zanim Test Design (Faza 4) zaprojektuje przypadki.
  analysis: {
    label: 'Analysis', dir: 'claudeAgentTestFlowAnalysis', mode: 'analysis', freeform: true,
    hint: 'Ticket key or task description',
    pattern: /^[\s\S]{3,300}$/,
  },
  // Test Flow — Phase 5: scala punkty Fazy 4 w jedną procedurę wykonawczą, priorytetyzuje (ryzyko z
  // Fazy 1/3 albo bug-registry), szacuje czas i śledzi każdy punkt z powrotem do źródła (traceability).
  implementation: {
    label: 'Implementation', dir: 'claudeAgentTestFlowImplementation', mode: 'implementation', freeform: true,
    hint: 'Ticket key or test design report',
    pattern: /^[\s\S]{3,300}$/,
  },
  // Test Flow — Phase 7: zamyka cykl — krótkie, proste wyjaśnienie jak zakończony task naprawdę działa
  // i dlaczego, plus znane defekty tego obszaru z rejestru błędów. Zostaje w historii jako baza wiedzy.
  completion: {
    label: 'Completion', dir: 'claudeAgentTestFlowCompletion', mode: 'completion', freeform: true,
    hint: 'Ticket key of a finished task',
    pattern: /^[\s\S]{3,300}$/,
  },
  // UI Tests: agent przechodzi stronę we własnej przeglądarce (Playwright MCP), także za logowaniem, i zwraca raport
  // z krokami s1, s2... Dopiero po akceptacji użytkownika powstaje z niego test TypeScript Playwright.
  uitest: {
    label: 'UI Tests', absDir: ROOT, mode: 'uitest', freeform: true,
    hint: 'What to check on the page',
    pattern: /^[\s\S]{10,8000}$/,
  },
  // Przepisuje przypadek testowy prozą na pytest w naszym repo `autotests/`.
  autotest: {
    label: 'Autotests', absDir: AUTOTEST_REPO, mode: 'autotest', freeform: true,
    hint: 'Test case to automate',
    pattern: /^[\s\S]{10,8000}$/,
  },
};

/** Katalog roboczy agenta: bezwzględny gdy podany wprost, inaczej względem AGENTS_ROOT. */
const agentDir = (a) => a.absDir || path.join(AGENTS_ROOT, a.dir);

/** Czy agent ma z czego wystartować. QA MCP potrzebuje .mcp.json, reszta — CLAUDE.md u siebie. */
const agentAvailable = (a) => (a.mode === 'uitest'
  ? true // przeglądarka Playwright MCP startuje przez npx, nie potrzeba API środowiska
  : a.mode === 'qamcp' || a.mode === 'execution' || a.mode === 'pentest'
  ? require('./sources').apiReady()
  // Autotests nie ma CLAUDE.md — jego instrukcją jest README.md repo (to samo sprawdza /api/autotest-meta).
  : a.mode === 'autotest'
  ? fs.existsSync(path.join(a.absDir, 'README.md'))
  : fs.existsSync(path.join(agentDir(a), 'CLAUDE.md')));

// Services per app - for the bug registry. Taken from the agent folders.
function servicesFor(key) {
  // QA MCP pracuje na żywym środowisku, Autotests na cudzym repo — ani jedno, ani drugie nie ma
  // tu katalogów serwisów do wyliczenia.
  if (AGENTS[key].absDir) return [];
  const dir = agentDir(AGENTS[key]);
  let found = [];
  try {
    found = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !['qa-library'].includes(e.name))
      .map((e) => e.name.replace(/-(develop|master|main)$/, ''));
  } catch (_) { /* brak folderu agenta */ }
  return [...new Set(found)].sort();
}

/** Why an agent cannot run, in words for the UI. Empty when it can. */
const agentReason = (a) => {
  if (agentAvailable(a)) return '';
  if (a.mode === 'qamcp' || a.mode === 'execution' || a.mode === 'pentest') return 'Connect the test environment API under Sources first.';
  if (a.mode === 'autotest') return 'No autotest repository with a README.md.';
  return 'No CLAUDE.md in ' + agentDir(a) + '.';
};

module.exports = {
  AGENTS,
  agentAvailable,
  agentDir,
  agentReason,
  servicesFor,
};
