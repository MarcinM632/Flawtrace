// The result of a Full test as a comment on its Jira issue and on the pull / merge request (lib/case-share.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../lib/case-share');

const stage = (status, note = '', extra = {}) => ({ status, note, runId: null, costUsd: 0, ...extra });
function caseView(over = {}) {
  return {
    id: 'c1', ticket: 'SHOP-12 Discount code on the cart', status: 'done', options: {}, pause: null,
    stages: { static: stage('done', 'READY, 1 finding(s)'), whitebox: stage('skipped', 'switched off'), design: stage('done', '4 point(s)'), api: stage('done', 'BŁĄD, 2 error(s)'), ui: stage('skipped') },
    confirm: { status: 'done', auto: false, items: [{ id: 'a', decision: 'defect' }, { id: 'b', decision: 'not-defect' }] },
    ...over,
  };
}
const DEFECTS = [{ id: 'd1', caseId: 'c1', layer: 'api', title: 'A negative quantity is accepted', state: 'open', jira: { key: 'SHOP-40' } }];

function rig({ view = caseView(), jira = true, token = 'tok', fetchImpl } = {}) {
  const comments = [];
  const s = S.create({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qa-share-')),
    fullTests: { get: (id) => { if (id !== 'c1') throw Object.assign(new Error('Not found'), { status: 404 }); return view; }, view: (c) => c },
    defects: { list: ({ caseId }) => DEFECTS.filter((d) => d.caseId === caseId) },
    sources: { jiraRest: () => jira, jiraComment: async (key, body) => { comments.push({ key, body }); }, read: () => ({ jira: { url: 'https://acme.atlassian.net' } }), gitTokenFor: () => token },
    publicUrl: () => 'https://qa.example.com', fetchImpl,
  });
  return { s, comments };
}

test('a pull or merge request address is read; anything else is not', () => {
  assert.deepEqual(S.parsePr('https://github.com/acme/shop/pull/12/files'), { provider: 'github', host: 'github.com', web: 'https://github.com', api: 'https://api.github.com', repo: 'acme/shop', number: 12 });
  assert.equal(S.parsePr('https://git.acme.io/acme/shop/pull/3').api, 'https://git.acme.io/api/v3');
  const gl = S.parsePr('https://gitlab.com/group/sub/shop/-/merge_requests/7');
  assert.equal(gl.provider, 'gitlab'); assert.equal(gl.repo, 'group/sub/shop'); assert.equal(gl.number, 7); assert.equal(gl.api, 'https://gitlab.com/api/v4');
  for (const bad of ['http://github.com/a/b/pull/1', 'https://github.com/a/b/issues/1', 'https://u:p@github.com/a/b/pull/1', 'nonsense']) assert.equal(S.parsePr(bad), null, bad);
});

test('the comment: verdict, phases in English, confirmed defects, the rejected count and a link; Jira gets its own bold', () => {
  const md = S.summary(caseView(), { defects: DEFECTS, link: 'https://qa.example.com/#fulltest' });
  assert.match(md, /^\*\*Flawtrace Full test\*\*: 1 confirmed defect$/m);
  assert.match(md, /- API track: done, FAILED, 2 error\(s\)/);
  assert.doesNotMatch(md, /Whitebox|UI track/, 'skipped phases are left out');
  assert.match(md, /- \[API\] A negative quantity is accepted \(SHOP-40\)/);
  assert.match(md, /1 result was judged by the tester as not a defect/);
  assert.match(md, /Details: https:\/\/qa\.example\.com\/#fulltest/);
  assert.match(S.summary(caseView(), { defects: DEFECTS, flavor: 'jira' }), /^\*Flawtrace Full test\*: /);
  assert.equal(S.verdictOf(caseView({ confirm: { status: 'done', auto: true, items: [] } }), []), 'Passed: nothing failed');
  assert.match(S.verdictOf(caseView({ status: 'waiting' }), []), /waiting for the tester/);
});

test('posting to Jira comments on the issue of the ticket; without a key or without Jira it says why', async () => {
  const { s, comments } = rig();
  assert.equal(s.view('c1').jira.key, 'SHOP-12'); assert.equal(s.view('c1').jira.ready, true);
  const r = await s.share('c1', { jira: true });
  assert.equal(r.jira.ok, true); assert.equal(r.jira.url, 'https://acme.atlassian.net/browse/SHOP-12');
  assert.equal(comments[0].key, 'SHOP-12'); assert.match(comments[0].body, /^\*Flawtrace Full test\*/);
  assert.equal(s.view('c1').posted.jira.key, 'SHOP-12');

  const noKey = rig({ view: caseView({ ticket: 'Discount code on the cart' }) });
  assert.match((await noKey.s.share('c1', { jira: true })).jira.error, /no Jira key/);
  assert.match((await rig({ jira: false }).s.share('c1', { jira: true })).jira.error, /Jira is not connected/);
  await assert.rejects(rig({ view: caseView({ status: 'running' }) }).s.share('c1', { jira: true }), /still running/);
  await assert.rejects(rig({ view: caseView({ sample: true }) }).s.share('c1', { jira: true }), /sample data/);
  await assert.rejects(s.share('c1', {}), /Choose where to post/);
});

test('posting to a GitHub pull request adds one comment, and posting again edits it; GitLab gets a note; no token says where to add one', async () => {
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, method: o.method, auth: o.headers.authorization || o.headers['private-token'], body: JSON.parse(o.body).body }); return { ok: true, status: o.method === 'POST' ? 201 : 200, json: async () => ({ id: 77, html_url: 'https://github.com/acme/shop/pull/12#issuecomment-77' }) }; };
  const { s } = rig({ fetchImpl });
  const one = await s.share('c1', { pr: 'https://github.com/acme/shop/pull/12' });
  assert.equal(one.pr.ok, true); assert.equal(one.pr.edited, false);
  assert.deepEqual([calls[0].url, calls[0].method, calls[0].auth], ['https://api.github.com/repos/acme/shop/issues/12/comments', 'POST', 'Bearer tok']);
  assert.match(calls[0].body, /^\*\*Flawtrace Full test\*\*/);
  const two = await s.share('c1', { pr: 'https://github.com/acme/shop/pull/12' });
  assert.equal(two.pr.edited, true);
  assert.deepEqual([calls[1].url, calls[1].method], ['https://api.github.com/repos/acme/shop/issues/comments/77', 'PATCH']);
  assert.equal(s.view('c1').prUrl, 'https://github.com/acme/shop/pull/12');

  const gl = rig({ fetchImpl });
  await gl.s.share('c1', { pr: 'https://gitlab.com/group/shop/-/merge_requests/7' });
  assert.deepEqual([calls[2].url, calls[2].auth], ['https://gitlab.com/api/v4/projects/group%2Fshop/merge_requests/7/notes', 'tok']);

  const denied = rig({ fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }) });
  assert.match((await denied.s.share('c1', { pr: 'https://github.com/acme/shop/pull/12' })).pr.error, /cannot comment/);
  assert.match((await rig({ token: '', fetchImpl }).s.share('c1', { pr: 'https://github.com/acme/shop/pull/12' })).pr.error, /No token for github\.com/);
  assert.match((await rig({ fetchImpl }).s.share('c1', { pr: 'https://example.com/x' })).pr.error, /address of a pull request/);
});

test('a token for a repository address: its own under Sources, else the Git account of the same host', () => {
  const src = require('../lib/sources');
  const c = { repos: [{ url: 'https://github.com/acme/shop.git', token: 'repo-tok' }], git: { provider: 'github', url: '', token: 'acct-tok' } };
  assert.equal(src.gitTokenFor('https://github.com/acme/shop', c), 'repo-tok');
  assert.equal(src.gitTokenFor('https://github.com/acme/other', c), 'acct-tok');
  assert.equal(src.gitTokenFor('https://gitlab.com/acme/other', c), '');
});
