// qa-git.sh git ...: the read-only wrapper must not run commands or read outside the connected repositories,
// whatever spelling of an option the agent uses (abbreviations, bundled short options, other remotes).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'qa-git.sh');
const hasTools = spawnSync('bash', ['-c', 'git --version'], { stdio: 'ignore' }).status === 0;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qagit-'));
  const repo = path.join(root, 'r');
  const g = (...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
  fs.mkdirSync(repo);
  g('init', '-q');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
  g('add', '.');
  g('-c', 'user.email=a@b', '-c', 'user.name=n', 'commit', '-qm', 'init');
  return { root, repo };
}
const run = (root, args) => spawnSync('bash', [SCRIPT, 'git', ...args], { encoding: 'utf8', env: { ...process.env, QA_REPOS_DIR: root } });

test('qa-git: options that run a command or read elsewhere are refused in every spelling', { skip: !hasTools }, () => {
  const { root, repo } = setup();
  const marker = path.join(root, 'ran');
  const refused = [
    ['grep', `-Otouch ${marker}`, 'hello'], ['grep', `-iOtouch ${marker}`, 'hello'], ['grep', `--open=touch ${marker}`, 'hello'],
    ['grep', `--open-files-in-pager=touch ${marker}`, 'hello'], ['fetch', '--upl=x', 'origin'], ['ls-remote', '-u', 'x', 'origin'],
    ['fetch', '/etc'], ['fetch', 'file:///etc'], ['ls-remote', 'ext::sh -c id'], ['diff', '--no-index', '/etc/hostname', 'a.txt'],
    ['log', `--out=${marker}`], ['log', '--output', marker], ['show', '--ext-diff'], ['cat-file', '--filters', 'HEAD:a.txt'],
  ];
  for (const a of refused) {
    const r = run(root, ['-C', repo, ...a]);
    assert.notEqual(r.status, 0, `allowed: ${a.join(' ')}`);
    assert.match(r.stderr, /qa-git:/, `not refused by the wrapper: ${a.join(' ')}`);
  }
  assert.ok(!fs.existsSync(marker), 'a command ran');
});

test('qa-git: ordinary read commands still work', { skip: !hasTools }, () => {
  const { root, repo } = setup();
  assert.match(run(root, ['-C', repo, 'grep', '-n', 'hello']).stdout, /a\.txt:1:hello/);
  assert.match(run(root, ['-C', repo, 'log', '--oneline', '-1']).stdout, /init/);
  assert.match(run(root, ['-C', repo, 'show', '--stat', 'HEAD']).stdout, /a\.txt/);
  assert.match(run(root, ['-C', repo, 'grep', '-e', 'hel', '--', 'a.txt']).stdout, /hello/);
  assert.match(run(root, ['-C', repo, 'cat-file', '-p', 'HEAD:a.txt']).stdout, /hello/);
  assert.match(run(root, ['-C', repo, 'subcommand-that-writes']).stderr, /zabroniona/);
});
