// Which skills a run really used. An agent with its own folder loads its skills with the Skill tool (or reads their
// SKILL.md): the run's tool events say which it loaded, and every skill of its folder is expected. The other agents get
// their skills pasted into the system prompt (lib/prompts.js, lib/uitest.js); those are recorded as "in the prompt",
// with any SKILL.md that could not be read. Nothing here calls a model.
const fs = require('fs');
const path = require('path');
const { AGENTS_ROOT } = require('./config');

// Skills an agent loads only when their condition holds (agents/claudeAgentTestDesign/CLAUDE.md: whitebox-handoff when
// earlier reviews exist, technique-coverage when a section uses a technique).
const OPTIONAL = { design: ['whitebox-handoff', 'technique-coverage'] };
const SHARED_DIR = { qamcp: 'qamcp-skills', execution: 'qamcp-skills', pentest: 'pentest-skills', uitest: 'uitest-skills', autotest: 'autotest-skills' };

/** Skills of a folder that have a SKILL.md: [{ name, description }]. Script-only folders (validators) are left out. */
function folderSkills(dir) {
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch (_) { return []; }
  const out = [];
  for (const name of names) {
    let md; try { md = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8'); } catch (_) { continue; }
    const m = /^---[\s\S]*?\bdescription:\s*(.+)$/m.exec(md);
    out.push({ name, description: m ? m[1].trim().replace(/^["']|["']$/g, '') : '' });
  }
  return out;
}

/** Names of the skills pasted into the prompt of a mode, and those whose SKILL.md is missing. */
function inlined(mode) {
  const names = mode && SHARED_DIR[mode] ? require('./system-map').modeSkillNames()[mode] || [] : [];
  const missing = names.filter((n) => !fs.existsSync(path.join(AGENTS_ROOT, '_shared', SHARED_DIR[mode], n, 'SKILL.md')));
  return { names, missing };
}

/** Skills the run loaded, from its tool events: `Skill: <name>` and reads of `.../<name>/SKILL.md`. */
function loadedFrom(events) {
  const seen = new Map();
  for (const e of events || []) {
    if (!e || e.type !== 'tool' || typeof e.text !== 'string') continue;
    let name = null;
    const s = /^Skill:\s*([\w.-]+)/.exec(e.text);
    if (s) name = s[1];
    else { const rd = /^Read:\s*.*[\\/]([\w.-]+)[\\/]SKILL\.md\b/.exec(e.text); if (rd) name = rd[1]; }
    if (name && !seen.has(name)) seen.set(name, e.who === 'sub' ? 'sub' : 'main');
  }
  return [...seen].map(([name, who]) => ({ name, who }));
}

/**
 * The skills record of one run. `cwd` is the agent's working folder (its own folder for folder agents).
 * { expected, optional, loaded, missing, inPrompt, inPromptMissing }; null for an agent that has no skills.
 */
function summary({ mode, ownFolder, cwd, events }) {
  if (!ownFolder) {
    const inl = inlined(mode);
    if (!inl.names.length) return null;
    return { expected: [], optional: [], loaded: [], missing: [], inPrompt: inl.names.filter((n) => !inl.missing.includes(n)), inPromptMissing: inl.missing };
  }
  const all = folderSkills(path.join(cwd, '.claude', 'skills')).map((s) => s.name);
  if (!all.length) return null;
  const optional = all.filter((n) => (OPTIONAL[mode] || []).includes(n));
  const expected = all.filter((n) => !optional.includes(n));
  const loaded = loadedFrom(events).filter((s) => all.includes(s.name));
  const got = new Set(loaded.map((s) => s.name));
  return { expected, optional, loaded, missing: expected.filter((n) => !got.has(n)), inPrompt: [], inPromptMissing: [] };
}

/** One line for the run view and the history. */
function describe(s) {
  if (!s) return '';
  if (!s.expected.length) return `Skills in the prompt: ${s.inPrompt.join(', ') || 'none'}` + (s.inPromptMissing.length ? `; missing SKILL.md: ${s.inPromptMissing.join(', ')}` : '');
  const used = s.expected.filter((n) => !s.missing.includes(n)).length;
  return `Skills loaded: ${used} of ${s.expected.length}` + (s.missing.length ? `; not loaded: ${s.missing.join(', ')}` : '');
}

module.exports = { OPTIONAL, describe, folderSkills, inlined, loadedFrom, summary };
