// CI/CD: tokens for pipelines, change reviews requested by a pipeline, and the files a team needs to switch it on.
//  - A CI token is "ftci_<workspace>_<secret>". Only its SHA-256 is kept; the full token is shown once, at creation.
//    The workspace part lets the hosted gateway route the call without a session; this process still checks the secret.
//  - A review is a job: the pipeline posts the diff, polls for the result, and gets back Markdown for the PR/MR comment,
//    GitHub annotations and a GitLab Code Quality report, plus a verdict that decides the exit code.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const changeReview = require('./change-review');

const KEEP = 200;            // reviews kept on disk
const RUNNING_MAX = 2;       // reviews running at once; the rest wait
const MAX_TOKENS = 20;

/** @param {any} o */
function create({ dataDir, complete, workspaceId = process.env.QA_ORG_ID || 'local', fetchImpl, ticketFor = null, dayBudget = () => null, usedToday = () => require('./usage-ledger').today('change-review') } = {}) {
  const dir = path.join(dataDir, 'ci');
  const revDir = path.join(dir, 'reviews');
  const tokFile = path.join(dir, 'tokens.json');
  fs.mkdirSync(revDir, { recursive: true });
  const jobs = new Map();
  const queue = [];
  // Reviews that were waiting or running when the process stopped will not finish: say so instead of "running" forever.
  // One file at a time: a single damaged file must not leave the others "running" for ever.
  let revFiles = [];
  try { revFiles = fs.readdirSync(revDir); } catch (_) { /* nothing to fix */ }
  for (const f of revFiles) {
    if (!/^[a-f0-9]{12}\.json$/.test(f)) continue;
    const p = path.join(revDir, f);
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (j.status === 'queued' || j.status === 'running') { j.status = 'error'; j.error = 'Interrupted by a restart of Flawtrace. Push again to repeat the review.'; j.finished = Date.now(); fs.writeFileSync(p, JSON.stringify(j)); }
    } catch (e) { console.error(`CI review ${f} skipped (damaged): ${e.message}`); }
  }
  let running = 0;

  /* ------------------------------------------------ tokens ------------------------------------------------ */
  const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
  const readTokens = () => { try { const j = JSON.parse(fs.readFileSync(tokFile, 'utf8')); return Array.isArray(j) ? j : []; } catch (_) { return []; } };
  const writeTokens = (list) => { const tmp = tokFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(list, null, 1), { mode: 0o600 }); fs.renameSync(tmp, tokFile); };
  const publicToken = (t) => ({ id: t.id, name: t.name, hint: t.hint, created: t.created, lastUsed: t.lastUsed || null, uses: t.uses || 0 });

  function createToken(name) {
    const list = readTokens();
    if (list.length >= MAX_TOKENS) throw Object.assign(new Error(`At most ${MAX_TOKENS} CI tokens. Revoke one you no longer use.`), { code: 409 });
    // Tylko litery i cyfry (32 znaki, ~190 bitów): token zaznacza się w całości dwuklikiem, a `_` zostaje wyłącznie
    // separatorem ftci_<workspace>_<sekret>. Starsze tokeny z `_`/`-` w sekrecie są nadal przyjmowane.
    const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let secret = '';
    while (secret.length < 32) for (const b of crypto.randomBytes(48)) if (b < 248 && secret.length < 32) secret += ABC[b % 62];
    const token = `ftci_${workspaceId}_${secret}`;
    const t = { id: crypto.randomBytes(6).toString('hex'), name: String(name || '').trim().slice(0, 60) || 'CI', hash: sha(token), hint: secret.slice(-4), created: Date.now() };
    list.push(t); writeTokens(list);
    return { token, ...publicToken(t) };
  }
  function revokeToken(id) {
    const list = readTokens();
    const next = list.filter((t) => t.id !== id);
    if (next.length === list.length) throw Object.assign(new Error('No such token'), { code: 404 });
    writeTokens(next); return { ok: true };
  }
  const listTokens = () => readTokens().map(publicToken);
  /** The token from "Authorization: Bearer …", or null. Records when it was last used. */
  function authenticate(req) {
    const m = /^Bearer\s+(ftci_[A-Za-z0-9]+_[A-Za-z0-9_-]{20,})\s*$/.exec(String(req.headers.authorization || ''));
    if (!m) return null;
    const h = Buffer.from(sha(m[1]), 'hex');
    const list = readTokens();
    const t = list.find((x) => { const b = Buffer.from(x.hash, 'hex'); return b.length === h.length && crypto.timingSafeEqual(b, h); });
    if (!t) return null;
    if (!t.lastUsed || Date.now() - t.lastUsed > 60000) { t.lastUsed = Date.now(); t.uses = (t.uses || 0) + 1; try { writeTokens(list); } catch (_) { /* only a statistic */ } }
    return publicToken(t);
  }

  /* ------------------------------------------------ reviews ------------------------------------------------ */
  const file = (id) => path.join(revDir, id + '.json');
  const inputFile = (id) => path.join(revDir, id + '.input.json');
  const save = (j) => { try { fs.writeFileSync(file(j.id), JSON.stringify(j)); } catch (_) { /* in memory still */ } };
  function load(id) {
    if (!/^[a-f0-9]{12}$/.test(id)) return null;
    if (jobs.has(id)) return jobs.get(id);
    try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch (_) { return null; }
  }
  function prune() {
    try {
      const all = fs.readdirSync(revDir).filter((f) => /^[a-f0-9]{12}\.json$/.test(f)).map((f) => ({ f, t: fs.statSync(path.join(revDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const x of all.slice(KEEP)) { fs.rmSync(path.join(revDir, x.f), { force: true }); fs.rmSync(path.join(revDir, x.f.replace('.json', '.input.json')), { force: true }); }
    } catch (_) { /* next time */ }
  }
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const httpsBase = (u) => { try { const x = new URL(String(u)); return x.protocol === 'https:' && !x.username && !x.password ? x.toString() : ''; } catch (_) { return ''; } };

  /** b: { diff, files?, title?, description?, repo?, ref?, base?, head?, provider?, failOn?, blobUrl?, prUrl? } */
  function submit(b, token) {
    if (!b || typeof b.diff !== 'string' || !b.diff.trim()) throw Object.assign(new Error('Send the diff of the change in "diff" (git diff base...HEAD).'), { code: 400 });
    if (!/^(diff --git |--- |@@ )/m.test(b.diff)) throw Object.assign(new Error('"diff" is not a unified diff.'), { code: 400 });
    const files = {};
    let size = 0;
    if (b.files && typeof b.files === 'object') for (const [k, v] of Object.entries(b.files).slice(0, 40)) { if (typeof v !== 'string') continue; size += v.length; if (size > 3e6) break; files[String(k).slice(0, 300)] = v; }
    // Context (lib/change-context): the new content of changed source files and definitions of called functions.
    const sources = {};
    size = 0;
    if (b.sources && typeof b.sources === 'object') for (const [k, v] of Object.entries(b.sources).slice(0, 60)) { if (typeof v !== 'string' || v.length > 400000) continue; size += v.length; if (size > 3e6) break; sources[String(k).slice(0, 300)] = v; }
    const defs = Array.isArray(b.defs) ? b.defs.slice(0, 20).filter((d) => d && typeof d.text === 'string').map((d) => ({ name: str(d.name, 80), file: str(d.file, 300), line: Math.max(1, Math.floor(Number(d.line)) || 1), text: d.text.slice(0, 4000) })) : [];
    const config = typeof b.config === 'string' && b.config.trim() ? changeReview.parseConfig(b.config.slice(0, 20000)) : null;
    const repoInfo = b.repoInfo && typeof b.repoInfo === 'object' ? { testFiles: (Array.isArray(b.repoInfo.testFiles) ? b.repoInfo.testFiles : []).slice(0, 200).map((x) => str(x, 300)).filter(Boolean), deps: (Array.isArray(b.repoInfo.deps) ? b.repoInfo.deps : []).slice(0, 200).map((x) => str(x, 100)).filter(Boolean) } : null;
    const ticket = b.ticket && typeof b.ticket === 'object' && typeof b.ticket.text === 'string' ? { key: str(b.ticket.key, 40), text: b.ticket.text.slice(0, 6000), title: str(b.ticket.title, 300) } : null;
    const j = {
      id: crypto.randomBytes(6).toString('hex'), status: 'queued', created: Date.now(),
      repo: str(b.repo, 200), ref: str(b.ref, 200), base: str(b.base, 80), head: str(b.head, 80), title: str(b.title, 300),
      description: str(b.description, 4000), provider: ['github', 'gitlab'].includes(b.provider) ? b.provider : 'other',
      failOn: ['critical', 'major', 'minor', 'never'].includes(b.failOn) ? b.failOn : 'critical',
      blobUrl: httpsBase(b.blobUrl), prUrl: httpsBase(b.prUrl), token: token ? token.name : '',
      ticket: ticket ? { key: ticket.key, title: ticket.title } : null,
    };
    jobs.set(j.id, j); save(j);
    // Kept for later steps on this review (a test for a finding): the diff, the changed files, definitions, repository hints.
    try { if (b.diff.length < 3e6) fs.writeFileSync(inputFile(j.id), JSON.stringify({ diff: b.diff, sources, defs, config, repoInfo })); } catch (_) { /* optional */ }
    queue.push({ j, diff: b.diff, files, sources, defs, config, ticket });
    pump(); prune();
    return view(j);
  }
  function pump() {
    while (running < RUNNING_MAX && queue.length) {
      const { j, diff, files, sources, defs, config, ticket } = queue.shift();
      running++;
      j.status = 'running'; j.started = Date.now(); save(j);
      Promise.resolve(ticket || (ticketFor ? ticketFor(j) : null)).catch(() => null)
        .then((t) => {
          if (t && t.key) j.ticket = { key: t.key, title: t.title || '' };
          // AI budget: the review's own daily limit and the workspace's daily limit; past either, only the automatic checks run.
          const st = settings();
          let noModel = '';
          const mine = usedToday();
          if (st.reviewDayTokens && mine >= st.reviewDayTokens) noModel = `The daily AI budget for change reviews is used up (${mine.toLocaleString('en')} of ${st.reviewDayTokens.toLocaleString('en')} tokens). Only the automatic checks ran; raise it in CI/CD > Settings.`;
          const ws = dayBudget();
          if (!noModel && ws && ws.limit && ws.used >= ws.limit) noModel = `The daily token budget of this workspace is used up (${ws.used.toLocaleString('en')} of ${ws.limit.toLocaleString('en')}). Only the automatic checks ran.`;
          let tokens = 0;
          const call = complete && !noModel ? async (sys, input, o) => { const r = await complete(sys, input, { ...o, purpose: 'change-review', model: st.reviewModel }); tokens += require('./usage-ledger').tokensOf(r.usage); return r; } : null;
          return changeReview.review({ diff, files, sources, defs, config, ticket: t, suppress: suppressFor(j.repo), title: j.title, description: j.description, failOn: j.failOn, maxInputChars: st.reviewMaxTokens * 3.5, noModelReason: noModel }, { complete: call, fetchImpl })
            .then((r) => { r.stats.tokens = tokens || null; if (st.reviewModel && call) r.stats.model = st.reviewModel; return r; });
        })
        .then((r) => { j.result = r; j.status = 'done'; })
        .catch((e) => { j.status = 'error'; j.error = String(e && e.message || e).slice(0, 400); })
        .finally(() => { j.finished = Date.now(); save(j); jobs.delete(j.id); running--; pump(); });
    }
  }
  const link = (j) => (j.blobUrl ? (f, line) => `${j.blobUrl.replace(/\/?$/, '/')}${f.split('/').map(encodeURIComponent).join('/')}#L${line}` : null);
  /** What a pipeline gets back: status, and when done the verdict plus ready-made outputs. */
  /** @param {any} j @param {{ reportUrl?: string }} [o] */
  function view(j, { reportUrl } = {}) {
    const out = { id: j.id, status: j.status, created: j.created, started: j.started || null, finished: j.finished || null, error: j.error || '', repo: j.repo, ref: j.ref, title: j.title, provider: j.provider, ticket: j.ticket || null, prUrl: j.prUrl || '' };
    if (j.status === 'queued') out.position = queue.findIndex((q) => q.j.id === j.id) + 1;
    if (j.result) {
      const marks = feedbackOf(j.repo);
      out.result = { ...j.result, findings: j.result.findings.map((f) => (f.fp && marks[f.fp] ? { ...f, mark: marks[f.fp].verdict } : f)) };
      out.markdown = changeReview.markdown(j.result, { link: link(j), reportUrl });
      out.annotations = changeReview.githubAnnotations(j.result);
      out.codequality = changeReview.gitlabCodeQuality(j.result);
      if (reportUrl) out.reportUrl = reportUrl;
      if (j.tests) out.tests = j.tests;
    }
    return out;
  }
  function get(id, opts) { const j = load(id); if (!j) throw Object.assign(new Error('No such review'), { code: 404 }); return view(j, opts); }
  function list() {
    let names = [];
    try { names = fs.readdirSync(revDir).filter((f) => /^[a-f0-9]{12}\.json$/.test(f)); } catch (_) { /* none */ }
    const out = [];
    for (const f of names) {
      const j = load(f.slice(0, 12));
      if (!j) continue;
      out.push({ id: j.id, status: j.status, created: j.created, finished: j.finished || null, repo: j.repo, ref: j.ref, title: j.title, provider: j.provider, prUrl: j.prUrl,
        verdict: j.result ? j.result.verdict : null, counts: j.result ? j.result.counts : null, ms: j.result ? j.result.stats.ms : null, error: j.error || '' });
    }
    return out.sort((a, b) => b.created - a.created).slice(0, 50);
  }
  /* ------------------------------------------ settings: AI use of reviews ------------------------------------------ */
  const setFile = path.join(dir, 'settings.json');
  const DEFAULTS = { reviewModel: '', reviewDayTokens: 0, reviewMaxTokens: 120000 };
  function settings() { try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(setFile, 'utf8')) }; } catch (_) { return { ...DEFAULTS }; } }
  function saveSettings(b) {
    const s = settings();
    const n = (v, max) => { const x = Math.floor(Number(v)); if (!Number.isFinite(x) || x < 0 || x > max) throw Object.assign(new Error('Give a whole number of tokens (0 = no limit).'), { code: 400 }); return x; };
    if (b.reviewModel !== undefined) { const m = String(b.reviewModel || '').trim(); if (m && !/^[\w.:\/@-]{1,120}$/.test(m)) throw Object.assign(new Error('That is not a model name.'), { code: 400 }); s.reviewModel = m; }
    if (b.reviewDayTokens !== undefined) s.reviewDayTokens = n(b.reviewDayTokens, 1e10);
    if (b.reviewMaxTokens !== undefined) { s.reviewMaxTokens = n(b.reviewMaxTokens, 2e6); if (s.reviewMaxTokens && s.reviewMaxTokens < 5000) throw Object.assign(new Error('At least 5000 tokens per review.'), { code: 400 }); if (!s.reviewMaxTokens) s.reviewMaxTokens = DEFAULTS.reviewMaxTokens; }
    fs.writeFileSync(setFile, JSON.stringify(s));
    return { ...s, usedToday: usedToday() };
  }

  /* ------------------------------ a test that exposes one finding (shift left: the test comes with the fix) ------------------------------ */
  const TEST_SYSTEM = `You write ONE focused automated test that exposes a problem found in a pull request.
The test must FAIL on the code as it is now because of exactly this problem, and PASS once it is fixed as described.
Use the language and test framework the repository already uses (see its test files and dependencies); put the file
where its other tests live, with a name that follows their naming. Mock only what you must (database, network, time),
with the framework's usual tools. Import the code under test by its real path. No placeholders, no TODOs.
Answer ONLY with JSON: {"path":"repository-relative path of the new test file","framework":"name","code":"the whole file",
"run":"the command that runs just this test","why":"one sentence: what the test does and why it fails today"}`;

  async function generateTest(id, fp) {
    const j = load(id);
    if (!j || !j.result) throw Object.assign(new Error('No such review'), { code: 404 });
    const f = j.result.findings.find((x) => x.fp === fp);
    if (!f) throw Object.assign(new Error('No such finding in this review'), { code: 404 });
    if (!complete) throw Object.assign(new Error('No AI provider is set up.'), { code: 409 });
    let inp;
    try { inp = JSON.parse(fs.readFileSync(inputFile(id), 'utf8')); } catch (_) { throw Object.assign(new Error('The change of this review is no longer kept; run the review again.'), { code: 409 }); }
    const file = changeReview.parseDiff(inp.diff).find((x) => x.path === f.file);
    if (!file) throw Object.assign(new Error('The file is not in the change.'), { code: 409 });
    const context = require('./change-context');
    const cfg = inp.config || {};
    const ri = inp.repoInfo || {};
    const called = new Set(context.identifiers([...file.added.values()]));
    const input = [
      `The problem (${f.severity}, ${f.category}) at ${f.file}:${f.line}: ${f.title}\n${f.why}${f.fix ? '\nFix: ' + f.fix : ''}${f.quote ? '\nCode: ' + f.quote : ''}`,
      cfg.testFramework ? `The team's test framework: ${cfg.testFramework}${cfg.testDir ? ', tests in ' + cfg.testDir : ''}` : '',
      ri.testFiles && ri.testFiles.length ? `Existing test files (names only):\n${ri.testFiles.slice(0, 80).join('\n')}` : 'No test files were found in the repository.',
      ri.deps && ri.deps.length ? `Dependencies: ${ri.deps.slice(0, 120).join(', ')}` : '',
      `The change in ${f.file}:\n${changeReview.renderFile(file)}`,
      inp.sources && inp.sources[f.file] ? `The whole new ${f.file}:\n${String(inp.sources[f.file]).slice(0, 30000)}` : '',
      (inp.defs || []).filter((d) => called.has(d.name)).map((d) => `Definition of ${d.name} (${d.file}):\n${d.text}`).join('\n\n'),
    ].filter(Boolean).join('\n\n');
    const st = settings();
    const r = await complete(TEST_SYSTEM, input, { timeoutMs: 180000, purpose: 'change-review', model: st.reviewModel });
    const a = String(r.text || '');
    let out = null;
    try { out = JSON.parse(a.slice(a.indexOf('{'), a.lastIndexOf('}') + 1)); } catch (_) { out = null; }
    if (!out || typeof out.code !== 'string' || out.code.trim().length < 20) throw Object.assign(new Error('The model did not return a test. Try again.'), { code: 502 });
    let rel = String(out.path || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.split('/').some((x) => x === '..' || x === '.git') || !/\.[A-Za-z0-9]+$/.test(rel)) rel = `tests/flawtrace_${f.fp}${path.extname(f.file) || '.txt'}`;
    const test = { fp, path: rel.slice(0, 300), framework: String(out.framework || '').slice(0, 60), code: out.code.slice(0, 60000), run: String(out.run || '').slice(0, 300), why: String(out.why || '').slice(0, 500), syntax: syntaxCheck(rel, out.code), at: Date.now(), tokens: require('./usage-ledger').tokensOf(r.usage) || null };
    const cur = load(id);
    cur.tests = { ...(cur.tests || {}), [fp]: test };
    save(cur);
    return test;
  }

  /* --------------------------------- team feedback: not a bug / accepted risk / confirmed --------------------------------- */
  const fbFile = path.join(dir, 'feedback.json');
  const repoOf = (r) => String(r || '').trim().toLowerCase();
  const readFb = () => { try { const j = JSON.parse(fs.readFileSync(fbFile, 'utf8')); return j && typeof j === 'object' && j.repos ? j : { repos: {} }; } catch (_) { return { repos: {} }; } };
  const writeFb = (fb) => { const tmp = fbFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(fb)); fs.renameSync(tmp, fbFile); };
  const feedbackOf = (repo) => readFb().repos[repoOf(repo)] || {};
  /** fp → verdict for findings the next reviews of this repository must not raise again. */
  function suppressFor(repo) {
    const out = {};
    for (const [fp, m] of Object.entries(feedbackOf(repo))) if (m.verdict === 'not-a-bug' || m.verdict === 'accepted') out[fp] = m.verdict;
    return out;
  }
  const VERDICTS = ['not-a-bug', 'accepted', 'confirmed'];
  /** Mark one finding of a review. verdict null removes the mark. */
  function feedback(id, fp, verdict, note) {
    const j = load(id);
    if (!j || !j.result) throw Object.assign(new Error('No such review'), { code: 404 });
    const f = j.result.findings.find((x) => x.fp === fp) || (j.result.suppressed || []).find((x) => x.fp === fp);
    if (!f) throw Object.assign(new Error('No such finding in this review'), { code: 404 });
    if (verdict !== null && !VERDICTS.includes(verdict)) throw Object.assign(new Error('verdict is not-a-bug, accepted or confirmed'), { code: 400 });
    const fb = readFb();
    const r = repoOf(j.repo);
    fb.repos[r] = fb.repos[r] || {};
    if (verdict === null) delete fb.repos[r][fp];
    else fb.repos[r][fp] = { verdict, note: String(note || '').slice(0, 500), title: f.title, file: f.file, category: f.category, severity: f.severity, source: f.source || 'model', reviewId: id, at: Date.now() };
    writeFb(fb);
    return { ok: true, fp, verdict };
  }
  /** Every mark, newest first, and how often the review was right (confirmed vs not a bug). */
  function feedbackList() {
    const fb = readFb();
    const items = [];
    for (const [repo, m] of Object.entries(fb.repos)) for (const [fp, x] of Object.entries(m)) items.push({ repo, fp, ...x });
    items.sort((a, b) => b.at - a.at);
    const model = items.filter((x) => x.source === 'model');
    const confirmed = model.filter((x) => x.verdict === 'confirmed').length, wrong = model.filter((x) => x.verdict === 'not-a-bug').length;
    return { items: items.slice(0, 300), stats: { confirmed, notABug: wrong, accepted: items.filter((x) => x.verdict === 'accepted').length, precision: confirmed + wrong ? Math.round((confirmed / (confirmed + wrong)) * 100) : null } };
  }

  function remove(id) { if (!/^[a-f0-9]{12}$/.test(id)) throw Object.assign(new Error('No such review'), { code: 404 }); fs.rmSync(file(id), { force: true }); fs.rmSync(inputFile(id), { force: true }); return { ok: true }; }

  return { createToken, revokeToken, listTokens, authenticate, submit, get, list, remove, feedback, feedbackList, generateTest, input: (id) => { try { return JSON.parse(fs.readFileSync(inputFile(id), 'utf8')); } catch (_) { return null; } }, settings: () => ({ ...settings(), usedToday: usedToday() }), saveSettings, workspaceId };
}

/** Did the generated test at least parse? JavaScript (CommonJS) is compiled, Python is parsed when python3 is there. */
function syntaxCheck(rel, code) {
  try {
    if (/\.(c?js)$/.test(rel) && !/^\s*(import|export)\s/m.test(code)) { new (require('vm').Script)(code, { filename: rel }); return 'ok'; }
    if (/\.py$/.test(rel)) {
      const r = require('child_process').spawnSync('python3', ['-c', 'import ast,sys; ast.parse(sys.stdin.read())'], { input: code, timeout: 5000 });
      if (r.error) return 'not checked';
      return r.status === 0 ? 'ok' : 'error: ' + String(r.stderr || '').trim().split('\n').pop().slice(0, 200);
    }
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
  return 'not checked';
}

/* ------------------------------------------- pipeline files (pure) ------------------------------------------- */
const yamlStr = (s) => JSON.stringify(String(s)); // a JSON string is a valid YAML double-quoted scalar

function githubWorkflow({ url, failOn = 'critical', push = false, ai = push }) {
  return `# Flawtrace${ai ? ' (one file for everything)' : ' change review'}: on every pull request, a white-box review of the ADDED lines only.
# Findings appear as comments on the changed lines, as annotations, and as one PR comment (updated on each push).${push ? `
# On a push to a branch, Flawtrace runs the agents and saved autotests its rules choose (Flawtrace > CI/CD > Agents on
# every push); they report back as the commit status "Flawtrace". When a rule says "the pipeline waits", this job waits
# for the autotests (or everything) and fails with them. Autotests test the deployed app: if this workflow deploys,
# add "needs: <your deploy job>" to the job below.` : ''}${ai ? `
# AI tests: the MCP servers, AI assistants and MCP prompt tests chosen for this repository in Flawtrace run after every
# push to the default branch, every night and by hand (Actions > Flawtrace > Run workflow). Change the choice in
# Flawtrace, not here: this file stays the same.` : ''}
# Setup: Settings > Secrets and variables > Actions > New repository secret: FLAWTRACE_TOKEN (from Flawtrace > CI/CD).
# That is the only secret.
name: ${ai ? 'Flawtrace' : 'Flawtrace change review'}
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]${push ? `
  push:
    branches: ['**']` : ''}${ai ? `
  schedule:
    - cron: '23 4 * * *'
  workflow_dispatch:` : ''}
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: flawtrace-${ai ? '\${{ github.event_name }}-' : 'review-'}\${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true
jobs:
  review:
    if: \${{ github.event_name == 'push' || (github.event_name == 'pull_request' && !github.event.pull_request.draft) }}
    runs-on: ubuntu-latest
    timeout-minutes: ${push ? 120 : 20}
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Review the change
        env:
          FLAWTRACE_URL: ${yamlStr(url)}
          FLAWTRACE_TOKEN: \${{ secrets.FLAWTRACE_TOKEN }}
          FLAWTRACE_FAIL_ON: ${failOn}${push ? '\n          FLAWTRACE_WAIT_MIN: 110' : ''}
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o "$RUNNER_TEMP/flawtrace-ci.js"
          node "$RUNNER_TEMP/flawtrace-ci.js"
${ai ? `  ai-tests:
    # None chosen in Flawtrace: this job says so and ends in seconds.
    if: \${{ github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || (github.event_name == 'push' && github.ref_name == github.event.repository.default_branch) }}
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: AI tests chosen in Flawtrace
        env:
          FLAWTRACE_URL: ${yamlStr(url)}
          FLAWTRACE_TOKEN: \${{ secrets.FLAWTRACE_TOKEN }}
          FLAWTRACE_STRICT: "1"
        run: |
          curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o "$RUNNER_TEMP/flawtrace-ci.js"
          node "$RUNNER_TEMP/flawtrace-ci.js" ai-tests
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: flawtrace-ai-tests
          path: |
            flawtrace-*.md
            flawtrace-*.xml
          if-no-files-found: ignore
` : ''}`;
}

function gitlabJob({ url, failOn = 'critical', push = false, ai = push }) {
  return `# Flawtrace change review: on every merge request, a white-box review of the ADDED lines only.
# Findings appear in the merge request's Code Quality widget and diff, and (with GITLAB_TOKEN) as one MR comment.${push ? `
# On a push to a branch, Flawtrace runs the agents and saved autotests its rules choose (Flawtrace > CI/CD > Agents on
# every push); they report back as the commit status "Flawtrace". When a rule says "the pipeline waits", this job waits
# for the autotests (or everything) and fails with them. Autotests test the deployed app: if this pipeline deploys,
# put this job in a stage after the deploy (for example "stage: .post").` : ''}
# Setup: Settings > CI/CD > Variables: FLAWTRACE_TOKEN (masked) from Flawtrace > CI/CD.
# Optional: GITLAB_TOKEN = a project access token with the "api" scope, to comment on the changed lines and the MR.
flawtrace-review:
  stage: test
  image: node:22${push ? '\n  timeout: 2h' : ''}
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"${push ? `
    - if: $CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH` : ''}
  variables:
    GIT_DEPTH: "0"
    FLAWTRACE_URL: ${yamlStr(url)}
    FLAWTRACE_FAIL_ON: ${failOn}${push ? '\n    FLAWTRACE_WAIT_MIN: "110"' : ''}
  script:
    - 'curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o /tmp/flawtrace-ci.js'
    - node /tmp/flawtrace-ci.js
  artifacts:
    when: always
    expire_in: 2 weeks
    paths: [flawtrace-review.md]
    reports:
      codequality: gl-code-quality-report.json
${ai ? `
# AI tests chosen for this project in Flawtrace (MCP servers, AI assistants, MCP prompts): after every push to the
# default branch, on a schedule (Build > Pipeline schedules) and by hand. Change the choice in Flawtrace, not here.
flawtrace-ai-tests:
  stage: test
  image: node:22
  timeout: 1h
  rules:
    - if: $CI_PIPELINE_SOURCE == "schedule" || $CI_PIPELINE_SOURCE == "web"
    - if: $CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  variables:
    FLAWTRACE_URL: ${yamlStr(url)}
    FLAWTRACE_STRICT: "1"
  script:
    - 'curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o /tmp/flawtrace-ci.js'
    - node /tmp/flawtrace-ci.js ai-tests
  artifacts:
    when: always
    paths: [flawtrace-*.md, flawtrace-*.xml]
` : ''}`;
}

const SCRIPT_FILE = path.join(__dirname, 'flawtrace-ci.js');
/** The CI client with lib/change-context inlined, so a pipeline downloads one self-contained file. */
const script = () => {
  const ctx = fs.readFileSync(path.join(__dirname, 'change-context.js'), 'utf8');
  return fs.readFileSync(SCRIPT_FILE, 'utf8').replace('/*__CHANGE_CONTEXT__*/ null', () => `(function () { const module = { exports: {} }; ${ctx}\n; return module.exports; })()`);
};

/* Other CI systems: the same client. Findings in the job log, flawtrace-review.md, a comment on the pull request (with a
   token) and test-results/flawtrace-review.xml for the CI's own test view. No comments on single lines there. */
const FETCH = 'curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o flawtrace-ci.js && node flawtrace-ci.js';
function bitbucketPipeline({ url, failOn = 'critical' }) {
  return `# Flawtrace change review for Bitbucket Pipelines: merge this into bitbucket-pipelines.yml.
# Repository settings > Repository variables: FLAWTRACE_TOKEN (secured), and BITBUCKET_TOKEN (secured) for a comment on
# the pull request: a repository access token with Pull requests: Write. Findings: the pull request, the Tests tab
# (test-results/ is picked up by itself), the step log and flawtrace-review.md.
pipelines:
  pull-requests:
    '**':
      - step:
          name: Flawtrace change review
          image: node:22
          clone:
            depth: full
          script:
            - export FLAWTRACE_URL=${yamlStr(url)} FLAWTRACE_FAIL_ON=${failOn}
            - git fetch origin "+refs/heads/$BITBUCKET_PR_DESTINATION_BRANCH:refs/remotes/origin/$BITBUCKET_PR_DESTINATION_BRANCH"
            - '${FETCH}'
          artifacts:
            - flawtrace-review.md
            - test-results/**
`;
}
function azurePipeline({ url, failOn = 'critical' }) {
  return `# Flawtrace change review for Azure Pipelines (azure-pipelines.yml or a separate pipeline with a PR trigger).
# Pipeline > Variables: FLAWTRACE_TOKEN (secret). For Azure Repos add the pipeline as a build validation of the branch;
# for the comment on the pull request, give the project's build service "Contribute to pull requests" (Project settings >
# Repositories > Security). Findings: the pull request, the Tests tab, the step log and the flawtrace-review artifact.
trigger: none
pr:
  branches:
    include: ['*']
pool:
  vmImage: ubuntu-latest
steps:
  - checkout: self
    fetchDepth: 0
  - task: NodeTool@0
    inputs:
      versionSpec: '22.x'
  - script: |
      ${FETCH}
    displayName: Flawtrace change review
    env:
      FLAWTRACE_URL: ${yamlStr(url)}
      FLAWTRACE_FAIL_ON: ${failOn}
      FLAWTRACE_TOKEN: $(FLAWTRACE_TOKEN)
      SYSTEM_ACCESSTOKEN: $(System.AccessToken)
  - task: PublishTestResults@2
    displayName: Flawtrace findings as test results
    condition: always()
    inputs:
      testResultsFormat: JUnit
      testResultsFiles: test-results/flawtrace-review.xml
      testRunTitle: Flawtrace change review
      failTaskOnFailedTests: false
  - publish: flawtrace-review.md
    artifact: flawtrace-review
    condition: always()
`;
}
function jenkinsStage({ url, failOn = 'critical' }) {
  return `// Flawtrace change review for a Jenkins multibranch pipeline: add this stage to your Jenkinsfile.
// Manage Jenkins > Credentials: a "Secret text" with the id flawtrace-token. The agent needs node 18+ and git.
// For a comment on the pull request add a "Secret text" for its host and uncomment its line below: GITHUB_TOKEN
// (pull requests: write) or BITBUCKET_TOKEN (Pull requests: Write). The findings also show as test results (junit).
stage('Flawtrace change review') {
  when { changeRequest() }
  environment {
    FLAWTRACE_URL = ${JSON.stringify(url)}
    FLAWTRACE_FAIL_ON = '${failOn}'
    FLAWTRACE_TOKEN = credentials('flawtrace-token')
    // GITHUB_TOKEN = credentials('github-token')
    // BITBUCKET_TOKEN = credentials('bitbucket-token')
  }
  steps {
    sh 'git fetch --no-tags origin "+refs/heads/$CHANGE_TARGET:refs/remotes/origin/$CHANGE_TARGET"'
    sh '${FETCH.replace(/'/g, "\\'")}'
  }
  post { always {
    archiveArtifacts artifacts: 'flawtrace-review.md', allowEmptyArchive: true
    junit testResults: 'test-results/flawtrace-review.xml', allowEmptyResults: true
  } }
}
`;
}
const OTHER_CI = {
  bitbucket: { path: 'bitbucket-pipelines.yml', make: bitbucketPipeline },
  azure: { path: 'azure-pipelines.yml', make: azurePipeline },
  jenkins: { path: 'Jenkinsfile (a stage)', make: jenkinsStage },
};

/* AI testing in the team's pipeline: one ready file per saved test, nothing to assemble by hand. */
const AI_KINDS = {
  mcp: { title: 'MCP server test', what: (t) => `tests the MCP server ${t} (tools, schemas, errors, safety) and fails on a major finding`, args: (t) => `mcp ${yamlArg(t)}`, mcpToken: true, failOn: true },
  ai: { title: 'AI assistant test', what: () => 'repeats a saved AI assistant test and fails on a critical or newly failing check', args: (t) => `ai ${yamlArg(t)}`, mcpToken: false },
  'mcp-prompts': { title: 'MCP prompt test', what: () => 'repeats a saved MCP prompt test and fails when P(correct) drops below FLAWTRACE_MIN_CORRECT or below the last result', args: (t) => `mcp-prompts ${yamlArg(t)}`, mcpToken: true },
};
// A shell word in a YAML block: the target is a URL or an id; anything else is refused before it reaches the file.
function yamlArg(t) {
  const v = String(t || '');
  if (!/^[A-Za-z0-9._~:/?#@!$&()*+,;=%-]{1,500}$/.test(v) || /'/.test(v)) throw Object.assign(new Error('That test target cannot be put in a pipeline file.'), { code: 400 });
  return `'${v}'`;
}
/**
 * A complete pipeline file that repeats one AI test: after every push to the default branch, every night and by hand.
 * FLAWTRACE_STRICT=1: a job whose only purpose is this test fails when the test could not run (no token, Flawtrace
 * unreachable, the test did not finish) instead of passing quietly.
 */
function aiWorkflow({ provider = 'github', kind, target, url, failOn = 'major' }) {
  const k = AI_KINDS[kind];
  if (!k) throw Object.assign(new Error('kind is mcp, ai or mcp-prompts'), { code: 400 });
  const args = k.args(target);
  const fo = ['critical', 'major', 'minor'].includes(failOn) ? failOn : 'major';
  const secrets = ['FLAWTRACE_TOKEN', ...(k.mcpToken ? ['MCP_TOKEN'] : [])];
  // A name per target: two MCP servers (or two saved tests) get two files, not one overwriting the other.
  let slug = String(target);
  try { if (/^https?:/.test(slug)) { const u = new URL(slug); slug = u.hostname + u.pathname; } } catch (_) { /* id */ }
  slug = slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || kind;
  const name = `flawtrace-${kind}-${slug}`;
  if (provider === 'gitlab') {
    return { provider, path: '.gitlab-ci.yml (a job to add)', secrets, text: `# Flawtrace ${k.title}: ${k.what(target)}.
# Setup (once): Settings > CI/CD > Variables (masked): FLAWTRACE_TOKEN (Flawtrace > CI/CD > Create token)${k.mcpToken ? ', MCP_TOKEN (the server\'s access token, only if it needs one)' : ''}.
# Runs on the default branch, on a schedule (Build > Pipeline schedules) and by hand. Put it after your deploy job.
${name}:
  image: node:22
  timeout: 1h
  rules:
    - if: '$CI_PIPELINE_SOURCE == "schedule" || $CI_PIPELINE_SOURCE == "web"'
    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'
  variables:
    FLAWTRACE_URL: ${yamlStr(url)}
    FLAWTRACE_STRICT: "1"${k.failOn ? `\n    FLAWTRACE_FAIL_ON: ${fo}` : ''}
  script:
    - 'curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o flawtrace-ci.js'
    - node flawtrace-ci.js ${args}
  artifacts:
    when: always
    paths:
      - flawtrace-*.md
      - flawtrace-*.xml${kind === 'mcp' ? '\n    reports:\n      junit: flawtrace-mcp.junit.xml' : ''}
` };
  }
  return { provider: 'github', path: `.github/workflows/${name}.yml`, secrets, text: `# Flawtrace ${k.title}: ${k.what(target)}.
# Setup (once): Settings > Secrets and variables > Actions > New repository secret:
#   FLAWTRACE_TOKEN (Flawtrace > CI/CD > Create token)${k.mcpToken ? '\n#   MCP_TOKEN (the server\'s access token, only if it needs one)' : ''}
# Runs after every push to the default branch, every night and by hand (Actions > this workflow > Run workflow).
# If this repository deploys what is tested, add "needs: <your deploy job>" or trigger it after the deploy.
name: Flawtrace ${k.title}
on:
  push:
    branches: [main, master]  # your default branch
  schedule:
    - cron: '23 4 * * *'
  workflow_dispatch:
concurrency:
  group: ${name}
  cancel-in-progress: false
jobs:
  ai-test:
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: ${k.title}
        env:
          FLAWTRACE_URL: ${yamlStr(url)}
          FLAWTRACE_TOKEN: \${{ secrets.FLAWTRACE_TOKEN }}
          FLAWTRACE_STRICT: "1"${k.failOn ? `\n          FLAWTRACE_FAIL_ON: ${fo}` : ''}${k.mcpToken ? '\n          MCP_TOKEN: ${{ secrets.MCP_TOKEN }}' : ''}
        run: |
          curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o "$RUNNER_TEMP/flawtrace-ci.js"
          node "$RUNNER_TEMP/flawtrace-ci.js" ${args}
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: ${name}-report
          path: |
            flawtrace-*.md
            flawtrace-*.xml
          if-no-files-found: ignore
` };
}

module.exports = { create, githubWorkflow, gitlabJob, script, aiWorkflow, AI_KINDS, OTHER_CI };
