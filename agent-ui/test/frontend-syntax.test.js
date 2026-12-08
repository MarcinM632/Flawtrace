// The UI's scripts (public/js) are plain <script> files with no build step: a syntax error in any of them, or one
// top-level name declared in two files (they share one global scope), blanks the whole UI. Nothing else checked that.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const DIR = path.join(__dirname, '..', 'public', 'js');
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.js')).sort();

test('every UI script parses', () => {
  assert.ok(files.length > 10);
  for (const f of files) {
    try { new vm.Script(fs.readFileSync(path.join(DIR, f), 'utf8'), { filename: f }); } catch (e) { assert.fail(`${f}: ${e.message}`); }
  }
});

test('no top-level const, let or class is declared in two UI scripts', () => {
  const seen = new Map();
  for (const f of files) {
    for (const m of fs.readFileSync(path.join(DIR, f), 'utf8').matchAll(/^(?:const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
      assert.ok(!seen.has(m[1]) || seen.get(m[1]) === f, `"${m[1]}" is declared in ${seen.get(m[1])} and ${f}: the second script fails to load`);
      seen.set(m[1], f);
    }
  }
});

test('index.html loads every UI script, and only existing ones', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const loaded = [...html.matchAll(/<script[^>]+src="\/?js\/([^"?]+)/g)].map((m) => m[1]);
  for (const f of loaded) assert.ok(files.includes(f), `index.html loads js/${f}, which does not exist`);
  for (const f of files) assert.ok(loaded.includes(f), `js/${f} exists but index.html does not load it`);
});
