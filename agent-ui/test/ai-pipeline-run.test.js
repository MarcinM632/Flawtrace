// The pipeline file Flawtrace generates for an AI test (CI/CD > "Run it in your pipeline") must work as copied. This test
// takes the file from the app, parses it as CI does, and runs its commands with bash and curl, the secrets mapped the
// way GitHub maps them, against a running Flawtrace and two MCP servers (one with a hidden instruction in a tool).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const why = spawnSync('python3', ['-c', 'import yaml'], { encoding: 'utf8' }).status !== 0 ? 'python3 with PyYAML is needed to read the file as CI does'
  : spawnSync('curl', ['--version']).status !== 0 ? 'curl is not installed' : '';

function startApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipipe-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), QA_DATA_DIR: dir, QA_NO_BROWSER_OPEN: '1' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const ready = (async () => { for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/cicd')).status) return; } catch (_) { /* starting */ } await new Promise((r) => setTimeout(r, 150)); } throw new Error('the app did not start'); })();
  return { base, dir, ready, stop: () => p.kill() };
}

/** The steps with `run` of the first job, as GitHub would run them. */
function githubSteps(text) {
  const doc = JSON.parse(execFileSync('python3', ['-c', 'import sys, json, yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))'], { input: text }).toString());
  const job = Object.values(doc.jobs)[0];
  return job.steps.filter((s) => s.run);
}
function gitlabJob(text) {
  const doc = JSON.parse(execFileSync('python3', ['-c', 'import sys, json, yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))'], { input: text }).toString());
  return Object.values(doc).find((j) => j && j.script);
}
const bash = (script, env, cwd) => new Promise((resolve) => {
  const p = spawn('bash', ['-e', '-c', script], { cwd, env: { PATH: process.env.PATH, HOME: cwd, NO_PROXY: '127.0.0.1,localhost', ...env } });
  let out = ''; p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { out += c; });
  p.on('close', (code) => resolve({ code, out }));
});
/** Runs a GitHub step: its env with ${{ secrets.X }} taken from `secrets` (a missing secret is an empty string). */
function runGithubStep(step, secrets, cwd) {
  const env = { RUNNER_TEMP: cwd };
  for (const [k, v] of Object.entries(step.env || {})) { const m = /^\$\{\{\s*secrets\.(\w+)\s*\}\}$/.exec(String(v)); env[k] = m ? (secrets[m[1]] || '') : String(v); }
  return bash(step.run, env, cwd);
}

test('the generated MCP test pipeline (GitHub and GitLab) fails on a bad server, passes on a good one, and fails loudly without a token', { skip: why || false, timeout: 300000 }, async () => {
  const app = startApp();
  const bad = await require('../bench/mcp-app').start({ bugs: true });
  const good = await require('../bench/mcp-app').start({ bugs: false });
  try {
    await app.ready;
    const tok = (await (await fetch(app.base + '/api/cicd/tokens', { method: 'POST', body: JSON.stringify({ name: 'ai' }) })).json()).token;
    const file = async (provider, target) => {
      const r = await fetch(`${app.base}/api/cicd/ai-workflow?provider=${provider}&kind=mcp&target=${encodeURIComponent(target)}`);
      assert.equal(r.status, 200);
      return r.json();
    };

    const wBad = await file('github', bad.url);
    assert.deepEqual(wBad.secrets, ['FLAWTRACE_TOKEN', 'MCP_TOKEN']);
    const [step] = githubSteps(wBad.text);
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aipipe-run-'));
    const r1 = await runGithubStep(step, { FLAWTRACE_TOKEN: tok }, cwd);
    assert.equal(r1.code, 1, r1.out);
    assert.match(r1.out, /CRITICAL/);

    const [stepGood] = githubSteps((await file('github', good.url)).text);
    const r2 = await runGithubStep(stepGood, { FLAWTRACE_TOKEN: tok }, cwd);
    assert.equal(r2.code, 0, r2.out);

    // The secret was never added: the job must not pass quietly.
    const r3 = await runGithubStep(stepGood, {}, cwd);
    assert.notEqual(r3.code, 0, r3.out);

    // GitLab: every CI/CD variable is in the environment; the job's own variables are set as well.
    const gl = gitlabJob((await file('gitlab', bad.url)).text);
    const r4 = await bash(gl.script.join('\n'), { ...gl.variables, FLAWTRACE_TOKEN: tok }, cwd);
    assert.equal(r4.code, 1, r4.out);
    assert.match(r4.out, /CRITICAL/);

    // A saved test that does not exist, and a target that is not an address, are refused before a file is made.
    assert.equal((await fetch(`${app.base}/api/cicd/ai-workflow?kind=ai&target=0123456789ab`)).status, 404);
    assert.equal((await fetch(`${app.base}/api/cicd/ai-workflow?kind=mcp&target=${encodeURIComponent('x; rm -rf /')}`)).status, 400);
  } finally { app.stop(); bad.close(); good.close(); }
});

test('one file for everything: the ai-tests job of the repository file runs the AI tests chosen in Flawtrace, with FLAWTRACE_TOKEN as the only secret', { skip: why || false, timeout: 300000 }, async () => {
  const app = startApp();
  const bad = await require('../bench/mcp-app').start({ bugs: true });
  const good = await require('../bench/mcp-app').start({ bugs: false });
  try {
    await app.ready;
    const tok = (await (await fetch(app.base + '/api/cicd/tokens', { method: 'POST', body: JSON.stringify({ name: 'repo' }) })).json()).token;
    const rule = async (aiTests, id) => {
      const r = await fetch(app.base + '/api/cicd/push/rules', { method: 'PUT', body: JSON.stringify({ id, name: 'shop', provider: 'github', repo: 'acme/shop', checks: {}, aiTests }) });
      assert.equal(r.status, 200, await r.clone().text());
      return (await r.json()).rules.find((x) => x.repo === 'acme/shop').id;
    };
    const w = await (await fetch(`${app.base}/api/cicd/workflow?provider=github&push=1`)).json();
    const doc = JSON.parse(execFileSync('python3', ['-c', 'import sys, json, yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))'], { input: w.text }).toString());
    assert.deepEqual(Object.keys(doc.jobs), ['review', 'ai-tests']);
    const secretsUsed = [...new Set([...w.text.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]))].filter((n) => n !== 'GITHUB_TOKEN'); // GitHub gives that one itself
    assert.deepEqual(secretsUsed, ['FLAWTRACE_TOKEN'], 'one secret');
    const on = doc.on || doc.true; // YAML 1.1 (PyYAML) reads the key "on" as true
    assert.ok(on.schedule && 'workflow_dispatch' in on, 'nightly and by hand');
    assert.match(doc.jobs.review.if, /pull_request/, 'the review does not run on the schedule');
    const [step] = doc.jobs['ai-tests'].steps.filter((s) => s.run);
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aipipe-all-'));
    const run = (repo = 'acme/shop') => { const env = { RUNNER_TEMP: cwd, GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo }; for (const [k, v] of Object.entries(step.env)) env[k] = /secrets\.FLAWTRACE_TOKEN/.test(v) ? tok : String(v); env.FLAWTRACE_URL = app.base; return bash(step.run, env, cwd); };

    const id = await rule([{ kind: 'mcp', target: bad.url }]);
    // A repository with nothing chosen: the job says so and passes.
    const r0 = await run('acme/other');
    assert.equal(r0.code, 0, r0.out);
    assert.match(r0.out, /No AI tests are chosen/);

    const r1 = await run();
    assert.equal(r1.code, 1, r1.out);
    assert.match(r1.out, /FAILED\s+MCP server/);
    assert.match(r1.out, /::error title=MCP server: No hidden instructions/, 'the hidden instruction is an annotation on the run');
    assert.doesNotMatch(r1.out, /fatal: not a git repository/, 'no checkout is needed and none is complained about');
    assert.ok(fs.existsSync(path.join(cwd, 'flawtrace-ai-tests.md')), 'the summary the artifact uploads');

    // Choosing another server in Flawtrace changes what the same file runs.
    await rule([{ kind: 'mcp', target: good.url }], id);
    const r2 = await run();
    assert.equal(r2.code, 0, r2.out);

    // GitLab: the same job in .gitlab-ci.yml; FLAWTRACE_TOKEN is a CI/CD variable, the project path names the repository.
    const gl = JSON.parse(execFileSync('python3', ['-c', 'import sys, json, yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))'], { input: (await (await fetch(`${app.base}/api/cicd/workflow?provider=gitlab&push=1`)).json()).text }).toString());
    const job = gl['flawtrace-ai-tests'];
    assert.ok(job && job.rules.some((x) => /schedule/.test(x.if)), 'the GitLab job runs on a schedule too');
    await rule([{ kind: 'mcp', target: bad.url }], id);
    const glRule = await fetch(app.base + '/api/cicd/push/rules', { method: 'PUT', body: JSON.stringify({ id, provider: 'any' }) });
    assert.equal(glRule.status, 200);
    const r3 = await bash(job.script.join('\n'), { ...job.variables, FLAWTRACE_URL: app.base, FLAWTRACE_TOKEN: tok, GITLAB_CI: 'true', CI_PROJECT_PATH: 'acme/shop' }, cwd);
    assert.equal(r3.code, 1, r3.out);
    assert.match(r3.out, /FAILED\s+MCP server/);

    // A push to a repository with only AI tests is not a failed review.
    const push = await fetch(app.base + '/api/ci/push', { method: 'POST', headers: { authorization: 'Bearer ' + tok }, body: JSON.stringify({ provider: 'github', repo: 'acme/shop', branch: 'main', before: '', after: 'a'.repeat(40), commits: [] }) });
    assert.equal(push.status, 202);
    assert.match((await push.json()).ignored || '', /only AI tests/);
  } finally { app.stop(); bad.close(); good.close(); }
});
