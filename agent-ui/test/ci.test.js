// CI/CD: change review of a diff (only added lines, every finding checked against the diff), CI tokens, the pipeline
// API, the CI client script end to end on a real git repository, and sending tests to GitHub/GitLab as a PR/MR.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const cr = require('../lib/change-review');

const DIFF = `diff --git a/src/orders.js b/src/orders.js
index 1111111..2222222 100644
--- a/src/orders.js
+++ b/src/orders.js
@@ -10,9 +10,12 @@ function total(items) {
 function discount(order, user) {
-  if (!user) return 0;
+  const limit = 100;
   const base = order.total;
-  if (base > 100) return base * 0.1;
+  if (base >= limit) return base * 0.1;
+  const q = "SELECT * FROM coupons WHERE code = '" + order.coupon + "'";
+  db.query(q);
+  const apiKey = "${'sk_' + 'live_'}51HabcdefGHIJKLMNOPqrstu";
   return 0;
 }

diff --git a/README.md b/README.md
new file mode 100644
--- /dev/null
+++ b/README.md
@@ -0,0 +1,2 @@
+# Shop
+Example key: ${'sk_' + 'live_'}example_placeholder
diff --git a/old.js b/new.js
similarity index 90%
rename from old.js
rename to new.js
diff --git a/package-lock.json b/package-lock.json
--- a/package-lock.json
+++ b/package-lock.json
@@ -1,3 +1,3 @@
 {
-  "x": 1
+  "x": 2
 }
`;

test('parseDiff: new line numbers of added lines, new, renamed and lock files', () => {
  const files = cr.parseDiff(DIFF);
  assert.deepEqual(files.map((f) => [f.path, f.status]), [['src/orders.js', 'modified'], ['README.md', 'added'], ['new.js', 'renamed'], ['package-lock.json', 'modified']]);
  const f = files[0];
  assert.deepEqual([...f.added.keys()], [11, 13, 14, 15, 16]);
  assert.equal(f.added.get(13).trim(), 'if (base >= limit) return base * 0.1;');
  assert.equal(files[2].oldPath, 'old.js');
  const pl = cr.plan(files);
  assert.deepEqual(pl.chunks.flat().map((c) => c.f.path), ['src/orders.js', 'README.md']);
  assert.ok(pl.skipped.some((s) => s.file === 'package-lock.json' && /lock file/.test(s.why)));
  assert.match(cr.renderFile(f), /   13 \+   if \(base >= limit\)/);
  assert.match(cr.renderFile(f), / - {3}if \(!user\) return 0;/);
});

test('verify: keeps findings on added lines, moves a wrong line to the quote, anchors removed code, drops the rest', () => {
  const byPath = new Map(cr.parseDiff(DIFF).map((f) => [f.path, f]));
  const v = (x) => cr.verify({ severity: 'major', category: 'bug', title: 't', ...x }, byPath);
  assert.equal(v({ file: 'src/orders.js', line: 13, quote: 'base >= limit' }).finding.line, 13);
  assert.equal(v({ file: 'orders.js', line: 40, quote: 'db.query(q)' }).finding.line, 15); // suffix path + snapped line
  const rem = v({ file: 'src/orders.js', line: 11, quote: 'if (!user) return 0;' }).finding;
  assert.deepEqual([rem.line, rem.removed], [11, true]);
  assert.match(v({ file: 'src/orders.js', line: 13, quote: 'user.isAdmin()' }).drop, /not in the change/);
  assert.match(v({ file: 'src/payments.js', line: 3, quote: 'x' }).drop, /file not in the change/);
  assert.match(v({ file: 'src/orders.js', line: 12 }).drop, /not on a changed line/); // context line, no quote
});

test('secrets: a live key in code is found and masked; an example in docs is not', () => {
  const s = cr.secrets(cr.parseDiff(DIFF));
  assert.equal(s.length, 1);
  assert.deepEqual([s[0].file, s[0].line, s[0].severity], ['src/orders.js', 16, 'critical']);
  assert.ok(!s[0].why.includes('GHIJKLMNOPqrstu'));
});

test('review: model findings are verified, low confidence never fails, outputs for PR comment, GitHub and GitLab', async () => {
  let calls = 0;
  const complete = async (system, input) => {
    calls++;
    assert.match(system, /white-box tester/);
    assert.match(input, /Title: Discount from 100/);
    assert.ok(!/package-lock/.test(input));
    return { text: 'Sure:\n' + JSON.stringify({ summary: 'Changes the discount threshold and adds coupons.', findings: [
      { file: 'src/orders.js', line: 14, severity: 'critical', confidence: 'high', category: 'security', title: 'SQL injection via coupon code', why: "coupon = x' OR '1'='1", quote: "WHERE code = '\" + order.coupon", fix: 'Use a parameterised query.' },
      { file: 'src/orders.js', line: 11, severity: 'major', confidence: 'high', category: 'bug', title: 'Missing user no longer returns 0', why: 'Anonymous users get a discount.', quote: 'if (!user) return 0;', removed: true },
      { file: 'src/orders.js', line: 13, severity: 'critical', confidence: 'low', category: 'bug', title: 'Boundary moved to 100 inclusive', quote: 'base >= limit' },
      { file: 'src/orders.js', line: 99, severity: 'critical', category: 'bug', title: 'Invented', quote: 'calculateTax(order)' },
    ] }), costUsd: 0.01 };
  };
  const r = await cr.review({ diff: DIFF, title: 'Discount from 100', failOn: 'critical' }, { complete });
  assert.equal(calls, 1);
  assert.equal(r.stats.dropped, 1);
  assert.equal(r.dropped[0].title, 'Invented');
  const by = (t) => r.findings.find((f) => f.title === t);
  assert.equal(by('SQL injection via coupon code').line, 14);
  assert.equal(by('Boundary moved to 100 inclusive').severity, 'minor'); // low confidence capped
  assert.ok(by('Missing user no longer returns 0').removed);
  assert.ok(r.findings.some((f) => f.source === 'secret-scan'));
  assert.equal(r.verdict, 'fail');
  assert.deepEqual(r.counts, { critical: 2, major: 1, minor: 1 });
  const md = cr.markdown(r, { link: (f, l) => `https://github.com/o/r/blob/abc/${f}#L${l}` });
  assert.match(md, /^<!-- flawtrace-review -->/);
  assert.match(md, /\[src\/orders\.js:14\]\(https:\/\/github\.com\/o\/r\/blob\/abc\/src\/orders\.js#L14\)/);
  const ann = cr.githubAnnotations(r).split('\n');
  assert.ok(ann.some((a) => a.startsWith('::error file=src/orders.js,line=14,title=critical%3A SQL injection via coupon code::')));
  assert.ok(ann.every((a) => !a.includes('\n')));
  const cq = cr.gitlabCodeQuality(r);
  assert.deepEqual(cq[0].location, { path: r.findings[0].file, lines: { begin: r.findings[0].line } });
  assert.equal(new Set(cq.map((x) => x.fingerprint)).size, cq.length);
  // failOn never: findings are reported, the job passes.
  assert.equal((await cr.review({ diff: DIFF, failOn: 'never' }, { complete })).verdict, 'warn');
  // No model: the automatic checks still run and say why the rest did not.
  const nm = await cr.review({ diff: DIFF }, {});
  assert.equal(nm.findings.length, 1);
  assert.match(nm.modelError, /No AI provider/);
});

test('dependencies: only versions this change adds are reported (OSV)', async () => {
  const diff = `diff --git a/requirements.txt b/requirements.txt
--- a/requirements.txt
+++ b/requirements.txt
@@ -1,2 +1,3 @@
 flask==2.0.0
+requests==2.19.0
 jinja2==3.1.4
`;
  const queried = [];
  const fetchImpl = async (url, opt) => {
    if (/querybatch/.test(url)) {
      const q = JSON.parse(opt.body).queries;
      queried.push(...q.map((x) => x.package.name));
      return { ok: true, json: async () => ({ results: q.map((x) => ({ vulns: ['requests', 'flask'].includes(x.package.name) ? [{ id: 'GHSA-' + x.package.name }] : [] })) }) };
    }
    const id = decodeURIComponent(url.split('/').pop());
    return { ok: true, json: async () => ({ id, aliases: [], summary: 'bad', database_specific: { severity: 'HIGH' }, affected: [{ package: { name: id.slice(5) }, ranges: [{ events: [{ fixed: '9.9.9' }] }] }] }) };
  };
  const r = await cr.review({ diff, files: { 'requirements.txt': 'flask==2.0.0\nrequests==2.19.0\njinja2==3.1.4\n' } }, { fetchImpl });
  assert.ok(queried.includes('flask'));
  assert.deepEqual(r.findings.map((f) => [f.source, f.line, f.title.split(' (')[0]]), [['osv', 2, 'Vulnerable dependency requests@2.19.0']]);
  assert.match(r.findings[0].fix, /9\.9\.9/);
});

test('CI tokens: shown once, only a hash on disk, revocable; reviews survive a restart as interrupted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-'));
  const ci = require('../lib/ci').create({ dataDir: dir, workspaceId: 'a'.repeat(24) });
  const t = ci.createToken('GitHub');
  assert.match(t.token, /^ftci_a{24}_[A-Za-z0-9]{32}$/, 'letters and digits only: one double-click selects it, `_` only separates');
  assert.ok(!fs.readFileSync(path.join(dir, 'ci', 'tokens.json'), 'utf8').includes(t.token.slice(-32)));
  // A token made before (base64url secret with `_` and `-`) still works.
  const old = 'ftci_' + 'a'.repeat(24) + '_ab_-cd' + 'e'.repeat(25), store = JSON.parse(fs.readFileSync(path.join(dir, 'ci', 'tokens.json'), 'utf8'));
  store.push({ id: 'old000000000', name: 'old', hash: require('crypto').createHash('sha256').update(old).digest('hex'), hint: 'eeee', created: 1 });
  fs.writeFileSync(path.join(dir, 'ci', 'tokens.json'), JSON.stringify(store));
  assert.equal(ci.authenticate({ headers: { authorization: `Bearer ${old}` } }).name, 'old');
  ci.revokeToken('old000000000');
  assert.equal(ci.authenticate({ headers: { authorization: `Bearer ${t.token}` } }).name, 'GitHub');
  assert.equal(ci.authenticate({ headers: { authorization: `Bearer ${t.token}x` } }), null);
  assert.equal(ci.authenticate({ headers: { authorization: t.token } }), null);
  assert.equal(ci.listTokens()[0].uses, 1);
  ci.revokeToken(t.id);
  assert.equal(ci.authenticate({ headers: { authorization: `Bearer ${t.token}` } }), null);
  // A review that was running when the process stopped is reported as interrupted, not running forever.
  fs.writeFileSync(path.join(dir, 'ci', 'reviews', 'abcdefabcdef.json'), JSON.stringify({ id: 'abcdefabcdef', status: 'running', created: 1 }));
  const again = require('../lib/ci').create({ dataDir: dir });
  assert.equal(again.get('abcdefabcdef').status, 'error');
  assert.throws(() => again.submit({ diff: 'hello' }), /not a unified diff/);
});

test('pipeline files: GitHub workflow and GitLab job call the script with the token from a secret', () => {
  const ci = require('../lib/ci');
  const gh = ci.githubWorkflow({ url: 'https://app.flawtrace.dev', failOn: 'major' });
  assert.match(gh, /on:\n {2}pull_request:/);
  assert.match(gh, /pull-requests: write/);
  assert.match(gh, /fetch-depth: 0/);
  assert.match(gh, /FLAWTRACE_TOKEN: \$\{\{ secrets\.FLAWTRACE_TOKEN \}\}/);
  assert.match(gh, /FLAWTRACE_FAIL_ON: major/);
  assert.ok(!/ftci_/.test(gh));
  const gl = ci.gitlabJob({ url: 'https://app.flawtrace.dev' });
  assert.match(gl, /merge_request_event/);
  assert.match(gl, /codequality: gl-code-quality-report\.json/);
  assert.match(gl, /GIT_DEPTH: "0"/);
});

/* ------------------------------------------------ the app ------------------------------------------------ */
function startApp(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-app-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), QA_DATA_DIR: dir, QA_NO_BROWSER_OPEN: '1', QA_AUTOTEST_REPO: path.join(dir, 'autotests'), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { out += c; });
  const base = `http://127.0.0.1:${port}`;
  const ready = (async () => { for (let i = 0; i < 100; i++) { try { const r = await fetch(base + '/api/cicd'); if (r.status) return; } catch (_) { /* starting */ } await new Promise((r) => setTimeout(r, 150)); } throw new Error('app did not start: ' + out); })();
  return { base, dir, ready, stop: () => p.kill(), out: () => out };
}

function gitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-repo-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'function f(x) {\n  return x;\n}\n');
  fs.writeFileSync(path.join(dir, 'src', 'users.js'), '/** null when there is none */\nfunction loadUser(id) {\n  return null;\n}\nmodule.exports = { loadUser };\n');
  fs.writeFileSync(path.join(dir, '.flawtrace.yml'), 'ignore: [docs/**]\ninstructions: |\n  We never throw from services.\n');
  g('add', '.'); g('commit', '-qm', 'base');
  g('checkout', '-qb', 'feature');
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'function f(x) {\n  const token = "' + 'ghp' + '_abcdefghijklmnopqrstuvwxyz0123456789AB";\n  const u = loadUser(x);\n  return u.name;\n}\n');
  g('commit', '-qam', 'feature');
  return dir;
}

test('pipeline end to end: token from the app, the CI script reviews a real git diff, fails on a critical finding', { timeout: 60000 }, async () => {
  const app = startApp();
  try {
    await app.ready;
    const v = await (await fetch(app.base + '/api/cicd')).json();
    assert.equal(v.reachable, false); // localhost: the app warns that a CI runner cannot reach it
    assert.equal((await fetch(app.base + '/api/ci/review', { method: 'POST', body: '{}' })).status, 401);
    const t = await (await fetch(app.base + '/api/cicd/tokens', { method: 'POST', body: JSON.stringify({ name: 'test' }) })).json();
    const wf = await (await fetch(app.base + '/api/cicd/workflow?provider=gitlab&failOn=major')).json();
    assert.equal(wf.path, '.gitlab-ci.yml');
    assert.match(wf.text, new RegExp(`FLAWTRACE_URL: "${app.base}"`));
    const sr = await fetch(app.base + '/api/ci/script', { headers: { authorization: `Bearer ${t.token}` } });
    assert.equal(sr.status, 200);
    const scriptFile = path.join(app.dir, 'flawtrace-ci.js');
    fs.writeFileSync(scriptFile, await sr.text());
    const repo = gitRepo();
    const run = (env) => new Promise((resolve) => {
      const p = spawn(process.execPath, [scriptFile], { cwd: repo, env: { PATH: process.env.PATH, HOME: os.tmpdir(), FLAWTRACE_URL: app.base, FLAWTRACE_TOKEN: t.token, FLAWTRACE_BASE: 'main', ...env } });
      let out = ''; p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { out += c; });
      p.on('close', (code) => resolve({ code, out }));
    });
    const r = await run({});
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /CRITICAL src\/a\.js:2 GitHub token committed in code/);
    assert.match(fs.readFileSync(path.join(repo, 'flawtrace-review.md'), 'utf8'), /flawtrace-review/);
    // GitLab mode writes the Code Quality report.
    const g = await run({ GITLAB_CI: 'true', CI_PROJECT_PATH: 'o/r', CI_COMMIT_SHA: 'x', FLAWTRACE_FAIL_ON: 'never' });
    assert.equal(g.code, 0, g.out);
    assert.equal(JSON.parse(fs.readFileSync(path.join(repo, 'gl-code-quality-report.json'), 'utf8'))[0].location.lines.begin, 2);
    // A wrong token or an unreachable server does not block the merge (unless FLAWTRACE_STRICT=1).
    assert.equal((await run({ FLAWTRACE_TOKEN: 'ftci_x_' + 'a'.repeat(30) })).code, 0);
    assert.equal((await run({ FLAWTRACE_TOKEN: 'ftci_x_' + 'a'.repeat(30), FLAWTRACE_STRICT: '1' })).code, 1);
    // GitHub pull request: one review with comments on the changed lines; a second push does not repeat them.
    const calls = [];
    const forge = http.createServer((q, s2) => {
      let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => {
        calls.push({ m: q.method, u: q.url, b: b ? JSON.parse(b) : null });
        s2.setHeader('content-type', 'application/json');
        if (q.method === 'GET' && /\/pulls\/7\/comments/.test(q.url)) return s2.end(JSON.stringify(calls.filter((c) => c.m === 'POST' && /\/reviews$/.test(c.u)).flatMap((c) => c.b.comments)));
        if (q.method === 'GET' && /\/merge_requests\/3$/.test(q.url)) return s2.end(JSON.stringify({ diff_refs: { base_sha: 'b', start_sha: 's', head_sha: 'h' } }));
        if (q.method === 'GET' && /\/discussions/.test(q.url)) return s2.end(JSON.stringify(calls.filter((c) => c.m === 'POST' && /\/discussions$/.test(c.u)).map((c) => ({ notes: [{ body: c.b.body }] }))));
        if (q.method === 'GET') return s2.end('[]');
        s2.statusCode = 201; s2.end('{}');
      });
    });
    await new Promise((ok) => forge.listen(0, '127.0.0.1', ok));
    const fapi = `http://127.0.0.1:${forge.address().port}`;
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    const ev = path.join(app.dir, 'event.json');
    fs.writeFileSync(ev, JSON.stringify({ pull_request: { number: 7, title: 'Feature', body: '', head: { sha: head }, html_url: 'https://github.com/o/r/pull/7' } }));
    const ghEnv = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: fapi, GITHUB_TOKEN: 'x', FLAWTRACE_FAIL_ON: 'never' };
    assert.equal((await run(ghEnv)).code, 0);
    const reviews = calls.filter((c) => c.m === 'POST' && /\/repos\/o\/r\/pulls\/7\/reviews$/.test(c.u));
    assert.equal(reviews.length, 1);
    assert.deepEqual(reviews[0].b.comments.map((c) => [c.path, c.line, c.side]), [['src/a.js', 2, 'RIGHT']]);
    assert.equal(reviews[0].b.commit_id, head);
    assert.match(reviews[0].b.comments[0].body, /flawtrace:fp=[a-f0-9]{12}/);
    assert.match(reviews[0].b.comments[0].body, /#cicd\/review\/[a-f0-9]{12}/);
    await run(ghEnv);
    assert.equal(calls.filter((c) => c.m === 'POST' && /\/reviews$/.test(c.u)).length, 1, 'not repeated on the next push');
    // GitLab merge request: a discussion on the line, with the MR's diff refs.
    const glEnv = { GITLAB_CI: 'true', CI_PROJECT_PATH: 'g/r', CI_COMMIT_SHA: head, CI_MERGE_REQUEST_IID: '3', CI_API_V4_URL: fapi + '/api/v4', CI_PROJECT_ID: '9', GITLAB_TOKEN: 'y', FLAWTRACE_FAIL_ON: 'never' };
    await run(glEnv); await run(glEnv);
    const disc = calls.filter((c) => c.m === 'POST' && /\/api\/v4\/projects\/9\/merge_requests\/3\/discussions$/.test(c.u));
    assert.equal(disc.length, 1);
    assert.deepEqual(disc[0].b.position, { position_type: 'text', base_sha: 'b', start_sha: 's', head_sha: 'h', new_path: 'src/a.js', old_path: 'src/a.js', new_line: 2 });
    forge.close();
    const list = await (await fetch(app.base + '/api/cicd')).json();
    assert.ok(list.reviews.length >= 2 && list.reviews[0].verdict);
    // The script sent the context and the repository's .flawtrace.yml along with the diff.
    const one = await (await fetch(app.base + '/api/cicd/reviews/' + list.reviews[0].id)).json();
    assert.deepEqual(one.result.context, { definitions: 1, filesWithSurroundings: 1 });
    assert.equal(one.result.config.instructions, true);
    // Marking the secret finding as an accepted risk: the next review of the same repository does not raise it.
    const f0 = one.result.findings[0];
    assert.equal((await fetch(app.base + `/api/cicd/reviews/${one.id}/feedback`, { method: 'POST', body: JSON.stringify({ fp: f0.fp, verdict: 'accepted' }) })).status, 200);
    const again = await run({ GITLAB_CI: 'true', CI_PROJECT_PATH: 'g/r', CI_COMMIT_SHA: 'x', FLAWTRACE_FAIL_ON: 'critical' });
    assert.equal(again.code, 0, again.out);
    const fb = await (await fetch(app.base + '/api/cicd/feedback')).json();
    assert.equal(fb.items[0].verdict, 'accepted');
    assert.equal(list.tokens[0].name, 'test');
    assert.ok(!JSON.stringify(list).includes(t.token));
  } finally { app.stop(); }
});

/* --------------------------------------------- tests to the repository --------------------------------------------- */
function fakeForge() {
  const calls = [];
  const fetchImpl = async (url, opt = {}) => {
    const u = new URL(url);
    const body = opt.body ? JSON.parse(opt.body) : null;
    calls.push({ method: opt.method || 'GET', path: u.pathname + u.search, body, headers: opt.headers });
    const ok = (j, status = 200) => ({ ok: true, status, text: async () => JSON.stringify(j) });
    const p = u.pathname;
    if (p === '/repos/o/r') return ok({ full_name: 'o/r', default_branch: 'main', permissions: { push: true }, html_url: 'https://github.com/o/r' });
    if (p === '/repos/o/r/git/ref/heads/main') return ok({ object: { sha: 'p1' } });
    if (p === '/repos/o/r/git/commits/p1') return ok({ tree: { sha: 't1' } });
    if (p === '/repos/o/r/git/trees') return ok({ sha: 't2' }, 201);
    if (p === '/repos/o/r/git/commits') return ok({ sha: 'c2' }, 201);
    if (p === '/repos/o/r/git/refs') return ok({}, 201);
    if (p === '/repos/o/r/pulls') return ok({ html_url: 'https://github.com/o/r/pull/7', number: 7 }, 201);
    if (p === '/api/v4/projects/g%2Fsub%2Fr') return ok({ path_with_namespace: 'g/sub/r', default_branch: 'develop', web_url: 'https://gitlab.example.com/g/sub/r' });
    if (p.startsWith('/api/v4/projects/g%2Fsub%2Fr/repository/files/')) return p.includes('existing') ? ok({}) : { ok: false, status: 404, text: async () => '{"message":"404 File Not Found"}' };
    if (p === '/api/v4/projects/g%2Fsub%2Fr/repository/commits') return ok({ id: 'c' }, 201);
    if (p === '/api/v4/projects/g%2Fsub%2Fr/merge_requests') return ok({ web_url: 'https://gitlab.example.com/g/sub/r/-/merge_requests/3', iid: 3 }, 201);
    return { ok: false, status: 403, text: async () => JSON.stringify({ message: 'Resource not accessible by integration TOKENVALUE' }) };
  };
  return { calls, fetchImpl };
}

test('tests to the repository: GitHub branch + commit + PR in the chosen folder; GitLab MR with create/update', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-'));
  const code = `process.env.QA_DATA_DIR=${JSON.stringify(dir)};` + `
    const rp = require('./lib/repo-publish');
    (async () => {
      const out = {};
      await assertRejects(() => rp.update({ folder: '../etc' }), /not a safe path/);
      await assertRejects(() => rp.update({ apiUrl: 'http://gitlab.local' }), /https/);
      await rp.update({ provider: 'github', repo: 'https://github.com/o/r.git', folder: '/tests/e2e/', token: 'TOKENVALUE' });
      out.view = rp.view();
      out.disk = require('fs').readFileSync(rp.FILE, 'utf8');
      const f = (${fakeForge.toString()})();
      out.test = await rp.test({ fetchImpl: f.fetchImpl });
      out.gh = await rp.publish({ files: [{ path: 'ts-playwright/tests/login.spec.ts', content: 'test()' }], title: 'Add tests', branchHint: 'SHOP-12' }, { fetchImpl: f.fetchImpl, now: new Date('2026-12-05T10:20:00Z') });
      out.ghCalls = f.calls.map((c) => c.method + ' ' + c.path);
      out.tree = f.calls.find((c) => c.path === '/repos/o/r/git/trees').body;
      out.pr = f.calls.find((c) => c.path === '/repos/o/r/pulls').body;
      await assertRejects(() => rp.publish({ files: [{ path: '../x', content: '' }] }, { fetchImpl: f.fetchImpl }), /not a safe path/);
      await rp.update({ repo: 'evil/x' });
      try { await rp.publish({ files: [{ path: 'a.ts', content: '' }] }, { fetchImpl: f.fetchImpl }); } catch (e) { out.err = e.message; }
      await rp.update({ provider: 'gitlab', repo: 'git@gitlab.example.com:g/sub/r.git', apiUrl: 'https://gitlab.example.com', folder: 'qa' });
      const g = (${fakeForge.toString()})();
      out.gl = await rp.publish({ files: [{ path: 'existing.spec.ts', content: 'a' }, { path: 'new.spec.ts', content: 'b' }] }, { fetchImpl: g.fetchImpl, now: new Date('2026-12-05T10:20:00Z') });
      out.glCommit = g.calls.find((c) => /repository\\/commits$/.test(c.path)).body;
      out.glHeaders = g.calls[0].headers;
      console.log(JSON.stringify(out));
    })().catch((e) => { console.error(e); process.exit(1); });
    async function assertRejects(fn, re) { try { await fn(); } catch (e) { if (!re.test(e.message)) throw e; return; } throw new Error('did not reject: ' + re); }`;
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, QA_MASTER_KEY: 'k'.repeat(32) } }).trim().split('\n').pop());
  assert.deepEqual([out.view.repo, out.view.folder, out.view.tokenSet, out.view.tokenHint], ['o/r', 'tests/e2e', true, '…ALUE']);
  assert.ok(!out.disk.includes('TOKENVALUE'), 'token encrypted at rest');
  assert.equal(out.test.canWrite, true);
  assert.deepEqual(out.gh, { url: 'https://github.com/o/r/pull/7', number: 7, branch: 'flawtrace/shop-12-202612051020', base: 'main', files: ['tests/e2e/ts-playwright/tests/login.spec.ts'] });
  assert.deepEqual(out.ghCalls.slice(-5), ['GET /repos/o/r/git/commits/p1', 'POST /repos/o/r/git/trees', 'POST /repos/o/r/git/commits', 'POST /repos/o/r/git/refs', 'POST /repos/o/r/pulls']);
  assert.deepEqual(out.tree, { base_tree: 't1', tree: [{ path: 'tests/e2e/ts-playwright/tests/login.spec.ts', mode: '100644', type: 'blob', content: 'test()' }] });
  assert.deepEqual([out.pr.head, out.pr.base], ['flawtrace/shop-12-202612051020', 'main']);
  assert.match(out.err, /403/);
  assert.ok(!out.err.includes('TOKENVALUE'), 'token never in an error');
  assert.equal(out.gl.url, 'https://gitlab.example.com/g/sub/r/-/merge_requests/3');
  assert.equal(out.glCommit.start_branch, 'develop');
  assert.deepEqual(out.glCommit.actions.map((a) => [a.action, a.file_path]), [['update', 'qa/existing.spec.ts'], ['create', 'qa/new.spec.ts']]);
  assert.equal(out.glHeaders['private-token'], 'TOKENVALUE');
});


/* ------------------------------------------------ context, config, feedback ------------------------------------------------ */
const cc = require('../lib/change-context');

test('context: called names, definitions found by grep (with their doc comment), code around a hunk', () => {
  assert.deepEqual(cc.identifiers(['  const u = loadUser(id); log(u)', '  await sleep(policy.backoffSeconds) // retry()', '  if (x) items.forEach(f)']), ['loadUser', 'sleep']);
  assert.ok(cc.definesName('async function loadUser(id) {', 'loadUser'));
  assert.ok(cc.definesName('def load_user(id):', 'load_user'));
  assert.ok(cc.definesName('  public User loadUser(String id) throws NotFound {', 'loadUser'));
  assert.ok(cc.definesName('const loadUser = async (id) => {', 'loadUser'));
  assert.ok(!cc.definesName('  const u = loadUser(id);', 'loadUser'));
  assert.ok(!cc.definesName('  return loadUser(id);', 'loadUser'));
  const files = { 'src/users.js': '// helpers\n\n/** null when missing */\nfunction loadUser(id) {\n  if (!id) return null;\n  return db.get(id);\n}\n\nfunction other() {}\n', 'test/users.test.js': 'function loadUser() {}\n' };
  const grep = (n) => Object.entries(files).flatMap(([file, t]) => t.split('\n').map((text, i) => ({ file, line: i + 1, text })).filter((h) => new RegExp(`\\b${n}\\b`).test(h.text)));
  const defs = cc.findDefs({ names: ['loadUser', 'missing'], grep, read: (f) => files[f] });
  assert.equal(defs.length, 1);
  assert.deepEqual([defs[0].file, defs[0].line], ['src/users.js', 4]);
  assert.match(defs[0].text, /3 {3}\/\*\* null when missing \*\//);
  assert.match(defs[0].text, /return db\.get\(id\);\n {4}7 {3}}/);
  assert.ok(!/other/.test(defs[0].text));
  // The enclosing function of a hunk deep in a file is shown, the changed lines are not repeated.
  const src = ['function a() {}', '', ...Array.from({ length: 20 }, (_, i) => `// filler ${i}`), 'function handler(req) {', '  const x = 1;', '  const y = 2;', '  return x + y;', '}'].join('\n');
  const f = cr.parseDiff('diff --git a/h.js b/h.js\n--- a/h.js\n+++ b/h.js\n@@ -25,2 +25,2 @@\n   const y = 2;\n-  return x;\n+  return x + y;\n')[0];
  const around = cc.surrounding(f, src);
  assert.match(around, /23 {3}function handler\(req\) \{/);
  assert.ok(!/return x \+ y/.test(around));
});

test('review: .flawtrace.yml (ignore, critical paths, instructions), removal-only files, suppressed findings', async () => {
  const diff = `diff --git a/src/pay/charge.js b/src/pay/charge.js
--- a/src/pay/charge.js
+++ b/src/pay/charge.js
@@ -1,3 +1,3 @@
 function charge(a) {
-  return a;
+  return a * 100;
 }
diff --git a/docs/x.js b/docs/x.js
--- a/docs/x.js
+++ b/docs/x.js
@@ -1,1 +1,2 @@
 a
+b
diff --git a/src/auth.js b/src/auth.js
--- a/src/auth.js
+++ b/src/auth.js
@@ -1,4 +1,3 @@
 function guard(u) {
-  if (!u.admin) throw new Error('no');
   return true;
 }
`;
  let seen = '';
  const complete = async (sys, input) => { seen = input; return { text: JSON.stringify({ findings: [
    { file: 'src/pay/charge.js', line: 2, severity: 'major', confidence: 'high', category: 'bug', title: 'Cents twice', quote: 'a * 100' },
    { file: 'src/auth.js', line: 2, severity: 'critical', confidence: 'high', category: 'security', title: 'Admin check removed', quote: "if (!u.admin) throw new Error('no');", removed: true },
  ] }) }; };
  const config = cr.parseConfig('ignore: [docs/**]\ncritical_paths:\n  - src/pay/**\ninstructions: |\n  Amounts are in cents.\n');
  const r = await cr.review({ diff, config, failOn: 'critical' }, { complete });
  assert.match(seen, /Team instructions[^]*Amounts are in cents/);
  assert.ok(!/docs\/x\.js/.test(seen), 'ignored path not sent');
  assert.ok(r.skipped.some((x) => x.file === 'docs/x.js' && /flawtrace\.yml/.test(x.why)));
  assert.ok(r.reviewedFiles.includes('src/auth.js'), 'a change that only removes lines is reviewed');
  assert.deepEqual(r.findings.map((f) => [f.file, f.line, f.removed]), [['src/auth.js', 2, true], ['src/pay/charge.js', 2, false]]);
  assert.equal(r.verdict, 'fail');
  // Only the major one on a critical path: still fails (critical paths fail on major too).
  const fp = r.findings[0].fp;
  const r2 = await cr.review({ diff, config, failOn: 'critical', suppress: { [fp]: 'not-a-bug' } }, { complete });
  assert.deepEqual(r2.findings.map((f) => f.title), ['Cents twice']);
  assert.equal(r2.suppressed[0].mark, 'not-a-bug');
  assert.equal(r2.verdict, 'fail');
  const r3 = await cr.review({ diff, config: cr.parseConfig('ignore: [docs/**]'), failOn: 'critical', suppress: { [fp]: 'accepted' } }, { complete });
  assert.equal(r3.verdict, 'warn');
  // The fingerprint survives the code moving down: same file, kind and code, another line.
  const moved = diff.replace('@@ -1,4 +1,3 @@\n function guard(u) {', '@@ -1,5 +1,4 @@\n // guard\n function guard(u) {');
  const r4 = await cr.review({ diff: moved, failOn: 'critical' }, { complete: async () => ({ text: JSON.stringify({ findings: [{ file: 'src/auth.js', line: 3, severity: 'critical', category: 'security', title: 'Admin check removed', quote: "if (!u.admin) throw new Error('no');" }] }) }) });
  assert.equal(r4.findings[0].fp, fp);
  assert.deepEqual(cr.parseConfig('fail_on: sometimes\nskip_categories: [performance, nope]'), { ignore: [], criticalPaths: [], skipCategories: ['performance'] });
});

test('benchmark harness: reference answers score as expected, verification drops the invented finding', () => {
  const out = JSON.parse(execFileSync(process.execPath, ['bench/change-bench.js', '--json'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }));
  const t = out.withContext.totals;
  assert.deepEqual([t.recall, t.contextRecall, t.falseAlarmsOnClean, t.falseFails, t.dropped], ['10/10', '3/3', 1, 0, 1]);
});

test('AI budget of reviews: tokens counted, a daily limit and the workspace limit stop the model (automatic checks still run), a cheaper model', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-bud-'));
  let used = 0, ws = null;
  const models = [];
  const complete = async (sys, input, o) => { models.push(o.model); return { text: '{"findings":[]}', usage: { input: 900, output: 100 } }; };
  const ci = require('../lib/ci').create({ dataDir: dir, complete, usedToday: () => used, dayBudget: () => ws });
  const wait = async (id) => { for (let i = 0; i < 100; i++) { const j = ci.get(id); if (j.status === 'done') return j; await new Promise((r) => setTimeout(r, 20)); } throw new Error('not done'); };
  assert.throws(() => ci.saveSettings({ reviewMaxTokens: 10 }), /At least 5000/);
  ci.saveSettings({ reviewDayTokens: 5000, reviewModel: 'small-model' });
  const one = await wait(ci.submit({ diff: DIFF }).id);
  assert.equal(one.result.stats.tokens, 1000);
  assert.equal(models[0], 'small-model');
  used = 5000;
  const two = await wait(ci.submit({ diff: DIFF }).id);
  assert.match(two.result.modelError, /daily AI budget for change reviews is used up/);
  assert.equal(two.result.findings[0].source, 'secret-scan', 'automatic checks still run');
  used = 0; ws = { limit: 100, used: 150 };
  assert.match((await wait(ci.submit({ diff: DIFF }).id)).result.modelError, /workspace is used up/);
  // A small per-review limit leaves the rest of a big change to the automatic checks, and says so.
  ws = null; ci.saveSettings({ reviewDayTokens: 0, reviewMaxTokens: 5000 });
  const big = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,0 +1,600 @@\n' + Array.from({ length: 600 }, (_, i) => `+const v${i} = compute(${i});`).join('\n') + '\n' +
    'diff --git a/b.js b/b.js\n--- a/b.js\n+++ b/b.js\n@@ -1,0 +1,600 @@\n' + Array.from({ length: 600 }, (_, i) => `+const w${i} = compute(${i});`).join('\n') + '\n';
  const r = await wait(ci.submit({ diff: big }).id);
  assert.ok(r.result.skipped.some((s) => /AI budget of one review/.test(s.why)));
});

test('a test for a finding: written from the change, the ticket reaches the review, the test is kept with the review', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-'));
  const prompts = [];
  const complete = async (sys, input) => {
    prompts.push({ sys, input });
    if (/ONE focused automated test/.test(sys)) return { text: JSON.stringify({ path: 'test/orders.test.js', framework: 'node:test', code: "const test = require('node:test');\ntest('discount at 100', () => {});\n", run: 'node --test test/orders.test.js', why: 'Fails while 100 gets no discount.' }), usage: { input: 10, output: 5 } };
    return { text: JSON.stringify({ findings: [{ file: 'src/orders.js', line: 13, severity: 'major', category: 'bug', title: 'Boundary', quote: 'base >= limit' }] }) };
  };
  const ci = require('../lib/ci').create({ dataDir: dir, complete, usedToday: () => 0, ticketFor: async () => ({ key: 'SHOP-12', title: 'Discount', text: 'SHOP-12 — Discount\nOrders of 100 or more get 10%.' }) });
  const wait = async (id) => { for (let i = 0; i < 100; i++) { const j = ci.get(id); if (j.status === 'done') return j; await new Promise((r) => setTimeout(r, 20)); } throw new Error('not done'); };
  const j = await wait(ci.submit({ diff: DIFF, repo: 'o/r', ref: 'feature/discount', repoInfo: { testFiles: ['test/total.test.js'], deps: ['node:test'] } }).id);
  assert.match(prompts[0].input, /Ticket SHOP-12[^]*Orders of 100 or more/);
  assert.deepEqual(j.ticket, { key: 'SHOP-12', title: 'Discount' });
  const f = j.result.findings.find((x) => x.title === 'Boundary');
  const t = await ci.generateTest(j.id, f.fp);
  assert.deepEqual([t.path, t.syntax, t.run], ['test/orders.test.js', 'ok', 'node --test test/orders.test.js']);
  const p = prompts[prompts.length - 1].input;
  assert.match(p, /Existing test files[^]*test\/total\.test\.js/);
  assert.match(p, /13 \+ {3}if \(base >= limit\)/);
  assert.equal(ci.get(j.id).tests[f.fp].code, t.code);
  await assert.rejects(() => ci.generateTest(j.id, 'ffffffffffff'), /No such finding/);
});

test('pipeline files parse as YAML with every command a string (GitHub, GitLab, Bitbucket, Azure, tests pipeline)', (t) => {
  const py = require('child_process').spawnSync('python3', ['-c', 'import yaml'], { encoding: 'utf8' });
  if (py.status !== 0) { t.skip('python3 with PyYAML is not available'); return; }
  const ci = require('../lib/ci'), ex = require('../lib/ci-export');
  const files = {
    gh: ci.githubWorkflow({ url: 'https://a.b', push: true }), gl: ci.gitlabJob({ url: 'https://a.b', push: true }),
    bb: ci.OTHER_CI.bitbucket.make({ url: 'https://a.b' }), az: ci.OTHER_CI.azure.make({ url: 'https://a.b' }),
    t1: ex.testsPipeline('github', 'tests/f', ['tests/test_a.py', 'ts-playwright/x.spec.ts']).content, t2: ex.testsPipeline('gitlab', 'tests/f', ['tests/test_a.py', 'ts-playwright/x.spec.ts']).content,
  };
  const check = `import yaml,sys,json
bad=[]
def walk(n,p):
    if isinstance(n,dict):
        for k,v in n.items():
            if k in ('script','run') and isinstance(v,list):
                for i,x in enumerate(v):
                    if not isinstance(x,str): bad.append(p+'.'+k)
            if k in ('script','run') and not p.endswith('defaults') and not isinstance(v,(str,list)): bad.append(p+'.'+k)
            walk(v,p+'.'+str(k))
    elif isinstance(n,list):
        for i,x in enumerate(n): walk(x,p+'['+str(i)+']')
for name,text in json.load(sys.stdin).items():
    walk(yaml.safe_load(text),name)
print(json.dumps(bad))`;
  const r = require('child_process').spawnSync('python3', ['-c', check], { input: JSON.stringify(files), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), []);
  assert.equal(ex.testsPipeline('github', 'x', ['README.md']), null);
  assert.match(ci.OTHER_CI.jenkins.make({ url: 'https://a.b' }), /credentials\('flawtrace-token'\)/);
});

test('tests to the repository: a test into the change\'s own branch (root path), and a pipeline next to sent tests', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub2-'));
  const code = `process.env.QA_DATA_DIR=${JSON.stringify(dir)};
    const rp = require('./lib/repo-publish');
    (async () => {
      await rp.update({ provider: 'github', repo: 'o/r', folder: 'qa', token: 'T' });
      const calls = [];
      const fetchImpl = async (url, opt = {}) => { const u = new URL(url); calls.push((opt.method || 'GET') + ' ' + u.pathname); const b = opt.body ? JSON.parse(opt.body) : null; if (b) calls.push(b);
        const ok = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j) });
        if (/git\\/ref\\/heads/.test(u.pathname)) return ok({ object: { sha: 'p' } });
        if (/git\\/commits\\/p$/.test(u.pathname)) return ok({ tree: { sha: 't' } });
        if (/pulls$/.test(u.pathname)) return ok({ html_url: 'https://github.com/o/r/pull/9', number: 9 });
        return ok({ sha: 'x' }); };
      const out = await rp.publish({ files: [{ path: 'test/orders.test.js', content: 'x' }], rootPaths: true, base: 'feature/discount', extraFiles: [{ path: '.github/workflows/flawtrace-tests.yml', content: 'y' }] }, { fetchImpl });
      console.log(JSON.stringify({ out, calls, view: rp.view() }));
    })().catch((e) => { console.error(e); process.exit(1); });`;
  const r = JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, QA_MASTER_KEY: 'k'.repeat(32) } }).trim().split('\n').pop());
  assert.ok(r.calls.includes('GET /repos/o/r/git/ref/heads/feature/discount'));
  const tree = r.calls.find((c) => c && c.tree);
  assert.deepEqual(tree.tree.map((x) => x.path), ['test/orders.test.js', '.github/workflows/flawtrace-tests.yml']);
  assert.equal(r.calls.find((c) => c && c.head && c.base).base, 'feature/discount');
  assert.equal(r.view.pipeline, true);
});
