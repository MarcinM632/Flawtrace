// Wbudowane narzędzia Claude Code per tryb, limity czasu i zliczanie tokenów.
/** Sumuje zużycie tokenów z przejść agenta; potem widać, ile naprawdę kosztuje run, a nie tylko w dolarach. */
function addUsage(meta, res) {
  if (!res || !res.usage) return;
  const u = meta.usage || (meta.usage = { input: 0, output: 0, cacheCreate: 0, cacheRead: 0, turns: 0 });
  u.input += res.usage.input_tokens || 0;
  u.output += res.usage.output_tokens || 0;
  u.cacheCreate += res.usage.cache_creation_input_tokens || 0;
  u.cacheRead += res.usage.cache_read_input_tokens || 0;
  u.turns += res.turns || 0;
}

/** Tokeny "rozliczeniowe" runu: wejście bez cache + zapis do cache + wyjście + 1/10 odczytów z cache (tak liczą je
 *  ceny dostawców). Podstawa budżetu tokenów na run i na dzień. */
function billableTokens(u) {
  if (!u) return 0;
  return (u.input || 0) + (u.cacheCreate || 0) + (u.output || 0) + Math.round((u.cacheRead || 0) / 10);
}

// Twardy limit czasu jednego przejścia agenta. Zawieszony run kosztuje, dopóki ktoś go nie anuluje (w historii jest run,
// który wisiał ponad 16 godzin).
// Wbudowane narzędzia Claude Code, które agent faktycznie dostaje (--tools). Domyślny zestaw to kilkadziesiąt narzędzi,
// których schematy wchodzą do kontekstu każdej tury; ToolSearch zostaje, bo to on ładuje narzędzia MCP na żądanie
// (z `--tools ''` wszystkie narzędzia MCP lądują w kontekście od razu). Zmierzone dla QA MCP: 32,8 tys. -> 11,7 tys.
// tokenów stałego kontekstu, dla sesji Jiry: 57,3 tys. -> 3,7 tys.
const BUILTIN_TOOLS = {
  qamcp: ['ToolSearch'],
  // No Skill: the autotest skills are in the prompt, and the tests repository has no skills of its own (a Skill tool
  // there would only offer skills installed for the user, which are not this agent's).
  autotest: ['Read', 'Grep', 'Glob', 'Write', 'Edit', 'ToolSearch'],
  qa: ['Bash', 'Read', 'Grep', 'Glob', 'Agent', 'Skill', 'Edit', 'Write', 'ToolSearch'],
};
BUILTIN_TOOLS.uitest = ['ToolSearch'];
BUILTIN_TOOLS.design = BUILTIN_TOOLS.qa;
BUILTIN_TOOLS.planning = BUILTIN_TOOLS.qa;
BUILTIN_TOOLS.static = BUILTIN_TOOLS.qa;
BUILTIN_TOOLS.analysis = BUILTIN_TOOLS.qa;
BUILTIN_TOOLS.execution = BUILTIN_TOOLS.qamcp;
BUILTIN_TOOLS.implementation = BUILTIN_TOOLS.qa;
BUILTIN_TOOLS.completion = BUILTIN_TOOLS.qa;
// Pentest gets exactly the QA MCP built-in set (ToolSearch only, no Bash/Read/Write) — same reasoning as QA MCP:
// the only access it needs or gets is the `qa` MCP server, never the host's shell or filesystem.
BUILTIN_TOOLS.pentest = BUILTIN_TOOLS.qamcp;
// Longer than QA MCP: a full sweep goes through every category of the methodology against the whole endpoint
// catalogue, not a single functional process.
const RUN_LIMIT_MIN = { design: 60, qa: 45, qamcp: 30, autotest: 20, uitest: 20, planning: 50, static: 50, analysis: 50, execution: 30, implementation: 40, completion: 15, pentest: 60 };
const runLimitMs = (mode) => (Number(process.env.QA_RUN_LIMIT_MIN) || RUN_LIMIT_MIN[mode] || 45) * 60000;

module.exports = { BUILTIN_TOOLS, addUsage, billableTokens, runLimitMs };
