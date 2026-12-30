// Checks on push: when a developer pushes to GitHub or GitLab, the agents the team chose check that change at once.
//
// How a push arrives (both end in onPush):
//  - a webhook: GitHub/GitLab call /api/ci/hook/<workspace>/<provider> (HMAC signature on GitHub, secret token on GitLab);
//    nothing has to be added to the repository;
//  - the pipeline file from CI/CD: on a push it posts the push and its diff to /api/ci/push with a CI token.
//
// What happens: the push is matched against the rules set in the app (repository, branches). A matching rule starts
//  - the quick change review (added lines only, seconds), and/or
//  - a Full test with the phases the rule selects (Static, Whitebox, Test design, API, UI). The Whitebox gets the exact
//    pushed range (before..after) of the repository connected in Sources, not a branch guessed from a ticket key.
// The result goes back as a commit status ("Flawtrace") on GitHub/GitLab when the rule has a token, and is listed in
// CI/CD > Recent pushes. A second push to the same branch while the agents still work waits; a third replaces the second.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const secrets = require('./secrets');

const ZERO = /^0+$/;
const KEEP_EVENTS = 100;
const MAX_RULES = 30;
const STAGES = ['static', 'whitebox', 'analysis', 'design', 'api', 'ui'];
const SKIP_MARK = /\[(skip flawtrace|flawtrace skip)\]/i;
const err = (msg, code = 400) => Object.assign(new Error(msg), { code });
const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const now = () => Date.now();
const hostOf = (u) => { try { return new URL(u).host; } catch (_) { return ''; } };

/* ---------------------------------------------------- pure helpers ---------------------------------------------------- */

/** "owner/name" (GitLab groups nest) from an address or a path; '' when it is not one. */
function repoKey(input) {
  let s = String(input || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const ssh = /^(?:ssh:\/\/)?git@[^:/]+[:/](.+)$/.exec(s);
  if (ssh) s = ssh[1];
  else if (/^[a-z]+:\/\//i.test(s)) { try { s = new URL(s).pathname.replace(/^\/+/, '').replace(/\/-\/.*$/, ''); } catch (_) { return ''; } }
  s = s.replace(/\.git$/, '');
  return /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/.test(s) ? s.toLowerCase() : '';
}

/** Glob for branch names: "*" is any text without "/", "**" any text. A list is comma or newline separated. */
function branchMatches(patterns, branch) {
  const list = String(patterns || '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
  const glob = (p) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*').replace(/\?/g, '.') + '$').test(branch);
  const pos = list.filter((p) => !p.startsWith('!')), neg = list.filter((p) => p.startsWith('!')).map((p) => p.slice(1));
  return (!pos.length || pos.some(glob)) && !neg.some(glob);
}

/** Ticket keys named in the commit messages (PRJ-123), in order, unique. */
function ticketKeys(commits) {
  const out = [];
  for (const c of commits || []) for (const m of String(c.message || '').matchAll(/\b([A-Z][A-Z0-9]{1,9}-\d{1,7})\b/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out.slice(0, 5);
}

/** A push from a GitHub webhook or the push event a GitHub Action reads; null when it is not a branch push. */
function fromGithub(p) {
  if (!p || typeof p !== 'object' || !p.repository) return null;
  const ref = String(p.ref || '');
  if (!ref.startsWith('refs/heads/')) return null;
  return {
    provider: 'github', repo: String(p.repository.full_name || ''), branch: ref.slice(11), before: String(p.before || ''), after: String(p.after || ''),
    deleted: !!p.deleted || ZERO.test(String(p.after || '')), forced: !!p.forced,
    urls: [p.repository.clone_url, p.repository.ssh_url, p.repository.html_url, p.repository.git_url].filter(Boolean).map(String),
    webUrl: String(p.repository.html_url || ''), compareUrl: String(p.compare || ''),
    commits: (Array.isArray(p.commits) ? p.commits : []).slice(-50).map((c) => ({ id: String(c.id || ''), message: clip(c.message, 2000), author: clip((c.author && (c.author.name || c.author.username)) || '', 80) })),
    pusher: clip((p.pusher && (p.pusher.name || p.pusher.email)) || (p.sender && p.sender.login) || '', 80),
  };
}

/** A push from a GitLab webhook ("Push Hook"); null when it is not a branch push. */
function fromGitlab(p) {
  if (!p || typeof p !== 'object' || !p.project) return null;
  if (p.object_kind && p.object_kind !== 'push') return null;
  const ref = String(p.ref || '');
  if (!ref.startsWith('refs/heads/')) return null;
  const web = String(p.project.web_url || '');
  const before = String(p.before || ''), after = String(p.after || p.checkout_sha || '');
  return {
    provider: 'gitlab', repo: String(p.project.path_with_namespace || ''), projectId: p.project_id || p.project.id || null, branch: ref.slice(11), before, after,
    deleted: ZERO.test(after), forced: false,
    urls: [p.project.git_http_url, p.project.git_ssh_url, web, p.project.http_url, p.project.ssh_url].filter(Boolean).map(String),
    webUrl: web, compareUrl: web && before && after && !ZERO.test(before) ? `${web}/-/compare/${before}...${after}` : '',
    commits: (Array.isArray(p.commits) ? p.commits : []).slice(-50).map((c) => ({ id: String(c.id || ''), message: clip(c.message, 2000), author: clip((c.author && c.author.name) || '', 80) })),
    pusher: clip(p.user_name || p.user_username || '', 80),
  };
}

function verifyGithub(secret, raw, header) {
  const sig = String(header || '');
  if (!secret || !/^sha256=[a-f0-9]{64}$/.test(sig)) return false;
  const want = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex'));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
function verifyGitlab(secret, header) {
  const a = Buffer.from(String(header || '')), b = Buffer.from(String(secret || ''));
  return !!secret && a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** What the page may see of the performance test of a rule: never the accounts. */
const perfOf = (p) => ({ key: p.key, label: p.label, users: p.users, seconds: p.seconds, signsIn: p.signsIn, at: p.ref.at, onSlow: p.onSlow, accountsSet: !!p.accounts });
/** The saved autotests a rule runs on a push (API suite files, the UI project), its performance test, and how long it waits for the deploy. */
function autotestsOf(r) {
  const a = (r && r.autotests) || {};
  return { api: !!a.api, apiFiles: Array.isArray(a.apiFiles) ? a.apiFiles : [], ui: !!a.ui, delayMin: a.delayMin || 0, impact: !!a.impact, ...(a.perf ? { perf: perfOf(a.perf) } : {}) };
}
const wantsAutotests = (r) => { const a = autotestsOf(r); return a.api || a.ui || !!a.perf; };
/** The parts of the tests on the environment, in the order they run. */
const AUTO = { api: 'API autotests', ui: 'UI autotests', perf: 'Performance' };

/** The files a unified diff changes (new path; the old one for a deletion). */
function changedFiles(diff) {
  const out = new Set();
  for (const line of String(diff || '').split('\n')) {
    const m = line.match(/^diff --git a\/(.+?) b\/(.+?)\s*$/);
    if (m) { out.add(m[2]); continue; }
    const p = line.match(/^\+\+\+ b\/(.+?)\s*$/);
    if (p) out.add(p[1]);
  }
  return [...out];
}

// Words in a test file name that say nothing about the part of the product it checks.
const GENERIC = new Set(['test', 'tests', 'api', 'e2e', 'smoke', 'basic', 'misc', 'common', 'general', 'all', 'main', 'get', 'post', 'put', 'patch', 'delete', 'create', 'update', 'list', 'read', 'crud', 'happy', 'path', 'negative', 'positive', 'flow', 'flows', 'endpoint', 'endpoints', 'regression', 'sanity', 'utils', 'helpers', 'conftest', 'init', 'v1', 'v2']);
/** What a saved API test file checks, from its folders and name: tests/orders/test_order_items.py -> orders, order, items... */
function areasOfTestFile(file) {
  const parts = String(file).replace(/^tests\//, '').replace(/\.py$/, '').split('/');
  const words = new Set();
  for (const seg of parts) {
    const name = seg.replace(/^test_|_test$/g, '').toLowerCase();
    for (const w of [name, ...name.split(/[_\-]+/)]) {
      if (!w || w.length < 3 || GENERIC.has(w)) continue;
      words.add(w);
      if (w.endsWith('s')) words.add(w.slice(0, -1)); else words.add(w + 's');
    }
  }
  return [...words];
}
/**
 * Which saved API test files a push needs (test impact). Safe by default: a broad change (build, lock file, CI) or a
 * change of unknown files runs them all, and a test whose name says nothing about an area always runs.
 * Returns { files, skipped, all, why }.
 */
function impactedApiFiles(changed, files, reached = null) {
  const impact = require('./test-impact');
  const tests = files.map((f) => { const areas = areasOfTestFile(f); return { id: f, file: f, areas, always: !areas.length }; });
  const sel = impact.select(changed, tests);
  // The service map adds what file names cannot see: a test of a service that DEPENDS on the changed one runs too.
  const words = new Map();
  for (const d of (reached && reached.dependents) || []) for (const w of serviceWords(d.name)) words.set(w, d.name);
  let added = 0;
  if (!sel.broad && words.size) for (const t of tests) {
    if (!sel.skip.some((x) => x.id === t.id)) continue;
    const w = t.areas.find((a) => words.has(a));
    if (w) { sel.skip = sel.skip.filter((x) => x.id !== t.id); sel.run.push({ id: t.id, reason: `depends on the changed service (${words.get(w)})` }); added++; }
  }
  if (reached && reached.broad && !sel.broad) { sel.broad = true; sel.reasonAll = `a build or configuration file of ${reached.services.filter((s) => s.whole).map((s) => s.name).join(', ')} changed`; sel.run = tests.map((t) => ({ id: t.id, reason: sel.reasonAll })); sel.skip = []; }
  sel.selected = sel.run.length; sel.ratio = tests.length ? sel.run.length / tests.length : 0;
  const run = sel.run.map((x) => x.id);
  const why = sel.broad ? sel.reasonAll : impact.summary(sel) + (added ? ` ${added} of them because a service that depends on the change is tested there.` : '');
  return { files: run, skipped: sel.skip.map((x) => x.id), all: sel.broad || run.length === files.length, why };
}
/** Words of a service name as test file areas spell them: "shop/orders-service" -> orders, order. */
function serviceWords(name) {
  const last = String(name || '').toLowerCase().split('/').pop().replace(/[-_]?(service|svc|api|app|server|backend|frontend|web|ui)$/, '');
  const out = new Set();
  for (const w of [last, ...last.split(/[-_]+/)]) { if (!w || w.length < 3 || GENERIC.has(w)) continue; out.add(w); out.add(w.endsWith('s') ? w.slice(0, -1) : w + 's'); }
  return [...out];
}

function publicAutotests(a) {
  const part = (p) => p && { state: p.state, passed: p.passed || 0, failed: p.failed || 0, total: p.total || 0, text: p.text || '', note: p.note || '', failures: p.failures || [], files: p.files || [], tail: p.tail || '', impact: p.impact || '' };
  return { state: a.state, notBefore: a.notBefore || null, startedAt: a.startedAt || null, finishedAt: a.finishedAt || null, api: part(a.api), ui: part(a.ui),
    ...(a.perf ? { perf: { ...part(a.perf), slower: a.perf.slower || [], runId: a.perf.runId || '', accepted: !!a.perf.accepted, canAccept: !!a.perf.measured && !!a.perf.changed && !a.perf.accepted } } : {}) };
}

/** The Full test task: what was pushed, and exactly how the agents get that change. */
function taskFor(ev, repoName) {
  const keys = ticketKeys(ev.commits);
  const first = (ev.commits[ev.commits.length - 1] || {}).message || '';
  const head = clip(first.split('\n')[0], 140);
  const ticket = keys.length ? `${keys.join(', ')}: ${head || 'push to ' + ev.branch}` : `Push ${ev.after.slice(0, 8)} to ${ev.branch} of ${ev.repo}${head ? ': ' + head : ''}`;
  const prepKey = keys[0] || 'PUSH-1';
  const lines = [
    `# A push to check (sent by ${ev.via === 'pipeline' ? 'the pipeline' : 'a webhook'} of ${ev.provider === 'gitlab' ? 'GitLab' : 'GitHub'})`,
    `Repository: ${ev.repo}  Branch: ${ev.branch}  Pushed by: ${ev.pusher || 'unknown'}`,
    `Range: ${ev.base}..${ev.after} (${ev.commits.length} commit(s))${ev.forced ? ' — a forced push' : ''}`,
    ev.compareUrl ? `Compare: ${ev.compareUrl}` : '',
    '',
    repoName
      ? `## The code change\nThe change is exactly this range of the repository "${repoName}" (connected in Sources). Prepare it with\n\`qa-git.sh prepare ${repoName} ${prepKey} "<WORK_DIR>" ${ev.base}..${ev.after}\`\nDo not look for a branch or a merge by ticket key: this range is the change.`
      : '## The code change\nThe repository is not connected in Sources, so the code cannot be read. Work from the commit messages and the task.',
    keys.length ? `\n## Tickets named in the commits\n${keys.join(', ')} — read them for the requirements.` : '\n## Requirements\nNo ticket key in the commits: the commit messages below are the only statement of intent. Say so where it limits the check.',
    '\n## Commits (oldest first)',
    ...ev.commits.map((c) => `- ${c.id.slice(0, 8)} ${c.author ? '(' + c.author + ') ' : ''}${clip(c.message, 600).replace(/\n+/g, ' / ')}`),
    ev.stat ? '\n## Files changed\n```\n' + clip(ev.stat, 3000) + '\n```' : '',
  ];
  return { ticket, details: lines.filter((l) => l !== null).join('\n').trim(), keys };
}

/**
 * The message in the shape the chat at that address reads: Slack (blocks), Microsoft Teams (Adaptive Card, for
 * Workflows and the older connectors), Discord, Google Chat. Any other address gets the plain JSON with `text`.
 */
function chatBody(url, m) {
  let host = ''; try { host = new URL(url).hostname.toLowerCase(); } catch (_) { /* plain */ }
  const plain = { text: m.text, verdict: m.verdict, repo: m.repo, branch: m.branch, commit: m.commit, summary: m.summary, rule: m.rule, link: m.link };
  if (host === 'hooks.slack.com') {
    /** @type {any[]} */
    const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: `*${m.title}*` } }];
    const rest = m.lines.filter((l) => l !== m.link);
    if (rest.length) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: rest.join('\n').slice(0, 2900) } });
    if (m.link) blocks.push({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open in Flawtrace' }, url: m.link }] });
    return { text: m.text, blocks };
  }
  if (/(^|\.)webhook\.office\.com$|(^|\.)logic\.azure\.com$|(^|\.)powerplatform\.com$|(^|\.)environment\.api\.powerplatform\.com$/.test(host)) {
    const color = m.verdict === 'pass' ? 'Good' : m.verdict === 'fail' ? 'Attention' : 'Warning';
    const card = { type: 'AdaptiveCard', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', version: '1.4',
      body: [{ type: 'TextBlock', text: m.title, weight: 'Bolder', wrap: true, color }, ...m.lines.filter((l) => l !== m.link).map((l) => ({ type: 'TextBlock', text: l, wrap: true, spacing: 'Small' }))],
      actions: m.link ? [{ type: 'Action.OpenUrl', title: 'Open in Flawtrace', url: m.link }] : [] };
    return { type: 'message', text: m.text, attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: card }] };
  }
  if (/(^|\.)discord(app)?\.com$/.test(host)) return { content: m.text.slice(0, 1990) };
  if (host === 'chat.googleapis.com') return { text: m.text };
  return plain;
}

/* ------------------------------------------------------- module ------------------------------------------------------- */

/** @param {any} o */
function create({ dataDir, workspaceId = 'local', ci, fullTests, sources, repoPublish, autotests = null, performance = null, serviceMap = () => null, publicUrl = () => '', caseSummary = () => null, onPushed = null, fetchImpl = (/** @type {any[]} */ ...a) => fetch(.../** @type {[any, any]} */ (a)), gitImpl, retryMs = 15000 } = {}) {
  const dir = path.join(dataDir, 'ci');
  fs.mkdirSync(dir, { recursive: true });
  const cfgFile = path.join(dir, 'push.json');
  const evFile = path.join(dir, 'push-events.json');
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || d; } catch (_) { return d; } };
  const writeJson = (f, v) => { const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(v, null, 1), { mode: 0o600 }); fs.renameSync(tmp, f); };
  let events = readJson(evFile, []);
  if (!Array.isArray(events)) events = [];
  const saveEvents = () => { events = events.slice(0, KEEP_EVENTS); try { writeJson(evFile, events); } catch (_) { /* in memory still */ } };

  const git = gitImpl || ((args, cwd) => new Promise((ok) => execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    (e, out, er) => ok({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out || ''), err: String(er || '') }))));

  /* -------------------------------- settings -------------------------------- */
  function cfg() {
    const c = readJson(cfgFile, {});
    if (!c.secret) { c.secret = secrets.seal(crypto.randomBytes(24).toString('base64url')); c.rules = c.rules || []; writeJson(cfgFile, c); }
    if (!Array.isArray(c.rules)) c.rules = [];
    return c;
  }
  const secretOf = () => secrets.open(cfg().secret);
  const hookUrl = (provider) => `${publicUrl()}/api/ci/hook/${workspaceId}/${provider}`;

  /** The saved login of a rule, one user or several, as the fields of a request. */
  const loginOf = (r) => ({ username: r.username || '', password: r.password ? secrets.open(r.password) : '',
    ...(r.users && r.users.length ? { userLabel: r.userLabel || '', users: r.users.map((u) => ({ label: u.label, username: u.username, password: u.password ? secrets.open(u.password) : '' })) } : {}) });
  function publicRule(r) {
    const tok = r.statusToken ? secrets.open(r.statusToken) : '';
    return {
      id: r.id, name: r.name, enabled: r.enabled !== false, provider: r.provider || 'any', repo: r.repo || '', branches: r.branches || '', sourceRepo: r.sourceRepo || '',
      checks: { review: !!r.checks.review, static: !!r.checks.static, whitebox: !!r.checks.whitebox, analysis: !!r.checks.analysis, design: !!r.checks.design, api: !!r.checks.api, ui: !!r.checks.ui },
      family: r.family || 'core', url: r.url || '', username: r.username || '', passwordSet: !!r.password, ...(r.users && r.users.length ? { userLabel: r.userLabel || '', users: r.users.map((u) => ({ label: u.label, username: u.username, passwordSet: !!u.password })) } : {}), budgetUsd: r.budgetUsd || 0,
      daily: r.daily || '', failOn: r.failOn || 'critical', failOnProblems: r.failOnProblems !== false, apiChanges: r.apiChanges || 'report', statusTokenSet: !!tok, statusTokenHint: tok ? '…' + tok.slice(-4) : '', apiUrl: r.apiUrl || '',
      autotests: autotestsOf(r), waitFor: r.waitFor || 'review', aiTests: (r.aiTests || []).map((t) => ({ kind: t.kind, target: t.target, tokenSet: !!t.token })),
      notifySet: !!r.notifyUrl, notifyHint: r.notifyUrl ? hostOf(secrets.open(r.notifyUrl)) : '', notifyOn: r.notifyOn || 'problems',
    };
  }
  function view() {
    const c = cfg();
    const s = secrets.open(c.secret);
    return {
      hooks: { github: hookUrl('github'), gitlab: hookUrl('gitlab') }, secret: s,
      rules: c.rules.map(publicRule),
      repos: (sources.repoList() || []).map((r) => ({ name: r.name, url: r.url, ready: !!r.ready, local: !!r.local })),
      autotests: autotests ? autotests.list() : null, performance: performance ? performance.list() : null,
      events: events.slice(0, 40).map(publicEvent),
    };
  }
  function regenerateSecret() { const c = cfg(); c.secret = secrets.seal(crypto.randomBytes(24).toString('base64url')); writeJson(cfgFile, c); return view(); }

  /** The performance test of a rule. b: { id: a finished test, or '' to keep the one that is set, onSlow, accounts } */
  function cleanPerf(b, was) {
    if (!performance) throw err('Performance tests cannot run in this installation.');
    if (!b.id && !was) throw err('Pick a performance test.');
    const c = b.id ? performance.choose(String(b.id)) : was;
    /** @type {any} */
    const p = { ...c, ...(b.id ? performance.brief(c.plan, c.ref) : {}), onSlow: ['warn', 'fail'].includes(b.onSlow) ? b.onSlow : (was && was.onSlow) || 'warn' };
    delete p.accounts;
    if (p.signsIn) {
      const text = String(b.accounts || '').trim();
      if (text) { require('./load-scenario').accountsOf(text); p.accounts = secrets.seal(text); }
      else if (was && was.accounts && was.key === p.key) p.accounts = was.accounts;
      else throw err('This performance test signs in: enter its accounts, one per line.');
    }
    return p;
  }

  /** @param {any} b @param {any} [old] */
  function cleanRule(b, old = {}) {
    /** @type {any} */
    const r = { ...old };
    r.name = clip(String(b.name ?? old.name ?? '').trim(), 60) || 'Push checks';
    r.enabled = b.enabled === undefined ? old.enabled !== false : !!b.enabled;
    r.provider = ['any', 'github', 'gitlab'].includes(b.provider) ? b.provider : (old.provider || 'any');
    if (b.repo !== undefined) { const v = String(b.repo || '').trim(); r.repo = v ? repoKey(v) : ''; if (v && !r.repo) throw err('Give the repository as owner/name or its address, or leave it empty for any repository.'); }
    if (b.branches !== undefined) { const v = String(b.branches || '').trim(); if (v.length > 400 || /[^A-Za-z0-9._\/*?!,\s-]/.test(v)) throw err('Branches: names or patterns like main, release/*, feature/** separated by commas.'); r.branches = v; }
    if (b.sourceRepo !== undefined) r.sourceRepo = String(b.sourceRepo || '').trim().slice(0, 80);
    const ch = b.checks || old.checks || {};
    r.checks = { review: !!ch.review }; for (const k of STAGES) r.checks[k] = !!ch[k];
    if (b.autotests !== undefined) {
      const a = b.autotests || {};
      const files = (Array.isArray(a.apiFiles) ? a.apiFiles : String(a.apiFiles || '').split(/[\n,]/)).map((x) => String(x).trim()).filter(Boolean);
      if (files.length > 200 || files.some((x) => !/^tests\/[\w\-\/]+\.py$/.test(x) || x.includes('..'))) throw err('API autotests: pick files from autotests/tests (tests/....py).');
      const was = old.autotests && old.autotests.perf;
      r.autotests = { api: !!a.api, apiFiles: files, ui: !!a.ui, delayMin: Math.max(0, Math.min(60, Math.round(Number(a.delayMin) || 0))), impact: !!a.impact };
      const perf = a.perf === undefined ? was : a.perf ? cleanPerf(a.perf, was) : null;
      if (perf) r.autotests.perf = perf;
    }
    if (b.notifyUrl !== undefined) {
      const v = String(b.notifyUrl || '').trim();
      if (v) { let u; try { u = new URL(v); } catch (_) { throw err('The team notification address is not a valid URL.'); } if (u.protocol !== 'https:' || u.username || u.password) throw err('The team notification address must be https, without a user name or password.'); r.notifyUrl = secrets.seal(u.href.slice(0, 600)); } else delete r.notifyUrl;
    }
    if (b.notifyOn !== undefined) r.notifyOn = ['problems', 'all'].includes(b.notifyOn) ? b.notifyOn : 'problems';
    if (b.aiTests !== undefined) {
      // AI tests the pipeline repeats (MCP server, AI assistant, MCP prompts). An MCP access token is kept here, sealed,
      // so the pipeline needs one secret only (FLAWTRACE_TOKEN); it is never shown again.
      const list = Array.isArray(b.aiTests) ? b.aiTests : [];
      if (list.length > 10) throw err('At most 10 AI tests per repository.');
      const before = old.aiTests || [];
      r.aiTests = list.map((t) => {
        const kind = String(t && t.kind || ''), target = String(t && t.target || '').trim();
        if (kind === 'mcp') { let u; try { u = new URL(target); } catch (_) { throw err('An MCP server test needs the server address (https://...).'); } if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw err('Use an http(s) MCP server address without a user name or password in it.'); }
        else if (kind === 'ai' || kind === 'mcp-prompts') { if (!/^[a-f0-9]{12}$/.test(target)) throw err('Pick a saved AI test.'); }
        else throw err('An AI test is an MCP server test, an AI assistant test or an MCP prompt test.');
        const was = before.find((x) => x.kind === kind && x.target === target) || {};
        const out = { kind, target: kind === 'mcp' ? new URL(target).href : target };
        if (typeof t.token === 'string' && t.token.trim()) out.token = secrets.seal(t.token.trim().slice(0, 2000));
        else if (t.token !== null && was.token) out.token = was.token;
        return out;
      }).filter((t, i, a) => a.findIndex((x) => x.kind === t.kind && x.target === t.target) === i);
    }
    r.apiChanges = ['report', 'fail', 'off'].includes(b.apiChanges) ? b.apiChanges : (old.apiChanges || 'report');
    if (!Object.values(r.checks).some(Boolean) && r.apiChanges !== 'fail' && !wantsAutotests(r) && !(r.aiTests && r.aiTests.length)) throw err('Choose at least one check, autotests, a performance test or an AI test.');
    if (b.waitFor !== undefined) r.waitFor = ['review', 'autotests', 'all'].includes(b.waitFor) ? b.waitFor : 'review';
    r.family = ['core', 'svc', 'mcp'].includes(b.family) ? b.family : (old.family || 'core');
    if (b.url !== undefined) {
      const v = String(b.url || '').trim();
      if (v) { let u; try { u = new URL(v); } catch (_) { throw err('The page address is not valid. Use https://host/path.'); } if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw err('Use an http(s) page address without a user name or password in it.'); r.url = u.href; } else r.url = '';
    }
    if ((r.checks.ui || (r.autotests && r.autotests.ui)) && !r.url) throw err('UI tests need the address of the page to test (the environment the push is deployed to).');
    if (b.username !== undefined) r.username = clip(String(b.username || ''), 200);
    if (typeof b.password === 'string' && b.password) r.password = secrets.seal(b.password.slice(0, 200));
    if (b.password === null) delete r.password;
    if (Array.isArray(b.users)) {
      // Several users of the UI tests (lib/ui-users.js). An empty password keeps the saved one of the same user name.
      const saved = (u) => (old.users || []).find((x) => u && x.username && x.username === String(u.username || '').slice(0, 200) && x.password);
      const rows = b.users.map((u) => (u && !u.password && saved(u) ? { ...u, password: secrets.open(saved(u).password) } : u));
      const l = require('./ui-users').parse({ username: r.username, password: r.password ? secrets.open(r.password) : '', userLabel: b.userLabel, users: rows });
      if (l.error) throw err(l.error);
      const others = (l.credentials && l.credentials.others) || [];
      delete r.users; delete r.userLabel;
      if (others.length) { r.userLabel = l.credentials.label; r.users = others.map((u) => ({ label: u.label, username: u.username, ...(u.password ? { password: secrets.seal(u.password) } : {}) })); }
    }
    if (b.daily !== undefined) { const v = String(b.daily || '').trim(); if (v && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw err('The daily time is HH:MM in UTC, e.g. 02:15.'); if (v !== (old.daily || '')) r.lastDaily = v && new Date(now()).toISOString().slice(11, 16) >= v ? new Date(now()).toISOString().slice(0, 10) : ''; r.daily = v; }
    if (b.budgetUsd !== undefined) r.budgetUsd = Math.max(0, Math.min(500, Number(b.budgetUsd) || 0));
    r.failOn = ['critical', 'major', 'minor', 'never'].includes(b.failOn) ? b.failOn : (old.failOn || 'critical');
    r.failOnProblems = b.failOnProblems === undefined ? old.failOnProblems !== false : !!b.failOnProblems;
    if (typeof b.statusToken === 'string' && b.statusToken.trim()) r.statusToken = secrets.seal(b.statusToken.trim().slice(0, 400));
    if (b.statusToken === null) delete r.statusToken;
    if (b.apiUrl !== undefined) {
      const v = String(b.apiUrl || '').trim().replace(/\/+$/, '');
      if (v) { let u; try { u = new URL(v); } catch (_) { throw err('The GitLab address is not a valid URL.'); } if (u.protocol !== 'https:' || u.username || u.password) throw err('The GitLab address must be https, without a user name or password.'); r.apiUrl = /\/api\/v4$/.test(u.pathname) ? v : v + '/api/v4'; } else r.apiUrl = '';
    }
    return r;
  }
  function saveRule(b) {
    const c = cfg();
    if (b && b.id) {
      const i = c.rules.findIndex((r) => r.id === b.id);
      if (i < 0) throw err('No such rule', 404);
      c.rules[i] = cleanRule(b, c.rules[i]);
    } else {
      if (c.rules.length >= MAX_RULES) throw err(`At most ${MAX_RULES} rules.`, 409);
      c.rules.push({ id: crypto.randomBytes(6).toString('hex'), ...cleanRule(b || {}) });
    }
    writeJson(cfgFile, c);
    return view();
  }
  function removeRule(id) {
    const c = cfg();
    const next = c.rules.filter((r) => r.id !== id);
    if (next.length === c.rules.length) throw err('No such rule', 404);
    c.rules = next; writeJson(cfgFile, c); return view();
  }

  /* -------------------------------- matching -------------------------------- */
  function matches(rule, ev) {
    if (rule.enabled === false) return false;
    if (rule.provider && rule.provider !== 'any' && rule.provider !== ev.provider) return false;
    if (rule.repo && rule.repo !== repoKey(ev.repo)) return false;
    return branchMatches(rule.branches, ev.branch);
  }
  /** The repository connected in Sources that holds this push: the one the rule names, else the one with the same address. */
  function sourceRepoFor(rule, ev) {
    const list = sources.repoList() || [];
    if (rule.sourceRepo) return list.find((r) => r.name === rule.sourceRepo) || null;
    const want = repoKey(ev.repo);
    return list.find((r) => repoKey(r.url) === want) || list.find((r) => (ev.urls || []).some((u) => repoKey(u) && repoKey(u) === repoKey(r.url))) || null;
  }

  /* -------------------------------- status on the commit -------------------------------- */
  function statusClient(rule, ev) {
    let token = rule.statusToken ? secrets.open(rule.statusToken) : '';
    let apiUrl = rule.apiUrl || '';
    if (!token && repoPublish) { // the token of "Tests in your repository" when it is for the same repository
      try { const p = repoPublish.view(); const raw = repoPublish.rawToken && repoPublish.rawToken(); if (raw && p.provider === ev.provider && repoKey(p.repo) === repoKey(ev.repo)) { token = raw; apiUrl = apiUrl || p.apiUrl; } } catch (_) { /* none */ }
    }
    if (!token) return null;
    const gh = ev.provider === 'github';
    return async (state, description) => {
      const target = publicUrl() + '/#cicd';
      const desc = clip(description, 139);
      const url = gh ? `https://api.github.com/repos/${ev.repo}/statuses/${ev.after}` : `${apiUrl || 'https://gitlab.com/api/v4'}/projects/${encodeURIComponent(ev.projectId || ev.repo)}/statuses/${ev.after}`;
      const glState = { pending: 'running', success: 'success', failure: 'failed', error: 'failed' }[state];
      const body = gh ? { state, description: desc, context: 'Flawtrace', target_url: /^https:/.test(target) ? target : undefined } : { state: glState, description: desc, name: 'Flawtrace', target_url: /^https?:/.test(target) ? target : undefined };
      const headers = gh ? { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'flawtrace', 'content-type': 'application/json' } : { 'private-token': token, 'content-type': 'application/json' };
      const r = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}${r.status === 404 || r.status === 403 ? ' (the token cannot set commit statuses on this repository)' : ''}`);
    };
  }
  /**
   * The team hears about the push in its chat: an https "incoming webhook" address (most team chats give one) gets
   * JSON with a readable `text` plus the fields for tools that format their own message. Never blocks the result.
   */
  async function notifyTeam(e, rule) {
    if (!rule || !rule.notifyUrl) return;
    if ((rule.notifyOn || 'problems') === 'problems' && e.verdict === 'pass' && !e.warn) return;
    const url = secrets.open(rule.notifyUrl);
    const link = publicUrl() ? `${publicUrl()}/#cicd` : '';
    const head = e.verdict === 'pass' ? (e.warn ? 'Passed with a warning' : 'Passed') : e.verdict === 'fail' ? 'FAILED' : 'Needs a look';
    const msg = (((e.commits || [])[(e.commits || []).length - 1] || {}).message || '').split('\n')[0];
    const lines = [`Flawtrace: ${head} - ${e.repo || 'repository'} @ ${e.branch} (${String(e.after || '').slice(0, 8)})`, msg ? `"${clip(msg, 140)}"${e.pusher ? ' by ' + clip(e.pusher, 60) : ''}` : '', e.summary];
    if (e.contract && e.contract.breaking) lines.push(...e.contract.files.flatMap((f) => f.items || []).slice(0, 5).map((x) => '  breaks callers: ' + clip(x, 200)));
    for (const k of ['api', 'ui']) { const p = e.autotests && e.autotests[k]; if (p && p.failures && p.failures.length) lines.push(...p.failures.slice(0, 5).map((f) => `  failed: ${clip(f.test, 120)}${f.why ? ' - ' + clip(f.why, 160) : ''}`)); }
    for (const x of (e.autotests && e.autotests.perf && e.autotests.perf.slower) || []) lines.push(`  slower: ${clip(x.name, 120)} ${x.from} → ${x.to}`);
    if (link) lines.push(link);
    const body = chatBody(url, { text: lines.filter(Boolean).join('\n'), head, title: lines[0], lines: lines.slice(1).filter(Boolean), verdict: e.verdict === 'pass' && e.warn ? 'warn' : e.verdict, repo: e.repo, branch: e.branch, commit: e.after, summary: e.summary, rule: e.ruleName, link });
    try {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
      e.notifyNote = r.ok ? '' : `Team notification refused (HTTP ${r.status}).`;
    } catch (x) { e.notifyNote = 'Team notification not sent: ' + clip(x && x.message, 120); }
  }
  /** A test message to the team chat address of a rule, so the address can be checked when it is set. */
  async function testNotify(ruleId) {
    const rule = cfg().rules.find((r) => r.id === ruleId);
    if (!rule) throw err('No such repository rule.', 404);
    if (!rule.notifyUrl) throw err('Set the team chat address first.');
    const e = { verdict: 'fail', repo: rule.repo || 'owner/name', branch: 'main', after: '0000000000', commits: [{ message: 'Test message from Flawtrace' }], summary: 'This is a test. Real messages say what was checked and what failed.', ruleName: rule.name };
    await notifyTeam(e, { ...rule, notifyOn: 'all' });
    if (e.notifyNote) throw err(e.notifyNote, 502);
    return { ok: true };
  }

  async function postStatus(e, state, description) {
    const c = cfg();
    const rule = c.rules.find((r) => r.id === e.ruleId);
    if (!rule) return;
    const send = statusClient(rule, e);
    if (!send) { e.statusNote = 'No token for commit statuses: the result is only in Flawtrace.'; return; }
    if (e.statusSent === state + description) return;
    try { await send(state, description); e.statusSent = state + description; e.statusNote = ''; } catch (x) { e.statusNote = 'Commit status not set: ' + clip(x.message, 160); }
  }

  /* -------------------------------- the event -------------------------------- */
  function publicEvent(e) {
    return {
      id: e.id, at: e.at, via: e.via, provider: e.provider, repo: e.repo, branch: e.branch, before: e.before, after: e.after, base: e.base || '', commits: (e.commits || []).length,
      message: clip(((e.commits || [])[(e.commits || []).length - 1] || {}).message || '', 160).split('\n')[0], pusher: e.pusher, compareUrl: e.compareUrl,
      ruleId: e.ruleId || '', ruleName: e.ruleName || '', status: e.status, note: e.note || '', reviewId: e.reviewId || '', caseId: e.caseId || '',
      verdict: e.verdict || '', warn: !!e.warn, summary: e.summary || '', statusNote: e.statusNote || '', notifyNote: e.notifyNote || '', finishedAt: e.finishedAt || null, sourceRepo: e.sourceRepo || '', skipped: e.skipped || [],
      contract: e.contract || null, autotests: e.autotests ? publicAutotests(e.autotests) : null, waitFor: e.waitFor || 'review', impact: e.impact || null,
    };
  }

  /** Base of the range: the "before" of the push, or for a new branch where it forked from the default branch. */
  async function rangeFor(ev, repoDir) {
    if (ev.before && !ZERO.test(ev.before)) {
      const ok = await git(['-C', repoDir, 'cat-file', '-e', ev.before + '^{commit}']);
      if (ok.code === 0) return ev.before;
    }
    // A failed rev-parse still prints its argument: use the output only when the command succeeded.
    const hr = await git(['-C', repoDir, 'rev-parse', '--abbrev-ref', 'origin/HEAD']);
    const head = (hr.code === 0 && hr.out.trim()) || 'origin/main';
    const mr = await git(['-C', repoDir, 'merge-base', head, ev.after]);
    const mb = mr.code === 0 ? mr.out.trim() : '';
    if (mb && mb !== ev.after) return mb;
    const pr = await git(['-C', repoDir, 'rev-parse', '--verify', '--quiet', ev.after + '^1']);
    return pr.code === 0 ? pr.out.trim() : '';
  }

  /**
   * One push. ev: { provider, repo, branch, before, after, commits, urls?, webUrl?, compareUrl?, pusher?, projectId?, diff?, via }
   * Returns the recorded event (one per rule that matched; the first when several did).
   */
  async function onPush(ev) {
    if (!ev || !ev.repo || !ev.branch) throw err('Not a branch push.');
    if (!/^[0-9a-f]{40}$/.test(ev.after || '') && !ev.deleted) throw err('The push has no valid "after" commit.');
    ev.commits = Array.isArray(ev.commits) ? ev.commits : [];
    if (ev.deleted) return { ignored: 'branch deleted' };
    if (ev.commits.length && ev.commits.every((c) => SKIP_MARK.test(c.message))) return { ignored: 'every commit asks to skip Flawtrace ([skip flawtrace])' };
    const dup = events.find((e) => e.after === ev.after && repoKey(e.repo) === repoKey(ev.repo) && !['no rule', 'failed', 'superseded'].includes(e.status) && e.via !== 'app'); // a redelivery may retry a push that failed
    if (dup) return { duplicate: true, event: publicEvent(dup) };
    // A push that names a filed defect (its Jira key) retests it once the commit is deployed (lib/defects.js), whatever the rules.
    if (onPushed) { try { onPushed(ev); } catch (_) { /* the checks of the push do not depend on it */ } }
    const all = cfg().rules.filter((r) => matches(r, ev));
    // A rule with only AI tests has nothing to do on a push: its tests run from the pipeline's ai-tests job.
    const rules = all.filter((r) => r.checks.review || r.apiChanges === 'fail' || STAGES.some((k) => r.checks[k]) || wantsAutotests(r));
    if (all.length && !rules.length) return { ignored: 'only AI tests are chosen for this repository; they run in the ai-tests job' };
    const base = { at: now(), via: ev.via || 'webhook', provider: ev.provider, repo: ev.repo, branch: ev.branch, before: ev.before || '', after: ev.after, commits: ev.commits, urls: ev.urls || [], webUrl: ev.webUrl || '', compareUrl: ev.compareUrl || '', pusher: ev.pusher || '', projectId: ev.projectId || null, forced: !!ev.forced };
    if (!rules.length) {
      const e = { id: crypto.randomBytes(6).toString('hex'), ...base, status: 'no rule', note: `No rule in CI/CD > Checks on push matches ${ev.repo} @ ${ev.branch}.` };
      events.unshift(e); saveEvents();
      return { event: publicEvent(e) };
    }
    const out = [];
    for (const rule of rules) {
      // waitFor from the start: a push queued behind a busy one must already tell the pipeline what to wait for.
      /** @type {any} */
      const e = { id: crypto.randomBytes(6).toString('hex'), ...base, ruleId: rule.id, ruleName: rule.name, status: 'queued', skipped: [], waitFor: rule.waitFor || 'review' };
      if (ev.diff) e.diffInline = true;
      events.unshift(e);
      // A push to the same branch while the agents of an earlier one still work waits; a newer push replaces a waiting one.
      const busy = events.find((x) => x !== e && x.ruleId === rule.id && repoKey(x.repo) === repoKey(e.repo) && x.branch === e.branch && x.status === 'running' && x.caseId);
      const agentsWanted = STAGES.some((k) => rule.checks[k]) || wantsAutotests(rule);
      if (busy && agentsWanted) {
        for (const x of events) if (x !== e && x.ruleId === rule.id && x.branch === e.branch && repoKey(x.repo) === repoKey(e.repo) && x.status === 'queued') { x.status = 'superseded'; x.note = `A newer push (${e.after.slice(0, 8)}) replaced this one before it started.`; x.finishedAt = now(); }
        e.pendingDiff = ev.diff || '';
        e.note = `Waits for the checks of ${busy.after.slice(0, 8)} on the same branch.`;
        saveEvents();
        postStatus(e, 'pending', 'Waiting for the checks of the previous push').then(saveEvents);
        out.push(publicEvent(e));
        continue;
      }
      saveEvents();
      await start(e, rule, ev.diff || '');
      out.push(publicEvent(e));
    }
    return { event: out[0], events: out };
  }

  // Events still being set up (git fetch, review, Full test): tick() must not judge them before their checks exist.
  const starting = new Set();
  async function start(e, rule, inlineDiff) {
    starting.add(e.id);
    try { await startInner(e, rule, inlineDiff); } catch (x) { e.status = 'failed'; e.finishedAt = now(); e.note = 'Could not start: ' + clip(x && x.message, 200); saveEvents(); } finally { starting.delete(e.id); }
  }
  /** Context for the quick review from the local copy at the pushed commit: changed files, called definitions, .flawtrace.yml. */
  async function contextFromCopy(p, after, diff, base) {
    const cr = require('./change-review'), cc = require('./change-context');
    const show = async (f) => { const r = await git(['-C', p, 'show', `${after}:${f}`]); return r.code === 0 && r.out.length < 400000 && !r.out.includes('\u0000') ? r.out : null; };
    const files = cr.parseDiff(diff).filter((f) => f.added.size && !f.binary);
    const sources = {};
    let size = 0;
    for (const f of files.slice(0, 60)) { const t = await show(f.path); if (t && size + t.length < 2.5e6) { sources[f.path] = t; size += t.length; } }
    const names = cc.identifiers(files.flatMap((f) => [...f.added.values()]));
    const hits = {}, texts = {};
    for (const n of names) {
      const r = await git(['-C', p, 'grep', '-n', '-w', '-I', '-F', '-e', n, after, '--', '.', ':!node_modules', ':!vendor', ':!dist', ':!build']);
      hits[n] = r.code === 0 ? r.out.split('\n').filter(Boolean).slice(0, 300).map((l) => { const m = /^[^:]+:(.+?):(\d+):(.*)$/.exec(l); return m ? { file: m[1], line: +m[2], text: m[3] } : null; }).filter(Boolean) : [];
      for (const h of hits[n]) if (cc.definesName(h.text, n) && !(h.file in texts) && Object.keys(texts).length < 30) texts[h.file] = sources[h.file] || await show(h.file);
    }
    const byPath = new Map(files.map((f) => [f.path, f]));
    const defs = cc.findDefs({ names, grep: (n) => hits[n] || [], read: (f) => texts[f] || null, inChange: (f, n) => !!(byPath.get(f) && byPath.get(f).added.has(n)) });
    // .flawtrace.yml as it was BEFORE the push: the pushed commits must not be able to switch off their own check.
    const showAt = async (rev, f) => { if (!rev) return null; const r = await git(['-C', p, 'show', `${rev}:${f}`]); return r.code === 0 && r.out.length < 400000 && !r.out.includes('\u0000') ? r.out : null; };
    const cfgFile = (await showAt(base, '.flawtrace.yml')) || (await showAt(base, '.flawtrace.yaml')) || (await showAt(base, '.flawtrace.json')) || '';
    const all = await git(['-C', p, 'ls-tree', '-r', '--name-only', after]);
    const testFiles = all.code === 0 ? all.out.split('\n').filter((f) => f && !/node_modules|vendor\//.test(f) && (/(^|\/)(tests?|spec|__tests__)\//i.test(f) || /\.(spec|test)\.[a-z]+$/i.test(f) || /(^|\/)test_[^/]+\.py$/.test(f) || /Tests?\.(java|kt|cs)$/.test(f))).slice(0, 150) : [];
    let deps = [];
    try { const pj = JSON.parse((await show('package.json')) || '{}'); deps = [...Object.keys(pj.devDependencies || {}), ...Object.keys(pj.dependencies || {})]; } catch (_) { /* not node */ }
    return { sources, defs, config: cfgFile, repoInfo: { testFiles, deps } };
  }

  /**
   * The specification files the push changed, each compared with its version before the push (lib/api-diff.js).
   * null when it changed none. { files: [{ file, note?, breaking, other, items, others }], breaking, other, unread }
   */
  async function contractOf(p, base, after) {
    const apiDiff = require('./api-diff'), yaml = require('./yaml-lite');
    const st = await git(['-C', p, 'diff', '--name-status', '-z', '-M', base, after, '--', '*.json', '*.yaml', '*.yml']);
    if (st.code !== 0) throw new Error('the changed files could not be listed');
    const parts = st.out.split('\0'), changed = [];
    for (let i = 0; i < parts.length && parts[i];) { const s = parts[i][0]; if (s === 'R' || s === 'C') { changed.push({ s, from: parts[i + 1], to: parts[i + 2] }); i += 3; } else { changed.push({ s, from: parts[i + 1], to: parts[i + 1] }); i += 2; } }
    const show = async (rev, f) => { const r = await git(['-C', p, 'show', `${rev}:${f}`]); return r.code === 0 && r.out.length < 8e6 ? r.out : ''; };
    const looks = (t) => /(^|[{,])\s*["']?(openapi|swagger)["']?\s*:\s*["']?[23]\./m.test(t.slice(0, 20000));
    const files = [];
    for (const c of changed.filter((x) => !/(^|\/)(node_modules|vendor|package(-lock)?\.json$)/.test(x.to)).slice(0, 60)) {
      if (files.length >= 10) break;
      const [old, now2] = await Promise.all([c.s === 'A' ? '' : show(base, c.from), c.s === 'D' ? '' : show(after, c.to)]);
      if (!looks(old) && !looks(now2)) continue;
      const row = { file: c.to, breaking: 0, other: 0, items: [], others: [] };
      files.push(row);
      if (!looks(old)) { row.note = 'a new specification, nothing to compare with'; continue; }
      if (!looks(now2)) { row.note = 'the specification is gone from the repository'; continue; }
      try {
        const [a, b] = [yaml.read(old), yaml.read(now2)];
        Object.assign(row, apiDiff.brief(apiDiff.diff(a, b)));
        if (/["']?\$ref["']?\s*:\s*["']?[^#"'\s]/.test(now2)) row.note = 'it refers to other files; what is in them is not compared';
      } catch (x) { row.unread = true; row.note = 'could not be compared: ' + clip(x.message, 200); }
    }
    if (!files.length) return null;
    const sum = (k) => files.reduce((n, f) => n + f[k], 0);
    return { files, breaking: sum('breaking'), other: sum('other'), unread: files.filter((f) => f.unread).length };
  }

  async function startInner(e, rule, inlineDiff) {
    e.status = 'running'; e.startedAt = now(); e.note = '';
    const src = sourceRepoFor(rule, e);
    let diff = inlineDiff, stat = '', haveCommit = false;
    if (src && src.ready) {
      e.sourceRepo = src.name;
      const p = src.path;
      if (!src.local) {
        const f = await git(['-C', p, 'fetch', '--prune', 'origin']);
        if (f.code !== 0) e.note = 'git fetch failed: ' + clip(f.err.split('\n').filter(Boolean).pop() || '', 160);
        const has = await git(['-C', p, 'cat-file', '-e', e.after + '^{commit}']);
        if (has.code !== 0) await git(['-C', p, 'fetch', 'origin', e.after]);
      }
      const have = await git(['-C', p, 'cat-file', '-e', e.after + '^{commit}']);
      haveCommit = have.code === 0;
      if (haveCommit) {
        e.base = await rangeFor(e, p);
        if (e.base) {
          if (!diff) diff = (await git(['-C', p, 'diff', '--no-color', '--no-ext-diff', '-U12', '--find-renames', e.base, e.after])).out;
          stat = (await git(['-C', p, 'diff', '--stat', e.base, e.after])).out;
          if (!e.commits.length) e.commits = (await git(['-C', p, 'log', '--reverse', '--format=%H%x1f%an%x1f%B%x1e', `${e.base}..${e.after}`])).out.split('\x1e').map((s) => s.trim()).filter(Boolean).slice(-50).map((s) => { const [id, author, message] = s.split('\x1f'); return { id, author, message: clip(message, 2000) }; });
        }
      } else e.note = `Commit ${e.after.slice(0, 8)} is not in the local copy of "${src.name}" (check the address and access in Sources).`;
    }
    if (!e.base) e.base = e.before && !ZERO.test(e.before) ? e.before : '';
    // The code is usable only when the pushed commit itself is in the local copy, not merely a base to compare with.
    const codeOk = !!(src && src.ready && haveCommit && e.base);
    // What the change reaches, from the service map (no model): the changed services and those that depend on them.
    let reached = null;
    { const map = serviceMap(); const changed = changedFiles(diff);
      if (map && changed.length) { try { reached = require('./service-map').impact(changed, map, { repo: src ? src.name : '' }); } catch (_) { reached = null; } }
      if (reached && reached.services.length) e.impact = { services: reached.services.map((s) => ({ name: s.name, kind: s.kind, files: s.files.length, endpoints: s.endpoints.slice(0, 20), screens: s.screens.slice(0, 20), whole: !!s.whole })), dependents: reached.dependents.map((d) => ({ name: d.name, kind: d.kind, via: d.via, through: d.through, depth: d.depth })), unmapped: reached.unmapped.length };
      else reached = null; }

    // 0. What the pushed OpenAPI / Swagger files break for the callers of the API (no model).
    if ((rule.apiChanges || 'report') !== 'off') {
      if (codeOk) { try { e.contract = await contractOf(src.path, e.base, e.after); } catch (x) { e.skipped.push({ check: 'API changes', why: clip(x.message, 200) }); } }
      else if (rule.apiChanges === 'fail') e.skipped.push({ check: 'API changes', why: src ? 'the pushed commits are not in the local copy' : 'the repository is not connected in Sources' });
    }

    // 1. Quick change review: the added lines only.
    if (rule.checks.review) {
      if (diff && diff.trim()) {
        try {
          const first = (e.commits[e.commits.length - 1] || {}).message || '';
          const ctx = codeOk ? await contextFromCopy(src.path, e.after, diff, e.base).catch(() => ({})) : {};
          const r = ci.submit({ diff, ...ctx, title: clip(first.split('\n')[0] || `Push to ${e.branch}`, 300), description: e.commits.map((c) => c.message).join('\n\n').slice(0, 4000), repo: e.repo, ref: e.branch, base: e.base, head: e.after, provider: e.provider, failOn: rule.failOn, blobUrl: e.webUrl ? (e.provider === 'gitlab' ? `${e.webUrl}/-/blob/${e.after}/` : `${e.webUrl}/blob/${e.after}/`) : '', prUrl: e.compareUrl }, { name: 'push' });
          e.reviewId = r.id;
        } catch (x) { e.skipped.push({ check: 'review', why: clip(x.message, 200) }); }
      } else e.skipped.push({ check: 'review', why: src ? 'the diff could not be read from the local copy' : 'no diff: connect the repository in Sources, or use the pipeline file (it sends the diff)' });
    }

    // 2. The agents, as one Full test of this push.
    const stages = {}; for (const k of STAGES) stages[k] = !!rule.checks[k];
    if (stages.whitebox && !codeOk) { stages.whitebox = false; e.skipped.push({ check: 'whitebox', why: src ? 'the pushed commits are not in the local copy' : 'the repository is not connected in Sources (Whitebox reads the code from there)' }); }
    if (STAGES.some((k) => stages[k])) {
      const t = taskFor({ ...e, stat }, codeOk ? src.name : '');
      if (reached) t.details += '\n\n' + require('./service-map').impactMarkdown(reached) + '\nCheck the services that depend on the change too: a broken contract shows up there first.';
      if (e.contract && e.contract.breaking) t.details += '\n\nBreaking changes of the API found by comparing its specification before and after this push:\n' + e.contract.files.flatMap((f) => f.items || []).slice(0, 15).map((x) => '- ' + clip(x, 300)).join('\n');
      try {
        const c = fullTests.createCase(t.ticket, t.details, { stages, family: rule.family, url: rule.url, budgetUsd: rule.budgetUsd || 0, ...loginOf(rule), commit: e.after || '', waitDeployMin: rule.waitDeployMin != null ? rule.waitDeployMin : 15 });
        e.caseId = c.id;
      } catch (x) { e.skipped.push({ check: 'agents', why: clip(x.message, 200) }); }
    }
    // 3. The saved autotests (API suite, UI project): tick() starts them, after the delay for the deploy (webhook pushes).
    e.waitFor = rule.waitFor || 'review';
    if (wantsAutotests(rule)) {
      const a = { ...rule.autotests };
      if (a.perf && !performance) { e.skipped.push({ check: 'performance', why: 'performance tests cannot run in this installation' }); a.perf = null; }
      if (!autotests && (a.api || a.ui)) { e.skipped.push({ check: 'autotests', why: 'autotests cannot run in this installation' }); a.api = a.ui = false; }
      if (a.api || a.ui || a.perf) {
        const delay = e.via === 'webhook' ? (a.delayMin || 0) * 60000 : 0; // the pipeline step and Run now come after the deploy
        e.autotests = { state: 'waiting', notBefore: now() + delay, api: a.api ? { state: 'waiting', files: a.apiFiles || [] } : null, ui: a.ui ? { state: 'waiting' } : null, ...(a.perf ? { perf: { state: 'waiting' } } : {}) };
        // Test impact: only the API test files this change can affect (safe: anything unclear runs them all).
        if (a.api && a.impact) {
          const pool = a.apiFiles && a.apiFiles.length ? a.apiFiles : autotests.list().api;
          const changed = changedFiles(diff);
          if (!changed.length) e.autotests.api.impact = 'Test impact: the changed files are unknown, so all chosen tests run.';
          else if (pool.length) {
            const sel = impactedApiFiles(changed, pool, reached);
            if (sel.all) e.autotests.api.impact = sel.why;
            else if (!sel.files.length) Object.assign(e.autotests.api, { state: 'skipped', impact: sel.why, text: `API autotests: none of the ${pool.length} test files is affected by this change` });
            else Object.assign(e.autotests.api, { files: sel.files, impact: sel.why });
          }
        }
      }
    }
    if (!e.reviewId && !e.caseId && !e.autotests && !(rule.apiChanges === 'fail' && codeOk)) { e.status = 'failed'; e.finishedAt = now(); e.note = e.note || 'Nothing could start: ' + e.skipped.map((s) => `${s.check}: ${s.why}`).join('; '); }
    saveEvents();
    if (e.autotests) driveAutotests(e, rule);
    await postStatus(e, e.status === 'failed' ? 'error' : 'pending', e.status === 'failed' ? clip(e.note, 139) : `Checking: ${[e.contract || rule.apiChanges === 'fail' ? 'API changes' : '', e.reviewId ? 'change review' : '', ...STAGES.filter((k) => stages[k]), e.autotests && e.autotests.api ? 'API autotests' : '', e.autotests && e.autotests.ui ? 'UI autotests' : '', e.autotests && e.autotests.perf ? 'performance' : ''].filter(Boolean).join(', ')}`);
    saveEvents();
  }

  /* -------------------------------- saved autotests -------------------------------- */
  const autoRunning = new Set(); // event ids whose autotests run in this process
  function driveAutotests(e, rule) {
    const a = e.autotests;
    if (!a || a.state === 'done') return;
    if (a.state === 'running') {
      if (autoRunning.has(e.id)) return;
      for (const k of Object.keys(AUTO)) if (a[k] && !['passed', 'failed', 'skipped'].includes(a[k].state)) Object.assign(a[k], { state: 'error', text: `${AUTO[k]}: Flawtrace was restarted during the run` });
      a.state = 'done'; a.finishedAt = now(); saveEvents(); return;
    }
    if (now() < a.notBefore) return;
    a.state = 'running'; a.startedAt = now(); autoRunning.add(e.id); saveEvents();
    (async () => {
      for (const k of Object.keys(AUTO)) {
        const part = a[k];
        if (!part || part.state !== 'waiting') continue;
        part.state = 'running'; saveEvents();
        const giveUp = now() + 60 * 60000;
        let r;
        try {
          for (;;) {
            r = k === 'api' ? await autotests.runApi(part.files || []) : k === 'ui' ? await autotests.runUi({ url: rule.url || '', ...loginOf(rule) }) : await runPerf(e, rule, part);
            if (!r || !r.busy) break;
            if (now() > giveUp) { r = { state: 'error', text: `${AUTO[k]}: waited an hour for a free environment (${r.busy})` }; break; }
            part.note = 'waiting: ' + clip(r.busy, 160); saveEvents();
            await new Promise((ok) => setTimeout(ok, retryMs));
          }
        } catch (x) { r = { state: 'error', text: `${AUTO[k]}: ${clip(x && x.message, 200)}` }; }
        const { busy, tail, ...keep } = r || { state: 'error', text: 'no result' };
        Object.assign(part, keep, { note: '', failures: (keep.failures || []).slice(0, 10) });
        if (part.state === 'error' && tail) part.tail = clip(tail, 1500);
        saveEvents();
      }
      a.state = 'done'; a.finishedAt = now(); autoRunning.delete(e.id); saveEvents();
      tick().catch(() => {});
    })();
  }

  function runPerf(e, rule, part) {
    const p = rule.autotests && rule.autotests.perf;
    if (!p) return { state: 'skipped', text: 'Performance: taken out of the rule' };
    return performance.run(p, { accounts: p.accounts ? secrets.open(p.accounts) : '', push: { repo: e.repo, branch: e.branch, commit: e.after }, note: (t) => { part.note = t; saveEvents(); } });
  }
  /** The result of this push becomes the reference of its rule: the change in speed is meant. */
  function acceptReference(eventId) {
    const e = events.find((x) => x.id === eventId), part = e && e.autotests && e.autotests.perf;
    if (!part) throw err('This push has no performance test.', 404);
    const c = cfg(), r = c.rules.find((x) => x.id === e.ruleId), p = r && r.autotests && r.autotests.perf;
    if (!p || p.key !== part.key) throw err('The rule has another performance test now.', 409);
    if (!part.measured) throw err('This result cannot be the reference: it has too few answers, or this computer was busy. Raise the seconds per level on the Performance page and pick that test in the rule.', 409);
    p.ref = part.measured; writeJson(cfgFile, c);
    for (const x of events) if (x.ruleId === e.ruleId && x.autotests && x.autotests.perf) delete x.autotests.perf.accepted;
    part.accepted = true; saveEvents();
    return view();
  }

  /** Follows the running events: finishes them, posts the final commit status, starts a waiting push. */
  let ticking = false;
  async function tick() {
    if (ticking) return; ticking = true;
    try {
      daily();
      for (const e of events.filter((x) => x.status === 'running' && !starting.has(x.id))) {
        let rv = null, cs = null;
        if (e.reviewId) { try { rv = ci.get(e.reviewId); } catch (_) { rv = { status: 'error', error: 'review lost' }; } }
        if (e.caseId) { try { cs = caseSummary(e.caseId); } catch (_) { cs = null; } if (!cs) cs = { status: 'failed', problems: 0, text: 'the Full test was deleted' }; }
        const rule = cfg().rules.find((r) => r.id === e.ruleId) || {};
        driveAutotests(e, rule);
        const reviewDone = !rv || ['done', 'error'].includes(rv.status);
        const caseDone = !cs || ['done', 'waiting', 'failed', 'cancelled', 'paused'].includes(cs.status);
        const autoDone = !e.autotests || e.autotests.state === 'done';
        if (!reviewDone || !caseDone || !autoDone) continue;
        const parts = [];
        let fail = false, broken = false, warn = false;
        if (e.contract || rule.apiChanges === 'fail') {
          const ct = e.contract || { files: [], breaking: 0, unread: 0 };
          parts.push(ct.breaking ? `API: ${ct.breaking} breaking change${ct.breaking > 1 ? 's' : ''}` : ct.unread ? 'API: a specification could not be read' : e.contract ? 'API: nothing breaks for the callers' : 'API: no specification changed');
          if (rule.apiChanges === 'fail') { if (ct.breaking) fail = true; else if (ct.unread || (e.skipped || []).some((s) => s.check === 'API changes')) broken = true; }
        }
        if (rv) {
          if (rv.status === 'error') { broken = true; parts.push('review failed'); }
          else { const c = rv.result.counts; parts.push(`review ${rv.result.verdict} (${c.critical} critical, ${c.major} major, ${c.minor} minor)`); if (rv.result.verdict === 'fail') fail = true; else if (rv.result.verdict === 'incomplete') broken = true; }
        }
        if (cs) {
          parts.push(cs.text);
          if (cs.status === 'failed' || cs.status === 'cancelled') broken = true;
          if (cs.status === 'paused') broken = true;
          if (cs.incomplete) broken = true; // what was not tested is not passed
          if (cs.problems > 0 && rule.failOnProblems !== false) fail = true;
        }
        for (const k of Object.keys(AUTO)) {
          const part = e.autotests && e.autotests[k];
          if (!part) continue;
          parts.push(part.text || `${AUTO[k]} ${part.state}`);
          if (part.state === 'failed') fail = true; else if (part.state === 'warn') warn = true; else if (!['passed', 'skipped'].includes(part.state)) broken = true;
        }
        e.status = 'done'; e.finishedAt = now();
        e.verdict = fail ? 'fail' : broken ? 'error' : 'pass';
        if (warn) e.warn = true;
        e.summary = clip(parts.join('; '), 400);
        saveEvents();
        await postStatus(e, fail ? 'failure' : broken ? 'error' : 'success', e.summary);
        await notifyTeam(e, rule);
        saveEvents();
        // A push of the same branch that waited for this one.
        const next = events.filter((x) => x.status === 'queued' && x.ruleId === e.ruleId && x.branch === e.branch && repoKey(x.repo) === repoKey(e.repo)).sort((a, b) => b.at - a.at)[0];
        if (next) { const r = cfg().rules.find((x) => x.id === next.ruleId); if (r) { const d = next.pendingDiff || ''; delete next.pendingDiff; await start(next, r, d); } else { next.status = 'failed'; next.note = 'The rule was deleted.'; saveEvents(); } }
      }
    } finally { ticking = false; }
  }
  let timer = null;
  function startTimer(ms = 10000) { if (!timer) { timer = setInterval(() => { tick().catch(() => {}); }, ms); if (timer.unref) timer.unref(); } }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }
  // Events that were running when the process stopped keep their review/case ids, so tick() can still finish them.

  /* -------------------------------- entry points -------------------------------- */
  /** A webhook call. raw: the body as received (the signature is over the exact bytes). */
  // GitHub and GitLab give up on a webhook after about 10 s and mark the delivery failed. Fetching the repository and
  // starting the checks can take longer: answer "accepted" after a few seconds and let the work go on.
  const ANSWER_MS = 8000;
  function answerSoon(work) {
    let timer;
    const late = new Promise((ok) => { timer = setTimeout(() => ok({ accepted: true, note: 'The checks are starting; see Flawtrace > CI/CD.' }), ANSWER_MS); });
    work.catch((x) => console.error('push check failed to start:', x && x.message || x));
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }
  async function webhook(provider, headers, raw) {
    const secret = secretOf();
    if (provider === 'github') {
      if (!verifyGithub(secret, raw, headers['x-hub-signature-256'])) throw err('The signature does not match. Use the secret shown in Flawtrace > CI/CD > Checks on push.', 401);
      const kind = String(headers['x-github-event'] || '');
      if (kind === 'ping') return { ok: true, pong: true };
      if (kind !== 'push') return { ignored: `event "${kind}" (only push is used)` };
      let p; try { p = JSON.parse(raw.toString('utf8')); } catch (_) { throw err('The body is not JSON. Set the content type of the webhook to application/json.'); }
      const ev = fromGithub(p);
      if (!ev) return { ignored: 'not a branch push (a tag?)' };
      return answerSoon(onPush({ ...ev, via: 'webhook' }));
    }
    if (provider === 'gitlab') {
      if (!verifyGitlab(secret, headers['x-gitlab-token'])) throw err('The secret token does not match. Use the secret shown in Flawtrace > CI/CD > Checks on push.', 401);
      const kind = String(headers['x-gitlab-event'] || '');
      if (kind && kind !== 'Push Hook') return { ignored: `event "${kind}" (only Push Hook is used)` };
      let p; try { p = JSON.parse(raw.toString('utf8')); } catch (_) { throw err('The body is not JSON.'); }
      const ev = fromGitlab(p);
      if (!ev) return { ignored: 'not a branch push (a tag?)' };
      return answerSoon(onPush({ ...ev, via: 'webhook' }));
    }
    throw err('Unknown provider', 404);
  }

  /** A push sent by the pipeline file (CI token). b: { provider, repo, branch, before, after, commits, diff, compareUrl, webUrl, projectId, pusher } */
  async function fromPipeline(b) {
    if (!b || typeof b !== 'object') throw err('Send the push as JSON.');
    const ev = {
      provider: b.provider === 'gitlab' ? 'gitlab' : 'github', repo: clip(b.repo, 200), branch: clip(b.branch, 200), before: /^[0-9a-f]{40}$/.test(b.before || '') ? b.before : '',
      after: String(b.after || ''), commits: (Array.isArray(b.commits) ? b.commits : []).slice(-50).map((c) => ({ id: clip(c && c.id, 40), message: clip(c && c.message, 2000), author: clip(c && c.author, 80) })),
      diff: typeof b.diff === 'string' ? b.diff : '', compareUrl: /^https:\/\//.test(b.compareUrl || '') ? clip(b.compareUrl, 400) : '', webUrl: /^https:\/\//.test(b.webUrl || '') ? clip(b.webUrl, 300) : '',
      urls: [b.webUrl].filter(Boolean), projectId: b.projectId || null, pusher: clip(b.pusher, 80), forced: !!b.forced, via: 'pipeline',
    };
    if (!ev.repo || !/^[A-Za-z0-9._\/-]+$/.test(ev.branch)) throw err('"repo" and "branch" are required.');
    return onPush(ev);
  }

  /**
   * A rule with a time runs every day by itself, on the newest commit of its branch (UTC). A day the app was off at that
   * time is made up for once, when it runs again.
   */
  function daily() {
    const day = new Date(now()).toISOString().slice(0, 10), time = new Date(now()).toISOString().slice(11, 16);
    for (const r of cfg().rules) {
      if (!r.daily || r.enabled === false || r.lastDaily === day || time < r.daily) continue;
      if (events.some((e) => e.ruleId === r.id && ['running', 'queued'].includes(e.status))) continue; // it starts when that one is done
      const all = cfg(), mine = all.rules.find((x) => x.id === r.id);
      mine.lastDaily = day; writeJson(cfgFile, all);
      const branch = String(r.branches || '').split(/[\n,]/).map((s) => s.trim()).find((s) => s && !/[*?!]/.test(s)) || '';
      runNow(r.id, branch).catch((x) => {
        events.unshift({ id: crypto.randomBytes(6).toString('hex'), at: now(), finishedAt: now(), via: 'daily', provider: r.provider || 'any', repo: r.repo || r.sourceRepo || '', branch, before: '', after: '', commits: [], urls: [], webUrl: '', compareUrl: '', pusher: 'daily run', ruleId: r.id, ruleName: r.name, status: 'failed', skipped: [], note: 'The daily run did not start: ' + clip(x && x.message, 200) });
        saveEvents();
      });
    }
  }
  /** The sign-in of the rule that started a Full test: kept sealed, so the test can go on after a restart of the app. */
  function loginForCase(caseId) {
    const e = events.find((x) => x.caseId === caseId), r = e && cfg().rules.find((x) => x.id === e.ruleId);
    if (!r) return null;
    const l = require('./ui-users').parse(loginOf(r));
    return l.error ? null : l.credentials;
  }

  /** "Run now" from the app: the newest commit of a branch of the connected repository, as if it had just been pushed. */
  async function runNow(ruleId, branch) {
    const rule = cfg().rules.find((r) => r.id === ruleId);
    if (!rule) throw err('No such rule', 404);
    const list = sources.repoList() || [];
    const src = rule.sourceRepo ? list.find((r) => r.name === rule.sourceRepo) : (rule.repo ? list.find((r) => repoKey(r.url) === rule.repo) : list[0]);
    if (!src || !src.ready) throw err('Connect the repository in Sources first (and let it clone), or pick it in the rule.', 409);
    if (!src.local) await git(['-C', src.path, 'fetch', '--prune', 'origin']);
    // Without a branch: the one a connected folder has checked out, else the default one of the server.
    const now1 = src.local ? await git(['-C', src.path, 'symbolic-ref', '--quiet', '--short', 'HEAD']) : await git(['-C', src.path, 'rev-parse', '--abbrev-ref', 'origin/HEAD']);
    const br = String(branch || '').trim() || (now1.code === 0 && now1.out.trim().replace(/^origin\//, '')) || 'main';
    if (!/^[A-Za-z0-9._\/-]+$/.test(br)) throw err('That branch name is not valid.');
    const ref = src.local ? br : 'origin/' + br;
    const after = (await git(['-C', src.path, 'rev-parse', ref])).out.trim();
    if (!/^[0-9a-f]{40}$/.test(after)) throw err(`No branch "${br}" in "${src.name}".`, 404);
    const before = (await git(['-C', src.path, 'rev-parse', after + '^1'])).out.trim();
    const repo = repoKey(src.url) || rule.repo || src.name;
    const msg = (await git(['-C', src.path, 'log', '-1', '--format=%an%x1f%B', after])).out.split('\x1f');
    const prov = rule.provider === 'gitlab' ? 'gitlab' : rule.provider === 'github' ? 'github' : (/gitlab/i.test(src.url) ? 'gitlab' : 'github');
    const ev = { provider: prov, repo, branch: br, before, after, commits: [{ id: after, author: msg[0] || '', message: (msg[1] || '').trim() }], urls: [src.url], via: 'app' };
    if (!matches({ ...rule, enabled: true }, ev)) throw err(`Branch "${br}" of ${repo} does not match this rule (repository/branches).`, 409);
    // Only this rule: the others are not started by a test.
    const e = { id: crypto.randomBytes(6).toString('hex'), at: now(), via: 'app', provider: prov, repo, branch: br, before, after, commits: ev.commits, urls: ev.urls, webUrl: '', compareUrl: '', pusher: 'run from Flawtrace', ruleId: rule.id, ruleName: rule.name, status: 'queued', skipped: [] };
    events.unshift(e); saveEvents();
    await start(e, rule, '');
    return publicEvent(e);
  }

  function removeEvent(id) { const n = events.length; events = events.filter((e) => e.id !== id || e.status === 'running'); if (events.length === n) throw err('No such push, or it is still running.', 404); saveEvents(); return { ok: true }; }

  /**
   * The AI tests the pipeline of a repository repeats: those of every enabled rule for that repository (provider and
   * repository must match; branches do not, since the job runs on the default branch and on a schedule). With the
   * MCP access token opened, for the server only, never for the pipeline.
   */
  function aiTestsFor({ provider, repo }) {
    const key = repoKey(repo || '');
    if (!key) return [];
    const out = [];
    for (const r of cfg().rules) {
      if (r.enabled === false || (r.provider && r.provider !== 'any' && provider && r.provider !== provider) || (r.repo && r.repo !== key)) continue;
      for (const t of r.aiTests || []) if (!out.some((x) => x.kind === t.kind && x.target === t.target)) out.push({ kind: t.kind, target: t.target, token: t.token ? secrets.open(t.token) : '', rule: r.name });
    }
    return out;
  }
  return { acceptReference, aiTestsFor, view, saveRule, removeRule, regenerateSecret, webhook, fromPipeline, onPush, runNow, loginForCase, testNotify, tick, startTimer, stopTimer, removeEvent, events: () => events.map(publicEvent) };
}

module.exports = { create, repoKey, branchMatches, ticketKeys, fromGithub, fromGitlab, verifyGithub, verifyGitlab, taskFor, changedFiles, areasOfTestFile, impactedApiFiles, serviceWords, chatBody };
