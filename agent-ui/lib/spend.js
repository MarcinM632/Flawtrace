// What the workspace spent on agent runs this calendar month, against its monthly budget (Settings > AI provider),
// and what one confirmed defect cost. Pure: the caller hands in the runs and the defects.
const monthStart = (t = Date.now()) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); };
const nextMonth = (t = Date.now()) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(); };
const round = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** USD of the runs started this month. A run that is still going counts with what it has used so far. */
function monthSpent(metas, now = Date.now()) {
  const from = monthStart(now);
  return metas.reduce((s, m) => s + (m && m.startedAt >= from ? Number(m.costUsd) || 0 : 0), 0);
}

/**
 * The month in one object: spent, the limit and what is left, the runs, how many had no known cost (an agent on a
 * subscription reports none), the spend per agent, the defects confirmed this month and the cost of one.
 */
function month({ metas = [], defects = [], limitUsd = 0, now = Date.now() } = {}) {
  const from = monthStart(now);
  const mine = metas.filter((m) => m && m.startedAt >= from);
  const spent = monthSpent(mine, now);
  const byAgent = {};
  for (const m of mine) byAgent[m.agent] = (byAgent[m.agent] || 0) + (Number(m.costUsd) || 0);
  const found = defects.filter((d) => d && d.createdAt >= from).length;
  return {
    from, resetsAt: nextMonth(now), spentUsd: round(spent), limitUsd: round(limitUsd), leftUsd: limitUsd ? round(Math.max(0, limitUsd - spent)) : null,
    usedPct: limitUsd ? Math.min(999, Math.round((spent / limitUsd) * 100)) : null, over: !!limitUsd && spent >= limitUsd,
    runs: mine.length, costUnknown: mine.filter((m) => m.costUnknown).length,
    byAgent: Object.entries(byAgent).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([agent, usd]) => ({ agent, usd: round(usd) })),
    defects: found, perDefectUsd: found ? round(spent / found) : null,
  };
}

/** The refusal when the month is used up, in words for the user; '' when a run may start. */
function refusal(metas, limitUsd, now = Date.now()) {
  if (!limitUsd) return '';
  const spent = monthSpent(metas, now);
  if (spent < limitUsd) return '';
  const day = new Date(nextMonth(now)).toLocaleDateString('en', { day: 'numeric', month: 'long' });
  return `The monthly budget of this workspace is used up ($${spent.toFixed(2)} of $${Number(limitUsd).toFixed(2)} this month). It resets on ${day}; you can raise it in Settings > AI provider.`;
}

module.exports = { month, monthSpent, refusal, monthStart };
