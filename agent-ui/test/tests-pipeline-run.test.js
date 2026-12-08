// The pipeline Flawtrace generates for tests it sends to a team's repository must run on the first try. This test does
// what the team's CI would do: the files Flawtrace sends (one new test + the scaffolding it needs), a clean Python
// environment, the exact commands from the generated GitHub and GitLab files, the secrets as CI passes them.
// Needs python3 with venv and access to PyPI; skips (with the reason) where that is missing.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { testsPipeline } = require('../lib/ci-export');
const { withPythonScaffold } = require('../lib/repo-publish');

const AUTOTESTS = path.resolve(__dirname, '..', '..', 'autotests');
const FOLDER = 'tests/flawtrace';
let work, venv, server, base, why = '';

// A new test as Flawtrace writes it: imports a helper from utils/, uses a registered marker, reads BASE_URL and a token.
const NEW_TEST = `import os

import pytest
import requests

from utils.retry import retry_on_failure


@retry_on_failure(retries=2, delay=1)
def verify_health(token):
    r = requests.get(os.environ["BASE_URL"] + "/health", headers={"x-token": token}, timeout=5)
    assert r.status_code == 200
    assert r.json()["token"] == "s3cret"


@pytest.mark.SMOKE
def test_health_answers_with_the_token():
    verify_health(os.getenv("API_TOKEN", ""))
`;

before(async () => {
  const py = spawnSync('python3', ['-m', 'venv', '--help'], { encoding: 'utf8' });
  if (py.status !== 0) { why = 'python3 with venv is not installed'; return; }
  if (!fs.existsSync(path.join(AUTOTESTS, 'pytest.ini'))) { why = 'the autotests scaffolding is not in this checkout'; return; }
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-pipe-'));
  venv = path.join(work, 'venv');
  execFileSync('python3', ['-m', 'venv', venv]);
  // A local stand-in for the team's environment: /health echoes the token header.
  server = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ token: req.headers['x-token'] || null })); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { if (server) server.close(); if (work) fs.rmSync(work, { recursive: true, force: true }); });

/** The jobs of a generated file as { name: { cwd, steps: [{ run, env }] } } (YAML parsed by Python, as CI would). */
function jobsOf(provider, p) {
  const doc = JSON.parse(execFileSync('python3', ['-c', 'import sys, json, yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))'], { input: p.content }).toString());
  if (provider === 'github') {
    return Object.fromEntries(Object.entries(doc.jobs).map(([name, j]) => [name, {
      cwd: (j.defaults && j.defaults.run && j.defaults.run['working-directory']) || '.',
      steps: j.steps.filter((s) => s.run).map((s) => ({ run: s.run, env: s.env || {} })),
    }]));
  }
  // GitLab runs a job's script lines in one shell (a `cd` carries on), so they are one step here.
  return Object.fromEntries(Object.entries(doc).filter(([, j]) => j && j.script).map(([name, j]) => [name, { cwd: '.', steps: [{ run: j.script.join('\n'), env: null }] }]));
}

/** Runs the steps like the CI runner: bash, -e, from the job's folder, with the given secrets. Asynchronous, so the
 *  stand-in server of this process keeps answering while the tests call it. */
async function runJob(repo, job, secrets) {
  const out = [];
  for (const s of job.steps) {
    // Installing the browser needs root and apt (the CI image has both); the API tests do not open one.
    const script = s.run.split('\n').filter((l) => !/playwright install/.test(l)).join('\n');
    if (!script.trim()) { out.push('(skipped here: ' + s.run + ')'); continue; }
    // GitHub: only what the step's env maps from secrets reaches it; GitLab: every CI/CD variable is in the environment.
    const env = { PATH: path.join(venv, 'bin') + path.delimiter + process.env.PATH, HOME: work, VIRTUAL_ENV: venv };
    for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'PIP_INDEX_URL', 'PIP_CERT', 'REQUESTS_CA_BUNDLE', 'SSL_CERT_FILE']) if (process.env[k]) env[k] = process.env[k];
    env.NO_PROXY = [env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
    if (s.env) for (const [k, v] of Object.entries(s.env)) { const m = /^\$\{\{\s*secrets\.(\w+)\s*\}\}$/.exec(String(v)); env[k] = m ? (secrets[m[1]] || '') : String(v); }
    else Object.assign(env, secrets);
    const r = await new Promise((resolve) => {
      const p = spawn('bash', ['-e', '-c', script], { cwd: path.join(repo, job.cwd), env });
      let o = ''; p.stdout.on('data', (c) => { o += c; }); p.stderr.on('data', (c) => { o += c; });
      const t = setTimeout(() => p.kill('SIGKILL'), 300000);
      p.on('close', (code) => { clearTimeout(t); resolve({ code, o }); });
    });
    out.push(`$ ${s.run}\n${r.o}`);
    if (r.code !== 0) return { ok: false, log: out.join('\n'), offline: /pip install/.test(script) && !/pytest/.test(script.split('pip install')[0]) && /Could not find a version|No matching distribution|Failed to establish|Temporary failure in name resolution|ProxyError|Network is unreachable/.test(r.o) && !/passed|failed/.test(r.o) };
  }
  return { ok: true, log: out.join('\n') };
}

function teamRepo(files) {
  const repo = fs.mkdtempSync(path.join(work, 'repo-'));
  for (const f of files) { const full = path.join(repo, FOLDER, f.path); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, f.content); }
  return repo;
}

test('a test sent from one run carries what it needs, and the generated GitHub job runs it green on the first try', { timeout: 600000 }, async (t) => {
  if (why) return t.skip(why);
  const files = withPythonScaffold(AUTOTESTS, [{ path: 'tests/smoke/test_health.py', content: NEW_TEST }]);
  for (const need of ['pytest.ini', 'conftest.py', 'requirements.txt', 'utils/retry.py']) assert.ok(files.some((f) => f.path === need), `${need} is sent with the test`);
  const p = testsPipeline('github', FOLDER, files);
  assert.deepEqual(p.vars, ['API_TOKEN'], 'the token the test reads is found');
  assert.match(p.content, /API_TOKEN: \$\{\{ secrets\.API_TOKEN \}\}/);
  const repo = teamRepo(files);
  const job = jobsOf('github', p)['api-tests'];

  // Without the BASE_URL secret: one clear error, before anything is installed.
  const missing = await runJob(repo, job, { API_TOKEN: 's3cret' });
  assert.equal(missing.ok, false);
  assert.match(missing.log, /BASE_URL is not set/);
  assert.doesNotMatch(missing.log, /pip install/, 'it stops before the install');

  const r = await runJob(repo, job, { BASE_URL: base, API_TOKEN: 's3cret' });
  if (!r.ok && r.offline) return t.skip('PyPI is not reachable from here');
  assert.ok(r.ok, r.log);
  assert.match(r.log, /1 passed/);
  assert.ok(fs.existsSync(path.join(repo, FOLDER, 'report.xml')), 'the JUnit report the artifact step uploads');
});

test('the generated GitLab job runs the same suite green (variables reach it without mapping)', { timeout: 600000 }, async (t) => {
  if (why) return t.skip(why);
  const files = withPythonScaffold(AUTOTESTS, [{ path: 'tests/smoke/test_health.py', content: NEW_TEST }]);
  const p = testsPipeline('gitlab', FOLDER, files);
  assert.match(p.content, /The tests also read: API_TOKEN/);
  const repo = teamRepo(files);
  // GitLab runs the job from the repository root; the job cds into the folder itself.
  const job = jobsOf('gitlab', p)['flawtrace-api-tests'];
  const r = await runJob(repo, job, { BASE_URL: base, API_TOKEN: 's3cret' });
  if (!r.ok && r.offline) return t.skip('PyPI is not reachable from here');
  assert.ok(r.ok, r.log);
  assert.match(r.log, /1 passed/);
});
