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

function create({ dataDir, complete, workspaceId = process.env.QA_ORG_ID || 'local', fetchImpl } = {}) {
  const dir = path.join(dataDir, 'ci');
  const revDir = path.join(dir, 'reviews');
  const tokFile = path.join(dir, 'tokens.json');
  fs.mkdirSync(revDir, { recursive: true });
  const jobs = new Map();
  const queue = [];
  // Reviews that were waiting or running when the process stopped will not finish: say so instead of "running" forever.
  try {
    for (const f of fs.readdirSync(revDir)) {
      if (!/^[a-f0-9]{12}\.json$/.test(f)) continue;
      const p = path.join(revDir, f);
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (j.status === 'queued' || j.status === 'running') { j.status = 'error'; j.error = 'Interrupted by a restart of Flawtrace. Push again to repeat the review.'; j.finished = Date.now(); fs.writeFileSync(p, JSON.stringify(j)); }
    }
  } catch (_) { /* nothing to fix */ }
  let running = 0;

  /* ------------------------------------------------ tokens ------------------------------------------------ */
  const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
  const readTokens = () => { try { const j = JSON.parse(fs.readFileSync(tokFile, 'utf8')); return Array.isArray(j) ? j : []; } catch (_) { return []; } };
  const writeTokens = (list) => { const tmp = tokFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(list, null, 1), { mode: 0o600 }); fs.renameSync(tmp, tokFile); };
  const publicToken = (t) => ({ id: t.id, name: t.name, hint: t.hint, created: t.created, lastUsed: t.lastUsed || null, uses: t.uses || 0 });

  function createToken(name) {
    const list = readTokens();
    if (list.length >= MAX_TOKENS) throw Object.assign(new Error(`At most ${MAX_TOKENS} CI tokens. Revoke one you no longer use.`), { code: 409 });
    const secret = crypto.randomBytes(24).toString('base64url');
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
  const save = (j) => { try { fs.writeFileSync(file(j.id), JSON.stringify(j)); } catch (_) { /* in memory still */ } };
  function load(id) {
    if (!/^[a-f0-9]{12}$/.test(id)) return null;
    if (jobs.has(id)) return jobs.get(id);
    try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch (_) { return null; }
  }
  function prune() {
    try {
      const all = fs.readdirSync(revDir).filter((f) => /^[a-f0-9]{12}\.json$/.test(f)).map((f) => ({ f, t: fs.statSync(path.join(revDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const x of all.slice(KEEP)) fs.rmSync(path.join(revDir, x.f), { force: true });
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
    const j = {
      id: crypto.randomBytes(6).toString('hex'), status: 'queued', created: Date.now(),
      repo: str(b.repo, 200), ref: str(b.ref, 200), base: str(b.base, 80), head: str(b.head, 80), title: str(b.title, 300),
      description: str(b.description, 4000), provider: ['github', 'gitlab'].includes(b.provider) ? b.provider : 'other',
      failOn: ['critical', 'major', 'minor', 'never'].includes(b.failOn) ? b.failOn : 'critical',
      blobUrl: httpsBase(b.blobUrl), prUrl: httpsBase(b.prUrl), token: token ? token.name : '',
    };
    jobs.set(j.id, j); save(j);
    queue.push({ j, diff: b.diff, files });
    pump(); prune();
    return view(j);
  }
  function pump() {
    while (running < RUNNING_MAX && queue.length) {
      const { j, diff, files } = queue.shift();
      running++;
      j.status = 'running'; j.started = Date.now(); save(j);
      changeReview.review({ diff, files, title: j.title, description: j.description, failOn: j.failOn }, { complete, fetchImpl })
        .then((r) => { j.result = r; j.status = 'done'; })
        .catch((e) => { j.status = 'error'; j.error = String(e && e.message || e).slice(0, 400); })
        .finally(() => { j.finished = Date.now(); save(j); jobs.delete(j.id); running--; pump(); });
    }
  }
  const link = (j) => (j.blobUrl ? (f, line) => `${j.blobUrl.replace(/\/?$/, '/')}${f.split('/').map(encodeURIComponent).join('/')}#L${line}` : null);
  /** What a pipeline gets back: status, and when done the verdict plus ready-made outputs. */
  function view(j, { reportUrl } = {}) {
    const out = { id: j.id, status: j.status, created: j.created, started: j.started || null, finished: j.finished || null, error: j.error || '', repo: j.repo, ref: j.ref, title: j.title, provider: j.provider };
    if (j.status === 'queued') out.position = queue.findIndex((q) => q.j.id === j.id) + 1;
    if (j.result) {
      out.result = j.result;
      out.markdown = changeReview.markdown(j.result, { link: link(j), reportUrl });
      out.annotations = changeReview.githubAnnotations(j.result);
      out.codequality = changeReview.gitlabCodeQuality(j.result);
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
  function remove(id) { if (!/^[a-f0-9]{12}$/.test(id)) throw Object.assign(new Error('No such review'), { code: 404 }); fs.rmSync(file(id), { force: true }); return { ok: true }; }

  return { createToken, revokeToken, listTokens, authenticate, submit, get, list, remove, workspaceId };
}

/* ------------------------------------------- pipeline files (pure) ------------------------------------------- */
const yamlStr = (s) => JSON.stringify(String(s)); // a JSON string is a valid YAML double-quoted scalar

function githubWorkflow({ url, failOn = 'critical', push = false }) {
  return `# Flawtrace change review: on every pull request, a white-box review of the ADDED lines only.
# Findings appear as annotations on the changed lines and as one PR comment (updated on each push).${push ? `
# On a push to a branch, Flawtrace runs the agents and saved autotests its rules choose (Flawtrace > CI/CD > Agents on
# every push); they report back as the commit status "Flawtrace". When a rule says "the pipeline waits", this job waits
# for the autotests (or everything) and fails with them. Autotests test the deployed app: if this workflow deploys,
# add "needs: <your deploy job>" to the job below.` : ''}
# Setup: Settings > Secrets and variables > Actions > New repository secret: FLAWTRACE_TOKEN (from Flawtrace > CI/CD).
name: Flawtrace change review
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]${push ? `
  push:
    branches: ['**']` : ''}
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: flawtrace-review-\${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true
jobs:
  review:
    if: \${{ github.event_name == 'push' || !github.event.pull_request.draft }}
    runs-on: ubuntu-latest
    timeout-minutes: ${push ? 120 : 20}
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Review the change
        env:
          FLAWTRACE_URL: ${yamlStr(url)}
          FLAWTRACE_TOKEN: \${{ secrets.FLAWTRACE_TOKEN }}
          FLAWTRACE_FAIL_ON: ${failOn}${push ? '\n          FLAWTRACE_WAIT_MIN: 110' : ''}
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o "$RUNNER_TEMP/flawtrace-ci.js"
          node "$RUNNER_TEMP/flawtrace-ci.js"
`;
}

function gitlabJob({ url, failOn = 'critical', push = false }) {
  return `# Flawtrace change review: on every merge request, a white-box review of the ADDED lines only.
# Findings appear in the merge request's Code Quality widget and diff, and (with GITLAB_TOKEN) as one MR comment.${push ? `
# On a push to a branch, Flawtrace runs the agents and saved autotests its rules choose (Flawtrace > CI/CD > Agents on
# every push); they report back as the commit status "Flawtrace". When a rule says "the pipeline waits", this job waits
# for the autotests (or everything) and fails with them. Autotests test the deployed app: if this pipeline deploys,
# put this job in a stage after the deploy (for example "stage: .post").` : ''}
# Setup: Settings > CI/CD > Variables: FLAWTRACE_TOKEN (masked) from Flawtrace > CI/CD.
# Optional: GITLAB_TOKEN = a project access token with the "api" scope, to post the comment.
flawtrace-review:
  stage: test
  image: node:20${push ? '\n  timeout: 2h' : ''}
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"${push ? `
    - if: $CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH` : ''}
  variables:
    GIT_DEPTH: "0"
    FLAWTRACE_URL: ${yamlStr(url)}
    FLAWTRACE_FAIL_ON: ${failOn}${push ? '\n    FLAWTRACE_WAIT_MIN: "110"' : ''}
  script:
    - curl -fsSL -H "Authorization: Bearer $FLAWTRACE_TOKEN" "$FLAWTRACE_URL/api/ci/script" -o /tmp/flawtrace-ci.js
    - node /tmp/flawtrace-ci.js
  artifacts:
    when: always
    expire_in: 2 weeks
    paths: [flawtrace-review.md]
    reports:
      codequality: gl-code-quality-report.json
`;
}

const SCRIPT_FILE = path.join(__dirname, 'flawtrace-ci.js');
const script = () => fs.readFileSync(SCRIPT_FILE, 'utf8');

module.exports = { create, githubWorkflow, gitlabJob, script };
