// How efficiently one phase run worked, for the benchmark history (scripts/eval.js) and the Benchmark tab: tokens, turns,
// cost, tool calls, skills it should have loaded and did not, and the problems the app's own report check and the
// verifier left. All of it comes from the saved run; nothing calls a model.
const { billableTokens } = require('./scope');

/** One run's numbers. `run` is what GET /api/runs/:id returns ({ meta, events }). */
function fromRun(run) {
  const m = (run && run.meta) || {};
  const ev = (run && run.events) || [];
  const u = m.usage || null;
  const calls = ev.filter((e) => e.type === 'tool' || e.type === 'endpoint' || e.type === 'browser');
  const a = m.audit || null;
  const v = a && a.verifier;
  return {
    tokens: u ? billableTokens(u) : null,
    turns: u ? u.turns || 0 : null,
    costUsd: typeof m.costUsd === 'number' ? m.costUsd : null,
    tools: calls.length,
    subTools: calls.filter((e) => e.who === 'sub').length,
    skillsExpected: (m.skills && m.skills.expected || []).length,
    skillsMissing: (m.skills && m.skills.missing) || [],
    auditIssues: a ? (a.issues || []).filter((i) => !/^verify-/.test(i.code || '')).length : null,
    verifierIssues: v && v.ran ? (a.issues || []).filter((i) => /^verify-/.test(i.code || '')).length : null,
    corrected: !!(a && a.corrected),
  };
}

/** Sums over the tickets of one round, per stage: { stage: { runs, tokens, turns, costUsd, tools, skillsMissing, ... } }. */
function sum(perTicket) {
  const out = {};
  for (const stages of perTicket) {
    for (const [k, e] of Object.entries(stages || {})) {
      if (!e) continue;
      const o = out[k] || (out[k] = { runs: 0, tokens: 0, turns: 0, costUsd: 0, tools: 0, subTools: 0, skillsMissing: 0, auditIssues: 0, verifierIssues: 0, corrected: 0 });
      o.runs++;
      o.tokens += e.tokens || 0; o.turns += e.turns || 0; o.costUsd = Math.round((o.costUsd + (e.costUsd || 0)) * 100) / 100;
      o.tools += e.tools; o.subTools += e.subTools || 0; o.skillsMissing += e.skillsMissing.length; o.auditIssues += e.auditIssues || 0; o.verifierIssues += e.verifierIssues || 0;
      if (e.corrected) o.corrected++;
    }
  }
  return out;
}

/** Lines for the console summary of a round. */
function text(totals) {
  return Object.entries(totals).map(([k, o]) => `  ${k}: ${o.runs} run(s), ${o.tokens} tokens, ${o.turns} turns, ${o.tools} tool calls, $${o.costUsd}`
    + `${o.skillsMissing ? `, ${o.skillsMissing} skill(s) not loaded` : ''}${o.auditIssues ? `, ${o.auditIssues} report-check problem(s) left` : ''}`
    + `${o.verifierIssues ? `, ${o.verifierIssues} verifier problem(s) left` : ''}${o.corrected ? `, corrected ${o.corrected}x` : ''}`).join('\n');
}

module.exports = { fromRun, sum, text };
