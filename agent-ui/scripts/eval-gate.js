#!/usr/bin/env node
// Did the last benchmark run keep the accepted level? Compares the newest line of eval/history.jsonl with
// eval/baseline.json (lib/accuracy.js gate) and exits 1 when recall fell or false alarms grew past the allowed margin.
//
//   node scripts/eval-gate.js                 check (CI runs it after `npm run eval`)
//   node scripts/eval-gate.js --accept        make the newest result the baseline (commit eval/baseline.json)
//   node scripts/eval-gate.js --tolerance 0.1 allow 10 points of recall instead of 5
const fs = require('fs');
const path = require('path');
const acc = require('../lib/accuracy');

const dir = process.env.QA_EVAL_DIR || path.join(__dirname, '..', 'eval');
const arg = (n) => { const i = process.argv.indexOf('--' + n); return i < 0 ? null : (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true); };
const b = acc.benchmark(dir, { last: 1 });

if (arg('accept')) {
  if (!b.latest) { console.error('No benchmark result to accept. Run npm run eval first.'); process.exit(1); }
  const base = { acceptedAt: new Date().toISOString(), commit: b.latest.commit, tickets: b.latest.tickets, recall: b.latest.recall, found: b.latest.found, total: b.latest.total, falseAlarms: b.latest.falseAlarms, falseAlarmsSlack: (b.baseline && b.baseline.falseAlarmsSlack) ?? 1 };
  fs.writeFileSync(path.join(dir, 'baseline.json'), JSON.stringify(base, null, 2) + '\n');
  console.log(`Baseline accepted: recall ${Math.round(base.recall * 100)}% (${base.found}/${base.total}), false alarms ${base.falseAlarms}. Commit eval/baseline.json.`);
  process.exit(0);
}
const g = acc.gate(b.latest, b.baseline, { tolerance: Number(arg('tolerance')) || 0.05 });
for (const r of g.reasons) console.log((g.ok ? '' : 'REGRESSION: ') + r);
if (!g.ok && process.env.GITHUB_ACTIONS) for (const r of g.reasons) console.log(`::error title=Benchmark regression::${r}`);
process.exit(g.ok ? 0 : 1);
