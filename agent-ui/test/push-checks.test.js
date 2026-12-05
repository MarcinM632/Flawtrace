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

function harness({ repoUrl = 'https://github.com/acme/shop-api.git', clone, reviewStatus = 'done', verdict = 'pass' } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-push-data-'));
  const calls = { submit: [], cases: [], statuses: [] };
  const reviews = new Map();
  const cases = new Map();
  const ci = {
    submit: (b) => { const id = crypto.randomBytes(6).toString('hex'); calls.submit.push(b); reviews.set(id, { status: 'running' }); return { id, status: 'queued' }; },
    get: (id) => reviews.get(id),
  };
  const fullTests = { createCase: (ticket, details, opts) => { const id = 'case' + calls.cases.length; calls.cases.push({ ticket, details, opts }); cases.set(id, { status: 'running', problems: 0, text: 'agents running' }); return { id }; } };
  const sources = { repoList: () => (clone ? [{ name: 'shop-api', url: repoUrl, path: clone, ready: true, local: false }] : []) };
  const fetchImpl = async (url, o) => { calls.statuses.push({ url, body: JSON.parse(o.body), headers: o.headers }); return { ok: true, status: 201 }; };
  const m = pc.create({ dataDir, workspaceId: 'local', ci, fullTests, sources, publicUrl: () => 'https://flawtrace.example', caseSummary: (id) => cases.get(id), fetchImpl });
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
  assert.deepEqual(c.opts.stages, { static: false, whitebox: true, design: true, api: false, ui: false });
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

test('workflow files gain the push trigger only when asked', () => {
  const ci = require('../lib/ci');
  assert.ok(!/\n  push:/.test(ci.githubWorkflow({ url: 'https://x' })));
  assert.match(ci.githubWorkflow({ url: 'https://x', push: true }), /\n  push:\n    branches: \['\*\*'\]/);
  assert.match(ci.gitlabJob({ url: 'https://x', push: true }), /CI_PIPELINE_SOURCE == "push"/);
});
