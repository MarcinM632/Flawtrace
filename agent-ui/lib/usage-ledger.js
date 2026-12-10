// @ts-check
// Tokens used by single-step model calls (change reviews, prompt helpers), per day and purpose. Agent runs keep their
// own usage in the run; this ledger is the rest, so the workspace's daily budget covers both.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

const FILE = path.join(DATA_DIR, 'usage-steps.json');
const KEEP_DAYS = 40;
const dayKey = (t = new Date()) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
const read = () => { try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; } };

function add(tokens, purpose = 'step') {
  const n = Math.max(0, Math.floor(Number(tokens) || 0));
  if (!n) return;
  const j = read();
  const d = dayKey();
  j[d] = j[d] || {};
  j[d][purpose] = (j[d][purpose] || 0) + n;
  for (const k of Object.keys(j).sort().slice(0, -KEEP_DAYS)) delete j[k];
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(j)); fs.renameSync(tmp, FILE); } catch (_) { /* accounting must not break a call */ }
}
/** Tokens used today: all purposes, or one. */
function today(purpose) {
  const d = read()[dayKey()] || {};
  return purpose ? d[purpose] || 0 : Object.values(d).reduce((s, n) => s + n, 0);
}
const tokensOf = (usage) => (usage ? (Number(usage.input) || 0) + (Number(usage.output) || 0) : 0);

module.exports = { add, today, tokensOf, dayKey };
