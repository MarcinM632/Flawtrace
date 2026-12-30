// Checks on push: rules match a push (repository, branches), the webhook is verified (GitHub HMAC, GitLab token), the
// pushed range is read from the repository connected in Sources (a real git repository here), the chosen agents start as
// one Full test with exactly that range, the quick review gets the diff, the commit status goes back, and a second push
// to a busy branch waits (a third replaces it).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const pc = require('../lib/push-checks');

const G = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

function repoFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-push-'));
  const up = path.join(root, 'up');
  fs.mkdirSync(up);
  G(up, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(up, 'a.js'), 'const x = 1;\n');
  G(up, 'add', '.'); G(up, 'commit', '-qm', 'start');
  const before = G(up, 'rev-parse', 'HEAD');
  const clone = path.join(root, 'repos', 'shop-api');
  G(root, 'clone', '-q', up, clone);
  fs.writeFileSync(path.join(up, 'a.js'), 'const x = 1;\nif (total >= 100) discount();\n');
  G(up, 'commit', '-qam', 'SHOP-12 discount from 100');
  fs.writeFileSync(path.join(up, 'b.js'), 'module.exports = 2;\n');
  G(up, 'add', '.'); G(up, 'commit', '-qm', 'SHOP-12 second file');
  const after = G(up, 'rev-parse', 'HEAD');
  return { root, up, clone, before, after };
}

function harness({ repoUrl = 'https://github.com/acme/shop-api.git', clone, reviewStatus = 'done', verdict = 'pass', autotests = null, repos = null, serviceMap = () => null } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-push-data-'));
  const calls = { submit: [], cases: [], statuses: [] };
  const reviews = new Map();
  const cases = new Map();
  const ci = {
    submit: (b) => { const id = crypto.randomBytes(6).toString('hex'); calls.submit.push(b); reviews.set(id, { status: 'running' }); return { id, status: 'queued' }; },
    get: (id) => reviews.get(id),
  };
  const fullTests = { createCase: (ticket, details, opts) => { const id = 'case' + calls.cases.length; calls.cases.push({ ticket, details, opts }); cases.set(id, { status: 'running', problems: 0, text: 'agents running' }); return { id }; } };
  const sources = { repoList: () => repos || (clone ? [{ name: 'shop-api', url: repoUrl, path: clone, ready: true, local: false }] : []) };
  const fetchImpl = async (url, o) => { calls.statuses.push({ url, body: JSON.parse(o.body), headers: o.headers }); return { ok: true, status: 201 }; };
  const m = pc.create({ dataDir, workspaceId: 'local', ci, fullTests, sources, autotests, serviceMap, retryMs: 5, publicUrl: () => 'https://flawtrace.example', caseSummary: (id) => cases.get(id), fetchImpl });
  const finishReview = (id, v = verdict) => reviews.set(id, { status: reviewStatus, result: { verdict: v, counts: { critical: v === 'fail' ? 1 : 0, major: 0, minor: 0 } } });
  return { m, calls, reviews, cases, finishReview, dataDir };
}

const ghPush = (fx, over = {}) => ({
  ref: 'refs/heads/feature/discount', before: fx.before, after: fx.after, deleted: false, forced: false, compare: 'https://github.com/acme/shop-api/compare/a...b',
  repository: { full_name: 'acme/shop-api', clone_url: 'https://github.com/acme/shop-api.git', html_url: 'https://github.com/acme/shop-api' },
  pusher: { name: 'dev' }, commits: [{ id: fx.after, message: 'SHOP-12 second file', author: { name: 'dev' } }], ...over,
});

test('pure helpers: repository keys, branch patterns, ticket keys', () => {
  assert.equal(pc.repoKey('https://github.com/Acme/Shop-API.git'), 'acme/shop-api');
  assert.equal(pc.repoKey('git@gitlab.com:grp/sub/svc.git'), 'grp/sub/svc');
  assert.equal(pc.repoKey('https://gitlab.example.com/grp/svc/-/tree/main'), 'grp/svc');
  assert.equal(pc.repoKey('nonsense'), '');
  assert.ok(pc.branchMatches('', 'anything/at-all'));
  assert.ok(pc.branchMatches('main, release/*', 'release/1.2'));
  assert.ok(!pc.branchMatches('main, release/*', 'release/1.2/hotfix'));
  assert.ok(pc.branchMatches('feature/**', 'feature/a/b'));
  assert.ok(!pc.branchMatches('**, !wip/*', 'wip/x'));
  assert.ok(pc.branchMatches('!wip/*', 'main'));
  assert.deepEqual(pc.ticketKeys([{ message: 'SHOP-12 fix; see SHOP-12 and PAY-7' }, { message: 'no key' }]), ['SHOP-12', 'PAY-7']);
});

test('webhook signatures: GitHub HMAC over the exact body, GitLab secret token', () => {
  const raw = Buffer.from('{"a":1}');
  const sig = 'sha256=' + crypto.createHmac('sha256', 's3cret').update(raw).digest('hex');
  assert.ok(pc.verifyGithub('s3cret', raw, sig));
  assert.ok(!pc.verifyGithub('s3cret', Buffer.from('{"a":2}'), sig));
  assert.ok(!pc.verifyGithub('', raw, sig));
  assert.ok(pc.verifyGitlab('tok', 'tok'));
  assert.ok(!pc.verifyGitlab('tok', 'tok2'));
  assert.ok(!pc.verifyGitlab('', ''));
});

test('payloads: branch pushes only; GitLab compare address', () => {
  assert.equal(pc.fromGithub({ ref: 'refs/tags/v1', repository: { full_name: 'a/b' } }), null);
  const gl = pc.fromGitlab({ object_kind: 'push', ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40), project_id: 9, project: { path_with_namespace: 'g/s', web_url: 'https://gitlab.com/g/s' }, commits: [] });
  assert.equal(gl.branch, 'main'); assert.equal(gl.projectId, 9);
  assert.match(gl.compareUrl, /\/-\/compare\/a+\.\.\.b+$/);
});

test('a rule must choose a check; UI needs an address; repository is normalised', () => {
  const { m } = harness();
  assert.throws(() => m.saveRule({ name: 'x', checks: {} }), /at least one check/);
  assert.throws(() => m.saveRule({ name: 'x', checks: { ui: true } }), /address of the page/);
  const v = m.saveRule({ name: 'x', repo: 'https://github.com/Acme/Shop-API', branches: 'main', checks: { whitebox: true }, statusToken: 'ghp_secret1234' });
  assert.equal(v.rules[0].repo, 'acme/shop-api');
  assert.equal(v.rules[0].statusTokenSet, true);
  assert.equal(v.rules[0].statusTokenHint, '…1234');
  assert.ok(!JSON.stringify(v).includes('ghp_secret1234'), 'the token never goes back to the browser');
  assert.match(v.hooks.github, /^https:\/\/flawtrace\.example\/api\/ci\/hook\/local\/github$/);
  assert.ok(v.secret.length >= 20);
  const a = m.saveRule({ name: 'y', repo: 'acme/shop-api', branches: 'main', checks: { analysis: true, design: true } });
  assert.equal(a.rules.find((r) => r.name === 'y').checks.analysis, true, 'a rule can select Test analysis');
});

test('a GitHub push starts the chosen agents on exactly the pushed range and reports the result on the commit', async () => {
  const fx = repoFixture();
  const h = harness({ clone: fx.clone });
  h.m.saveRule({ name: 'shop', repo: 'acme/shop-api', branches: 'feature/**', checks: { review: true, whitebox: true, design: true }, budgetUsd: 4, statusToken: 'ghp_x' });
  const raw = Buffer.from(JSON.stringify(ghPush(fx)));
  const secret = h.m.view().secret;
  // A wrong signature is refused before anything runs.
  await assert.rejects(h.m.webhook('github', { 'x-github-event': 'push', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) }, raw), (e) => e.code === 401);
  assert.equal(h.calls.cases.length, 0);
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  assert.deepEqual(await h.m.webhook('github', { 'x-github-event': 'ping', 'x-hub-signature-256': sig }, raw), { ok: true, pong: true });
  const r = await h.m.webhook('github', { 'x-github-event': 'push', 'x-hub-signature-256': sig }, raw);
  const e = r.event;
  assert.equal(e.status, 'running');
  assert.equal(e.base, fx.before, 'the range starts at "before" (fetched into the Sources copy)');
  assert.equal(e.sourceRepo, 'shop-api');
  // Quick review: the diff of both pushed commits.
  assert.equal(h.calls.submit.length, 1);
  assert.match(h.calls.submit[0].diff, /discount\(\)/);
  assert.match(h.calls.submit[0].diff, /b\.js/);
  // Agents: one Full test, the phases of the rule, the exact range for qa-git.sh, the ticket from the commits.
  assert.equal(h.calls.cases.length, 1);
  const c = h.calls.cases[0];
  assert.deepEqual(c.opts.stages, { static: false, whitebox: true, analysis: false, design: true, api: false, ui: false });
  assert.equal(c.opts.budgetUsd, 4);
  assert.match(c.ticket, /^SHOP-12: /);
  assert.ok(c.details.includes(`qa-git.sh prepare shop-api SHOP-12 "<WORK_DIR>" ${fx.before}..${fx.after}`), c.details);
  assert.match(c.details, /a\.js/, 'the files changed are listed');
  // Pending status on the commit.
  assert.equal(h.calls.statuses.at(-1).body.state, 'pending');
  assert.match(h.calls.statuses.at(-1).url, new RegExp(`/repos/acme/shop-api/statuses/${fx.after}$`));
  // The same push again (webhook retry) starts nothing new.
  const again = await h.m.webhook('github', { 'x-github-event': 'push', 'x-hub-signature-256': sig }, raw);
  assert.equal(again.duplicate, true);
  assert.equal(h.calls.cases.length, 1);
  // The review ends clean, the agents find problems: the commit fails.
  await h.m.tick();
  assert.equal(h.m.events()[0].status, 'running', 'still running while the agents work');
  h.finishReview(e.reviewId, 'pass');
  h.cases.set('case0', { status: 'waiting', problems: 2, text: 'agents: 2 whitebox finding(s)' });
  await h.m.tick();
  const done = h.m.events()[0];
  assert.equal(done.status, 'done');
  assert.equal(done.verdict, 'fail');
  assert.equal(h.calls.statuses.at(-1).body.state, 'failure');
  assert.match(h.calls.statuses.at(-1).body.description, /2 whitebox/);
});

test('no rule, other branch, deleted branch and [skip flawtrace] start nothing', async () => {
  const fx = repoFixture();
  const h = harness({ clone: fx.clone });
  h.m.saveRule({ name: 'main only', branches: 'main', checks: { whitebox: true } });
  const ev = pc.fromGithub(ghPush(fx));
  const r = await h.m.onPush({ ...ev, via: 'webhook' });
  assert.equal(r.event.status, 'no rule');
  assert.equal((await h.m.onPush({ ...ev, branch: 'main', deleted: true, after: '0'.repeat(40) })).ignored, 'branch deleted');
  const skip = await h.m.onPush({ ...ev, branch: 'main', commits: [{ id: fx.after, message: 'docs [skip flawtrace]' }] });
  assert.match(skip.ignored, /skip/);
  assert.equal(h.calls.cases.length, 0);
});

test('Whitebox is skipped (with the reason) when the repository is not connected; the quick review still runs from the pipeline diff', async () => {
  const h = harness({ clone: null });
  h.m.saveRule({ name: 'any', checks: { review: true, whitebox: true } });
  const r = await h.m.fromPipeline({ provider: 'gitlab', repo: 'grp/svc', branch: 'main', before: 'a'.repeat(40), after: 'b'.repeat(40), diff: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n', commits: [{ id: 'b'.repeat(40), message: 'change' }] });
  assert.equal(r.event.status, 'running');
  assert.equal(h.calls.submit.length, 1);
  assert.equal(h.calls.cases.length, 0);
  assert.match(r.event.skipped[0].why, /not connected in Sources/);
  assert.match(r.event.statusNote, /No token/);
});

test('a push to a busy branch waits; a newer one replaces it; it starts when the first ends', async () => {
  const fx = repoFixture();
  const h = harness({ clone: fx.clone });
  h.m.saveRule({ name: 'all', checks: { whitebox: true } });
  const base = pc.fromGithub(ghPush(fx));
  await h.m.onPush({ ...base, via: 'webhook' });
  const second = (await h.m.onPush({ ...base, after: fx.before, before: '0'.repeat(40), commits: [] })).event;
  assert.equal(second.status, 'queued');
  const third = (await h.m.onPush({ ...base, after: G(fx.up, 'rev-parse', 'HEAD~1'), commits: [] })).event;
  assert.equal(third.status, 'queued');
  assert.equal(h.m.events().find((x) => x.id === second.id).status, 'superseded');
  assert.equal(h.calls.cases.length, 1);
  h.cases.set('case0', { status: 'done', problems: 0, text: 'clean' });
  await h.m.tick();
  assert.equal(h.m.events().find((x) => x.id === third.id).status, 'running');
  assert.equal(h.calls.cases.length, 2);
});

test('"Run now" checks the newest commit of a branch of the connected repository', async () => {
  const fx = repoFixture();
  G(fx.clone, 'fetch', '-q', 'origin');
  const h = harness({ clone: fx.clone });
  const v = h.m.saveRule({ name: 'main', repo: 'acme/shop-api', branches: 'main', checks: { whitebox: true } });
  const e = await h.m.runNow(v.rules[0].id, 'main');
  assert.equal(e.after, fx.after);
  assert.equal(e.base, G(fx.up, 'rev-parse', 'HEAD~1'));
  assert.equal(h.calls.cases.length, 1);
  await assert.rejects(h.m.runNow(v.rules[0].id, 'nope'), /No branch|does not match/);
});

test('"Run now" without a branch on a repository connected as a folder: the branch it has checked out', async () => {
  const fx = repoFixture(); // fx.up was never cloned from anywhere: it has no origin/HEAD
  const h = harness({ repos: [{ name: 'shop-api', url: fx.up, path: fx.up, ready: true, local: true }] });
  const v = h.m.saveRule({ name: 'folder', branches: 'main', checks: { whitebox: true } });
  const e = await h.m.runNow(v.rules[0].id);
  assert.deepEqual([e.branch, e.after], ['main', fx.after]);
});

test('workflow files gain the push trigger only when asked', () => {
  const ci = require('../lib/ci');
  assert.ok(!/\n  push:/.test(ci.githubWorkflow({ url: 'https://x' })));
  assert.match(ci.githubWorkflow({ url: 'https://x', push: true }), /\n  push:\n    branches: \['\*\*'\]/);
  assert.match(ci.gitlabJob({ url: 'https://x', push: true }), /CI_PIPELINE_SOURCE == "push"/);
});

test('each repository gets its own agents: a push starts only the rules of its repository', async () => {
  const fx = repoFixture();
  const fx2 = repoFixture();
  const h = harness({ repos: [
    { name: 'shop-api', url: 'https://github.com/acme/shop-api.git', path: fx.clone, ready: true, local: false },
    { name: 'pay-svc', url: 'https://gitlab.com/acme/pay-svc.git', path: fx2.clone, ready: true, local: false },
  ] });
  h.m.saveRule({ name: 'shop', repo: 'acme/shop-api', checks: { whitebox: true } });
  h.m.saveRule({ name: 'pay', repo: 'https://gitlab.com/acme/pay-svc', checks: { static: true, api: true } });
  const shop = await h.m.onPush({ ...pc.fromGithub(ghPush(fx)), via: 'webhook' });
  assert.equal(shop.events.length, 1);
  assert.equal(shop.event.ruleName, 'shop');
  assert.equal(shop.event.sourceRepo, 'shop-api');
  assert.deepEqual(h.calls.cases[0].opts.stages, { static: false, whitebox: true, analysis: false, design: false, api: false, ui: false });
  assert.ok(h.calls.cases[0].details.includes('qa-git.sh prepare shop-api'));
  const pay = await h.m.onPush({ provider: 'gitlab', repo: 'acme/pay-svc', branch: 'main', before: fx2.before, after: fx2.after, commits: [], via: 'webhook' });
  assert.equal(pay.events.length, 1);
  assert.equal(pay.event.ruleName, 'pay');
  assert.equal(pay.event.sourceRepo, 'pay-svc', 'the code comes from the clone of that repository');
  assert.deepEqual(h.calls.cases[1].opts.stages, { static: true, whitebox: false, analysis: false, design: false, api: true, ui: false });
  const other = await h.m.onPush({ provider: 'github', repo: 'acme/other', branch: 'main', before: fx.before, after: 'c'.repeat(40), commits: [], via: 'webhook' });
  assert.equal(other.event.status, 'no rule');
  assert.equal(h.calls.cases.length, 2);
});

function fakeAutotests({ api = [{ state: 'failed', passed: 3, failed: 1, total: 4, text: 'API autotests: 3 passed, 1 failed', failures: [{ test: 'tests/test_cart.py::test_total', why: 'Total is 90, expected 100' }] }], ui = [{ state: 'passed', passed: 2, failed: 0, total: 2, text: 'UI autotests: 2 passed, 0 failed' }] } = {}) {
  const calls = { api: [], ui: [] };
  return {
    calls,
    list: () => ({ api: ['tests/test_cart.py', 'tests/test_login.py'], ui: true, uiSpecs: 2, uiFolder: 'ts-playwright' }),
    runApi: async (files) => { calls.api.push(files); return api.length > 1 ? api.shift() : api[0]; },
    runUi: async (o) => { calls.ui.push(o); return ui.length > 1 ? ui.shift() : ui[0]; },
  };
}
const settle = async (h, n = 20) => { for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, 10)); await h.m.tick(); } };

test('saved autotests run on every push of the rule, fail the commit when a test fails, and the pipeline sees them', async () => {
  const fx = repoFixture();
  const at = fakeAutotests();
  const h = harness({ clone: fx.clone, autotests: at });
  assert.throws(() => h.m.saveRule({ name: 'x', checks: {}, autotests: { ui: true } }), /address of the page/);
  assert.throws(() => h.m.saveRule({ name: 'x', checks: {}, autotests: { api: true, apiFiles: ['../etc/passwd'] } }), /autotests\/tests/);
  const v = h.m.saveRule({ name: 'shop autotests', repo: 'acme/shop-api', checks: {}, url: 'https://test.example.com', username: 'qa', password: 'pw', waitFor: 'autotests',
    autotests: { api: true, apiFiles: ['tests/test_cart.py'], ui: true, delayMin: 5 }, statusToken: 'ghp_x' });
  assert.deepEqual(v.rules[0].autotests, { api: true, apiFiles: ['tests/test_cart.py'], ui: true, delayMin: 5, impact: false });
  assert.equal(v.rules[0].waitFor, 'autotests');
  assert.equal(v.autotests.api.length, 2, 'the form lists the saved test files');
  // From the pipeline: the job runs after the deploy, so the delay does not apply.
  const r = await h.m.fromPipeline({ provider: 'github', repo: 'acme/shop-api', branch: 'feature/x', before: fx.before, after: fx.after, commits: [{ id: fx.after, message: 'SHOP-12 x' }] });
  assert.ok(['running', 'done'].includes(r.event.status), r.event.status); // the fake tests end at once
  assert.equal(r.event.waitFor, 'autotests');
  await settle(h);
  assert.deepEqual(at.calls.api, [['tests/test_cart.py']]);
  assert.deepEqual(at.calls.ui, [{ url: 'https://test.example.com/', username: 'qa', password: 'pw' }]);
  const e = h.m.events()[0];
  assert.equal(e.status, 'done');
  assert.equal(e.verdict, 'fail');
  assert.equal(e.autotests.api.state, 'failed');
  assert.equal(e.autotests.api.failures[0].why, 'Total is 90, expected 100');
  assert.equal(e.autotests.ui.state, 'passed');
  assert.match(e.summary, /API autotests: 3 passed, 1 failed; UI autotests: 2 passed/);
  assert.equal(h.calls.statuses.at(-1).body.state, 'failure');
  assert.ok(!JSON.stringify(h.m.events()).includes('"pw"'), 'the password is not in the push list');
});

test('webhook pushes wait for the deploy; a busy environment is retried; the agents and autotests are both awaited', async () => {
  const fx = repoFixture();
  const at = fakeAutotests({ api: [{ busy: 'The environment is busy' }, { state: 'passed', passed: 4, failed: 0, total: 4, text: 'API autotests: 4 passed, 0 failed' }] });
  const h = harness({ clone: fx.clone, autotests: at });
  h.m.saveRule({ name: 'delay', checks: { whitebox: true }, autotests: { api: true, delayMin: 10 } });
  const r = await h.m.onPush({ ...pc.fromGithub(ghPush(fx)), via: 'webhook' });
  assert.equal(r.event.autotests.state, 'waiting');
  assert.ok(r.event.autotests.notBefore > Date.now() + 9 * 60000, 'waits ten minutes for the deploy');
  await settle(h, 3);
  assert.equal(at.calls.api.length, 0, 'not started before the delay');
  // Run now (no deploy to wait for): starts at once, retries while the environment is busy.
  const h2 = harness({ clone: fx.clone, autotests: at });
  G(fx.clone, 'fetch', '-q', 'origin');
  const v = h2.m.saveRule({ name: 'now', branches: 'main', checks: { whitebox: true }, autotests: { api: true, delayMin: 10 } });
  await h2.m.runNow(v.rules[0].id, 'main');
  await settle(h2);
  assert.equal(at.calls.api.length, 2, 'tried again after "busy"');
  assert.equal(h2.m.events()[0].status, 'running', 'the agents still work');
  h2.cases.set('case0', { status: 'done', problems: 0, text: 'clean' });
  await h2.m.tick();
  const e = h2.m.events()[0];
  assert.equal(e.status, 'done');
  assert.equal(e.verdict, 'pass');
  assert.equal(e.autotests.api.passed, 4);
});

test('push-autotests: lists the saved tests and runs the chosen API files through the suite runner', async () => {
  const pa = require('../lib/push-autotests');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-at-'));
  fs.mkdirSync(path.join(repo, 'tests', 'cart'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'tests', 'cart', 'test_total.py'), 'def test_a(): pass\n');
  fs.writeFileSync(path.join(repo, 'tests', 'conftest.py'), '');
  fs.mkdirSync(path.join(repo, 'ts-playwright', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'ts-playwright', 'playwright.config.ts'), '');
  fs.writeFileSync(path.join(repo, 'ts-playwright', 'tests', 'login.spec.ts'), '');
  let got = null;
  const suiteLib = { startSuiteRun: async (t) => { got = t; return { id: 'r1', status: 'done', finishedAt: Date.now(), results: { 'tests/cart/test_total.py::test_a': 'passed', 'tests/cart/test_total.py::test_b': 'failed' }, messages: { 'tests/cart/test_total.py::test_b': 'E  assert 1 == 2\nmore' }, error: null }; } };
  const m = pa.create({ autotestRepo: repo, dataDir: repo, suiteLib, uiRun: {} });
  assert.deepEqual(m.list(), { api: ['tests/cart/test_total.py'], ui: true, uiSpecs: 1, uiFolder: 'ts-playwright' });
  const r = await m.runApi([]);
  assert.deepEqual(got, ['tests/']);
  assert.equal(r.state, 'failed'); assert.equal(r.passed, 1); assert.equal(r.failed, 1);
  assert.equal(r.failures[0].test, 'tests/cart/test_total.py::test_b');
  await m.runApi(['tests/cart/test_total.py', 'tests/gone.py']);
  assert.deepEqual(got, ['tests/cart/test_total.py'], 'files no longer saved are left out');
  const busy = pa.create({ autotestRepo: repo, dataDir: repo, suiteLib: { startSuiteRun: async () => { throw Object.assign(new Error('A test run is already in progress'), { code: 409 }); } }, uiRun: {} });
  assert.ok((await busy.runApi([])).busy);
  assert.equal((await m.runUi({ url: '' })).state, 'error');
});

test('push-autotests: the saved page tests report only the tests that failed, and a failed sign-in by its name', async () => {
  const pa = require('../lib/push-autotests'), real = require('../lib/ui-run');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-at-'));
  fs.mkdirSync(path.join(repo, 'ts-playwright', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'ts-playwright', 'playwright.config.ts'), '');
  fs.writeFileSync(path.join(repo, 'ts-playwright', 'tests', 'login.spec.ts'), '');
  const row = (title, status, projectName = 'chromium', why = '') => ({ title, tests: [{ projectName, status, results: status === 'skipped' ? [] : [{ duration: 1, ...(why ? { error: { message: why } } : {}) }] }] });
  const run = async (specs, creds) => {
    const results = { config: { projects: [{ name: 'setup', metadata: { flawtrace: 'helper' } }, { name: 'chromium' }] }, suites: [{ file: 'a.spec.ts', specs }], stats: {} };
    for (const s of specs) results.stats[s.tests[0].status] = (results.stats[s.tests[0].status] || 0) + 1;
    const uiRun = { ...real, exec: async (cmd, args, o) => { if (args.includes('test')) fs.writeFileSync(path.join(o.cwd, 'flawtrace-results.json'), JSON.stringify(results)); return { code: 0 }; } };
    return pa.create({ autotestRepo: repo, dataDir: repo, suiteLib: {}, uiRun, scrub: (s, secrets) => (secrets || []).reduce((x, v) => String(x).split(v).join('***'), s) }).runUi({ url: 'http://127.0.0.1:9/', creds });
  };
  const some = await run([row('signs in', 'expected', 'setup'), row('total is 5', 'expected'), row('discount', 'unexpected', 'chromium', 'Error: expected 20\nmore'), row('later', 'skipped'), row('slow', 'flaky')], { username: 'a', password: 'pw' });
  assert.deepEqual([some.state, some.failed, some.failures], ['failed', 1, [{ test: 'discount', why: 'Error: expected 20' }]], JSON.stringify(some)); assert.doesNotMatch(some.text, /sign-in/);
  const out = await run([row('signs in', 'unexpected', 'setup', 'Error: no heading'), row('total is 5', 'skipped')]);
  assert.equal(out.state, 'failed'); assert.match(out.text, /The step before the tests failed \(usually the sign-in\).*The rule has no login for the page\./);
  assert.deepEqual((await run([row('signs in', 'expected', 'setup'), row('total is 5', 'expected')], { username: 'a', password: 'pw' })).state, 'passed');
});

test('the pipeline client on a push waits for the autotests and fails the job when one fails', async () => {
  const http = require('http');
  const { spawn } = require('child_process');
  let gets = 0;
  const ev = { id: 'abcdef012345', ruleName: 'shop', status: 'running', waitFor: 'autotests', skipped: [], autotests: { state: 'running', api: { state: 'running' } } };
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/ci/push') { const j = JSON.parse(b); assert.equal(j.branch, 'feature/x'); return res.end(JSON.stringify({ event: ev, events: [ev] })); }
      if (req.url === '/api/ci/push/' + ev.id) {
        gets++;
        const done = gets >= 2;
        return res.end(JSON.stringify({ ...ev, autotests: done ? { state: 'done', api: { state: 'failed', text: 'API autotests: 3 passed, 1 failed', failures: [{ test: 'tests/test_cart.py::test_total', why: 'Total is 90' }] }, perf: { state: 'warn', text: 'Performance: slower than the reference', slower: [{ name: 'with 5 users', from: '200 ms', to: '380 ms' }] } } : ev.autotests }));
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-cli-'));
  const evFile = path.join(dir, 'event.json');
  fs.writeFileSync(evFile, JSON.stringify({ ref: 'refs/heads/feature/x', before: '', after: 'b'.repeat(40), commits: [], repository: { html_url: 'https://github.com/acme/shop-api' } }));
  // The client sleeps 10 s between polls; shorten it for the test.
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'flawtrace-ci.js'), 'utf8').replace('await sleep(10000);', 'await sleep(50);');
  const script = path.join(dir, 'client.js'); fs.writeFileSync(script, src);
  const out = await new Promise((ok) => {
    const p = spawn(process.execPath, [script], { cwd: dir, env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: evFile, GITHUB_REPOSITORY: 'acme/shop-api', FLAWTRACE_URL: `http://127.0.0.1:${srv.address().port}`, FLAWTRACE_TOKEN: 'ftci_x', GITHUB_STEP_SUMMARY: '' } });
    let o = ''; p.stdout.on('data', (c) => { o += c; }); p.stderr.on('data', (c) => { o += c; });
    p.on('close', (code) => ok({ code, o }));
  });
  srv.close();
  assert.equal(out.code, 1, out.o);
  assert.match(out.o, /API autotests: failed/); assert.match(out.o, /SLOWER with 5 users: 200 ms -> 380 ms/); assert.match(out.o, /::warning title=Performance test::/);
  assert.match(out.o, /FAILED tests\/test_cart\.py::test_total: Total is 90/);
  assert.ok(gets >= 2, 'it polled until the autotests were done');
});

test('a push is not judged while it is still being set up (slow git fetch)', async () => {
  const fx = repoFixture();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-push-data-'));
  let release; const gate = new Promise((r) => { release = r; });
  const realGit = (args, cwd) => new Promise((ok) => require('child_process').execFile('git', args, { cwd, encoding: 'utf8' }, (e, out, er) => ok({ code: e ? 1 : 0, out: String(out || ''), err: String(er || '') })));
  const gitImpl = async (args, cwd) => { if (args.includes('fetch')) await gate; return realGit(args, cwd); };
  const reviews = new Map();
  const ci = { submit: () => { reviews.set('r1', { status: 'running' }); return { id: 'r1' }; }, get: (id) => reviews.get(id) };
  const m = pc.create({ dataDir, ci, fullTests: { createCase: () => ({ id: 'c' }) }, sources: { repoList: () => [{ name: 'shop-api', url: 'https://github.com/acme/shop-api.git', path: fx.clone, ready: true, local: false }] }, gitImpl, caseSummary: () => null });
  m.saveRule({ name: 'r', checks: { review: true } });
  const p = m.onPush({ ...pc.fromGithub(ghPush(fx)), via: 'webhook' });
  await new Promise((r) => setTimeout(r, 30));
  await m.tick();
  assert.equal(m.events()[0].status, 'running', 'not closed as "pass" before the review exists');
  release(); await p;
  assert.equal(m.events()[0].reviewId, 'r1');
  await m.tick();
  assert.equal(m.events()[0].status, 'running', 'waits for the review');
});

test('test impact: the files of a diff, what a test file checks, and the safe choice', () => {
  const diff = ['diff --git a/src/cart/CartService.java b/src/cart/CartService.java', '--- a/src/cart/CartService.java', '+++ b/src/cart/CartService.java', '@@ -1 +1 @@', '-a', '+b', ''].join('\n');
  assert.deepEqual(pc.changedFiles(diff), ['src/cart/CartService.java']);
  assert.deepEqual(pc.changedFiles(''), []);
  assert.ok(pc.areasOfTestFile('tests/orders/test_order_items.py').includes('order'));
  assert.ok(pc.areasOfTestFile('tests/test_cart.py').includes('carts'));
  assert.deepEqual(pc.areasOfTestFile('tests/test_smoke.py'), [], 'a name that says nothing maps to nothing');
  const files = ['tests/test_cart.py', 'tests/test_login.py', 'tests/test_smoke.py'];
  const one = pc.impactedApiFiles(['src/cart/CartService.java'], files);
  assert.deepEqual(one.files, ['tests/test_cart.py', 'tests/test_smoke.py'], 'the cart test, and the unmapped one to be safe');
  assert.deepEqual(one.skipped, ['tests/test_login.py']);
  assert.ok(pc.impactedApiFiles(['package-lock.json'], files).all, 'a broad change runs everything');
});

test('a rule with test impact runs only the affected API tests; none affected is not a failure', async () => {
  const fx = repoFixture();
  const at = fakeAutotests({ api: [{ state: 'passed', passed: 1, failed: 0, total: 1, text: 'API autotests: 1 passed, 0 failed' }] });
  const h = harness({ clone: fx.clone, autotests: at });
  h.m.saveRule({ name: 'impact', checks: {}, autotests: { api: true, impact: true } });
  const diff = (p) => [`diff --git a/${p} b/${p}`, `--- a/${p}`, `+++ b/${p}`, '@@ -1 +1 @@', '-a', '+b', ''].join('\n');
  const push = (d, after) => h.m.fromPipeline({ provider: 'github', repo: 'acme/shop-api', branch: 'b' + after, before: fx.before, after, commits: [{ id: after, message: 'x' }], diff: d });
  await push(diff('src/cart/CartService.java'), 'a'.repeat(40));
  await settle(h);
  assert.deepEqual(at.calls.api, [['tests/test_cart.py']], 'only the cart test ran');
  assert.match(h.m.events()[0].autotests.api.impact, /1\/2 tests selected/);
  await push(diff('src/payments/Pay.java'), 'b'.repeat(40));
  await settle(h);
  assert.equal(at.calls.api.length, 1, 'nothing ran for a change no test is about');
  const e = h.m.events()[0];
  assert.equal(e.autotests.api.state, 'skipped');
  assert.equal(e.verdict, 'pass');
});

test('the team chat hears about a failed push (not a passed one, unless asked); a broken address does not change the result', async () => {
  const fx = repoFixture();
  const at = fakeAutotests({ ui: [] , api: [{ state: 'failed', passed: 0, failed: 1, total: 1, text: 'API autotests: 0 passed, 1 failed', failures: [{ test: 'tests/test_cart.py::test_total', why: 'Total is 90' }] }] });
  const h = harness({ clone: fx.clone, autotests: at });
  assert.throws(() => h.m.saveRule({ name: 'x', checks: { review: true }, notifyUrl: 'http://chat.example/hook' }), /https/);
  const v = h.m.saveRule({ name: 'chat', checks: {}, autotests: { api: true }, notifyUrl: 'https://chat.example/hooks/abc' });
  assert.equal(v.rules[0].notifySet, true);
  assert.equal(v.rules[0].notifyHint, 'chat.example');
  assert.ok(!JSON.stringify(v).includes('hooks/abc'), 'the address is a secret: not shown');
  await h.m.fromPipeline({ provider: 'github', repo: 'acme/shop-api', branch: 'main', before: fx.before, after: fx.after, commits: [{ id: fx.after, message: 'SHOP-12 x' }] });
  await settle(h);
  const msg = h.calls.statuses.find((c) => c.url === 'https://chat.example/hooks/abc');
  assert.ok(msg, 'a message was sent');
  assert.match(msg.body.text, /FAILED - acme\/shop-api @ main/);
  assert.match(msg.body.text, /failed: tests\/test_cart\.py::test_total - Total is 90/);
  assert.equal(msg.body.verdict, 'fail');
  await h.m.testNotify(v.rules[0].id);
  assert.match(h.calls.statuses.at(-1).body.text, /Test message from Flawtrace/);
});

test('AI tests chosen per repository: checked, the MCP token sealed and never shown, kept on edit, found for the pipeline', (t) => {
  const was = process.env.QA_MASTER_KEY;
  process.env.QA_MASTER_KEY = 'test-master-key';
  t.after(() => { if (was === undefined) delete process.env.QA_MASTER_KEY; else process.env.QA_MASTER_KEY = was; });
  const { m, dataDir } = harness();
  assert.throws(() => m.saveRule({ name: 'x', repo: 'acme/shop', checks: {}, aiTests: [{ kind: 'mcp', target: 'file:///etc/passwd' }] }), /http/i);
  assert.throws(() => m.saveRule({ name: 'x', repo: 'acme/shop', checks: {}, aiTests: [{ kind: 'ai', target: '../x' }] }));
  assert.throws(() => m.saveRule({ name: 'x', repo: 'acme/shop', checks: {}, aiTests: [{ kind: 'shell', target: 'ls' }] }));
  assert.throws(() => m.saveRule({ name: 'x', repo: 'acme/shop', checks: {}, aiTests: [] }), /at least one/);
  // AI tests alone are enough for a rule.
  let v = m.saveRule({ name: 'shop', provider: 'github', repo: 'https://github.com/Acme/Shop', checks: {}, aiTests: [
    { kind: 'mcp', target: 'https://mcp.example.com/mcp', token: 'mcp-secret-token' }, { kind: 'mcp', target: 'https://mcp.example.com/mcp' }, { kind: 'ai', target: '0123456789ab' }] });
  const r = v.rules[0];
  assert.deepEqual(r.aiTests, [{ kind: 'mcp', target: 'https://mcp.example.com/mcp', tokenSet: true }, { kind: 'ai', target: '0123456789ab', tokenSet: false }]);
  assert.ok(!JSON.stringify(v).includes('mcp-secret-token'), 'the token never goes back to the browser');
  const all = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? all(path.join(d, e.name)) : [fs.readFileSync(path.join(d, e.name), 'utf8')]);
  const stored = all(dataDir).join('\n');
  assert.match(stored, /mcp\.example\.com/, 'the rule is stored');
  assert.ok(!stored.includes('mcp-secret-token'), 'stored sealed');
  // Editing without a new token keeps the saved one.
  v = m.saveRule({ id: r.id, aiTests: [{ kind: 'mcp', target: 'https://mcp.example.com/mcp' }] });
  assert.equal(v.rules[0].aiTests[0].tokenSet, true);
  const found = m.aiTestsFor({ provider: 'github', repo: 'acme/shop' });
  assert.deepEqual(found, [{ kind: 'mcp', target: 'https://mcp.example.com/mcp', token: 'mcp-secret-token', rule: 'shop' }]);
  assert.deepEqual(m.aiTestsFor({ provider: 'github', repo: 'acme/other' }), []);
  assert.deepEqual(m.aiTestsFor({ provider: 'gitlab', repo: 'acme/shop' }), [], 'another provider');
  assert.deepEqual(m.aiTestsFor({ repo: '' }), []);
  // A null token removes it.
  v = m.saveRule({ id: r.id, aiTests: [{ kind: 'mcp', target: 'https://mcp.example.com/mcp', token: null }] });
  assert.equal(v.rules[0].aiTests[0].tokenSet, false);
});

test('the service map widens test impact to the services that depend on the change, and the agents are told what it reaches', async () => {
  const fx = repoFixture();
  const at = fakeAutotests({ api: [{ state: 'passed', passed: 2, failed: 0, total: 2, text: 'API autotests: 2 passed, 0 failed' }] });
  const map = {
    services: [
      { repo: 'shop-api', name: 'shop-api/payments', path: 'src/payments', kind: 'api', endpoints: [{ method: 'POST', path: '/pay', ref: 'src/payments/Pay.java:3' }], uiRoutes: [] },
      { repo: 'shop-api', name: 'shop-api/cart-service', path: 'src/cart', kind: 'api', endpoints: [], uiRoutes: [] },
    ],
    edges: [{ from: 'shop-api/cart-service', to: 'shop-api/payments', via: 'http', detail: 'POST /pay' }],
  };
  const h = harness({ clone: fx.clone, autotests: at, serviceMap: () => map });
  h.m.saveRule({ name: 'impact', checks: { design: true }, autotests: { api: true, impact: true, apiFiles: ['tests/test_cart.py', 'tests/test_login.py', 'tests/test_payments.py'] } });
  const d = ['diff --git a/src/payments/Pay.java b/src/payments/Pay.java', '--- a/src/payments/Pay.java', '+++ b/src/payments/Pay.java', '@@ -1 +1 @@', '-a', '+b', ''].join('\n');
  await h.m.fromPipeline({ provider: 'github', repo: 'acme/shop-api', branch: 'pay', before: fx.before, after: 'c'.repeat(40), commits: [{ id: 'c'.repeat(40), message: 'x' }], diff: d });
  await settle(h);
  assert.deepEqual(at.calls.api[0].sort(), ['tests/test_cart.py', 'tests/test_payments.py'], 'the cart tests run: cart calls payments');
  const e = h.m.events()[0];
  assert.match(e.autotests.api.impact, /because a service that depends on the change/);
  assert.deepEqual(e.impact.services.map((s) => [s.name, s.endpoints]), [['shop-api/payments', ['POST /pay']]]);
  assert.deepEqual(e.impact.dependents.map((x) => x.name), ['shop-api/cart-service']);
  assert.match(h.calls.cases[0].details, /What this change reaches[\s\S]*shop-api\/cart-service\*\* \(API\) calls shop-api\/payments via http/);
  assert.deepEqual(pc.serviceWords('shop/orders-service'), ['orders', 'order']);
});

test('a rule with several users: passwords sealed and never shown, kept on an edit, given to the UI autotests', async () => {
  const fx = repoFixture(), at = fakeAutotests(), h = harness({ clone: fx.clone, autotests: at });
  const rule = { name: 'shop', repo: 'acme/shop-api', checks: { ui: true }, url: 'https://test.example.com', username: 'anna', password: 'pw-a', userLabel: 'employee', users: [{ label: 'manager', username: 'marek', password: 'pw-m' }, { label: 'guest' }], autotests: { ui: true } };
  assert.throws(() => h.m.saveRule({ ...rule, users: [{ label: 'employee' }] }), /Two users/);
  const v = h.m.saveRule(rule).rules[0];
  assert.deepEqual([v.userLabel, v.users], ['employee', [{ label: 'manager', username: 'marek', passwordSet: true }, { label: 'guest', username: '', passwordSet: false }]]);
  assert.doesNotMatch(JSON.stringify(h.m.view()), /pw-[am]/);
  // Saved again from the form: nobody typed a password.
  const { password, ...again } = rule;
  h.m.saveRule({ ...again, id: v.id, users: [{ label: 'approver', username: 'marek', password: '' }] });
  await h.m.fromPipeline({ provider: 'github', repo: 'acme/shop-api', branch: 'main', before: fx.before, after: fx.after, commits: [] });
  await settle(h);
  const login = { username: 'anna', password: 'pw-a', userLabel: 'employee', users: [{ label: 'approver', username: 'marek', password: 'pw-m' }] };
  assert.deepEqual(at.calls.ui, [{ url: 'https://test.example.com/', ...login }]);
  for (const k of Object.keys(login)) assert.deepEqual(h.calls.cases[0].opts[k], login[k]);
  // Another user name needs its own password; one user again leaves none of the others behind.
  assert.throws(() => h.m.saveRule({ ...again, id: v.id, users: [{ label: 'approver', username: 'ola', password: '' }] }), /both a user name and a password/);
  assert.equal('users' in h.m.saveRule({ ...again, id: v.id, users: [] }).rules[0], false);
});

test('API changes: the pushed specification against the one before, without a model; the rule says whether a break fails the commit', async () => {
  const fx = repoFixture();
  const spec = (total, extra = '') => `openapi: 3.0.3\ninfo: {title: Shop, version: "1"}\npaths:\n  /orders:\n    get:\n      responses:\n        '200':\n          description: ok\n          content:\n            application/json:\n              schema:\n                type: object\n                properties:\n                  id: {type: integer}\n                  total: {type: ${total}}\n${extra}`;
  const commit = (text, msg, file = 'api/openapi.yaml') => { fs.mkdirSync(path.join(fx.up, 'api'), { recursive: true }); fs.writeFileSync(path.join(fx.up, file), text); G(fx.up, 'add', '.'); G(fx.up, 'commit', '-qm', msg); return G(fx.up, 'rev-parse', 'HEAD'); };
  const first = commit(spec('number'), 'specification');
  const broken = commit(spec('string'), 'total as text');
  const unread = commit(spec('string') + '  bad: : x', 'typo');
  const { m, calls } = harness({ clone: fx.clone });
  assert.throws(() => m.saveRule({ repo: 'acme/shop-api', checks: {}, apiChanges: 'report' }), /Choose at least one/);
  const id = m.saveRule({ repo: 'acme/shop-api', checks: {}, apiChanges: 'fail', statusToken: 't' }).rules[0].id;
  const send = (before, after) => { const raw = Buffer.from(JSON.stringify(ghPush({ before, after }))); return m.webhook('github', { 'x-github-event': 'push', 'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', m.view().secret).update(raw).digest('hex') }, raw); };
  const push = async (before, after) => {
    await send(before, after);
    for (let i = 0; i < 200; i++) { await m.tick(); const e = m.events()[0]; if (e && e.after === after && !['running', 'queued'].includes(e.status)) return e; await new Promise((ok) => setTimeout(ok, 20)); }
    throw new Error('not finished');
  };
  let e = await push(first, broken);
  assert.equal(e.verdict, 'fail'); assert.match(e.summary, /API: 1 breaking change/);
  assert.deepEqual(e.contract.files.map((f) => [f.file, f.items]), [['api/openapi.yaml', ['GET /orders: "total": the type changed from number to string']]]);
  assert.equal(calls.statuses.at(-1).body.state, 'failure');
  // The first version of the file has nothing before it; a push without a specification says so; both pass.
  e = await push(fx.after, first); assert.equal(e.verdict, 'pass'); assert.match(e.contract.files[0].note, /new specification/);
  e = await push(fx.before, fx.after); assert.equal(e.verdict, 'pass'); assert.equal(e.contract, null); assert.match(e.summary, /no specification changed/);
  // A file that cannot be read is no pass.
  e = await push(broken, unread); assert.equal(e.verdict, 'error'); assert.match(e.contract.files[0].note, /could not be compared: YAML line \d+/);
  // "Report": the same break is told, the commit is judged by the other checks.
  m.saveRule({ id, checks: { static: true }, apiChanges: 'report' });
  await send(broken, commit(spec('boolean'), 'another type'));
  assert.match(calls.cases[0].details, /Breaking changes of the API[^]*the type changed from string to boolean/);
});

test('daily: starts once a day at its time, also when the app was off then; gaps in a test never give a pass', async () => {
  const fx = repoFixture(); const h = harness({ clone: fx.clone });
  const v = h.m.saveRule({ name: 'n', provider: 'any', sourceRepo: 'shop-api', branches: 'main', checks: { whitebox: true }, daily: '02:15' }).rules[0];
  assert.equal(v.daily, '02:15'); assert.throws(() => h.m.saveRule({ id: v.id, daily: '25:00' }), /HH:MM/);
  // Yesterday is the last day it ran; the time of today is one minute after midnight, so it is due now.
  const file = fs.readdirSync(h.dataDir, { recursive: true }).map((f) => path.join(h.dataDir, String(f))).find((f) => fs.statSync(f).isFile() && fs.readFileSync(f, 'utf8').includes('"daily"'));
  const j = JSON.parse(fs.readFileSync(file, 'utf8')); Object.assign(j.rules[0], { daily: '00:00', lastDaily: '2020-01-01' }); fs.writeFileSync(file, JSON.stringify(j));
  for (let i = 0; i < 40 && !h.calls.cases.length; i++) { await h.m.tick(); await new Promise((r) => setTimeout(r, 25)); }
  assert.equal(h.calls.cases.length, 1); h.cases.set('case0', { status: 'done', problems: 0, incomplete: true, text: 'not everything was tested' });
  for (let i = 0; i < 10; i++) { await h.m.tick(); await new Promise((r) => setTimeout(r, 10)); }
  assert.equal(h.calls.cases.length, 1, 'once a day'); const e = h.m.events()[0]; assert.notEqual(e.verdict, 'pass', JSON.stringify(e)); assert.equal(e.status, 'done');
});
