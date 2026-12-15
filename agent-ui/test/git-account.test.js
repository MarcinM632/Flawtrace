// The Git account in Sources: one GitHub or GitLab token for the private repositories on its server, the list of
// repositories it can read, and the refresh of the repositories right before an agent reads code.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-gitacct-'));
process.env.QA_DATA_DIR = dir;
process.env.QA_SOURCES_FILE = path.join(dir, 'sources.json');
for (const k of ['GIT_PROVIDER', 'GIT_URL', 'GIT_TOKEN']) delete process.env[k];
const src = require('../lib/sources');

const fakeFetch = (pages, seen) => async (url, opts) => {
  seen.push({ url, headers: opts.headers });
  const u = new URL(url);
  const page = Number(u.searchParams.get('page')) || 1;
  const body = pages[page - 1] || [];
  return { ok: true, status: 200, json: async () => body };
};

test('git account: saved with a masked token, used for repositories on its server only', () => {
  const v = src.save({ git: { provider: 'github', url: '', token: 'ghp_secret' } });
  assert.equal(v.git.provider, 'github');
  assert.equal(v.git.token, '********', 'the token never goes back to the browser');
  // A masked token keeps the stored one.
  src.save({ git: { provider: 'github', url: '', token: '********' } });
  assert.equal(src.read().git.token, 'ghp_secret');
  assert.equal(src.repoToken({ url: 'https://github.com/acme/shop.git' }), 'ghp_secret');
  assert.equal(src.repoToken({ url: 'https://gitlab.com/acme/shop.git' }), '', 'another server gets no token');
  assert.equal(src.repoToken({ url: 'https://github.com/acme/shop.git', token: 'own' }), 'own', 'a repository token wins');
  src.save({ repos: [{ name: 'shop', url: 'https://github.com/acme/shop.git' }] });
  const r = src.repoList()[0];
  assert.equal(r.private, true);
  assert.equal(r.viaAccount, true);
  assert.equal(r.token, undefined);
  assert.throws(() => src.save({ git: { provider: 'gitlab', url: 'https://user:pw@gitlab.example.com' } }), /no login/);
  // Not connected: the account is cleared.
  src.save({ git: { provider: '' }, repos: [] });
  assert.deepEqual(src.read().git, { provider: '', url: '', token: '' });
});

test('git account: GitHub and GitLab repository lists, paged, with clear errors', async () => {
  src.save({ git: { provider: 'github', url: '', token: 'ghp_x' } });
  const seen = [];
  const full = Array.from({ length: 100 }, (_, i) => ({ full_name: `acme/r${i}`, clone_url: `https://github.com/acme/r${i}.git`, default_branch: 'main', private: i % 2 === 0, pushed_at: '2026-12-01T00:00:00Z' }));
  const list = await src.gitAccountRepos({ fetchImpl: fakeFetch([full, [{ full_name: 'acme/last', clone_url: 'https://github.com/acme/last.git', default_branch: 'dev', private: false }]], seen) });
  assert.equal(list.length, 101);
  assert.deepEqual(list[100], { name: 'acme/last', url: 'https://github.com/acme/last.git', branch: 'dev', private: false, updated: '' });
  assert.match(seen[0].url, /^https:\/\/api\.github\.com\/user\/repos\?/);
  assert.equal(seen[0].headers.Authorization, 'Bearer ghp_x');

  src.save({ git: { provider: 'github', url: 'https://ghe.example.com', token: 'ghe' } });
  const s2 = [];
  await src.gitAccountRepos({ fetchImpl: fakeFetch([[]], s2) });
  assert.match(s2[0].url, /^https:\/\/ghe\.example\.com\/api\/v3\/user\/repos/, 'Enterprise API path');

  src.save({ git: { provider: 'gitlab', url: 'https://gitlab.example.com/', token: 'glpat' } });
  const s3 = [];
  const gl = await src.gitAccountRepos({ fetchImpl: fakeFetch([[{ path_with_namespace: 'team/api', http_url_to_repo: 'https://gitlab.example.com/team/api.git', default_branch: 'main', visibility: 'private', last_activity_at: '2026-11-30T10:00:00Z' }]], s3) });
  assert.deepEqual(gl, [{ name: 'team/api', url: 'https://gitlab.example.com/team/api.git', branch: 'main', private: true, updated: '2026-11-30T10:00:00Z' }]);
  assert.match(s3[0].url, /^https:\/\/gitlab\.example\.com\/api\/v4\/projects\?membership=true/);
  assert.equal(s3[0].headers['PRIVATE-TOKEN'], 'glpat');
  assert.equal(src.repoToken({ url: 'https://gitlab.example.com/team/api.git' }), 'glpat');

  await assert.rejects(src.gitAccountRepos({ fetchImpl: async () => ({ ok: false, status: 401 }) }), /not accepted/);
  await assert.rejects(src.gitAccountRepos({ fetchImpl: async () => ({ ok: false, status: 403 }) }), /read_api/);
  src.save({ git: { provider: '' } });
  await assert.rejects(src.gitAccountRepos({ fetchImpl: fakeFetch([[]], []) }), /Connect a GitHub or GitLab account/);
});

test('repositories are refreshed before a code-reading run, at most once in the window', async () => {
  assert.deepEqual(await src.refreshRepos(), [], 'nothing to do without remote repositories');
  const origin = path.join(dir, 'origin');
  const g = (...a) => execFileSync('git', a, { cwd: origin, stdio: 'pipe' });
  fs.mkdirSync(origin);
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(origin, 'a.txt'), '1'); g('add', '.'); g('commit', '-qm', 'first');
  src.save({ repos: [{ name: 'local-origin', url: 'file://' + origin }] });
  const first = await src.refreshRepos({ maxAgeMs: 60000 });
  assert.equal(first.length, 1);
  assert.equal(first[0].ok, true, JSON.stringify(first));
  assert.match(first[0].message, /first/);
  fs.writeFileSync(path.join(origin, 'a.txt'), '2'); g('commit', '-qam', 'second');
  const cached = await src.refreshRepos({ maxAgeMs: 60000 });
  assert.match(cached[0].message, /first/, 'within the window the last sync is reused');
  const again = await src.refreshRepos({ maxAgeMs: 0 });
  assert.match(again[0].message, /second/, 'after the window the repository is fetched again');
  src.save({ repos: [] });
});
