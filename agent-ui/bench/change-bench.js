#!/usr/bin/env node
// Benchmark of the change review (lib/change-review): seeded bugs in small pull requests, and clean changes.
// Each case is put in a throw-away git repository (before → after), reviewed exactly as in CI (the diff with 12 lines
// of context, the surrounding code and the definitions of called functions from git grep), and scored:
//   recall      — seeded bugs found on the right line (±2),
//   precision   — model findings that are a seeded bug, of all model findings that survived verification,
//   false alarms— model findings on clean changes; "false fail" = a clean change the default gate would block,
//   context     — recall on the bugs that need code outside the diff.
//
// Usage:
//   node bench/change-bench.js             scores the hand-written reference answers (bench/change-reference.json):
//                                          checks the harness, verification and scoring, NOT a model
//   node bench/change-bench.js --live      reviews with the AI provider set in Flawtrace (Settings › AI provider)
//   node bench/change-bench.js --live --compare   the same, with and without context, side by side
//   --json  result as JSON;  --case <id>  one case
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const cr = require('../lib/change-review');
const cc = require('../lib/change-context');
const { CASES } = require('./change-cases');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

/** A git repository with the case's before and after commits; returns the review input as the CI client builds it. */
function prepare(c, { withContext = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chg-bench-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const write = (files) => {
    for (const f of execFileSync('git', ['ls-files'], { cwd: dir, encoding: 'utf8' }).split('\n').filter(Boolean)) if (!(f in files)) fs.rmSync(path.join(dir, f));
    for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); }
  };
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 'b@b'); g('config', 'user.name', 'b');
  write(c.before); g('add', '-A'); g('commit', '-qm', 'before', '--allow-empty');
  write(c.after); g('add', '-A'); g('commit', '-qm', c.title);
  const diff = g('diff', '--no-color', '-U12', '--find-renames', 'HEAD~1', 'HEAD');
  const input = { diff, title: c.title };
  if (withContext) {
    const files = cr.parseDiff(diff).filter((f) => f.added.size);
    input.sources = Object.fromEntries(files.map((f) => [f.path, c.after[f.path]]).filter(([, t]) => typeof t === 'string'));
    const grep = (name) => { try { return g('grep', '-n', '-w', '-I', '-F', '-e', name).split('\n').filter(Boolean).map((l) => { const m = /^(.+?):(\d+):(.*)$/.exec(l); return m && { file: m[1], line: +m[2], text: m[3] }; }).filter(Boolean); } catch (_) { return []; } };
    const byPath = new Map(files.map((f) => [f.path, f]));
    input.defs = cc.findDefs({ names: cc.identifiers(files.flatMap((f) => [...f.added.values()])), grep, read: (f) => c.after[f] || null, inChange: (f, n) => !!(byPath.get(f) && byPath.get(f).added.has(n)) });
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return input;
}

const lineOf = (c, bug) => (c.after[bug.file] || '').split('\n').findIndex((l) => l.includes(bug.at)) + 1;

function score(c, r) {
  const model = r.findings.filter((f) => f.source === 'model');
  const bugs = c.bugs.map((b) => {
    const at = lineOf(c, b);
    const by = model.filter((f) => f.file === b.file && Math.abs(f.line - at) <= 2);
    return { what: b.what, line: at, found: by.length > 0, needsContext: !!b.needsContext, by: by.map((f) => `${f.severity}: ${f.title}`) };
  });
  const matching = model.filter((f) => c.bugs.some((b) => f.file === b.file && Math.abs(f.line - lineOf(c, b)) <= 2));
  return {
    id: c.id, clean: !!c.clean, bugs, found: bugs.filter((b) => b.found).length, total: bugs.length,
    findings: model.length, matching: matching.length, falseAlarms: model.length - matching.length,
    falseFail: !!c.clean && r.verdict === 'fail', dropped: r.stats.dropped, ms: r.stats.ms,
    extra: model.filter((f) => !matching.includes(f)).map((f) => `${f.file}:${f.line} ${f.severity}: ${f.title}`),
  };
}

function totals(rows) {
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  const ctx = rows.flatMap((r) => r.bugs.filter((b) => b.needsContext));
  const findings = sum('findings'), matching = sum('matching');
  return {
    recall: `${sum('found')}/${sum('total')}`, recallPct: Math.round((sum('found') / Math.max(1, sum('total'))) * 100),
    precisionPct: findings ? Math.round((matching / findings) * 100) : null,
    falseAlarmsOnClean: rows.filter((r) => r.clean).reduce((s, r) => s + r.findings, 0), falseFails: rows.filter((r) => r.falseFail).length,
    contextRecall: `${ctx.filter((b) => b.found).length}/${ctx.length}`, dropped: sum('dropped'),
  };
}

async function run({ live, withContext }) {
  const ref = live ? null : JSON.parse(fs.readFileSync(path.join(__dirname, 'change-reference.json'), 'utf8'));
  const llm = live ? require('../lib/llm') : null;
  const rows = [];
  for (const c of CASES.filter((x) => !opt('--case') || x.id === opt('--case'))) {
    const input = prepare(c, { withContext });
    let current = c.id;
    const complete = live ? (s, i, o) => llm.complete(s, i, o) : async () => ({ text: JSON.stringify(ref[current] || { findings: [] }) });
    const r = await cr.review(input, { complete });
    if (r.modelError) throw new Error(`${c.id}: ${r.modelError}`);
    rows.push(score(c, r));
  }
  return { rows, totals: totals(rows) };
}

function print(label, res) {
  console.log(`\n${label}`);
  for (const r of res.rows) {
    const status = r.clean ? (r.findings ? `✗ ${r.findings} false alarm(s)${r.falseFail ? ', would block the merge' : ''}` : '✓ clean') : `${r.found}/${r.total} found${r.falseAlarms ? `, ${r.falseAlarms} other finding(s)` : ''}`;
    console.log(`  ${r.id.padEnd(26)} ${status}${r.dropped ? ` (${r.dropped} dropped by verification)` : ''}`);
    for (const b of r.bugs.filter((x) => !x.found)) console.log(`      missed: line ${b.line} — ${b.what}${b.needsContext ? ' [needs context]' : ''}`);
    for (const x of r.extra) console.log(`      extra:  ${x}`);
  }
  const t = res.totals;
  console.log(`  recall ${t.recall} (${t.recallPct}%), precision ${t.precisionPct == null ? '—' : t.precisionPct + '%'}, needs-context bugs ${t.contextRecall}, false alarms on clean changes ${t.falseAlarmsOnClean} (${t.falseFails} would block), dropped by verification ${t.dropped}`);
}

if (require.main === module) (async () => {
  const live = has('--live');
  const out = {};
  out.withContext = await run({ live, withContext: true });
  if (has('--compare') && !live) console.log('--compare needs --live: the reference answers are the same with and without context.');
  if (has('--compare') && live) out.withoutContext = await run({ live, withContext: false });
  if (has('--json')) { console.log(JSON.stringify(out, null, 1)); return; }
  if (!live) console.log('Reference answers (bench/change-reference.json): this checks the harness and the verification, not a model. Use --live for a model.');
  print(live ? 'With context (surrounding code + definitions of called functions)' : 'Reference', out.withContext);
  if (out.withoutContext) print('Diff only (no context)', out.withoutContext);
})().catch((e) => { console.error(e.message || e); process.exit(1); });

module.exports = { prepare, score, totals };
