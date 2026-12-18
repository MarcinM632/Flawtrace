// Which AI the user connected, and one entry point to call it. Settings live in <data dir>/llm.json (git-ignored).
// A key is accepted only from a direct local request, is never returned by the API (only a masked hint), and is
// stripped from every error message.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../config');
const { ACP_MODES, ACP_PRESETS, API_MODES, CALLS, PROVIDERS } = require('./providers');

const FILE = path.join(DATA_DIR, 'llm.json');
const ENV_KEYS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', 'openai-compatible': 'OPENAI_COMPATIBLE_API_KEY' };

// A hosted deployment (QA_HOSTED=1) has no Claude Code login and no local agent to start: only API-key providers exist.
const hosted = () => process.env.QA_HOSTED === '1';
const allowedIds = () => Object.keys(PROVIDERS).filter((id) => !hosted() || PROVIDERS[id].loop);

const secrets = require('../secrets');
const KEY_FIELDS = [['keys', '*']];
function load() {
  try { return secrets.mapFields(JSON.parse(fs.readFileSync(FILE, 'utf8')), KEY_FIELDS, secrets.open); } catch (_) { return {}; }
}
function save(cfg) {
  require('../safe-write').safeWrite(FILE, JSON.stringify(secrets.mapFields(cfg, KEY_FIELDS, secrets.seal), null, 2), { mode: 0o600 });
}

/** The effective choice: saved file first, then QA_LLM and the provider's usual key variable, else the Claude Code CLI. */
function current() {
  const c = load();
  const ok = (x) => PROVIDERS[x] && allowedIds().includes(x);
  const id = ok(c.provider) ? c.provider : (ok(process.env.QA_LLM) ? process.env.QA_LLM : (hosted() ? 'anthropic' : 'claude-cli'));
  const def = PROVIDERS[id];
  const keys = c.keys || {};
  return {
    id, def,
    model: c.model && c.provider === id ? c.model : (process.env.QA_LLM_MODEL || def.defaultModel || ''),
    baseUrl: (c.baseUrls && c.baseUrls[id]) || def.baseUrl || '',
    key: keys[id] || process.env[ENV_KEYS[id]] || '',
    fallbacks: fallbacksOf(c), budget: budgetOf(c),
  };
}

// Zapasowy dostawca: gdy główny padnie (przeciążenie, limit, brak środków, zły klucz), run jedzie dalej na nim.
// Klucz i adres są per dostawca (te same pola co dla głównego), więc może to być też inny model u tego samego.
const MAX_FALLBACKS = 2;
function fallbacksOf(c) {
  const keys = c.keys || {};
  return (Array.isArray(c.fallbacks) ? c.fallbacks : []).slice(0, MAX_FALLBACKS).map((f) => {
    const def = PROVIDERS[f && f.provider];
    if (!def || !def.loop || !allowedIds().includes(f.provider) || !f.model) return null;
    const key = keys[f.provider] || process.env[ENV_KEYS[f.provider]] || '';
    if (def.needsKey && !key) return null;
    const baseUrl = (c.baseUrls && c.baseUrls[f.provider]) || def.baseUrl || '';
    if (def.baseUrlRequired && !baseUrl) return null;
    return { id: f.provider, model: f.model, key, baseUrl };
  }).filter(Boolean);
}

// Budżet tokenów (wejście + wyjście; odczyty z cache się nie liczą): na jeden run (agent kończy i pisze raport, gdy
// zbliża się do limitu) i na dzień w tym workspace (nowy run nie startuje po przekroczeniu). 0 = bez limitu.
// Do tego miesięczny budżet w USD na cały workspace (lib/spend.js): po jego wyczerpaniu nowy run nie startuje.
const DEFAULT_RUN_TOKENS = Number(process.env.QA_AGENT_TOKEN_LIMIT) || 2000000;
function budgetOf(c) {
  const b = c.budget || {};
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : d);
  const usd = Number(b.monthUsd);
  return { runTokens: n(b.runTokens, DEFAULT_RUN_TOKENS), dayTokens: n(b.dayTokens, Number(process.env.QA_DAY_TOKEN_LIMIT) || 0),
    monthUsd: Number.isFinite(usd) && usd >= 0 && b.monthUsd !== undefined ? Math.round(usd * 100) / 100 : Number(process.env.QA_MONTH_USD_LIMIT) || 0 };
}

// Język raportów agentów: prompty każą pisać po angielsku; inny język z tej listy dopisuje na końcu promptu
// systemowego i zlecenia jedną dyrektywę (koniec, więc stały początek promptu dalej trafia w cache).
// Tylko języki, które znają parsery i audyty raportów (lib/report-format.js, public/js/00-lang.js): angielski i polski.
const REPORT_LANGUAGES = { en: 'English', pl: 'Polish' };
const isLanguage = (l) => typeof l === 'string' && Object.prototype.hasOwnProperty.call(REPORT_LANGUAGES, l);
function reportLanguage() { const l = load().reportLanguage; return isLanguage(l) ? l : 'en'; }
function languageDirective() {
  const l = reportLanguage();
  if (l === 'en') return '';
  const name = REPORT_LANGUAGES[l];
  return `\n\n# Report language\nThis workspace reads its reports in ${name}. Wherever these instructions or the task say to write in English, write the prose in ${name} instead: descriptions, explanations, reasons, steps and expected results. Keep exactly as the template gives them every section heading, label, status word, verdict line and fixed keyword (STATUS, Verdict, TASK OK, NEEDS REWORK, BLOCKED, Severity and the like), because the app parses them. Quote sources word for word in their own language. Code, identifiers, file names and test names stay in English.`;
}

/** The agent command for ACP: a preset, or the user's own command line (split on spaces). */
function acpCommand() {
  const c = load();
  const preset = ACP_PRESETS[c.acpPreset] ? c.acpPreset : 'claude';
  if (preset !== 'custom') return { preset, ...ACP_PRESETS[preset] };
  // Words split on spaces; a part in double quotes may contain spaces (paths on Windows).
  const parts = [...String(c.acpCommand || '').matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] != null ? m[1] : m[2]);
  return { preset, label: ACP_PRESETS.custom.label, command: parts[0] || '', args: parts.slice(1) };
}

/** Who runs the agent of this mode: the Claude Code CLI as always, or the customer's own agent through ACP. */
function runnerFor(mode) {
  const c = current();
  if (c.def.loop) {
    // An API key: the built-in agent loop runs the agent when it only needs the MCP tool servers.
    if (API_MODES.has(mode)) {
      if (c.def.needsKey && !c.key) return { kind: 'unsupported', note: `No API key for ${c.def.label}. Add it in Settings > AI provider.` };
      if (!c.model) return { kind: 'unsupported', note: 'Choose a model name in Settings > AI provider.' };
      // The provider refused exactly this key at its last test: a run would fail at its first call.
      // With a backup provider the run still starts: the agent loop moves to the backup on a refused key.
      if (!c.fallbacks.length && /\b401\b|invalid.*key|authenticat|unauthori[sz]ed|API key not valid/i.test(testFailed())) return { kind: 'unsupported', note: `Your ${c.def.label} key was refused at its last test. Paste a valid key in Settings > AI provider (or Get started), then start the run again.` };
      return { kind: 'api', label: c.def.label, provider: { id: c.id, key: c.key, model: c.model, baseUrl: c.baseUrl }, fallbacks: c.fallbacks, budget: c.budget };
    }
    if (hosted()) return { kind: 'unsupported', note: 'Autotests run code and write into a repository, so they are not part of Flawtrace Cloud yet. The other agents are available.' };
    return { kind: 'claude-cli', note: 'This agent is not available on an API key yet, so it runs on Claude Code.' };
  }
  if (c.id !== 'acp') return { kind: 'claude-cli' };
  const a = acpCommand();
  if (!a.command) return { kind: 'claude-cli', note: 'No agent command set under Settings > AI provider, so this run uses Claude Code.' };
  if (!ACP_MODES.has(mode)) return { kind: 'claude-cli', note: 'This agent is not available on your own agent (ACP) yet, so it runs on Claude Code.' };
  // Only the Claude Code adapter lets Flawtrace limit the agent's built-in tools (Bash, Write, ...), the way the CLI
  // path does. For any other agent the limits are whatever that agent enforces itself.
  return { kind: 'acp', command: a.command, args: a.args, label: a.label, limitsTools: a.preset === 'claude',
    ...(a.preset === 'claude' ? {} : { note: 'Note: for this agent Flawtrace cannot limit its built-in tools; its own permission settings apply.' }) };
}

const mask = (k) => (k ? (k.length > 10 ? k.slice(0, 3) + '…' + k.slice(-4) : '••••') : '');

// The last "Test" of the connection, tied to what was tested (provider, model, address, key) by a hash. A refused key
// stays saved (the user may fix the model instead), but the setup does not count it as connected until a test passes.
// The hash is an HMAC with a random salt of this install (sigSalt in the same file), so it says nothing about the key
// to someone who reads the file elsewhere. A signature from before the salt simply no longer matches.
const crypto = require('crypto');
function saltOf(create) {
  const cfg = load();
  if (typeof cfg.sigSalt === 'string' && cfg.sigSalt.length >= 16) return cfg.sigSalt;
  if (!create) return '';
  cfg.sigSalt = crypto.randomBytes(18).toString('base64url'); save(cfg);
  return cfg.sigSalt;
}
const sigOf = (c, salt) => crypto.createHmac('sha256', salt).update([c.id, c.model, c.baseUrl, c.key].join('\n')).digest('base64url').slice(0, 22);
/** The signature of the settings in use now: take it before a test, so a save during the test does not get its result. */
const testSig = () => sigOf(current(), saltOf(true));
function markTest(ok, error = '', sig = testSig()) {
  const cfg = load();
  cfg.lastTest = { ok: !!ok, error: ok ? '' : String(error).slice(0, 300), sig, at: Date.now() };
  save(cfg);
}
/** The error of the last test, if it failed for exactly the settings in use now; else ''. */
function testFailed() {
  const t = load().lastTest, salt = saltOf(false);
  // A mark from before the salt (a plain SHA-256) still counts until the next test replaces it.
  const legacy = (c) => crypto.createHash('sha256').update([c.id, c.model, c.baseUrl, c.key].join('\n')).digest('base64url').slice(0, 22);
  return t && !t.ok && t.sig === (salt ? sigOf(current(), salt) : legacy(current())) ? t.error || 'The last test failed.' : '';
}
function view() {
  const c = current();
  return {
    testFailed: testFailed(),
    fallbacks: (load().fallbacks || []).slice(0, MAX_FALLBACKS).map((f) => ({ provider: f.provider, model: f.model, baseUrl: ((load().baseUrls || {})[f.provider]) || '', keySet: !!((load().keys || {})[f.provider] || process.env[ENV_KEYS[f.provider]]), keyHint: mask((load().keys || {})[f.provider] || process.env[ENV_KEYS[f.provider]]), active: c.fallbacks.some((x) => x.id === f.provider && x.model === f.model) })),
    budget: c.budget, defaultRunTokens: DEFAULT_RUN_TOKENS,
    selected: c.id, chosen: !!load().provider, model: c.model, baseUrl: c.baseUrl, keySet: !!c.key, keyHint: mask(c.key),
    hosted: hosted(), apiModes: [...API_MODES],
    reportLanguage: reportLanguage(), reportLanguages: Object.entries(REPORT_LANGUAGES).map(([id, label]) => ({ id, label })),
    providers: Object.entries(PROVIDERS).filter(([id]) => allowedIds().includes(id)).map(([id, p]) => ({ id, label: p.label, needsKey: p.needsKey, needsModel: p.needsModel, baseUrlEditable: p.baseUrl !== false, baseUrlRequired: !!p.baseUrlRequired, agents: p.agents, loop: !!p.loop, note: p.note || '', modelHint: p.modelHint || '', defaultBaseUrl: p.baseUrl || '' })),
    acp: c.id === 'acp' ? { preset: acpCommand().preset, command: load().acpCommand || '', presets: Object.entries(ACP_PRESETS).map(([id, p]) => ({ id, label: p.label })), ported: [...ACP_MODES] } : null,
    agentsNote: c.id === 'acp' ? `Ported to your own agent so far: ${[...ACP_MODES].join(', ')}. The other agents still run on Claude Code and the run log says so.` : c.def.agents ? '' : `With this key these agents run on the built-in agent loop: ${[...API_MODES].join(', ')}. ${hosted() ? 'The other agents are not available yet.' : 'The other agents still run on Claude Code.'}`,
  };
}

function update(b) {
  const id = String(b.provider || '');
  if (!PROVIDERS[id] || !allowedIds().includes(id)) throw Object.assign(new Error('Unknown provider'), { code: 400 });
  const cfg = load();
  cfg.provider = id;
  cfg.model = String(b.model || '').trim().slice(0, 200);
  cfg.baseUrls = cfg.baseUrls || {};
  if (PROVIDERS[id].baseUrl !== false) {
    const u = String(b.baseUrl || '').trim();
    if (u) {
      let p; try { p = new URL(u); } catch (_) { throw Object.assign(new Error('The address is not valid.'), { code: 400 }); }
      if (!/^https?:$/.test(p.protocol) || p.username || p.password) throw Object.assign(new Error('Use an http(s) address without a user name or password.'), { code: 400 });
      cfg.baseUrls[id] = p.href.replace(/\/+$/, '');
    } else delete cfg.baseUrls[id];
  }
  if (id === 'acp') {
    if (ACP_PRESETS[b.acpPreset]) cfg.acpPreset = b.acpPreset;
    if (typeof b.acpCommand === 'string') cfg.acpCommand = b.acpCommand.trim().slice(0, 500);
  }
  cfg.keys = cfg.keys || {};
  if (typeof b.key === 'string' && b.key.trim()) cfg.keys[id] = b.key.trim().slice(0, 500);
  if (b.clearKey) delete cfg.keys[id];
  if (Array.isArray(b.fallbacks)) {
    cfg.fallbacks = [];
    for (const f of b.fallbacks.slice(0, MAX_FALLBACKS)) {
      const fid = String((f && f.provider) || '');
      if (!fid) continue;
      if (!PROVIDERS[fid] || !PROVIDERS[fid].loop || !allowedIds().includes(fid)) throw Object.assign(new Error('A backup provider must be one that runs on an API key.'), { code: 400 });
      const model = String(f.model || '').trim().slice(0, 200);
      if (!model) throw Object.assign(new Error('Choose a model name for the backup provider.'), { code: 400 });
      if (fid === id && model === cfg.model) continue; // to samo co główny
      cfg.fallbacks.push({ provider: fid, model });
      if (fid !== id && typeof f.baseUrl === 'string' && f.baseUrl.trim()) {
        let u; try { u = new URL(f.baseUrl.trim()); } catch (_) { throw Object.assign(new Error('The backup address is not valid.'), { code: 400 }); }
        if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw Object.assign(new Error('Use an http(s) address without a user name or password.'), { code: 400 });
        cfg.baseUrls[fid] = u.href.replace(/\/+$/, '');
      }
      if (typeof f.key === 'string' && f.key.trim()) cfg.keys[fid] = f.key.trim().slice(0, 500);
    }
  }
  if (b.budget && typeof b.budget === 'object') {
    const n = (v) => { const x = Number(v); if (!Number.isFinite(x) || x < 0 || x > 1e10) throw Object.assign(new Error('A token budget is a whole number, 0 for no limit.'), { code: 400 }); return Math.floor(x); };
    cfg.budget = { ...(cfg.budget || {}) };
    if (b.budget.runTokens !== undefined && b.budget.runTokens !== '') cfg.budget.runTokens = n(b.budget.runTokens);
    if (b.budget.dayTokens !== undefined && b.budget.dayTokens !== '') cfg.budget.dayTokens = n(b.budget.dayTokens);
    if (b.budget.monthUsd !== undefined && b.budget.monthUsd !== '') {
      const x = Number(b.budget.monthUsd);
      if (!Number.isFinite(x) || x < 0 || x > 1e7) throw Object.assign(new Error('The monthly budget is an amount in USD, 0 for no limit.'), { code: 400 });
      cfg.budget.monthUsd = Math.round(x * 100) / 100;
    }
  }
  if (b.reportLanguage !== undefined) {
    if (!isLanguage(b.reportLanguage)) throw Object.assign(new Error('Choose a report language from the list.'), { code: 400 });
    cfg.reportLanguage = b.reportLanguage;
  }
  save(cfg);
  return view();
}

/**
 * One step on the user's own agent (ChatGPT through Codex, Gemini CLI, ...): a fresh session in an empty folder, no
 * tool allowed, the answer is the agent's last message. Slower than an API call, but it needs only the subscription.
 */
async function acpOnce(system, input, timeoutMs, purpose) {
  const a = acpCommand();
  if (!a.command) throw new Error('No agent command set. Choose one under Settings > AI provider.');
  const fs = require('fs'), os = require('os'), path = require('path');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-acp-'));
  try {
    const r = await require('../acp').runAcp({ command: a.command, args: a.args, cwd, prompt: String(input), systemPrompt: system + '\n\nAnswer directly in your reply. Do not use any tool.', allow: () => false, timeoutMs });
    if (r.timedOut) throw new Error(`${a.label} did not answer within ${Math.round(timeoutMs / 1000)} s.`);
    const text = String(r.lastText || r.text || '').trim();
    if (!text) throw new Error(r.error ? `${a.label}: ${r.error}${r.stderr ? ' (' + r.stderr.trim().split('\n').pop().slice(0, 200) + ')' : ''}` : `${a.label} gave an empty answer.`);
    return { text, costUsd: null, usage: null, provider: 'acp' };
  } finally { try { fs.rmSync(cwd, { recursive: true, force: true }); } catch (_) { /* busy on Windows */ } }
}

/** One step: text in, text out, with the selected provider. */
/** opts.model: another model of the same provider for this step; opts.purpose: what the tokens are counted as. */
async function complete(system, input, { timeoutMs = 240000, model = '', purpose = 'step' } = {}) {
  const c = current();
  const ledger = require('../usage-ledger');
  if (c.id === 'claude-cli' && !hosted()) {
    const { claudeCliOnce } = require('../claude-once');
    const r = await claudeCliOnce(system, input, timeoutMs);
    ledger.add(ledger.tokensOf(r.usage), purpose);
    return { ...r, provider: c.id };
  }
  if (c.id === 'acp') return acpOnce(system, input, timeoutMs, purpose);
  if (c.def.needsKey && !c.key) throw new Error(`No API key for ${c.def.label}. Add it in Settings > AI provider.`);
  if (c.def.needsModel && !c.model) throw new Error('Choose a model name in Settings > AI provider.');
  if (!c.baseUrl) throw new Error('Enter the address of the endpoint in Settings > AI provider.');
  try {
    const m = String(model || '').trim() || c.model;
    const r = await CALLS[c.id]({ key: c.key, model: m, baseUrl: c.baseUrl, system, input, timeoutMs });
    ledger.add(ledger.tokensOf(r.usage), purpose);
    return { text: r.text, costUsd: null, usage: r.usage, provider: c.id, model: m };
  } catch (e) {
    let m = String(e && e.message || e);
    if (c.key) m = m.split(c.key).join('***');
    throw new Error(m);
  }
}

module.exports = { PROVIDERS, REPORT_LANGUAGES, acpCommand, complete, current, languageDirective, markTest, mask, reportLanguage, runnerFor, testFailed, testSig, update, view };
