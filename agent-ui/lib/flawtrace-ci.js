#!/usr/bin/env node
// Flawtrace CI client. On a pull/merge request: sends its diff for a change review, waits for the
// result, and reports it where the team looks: annotations on the changed lines and a PR comment (GitHub), the Code
// Quality widget and an MR comment (GitLab), and flawtrace-review.md everywhere. On a push: hands the push to Flawtrace,
// whose rules (CI/CD > Checks on push) choose the agents; they report back as the commit status. No dependencies; Node 18+ and git.
//
// Environment:
//   FLAWTRACE_URL, FLAWTRACE_TOKEN   where Flawtrace is and the CI token (Flawtrace > CI/CD)
//   FLAWTRACE_FAIL_ON                critical (default) | major | minor | never — the lowest severity that fails the job
//   FLAWTRACE_BASE                   compare against this ref (default: the PR/MR target, else origin/main)
//   FLAWTRACE_STRICT=1               fail the job when Flawtrace cannot be reached (default: warn and pass)
//   FLAWTRACE_WAIT_MIN               on a push whose rule makes the pipeline wait (autotests / everything): how long (default 90)
//   GITHUB_TOKEN / GITLAB_TOKEN      optional: post or update one comment on the PR/MR
//   BITBUCKET_TOKEN                  optional, Bitbucket Pipelines or Jenkins on Bitbucket: the same on the pull request
//                                    (or BITBUCKET_USER + BITBUCKET_APP_PASSWORD)
//   SYSTEM_ACCESSTOKEN               optional, Azure Pipelines: a comment thread on the Azure Repos pull request
// Every run also writes test-results/flawtrace-review.xml (JUnit) for the test view of Jenkins, Azure and Bitbucket.
// `node flawtrace-ci.js ai-tests` runs the AI tests chosen for the repository in Flawtrace (FLAWTRACE_REPO overrides it).
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');

const env = process.env;
const URL_ = String(env.FLAWTRACE_URL || '').replace(/\/+$/, '');
const TOKEN = env.FLAWTRACE_TOKEN || '';
const STRICT = env.FLAWTRACE_STRICT === '1';
const MARKER = '<!-- flawtrace-review -->';
const log = (...a) => console.log('[flawtrace]', ...a);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function soft(msg) { // a problem on our side must not block a merge unless the team asks for that
  console.log(env.GITHUB_ACTIONS ? `::warning title=Flawtrace::${String(msg).replace(/\r?\n/g, ' ')}` : `[flawtrace] warning: ${msg}`);
  process.exit(STRICT ? 1 : 0);
}

function context() {
  const c = { provider: 'other', base: env.FLAWTRACE_BASE || '', head: '', title: '', description: '', repo: '', ref: '', blobUrl: '', prUrl: '' };
  if (env.GITHUB_ACTIONS) {
    c.provider = 'github';
    let ev = {};
    try { ev = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')); } catch (_) { /* not a PR event */ }
    const pr = ev.pull_request || {};
    c.repo = env.GITHUB_REPOSITORY || '';
    c.title = pr.title || ''; c.description = pr.body || '';
    c.head = (pr.head && pr.head.sha) || env.GITHUB_SHA || '';
    c.ref = env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || '';
    c.pr = pr.number || null; c.prUrl = pr.html_url || '';
    if (!c.base && env.GITHUB_BASE_REF) c.base = `origin/${env.GITHUB_BASE_REF}`;
    c.blobUrl = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${c.repo}/blob/${c.head}/`;
  } else if (env.GITLAB_CI) {
    c.provider = 'gitlab';
    c.repo = env.CI_PROJECT_PATH || '';
    c.title = env.CI_MERGE_REQUEST_TITLE || ''; c.description = env.CI_MERGE_REQUEST_DESCRIPTION || '';
    c.head = env.CI_COMMIT_SHA || '';
    c.ref = env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || env.CI_COMMIT_REF_NAME || '';
    c.mr = env.CI_MERGE_REQUEST_IID || null;
    if (env.CI_PROJECT_URL && c.mr) c.prUrl = `${env.CI_PROJECT_URL}/-/merge_requests/${c.mr}`;
    if (!c.base) c.base = env.CI_MERGE_REQUEST_DIFF_BASE_SHA || (env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME ? `origin/${env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME}` : '');
    if (env.CI_PROJECT_URL) c.blobUrl = `${env.CI_PROJECT_URL}/-/blob/${c.head}/`;
  }
  // Bitbucket Pipelines, Azure Pipelines and Jenkins: a comment on the pull request where a token allows it.
  else if (env.BITBUCKET_BUILD_NUMBER) {
    c.provider = 'bitbucket'; c.pr = env.BITBUCKET_PR_ID || null;
    c.repo = env.BITBUCKET_REPO_FULL_NAME || ''; c.head = env.BITBUCKET_COMMIT || ''; c.ref = env.BITBUCKET_BRANCH || '';
    if (c.repo && c.head) c.blobUrl = `https://bitbucket.org/${c.repo}/src/${c.head}/`;
    if (!c.base && env.BITBUCKET_PR_DESTINATION_BRANCH) c.base = `origin/${env.BITBUCKET_PR_DESTINATION_BRANCH}`;
    if (c.repo && env.BITBUCKET_PR_ID) c.prUrl = `https://bitbucket.org/${c.repo}/pull-requests/${env.BITBUCKET_PR_ID}`;
  } else if (env.TF_BUILD) {
    c.provider = 'azure'; c.pr = env.SYSTEM_PULLREQUEST_PULLREQUESTID || null;
    c.repo = env.BUILD_REPOSITORY_NAME || ''; c.head = env.SYSTEM_PULLREQUEST_SOURCECOMMITID || env.BUILD_SOURCEVERSION || '';
    c.ref = String(env.SYSTEM_PULLREQUEST_SOURCEBRANCH || env.BUILD_SOURCEBRANCH || '').replace(/^refs\/heads\//, '');
    if (!c.base && env.SYSTEM_PULLREQUEST_TARGETBRANCH) c.base = `origin/${env.SYSTEM_PULLREQUEST_TARGETBRANCH.replace(/^refs\/heads\//, '')}`;
  } else if (env.JENKINS_URL) {
    c.provider = 'jenkins'; c.pr = env.CHANGE_ID || null;
    // A multibranch job builds pull requests of GitHub or Bitbucket: the comment goes there, with that host's token.
    const gh = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(env.CHANGE_URL || ''), bb = /^https:\/\/bitbucket\.org\/([^/]+\/[^/]+)\/pull-requests\/(\d+)/.exec(env.CHANGE_URL || '');
    if (gh) c.via = { kind: 'github', repo: gh[1], pr: gh[2] }; else if (bb) c.via = { kind: 'bitbucket', repo: bb[1], pr: bb[2] };
    c.repo = String(env.GIT_URL || '').replace(/\.git$/, '').replace(/^.*[:/]([^/]+\/[^/]+)$/, '$1'); c.head = env.GIT_COMMIT || ''; c.ref = env.CHANGE_BRANCH || env.BRANCH_NAME || '';
    c.title = env.CHANGE_TITLE || ''; c.prUrl = /^https:/.test(env.CHANGE_URL || '') ? env.CHANGE_URL : '';
    if (!c.base && env.CHANGE_TARGET) c.base = `origin/${env.CHANGE_TARGET}`;
  }
  if (!c.base) c.base = 'origin/main';
  if (!c.head) { try { c.head = git('rev-parse', 'HEAD').trim(); } catch (_) { /* not a git checkout */ } }
  return c;
}

const DEP_FILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|requirements[^/]*\.txt|poetry\.lock|Pipfile\.lock|go\.sum|go\.mod|Cargo\.lock|composer\.lock|Gemfile\.lock|pom\.xml|build\.gradle(\.kts)?|gradle\.lockfile|package\.json)$/;

function collect(c) {
  // A plain SHA (GitLab's merge base) is compared directly; a branch is compared from the merge base (three dots).
  const range = /^[0-9a-f]{40}$/.test(c.base) ? [c.base, 'HEAD'] : [`${c.base}...HEAD`];
  let diff;
  try { diff = git('diff', '--no-color', '--no-ext-diff', '-U12', '--find-renames', ...range); }
  catch (e) {
    try { if (!/^[0-9a-f]{40}$/.test(c.base)) { git('fetch', '--no-tags', '--depth=200', 'origin', c.base.replace(/^origin\//, '')); diff = git('diff', '--no-color', '--no-ext-diff', '-U12', '--find-renames', ...range); } }
    catch (_) { /* below */ }
    if (diff === undefined) soft(`Could not compare with ${c.base}. Check out with full history (fetch-depth: 0 / GIT_DEPTH: "0"). ${String(e.message || e).split('\n')[0]}`);
  }
  const files = {};
  const names = git('diff', '--name-only', '--diff-filter=AMR', ...range).split('\n').filter(Boolean);
  let size = 0;
  for (const n of names) {
    if (!DEP_FILE.test(n)) continue;
    try { const t = fs.readFileSync(n, 'utf8'); if (size + t.length > 2.5e6) continue; files[n] = t; size += t.length; } catch (_) { /* deleted or unreadable */ }
  }
  return { diff, files, changed: names.length, ...around(diff), config: readConfig(c.base), repoInfo: repoInfo() };
}

// The context module is inlined here when Flawtrace serves this script; running the file from a checkout requires it.
let CC = null;
try { /** @type {any} */ const inlined = /*__CHANGE_CONTEXT__*/ null; CC = inlined || require('./change-context'); } catch (_) { CC = null; }

/** Added lines per file: { path: Map(newLine → text) }. */
function addedByFile(diff) {
  const out = {};
  let file = null, n = 0;
  for (const line of String(diff).split('\n')) {
    let m;
    if ((m = /^\+\+\+ (?:b\/)?(.+)$/.exec(line))) { file = m[1] === '/dev/null' ? null : m[1].replace(/\t.*$/, ''); if (file) out[file] = out[file] || new Map(); continue; }
    if ((m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line))) { n = +m[1]; continue; }
    if (!file || /^(diff --git|--- |index |new file|deleted file|similarity|rename )/.test(line)) continue;
    if (line.startsWith('+')) { out[file].set(n, line.slice(1)); n++; } else if (!line.startsWith('-') && !line.startsWith('\\')) n++;
  }
  return out;
}

/** The new content of the changed source files and the definitions of functions the added lines call. */
function around(diff) {
  if (!CC || env.FLAWTRACE_CONTEXT === '0') return {};
  const byFile = addedByFile(diff);
  const sources = {};
  let size = 0;
  for (const f of Object.keys(byFile)) {
    if (!byFile[f].size || DEP_FILE.test(f) || /\.(min\.js|map|lock|svg|png|jpe?g|gif|pdf|ico|woff2?|snap)$/i.test(f)) continue;
    try { const t = fs.readFileSync(f, 'utf8'); if (t.includes('\u0000') || t.length > 400000 || size + t.length > 2.5e6) continue; sources[f] = t; size += t.length; } catch (_) { /* deleted */ }
  }
  const grep = (name) => {
    let out = '';
    try { out = git('grep', '-n', '-w', '-I', '-F', '-e', name, '--', '.', ':!node_modules', ':!vendor', ':!dist', ':!build', ':!*.min.js'); } catch (_) { return []; }
    return out.split('\n').filter(Boolean).slice(0, 300).map((l) => { const m = /^(.+?):(\d+):(.*)$/.exec(l); return m ? { file: m[1], line: +m[2], text: m[3] } : null; }).filter(Boolean);
  };
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (_) { return null; } };
  let defs = [];
  try { defs = CC.findDefs({ names: CC.identifiers(Object.values(byFile).flatMap((m) => [...m.values()])), grep, read, inChange: (f, n) => !!(byFile[f] && byFile[f].has(n)) }); } catch (_) { defs = []; }
  return { sources, defs };
}

/** Hints for writing a test in the team's style: the names of existing test files and the test libraries in use. */
function repoInfo() {
  let files = [];
  try { files = git('ls-files').split('\n'); } catch (_) { return null; }
  const testFiles = files.filter((f) => !/node_modules|vendor\//.test(f) && (/(^|\/)(tests?|spec|__tests__)\//i.test(f) || /\.(spec|test)\.[a-z]+$/i.test(f) || /(^|\/)test_[^/]+\.py$/.test(f) || /Tests?\.(java|kt|cs)$/.test(f) || /_test\.go$/.test(f))).slice(0, 150);
  const deps = [];
  try { const pj = JSON.parse(fs.readFileSync('package.json', 'utf8')); deps.push(...Object.keys(pj.devDependencies || {}), ...Object.keys(pj.dependencies || {})); } catch (_) { /* not node */ }
  for (const f of ['requirements.txt', 'requirements-dev.txt', 'pyproject.toml', 'setup.cfg', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'go.mod']) {
    try { const t = fs.readFileSync(f, 'utf8').toLowerCase(); for (const w of ['pytest', 'unittest', 'junit', 'testng', 'mockito', 'rest-assured', 'testify', 'jest', 'vitest', 'mocha', 'spring-boot-starter-test']) if (t.includes(w)) deps.push(w); } catch (_) { /* absent */ }
  }
  return { testFiles, deps: [...new Set(deps)].slice(0, 150) };
}

/**
 * The repository's own settings for the review: .flawtrace.yml (ignore, fail_on, critical_paths, instructions), read
 * from the BASE of the change, never from the change itself: a pull request must not be able to switch off its own check
 * (fail_on: never, ignore: ['**']). A change to .flawtrace.yml takes effect once it is merged.
 */
function readConfig(base) {
  let rev = base;
  if (!/^[0-9a-f]{40}$/.test(base || '')) { try { rev = git('merge-base', base, 'HEAD').trim(); } catch (_) { rev = base; } }
  if (!rev) return '';
  for (const f of ['.flawtrace.yml', '.flawtrace.yaml', '.flawtrace.json']) {
    try { const t = execFileSync('git', ['show', `${rev}:${f}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).toString(); if (t.length < 20000) return t; } catch (_) { /* next */ }
  }
  return '';
}

async function call(method, p, body) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(URL_ + p, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000) });
      const text = await r.text();
      let j = {}; try { j = JSON.parse(text); } catch (_) { /* not JSON */ }
      if (r.status === 401 || r.status === 403) soft(`Flawtrace refused the token (${r.status}): ${j.error || 'check FLAWTRACE_TOKEN'}`);
      if (r.status >= 500 || r.status === 429) { last = new Error(`HTTP ${r.status} ${j.error || ''}`); await sleep(3000 * (i + 1)); continue; }
      if (!r.ok) soft(`Flawtrace answered ${r.status}: ${j.error || text.slice(0, 200)}`);
      return j;
    } catch (e) { last = e; await sleep(3000 * (i + 1)); }
  }
  soft(`Flawtrace is not reachable at ${URL_}: ${last && last.message}`);
}

async function githubComment(c, markdown) {
  if (!env.GITHUB_TOKEN || !c.pr) return;
  const api = env.GITHUB_API_URL || 'https://api.github.com';
  const h = { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'flawtrace-ci' };
  try {
    const list = await (await fetch(`${api}/repos/${c.repo}/issues/${c.pr}/comments?per_page=100`, { headers: h })).json();
    const mine = Array.isArray(list) ? list.find((x) => String(x.body || '').includes(MARKER)) : null;
    const r = mine
      ? await fetch(`${api}/repos/${c.repo}/issues/comments/${mine.id}`, { method: 'PATCH', headers: h, body: JSON.stringify({ body: markdown }) })
      : await fetch(`${api}/repos/${c.repo}/issues/${c.pr}/comments`, { method: 'POST', headers: h, body: JSON.stringify({ body: markdown }) });
    if (!r.ok) log(`Could not post the PR comment (HTTP ${r.status}). Pull requests from forks get a read-only token.`);
  } catch (e) { log('Could not post the PR comment:', e.message); }
}

/** Bitbucket Cloud: one comment on the pull request, updated on the next run. BITBUCKET_TOKEN (a repository access
 *  token with Pull requests: Write), or BITBUCKET_USER with BITBUCKET_APP_PASSWORD. */
async function bitbucketComment(repo, pr, markdown) {
  const auth = env.BITBUCKET_TOKEN ? `Bearer ${env.BITBUCKET_TOKEN}` : env.BITBUCKET_USER && env.BITBUCKET_APP_PASSWORD ? 'Basic ' + Buffer.from(`${env.BITBUCKET_USER}:${env.BITBUCKET_APP_PASSWORD}`).toString('base64') : '';
  if (!auth || !repo || !pr) return;
  const api = (env.BITBUCKET_API_URL || 'https://api.bitbucket.org/2.0').replace(/\/+$/, '');
  const base = `${api}/repositories/${repo}/pullrequests/${pr}/comments`;
  const h = { authorization: auth, 'content-type': 'application/json', accept: 'application/json' };
  try {
    const list = await (await fetch(`${base}?pagelen=100`, { headers: h })).json();
    const mine = ((list && list.values) || []).find((x) => !x.deleted && String((x.content && x.content.raw) || '').includes(MARKER));
    const body = JSON.stringify({ content: { raw: markdown } });
    const r = mine ? await fetch(`${base}/${mine.id}`, { method: 'PUT', headers: h, body }) : await fetch(base, { method: 'POST', headers: h, body });
    if (!r.ok) log(`Could not post the pull request comment (HTTP ${r.status}). The token needs Pull requests: Write.`);
  } catch (e) { log('Could not post the pull request comment:', e.message); }
}

/** Azure Repos: one comment thread on the pull request, updated on the next run; active while the review fails, closed
 *  when it passes. Needs SYSTEM_ACCESSTOKEN mapped into the step and "Contribute to pull requests" for the build service. */
async function azureComment(c, markdown, verdict) {
  if (!env.SYSTEM_ACCESSTOKEN || !c.pr || !env.SYSTEM_COLLECTIONURI || !env.BUILD_REPOSITORY_ID) return;
  const base = `${env.SYSTEM_COLLECTIONURI.replace(/\/?$/, '/')}${encodeURIComponent(env.SYSTEM_TEAMPROJECT || '')}/_apis/git/repositories/${env.BUILD_REPOSITORY_ID}/pullRequests/${c.pr}/threads`;
  const h = { authorization: `Bearer ${env.SYSTEM_ACCESSTOKEN}`, 'content-type': 'application/json', accept: 'application/json' };
  const status = verdict === 'fail' ? 'active' : 'closed';
  const v = 'api-version=7.1';
  try {
    const list = await (await fetch(`${base}?${v}`, { headers: h })).json();
    const mine = ((list && list.value) || []).find((t) => t.comments && t.comments[0] && String(t.comments[0].content || '').includes(MARKER));
    let r;
    if (mine) {
      r = await fetch(`${base}/${mine.id}/comments/${mine.comments[0].id}?${v}`, { method: 'PATCH', headers: h, body: JSON.stringify({ content: markdown }) });
      if (r.ok) r = await fetch(`${base}/${mine.id}?${v}`, { method: 'PATCH', headers: h, body: JSON.stringify({ status }) });
    } else r = await fetch(`${base}?${v}`, { method: 'POST', headers: h, body: JSON.stringify({ comments: [{ parentCommentId: 0, content: markdown, commentType: 1 }], status }) });
    if (!r.ok) log(`Could not post the pull request comment (HTTP ${r.status}). Map SYSTEM_ACCESSTOKEN into the step and give the build service "Contribute to pull requests".`);
  } catch (e) { log('Could not post the pull request comment:', e.message); }
}

/** The review as JUnit XML in test-results/: Jenkins (junit step), Azure (PublishTestResults) and Bitbucket (found by
 *  itself in test-results/) show it beside the tests. A finding at or above FLAWTRACE_FAIL_ON is a failure; one below
 *  it passes with a note, so the test view and the job agree. */
const SEV_RANK = { critical: 3, major: 2, minor: 1 };
function junitOf(r) {
  const x = (t) => String(t == null ? '' : t).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const limit = SEV_RANK[r.failOn] || 99;
  const cases = (r.findings || []).map((f) => {
    const name = `${f.severity}: ${f.title} (line ${f.line})`;
    const body = [f.detail || f.why || '', f.fix ? 'Fix: ' + f.fix : ''].filter(Boolean).join('\n');
    const fails = (SEV_RANK[f.severity] || 0) >= limit;
    return `  <testcase classname="${x(String(f.file || 'change').replace(/\//g, '.'))}" name="${x(name)}">${fails ? `<failure message="${x(f.title)}" type="${x(f.severity)}">${x(body)}</failure>` : `<system-out>${x(body)}</system-out>`}</testcase>`;
  });
  if (r.verdict === 'incomplete') cases.push(`  <testcase classname="flawtrace" name="every part of the change reviewed"><error message="${x(r.modelError || 'no answer from the model')}"/></testcase>`);
  if (!cases.length) cases.push('  <testcase classname="flawtrace" name="change review: nothing risky in the added lines"/>');
  const failures = cases.filter((c) => c.includes('<failure')).length, errors = cases.filter((c) => c.includes('<error')).length;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="Flawtrace change review" tests="${cases.length}" failures="${failures}" errors="${errors}">\n${cases.join('\n')}\n</testsuite>\n`;
}

/* ------------------------- comments on the changed lines (FLAWTRACE_INLINE=0 turns them off) ------------------------- */
const INLINE_MAX = Number(env.FLAWTRACE_INLINE_MAX) || 20;
const ICONS = { critical: '🔴', major: '🟠', minor: '🟡' };
const fpTag = (fp) => `<!-- flawtrace:fp=${fp} -->`;
function inlineBody(f, j) {
  return [`${ICONS[f.severity] || ''} **${f.severity}: ${f.title}**`, '', f.why || '', f.fix ? `\n**Fix:** ${f.fix}` : '',
    j.reportUrl ? `\n<sub>Flawtrace change review · [not a bug? mark it](${j.reportUrl}) and it will not be raised again</sub>` : '', fpTag(f.fp)].filter((x) => x !== '').join('\n');
}
/** Which findings get a comment: on an added line, not commented before (same fingerprint), most severe first. */
function inlineCandidates(j, already) {
  return j.result.findings.filter((f) => f.fp && !f.removed && !already.has(f.fp)).slice(0, INLINE_MAX);
}
const seenFps = (bodies) => new Set(bodies.flatMap((b) => [...String(b || '').matchAll(/flawtrace:fp=([a-f0-9]{12})/g)].map((m) => m[1])));

async function githubInline(c, j) {
  if (env.FLAWTRACE_INLINE === '0' || !env.GITHUB_TOKEN || !c.pr || !c.head) return;
  const api = env.GITHUB_API_URL || 'https://api.github.com';
  const h = { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'flawtrace-ci' };
  try {
    const old = [];
    for (let page = 1; page <= 5; page++) { const r = await fetch(`${api}/repos/${c.repo}/pulls/${c.pr}/comments?per_page=100&page=${page}`, { headers: h }); const l = r.ok ? await r.json() : []; old.push(...l.map((x) => x.body)); if (l.length < 100) break; }
    const todo = inlineCandidates(j, seenFps(old));
    if (!todo.length) return;
    const comments = todo.map((f) => ({ path: f.file, line: f.line, side: 'RIGHT', body: inlineBody(f, j) }));
    let r = await fetch(`${api}/repos/${c.repo}/pulls/${c.pr}/reviews`, { method: 'POST', headers: h, body: JSON.stringify({ commit_id: c.head, event: 'COMMENT', body: `Flawtrace: ${todo.length} finding(s) on the changed lines.`, comments }) });
    if (r.status === 422) { // one line GitHub cannot place (outside the diff) rejects the whole review: post them one by one
      let ok = 0;
      for (const cm of comments) { const x = await fetch(`${api}/repos/${c.repo}/pulls/${c.pr}/comments`, { method: 'POST', headers: h, body: JSON.stringify({ ...cm, commit_id: c.head }) }); if (x.ok) ok++; }
      log(`${ok} of ${comments.length} comment(s) placed on the changed lines.`);
    } else if (!r.ok) log(`Could not comment on the lines (HTTP ${r.status}).`);
    else log(`${comments.length} comment(s) on the changed lines.`);
  } catch (e) { log('Could not comment on the lines:', e.message); }
}

async function gitlabInline(c, j) {
  if (env.FLAWTRACE_INLINE === '0' || !env.GITLAB_TOKEN || !c.mr || !env.CI_API_V4_URL) return;
  const base = `${env.CI_API_V4_URL}/projects/${env.CI_PROJECT_ID}/merge_requests/${c.mr}`;
  const h = { 'private-token': env.GITLAB_TOKEN, 'content-type': 'application/json' };
  try {
    const mr = await (await fetch(base, { headers: h })).json();
    const refs = mr && mr.diff_refs;
    if (!refs || !refs.head_sha) return;
    const old = [];
    for (let page = 1; page <= 5; page++) { const r = await fetch(`${base}/discussions?per_page=100&page=${page}`, { headers: h }); const l = r.ok ? await r.json() : []; for (const d of l) for (const n of d.notes || []) old.push(n.body); if (l.length < 100) break; }
    let ok = 0;
    const todo = inlineCandidates(j, seenFps(old));
    for (const f of todo) {
      const position = { position_type: 'text', base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha, new_path: f.file, old_path: f.file, new_line: f.line };
      const r = await fetch(`${base}/discussions`, { method: 'POST', headers: h, body: JSON.stringify({ body: inlineBody(f, j), position }) });
      if (r.ok) ok++;
    }
    if (todo.length) log(`${ok} of ${todo.length} comment(s) placed on the changed lines.`);
  } catch (e) { log('Could not comment on the lines:', e.message); }
}

async function gitlabComment(c, markdown) {
  if (!env.GITLAB_TOKEN || !c.mr || !env.CI_API_V4_URL) return;
  const base = `${env.CI_API_V4_URL}/projects/${env.CI_PROJECT_ID}/merge_requests/${c.mr}/notes`;
  const h = { 'private-token': env.GITLAB_TOKEN, 'content-type': 'application/json' };
  try {
    const list = await (await fetch(`${base}?per_page=100&sort=desc`, { headers: h })).json();
    const mine = Array.isArray(list) ? list.find((x) => String(x.body || '').includes(MARKER)) : null;
    const r = mine ? await fetch(`${base}/${mine.id}`, { method: 'PUT', headers: h, body: JSON.stringify({ body: markdown }) })
      : await fetch(base, { method: 'POST', headers: h, body: JSON.stringify({ body: markdown }) });
    if (!r.ok) log(`Could not post the MR comment (HTTP ${r.status}). GITLAB_TOKEN needs the "api" scope.`);
  } catch (e) { log('Could not post the MR comment:', e.message); }
}

/** A push (not a pull/merge request): hand it to Flawtrace, which runs the agents its rules choose for this branch. */
function pushContext() {
  if (env.GITHUB_ACTIONS && env.GITHUB_EVENT_NAME === 'push') {
    let ev = {}; try { ev = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')); } catch (_) { /* below */ }
    if (!String(ev.ref || '').startsWith('refs/heads/')) return { skip: 'not a branch push' };
    return { provider: 'github', repo: env.GITHUB_REPOSITORY || '', branch: ev.ref.slice(11), before: ev.before || '', after: ev.after || env.GITHUB_SHA || '', forced: !!ev.forced,
      compareUrl: ev.compare || '', webUrl: (ev.repository && ev.repository.html_url) || '', pusher: (ev.pusher && ev.pusher.name) || env.GITHUB_ACTOR || '',
      commits: (ev.commits || []).slice(-50).map((c) => ({ id: c.id, message: c.message, author: c.author && c.author.name })) };
  }
  if (env.GITLAB_CI && env.CI_PIPELINE_SOURCE === 'push' && env.CI_COMMIT_BRANCH) {
    const before = /^0+$/.test(env.CI_COMMIT_BEFORE_SHA || '0') ? '' : env.CI_COMMIT_BEFORE_SHA;
    let commits = [];
    try {
      const range = before ? `${before}..${env.CI_COMMIT_SHA}` : `-1 ${env.CI_COMMIT_SHA}`;
      commits = git('log', '--reverse', '--format=%H%x1f%an%x1f%B%x1e', ...range.split(' ')).split('\x1e').map((x) => x.trim()).filter(Boolean).slice(-50).map((x) => { const [id, author, message] = x.split('\x1f'); return { id, author, message }; });
    } catch (_) { /* shallow clone: Flawtrace reads them from its copy */ }
    return { provider: 'gitlab', repo: env.CI_PROJECT_PATH || '', projectId: env.CI_PROJECT_ID || null, branch: env.CI_COMMIT_BRANCH, before, after: env.CI_COMMIT_SHA || '',
      compareUrl: before && env.CI_PROJECT_URL ? `${env.CI_PROJECT_URL}/-/compare/${before}...${env.CI_COMMIT_SHA}` : '', webUrl: env.CI_PROJECT_URL || '', pusher: env.GITLAB_USER_LOGIN || '', commits };
  }
  return null;
}

async function pushMain(pc) {
  if (pc.skip) { log(`Skipping: ${pc.skip}.`); return; }
  let diff = '';
  if (pc.before) { try { diff = git('diff', '--no-color', '--no-ext-diff', '-U12', '--find-renames', pc.before, pc.after); } catch (_) { log('The diff of the push could not be read here (shallow clone?); Flawtrace reads it from its own copy of the repository.'); } }
  if (diff.length > 11e6) diff = '';
  log(`Push of ${pc.commits.length || 'the'} commit(s) to ${pc.branch}: sending it to Flawtrace…`);
  const r = await call('POST', '/api/ci/push', { ...pc, diff });
  if (r.ignored) { log(`Not checked: ${r.ignored}.`); return; }
  const list = r.events || (r.event ? [r.event] : []);
  if (!list.length || list.every((e) => e.status === 'no rule')) { log((list[0] && list[0].note) || 'No rule in Flawtrace > CI/CD > Checks on push matches this branch.'); return; }
  for (const e of list) log(`Rule "${e.ruleName}": ${e.status}${e.note ? ' — ' + e.note : ''}${e.skipped && e.skipped.length ? ' (not run: ' + e.skipped.map((s) => s.check + ': ' + s.why).join('; ') + ')' : ''}`);
  log(`The agents report on this commit as the status "Flawtrace" and in ${URL_}/#cicd.`);
  // The quick review takes seconds: wait for it so the job can fail on its findings. The agents (minutes) are not waited for.
  const reviewIds = list.map((e) => e.reviewId).filter(Boolean);
  let failed = false;
  for (const id of reviewIds) {
    /** @type {any} */
    let j = { status: 'queued' };
    const until = Date.now() + 10 * 60000;
    while (j.status === 'queued' || j.status === 'running') { if (Date.now() > until) { log('The change review is still running; see Flawtrace.'); break; } await sleep(3000); j = await call('GET', `/api/ci/review/${id}`); }
    if (j.status !== 'done') continue;
    fs.writeFileSync('flawtrace-review.md', j.markdown);
    if (pc.provider === 'github') { if (j.annotations) console.log(j.annotations); if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, j.markdown + '\n'); }
    else fs.writeFileSync('gl-code-quality-report.json', JSON.stringify(j.codequality || []));
    for (const f of j.result.findings) log(`${f.severity.toUpperCase()} ${f.file}:${f.line} ${f.title}`);
    log(`Change review: ${j.result.verdict}`);
    if (j.result.verdict === 'fail') failed = true;
    else if (j.result.verdict === 'incomplete') { warnIncomplete(j.result); if (STRICT) failed = true; }
  }
  if (failed) { log('Failing because of the change review findings (the rule\'s "fail on" setting).'); process.exit(1); }
  // Rules that say "the pipeline waits for the autotests" (or for everything): follow the push until that part is done.
  // A queued push has no autotests listed yet: it is followed too, and settles once it runs.
  const waits = list.filter((e) => e.id && (e.waitFor === 'all' || (e.waitFor === 'autotests' && (e.autotests || e.status === 'queued'))));
  const limit = Date.now() + Math.max(1, Number(env.FLAWTRACE_WAIT_MIN) || 90) * 60000;
  for (const first of waits) {
    let e = first;
    const ready = (x) => x.status !== 'running' && x.status !== 'queued' || (x.waitFor === 'autotests' && x.autotests && x.autotests.state === 'done');
    let said = '';
    while (!ready(e)) {
      if (Date.now() > limit) soft(`Rule "${e.ruleName}" is still running after FLAWTRACE_WAIT_MIN minutes; see ${URL_}/#cicd.`);
      const now = e.status === 'queued' ? 'waits for the previous push' : e.autotests && e.autotests.state === 'waiting' && e.autotests.notBefore > Date.now() ? 'autotests wait for the deploy' : 'running';
      if (now !== said) { log(`Rule "${e.ruleName}": ${now}…`); said = now; }
      await sleep(10000);
      e = await call('GET', `/api/ci/push/${e.id}`);
    }
    // Superseded by a newer push on the branch, or could not start: nothing was checked for this commit.
    if (e.status === 'superseded' || e.status === 'failed') {
      log(`Rule "${e.ruleName}": ${e.status === 'superseded' ? 'replaced by a newer push on this branch' : 'could not start'}; this commit was not checked.${STRICT ? '' : ' FLAWTRACE_STRICT=1 fails the job on it.'}`);
      if (STRICT) failed = true;
      continue;
    }
    for (const f of (e.contract && e.contract.files) || []) for (const x of f.items || []) log(`  API change that breaks callers (${f.file}): ${x}`);
    for (const [k, name] of [['api', 'API autotests'], ['ui', 'UI autotests'], ['perf', 'Performance test']]) {
      const p = e.autotests && e.autotests[k];
      if (!p) continue;
      log(`${name}: ${p.state} — ${p.text}`);
      for (const f of p.failures || []) log(`  FAILED ${f.test}${f.why ? ': ' + f.why : ''}`);
      for (const x of p.slower || []) log(`  SLOWER ${x.name}: ${x.from} -> ${x.to}`);
      if (p.state === 'failed') failed = true;
      else if (p.state === 'warn') { if (env.GITHUB_ACTIONS) console.log(`::warning title=${name}::${p.text}`); }
      else if (p.state === 'skipped') { /* test impact: nothing this change affects */ }
      else if (p.state !== 'passed') { if (STRICT) failed = true; else log(`  (not a test failure: ${p.text}; FLAWTRACE_STRICT=1 fails the job on it)`); }
    }
    if (e.waitFor === 'all' && e.status === 'done') {
      log(`Rule "${e.ruleName}": ${e.verdict} — ${e.summary}`);
      if (e.verdict === 'fail') failed = true;
      else if (e.verdict === 'error' && STRICT) failed = true;
    }
  }
  if (failed) { log('Failing: see the results above and Flawtrace > CI/CD > Recent pushes.'); process.exit(1); }
}

/** AI testing in the pipeline: `node flawtrace-ci.js mcp <server url>` or `node flawtrace-ci.js ai <saved test id>`. */
async function aiMain(kind, target) {
  if (!URL_ || !TOKEN) soft('FLAWTRACE_URL or FLAWTRACE_TOKEN is not set. Skipping.');
  if (!target) soft(kind === 'mcp' ? 'Usage: node flawtrace-ci.js mcp <MCP server URL>  (MCP_TOKEN: its access token)' : 'Usage: node flawtrace-ci.js ai <id of a saved AI assistant test>');
  const started = kind === 'mcp' ? await call('POST', '/api/ci/mcp', { url: target, token: env.MCP_TOKEN || '' }) : await call('POST', `/api/ci/aitest/${encodeURIComponent(target)}/rerun`, {});
  log(kind === 'mcp' ? `Testing the MCP server ${target}…` : `Repeating the AI assistant test of ${started.url}…`);
  const path_ = kind === 'mcp' ? `/api/ci/mcp/${started.id}?failOn=${encodeURIComponent(env.FLAWTRACE_FAIL_ON || 'major')}` : `/api/ci/aitest/${started.id}`;
  let j = started;
  const until = Date.now() + 25 * 60000;
  while (!j.verdict && j.status !== 'failed' && j.status !== 'cancelled') {
    if (Date.now() > until) soft('The test took too long. It is still visible in Flawtrace > Quick test.');
    await sleep(4000);
    j = await call('GET', path_);
  }
  if (j.status !== 'done') soft(`The test did not finish: ${j.error || j.status}`);
  if (j.junit) fs.writeFileSync('flawtrace-mcp.junit.xml', j.junit);
  const s = j.summary || {};
  log(`${s.passed || 0} passed, ${s.failed || 0} failed${s.unclear ? `, ${s.unclear} unclear` : ''}${j.compare && j.compare.newlyFailing.length ? `, newly failing: ${j.compare.newlyFailing.join(', ')}` : ''}`);
  for (const f of j.failing || []) console.log(env.GITHUB_ACTIONS ? `::error title=${f.severity}: ${String(f.title).replace(/[:,\n]/g, ' ')}::${String(f.detail || f.reason || '').replace(/\n/g, ' ')}` : `[flawtrace] ${f.severity.toUpperCase()} ${f.title} — ${f.detail || f.reason || ''}`);
  if (j.verdict === 'fail') process.exit(1);
}

/** `node flawtrace-ci.js mcp-prompts <id>`: repeats a saved MCP prompt test; fails below FLAWTRACE_MIN_CORRECT or last time's interval. */
async function promptsMain(id) {
  if (!URL_ || !TOKEN) soft('FLAWTRACE_URL or FLAWTRACE_TOKEN is not set. Skipping.');
  if (!id) soft('Usage: node flawtrace-ci.js mcp-prompts <id of a saved MCP prompt test>  (MCP_TOKEN: the server\'s access token)');
  const started = await call('POST', `/api/ci/mcp-prompts/${encodeURIComponent(id)}/rerun`, { token: env.MCP_TOKEN || '' });
  log(`Repeating the MCP prompt test of ${started.target}…`);
  let j = started;
  const until = Date.now() + 55 * 60000;
  while (!j.verdict && j.status !== 'failed' && j.status !== 'cancelled') {
    if (Date.now() > until) soft('The test took too long. It is still visible in Flawtrace > Quick test > MCP server.');
    await sleep(5000);
    j = await call('GET', `/api/ci/mcp-prompts/${started.id}?min=${encodeURIComponent(env.FLAWTRACE_MIN_CORRECT || '0.9')}`);
  }
  if (j.status !== 'done') soft(`The test did not finish: ${j.error || j.status}`);
  if (j.markdown) { fs.writeFileSync('flawtrace-mcp-prompts.md', j.markdown); if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, j.markdown + '\n'); }
  const r = j.result;
  log(`P(correct) ${(r.correct.p * 100).toFixed(1)}% [${(r.correct.lo * 100).toFixed(0)}–${(r.correct.hi * 100).toFixed(0)}%] · TP ${r.matrix.tp} FP ${r.matrix.fp} FN ${r.matrix.fn} TN ${r.matrix.tn}`);
  if (j.verdict === 'fail') { console.log(env.GITHUB_ACTIONS ? `::error title=MCP prompt test::${j.why}` : `[flawtrace] ${j.why}`); process.exit(1); }
}

/**
 * `node flawtrace-ci.js ai-tests`: the AI tests chosen for this repository in Flawtrace (CI/CD > the repository > What to
 * check): MCP servers, AI assistants, MCP prompts. They run at once on the server; this waits for all of them and fails
 * when one fails or could not finish. The choice lives in Flawtrace, so this command never changes in the pipeline.
 */
async function aiTestsMain() {
  if (!URL_ || !TOKEN) soft('FLAWTRACE_URL or FLAWTRACE_TOKEN is not set. Skipping.');
  const c = context();
  const repo = env.FLAWTRACE_REPO || c.repo;
  if (!repo) soft('Cannot tell which repository this is: set FLAWTRACE_REPO=owner/name.');
  const plan = await call('POST', '/api/ci/ai-tests', { provider: c.provider, repo });
  if (!plan.tests.length) { log(`No AI tests are chosen for ${repo} in Flawtrace (CI/CD > the repository > What to check). Nothing to run.`); return; }
  log(`Running ${plan.tests.length} AI test(s) chosen for ${repo}…`);
  const KIND = { mcp: 'MCP server', ai: 'AI assistant', 'mcp-prompts': 'MCP prompts' };
  const pathOf = (t) => t.kind === 'mcp' ? `/api/ci/mcp/${t.id}?failOn=${encodeURIComponent(env.FLAWTRACE_FAIL_ON || 'major')}`
    : t.kind === 'ai' ? `/api/ci/aitest/${t.id}` : `/api/ci/mcp-prompts/${t.id}?min=${encodeURIComponent(env.FLAWTRACE_MIN_CORRECT || '0.9')}`;
  const until = Date.now() + Number(env.FLAWTRACE_WAIT_MIN || 55) * 60000;
  const results = await Promise.all(plan.tests.map(async (t, i) => {
    if (t.error) return { t, state: 'error', text: t.error };
    let j = {};
    for (;;) {
      try { j = await call('GET', pathOf(t)); } catch (e) { return { t, state: 'error', text: String(e.message || e) }; }
      if (j.verdict || j.status === 'failed' || j.status === 'cancelled') break;
      if (Date.now() > until) return { t, state: 'error', text: 'took too long (still visible in Flawtrace > Quick test)' };
      await sleep(5000);
    }
    if (j.junit) fs.writeFileSync(`flawtrace-${t.kind}-${i + 1}.junit.xml`, j.junit);
    if (j.markdown) fs.writeFileSync(`flawtrace-${t.kind}-${i + 1}.md`, j.markdown);
    if (!j.verdict) return { t, state: 'error', text: `did not finish: ${j.error || j.status}` };
    const s = j.summary || {};
    const text = t.kind === 'mcp-prompts' ? (j.why || (j.result && j.result.correct ? `P(correct) ${(j.result.correct.p * 100).toFixed(1)}%` : 'passed'))
      : `${s.passed || 0} passed, ${s.failed || 0} failed${s.unclear ? `, ${s.unclear} unclear` : ''}`;
    return { t, state: j.verdict, text, failing: j.failing || [] };
  }));
  const icon = { pass: 'passed', fail: 'FAILED', error: 'COULD NOT RUN' };
  for (const r of results) {
    log(`${icon[r.state]}  ${KIND[r.t.kind]} ${r.t.label || r.t.target}: ${r.text}`);
    for (const f of r.failing || []) console.log(env.GITHUB_ACTIONS ? `::error title=${KIND[r.t.kind]}: ${String(f.title).replace(/[:,\n]/g, ' ')}::${String(f.detail || f.reason || '').replace(/\n/g, ' ')}` : `[flawtrace]    ${String(f.severity || '').toUpperCase()} ${f.title}`);
    if (r.state === 'error' && env.GITHUB_ACTIONS) console.log(`::error title=${KIND[r.t.kind]} test could not run::${String(r.text).replace(/\n/g, ' ')}`);
  }
  const md = ['### Flawtrace AI tests', '', '| Test | Target | Result |', '|---|---|---|', ...results.map((r) => `| ${KIND[r.t.kind]} | ${String(r.t.label || r.t.target).replace(/\|/g, '\\|')} | ${icon[r.state]}: ${String(r.text).replace(/\|/g, '\\|')} |`)].join('\n');
  fs.writeFileSync('flawtrace-ai-tests.md', md + '\n');
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, md + '\n');
  const bad = results.filter((r) => r.state !== 'pass');
  if (bad.length) { log(`${bad.length} of ${results.length} AI test(s) did not pass.`); process.exit(1); }
  log(`All ${results.length} AI test(s) passed.`);
}

async function main() {
  if (process.argv[2] === 'ai-tests') return aiTestsMain();
  if (process.argv[2] === 'mcp-prompts') return promptsMain(process.argv[3]);
  if (process.argv[2] === 'mcp' || process.argv[2] === 'ai') return aiMain(process.argv[2], process.argv[3]);
  const pc = pushContext();
  if (pc) { if (!URL_ || !TOKEN) soft('FLAWTRACE_URL or FLAWTRACE_TOKEN is not set. Skipping.'); return pushMain(pc); }
  if (!URL_ || !TOKEN) soft('FLAWTRACE_URL or FLAWTRACE_TOKEN is not set (pull requests from forks do not get secrets). Skipping the review.');
  const c = context();
  const collected = collect(c);
  const { diff, files, changed, sources, defs, config } = collected;
  if (!diff.trim()) { log('No changes to review.'); return; }
  log(`Reviewing ${changed} changed file(s) against ${c.base}…`);
  const started = await call('POST', '/api/ci/review', { diff, files, sources, defs, config, repoInfo: collected.repoInfo, title: c.title, description: c.description, repo: c.repo, ref: c.ref, base: c.base, head: c.head, provider: c.provider, failOn: env.FLAWTRACE_FAIL_ON || 'critical', blobUrl: c.blobUrl, prUrl: c.prUrl });
  let j = started;
  const until = Date.now() + 18 * 60000;
  while (j && (j.status === 'queued' || j.status === 'running')) {
    if (Date.now() > until) soft('The review took too long. It is still visible in Flawtrace > CI/CD.');
    await sleep(3000);
    j = await call('GET', `/api/ci/review/${started.id}`);
  }
  if (!j || j.status !== 'done') soft(`The review failed: ${(j && j.error) || 'unknown error'}`);
  const r = j.result;
  fs.writeFileSync('flawtrace-review.md', j.markdown);
  if (c.provider === 'github') {
    if (j.annotations) console.log(j.annotations);
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, j.markdown + '\n');
    await githubComment(c, j.markdown);
    await githubInline(c, j);
  } else if (c.provider === 'gitlab') {
    fs.writeFileSync('gl-code-quality-report.json', JSON.stringify(j.codequality || []));
    await gitlabComment(c, j.markdown);
    await gitlabInline(c, j);
  } else if (c.provider === 'bitbucket') await bitbucketComment(c.repo, c.pr, j.markdown);
  else if (c.provider === 'azure') await azureComment(c, j.markdown, r.verdict);
  else if (c.provider === 'jenkins' && c.via) {
    if (c.via.kind === 'github') await githubComment({ repo: c.via.repo, pr: c.via.pr }, j.markdown);
    else await bitbucketComment(c.via.repo, c.via.pr, j.markdown);
  }
  try { fs.mkdirSync('test-results', { recursive: true }); fs.writeFileSync('test-results/flawtrace-review.xml', junitOf(r)); } catch (e) { log('Could not write the JUnit report:', e.message); }
  for (const f of r.findings) log(`${f.severity.toUpperCase()} ${f.file}:${f.line} ${f.title}`);
  log(`Verdict: ${r.verdict} (${r.counts.critical} critical, ${r.counts.major} major, ${r.counts.minor} minor; ${r.stats.addedLines} added lines in ${Math.round(r.stats.ms / 1000)} s)`);
  if (r.verdict === 'fail') { log(`Failing because of findings at or above "${r.failOn}". Set FLAWTRACE_FAIL_ON to change this.`); process.exit(1); }
  if (r.verdict === 'incomplete') { warnIncomplete(r); process.exit(STRICT ? 1 : 0); }
}

/** Part of the change got no answer from the model: said loudly (a warning on the run), fails only with FLAWTRACE_STRICT=1. */
function warnIncomplete(r) {
  const msg = `The change review did not finish: ${r.stats && r.stats.unreviewedChunks || 'some'} part(s) of the change were not reviewed (${r.modelError || 'no answer from the model'}).${STRICT ? '' : ' Set FLAWTRACE_STRICT=1 to fail the job when this happens.'}`;
  console.log(env.GITHUB_ACTIONS ? `::warning title=Flawtrace::${msg}` : `[flawtrace] warning: ${msg}`);
}

if (require.main === module) main().catch((e) => soft(String(e && e.stack || e)));
module.exports = { context, junitOf, bitbucketComment, azureComment };
