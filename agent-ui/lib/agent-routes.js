// Agents by address: which agent runs each phase of a Full test for a given application address.
// A rule is an address (a host, or a host and a path) and an agent per phase. A Full test whose page address falls
// under a rule runs with that rule's agents; the most specific rule wins (the longest matching path). Only agents that
// can do the work of a phase are accepted for it, so a rule cannot send a design job to the UI browser.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** The phases of a Full test, the agent each runs by default, and the agents that can take its place. */
const PHASES = {
  static: { label: 'Static review', def: 'static', allowed: ['static', 'planning', 'analysis', 'core', 'svc', 'mcp'] },
  whitebox: { label: 'Whitebox', def: null, allowed: ['core', 'svc', 'mcp', 'analysis'] }, // default: the code family of the test
  analysis: { label: 'Test analysis', def: 'analysis', allowed: ['analysis', 'planning'] },
  design: { label: 'Test design', def: 'design', allowed: ['design', 'implementation'] },
  api: { label: 'API execution', def: 'execution', allowed: ['execution', 'qamcp', 'pentest'] },
  ui: { label: 'UI execution', def: 'uitest', allowed: ['uitest'] },
};
const MAX_RULES = 100;
const err = (status, message) => Object.assign(new Error(message), { status });

/** An address to { host, path } for matching: no scheme needed, no query, no trailing slash, lower-case host. */
function parse(addr) {
  const s = String(addr || '').trim();
  if (!s) throw err(400, 'Enter an address, for example shop.example.com or https://shop.example.com/admin.');
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s); } catch (_) { throw err(400, 'The address is not valid. Use a host such as shop.example.com, optionally with a path.'); }
  if (!/^https?:$/.test(u.protocol)) throw err(400, 'Use an http or https address.');
  if (u.username || u.password) throw err(400, 'Leave the user name and password out of the address.');
  return { host: u.host.toLowerCase(), path: (u.pathname || '/').replace(/\/+$/, '') || '' };
}
const shown = (p) => p.host + p.path;

/** Checks the agents of a rule: a known phase, an allowed agent. Missing phases keep their default. */
function cleanAgents(input, AGENTS) {
  const out = {};
  for (const [phase, key] of Object.entries(input && typeof input === 'object' ? input : {})) {
    if (!key) continue;
    const ph = PHASES[phase];
    if (!ph) throw err(400, `Unknown phase "${phase}". Use: ${Object.keys(PHASES).join(', ')}.`);
    if (!ph.allowed.includes(key) || !AGENTS[key]) throw err(400, `${ph.label} cannot run "${(AGENTS[key] && AGENTS[key].label) || key}". It can run: ${ph.allowed.map((k) => (AGENTS[k] ? AGENTS[k].label : k)).join(', ')}.`);
    out[phase] = key;
  }
  return out;
}

function create({ file, AGENTS, now = () => Date.now() }) {
  let rules = [];
  try { rules = JSON.parse(fs.readFileSync(file, 'utf8')).filter((r) => r && r.id && r.host); } catch (_) { rules = []; }
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(rules, null, 1)); fs.renameSync(tmp, file);
  };
  // A rule saved before an agent was taken off a phase keeps working: that phase falls back to its default agent.
  const fit = (agents) => Object.fromEntries(Object.entries(agents || {}).filter(([ph, k]) => PHASES[ph] && PHASES[ph].allowed.includes(k)));
  const view = (r) => ({ ...r, agents: fit(r.agents), address: shown(r) });

  /** The rule for an address: same host, and the rule's path is the start of the address's path; longest path wins. */
  function resolve(addr) {
    let p; try { p = parse(addr); } catch (_) { return null; }
    const hit = rules.filter((r) => r.host === p.host && (!r.path || p.path === r.path || p.path.startsWith(r.path + '/')))
      .sort((a, b) => b.path.length - a.path.length)[0];
    return hit ? view(hit) : null;
  }

  return {
    PHASES,
    list: () => rules.map(view),
    resolve,
    /** Adds a rule, or replaces the rule of the same address (or of id, when it is given). */
    save({ id, address, agents, name }) {
      const p = parse(address);
      const a = cleanAgents(agents, AGENTS);
      if (!Object.keys(a).length) throw err(400, 'Pick an agent for at least one phase.');
      const same = rules.find((r) => (id ? r.id === id : r.host === p.host && r.path === p.path));
      if (id && !same) throw err(404, 'No such rule.');
      const clash = rules.find((r) => r !== same && r.host === p.host && r.path === p.path);
      if (clash) throw err(409, `The address ${shown(p)} already has its agents. Change that rule instead.`);
      if (!same && rules.length >= MAX_RULES) throw err(409, `At most ${MAX_RULES} addresses. Remove one first.`);
      const rec = { id: same ? same.id : crypto.randomBytes(6).toString('hex'), host: p.host, path: p.path, name: String(name || '').trim().slice(0, 80), agents: a, updatedAt: now(), createdAt: same ? same.createdAt : now() };
      if (same) rules[rules.indexOf(same)] = rec; else rules.unshift(rec);
      save();
      return view(rec);
    },
    remove(id) {
      const i = rules.findIndex((r) => r.id === id);
      if (i < 0) throw err(404, 'No such rule.');
      rules.splice(i, 1); save();
      return { ok: true };
    },
  };
}

module.exports = { create, parse, cleanAgents, PHASES };
