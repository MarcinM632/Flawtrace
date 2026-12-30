// The two CI/CD routes that send tests to the configured repository, called over HTTP. The library had its own
// tests, but the routes called helpers that repo-publish never exported, so both answered 500.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

test('sending tests to the repository through the routes: saved tests with a pipeline, and a test for a review finding', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pubroute-'));
  const repo = path.join(dir, 'autotests');
  fs.mkdirSync(path.join(repo, 'ts-playwright', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'ts-playwright', 'tests', 'login.spec.ts'), 'test()');
  fs.writeFileSync(path.join(repo, 'ts-playwright', 'playwright.config.ts'), 'config');
  const code = `process.env.QA_DATA_DIR = ${JSON.stringify(dir)};
    const http = require('http');
    const realFetch = globalThis.fetch;
    const sent = [];
    globalThis.fetch = async (url, opt = {}) => {
      if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, opt);
      const u = new URL(url); const b = opt.body ? JSON.parse(opt.body) : null;
      sent.push({ call: (opt.method || 'GET') + ' ' + u.pathname, body: b });
      const ok = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j) });
      if (u.pathname === '/repos/o/r') return ok({ default_branch: 'main' });
      if (/git\\/ref\\/heads/.test(u.pathname)) return ok({ object: { sha: 'p' } });
      if (/git\\/commits\\/p$/.test(u.pathname)) return ok({ tree: { sha: 't' } });
      if (/pulls$/.test(u.pathname)) return ok({ html_url: 'https://github.com/o/r/pull/9', number: 9 });
      return ok({ sha: 'x' });
    };
    const rp = require('./lib/repo-publish');
    const { createRouter } = require('./lib/router');
    const { json } = require('./lib/http');
    const R = 'aaaaaaaaaaaa', F = 'bbbbbbbbbbbb';
    const review = { repo: 'O/R.git', ref: 'feature/discount', tests: { [F]: { path: 'test/orders.test.js', code: 'x' } },
      result: { findings: [{ fp: F, title: 'Discount applied twice', file: 'src/orders.js', line: 3, why: 'The discount is added twice.' }] } };
    const router = createRouter();
    require('./routes/ci').register(router, { AUTOTEST_REPO: ${JSON.stringify(repo)}, ci: { get: (id) => (id === R ? review : null) },
      runs: new Map([['run1', { meta: { id: 'run1', status: 'done', stack: 'ts-playwright', ticket: 'Login', files: [{ path: 'ts-playwright/tests/login.spec.ts' }], staging: { state: 'saved', dir: '' } } }]]) });
    const server = http.createServer((req, res) => router.dispatch(req, res, { p: new URL(req.url, 'http://x').pathname, json, hosted: false }));
    (async () => {
      await rp.update({ provider: 'github', repo: 'https://github.com/o/r', folder: 'qa', token: 'T' });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const base = 'http://127.0.0.1:' + server.address().port;
      const post = async (p, b) => { const r = await realFetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
      const out = { repo: rp.configuredRepo(), provider: rp.configuredProvider() };
      out.saved = await post('/api/cicd/publish', { source: 'saved' });
      out.savedTree = sent.filter((s) => s.body && Array.isArray(s.body.tree)).map((s) => s.body.tree.map((x) => x.path));
      sent.length = 0;
      out.run = await post('/api/cicd/publish', { source: 'run', id: 'run1' });
      out.runTree = sent.filter((s) => s.body && Array.isArray(s.body.tree)).flatMap((s) => s.body.tree.map((x) => x.path));
      sent.length = 0;
      out.finding = await post('/api/cicd/reviews/' + R + '/findings/' + F + '/test/publish', {});
      out.findingCalls = sent.map((s) => s.call);
      out.findingPr = (sent.find((s) => /pulls$/.test(s.call)) || {}).body;
      review.repo = 'someone/else';
      out.other = await post('/api/cicd/reviews/' + R + '/findings/' + F + '/test/publish', {});
      server.close();
      console.log(JSON.stringify(out));
    })().catch((e) => { console.error(e); process.exit(1); });`;
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, QA_MASTER_KEY: 'k'.repeat(32) } }).trim().split('\n').pop());
  assert.equal(out.repo, 'o/r');
  assert.equal(out.provider, 'github');
  assert.equal(out.saved.status, 201, JSON.stringify(out.saved.body));
  assert.deepEqual(out.saved.body.url, 'https://github.com/o/r/pull/9');
  assert.ok(out.savedTree[0].includes('qa/ts-playwright/tests/login.spec.ts'), JSON.stringify(out.savedTree));
  assert.ok(out.savedTree[0].some((p) => /^\.github\/workflows\//.test(p)), 'the pipeline goes with the tests: ' + JSON.stringify(out.savedTree));
  assert.equal(out.run.status, 201, JSON.stringify(out.run.body));
  for (const f of ['qa/ts-playwright/tests/login.spec.ts', 'qa/ts-playwright/playwright.config.ts']) assert.ok(out.runTree.includes(f), 'one test alone would not run: ' + JSON.stringify(out.runTree));
  assert.equal(out.finding.status, 201, JSON.stringify(out.finding.body));
  assert.ok(out.findingCalls.includes('GET /repos/o/r/git/ref/heads/feature/discount'), 'the test goes into the change\'s own branch');
  assert.equal(out.findingPr.base, 'feature/discount');
  assert.equal(out.other.status, 409);
  assert.match(out.other.body.error, /This review is of someone\/else/);
});
