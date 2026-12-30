// qa-git.sh prepare: which commits are "the change of the ticket". An agent reviews exactly the diff it gets here, so a wrong
// range is a review of somebody else's work, or of nothing. Each case is a small repository in a state testers meet.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'qa-git.sh').split(path.sep).join('/');
const skip = spawnSync('bash', ['-c', 'git --version'], { stdio: 'ignore' }).status === 0 ? false : 'bash or git is not installed';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-change-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

let day = 0;
/** A repository with one commit (limit.txt "limit = 5"), and the few things the cases do to it. */
function repo(dir, main = 'main') {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a) => {
    const at = new Date(Date.UTC(2026, 0, 1, 12) + day * 864e5).toISOString();
    return execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: dir, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } }).toString().trim();
  };
  const r = {
    dir, g,
    commit: (file, text, message) => { day++; fs.writeFileSync(path.join(dir, file), text + '\n'); g('add', '.'); g('commit', '-qm', message); return r; },
    on: (branch) => { g('switch', '-q', branch); return r; },
    branch: (name, from) => { g('switch', '-qc', name, ...(from ? [from] : [])); return r; },
    merge: (branch, message, { keep = true } = {}) => { day++; g('merge', '-q', '--no-ff', '-m', message, branch); if (!keep) g('branch', '-qD', branch); return r; },
  };
  g('init', '-q', '-b', main);
  return r;
}
const started = (name, main) => repo(path.join(root, 'servers', name), main).commit('limit.txt', 'limit = 5', 'start').commit('other.txt', 'start', 'other');

/** Clones the repository as the app does, prepares ABC-1 in it and returns what the agent gets. */
function prepare(r, { ref = '', key = 'ABC-1' } = {}) {
  const name = path.basename(r.dir), repos = path.join(root, 'repos'), work = path.join(root, 'work', name + Math.random().toString(36).slice(2, 7));
  if (!fs.existsSync(path.join(repos, name))) execFileSync('git', ['clone', '-q', r.dir, path.join(repos, name)], { stdio: 'pipe' });
  const p = spawnSync('bash', [SCRIPT, 'prepare', name, key, work.split(path.sep).join('/'), ...(ref ? [ref] : [])], { encoding: 'utf8', env: { ...process.env, QA_REPOS_DIR: repos.split(path.sep).join('/') } });
  assert.equal(p.status, 0, p.stderr);
  const line = (k) => (new RegExp(`^${k}=(.*)$`, 'm').exec(p.stdout) || [])[1] || '';
  const diff = path.join(work, 'ABC-1.diff');
  const code = (d) => (fs.existsSync(path.join(work, d, 'limit.txt')) ? fs.readFileSync(path.join(work, d, 'limit.txt'), 'utf8').trim() : null);
  return { mode: line('MODE'), base: line('BASE'), branch: line('BRANCH'), note: line('NOTE'), also: line('ALSO'),
    changed: fs.existsSync(diff) ? fs.readFileSync(diff, 'utf8').split('\n').filter((l) => /^[+-](?![+-])/.test(l)) : [], after: code('kod-po'), before: code('kod-przed') };
}
const RAISED = ['-limit = 5', '+limit = 10'];
const raise = (r, message = 'ABC-1 raise the limit') => r.commit('limit.txt', 'limit = 10', message);

test('a branch that is not merged yet: its own commits, not what others did on main', { skip }, () => {
  const r = started('open').branch('feature/ABC-1-limit'); raise(r).on('main').commit('other.txt', 'colleague', 'XYZ-9 other work');
  const p = prepare(r);
  assert.deepEqual([p.mode, p.base, p.branch, p.changed, p.before, p.after], ['whitebox', 'main', 'feature/ABC-1-limit', RAISED, 'limit = 5', 'limit = 10']);
  assert.equal(p.note + p.also, '');
});

test('a merged branch that still exists on the server is not an empty change', { skip }, () => {
  const r = started('merged').branch('feature/ABC-1-limit'); raise(r).on('main').commit('other.txt', 'colleague', 'XYZ-9 other work')
    .merge('feature/ABC-1-limit', 'Merge pull request #7 from acme/limit').commit('other.txt', 'later', 'XYZ-10 later');
  const p = prepare(r);
  assert.deepEqual([p.mode, p.changed, p.before, p.after], ['whitebox', RAISED, 'limit = 5', 'limit = 10']);
  assert.match(p.note, /feature\/ABC-1-limit is already merged into main/);
});

test('merged with main brought into the branch on the way: only the work of the branch', { skip }, () => {
  const r = started('back').branch('feature/ABC-1-limit'); raise(r).on('main').commit('other.txt', 'colleague', 'XYZ-9 other work');
  r.on('feature/ABC-1-limit').merge('main', "Merge branch 'main' into feature/ABC-1-limit").commit('more.txt', 'new', 'ABC-1 second part');
  r.on('main').merge('feature/ABC-1-limit', 'Merge pull request #7 from acme/raise', { keep: false });
  const p = prepare(r); // the branch is gone and the merge has no key: its commits have it
  assert.deepEqual([p.mode, p.branch, p.changed], ['whitebox', '', [...RAISED, '+new']]);
});

test('merged by fast-forward: all commits of the ticket, no others', { skip }, () => {
  const r = started('ff').branch('feature/ABC-1-limit'); raise(r).commit('more.txt', 'new', 'ABC-1 second part').on('main');
  r.g('merge', '-q', '--ff-only', 'feature/ABC-1-limit'); r.commit('other.txt', 'later', 'XYZ-10 later');
  assert.deepEqual(prepare(r).changed, [...RAISED, '+new']);
});

test('merged into develop only, or a hotfix made from main: compared with the right one', { skip }, () => {
  const flow = started('flow').branch('develop').commit('other.txt', 'unreleased', 'XYZ-1 unreleased').branch('feature/ABC-1-limit');
  raise(flow).on('develop').merge('feature/ABC-1-limit', "Merge branch 'feature/ABC-1-limit' into 'develop'").on('main');
  let p = prepare(flow);
  assert.deepEqual([p.mode, p.base, p.changed], ['whitebox', 'develop', RAISED]);
  const fix = started('hotfix').branch('develop').commit('other.txt', 'unreleased', 'XYZ-1 unreleased').on('main').commit('release.txt', '1.1', 'release 1.1').branch('hotfix/ABC-1-limit');
  raise(fix).on('main');
  p = prepare(fix);
  assert.deepEqual([p.mode, p.base, p.changed], ['whitebox', 'main', RAISED]);
});

test('a repository whose main branch has another name', { skip }, () => {
  const r = started('trunk', 'trunk').branch('feature/ABC-1-limit'); raise(r).on('trunk');
  const p = prepare(r);
  assert.deepEqual([p.mode, p.base, p.changed], ['whitebox', 'trunk', RAISED]);
  const bare = prepare(started('trunk2', 'trunk'));
  assert.deepEqual([bare.mode, bare.base, bare.after], ['static', 'trunk', 'limit = 5']);
});

test('ABC-1 is not ABC-12: the change of the other ticket is never shown', { skip }, () => {
  const r = started('prefix').branch('feature/ABC-1-limit'); raise(r, 'raise the limit').on('main').merge('feature/ABC-1-limit', "Merge branch 'feature/ABC-1-limit'", { keep: false });
  r.branch('feature/ABC-12-other').commit('other.txt', 'twelve', 'ABC-12 other').on('main').merge('feature/ABC-12-other', "Merge branch 'feature/ABC-12-other'", { keep: false });
  assert.deepEqual(prepare(r).changed, RAISED);
  const only = started('prefix-only').commit('other.txt', 'twelve', 'ABC-12 other');
  assert.equal(prepare(only).mode, 'static');
});

test('the key in small letters in the name of the branch', { skip }, () => {
  const r = started('lower').branch('feature/abc-1-limit'); raise(r, 'raise the limit').on('main');
  const p = prepare(r);
  assert.deepEqual([p.mode, p.branch, p.changed], ['whitebox', 'feature/abc-1-limit', RAISED]);
});

test('a branch with nothing committed on it: no change, and it is said', { skip }, () => {
  const r = started('fresh').commit('other.txt', 'colleague', 'XYZ-9 other work'); r.g('branch', 'feature/ABC-1-limit');
  const p = prepare(r);
  assert.deepEqual([p.mode, p.changed, p.after], ['static', [], 'limit = 5']);
  assert.match(p.note, /no change of its own/);
});

test('several branches or merges of one ticket: the newest is shown and the others are named', { skip }, () => {
  const two = started('two').branch('bugfix/ABC-1-first-try').commit('limit.txt', 'limit = 7', 'ABC-1 first try').on('main').branch('feature/ABC-1-limit'); raise(two).on('main');
  let p = prepare(two);
  assert.deepEqual([p.branch, p.changed], ['feature/ABC-1-limit', RAISED]);
  const range = /bugfix\/ABC-1-first-try ([0-9a-f]+\.\.[0-9a-f]+)/.exec(p.also);
  assert.ok(range, p.also);
  assert.deepEqual(prepare(two, { ref: range[1] }).changed, ['-limit = 5', '+limit = 7'], 'the range that was named prepares the other one');

  const rounds = started('rounds').branch('feature/ABC-1-limit'); raise(rounds).on('main').merge('feature/ABC-1-limit', "Merge branch 'feature/ABC-1-limit'", { keep: false })
    .branch('feature/ABC-1-text').commit('text.txt', 'text', 'ABC-1 text').on('main').merge('feature/ABC-1-text', "Merge branch 'feature/ABC-1-text'", { keep: false });
  p = prepare(rounds);
  assert.deepEqual(p.changed, ['+text']);
  const first = /([0-9a-f]{7,}) Merge branch 'feature\/ABC-1-limit'/.exec(p.also);
  assert.ok(first, p.also);
  assert.deepEqual(prepare(rounds, { ref: first[1] }).changed, RAISED);
});

test('squashed: the squash commit is the change, and it is not named a second time while the branch exists', { skip }, () => {
  const r = started('squash').branch('feature/ABC-1-limit'); raise(r).on('main'); r.g('merge', '-q', '--squash', 'feature/ABC-1-limit'); r.g('commit', '-qm', 'ABC-1 raise the limit (#12)');
  let p = prepare(r);
  assert.deepEqual([p.mode, p.changed, p.also], ['whitebox', RAISED, '']);
  const gone = started('squashed'); raise(gone, 'ABC-1 raise the limit (#12)').commit('other.txt', 'colleague', 'XYZ-9 other work');
  p = prepare(gone);
  assert.deepEqual([p.mode, p.branch, p.changed], ['whitebox', '', RAISED]);
});

test('merged into an integration branch first: the merge of the ticket, not the whole release', { skip }, () => {
  const r = started('integration').branch('next').commit('other.txt', 'eleven', 'XYZ-11 other').branch('feature/ABC-1-limit'); raise(r)
    .on('next').merge('feature/ABC-1-limit', "Merge branch 'feature/ABC-1-limit' into next", { keep: false }).commit('other.txt', 'twelve', 'XYZ-12 other').on('main').merge('next', 'Release 1.1', { keep: false });
  assert.deepEqual(prepare(r).changed, RAISED);
});

test('the first commit of a new service is a change too', { skip }, () => {
  const r = repo(path.join(root, 'servers', 'first')).commit('limit.txt', 'limit = 10', 'ABC-1 new service').commit('other.txt', 'x', 'XYZ-2 later');
  assert.deepEqual([prepare(r).mode, prepare(r).changed], ['whitebox', ['+limit = 10']]);
  assert.deepEqual(prepare(r, { ref: r.g('rev-list', '--max-parents=0', 'HEAD') }).changed, ['+limit = 10']);
});

test('nothing to compare with: the code of the only branch, and what to do', { skip }, () => {
  const p = prepare(started('alone', 'feature/ABC-1-limit'));
  assert.deepEqual([p.mode, p.after], ['static', 'limit = 5']);
  assert.match(p.note, /no other branch to compare/);
});
