// A draft of the test process, for the System map tab: steps the user proposes to add and optional steps they would take
// out. It is a design, shown on the board beside the current process and played by the mock run (lib/process-sim.js);
// nothing in it runs an agent. "Copy as proposal" turns it into markdown, which is how a draft becomes a real change.
// Saved per install in DATA_DIR/process-draft.json.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KINDS = { agent: 'Agent step', check: 'Automatic check', human: 'Your decision', output: 'Result' };
const PLACES = ['after', 'with'];
const MAX_STEPS = 24;
const LIMIT = { name: 60, text: 400, gate: 120, note: 2000, agent: 60, skill: 60, skills: 12 };

const bad = (message) => Object.assign(new Error(message), { status: 400 });
/** Plain one-line-ish text: no control characters, trimmed, cut to n. */
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, n);
const slug = (s) => clean(s, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'step';

const empty = () => ({ version: 1, updatedAt: 0, off: [], steps: [], note: '' });

/**
 * Checks a draft against the current flow: known kinds and places, a target that exists before the step, base steps
 * that may be taken out, agents that exist. Returns the clean draft or throws a 400 with a sentence a person can act on.
 * flow: the nodes of lib/system-map.js build(); agentKeys: the keys a step may name. keep: ids of steps already saved;
 * such a step whose target has left the board (the code changed) is dropped and named in `dropped` instead of refusing
 * the whole draft, so the user can go on editing. A new step with an unknown target is still refused.
 */
function validate(input, flow, agentKeys, keep = []) {
  const d = input && typeof input === 'object' ? input : {};
  const byId = new Map((flow || []).map((n) => [n.id, n]));
  const canOff = new Set((flow || []).filter((n) => n.canOff).map((n) => n.id));
  const off = [...new Set((Array.isArray(d.off) ? d.off : []).map((x) => String(x)))];
  for (const id of off) if (!canOff.has(id)) throw bad(`"${clean(id, 40)}" cannot be taken out of the process: only the phases you pick in Full test and the outputs made on request can.`);
  const steps = Array.isArray(d.steps) ? d.steps : [];
  if (steps.length > MAX_STEPS) throw bad(`A draft holds at most ${MAX_STEPS} new steps.`);
  const known = new Set([...byId.keys()].filter((id) => byId.get(id).col != null));
  const ids = new Set();
  const saved = new Set(keep);
  const renamed = new Map(); // an imported id that had to be replaced, so steps placed by it still find it
  const dropped = [];
  const out = steps.map((raw, i) => {
    const s = raw && typeof raw === 'object' ? raw : {};
    const name = clean(s.name, LIMIT.name);
    if (!name) throw bad(`Step ${i + 1} has no name.`);
    const kind = String(s.kind || 'agent');
    if (!KINDS[kind]) throw bad(`"${name}": choose what kind of step it is (agent step, automatic check, your decision or result).`);
    const place = String(s.place || 'after');
    if (!PLACES.includes(place)) throw bad(`"${name}": place it after a step or alongside one.`);
    const target = renamed.get(String(s.target || '')) || String(s.target || '');
    if (!known.has(target) && saved.has(String(s.id || ''))) { dropped.push(name); return null; }
    if (!known.has(target)) throw bad(`"${name}": the step it is placed by is not on the board (any more). Place it again.`);
    let id = String(s.id || '');
    if (!/^x-[a-z0-9-]{1,48}$/.test(id) || ids.has(id) || byId.has(id)) {
      const fresh = 'x-' + slug(name) + '-' + crypto.randomBytes(2).toString('hex');
      if (id && !ids.has(id) && !byId.has(id)) renamed.set(id, fresh);
      id = fresh;
    }
    ids.add(id); known.add(id);
    let agent = String(s.agent || '');
    if (agent && agent !== 'new' && !(agentKeys || []).includes(agent)) throw bad(`"${name}": the agent "${clean(agent, 40)}" does not exist. Pick one from the list or "a new agent".`);
    if (kind === 'human' || kind === 'output') agent = '';
    const skills = [...new Set((Array.isArray(s.skills) ? s.skills : []).map((k) => clean(k, LIMIT.skill)).filter((k) => /^[a-z0-9][a-z0-9-]*$/.test(k)))].slice(0, LIMIT.skills);
    return {
      id, name, kind, place, target, agent,
      newAgent: agent === 'new' ? clean(s.newAgent, LIMIT.agent) : '',
      skills: agent ? skills : [],
      what: clean(s.what, LIMIT.text), gets: clean(s.gets, LIMIT.text), gives: clean(s.gives, LIMIT.text),
      gate: clean(s.gate, LIMIT.gate), stopsOnFail: !!s.stopsOnFail && kind !== 'output',
    };
  }).filter(Boolean);
  const draft = { version: 1, updatedAt: Date.now(), off, steps: out, note: clean(d.note, LIMIT.note) };
  // Not saved with the draft: it says what this save left out.
  if (dropped.length) Object.defineProperty(draft, 'dropped', { value: dropped, enumerable: false });
  return draft;
}

/** Store of one install's draft. */
function store(dataDir) {
  const file = path.join(dataDir, 'process-draft.json');
  return {
    file,
    read() {
      try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return { ...empty(), ...d, off: Array.isArray(d.off) ? d.off : [], steps: Array.isArray(d.steps) ? d.steps : [] }; }
      catch (_) { return empty(); }
    },
    write(draft) { require('./safe-write').safeWrite(file, JSON.stringify(draft, null, 2)); return draft; },
    reset() { try { fs.unlinkSync(file); } catch (_) { /* nothing saved */ } return empty(); },
  };
}

/**
 * The flow with the draft laid in: new steps get their own column after their target, or join its column; taken-out
 * steps carry off: true; columns are numbered again; the verifier's span follows the steps it is tied to. A step whose
 * target is gone (the code changed since the draft was saved) is left out and listed in `orphans`.
 */
function apply(flow, draft) {
  const d = draft || empty();
  const nodes = (flow || []).map((n) => ({ ...n }));
  const cols = [];
  for (const n of nodes) if (n.col != null) (cols[n.col] = cols[n.col] || []).push(n);
  const compact = cols.filter(Boolean);
  const off = new Set(d.off || []);
  for (const n of nodes) if (off.has(n.id) && n.canOff) n.off = true;
  const orphans = [];
  const tail = new Map(); // the last column added after each target, so steps added after the same step keep their order
  for (const s of d.steps || []) {
    const idx = compact.findIndex((c) => c.some((n) => n.id === s.target));
    if (idx < 0) { orphans.push(s.name); continue; }
    const t = compact[idx].find((n) => n.id === s.target);
    const node = {
      id: s.id, custom: true, kind: s.kind, name: s.name, what: s.what, gets: s.gets, gives: s.gives, gate: s.gate,
      stage: t.stage, place: s.place, target: s.target, agents: s.agent && s.agent !== 'new' ? [s.agent] : [],
      newAgent: s.newAgent || '', skillNames: s.skills || [], stopsOnFail: !!s.stopsOnFail, ready: true,
      skills: (s.skills || []).length,
    };
    if (s.place === 'with') compact[idx].push(node);
    else {
      const col = [node];
      compact.splice(compact.indexOf(tail.get(s.target) || compact[idx]) + 1, 0, col);
      tail.set(s.target, col);
    }
  }
  const out = [];
  compact.forEach((c, i) => c.forEach((n) => { n.col = i; out.push(n); }));
  const colOf = (id) => { const n = out.find((x) => x.id === id); return n ? n.col : null; };
  for (const n of nodes) {
    if (n.col != null && out.includes(n)) continue;
    if (n.span) { const a = colOf(n.span[0]), b = colOf(n.span[1]); n.spanCols = [a == null ? 1 : a, b == null ? Math.max(1, compact.length - 3) : b]; }
    out.push(n);
  }
  return { nodes: out, columns: compact.length, orphans };
}

/** How many changes a draft makes (for the toolbar). */
const changes = (draft) => ((draft && draft.steps) || []).length + ((draft && draft.off) || []).length;

/** The draft as a markdown proposal: what is added, where, by whom; what is taken out; the flow as proposed. */
function proposal(flow, draft, agentLabel = (k) => k) {
  const d = draft || empty();
  const { nodes } = apply(flow, d);
  const name = (id) => { const n = nodes.find((x) => x.id === id); return n ? n.name : id; };
  const who = (s) => (s.kind === 'human' ? 'You' : s.agent === 'new' ? `A new agent${s.newAgent ? ': ' + s.newAgent : ''}` : s.agent ? agentLabel(s.agent) : 'The app, no model');
  const L = ['# Proposed change to the test process', '', `Draft from the Flawtrace System map, ${new Date(d.updatedAt || Date.now()).toISOString().slice(0, 10)}. A design: nothing in it runs yet.`, ''];
  if (!changes(d)) L.push('No changes: the draft is the current process.', '');
  if ((d.steps || []).length) {
    L.push('## Steps added', '');
    for (const s of d.steps) {
      L.push(`### ${s.name} (${KINDS[s.kind] || s.kind})`, '');
      L.push(`- Where: ${s.place === 'with' ? 'alongside' : 'after'} ${name(s.target)}`);
      L.push(`- Runs it: ${who(s)}`);
      if ((s.skills || []).length) L.push(`- Skills: ${s.skills.join(', ')}`);
      if (s.what) L.push(`- What it does: ${s.what}`);
      if (s.gets) L.push(`- Gets: ${s.gets}`);
      if (s.gives) L.push(`- Hands on: ${s.gives}`);
      if (s.gate) L.push(`- Gate: ${s.gate}`);
      if (s.stopsOnFail) L.push('- A failure stops the test.');
      L.push('');
    }
  }
  if ((d.off || []).length) {
    L.push('## Steps taken out', '');
    for (const id of d.off) L.push(`- ${name(id)}`);
    L.push('');
  }
  if (d.note) L.push('## Note', '', d.note, '');
  const cols = [];
  for (const n of nodes) if (n.col != null && !n.off) (cols[n.col] = cols[n.col] || []).push(n.name + (n.custom ? ' (new)' : ''));
  L.push('## The flow as proposed', '', cols.filter(Boolean).map((c, i) => `${i + 1}. ${c.join(' + ')}`).join('\n'), '');
  return L.join('\n');
}

module.exports = { KINDS, MAX_STEPS, validate, store, apply, changes, proposal, empty };
