// Obszar CI/CD: wywołania z potoków (token CI), webhooki push z GitHub/GitLab, ustawienia CI/CD w aplikacji i sklep
// demo. Trasy przeniesione z server.js do tabeli tras (lib/router.js); zachowanie bez zmian.
const fs = require('fs');
const path = require('path');
const { body, json } = require('../lib/http');

function register(router, d) {
  const { AUTOTEST_REPO, aiTest, ci, ciLib, ciLimit, ciPublicUrl, demo, mcpPrompt, mcpTest, pushChecks, quickTest, runs } = d;
  const HOOK = /^\/api\/ci\/hook\/([A-Za-z0-9_-]{1,40})\/(github|gitlab)$/;

  // CI/CD: called by a pipeline with a CI token (Bearer), never with a browser session. Webhooks (/api/ci/hook/…)
  // carry no CI token; the signature (GitHub) or secret (GitLab) is checked instead.
  router.area('/api/ci', {
    hosted: true,
    before: (req, res, ctx) => {
      if (HOOK.test(ctx.p)) return false;
      ctx.tok = ci.authenticate(req);
      if (!ctx.tok) { json(res, 401, { error: 'A valid CI token is required (Authorization: Bearer ftci_…). Create one in Flawtrace > CI/CD.' }); return true; }
      return false;
    },
  })
  // Checks on push: GitHub/GitLab webhooks.
  .all(HOOK, async (req, res, { m }) => {
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
    if (m[1] !== ci.workspaceId) return json(res, 404, { error: 'Not found' });
    const raw = await new Promise((ok) => { const ch = []; let n = 0; req.on('data', (c) => { n += c.length; if (n <= 25e6) ch.push(c); }); req.on('end', () => ok(n > 25e6 ? null : Buffer.concat(ch))); req.on('error', () => ok(null)); });
    if (!raw) return json(res, 413, { error: 'The webhook body is too large.' });
    try { return json(res, 202, await pushChecks.webhook(m[2], req.headers, raw)); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
  })
  .get('/api/ci/script', async (req, res) => { res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(ciLib.script()); })
  .post('/api/ci/review', async (req, res, { tok }) => {
    const now = Date.now(), seen = (ciLimit.get(tok.id) || []).filter((t) => now - t < 3600000);
    if (seen.length >= 60) return json(res, 429, { error: 'Too many reviews from this token in the last hour.' });
    // The slot is taken before the body is read: parallel requests all see it and cannot slip past the limit.
    seen.push(now); ciLimit.set(tok.id, seen);
    const unreserve = () => { const i = seen.indexOf(now); if (i >= 0) seen.splice(i, 1); };
    const b = await body(req, 12e6);
    if (!b || b.__tooLarge) { unreserve(); return json(res, 413, { error: 'The change is too large to review (over 12 MB of diff).' }); }
    try { return json(res, 202, ci.submit(b, tok)); } catch (e) { unreserve(); return json(res, e.code || 500, { error: e.message }); }
  })
  // AI testing in a pipeline: an MCP server test, or a saved AI assistant test repeated (regression).
  .post('/api/ci/mcp', async (req, res) => {
    const b = await body(req, 64 * 1024) || {};
    try { const r = await mcpTest.start({ url: b.url, token: b.token, widgets: b.widgets !== false, evals: !!b.evals }); return json(res, 202, r); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
  })
  .get(/^\/api\/ci\/mcp\/([a-f0-9]{12})$/, async (req, res, { url, m }) => {
    try {
      const j = mcpTest.get(m[1]);
      const failOn = ['critical', 'major', 'minor'].includes(url.searchParams.get('failOn')) ? url.searchParams.get('failOn') : 'major';
      const rank = { Critical: 0, Major: 1, Minor: 2 }, limit = { critical: 0, major: 1, minor: 2 }[failOn];
      const failing = (j.checks || []).filter((c) => c.verdict === 'fail' && rank[c.severity] <= limit);
      return json(res, 200, { ...mcpTest.summary(j), verdict: j.status !== 'done' ? null : failing.length ? 'fail' : 'pass', failing: failing.map((c) => ({ id: c.id, severity: c.severity, title: c.title, detail: c.detail })), junit: j.status === 'done' ? require('../lib/mcptest').junit(j) : null });
    } catch (e) { return json(res, e.status || 500, { error: e.message }); }
  })
  .post(/^\/api\/ci\/mcp-prompts\/([a-f0-9]{12})\/rerun$/, async (req, res, { m }) => {
    const b = await body(req, 8192) || {};
    try { return json(res, 202, await mcpPrompt.rerun(m[1], { token: b.token })); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
  })
  .get(/^\/api\/ci\/mcp-prompts\/([a-f0-9]{12})$/, async (req, res, { url, m }) => {
    try {
      const j = mcpPrompt.get(m[1]);
      const min = Math.max(0, Math.min(1, Number(url.searchParams.get('min')) || 0.9));
      let verdict = null, why = '';
      if (j.status === 'done') {
        const c = j.result.overall.correct;
        // Worse than required, or clearly worse than last time (below the previous result's 95% interval).
        if (c.p < min) { verdict = 'fail'; why = `P(correct) ${(c.p * 100).toFixed(1)}% is below ${(min * 100).toFixed(0)}%`; }
        else if (j.compare && j.compare.loBefore !== undefined && c.p < j.compare.loBefore) { verdict = 'fail'; why = `P(correct) ${(c.p * 100).toFixed(1)}% fell below last time's interval (${(j.compare.loBefore * 100).toFixed(0)}–${(j.compare.hiBefore * 100).toFixed(0)}%)`; }
        else verdict = 'pass';
      }
      return json(res, 200, { ...mcpPrompt.summary(j), verdict, why, markdown: j.markdown || null });
    } catch (e) { return json(res, e.status || 500, { error: e.message }); }
  })
  .post(/^\/api\/ci\/aitest\/([a-f0-9]{12})\/rerun$/, async (req, res, { m }) => {
    try { return json(res, 202, await aiTest.rerun(m[1], {})); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
  })
  .get(/^\/api\/ci\/aitest\/([a-f0-9]{12})$/, async (req, res, { m }) => {
    try {
      const j = aiTest.get(m[1]);
      // A pipeline fails on what got worse (newly failing) and on any critical failure.
      const failing = (j.results || []).filter((r) => r.verdict === 'fail' && (r.severity === 'Critical' || (j.compare && j.compare.newlyFailing.includes(r.id))));
      return json(res, 200, { ...aiTest.summary(j), verdict: j.status !== 'done' ? null : failing.length ? 'fail' : 'pass', failing: failing.map((r) => ({ id: r.id, severity: r.severity, title: r.title, reason: r.reason })) });
    } catch (e) { return json(res, e.status || 500, { error: e.message }); }
  })
  // The AI tests chosen for this repository in Flawtrace (CI/CD > the repository > What to check), started at once.
  // The pipeline file never lists them: changing the choice in Flawtrace needs no change in the repository.
  .post('/api/ci/ai-tests', async (req, res) => {
    const b = await body(req, 8192) || {};
    const list = pushChecks.aiTestsFor({ provider: ['github', 'gitlab'].includes(b.provider) ? b.provider : '', repo: String(b.repo || '') });
    const tests = [];
    for (const t of list) {
      try {
        const started = t.kind === 'mcp' ? await mcpTest.start({ url: t.target, token: t.token, widgets: true, evals: false })
          : t.kind === 'ai' ? await aiTest.rerun(t.target, {}) : await mcpPrompt.rerun(t.target, { token: t.token });
        tests.push({ kind: t.kind, target: t.target, rule: t.rule, id: started.id, label: t.kind === 'mcp' ? t.target : (started.url || t.target) });
      } catch (e) { tests.push({ kind: t.kind, target: t.target, rule: t.rule, error: e.message }); }
    }
    return json(res, 202, { repo: String(b.repo || ''), tests });
  })
  .post('/api/ci/push', async (req, res) => {
    const b = await body(req, 12e6);
    if (!b || b.__tooLarge) return json(res, 413, { error: 'The push is too large (over 12 MB of diff).' });
    try { return json(res, 202, await pushChecks.fromPipeline(b)); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
  })
  .get(/^\/api\/ci\/push\/([a-f0-9]{12})$/, async (req, res, { m }) => {
    const ev = pushChecks.events().find((x) => x.id === m[1]);
    return ev ? json(res, 200, ev) : json(res, 404, { error: 'No such push' });
  })
  .get(/^\/api\/ci\/review\/([a-f0-9]{12})$/, async (req, res, { m }) => { try { return json(res, 200, ci.get(m[1], { reportUrl: ciPublicUrl(req) + '/#cicd/review/' + m[1] })); } catch (e) { return json(res, e.code || 500, { error: e.message }); } })
  ;

  // Demo shop: the first result before anything is connected (local install only).
  router.area('/api/demo', { hosted: true, status: (e) => e.code || 500 })
  .get('/api/demo', async (req, res) => { return json(res, 200, { ...demo.state(), sample: d.sample.has() }); })
  .post('/api/demo/start', async (req, res) => { return json(res, 200, await demo.start()); })
  .post('/api/demo/stop', async (req, res) => { return json(res, 200, demo.stop()); })
  .post('/api/demo/review', async (req, res) => { return json(res, 202, demo.review()); })
  // Sample results (lib/sample-case.js): a finished Full test of the demo shop, with no model call.
  .post('/api/demo/sample', async (req, res) => { return json(res, 200, { ...demo.state(), ...d.sample.add() }); })
  .delete('/api/demo/sample', async (req, res) => { return json(res, 200, { ...demo.state(), ...d.sample.remove() }); })
  ;

  // CI/CD settings in the app: tokens (shown once), pipeline files, recent reviews.
  router.area('/api/cicd', { hosted: true })
  .get('/api/cicd', async (req, res) => {
    const url = ciPublicUrl(req);
    return json(res, 200, { url, reachable: !/^http:\/\/(localhost|127\.|\[::1\])/.test(url), tokens: ci.listTokens(), reviews: ci.list(), publish: require('../lib/repo-publish').view(), push: pushChecks.view() });
  })
  // Checks on push: rules, the webhook secret, a run from the app, the list of pushes.
  .put('/api/cicd/push/rules', async (req, res) => { return json(res, 200, pushChecks.saveRule(await body(req, 65536) || {})); })
  .delete(/^\/api\/cicd\/push\/rules\/([a-f0-9]{12})$/, async (req, res, { m }) => { return json(res, 200, pushChecks.removeRule(m[1])); })
  .post('/api/cicd/push/secret', async (req, res) => { return json(res, 200, pushChecks.regenerateSecret()); })
  .post('/api/cicd/push/notify-test', async (req, res) => { const b = await body(req, 4096) || {}; return json(res, 200, await pushChecks.testNotify(String(b.ruleId || ''))); })
  .post('/api/cicd/push/reference', async (req, res) => { const b = await body(req, 4096) || {}; return json(res, 200, pushChecks.acceptReference(String(b.eventId || ''))); })
  .post('/api/cicd/push/run', async (req, res) => { const b = await body(req, 4096) || {}; return json(res, 202, await pushChecks.runNow(String(b.ruleId || ''), String(b.branch || ''))); })
  .delete(/^\/api\/cicd\/push\/events\/([a-f0-9]{12})$/, async (req, res, { m }) => { return json(res, 200, pushChecks.removeEvent(m[1])); })
  .post('/api/cicd/tokens', async (req, res) => { return json(res, 201, ci.createToken((await body(req, 4096) || {}).name)); })
  .delete(/^\/api\/cicd\/tokens\/([a-f0-9]{12})$/, async (req, res, { m }) => { return json(res, 200, ci.revokeToken(m[1])); })
  .get('/api/cicd/workflow', async (req, res, { url }) => {
    const other = ciLib.OTHER_CI[url.searchParams.get('provider')];
    if (other) {
      const fo = ['critical', 'major', 'minor', 'never'].includes(url.searchParams.get('failOn')) ? url.searchParams.get('failOn') : 'critical';
      return json(res, 200, { provider: url.searchParams.get('provider'), path: other.path, text: other.make({ url: ciPublicUrl(req), failOn: fo }) });
    }
    const provider = url.searchParams.get('provider') === 'gitlab' ? 'gitlab' : 'github';
    const failOn = ['critical', 'major', 'minor', 'never'].includes(url.searchParams.get('failOn')) ? url.searchParams.get('failOn') : 'critical';
    const push = url.searchParams.get('push') === '1';
    const text = provider === 'gitlab' ? ciLib.gitlabJob({ url: ciPublicUrl(req), failOn, push }) : ciLib.githubWorkflow({ url: ciPublicUrl(req), failOn, push });
    return json(res, 200, { provider, path: provider === 'gitlab' ? '.gitlab-ci.yml' : '.github/workflows/flawtrace-review.yml', text });
  })
  .post(/^\/api\/cicd\/reviews\/([a-f0-9]{12})\/feedback$/, async (req, res, { m }) => {
    const b = await body(req, 4096) || {};
    return json(res, 200, ci.feedback(m[1], String(b.fp || ''), b.verdict === null || b.verdict === '' ? null : String(b.verdict || ''), b.note));
  })
  // A test that exposes one finding: written by the model, then (optionally) sent as a PR into the change's own branch.
  .post(/^\/api\/cicd\/reviews\/([a-f0-9]{12})\/findings\/([a-f0-9]{12})\/test$/, async (req, res, { m }) => { return json(res, 201, await ci.generateTest(m[1], m[2])); })
  .post(/^\/api\/cicd\/reviews\/([a-f0-9]{12})\/findings\/([a-f0-9]{12})\/test\/publish$/, async (req, res, { m }) => {
    const rp = require('../lib/repo-publish');
    const j = ci.get(m[1]);
    const t = j.tests && j.tests[m[2]];
    if (!t) return json(res, 409, { error: 'Write the test first.' });
    const f = j.result.findings.find((x) => x.fp === m[2]) || {};
    const repoKey = (x) => String(x || '').toLowerCase().replace(/\.git$/, '');
    if (!rp.view().configured) return json(res, 409, { error: 'Set up "Send generated tests to a repository" in CI/CD > Settings first.' });
    if (!j.repo || repoKey(j.repo) !== rp.configuredRepo()) return json(res, 409, { error: `This review is of ${j.repo || 'a pasted diff'}; tests are sent to ${rp.view().repo}. Copy the test instead.` });
    const intoChange = !!j.ref && !/^[0-9a-f]{40}$/.test(j.ref);
    const out = await rp.publish({ files: [{ path: t.path, content: t.code }], rootPaths: true, base: intoChange ? j.ref : '', branchHint: 'test-' + m[2],
      title: `Add a test that exposes: ${String(f.title || 'a review finding').slice(0, 120)}`,
      body: `Flawtrace found this in ${j.prUrl ? `[the change](${j.prUrl})` : 'the change'}${f.file ? ` at \`${f.file}:${f.line}\`` : ''}:\n\n> ${String(f.why || f.title || '').replace(/\n/g, ' ')}\n\n${t.why}\n\nThe test is expected to **fail until the problem is fixed**.${t.run ? ` Run it with \`${t.run}\`.` : ''}${intoChange ? `\n\nThis pull request targets the change's branch \`${j.ref}\`, so the fix and its test land together.` : ''}\n\n<sub>Written by Flawtrace (${t.framework || 'test'}); not run by Flawtrace. Review it like any other change.</sub>` });
    return json(res, 201, out);
  })
  // A ready pipeline file that repeats one AI test (MCP server, AI assistant, MCP prompts): copy, add the secret, done.
  .get('/api/cicd/ai-workflow', async (req, res, { url }) => {
    const kind = url.searchParams.get('kind'), target = String(url.searchParams.get('target') || '');
    if (kind === 'ai') aiTest.get(target); // 404 when there is no such saved test
    if (kind === 'mcp-prompts') mcpPrompt.get(target);
    if (kind === 'mcp' && !/^https?:\/\//.test(target)) return json(res, 400, { error: 'target is the MCP server address (http/https).' });
    return json(res, 200, ciLib.aiWorkflow({ provider: url.searchParams.get('provider') === 'gitlab' ? 'gitlab' : 'github', kind, target, url: ciPublicUrl(req), failOn: url.searchParams.get('failOn') || 'major' }));
  })
  .get('/api/cicd/settings', async (req, res) => { return json(res, 200, ci.settings()); })
  .put('/api/cicd/settings', async (req, res) => { return json(res, 200, ci.saveSettings(await body(req, 4096) || {})); })
  .get('/api/cicd/feedback', async (req, res) => { return json(res, 200, ci.feedbackList()); })
  .get(/^\/api\/cicd\/reviews\/([a-f0-9]{12})$/, async (req, res, { m }) => json(res, 200, ci.get(m[1])))
  .delete(/^\/api\/cicd\/reviews\/([a-f0-9]{12})$/, async (req, res, { m }) => json(res, 200, ci.remove(m[1])))
  // Tests into the team's repository as a branch + PR/MR.
  .put('/api/cicd/publish', async (req, res) => { return json(res, 200, await require('../lib/repo-publish').update(await body(req, 8192) || {})); })
  .post('/api/cicd/publish/test', async (req, res) => { return json(res, 200, await require('../lib/repo-publish').test()); })
  .post('/api/cicd/publish', async (req, res) => {
    const b = await body(req, 8192) || {};
    const rp = require('../lib/repo-publish');
    let files = [], title = '', hint = 'tests', what = '';
    if (b.source === 'run') {
      const r = runs.get(String(b.id || ''));
      if (!r) return json(res, 404, { error: 'No such run' });
      const st = r.meta.staging;
      if (r.meta.status === 'running') return json(res, 409, { error: 'Wait until the run has finished.' });
      if (st && st.state === 'pending' && !r.meta.stack && !(r.meta.verify && r.meta.verify.state === 'passed')) return json(res, 409, { error: 'Only tests that passed on the environment can be sent.' });
      const root = st && st.state === 'pending' && fs.existsSync(st.dir) ? st.dir : AUTOTEST_REPO;
      // A project of another stack goes as a whole: the repository of the team may not have its older files yet.
      const stacks = require('../lib/stacks'), list = r.meta.stack ? stacks.projectFiles(root, r.meta.stack) : r.meta.files || [];
      for (const f of list) {
        const full = path.join(root, f.path);
        if (!full.startsWith(root + path.sep) || !fs.existsSync(full)) continue;
        files.push({ path: f.path, content: fs.readFileSync(full, 'utf8') });
      }
      // The new test files alone would not run in the team's CI: add what they import and the pytest settings.
      files = rp.withPythonScaffold(root, files);
      title = `Add Flawtrace tests: ${String(r.meta.ticket || r.meta.title || r.meta.id).slice(0, 80)}`; hint = String(r.meta.ticket || 'tests');
      what = `Generated by Flawtrace from run ${r.meta.id}${r.meta.verify && r.meta.verify.state === 'passed' ? ' and checked on the environment (passed)' : ''}.`;
      const known = (st && st.known) || [];
      if (known.length) what += `\n\n${known.length} of these tests fail until the defect they show is fixed:\n${known.slice(0, 30).map((id) => `- \`${id}\``).join('\n')}`;
    } else if (b.source === 'saved') {
      files = rp.filesUnder(AUTOTEST_REPO);
      title = 'Add Flawtrace tests'; what = 'All tests saved in Flawtrace.';
    } else if (b.source === 'quicktest') {
      const j = quickTest.get(String(b.id || ''));
      const host = (() => { try { return new URL(j.url).hostname; } catch (_) { return 'app'; } })();
      files = [{ path: `quicktest/${host.replace(/[^a-z0-9.-]/gi, '_')}.spec.ts`, content: require('../lib/quicktest-export').spec(j) }];
      title = `Add Flawtrace Quick test checks for ${host}`; hint = 'quicktest-' + host; what = `Playwright checks from a Quick test of ${j.url}.${/E2E_USERNAME/.test(files[0].content) ? ' They sign in with the test account in `E2E_USERNAME` and `E2E_PASSWORD`.' : ''}`;
    } else return json(res, 400, { error: 'source is run, saved or quicktest' });
    if (!files.length) return json(res, 409, { error: 'There are no test files to send.' });
    // With a pipeline that runs them in the team's own CI (GitHub: a workflow; GitLab: a file to include).
    const pipe = b.withPipeline === false || !rp.view().pipeline ? null : require('../lib/ci-export').testsPipeline(rp.configuredProvider(), rp.view().folder, files);
    const pipeNote = !pipe ? '' : pipe.include ? `\n\nTo run them in GitLab CI, add to \`.gitlab-ci.yml\`:\n\`\`\`yaml\ninclude:\n  - local: '${pipe.path}'\n\`\`\`\nand set the CI/CD variable \`BASE_URL\`.` : `\n\n\`${pipe.path}\` runs them on every push and pull request; set the repository secret \`BASE_URL\`.`;
    const out = await rp.publish({ files, title, branchHint: hint, extraFiles: pipe ? [{ path: pipe.path, content: pipe.content }] : [], body: `${what}\n\nFiles are in \`${rp.view().folder}/\`. Review them like any other change before merging.${pipeNote}\n\n<sub>Sent from Flawtrace</sub>` });
    return json(res, 201, out);
  })
  .post('/api/cicd/review', async (req, res) => { // a review started by hand from the app: paste a diff
    const b = await body(req, 12e6);
    if (!b || b.__tooLarge) return json(res, 413, { error: 'The change is too large to review (over 12 MB of diff).' });
    return json(res, 202, ci.submit({ ...b, provider: 'other' }, { name: 'Flawtrace app' }));
  })
  ;
}

module.exports = { register };
