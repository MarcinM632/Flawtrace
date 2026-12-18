// How long a run will take and what it will cost, said before it starts. Computed from the runs this install already
// made (every run records its cost and its start and end), so it is the team's own number, not a promise:
//
//   - per agent: the median and the 80th percentile of the last finished runs (typical, and a bad case);
//   - an agent that has never run borrows the median of all agents and says it is rough;
//   - a Full test adds its phases up; the API and UI tracks run at the same time, so only the longer one counts for time;
//   - the agent steps of the process draft add their agent's figure; a step beside the tracks runs at the same time as them.
const LAST = 20;

const quantile = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const i = (s.length - 1) * q; const lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
const round = (x, d = 2) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

/** Finished runs as { agent, costUsd, minutes }, newest first. */
function samples(metas) {
  return (metas || []).filter((m) => m && m.status === 'done' && m.finishedAt && m.startedAt && m.finishedAt > m.startedAt)
    .sort((a, b) => b.finishedAt - a.finishedAt)
    .map((m) => ({ agent: m.agent, costUsd: Number(m.costUsd) || 0, minutes: (m.finishedAt - m.startedAt) / 60000 }));
}

function stats(list) {
  if (!list.length) return null;
  const c = list.map((x) => x.costUsd), t = list.map((x) => x.minutes);
  return { runs: list.length, costUsd: round(quantile(c, 0.5)), costUsdHigh: round(quantile(c, 0.8)), minutes: round(quantile(t, 0.5), 1), minutesHigh: round(quantile(t, 0.8), 1) };
}

/** One agent: its own last runs, else the median of every agent (rough), else nothing known. */
function forAgent(metas, agent, all = samples(metas)) {
  const own = all.filter((x) => x.agent === agent).slice(0, LAST);
  if (own.length) return { agent, basis: 'own', ...stats(own) };
  const any = all.slice(0, LAST * 3);
  if (any.length) return { agent, basis: 'rough', ...stats(any) };
  return { agent, basis: 'none', runs: 0, costUsd: null, costUsdHigh: null, minutes: null, minutesHigh: null };
}

/**
 * A Full test. phases: which of static, whitebox, design, api, ui will run; family: the analysis agent of the whitebox
 * phase (core, svc, mcp).
 */
function forFullTest(metas, { phases = ['static', 'design', 'api', 'ui'], family = 'core', steps = [] } = {}) {
  const all = samples(metas);
  const AG = { static: 'static', whitebox: family, analysis: 'analysis', design: 'design', api: 'execution', ui: 'uitest' };
  /** @type {any[]} */
  const parts = phases.filter((p) => AG[p]).map((p) => ({ phase: p, ...forAgent(metas, AG[p], all) }));
  for (const s of steps || []) if (s && s.agent) parts.push({ phase: 'step', slot: s.slot, ...forAgent(metas, s.agent, all) });
  const together = (p) => ['api', 'ui'].includes(p.phase) || (p.phase === 'step' && p.slot === 'execute');
  if (!parts.length || parts.every((p) => p.basis === 'none')) return { basis: 'none', parts, costUsd: null, minutes: null };
  const sum = (k) => round(parts.reduce((s, p) => s + (p[k] || 0), 0), k.startsWith('cost') ? 2 : 1);
  // Time: the sequential phases add up, then the longer of the two execution tracks.
  const time = (k) => { const seq = parts.filter((p) => !together(p)).reduce((s, p) => s + (p[k] || 0), 0); const par = Math.max(0, ...parts.filter(together).map((p) => p[k] || 0)); return round(seq + par, 1); };
  const basis = parts.every((p) => p.basis === 'own') ? 'own' : 'rough';
  return { basis, parts, costUsd: sum('costUsd'), costUsdHigh: sum('costUsdHigh'), minutes: time('minutes'), minutesHigh: time('minutesHigh') };
}

/** "~6 min, ~$0.80 (up to 11 min, $1.40)" or '' when nothing is known. */
function text(e) {
  if (!e || e.costUsd == null) return '';
  const m = (x) => (x < 1 ? '<1 min' : Math.round(x) + ' min');
  const usd = (x) => '$' + x.toFixed(2);
  const hi = e.minutesHigh != null && (e.minutesHigh > e.minutes * 1.2 || e.costUsdHigh > e.costUsd * 1.2) ? ` (up to ${m(e.minutesHigh)}, ${usd(e.costUsdHigh)})` : '';
  return `~${m(e.minutes)}, ~${usd(e.costUsd)}${hi}`;
}

module.exports = { forAgent, forFullTest, text, samples, quantile };
