// The CI client on Bitbucket Pipelines, Azure Pipelines and Jenkins: which pull request it is, one comment kept up to
// date there (against local fakes of the Bitbucket and Azure DevOps APIs), and the review as JUnit for the test views.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const ci = require('../lib/flawtrace-ci');

const MARK = '<!-- flawtrace-review -->';
const KEYS = ['GITHUB_ACTIONS', 'GITLAB_CI', 'BITBUCKET_BUILD_NUMBER', 'BITBUCKET_PR_ID', 'BITBUCKET_REPO_FULL_NAME', 'BITBUCKET_COMMIT', 'BITBUCKET_PR_DESTINATION_BRANCH', 'BITBUCKET_TOKEN', 'BITBUCKET_API_URL',
  'TF_BUILD', 'SYSTEM_PULLREQUEST_PULLREQUESTID', 'SYSTEM_PULLREQUEST_TARGETBRANCH', 'BUILD_REPOSITORY_NAME', 'SYSTEM_ACCESSTOKEN', 'SYSTEM_COLLECTIONURI', 'SYSTEM_TEAMPROJECT', 'BUILD_REPOSITORY_ID',
  'JENKINS_URL', 'CHANGE_ID', 'CHANGE_URL', 'CHANGE_TARGET', 'GIT_URL', 'GIT_COMMIT', 'FLAWTRACE_BASE'];
function withEnv(vars, fn) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, vars);
  const done = () => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };
  try { const r = fn(); if (r && r.then) return r.finally(done); done(); return r; } catch (e) { done(); throw e; }
}
function fake(handler) {
  const calls = [];
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => { const c = { method: q.method, url: q.url, auth: q.headers.authorization, body: b ? JSON.parse(b) : null }; calls.push(c); const [code, out] = handler(c, calls); r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(out || {})); }); });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, calls, base: 'http://127.0.0.1:' + srv.address().port })));
}

test('which pull request: Bitbucket, Azure, and Jenkins building a GitHub or Bitbucket pull request', () => {
  withEnv({ BITBUCKET_BUILD_NUMBER: '7', BITBUCKET_PR_ID: '12', BITBUCKET_REPO_FULL_NAME: 'acme/shop', BITBUCKET_COMMIT: 'abc', BITBUCKET_PR_DESTINATION_BRANCH: 'main' }, () => {
    const c = ci.context();
    assert.deepEqual([c.provider, c.pr, c.repo, c.base, c.blobUrl], ['bitbucket', '12', 'acme/shop', 'origin/main', 'https://bitbucket.org/acme/shop/src/abc/']);
  });
  withEnv({ TF_BUILD: 'True', SYSTEM_PULLREQUEST_PULLREQUESTID: '33', SYSTEM_PULLREQUEST_TARGETBRANCH: 'refs/heads/main', BUILD_REPOSITORY_NAME: 'shop' }, () => {
    const c = ci.context(); assert.deepEqual([c.provider, c.pr, c.base], ['azure', '33', 'origin/main']);
  });
  withEnv({ JENKINS_URL: 'https://ci/', CHANGE_ID: '5', CHANGE_URL: 'https://github.com/acme/shop/pull/5', CHANGE_TARGET: 'main', GIT_COMMIT: 'abc' }, () => {
    assert.deepEqual(ci.context().via, { kind: 'github', repo: 'acme/shop', pr: '5' });
  });
  withEnv({ JENKINS_URL: 'https://ci/', CHANGE_ID: '9', CHANGE_URL: 'https://bitbucket.org/acme/shop/pull-requests/9', GIT_COMMIT: 'abc' }, () => {
    assert.deepEqual(ci.context().via, { kind: 'bitbucket', repo: 'acme/shop', pr: '9' });
  });
  withEnv({ JENKINS_URL: 'https://ci/', GIT_COMMIT: 'abc' }, () => { assert.equal(ci.context().via, undefined, 'a branch build: no pull request to comment on'); });
});

test('Bitbucket: the first run posts the comment, the next one updates it', async () => {
  const f = await fake((c, all) => {
    if (c.method === 'GET') return [200, { values: all.some((x) => x.method === 'POST') ? [{ id: 1, content: { raw: 'other' } }, { id: 77, content: { raw: MARK + ' old' } }] : [{ id: 1, content: { raw: 'other' } }] }];
    return [c.method === 'POST' ? 201 : 200, {}];
  });
  try {
    await withEnv({ BITBUCKET_TOKEN: 'bb-tok', BITBUCKET_API_URL: f.base }, async () => {
      await ci.bitbucketComment('acme/shop', '12', MARK + ' first');
      await ci.bitbucketComment('acme/shop', '12', MARK + ' second');
    });
    const w = f.calls.filter((c) => c.method !== 'GET');
    assert.deepEqual(w.map((c) => [c.method, c.url]), [['POST', '/repositories/acme/shop/pullrequests/12/comments'], ['PUT', '/repositories/acme/shop/pullrequests/12/comments/77']]);
    assert.equal(w[1].body.content.raw, MARK + ' second'); assert.equal(w[0].auth, 'Bearer bb-tok');
    const before = f.calls.length;
    await withEnv({ BITBUCKET_API_URL: f.base }, () => ci.bitbucketComment('acme/shop', '12', MARK));
    assert.equal(f.calls.length, before, 'no token: nothing is sent');
  } finally { f.srv.close(); }
});

test('Azure Repos: one thread, active while the review fails and closed when it passes', async () => {
  const f = await fake((c, all) => {
    if (c.method === 'GET') return [200, { value: all.some((x) => x.method === 'POST') ? [{ id: 40, comments: [{ id: 1, content: MARK + ' old' }] }] : [] }];
    return [200, {}];
  });
  try {
    const vars = { SYSTEM_ACCESSTOKEN: 'az-tok', SYSTEM_COLLECTIONURI: f.base + '/acme/', SYSTEM_TEAMPROJECT: 'Shop Team', BUILD_REPOSITORY_ID: 'repo-1' };
    await withEnv(vars, async () => {
      await ci.azureComment({ pr: '33' }, MARK + ' fail', 'fail');
      await ci.azureComment({ pr: '33' }, MARK + ' pass', 'pass');
    });
    const w = f.calls.filter((c) => c.method !== 'GET');
    const base = '/acme/Shop%20Team/_apis/git/repositories/repo-1/pullRequests/33/threads';
    assert.deepEqual(w.map((c) => [c.method, c.url]), [['POST', base + '?api-version=7.1'], ['PATCH', base + '/40/comments/1?api-version=7.1'], ['PATCH', base + '/40?api-version=7.1']]);
    assert.equal(w[0].body.status, 'active'); assert.equal(w[0].body.comments[0].content, MARK + ' fail');
    assert.equal(w[1].body.content, MARK + ' pass'); assert.deepEqual(w[2].body, { status: 'closed' });
    assert.equal(w[0].auth, 'Bearer az-tok');
  } finally { f.srv.close(); }
});

test('JUnit of the review: findings at or above the threshold fail, below it pass with a note, an empty review passes', () => {
  const r = { failOn: 'major', verdict: 'fail', findings: [
    { severity: 'critical', title: 'Discount applied twice', file: 'src/cart.js', line: 40, detail: 'a & b < c' },
    { severity: 'minor', title: 'Name of a variable', file: 'src/cart.js', line: 9, detail: 'rename it' }] };
  const x = ci.junitOf(r);
  assert.match(x, /<testsuite name="Flawtrace change review" tests="2" failures="1" errors="0">/);
  assert.match(x, /classname="src.cart.js" name="critical: Discount applied twice \(line 40\)"><failure message="Discount applied twice" type="critical">a &amp; b &lt; c<\/failure>/);
  assert.match(x, /name="minor: Name of a variable \(line 9\)"><system-out>rename it<\/system-out>/);
  assert.match(ci.junitOf({ failOn: 'critical', verdict: 'pass', findings: [] }), /tests="1" failures="0" errors="0">\n  <testcase classname="flawtrace" name="change review: nothing risky/);
  assert.match(ci.junitOf({ failOn: 'critical', verdict: 'incomplete', modelError: 'timeout', findings: [] }), /errors="1"[\s\S]*<error message="timeout"\/>/);
});
