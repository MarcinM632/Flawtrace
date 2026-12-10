// Context for the change review: a little more than the diff, still small.
//  1. The code around each change: the enclosing function (found upward from the hunk) and a few lines after it.
//  2. The definitions of the functions the ADDED lines call (found with git grep), so the model can check what they
//     return, throw and expect instead of guessing ("can this be null?", "seconds or milliseconds?").
// Pure and dependency-free: it is also inlined into the CI client script served to pipelines.
'use strict';

const MAX_DEFS = 10;            // definitions per review
const DEF_LINES = 30;           // lines of each definition
const MAX_DEFS_CHARS = 14000;
const MAX_FILE_CTX = 9000;      // characters of surrounding code per file
const UP = 80, DOWN = 25;       // how far to look for the enclosing function, how much to show after a hunk

// Calls that tell nothing about the change (language keywords, built-ins, ubiquitous library methods).
const NOISE = new Set(('if for while switch catch return function typeof instanceof new await async super this self print println printf ' +
  'require import from export define len str int float bool list dict set tuple range map filter reduce forEach some every find findIndex ' +
  'includes indexOf push pop shift unshift slice splice concat join split trim replace replaceAll match test exec toString toLowerCase ' +
  'toUpperCase parseInt parseFloat Number String Boolean Array Object JSON Math Date Promise Error Set Map log info warn error debug ' +
  'then resolve reject assert expect describe it test beforeEach afterEach keys values entries assign freeze stringify parse isArray ' +
  'append extend get put post patch delete format sprintf len isinstance hasattr getattr setattr open close equals hashCode valueOf ' +
  'Optional of ok err unwrap clone sort sorted reversed min max sum abs round floor ceil now emit on off once call apply bind').split(' '));
const KEYWORD_DEF = /^\s*(?:export\s+)?(?:default\s+)?(?:public\s+|private\s+|protected\s+|internal\s+|static\s+|final\s+|override\s+|abstract\s+|async\s+|virtual\s+|suspend\s+)*(?:function\*?\s+\w|def\s+\w|func\s+|fn\s+\w|class\s+\w|interface\s+\w|(?:const|let|var)\s+\w+\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>|\w+\s*=>)|[\w<>\[\],.?\s]+\s+\w+\s*\([^;{]*\)\s*(?:throws\s+[\w., ]+)?\s*\{|\w+\s*\([^;{)]*\)\s*\{|\w+\s*:\s*(?:async\s*)?function|async\s+\w+\s*\()/;

/** Names the added lines call, most frequent first: foo(…), obj.foo(…), Foo::bar(…). */
function identifiers(addedLines) {
  const count = new Map();
  for (const line of addedLines) {
    const code = String(line).replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$|#.*$/, '');
    for (const m of code.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
      const n = m[1];
      if (n.length < 3 || NOISE.has(n) || /^[A-Z_]+$/.test(n)) continue;
      count.set(n, (count.get(n) || 0) + 1);
    }
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 16);
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Does this line define `name` (function, method, arrow, class)? Language-agnostic patterns. */
function definesName(text, name) {
  const n = esc(name);
  return new RegExp(`(?:function\\*?\\s+${n}\\b|\\bdef\\s+${n}\\b|\\bfunc\\s+(?:\\([^)]*\\)\\s*)?${n}\\b|\\bfn\\s+${n}\\b|\\bclass\\s+${n}\\b|` +
    `\\b${n}\\s*[:=]\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*(?::\\s*[^=]+)?=>|[A-Za-z_$][\\w$]*\\s*=>)|` +
    `^\\s*(?:export\\s+)?(?:(?:public|private|protected|internal|static|final|override|abstract|async|virtual|suspend|synchronized)\\s+)*(?:[\\w<>\\[\\],.?]+\\s+)?${n}\\s*\\([^;]*\\)\\s*(?:throws\\s+[\\w., ]+)?\\s*(?:\\{|:|=>|$))`).test(text)
    && !new RegExp(`^\\s*(?:return|await|if|else|while|for|new)\\b`).test(text);
}

const isTestPath = (p) => /(^|\/)(tests?|spec|__tests__|__mocks__|fixtures?)\//i.test(p) || /\.(spec|test)\.[a-z]+$/i.test(p) || /(^|\/)test_[^/]+\.py$/.test(p);
const SKIP_PATH = /(^|\/)(node_modules|vendor|dist|build|target|\.git|coverage)\//;

/**
 * Definitions of the called names. grep(name) → [{ file, line, text }] (lines containing the word);
 * read(file) → the file's text or null. Definitions inside the changed hunks are left out (the diff shows them).
 */
/** @param {{ names: string[], grep: Function, read: Function, inChange?: (file: string, line: number) => boolean }} o */
function findDefs({ names, grep, read, inChange = () => false }) {
  const defs = [];
  let size = 0;
  const cache = new Map();
  const lines = (file) => { if (!cache.has(file)) { const t = read(file); cache.set(file, t == null ? null : String(t).split('\n')); } return cache.get(file); };
  for (const name of names) {
    if (defs.length >= MAX_DEFS || size >= MAX_DEFS_CHARS) break;
    let hits = [];
    try { hits = grep(name) || []; } catch (_) { hits = []; }
    const found = hits.filter((h) => !SKIP_PATH.test(h.file) && definesName(h.text, name) && !inChange(h.file, h.line));
    if (!found.length || found.length > 4) continue; // not found, or too ambiguous to help
    found.sort((a, b) => Number(isTestPath(a.file)) - Number(isTestPath(b.file)));
    for (const h of found.slice(0, 2)) {
      if (isTestPath(h.file)) continue;
      const all = lines(h.file);
      if (!all) continue;
      // The doc comment above the definition says what it returns or throws: keep up to 6 comment lines.
      let start = h.line;
      while (start > 1 && h.line - start < 6 && /^\s*(\/\*\*?|\*|\/\/|#(?!include)|@\w|"""|''')/.test(all[start - 2] || '')) start--;
      const lead = all.slice(start - 1, h.line - 1);
      const text = all.slice(h.line - 1, h.line - 1 + DEF_LINES);
      // Stop at the end of the definition when it is visible (a line back at the starting indentation).
      const ind = (text[0].match(/^\s*/) || [''])[0].length;
      let end = text.length;
      for (let i = 1; i < text.length; i++) { const t = text[i]; if (t.trim() && (t.match(/^\s*/) || [''])[0].length <= ind && !/^\s*[)\]}]/.test(t) && i > 1) { end = i; break; } if (/^\s*}\s*;?\s*$/.test(t) && (t.match(/^\s*/) || [''])[0].length === ind) { end = i + 1; break; } }
      const snippet = [...lead, ...text.slice(0, end)].map((t, i) => `${String(start + i).padStart(5)}   ${t}`).join('\n');
      if (size + snippet.length > MAX_DEFS_CHARS) break;
      defs.push({ name, file: h.file, line: h.line, text: snippet });
      size += snippet.length;
    }
  }
  return defs;
}

/** Line ranges of the new file worth showing around a file's hunks (enclosing function start … a bit after). */
function windows(content, hunks) {
  const lines = String(content).split('\n');
  const out = [];
  for (const h of hunks) {
    const nums = h.lines.filter((l) => l.t !== '-').map((l) => l.n);
    if (!nums.length) continue;
    const first = Math.min(...nums), last = Math.max(...nums);
    let from = Math.max(1, first - 30);
    for (let i = first - 1; i >= Math.max(1, first - UP); i--) { if (KEYWORD_DEF.test(lines[i - 1] || '')) { from = i; break; } }
    out.push({ from, to: Math.min(lines.length, last + DOWN) });
  }
  out.sort((a, b) => a.from - b.from);
  const merged = [];
  for (const w of out) { const p = merged[merged.length - 1]; if (p && w.from <= p.to + 3) p.to = Math.max(p.to, w.to); else merged.push({ ...w }); }
  return merged;
}

/** The unchanged code around the hunks of one file (the lines the diff does not already show). */
function surrounding(f, content) {
  if (typeof content !== 'string' || !content) return '';
  const lines = content.split('\n');
  const shown = new Set();
  for (const h of f.hunks) for (const l of h.lines) if (l.t !== '-') shown.add(l.n);
  const parts = [];
  let size = 0;
  for (const w of windows(content, f.hunks)) {
    let block = [], gap = false;
    for (let n = w.from; n <= w.to; n++) {
      if (shown.has(n)) { if (block.length && !gap) { block.push('    …   (changed code, see the diff)'); gap = true; } continue; }
      gap = false;
      block.push(`${String(n).padStart(5)}   ${lines[n - 1]}`);
    }
    const text = block.join('\n').replace(/(\n {4}… {3}\(changed code, see the diff\))+$/, '');
    if (!text.trim() || /^ {4}…/.test(text) && block.length === 1) continue;
    if (size + text.length > MAX_FILE_CTX) break;
    parts.push(text); size += text.length;
  }
  return parts.join('\n    ⋯\n');
}

module.exports = { identifiers, definesName, findDefs, windows, surrounding, isTestPath, MAX_DEFS };
