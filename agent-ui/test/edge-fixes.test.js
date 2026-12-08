// Edge cases found in the review: diff lines that look like headers, plain multi-file diffs, two repositories with the
// same name, and one damaged review file among good ones.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.QA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-edge-'));
const cr = require('../lib/change-review');

test('diff: a removed "-- comment" and an added "++ x" line inside a hunk are content, not headers', () => {
  const d = ['diff --git a/q.sql b/q.sql', '--- a/q.sql', '+++ b/q.sql', '@@ -1,3 +1,3 @@', ' select 1;', '--- old comment', '++++ starts with plus signs', ' end;',
    'diff --git a/b.js b/b.js', '--- a/b.js', '+++ b/b.js', '@@ -1 +1,2 @@', ' x', '+y'].join('\n');
  const files = cr.parseDiff(d);
  assert.deepEqual(files.map((f) => [f.path, [...f.added]]), [['q.sql', [[2, '+++ starts with plus signs']]], ['b.js', [[2, 'y']]]]);
  assert.equal(files[0].hunks[0].lines.filter((l) => l.t === '-').length, 1);
});

test('diff: a plain unified diff with several files keeps them apart', () => {
  const d = ['--- a/one.js', '+++ b/one.js', '@@ -1 +1,2 @@', ' a', '+b', '--- a/two.js', '+++ b/two.js', '@@ -1 +1,2 @@', ' c', '+d'].join('\n');
  assert.deepEqual(cr.parseDiff(d).map((f) => [f.path, [...f.added]]), [['one.js', [[2, 'b']]], ['two.js', [[2, 'd']]]]);
});

test('sources: two repositories with the same name get separate folders; one address is kept once', () => {
  const sources = require('../lib/sources');
  sources.save({ repos: [{ url: 'https://github.com/org1/app.git' }, { url: 'https://github.com/org2/app.git' }, { url: 'https://github.com/org1/app.git' }] });
  assert.deepEqual(sources.read().repos.map((r) => [r.name, r.url]), [['app', 'https://github.com/org1/app.git'], ['app-2', 'https://github.com/org2/app.git']]);
});

test('CI reviews: one damaged file does not leave the other interrupted reviews "running"', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ci-'));
  const rev = path.join(dir, 'ci', 'reviews');
  fs.mkdirSync(rev, { recursive: true });
  fs.writeFileSync(path.join(rev, 'aaaaaaaaaaaa.json'), '{ broken');
  fs.writeFileSync(path.join(rev, 'bbbbbbbbbbbb.json'), JSON.stringify({ id: 'bbbbbbbbbbbb', status: 'running' }));
  require('../lib/ci').create({ dataDir: dir });
  assert.equal(JSON.parse(fs.readFileSync(path.join(rev, 'bbbbbbbbbbbb.json'), 'utf8')).status, 'error');
});
