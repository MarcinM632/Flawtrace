// Weryfikator raportów: drugi, niezależny agent (osobna sesja claude -p, nie wznowienie sesji autora) sprawdza raport
// punkt po punkcie ze źródłami: Jira, Confluence, baza wiedzy, kod, specyfikacja API. Jego instrukcja to
// agents/claudeAgentVerifier/CLAUDE.md. Aplikacja nie ufa i jemu: cytat, którego nie ma w raporcie, jest odrzucany,
// a zbyt długie zdania łapie deterministyczna kontrola bez modelu.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const sources = require('./sources');
const { AGENTS_ROOT, VERIFIER_MODEL, RUNS_DIR } = require('./config');

const FILE = () => path.join(AGENTS_ROOT, 'claudeAgentVerifier', 'CLAUDE.md');
const LIMIT_MS = () => (Number(process.env.QA_VERIFIER_LIMIT_MIN) || 15) * 60000;
const MAX_WORDS = 35; // zdanie dłuższe niż to jest "pogmatwane"
const MAX_ISSUES = 25; // tyle zarzutów naraz da się sensownie poprawić w jednej turze

// The verifier runs with Read, Grep and Glob only (no Skill tool), so its skills are placed in its system prompt:
// the two general skills in full, and of report-type-profiles the intro plus the section of the report type.
const SKILLS = ['quote-vs-line-check', 'finding-adversary', 'report-type-profiles'];
const skillText = (name) => {
  try { return fs.readFileSync(path.join(AGENTS_ROOT, 'claudeAgentVerifier', '.claude', 'skills', name, 'SKILL.md'), 'utf8').replace(/^---[\s\S]*?---\s*/, '').trim(); } catch (_) { return ''; }
};
function profileFor(text, kind) {
  const parts = String(text || '').split(/^## kind: /m);
  const intro = parts.shift().trim();
  const hit = parts.find((p) => p.split('\n')[0].trim() === kind);
  return hit ? `${intro}\n\n## Profile of this report (${kind})\n${hit.split('\n').slice(1).join('\n').trim()}` : intro;
}
/** System prompt of the verifier: its instruction, its skills (profile of the report type only) and the sources brief. */
function systemText(kind) {
  const skills = SKILLS.map((n) => (n === 'report-type-profiles' ? profileFor(skillText(n), kind) : skillText(n))).filter(Boolean);
  return [fs.readFileSync(FILE(), 'utf8'), ...skills, sources.brief('qa')].join('\n\n');
}

const enabled = () => process.env.QA_VERIFIER !== '0' && fs.existsSync(FILE());

// The task as the agent got it: for the API phase the whole design is inlined up to 7000 characters (lib/pipeline.js), so
// the old cut at 6000 hid the last checks the agent was asked to run, and the verifier judged them without their source.
const MAX_TASK = 24000;
function taskText(task) {
  const t = String(task || '');
  if (t.length <= MAX_TASK) return t;
  const cut = t.slice(0, MAX_TASK);
  return cut.slice(0, Math.max(cut.lastIndexOf('\n'), 0) || MAX_TASK) + '\n[The task is cut here; the agent saw all of it. Do not call a point unasked only because it is not above.]';
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

const LABEL = {
  'bad-source': 'Wrong or missing source',
  unsupported: 'No source for this claim',
  'term-not-in-sources': 'Term not used in the sources',
  'complex-sentence': 'Sentence too complex',
  vague: 'Guessing word instead of a fact',
  contradiction: 'Contradicts a source',
  refuted: 'Refuted by the code or a source',
  overstated: 'Not as serious as stated',
  'cannot-verify': 'Could not be checked',
};

/**
 * Deterministyczna kontrola długości zdań: nie potrzebuje modelu, więc działa zawsze. The parts of a line that the report
 * formats divide themselves ("BC1 …→§1 | BC2 …→§2", "1) … 2) …") are no single sentence: they sent most designs back.
 */
function longSentences(report) {
  const out = [];
  for (const line of String(report || '').split('\n')) {
    const text = line.replace(/`[^`]*`/g, 'X').replace(/\(src:[^)]*\)/gi, '').replace(/^[\s>*#|\-–\d.)]+/, '');
    for (const s of text.split(/(?<=[.!?;])\s+|\s\|\s|\s(?=\d{1,2}\)\s)/)) {
      const words = s.split(/\s+/).filter(Boolean).length;
      if (words > MAX_WORDS) out.push({ code: 'verify-long-sentence', quote: s.trim().slice(0, 200), text: `Sentence too long (${words} words, the limit is ${MAX_WORDS}): "${s.trim().slice(0, 120)}…". Split it into short sentences with one fact each.` });
    }
  }
  return out.slice(0, 8);
}

/** Wyciąga obiekt JSON z odpowiedzi modelu (może być w bloku ```json albo otoczony tekstem). */
function parseVerdict(text) {
  const t = String(text || '');
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced && fenced[1], t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)].filter(Boolean);
  for (const c of candidates) {
    try { const j = JSON.parse(c); if (j && Array.isArray(j.findings)) return j; } catch (_) { /* próbuj dalej */ }
  }
  return null;
}

/** Zamienia odpowiedź weryfikatora w listę problemów; odrzuca cytaty, których nie ma w raporcie. */
function toIssues(verdict, report) {
  const hay = norm(report);
  const issues = []; let dropped = 0;
  for (const f of verdict.findings || []) {
    const type = LABEL[f && f.type] ? f.type : 'unsupported';
    const quote = String((f && f.quote) || '').trim();
    if (type !== 'cannot-verify' && (quote.length < 4 || !hay.includes(norm(quote)))) { dropped++; continue; }
    const parts = [`${LABEL[type]}: "${quote.slice(0, 160)}"`, f.problem && String(f.problem).trim(), f.evidence && `Source says: ${String(f.evidence).trim()}`, f.fix && `Fix: ${String(f.fix).trim()}`].filter(Boolean);
    issues.push({ code: 'verify-' + type, quote, text: parts.join(' — ').slice(0, 700) });
  }
  return { issues, dropped };
}

/** The same check on the user's own API key (Anthropic, OpenAI, Gemini, ...): the built-in agent loop with the sources server
 * and read-only file tools, instead of a Claude Code session. */
async function verifyViaLoop({ report, kind, task, workDir, isCancelled }, cur, base, long) {
  const { runLoop } = require('./agent-loop');
  const dir = path.join(RUNS_DIR, 'work', 'verifier');
  fs.mkdirSync(dir, { recursive: true });
  const repos = sources.repoList().filter((r) => r.ready).map(sources.agentPath);
  const res = await runLoop({
    provider: { id: cur.id, key: cur.key, model: cur.model, baseUrl: cur.baseUrl }, fallbacks: cur.fallbacks || [],
    system: systemText(kind),
    prompt: `REPORT TYPE: ${kind}

TASK GIVEN TO THE AGENT:
${taskText(task)}

REPORT TO CHECK:
${report}

Working folder with the agent's input files: ${workDir || '(none)'}
Check the report now and return the JSON object.`,
    mcpServers: sources.mcpServers({ api: false, knowledge: true }), cwd: workDir || dir,
    builtin: ['Read', 'Grep', 'Glob'], readRoots: [workDir, ...repos].filter(Boolean), allow: ['mcp__sources'],
    maxSteps: 60, timeoutMs: LIMIT_MS(), isCancelled,
  });
  /** @type {any} */
  const usage = res.usage || {};
  if (res.cancelled) return { ...base, issues: long, error: 'cancelled' };
  if (res.error && !res.lastText) return { ...base, issues: long, error: res.error };
  const verdict = parseVerdict(res.lastText);
  if (!verdict) return { ...base, issues: long, error: 'The verifier did not return a result in the expected format' };
  const { issues, dropped } = toIssues(verdict, report);
  return { ...base, ran: true, checked: Number(verdict.checked) || 0, issues: [...issues.slice(0, MAX_ISSUES), ...long], dropped, tokens: (usage.input || 0) + (usage.output || 0) };
}

/** Jedno przejście weryfikatora. Zwraca { ran, checked, issues, dropped, costUsd, error }. Nigdy nie rzuca. */
/** @param {any} o0 */
function verifyReport({ report, kind, task, workDir, onProc, isCancelled }) {
  const base = { ran: false, checked: 0, issues: [], dropped: 0, costUsd: 0 };
  if (!report) return Promise.resolve(base);
  const long = longSentences(report);
  if (!enabled()) return Promise.resolve({ ...base, issues: long, error: process.env.QA_VERIFIER === '0' ? 'switched off (QA_VERIFIER=0)' : 'no CLAUDE.md in agents/claudeAgentVerifier' });
  const cur = require('./llm').current();
  if (cur.def.loop) {
    if ((cur.def.needsKey && !cur.key) || !cur.model) return Promise.resolve({ ...base, issues: long, error: 'No API key or model chosen for the verifier' });
    return verifyViaLoop({ report, kind, task, workDir, isCancelled }, cur, base, long).catch((e) => ({ ...base, issues: long, error: String(e && e.message || e) }));
  }
  return new Promise((resolve) => {
    const dir = path.join(RUNS_DIR, 'work', 'verifier');
    fs.mkdirSync(dir, { recursive: true });
    const tag = crypto.randomBytes(4).toString('hex');
    const sysFile = path.join(dir, tag + '.system.txt');
    const cfg = path.join(dir, tag + '.mcp.json');
    fs.writeFileSync(sysFile, systemText(kind));
    fs.writeFileSync(cfg, JSON.stringify({ mcpServers: sources.mcpServers({ api: false, knowledge: true }) }));
    const repos = sources.repoList().filter((r) => r.ready).map(sources.agentPath);
    const addDirs = [workDir, ...repos].filter(Boolean).flatMap((d) => ['--add-dir', d]);
    const args = ['-p', '--model', VERIFIER_MODEL, '--output-format', 'json', '--system-prompt-file', sysFile,
      '--mcp-config', cfg, '--strict-mcp-config', '--permission-mode', 'dontAsk', '--no-session-persistence',
      '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read', 'Grep', 'Glob', 'mcp__sources', ...addDirs];
    let proc, out = '', err = '', done = false;
    const end = (extra) => {
      if (done) return; done = true; clearTimeout(timer);
      fs.rm(sysFile, { force: true }, () => {}); fs.rm(cfg, { force: true }, () => {});
      resolve({ ...base, ...extra, issues: [...(extra.issues || []), ...long] });
    };
    const timer = setTimeout(() => { require('./kill-tree').killTree(proc); end({ error: `The verifier hit its ${Math.round(LIMIT_MS() / 60000)}-minute limit` }); }, LIMIT_MS());
    // QA_CLAUDE_CMD: the stand-in for the claude CLI in end-to-end tests (as in lib/run-agent.js).
    const [bin, pre] = process.env.QA_CLAUDE_CMD ? [process.execPath, [process.env.QA_CLAUDE_CMD]] : ['claude', []];
    try { proc = spawn(bin, [...pre, ...args], { cwd: workDir || dir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: require('./kill-tree').detached, env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } }); }
    catch (e) { return end({ error: 'Could not start the verifier: ' + e.message }); }
    if (onProc) onProc(proc);
    proc.stdout.on('data', (c) => { out += c; });
    proc.stderr.on('data', (c) => { err += c; });
    proc.on('error', (e) => end({ error: 'Could not start the verifier: ' + e.message }));
    proc.on('close', (code) => {
      if (isCancelled && isCancelled()) return end({ error: 'cancelled' });
      let j = null;
      try { j = JSON.parse(out.trim().split('\n').filter(Boolean).pop()); } catch (_) { /* nie JSON */ }
      const costUsd = (j && j.total_cost_usd) || 0;
      if (!j || j.is_error || typeof j.result !== 'string') return end({ costUsd, error: (j && j.result) || err.trim().slice(-300) || `The verifier exited with code ${code}` });
      const verdict = parseVerdict(j.result);
      if (!verdict) return end({ costUsd, error: 'The verifier did not return a result in the expected format' });
      const { issues, dropped } = toIssues(verdict, report);
      end({ ran: true, costUsd, checked: Number(verdict.checked) || 0, issues: issues.slice(0, MAX_ISSUES), dropped });
    });
    proc.stdin.on('error', () => {});
    proc.stdin.end(`REPORT TYPE: ${kind}\n\nTASK GIVEN TO THE AGENT:\n${taskText(task)}\n\nREPORT TO CHECK:\n${report}\n\nWorking folder with the agent's input files: ${workDir || '(none)'}\nCheck the report now and return the JSON object.`);
  });
}

/** Tekst tury korekty dla problemów zgłoszonych przez weryfikatora. */
const correctionText = (issues) => 'Zasady korekty (weryfikator): '
  + 'każde odwołanie (ticket, komentarz, strona Confluence, plik wiedzy, plik:linia, endpoint) musi istnieć i mówić to, co raport; '
  + 'każdy oczekiwany wynik ma źródło, które potrafisz wskazać; nazwy i terminy bierz dosłownie z źródeł klienta, bez synonimów i własnych słów; '
  + 'zdania są krótkie, jedna informacja w jednym zdaniu; zamiast "chyba / powinno / prawdopodobnie" podaj fakt ze źródła albo przenieś to do pytań otwartych. '
  + 'znalezisko obalone przez kod albo źródło (guard, walidator, constraint, ustawienie) usuń albo zawęź do przypadku, który nadal zachodzi; skutek lub dotkliwość bez podstawy w źródłach zapisz węziej; cytat ma być w wskazanej linii. '
  + 'Czego nie umiesz oprzeć na źródle, usuń albo przenieś do "Check by hand". '
  + 'Nie dodawaj nowych treści poza poprawkami.';

module.exports = { taskText, correctionText, enabled, longSentences, parseVerdict, profileFor, systemText, toIssues, verifyReport };
