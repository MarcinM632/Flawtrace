// A repository connected as a folder on this disk. qa-git.sh looks for repositories by name in the app's own folder, so the
// app keeps a copy there; without it the folder was "connected" and no agent could find a change in it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-folder-')));
process.env.QA_DATA_DIR = path.join(root, 'data');
process.env.QA_SOURCES_FILE = path.join(root, 'data', 'sources.json');
fs.mkdirSync(process.env.QA_DATA_DIR);
const src = require('../lib/sources');
const REPOS = path.join(process.env.QA_DATA_DIR, 'repos');
const SCRIPT = path.join(__dirname, '..', 'qa-git.sh').split(path.sep).join('/');
const skip = spawnSync('bash', ['-c', 'git --version'], { stdio: 'ignore' }).status === 0 ? false : 'bash or git is not installed';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

let day = 0;
const git = (dir, ...a) => {
  const at = new Date(Date.UTC(2026, 0, 1, 12) + day * 864e5).toISOString();
  return execFileSync('git', ['-c', 'core.autocrlf=false', '-C', dir, ...a], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } }).toString().trim();
};
const commit = (dir, file, text, message) => { day++; fs.writeFileSync(path.join(dir, file), text + '\n'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', message); };
const make = (name, main = 'main') => { const d = path.join(root, name); fs.mkdirSync(d, { recursive: true }); git(d, 'init', '-q', '-b', main); commit(d, 'limit.txt', 'limit = 5', 'start'); return d; };
const clone = (from, name) => { const d = path.join(root, name); execFileSync('git', ['clone', '-q', from, d], { stdio: 'pipe' }); return d; };
const qa = (...a) => spawnSync('bash', [SCRIPT, ...a], { encoding: 'utf8', env: { ...process.env, QA_REPOS_DIR: REPOS.split(path.sep).join('/') } });
const prepare = (name) => {
  const work = path.join(root, 'work', name + '-' + (++day));
  const p = qa('prepare', name, 'ABC-1', work.split(path.sep).join('/'));
  const line = (k) => (new RegExp(`^${k}=(.*)$`, 'm').exec(p.stdout) || [])[1] || '', diff = path.join(work, 'ABC-1.diff');
  return { status: p.status, err: p.stderr, mode: line('MODE'), base: line('BASE'), branch: line('BRANCH'), changed: fs.existsSync(diff) ? fs.readFileSync(diff, 'utf8').split('\n').filter((l) => /^[+-](?![+-])/.test(l)) : [] };
};
/** Every file of a folder, .git included, with its content and time: what "the folder is not touched" means. */
const state = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => { const p = path.join(dir, f), s = fs.statSync(p); return s.isDirectory() ? f : [f, s.mtimeMs, crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')].join(' '); });
const connect = async (repos) => { src.save({ repos }); return src.refreshRepos(); };

test('a folder that was never on a server: agents find, search and prepare the change in it, and it stays as it was', { skip }, async () => {
  const dir = make('own');
  git(dir, 'switch', '-qc', 'feature/ABC-1-limit'); commit(dir, 'limit.txt', 'limit = 10', 'ABC-1 raise the limit');
  fs.utimesSync(path.join(dir, 'limit.txt'), new Date(), new Date()); // git would refresh its index for this file
  const before = state(dir);
  const [r] = await connect([{ name: 'own', url: dir }]);
  assert.deepEqual([r.ok, /ABC-1 raise the limit/.test(r.message), r.note], [true, true, undefined]);
  const p = prepare('own');
  assert.equal(p.status, 0, p.err);
  assert.deepEqual([p.mode, p.base, p.branch, p.changed], ['whitebox', 'main', 'feature/ABC-1-limit', ['-limit = 5', '+limit = 10']]);
  assert.match(qa('find', 'limit').stdout, /== own/);
  assert.match(qa('refs', 'limit = ').stdout, /own:limit\.txt:1:limit = 5/);
  assert.deepEqual(state(dir), before, 'the folder of the user was written to');

  // What agents are told is the copy: every tool works there (qa-git.sh refuses a folder outside of it).
  const [l] = src.repoList();
  assert.deepEqual([l.path, l.copy, src.agentPath(l)], [dir, path.join(REPOS, 'own'), path.join(REPOS, 'own')].map((x) => x.split(path.sep).join('/')));
  assert.match(src.brief('static'), new RegExp(`own at "${path.join(REPOS, 'own').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}"`));
  assert.equal(JSON.parse(src.mcpServers({}).sources.env.QA_REPOS)[0].path, src.agentPath(l));
  assert.equal(fs.readFileSync(path.join(REPOS, 'own', 'limit.txt'), 'utf8').trim(), 'limit = 10', 'the files are those the folder has checked out');
  assert.equal(qa('git', '-C', path.join(REPOS, 'own'), 'log', '--oneline', '-1').status, 0);
});

test('a commit made a moment ago is seen by the next run, without waiting for the pause between fetches', { skip }, async () => {
  const dir = path.join(root, 'own');
  await src.refreshRepos();
  commit(dir, 'more.txt', 'new', 'ABC-1 second part');
  assert.equal(src.refreshDue(), true);
  const [r] = await src.refreshRepos();
  assert.match(r.message, /ABC-1 second part/);
  assert.deepEqual(prepare('own').changed, ['-limit = 5', '+limit = 10', '+new']);
});

test('a folder cloned long ago: the branches of its server count, and an old main does not add the work of others', { skip }, async () => {
  const server = make('server'), dir = clone(server, 'stale'), mine = clone(server, 'mine');
  commit(server, 'other.txt', 'colleague', 'XYZ-9 other work'); commit(server, 'third.txt', 'more', 'XYZ-10 more');
  git(server, 'switch', '-qc', 'feature/ABC-1-limit'); commit(server, 'limit.txt', 'limit = 10', 'ABC-1 raise the limit'); git(server, 'switch', '-q', 'main');
  git(dir, 'fetch', '-q'); git(mine, 'fetch', '-q');
  git(mine, 'switch', '-qc', 'fix/ABC-1-mine', 'origin/main'); commit(mine, 'limit.txt', 'limit = 12', 'ABC-1 my way');
  fs.writeFileSync(path.join(mine, 'limit.txt'), 'limit = 13\n');
  const [a, b] = await connect([{ name: 'stale', url: dir }, { name: 'mine', url: mine }]);
  assert.match(a.note, /own main is 2 commits behind its server/);
  assert.match(b.note, /1 changed file is not committed/);
  let p = prepare('stale'); // only fetched, never checked out
  assert.deepEqual([p.mode, p.base, p.branch, p.changed], ['whitebox', 'on-server/main', 'on-server/feature/ABC-1-limit', ['-limit = 5', '+limit = 10']]);
  p = prepare('mine');
  assert.deepEqual([p.base, p.branch, p.changed], ['on-server/main', 'fix/ABC-1-mine', ['-limit = 5', '+limit = 12']]);
  // Merged on the server and deleted there; the folder only fetched.
  day++; git(server, 'merge', '-q', '--no-ff', '-m', "Merge branch 'feature/ABC-1-limit'", 'feature/ABC-1-limit'); git(server, 'branch', '-qD', 'feature/ABC-1-limit');
  git(dir, 'fetch', '-q', '--prune');
  await src.refreshRepos();
  p = prepare('stale');
  assert.deepEqual([p.mode, p.base, p.branch, p.changed], ['whitebox', 'on-server/main', '', ['-limit = 5', '+limit = 10']]);
});

test('the branch set in Sources is what agents read and compare with', { skip }, async () => {
  const dir = make('release'); git(dir, 'switch', '-qc', 'release/2'); commit(dir, 'limit.txt', 'limit = 7', 'release 2');
  git(dir, 'switch', '-qc', 'fix/ABC-1-limit'); commit(dir, 'limit.txt', 'limit = 10', 'ABC-1 raise the limit'); git(dir, 'switch', '-q', 'main');
  const [r] = await connect([{ name: 'release', url: dir, branch: 'release/2' }]);
  assert.match(r.message, /release 2/);
  assert.equal(fs.readFileSync(path.join(REPOS, 'release', 'limit.txt'), 'utf8').trim(), 'limit = 7');
  assert.match(qa('refs', 'limit = ').stdout, /release:limit\.txt:1:limit = 7/);
  assert.deepEqual([prepare('release').base, prepare('release').changed], ['release/2', ['-limit = 7', '+limit = 10']]);
  const [none] = await connect([{ name: 'release', url: dir, branch: 'nope' }]);
  assert.deepEqual([none.ok, none.message], [false, 'Branch not found.']);
});

test('a folder without git, or a part of a repository: read as files, and it is said what is missing', { skip }, async () => {
  const plain = path.join(root, 'plain'); fs.mkdirSync(plain); fs.writeFileSync(path.join(plain, 'a.txt'), 'x\n');
  const mono = make('mono'); fs.mkdirSync(path.join(mono, 'services', 'app'), { recursive: true }); commit(mono, 'services/app/a.txt', 'x', 'app');
  const [a, b] = await connect([{ name: 'plain', url: plain }, { name: 'part', url: path.join(mono, 'services', 'app') }]);
  assert.equal(a.ok && b.ok, true);
  assert.match(a.note, /not a git repository.*cannot find a change/);
  assert.match(b.note, /part of the repository .*mono: connect that folder instead/);
  const l = src.repoList();
  assert.deepEqual(l.map((r) => [r.ready, r.copy, src.agentPath(r) === r.path]), [[true, '', true], [true, '', true]]);
  assert.match(src.brief('static'), /plain at ".*plain" \(plain files without git/);
});

test('the name of a repository that was connected before: its copy is replaced, a folder at that place is never deleted', { skip }, async () => {
  const one = make('one'), two = make('two'); commit(two, 'limit.txt', 'limit = 99', 'two');
  await connect([{ name: 'app', url: one }]);
  await connect([{ name: 'app', url: two }]);
  assert.equal(fs.readFileSync(path.join(REPOS, 'app', 'limit.txt'), 'utf8').trim(), 'limit = 99');
  const inside = path.join(REPOS, 'inside'); fs.mkdirSync(inside); git(inside, 'init', '-q', '-b', 'main'); commit(inside, 'keep.txt', 'mine', 'mine');
  const [r] = await connect([{ name: 'inside', url: inside }]);
  assert.deepEqual([r.ok, r.message], [true, 'Local folder']);
  assert.equal(fs.readFileSync(path.join(inside, 'keep.txt'), 'utf8').trim(), 'mine');
  fs.mkdirSync(path.join(root, 'empty')); git(path.join(root, 'empty'), 'init', '-q');
  assert.deepEqual((await connect([{ name: 'empty', url: path.join(root, 'empty') }])).map((x) => [x.ok, x.message]), [[false, 'No commit yet.']]);
});

test('a folder and a repository on a server together: the server is asked again only after the pause', { skip }, async () => {
  const far = make('far'), near = make('near');
  await connect([{ name: 'far', url: 'file://' + far }, { name: 'near', url: near }]);
  await src.syncRepos();
  commit(far, 'limit.txt', 'limit = 6', 'far second'); commit(near, 'limit.txt', 'limit = 6', 'near second');
  let r = await src.refreshRepos();
  assert.deepEqual(r.map((x) => [x.name, x.message.replace(/^\w+ /, '')]), [['far', 'start'], ['near', 'near second']]);
  r = await src.refreshRepos({ maxAgeMs: 0 });
  assert.match(r[0].message, /far second/);
});
