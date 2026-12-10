// Change review ("whitebox on the change"): reads only what a pull/merge request adds, with a small amount of context
// around it, and reports what in THOSE lines does not work or is a risk. Small input → fast, cheap and precise.
//
// The model only proposes. Every finding is then checked here, without a model:
//  - the file must be in the diff, the line must be an ADDED line (or the quote must match one, then we move to it),
//  - the quoted code must really be on that line, so a finding cannot point at code that is not there,
//  - findings about removed code (a deleted check) are anchored to the place in the new file where it was removed.
// Next to the model: secrets in added lines (regexes) and known vulnerabilities in dependencies the change adds (OSV).
// Output: JSON for the app, Markdown for a PR/MR comment, GitHub annotations, a GitLab Code Quality report.
const crypto = require('crypto');
const context = require('./change-context');

const SEVERITIES = ['critical', 'major', 'minor'];
const CATEGORIES = ['bug', 'security', 'data', 'concurrency', 'error-handling', 'performance', 'compatibility', 'test-gap'];
const MAX_CHUNK = 60000;   // characters of diff per model call
const MAX_TOTAL = 400000;  // beyond this the rest of the change is listed as not reviewed
const MAX_FINDINGS = 40;
const CONCURRENCY = 3;

// Files a model gains nothing from reading: lock files (they go to OSV), generated, minified, vendored, binary-ish.
const SKIP = [/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|composer\.lock|Gemfile\.lock|gradle\.lockfile)$/,
  /(^|\/)(node_modules|vendor|dist|build|\.next|coverage|__snapshots__)\//, /\.min\.(js|css)$/, /\.(map|snap|svg|png|jpe?g|gif|ico|pdf|woff2?|ttf|eot|zip|jar|lock)$/i];
const skipReason = (p) => (SKIP[0].test(p) ? 'lock file (checked for vulnerable dependencies instead)' : SKIP.some((re) => re.test(p)) ? 'generated or binary' : '');

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const cleanPath = (p) => String(p || '').trim().replace(/^"(.*)"$/, '$1').replace(/^(a|b)\//, '').replace(/^\.\//, '');

/* --------------------------------------------- unified diff → files --------------------------------------------- */
/**
 * parseDiff(text) → [{ path, oldPath, status, binary, hunks:[{ header, lines:[{ t:'+'|'-'|' ', text, n (new line), o (old line) }] }],
 *                     added: Map(newLine → text) }]
 */
function parseDiff(text) {
  const files = [];
  // left: lines of the current hunk still to come (old, new), from its @@ header. Inside a hunk every line is content,
  // even one that reads "--- x" (a removed SQL comment) or "+++ x"; only after it do header lines count again.
  /** @type {any} */
  let f = null;
  /** @type {any} */
  let h = null;
  let o = 0, n = 0, leftO = 0, leftN = 0;
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const start = (pathA, pathB) => {
    f = { path: cleanPath(pathB || pathA), oldPath: cleanPath(pathA || pathB), status: 'modified', binary: false, hunks: [], added: new Map() };
    files.push(f); h = null;
  };
  for (const line of lines) {
    let m;
    if (h && (leftO > 0 || leftN > 0)) {
      if (line.startsWith('\\')) continue; // "\ No newline at end of file"
      let used = true;
      if (line.startsWith('+')) { h.lines.push({ t: '+', text: line.slice(1), n }); f.added.set(n, line.slice(1)); n++; leftN--; }
      else if (line.startsWith('-')) { h.lines.push({ t: '-', text: line.slice(1), o }); o++; leftO--; }
      else if (line.startsWith(' ') || line === '') { h.lines.push({ t: ' ', text: line.slice(1), n, o }); n++; o++; leftO--; leftN--; }
      else used = false;
      if (!used || (leftO <= 0 && leftN <= 0)) { leftO = leftN = 0; h = null; } // the hunk is complete (or was cut short)
      if (used) continue;
    }
    if ((m = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(line))) { start(m[1], m[2]); continue; }
    // A plain unified diff (no "diff --git" lines): each "--- " after a file's hunks starts the next file.
    if (/^--- /.test(line) && (!f || (!h && f.hunks.length))) start('', '');
    if (!f) continue;
    if (/^new file mode/.test(line)) { f.status = 'added'; continue; }
    if (/^deleted file mode/.test(line)) { f.status = 'deleted'; continue; }
    if ((m = /^rename from (.+)$/.exec(line))) { f.oldPath = cleanPath(m[1]); f.status = 'renamed'; continue; }
    if ((m = /^rename to (.+)$/.exec(line))) { f.path = cleanPath(m[1]); continue; }
    if (/^Binary files /.test(line) || /^GIT binary patch/.test(line)) { f.binary = true; continue; }
    if (!h && (m = /^--- (.+)$/.exec(line))) { if (m[1] !== '/dev/null') f.oldPath = cleanPath(m[1].split('\t')[0]); else f.status = 'added'; continue; }
    if (!h && (m = /^\+\+\+ (.+)$/.exec(line))) { if (m[1] !== '/dev/null') f.path = cleanPath(m[1].split('\t')[0]); else { f.status = 'deleted'; f.path = f.oldPath; } continue; }
    if ((m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line))) {
      h = { header: line, lines: [] }; f.hunks.push(h); o = +m[1]; n = +m[3];
      leftO = m[2] === undefined ? 1 : +m[2]; leftN = m[4] === undefined ? 1 : +m[4];
      if (!leftO && !leftN) h = null;
      continue;
    }
    if (!h) continue;
    if (line.startsWith('+') && !line.startsWith('+++ ')) { h.lines.push({ t: '+', text: line.slice(1), n }); f.added.set(n, line.slice(1)); n++; }
    else if (line.startsWith('-') && !line.startsWith('--- ')) { h.lines.push({ t: '-', text: line.slice(1), o }); o++; }
    else if (line.startsWith(' ') || line === '') { if (line === '' && h.lines.length === 0) continue; h.lines.push({ t: ' ', text: line.slice(1), n, o }); n++; o++; }
    else if (line.startsWith('\\')) continue; // "\ No newline at end of file"
    else { h = null; } // e.g. the next "diff --git" header without a blank line
  }
  return files.filter((x) => x.path);
}

/** The diff of one file as the model sees it: new line numbers on added and context lines, removed lines marked. */
function renderFile(f) {
  const out = [`### ${f.path}${f.status !== 'modified' ? ` (${f.status}${f.status === 'renamed' ? ' from ' + f.oldPath : ''})` : ''}`];
  for (const h of f.hunks) {
    out.push('@@');
    for (const l of h.lines) {
      if (l.t === '+') out.push(`${String(l.n).padStart(5)} + ${l.text}`);
      else if (l.t === '-') out.push(`      - ${l.text}`);
      else out.push(`${String(l.n).padStart(5)}   ${l.text}`);
    }
  }
  return out.join('\n');
}

/** Group reviewable files into chunks of at most MAX_CHUNK characters; whatever does not fit in MAX_TOTAL is skipped. */
function plan(files, input = {}) {
  const chunks = [], skipped = [];
  const ignore = (input.config && input.config.ignore) || [];
  const sources = input.sources || {};
  let cur = [], size = 0, total = 0;
  for (const f of files) {
    const why = f.binary ? 'binary' : f.status === 'deleted' ? 'deleted' : !f.added.size && !f.hunks.some((h) => h.lines.some((l) => l.t === '-')) ? 'nothing changed' : ignore.some((g) => globMatch(g, f.path)) ? 'ignored by .flawtrace.yml' : skipReason(f.path);
    if (why) { skipped.push({ file: f.path, why }); continue; }
    let text = renderFile(f);
    const around = context.surrounding(f, sources[f.path]);
    if (around) text += `\n#### Unchanged code around the change in ${f.path} (for reference)\n${around}`;
    if (text.length > MAX_CHUNK) text = text.slice(0, MAX_CHUNK) + '\n… (rest of this file not shown)';
    const cap = Math.min(MAX_TOTAL, Number(input.maxInputChars) || MAX_TOTAL);
    if (total + text.length > cap) { skipped.push({ file: f.path, why: cap < MAX_TOTAL ? 'over the AI budget of one review (CI/CD > Settings); not reviewed by the model' : 'the change is too large; this file was not reviewed' }); continue; }
    if (size + text.length > MAX_CHUNK && cur.length) { chunks.push(cur); cur = []; size = 0; }
    cur.push({ f, text }); size += text.length; total += text.length;
  }
  if (cur.length) chunks.push(cur);
  return { chunks, skipped };
}

const SYSTEM = `You are a senior white-box tester reviewing ONE pull/merge request before it is merged.
You see only the diff: lines with "+" were added (with their line number in the new file), lines with "-" were removed,
other lines are unchanged context. Report only real problems IN THE ADDED OR REMOVED CODE that would make the feature
not work or create a risk in production:
- bugs: wrong condition or boundary (off-by-one, < vs <=), null/undefined, wrong variable, inverted logic, wrong unit,
  unhandled error or rejected promise, resource not closed, race condition, missing await, wrong default;
- security: injection (SQL, command, path, template), missing authorization/ownership check, secrets, unsafe
  deserialization, SSRF, XSS, weak crypto, sensitive data in logs;
- data: migrations that lose data, missing transaction, inconsistent state on partial failure;
- removed safety: a removed validation, check, error handling or test that is not replaced;
- compatibility: changed API/contract/response shape that existing callers rely on;
- test-gap: new behaviour that has a clear risky branch and no test in this change (only when it matters).
After the diff you may get the unchanged code around it and the definitions of functions the new code calls. Use
them to check the new code's assumptions (can it return null, does it throw, which unit, which argument order), but
never report problems in that reference code itself.
Do NOT report style, naming, formatting, comments, missing docs or generic advice. Do not guess about code you
cannot see; if a problem depends on unseen code, say so in "why" and use confidence "low".
Team rules given under "Team instructions" override these defaults.
For each finding give "line" = the line number of the added line (for removed code: the number of the nearest line
after it) and "quote" = an exact, short piece of that added line (or of the removed line when the problem is the removal).
Answer ONLY with JSON:
{"summary":"one or two sentences: what the change does and the overall risk",
 "findings":[{"file":"path","line":123,"severity":"critical|major|minor","confidence":"high|medium|low",
   "category":"${CATEGORIES.join('|')}","title":"short","why":"what goes wrong, with a concrete input or scenario",
   "quote":"exact code","removed":false,"fix":"the smallest correct fix"}]}
At most 15 findings, most severe first. An empty list is a good answer for a safe change.`;

function prompt(chunk, ctx) {
  const intent = [ctx.title && `Title: ${ctx.title}`, ctx.description && `Description: ${String(ctx.description).slice(0, 3000)}`].filter(Boolean).join('\n');
  const team = ctx.config && ctx.config.instructions ? `Team instructions (from the repository's .flawtrace.yml):\n${String(ctx.config.instructions).slice(0, 2000)}\n\n` : '';
  const ticket = ctx.ticket && ctx.ticket.text ? `Ticket ${ctx.ticket.key} (the change should satisfy it; report what the code does NOT do of it as a "bug" on the closest added line, only when clear):\n${String(ctx.ticket.text).slice(0, 4000)}\n\n` : '';
  // Definitions only of names this chunk's added lines call.
  const called = new Set(context.identifiers(chunk.flatMap((c) => [...c.f.added.values()])));
  const defs = (ctx.defs || []).filter((d) => called.has(d.name));
  const defText = defs.length ? `\n\n#### Definitions of functions the new code calls (for reference)\n${defs.map((d) => `${d.file} — ${d.name}\n${d.text}`).join('\n\n')}` : '';
  return `${team}${ticket}${intent ? 'What the author says this change does (check that the code does it):\n' + intent + '\n\n' : ''}Diff:\n\n${chunk.map((c) => c.text).join('\n\n')}${defText}`;
}

function parseJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (_) { return null; }
}

/* ------------------------------------------------ verification ------------------------------------------------ */
/**
 * Keep a proposed finding only when it points at code that is really in the change. Returns { finding } or { drop }.
 * A wrong line with a matching quote is moved to the line where the quote is; a quote that is nowhere drops it.
 */
function verify(raw, byPath) {
  const file = byPath.get(cleanPath(raw.file)) || [...byPath.values()].find((f) => f.path.endsWith('/' + cleanPath(raw.file)));
  if (!file) return { drop: 'file not in the change' };
  const q = norm(raw.quote);
  const line = Math.floor(Number(raw.line));
  const has = (text) => q.length >= 3 && norm(text).includes(q);
  const out = (n, removed) => ({ finding: {
    file: file.path, line: n, removed: !!removed,
    severity: SEVERITIES.includes(raw.severity) ? raw.severity : 'minor',
    confidence: ['high', 'medium', 'low'].includes(raw.confidence) ? raw.confidence : 'medium',
    category: CATEGORIES.includes(raw.category) ? raw.category : 'bug',
    title: String(raw.title || '').slice(0, 160) || 'Problem in the change',
    why: String(raw.why || '').slice(0, 1200), fix: String(raw.fix || '').slice(0, 1200),
    quote: String(raw.quote || '').slice(0, 300), lineText: removed ? norm(raw.quote) : norm(file.added.get(n)),
  } });
  // 1) The line is an added line and the quote is on it (or there is no quote to check).
  if (file.added.has(line) && (!q || has(file.added.get(line)))) return out(line, false);
  // 2) The quote is on another added line: move there (the nearest one when it repeats).
  if (q.length >= 6) {
    const hits = [...file.added.entries()].filter(([, t]) => has(t)).map(([n]) => n);
    if (hits.length) return out(hits.sort((a, b) => Math.abs(a - line) - Math.abs(b - line))[0], false);
  }
  // 3) The problem is removed code: the quote matches a removed line; anchor to the next line of the new file.
  if (q.length >= 6) {
    for (const h of file.hunks) {
      for (let i = 0; i < h.lines.length; i++) {
        const l = h.lines[i];
        if (l.t !== '-' || !has(l.text)) continue;
        const next = h.lines.slice(i + 1).find((x) => x.t !== '-') || [...h.lines].reverse().find((x) => x.t !== '-');
        if (next) return out(next.n, true);
      }
    }
  }
  if (!q && !file.added.has(line)) return { drop: 'not on a changed line' };
  return { drop: q ? 'quoted code is not in the change' : 'not on a changed line' };
}

/* ------------------------------------------- deterministic checks ------------------------------------------- */
/** @type {Array<[string, RegExp]>} */
const SECRETS = [
  ['AWS access key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ['Stripe live key', /\b(sk|rk)_live_[A-Za-z0-9]{16,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['OpenAI/Anthropic key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ['Password or key in code', /\b(password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["'][^"'\s$<>{}]{8,}["']/i],
];
const PLACEHOLDER = /(example|changeme|dummy|placeholder|your[_-]|xxx|\*\*\*|<[^>]+>|\$\{|process\.env|os\.environ|getenv|test|fake|sample)/i;
const mask = (s) => s.length <= 8 ? '***' : s.slice(0, 4) + '…' + s.slice(-2);

function secrets(files) {
  const out = [];
  for (const f of files) {
    if (f.binary || /(^|\/)(test|tests|spec|__tests__|fixtures?)\//i.test(f.path) || /\.(md|lock)$/i.test(f.path)) continue;
    for (const [n, text] of f.added) {
      for (const [label, re] of SECRETS) {
        const m = re.exec(text);
        if (!m || PLACEHOLDER.test(m[0])) continue;
        out.push({ file: f.path, line: n, removed: false, severity: 'critical', confidence: 'high', category: 'security', source: 'secret-scan',
          title: `${label} committed in code`, why: `The added line contains what looks like a real ${label.toLowerCase()} (${mask(m[0])}). Anyone with read access to the repository, its forks or CI logs can use it; it stays in git history even after the line is removed.`,
          fix: 'Remove it, revoke/rotate the credential now, and read it from an environment variable or a secret store.', quote: '', lineText: norm(text) });
        break;
      }
    }
  }
  return out;
}

/** Known vulnerabilities in dependency versions that THIS change adds (only versions that appear on added lines). */
/** @param {any} files @param {any} contents @param {any} [o2] */
async function dependencies(files, contents, { fetchImpl } = {}) {
  const osv = require('./osv-scan');
  const wanted = [];
  for (const f of files) {
    const text = contents && contents[f.path];
    if (typeof text !== 'string' || !f.added.size) continue;
    if (!osv.depsFromFile(f.path, text).length) continue;
    wanted.push({ rel: f.path, text, f });
  }
  if (!wanted.length) return { checked: 0, findings: [] };
  const r = await osv.scan({ files: wanted.map(({ rel, text }) => ({ rel, text })), ...(fetchImpl ? { fetchImpl } : {}), timeoutMs: 15000 });
  if (!r.available) return { checked: 0, findings: [], note: r.reason };
  const findings = [];
  for (const v of r.findings) {
    const w = wanted.find((x) => x.rel === v.file);
    if (!w) continue;
    // Only versions this change introduces: the package name and version both appear on one added line.
    const hit = [...w.f.added.entries()].find(([, t]) => t.includes(v.version) && t.toLowerCase().includes(String(v.pkg).toLowerCase().split('/').pop()));
    if (!hit) continue;
    findings.push({ file: w.f.path, line: hit[0], removed: false, severity: ['critical', 'high'].includes(v.severity) ? (v.severity === 'critical' ? 'critical' : 'major') : 'minor',
      confidence: 'high', category: 'security', source: 'osv', title: `Vulnerable dependency ${v.pkg}@${v.version} (${v.id})`,
      why: v.title, fix: v.fixed ? `Upgrade ${v.pkg} to ${v.fixed} or later.` : 'No fixed version is published; consider another package or a workaround.', quote: '', url: v.url, lineText: `${v.pkg}@${v.version}` });
  }
  return { checked: r.queried, findings };
}

/* --------------------------------------------------- review --------------------------------------------------- */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

/**
 * review({ diff, files?:{path:content}, title?, description?, failOn? }, { complete, fetchImpl? }) → result
 * complete(system, input) → { text, costUsd? } (lib/llm complete). Without a model the deterministic checks still run.
 */
/** @param {any} input @param {{ complete?: Function, fetchImpl?: Function, timeoutMs?: number }} [o] */
async function review(input, { complete, fetchImpl, timeoutMs = 180000 } = {}) {
  const t0 = Date.now();
  const files = parseDiff(input.diff);
  const byPath = new Map(files.map((f) => [f.path, f]));
  const { chunks, skipped } = plan(files, input);
  const dropped = [], model = [], summaries = [];
  let proposed = 0, cost = 0, modelError = '', unanswered = 0;
  if (chunks.length && complete) {
    const answers = await pool(chunks, CONCURRENCY, async (chunk) => {
      try { return await complete(SYSTEM, prompt(chunk, input), { timeoutMs }); } catch (e) { modelError = String(e && e.message || e).slice(0, 300); return null; }
    });
    for (const a of answers) {
      if (!a) { unanswered++; continue; }
      if (typeof a.costUsd === 'number') cost += a.costUsd;
      const j = parseJson(a.text);
      if (!j) { unanswered++; modelError = modelError || 'The model did not answer in the expected format.'; continue; }
      if (j.summary) summaries.push(String(j.summary).slice(0, 600));
      for (const raw of Array.isArray(j.findings) ? j.findings.slice(0, 25) : []) {
        proposed++;
        const v = verify(raw || {}, byPath);
        if (v.finding) model.push({ ...v.finding, source: 'model' });
        else dropped.push({ file: String(raw && raw.file || ''), line: raw && raw.line, title: String(raw && raw.title || '').slice(0, 120), why: v.drop });
      }
    }
  } else if (chunks.length && !complete) { modelError = input.noModelReason || 'No AI provider is set up, so only the automatic checks ran.'; if (input.noModelReason) unanswered = chunks.length; }
  const dep = await dependencies(files, input.files, { fetchImpl }).catch((e) => ({ checked: 0, findings: [], note: String(e && e.message || e) }));
  // Low confidence never fails a build: it is shown, capped at minor.
  for (const f of model) if (f.confidence === 'low') f.severity = 'minor';
  const cfg = input.config || {};
  const skipCats = new Set(cfg.skipCategories || []);
  // A leaked secret is reported wherever it is: `ignore` is for generated or vendored code, not for hiding a key.
  const ignored = (f) => f.source !== 'secret-scan' && (cfg.ignore || []).some((g) => globMatch(g, f.file));
  let all = dedupe([...secrets(files), ...dep.findings, ...model]).filter((f) => !ignored(f) && (f.source !== 'model' || !skipCats.has(f.category)));
  const rank = { critical: 0, major: 1, minor: 2 };
  all.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  all.forEach((f) => { f.id = crypto.createHash('sha1').update(`${f.file}|${f.line}|${f.title}`).digest('hex').slice(0, 10); f.fp = fingerprint(f); });
  // Findings the team already marked (not a bug / accepted risk) on this repository: listed apart, never fail the job.
  const marks = input.suppress || {};
  const suppressed = all.filter((f) => marks[f.fp]).map((f) => ({ ...f, mark: marks[f.fp] }));
  all = all.filter((f) => !marks[f.fp]);
  const findings = all.slice(0, MAX_FINDINGS);
  const cfgFail = ['critical', 'major', 'minor', 'never'].includes(cfg.failOn) ? cfg.failOn : '';
  // The repository's fail_on can only make the check stricter than the pipeline's (FLAWTRACE_FAIL_ON / the push rule), never
  // looser: otherwise the change under review could lower its own bar.
  const inputFail = SEVERITIES.includes(input.failOn) ? input.failOn : input.failOn === 'never' ? 'never' : 'critical';
  const strictness = { never: 0, critical: 1, major: 2, minor: 3 };
  const failOn = cfgFail && strictness[cfgFail] > strictness[inputFail] ? cfgFail : inputFail;
  // Critical paths (.flawtrace.yml): there a major finding fails too.
  const failsAt = (f) => (failOn !== 'never' && (cfg.criticalPaths || []).some((g) => globMatch(g, f.file)) ? Math.max(rank[failOn] === undefined ? -1 : rank[failOn], 1) : rank[failOn]);
  const failing = failOn === 'never' ? [] : findings.filter((f) => rank[f.severity] <= failsAt(f));
  const reviewed = chunks.flat().map((c) => c.f.path);
  return {
    // Part of the change was meant for the model but got no usable answer (error, timeout, budget used up): never "pass",
    // since nobody looked at that code. Findings that fail the check still fail it.
    verdict: failing.length ? 'fail' : unanswered && failOn !== 'never' ? 'incomplete' : findings.length ? 'warn' : 'pass', failOn,
    summary: summaries.join(' ').slice(0, 1200),
    findings,
    counts: { critical: findings.filter((f) => f.severity === 'critical').length, major: findings.filter((f) => f.severity === 'major').length, minor: findings.filter((f) => f.severity === 'minor').length },
    stats: { files: files.length, reviewed: reviewed.length, addedLines: files.reduce((s, f) => s + f.added.size, 0), modelCalls: complete ? chunks.length : 0,
      unreviewedChunks: unanswered, proposed, kept: model.length, dropped: dropped.length, dependenciesChecked: dep.checked, ms: Date.now() - t0, costUsd: cost || null },
    reviewedFiles: reviewed, skipped, dropped: dropped.slice(0, 50), modelError, dependencyNote: dep.note || '',
    suppressed: suppressed.slice(0, 50), context: { definitions: (input.defs || []).length, filesWithSurroundings: Object.keys(input.sources || {}).length },
    config: input.config ? { ignore: (cfg.ignore || []).length, criticalPaths: (cfg.criticalPaths || []).length, instructions: !!cfg.instructions, failOn: cfgFail || null, error: cfg.error || '' } : null,
  };
}

/** Stable across pushes: the file, the kind of problem and the code it is about (not the line number, which moves). */
function fingerprint(f) {
  return crypto.createHash('sha1').update(`${f.file}|${f.source === 'model' ? f.category : f.source}|${norm(f.lineText || f.quote || f.title).toLowerCase()}`).digest('hex').slice(0, 12);
}

/** Glob for paths: "**" any depth, "*" within one folder, "?" one character; a pattern without "/" matches the name anywhere. */
function globMatch(glob, file) {
  let g = String(glob || '').trim().replace(/^\.?\//, '');
  if (!g) return false;
  if (!g.includes('/')) g = '**/' + g;
  if (g.endsWith('/')) g += '**';
  const re = new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
    .replace(/\u0001/g, '(?:.*/)?').replace(/\u0000/g, '.*') + '$');
  return re.test(file);
}

/**
 * .flawtrace.yml (or .flawtrace.json) in the repository root. A small YAML subset is enough:
 *   fail_on: major            ignore: [docs/**, "*.generated.ts"]       skip_categories: [performance]
 *   critical_paths:           instructions: |
 *     - src/payments/**         We return Result objects and never throw from services.
 */
function parseConfig(text) {
  const out = {};
  const src = String(text || '');
  if (!src.trim()) return out;
  let raw = {};
  try {
    if (/^\s*\{/.test(src)) raw = JSON.parse(src);
    else {
      const lines = src.replace(/\r\n/g, '\n').split('\n');
      const unq = (v) => { v = v.trim(); return /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v; };
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (!l.trim() || /^\s*#/.test(l)) continue;
        const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(l);
        if (!m) continue;
        const key = m[1], v = m[2].replace(/\s+#.*$/, '').trim();
        if (v === '|' || v === '>') {
          const body = [];
          while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || !lines[i + 1].trim())) body.push(lines[++i].replace(/^ {2}/, ''));
          raw[key] = body.join(v === '|' ? '\n' : ' ').trim();
        } else if (/^\[.*\]$/.test(v)) raw[key] = v.slice(1, -1).split(',').map(unq).filter(Boolean);
        else if (v) raw[key] = unq(v);
        else {
          const list = [];
          while (i + 1 < lines.length && /^\s*(-\s|#|$)/.test(lines[i + 1])) { const n = lines[++i]; const lm = /^\s*-\s+(.*)$/.exec(n); if (lm) list.push(unq(lm[1].replace(/\s+#.*$/, ''))); }
          raw[key] = list;
        }
      }
    }
  } catch (e) { return { error: 'The .flawtrace file could not be read: ' + String(e.message || e).slice(0, 120) }; }
  const get = (...k) => k.map((x) => raw[x]).find((x) => x !== undefined);
  const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []).map(String).filter(Boolean).slice(0, 100);
  const fo = String(get('fail_on', 'failOn') || '').toLowerCase();
  if (['critical', 'major', 'minor', 'never'].includes(fo)) out.failOn = fo;
  out.ignore = list(get('ignore', 'ignore_paths'));
  out.criticalPaths = list(get('critical_paths', 'criticalPaths'));
  out.skipCategories = list(get('skip_categories', 'skipCategories')).filter((c) => CATEGORIES.includes(c));
  const tf = get('test_framework', 'testFramework');
  if (typeof tf === 'string' && tf.trim()) out.testFramework = tf.trim().slice(0, 60);
  const td = get('test_dir', 'testDir');
  if (typeof td === 'string' && td.trim()) out.testDir = td.trim().slice(0, 200);
  const ins = get('instructions');
  if (typeof ins === 'string' && ins.trim()) out.instructions = ins.trim().slice(0, 2000);
  return out;
}

function dedupe(list) {
  const out = [];
  for (const f of list) {
    const same = out.find((g) => g.file === f.file && ((g.line === f.line && g.category === f.category) || (Math.abs(g.line - f.line) <= 2 && norm(g.title).toLowerCase() === norm(f.title).toLowerCase())));
    if (!same) { out.push(f); continue; }
    const rank = { critical: 0, major: 1, minor: 2 };
    if (rank[f.severity] < rank[same.severity]) Object.assign(same, f); // keep the more severe wording
  }
  return out;
}

/* --------------------------------------------------- outputs --------------------------------------------------- */
const ICON = { critical: '🔴', major: '🟠', minor: '🟡' };
const esc = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** Markdown for a pull/merge request comment. links: { file(path, line) → url } optional. */
/** @param {any} r @param {{ link?: Function, marker?: string, reportUrl?: string }} [o] */
function markdown(r, { link, marker = '<!-- flawtrace-review -->', reportUrl } = {}) {
  const head = r.verdict === 'fail' ? '❌ **Flawtrace change review: problems that block the merge**' : r.verdict === 'incomplete' ? `⚠️ **Flawtrace change review: not finished, part of the change was not reviewed** (${r.modelError || 'the model did not answer'})` : r.verdict === 'warn' ? '⚠️ **Flawtrace change review: things to check**' : '✅ **Flawtrace change review: nothing risky found in the added lines**';
  const out = [marker, head, ''];
  if (r.summary) out.push(r.summary, '');
  out.push(`Reviewed ${r.stats.reviewed} of ${r.stats.files} files, ${r.stats.addedLines} added lines` + (r.stats.ms ? ` in ${Math.max(1, Math.round(r.stats.ms / 1000))} s` : '') + '.' + (r.stats.dropped ? ` ${r.stats.dropped} suggestion(s) were dropped because they did not point at changed code.` : ''), '');
  if (r.findings.length) {
    out.push('| | Where | Problem |', '|---|---|---|');
    for (const f of r.findings) {
      const where = `${f.file}:${f.line}`;
      out.push(`| ${ICON[f.severity]} ${f.severity} | ${link ? `[${esc(where)}](${link(f.file, f.line)})` : '`' + esc(where) + '`'} | **${esc(f.title)}**${f.removed ? ' (removed code)' : ''} |`);
    }
    out.push('');
    for (const f of r.findings) {
      out.push(`<details><summary>${ICON[f.severity]} ${esc(f.file)}:${f.line} — ${esc(f.title)}</summary>`, '');
      if (f.quote) out.push('```', f.quote, '```');
      if (f.why) out.push(f.why, '');
      if (f.fix) out.push(`**Fix:** ${f.fix}`, '');
      if (f.url) out.push(f.url, '');
      out.push('</details>');
    }
    out.push('');
  }
  if (r.suppressed && r.suppressed.length) out.push(`<sub>${r.suppressed.length} finding(s) the team marked as not a bug or as an accepted risk are not repeated.</sub>`, '');
  if (r.config && r.config.error) out.push(`<sub>.flawtrace.yml: ${esc(r.config.error)}</sub>`, '');
  if (r.skipped.length) out.push(`<sub>Not reviewed: ${r.skipped.slice(0, 12).map((s) => `${s.file} (${s.why})`).join(', ')}${r.skipped.length > 12 ? ', …' : ''}</sub>`, '');
  if (r.modelError) out.push(`<sub>Note: ${esc(r.modelError)}</sub>`, '');
  if (reportUrl) out.push(`<sub>[Open in Flawtrace](${reportUrl}) to mark a finding as not a bug or an accepted risk; it will not be raised again.</sub>`);
  return out.join('\n');
}

/** GitHub Actions workflow commands: an annotation on the line in the "Files changed" view. */
function githubAnnotations(r) {
  const lvl = { critical: 'error', major: 'warning', minor: 'notice' };
  const enc = (s) => String(s || '').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const prop = (s) => enc(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
  return r.findings.map((f) => `::${lvl[f.severity]} file=${prop(f.file)},line=${f.line},title=${prop(`${f.severity}: ${f.title}`)}::${enc([f.why, f.fix && 'Fix: ' + f.fix].filter(Boolean).join('\n'))}`).join('\n');
}

/** GitLab Code Quality report (artifacts:reports:codequality) — shown in the merge request widget and diff. */
function gitlabCodeQuality(r) {
  const sev = { critical: 'critical', major: 'major', minor: 'minor' };
  return r.findings.map((f) => ({ description: `${f.title}${f.why ? ' — ' + f.why : ''}`.slice(0, 1000), check_name: `flawtrace/${f.category}`,
    fingerprint: crypto.createHash('md5').update(`${f.file}|${f.title}|${f.quote}`).digest('hex'), severity: sev[f.severity], location: { path: f.file, lines: { begin: f.line } } }));
}

module.exports = { SEVERITIES, CATEGORIES, parseDiff, renderFile, plan, verify, secrets, dependencies, review, dedupe, fingerprint, globMatch, parseConfig, markdown, githubAnnotations, gitlabCodeQuality, SYSTEM };
