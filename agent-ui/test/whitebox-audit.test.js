// The app's own check of an Analyses (whitebox) report, without the model: what the validator script demands (evidence
// for every finding, its consequence, the three jobs, every changed file named, files read), code quotes against the
// cited lines, and the rules quoted in "Powinno być:" against the ticket and the pages read in the run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rf = require('../lib/report-format');

const FIX = path.join(__dirname, 'fixtures');
const SHOP = path.join(__dirname, '..', 'eval', 'shop');
const TICKET = fs.readFileSync(path.join(__dirname, '..', 'eval', 'tickets', 'BENCH-3.md'), 'utf8');
const CHANGED = ['openapi.json', 'public/app.js', 'server.js', 'src/cart.js', 'src/config.js', 'src/discounts.js'];

/** A run folder as prepare leaves it for BENCH-3: kod-przed (develop), kod-po (the branch) and the diff. */
function runDir(log = []) {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-wb-'));
  fs.cpSync(path.join(SHOP, 'base'), path.join(wd, 'kod-przed'), { recursive: true });
  fs.cpSync(path.join(SHOP, 'base'), path.join(wd, 'kod-po'), { recursive: true });
  fs.cpSync(path.join(SHOP, 'change'), path.join(wd, 'kod-po'), { recursive: true });
  // Only the headers matter to the check; a lock file is not a file to review.
  fs.writeFileSync(path.join(wd, 'BENCH-3.diff'), [...CHANGED, 'package-lock.json'].map((f) => `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n`).join(''));
  if (log) fs.writeFileSync(path.join(wd, rf.SOURCE_LOG), log.map((l) => JSON.stringify(l)).join('\n') + (log.length ? '\n' : ''));
  return wd;
}
const audit = (report, wd) => [...rf.auditEvidence(report, wd, { srcQuotes: true }).issues, ...rf.auditWhitebox(report, wd),
  ...rf.auditSourceQuotes(report, wd, TICKET, { lines: /^Powinno być:/, prefix: 'whitebox' })];

test('the changed files come from the diffs of the run, without lock files', () => {
  const wd = runDir();
  try { assert.deepEqual(rf.changedFiles(wd).sort(), CHANGED); } finally { fs.rmSync(wd, { recursive: true, force: true }); }
});

test('an invented whitebox report is caught: code quotes, files, evidence, accounting, rules and pages', () => {
  const wd = runDir([]);
  try {
    const issues = audit(fs.readFileSync(path.join(FIX, 'whitebox-invented.txt'), 'utf8'), wd);
    const by = Object.fromEntries(issues.map((i) => [i.code, i]));
    assert.deepEqual(Object.keys(by).sort(), ['evidence-missing-file', 'evidence-quote-missing', 'whitebox-file-unaccounted', 'whitebox-files-not-read', 'whitebox-no-proof', 'whitebox-number-not-in-source', 'whitebox-page-not-read']);
    // Code at a real line that says something else, in "Dowód:" and in "Co się dzieje:" (src: file:line).
    assert.deepEqual(by['evidence-quote-missing'].items, ['src/discounts.js:12', 'src/config.js:5', 'src/config.js:4']);
    assert.deepEqual(by['evidence-missing-file'].items, ['src/ratelimit.js:3']);
    assert.deepEqual(by['whitebox-no-proof'].items, ['4. Orders lose the code']);
    assert.deepEqual(by['whitebox-file-unaccounted'].items, ['openapi.json', 'public/app.js', 'server.js']);
    assert.match(by['whitebox-files-not-read'].text, /says 2 files read, but the diff changes 6/);
    assert.match(by['whitebox-number-not-in-source'].text, /valid for 30 days/);
    assert.deepEqual(by['whitebox-page-not-read'].items, ['Discount policy v2']);
  } finally { fs.rmSync(wd, { recursive: true, force: true }); }
});

test('an honest whitebox report passes, and "Brak krytycznych przypadków" needs no numbered findings', () => {
  const wd = runDir([]);
  try {
    const honest = fs.readFileSync(path.join(FIX, 'whitebox-honest.txt'), 'utf8');
    assert.deepEqual(audit(honest, wd), []);
    const none = honest.split('\n').filter((l) => !/^(\d+\. |Co się|Powinno|Dlaczego|Ścieżka|Dowód)/.test(l)).join('\n').replace(/^BENCH-3\n/, 'BENCH-3\nBrak krytycznych przypadków: the change matches the ticket.\n').replace(/^(Sprawdzone i czyste:.*)$/m, '$1 ; config.js: shipping constants');
    assert.deepEqual(audit(none, wd).map((i) => i.code), []);
    // Without the three closing lines the report says nothing about the contacts and the rest of the system.
    const bare = none.split('\n').filter((l) => !/^(Integracje|Poza zmianą|Sprawdzone i czyste):/.test(l)).join('\n');
    assert.deepEqual(audit(bare, wd).map((i) => i.code).sort(), ['whitebox-file-unaccounted', 'whitebox-missing-lines']);
  } finally { fs.rmSync(wd, { recursive: true, force: true }); }
});

test('a static-mode run (no diff) is not asked to account for files, and code-like quotes are left to the code check', () => {
  const wd = runDir();
  try {
    fs.rmSync(path.join(wd, 'BENCH-3.diff'));
    const r = 'NOTICKET-0\nwhitebox: 1 | diff: 0 | mode: static\nBrak krytycznych przypadków: nothing found.\nIntegracje: none, no externally visible element changed\nPoza zmianą: no symbol changed, the base branch only\nSprawdzone i czyste: cart.js: totals\nPowinno być: "FREE_SHIPPING_FROM = 200" (src: BENCH-3, src/config.js:4)';
    assert.deepEqual(rf.auditWhitebox(r, wd), []);
    assert.deepEqual(rf.auditSourceQuotes(r, wd, TICKET, { lines: /^Powinno być:/, prefix: 'whitebox' }), []);
  } finally { fs.rmSync(wd, { recursive: true, force: true }); }
});
