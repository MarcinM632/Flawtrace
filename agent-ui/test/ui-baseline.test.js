// Najpierw zaakceptowany przebieg, agent tylko dla zmian (lib/ui-baseline.js): odtworzenie bez modelu kończy run,
// gdy każdy check pokazuje ten sam dowód; inaczej agent dostaje informację, co się zmieniło.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const bl = require('../lib/ui-baseline');
const uiTest = require('../lib/uitest');

test('a VERIFIED run kept on accept becomes the baseline of its scenario on its site (same goal, any spacing or case)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-'));
  assert.equal(bl.saveSteps(dir, 'r1', [{ kind: 'read', tool: 'browser_snapshot' }]), false, 'nothing replayable');
  assert.ok(bl.saveSteps(dir, 'r1', [
    { kind: 'action', tool: 'browser_navigate', code: "await page.goto('http://h/');", url: 'http://h/' },
    { kind: 'action', tool: 'browser_click', error: true, code: "await page.getByText('x').click();" },
  ]));
  const meta = { id: 'r1', url: 'http://h/start', ticket: 'Sign up  works', report: '[a1] PASS — "Welcome"', reportStatus: 'VERIFIED' };
  assert.equal(bl.accept(dir, { ...meta, reportStatus: 'FAILED' }), false, 'a failed run keeps its actions for retests, but is no baseline');
  assert.equal(bl.accept(dir, { ...meta, partial: 'time' }), false, 'nor a partial one');
  assert.deepEqual(bl.readSteps(dir, 'r1').length, 1);
  assert.ok(bl.accept(dir, meta));
  const b = bl.find(dir, { url: 'http://h/other', goal: 'sign up works' });
  assert.equal(b.runId, 'r1');
  assert.equal(b.steps.length, 1, 'the failed action is not kept');
  assert.equal(bl.find(dir, { url: 'http://h/', goal: 'sign up works', device: 'iphone' }), null, 'another device has its own baseline');
  assert.equal(bl.find(dir, { url: 'http://other/', goal: 'sign up works' }), null);
  assert.equal(bl.accept(dir, { ...meta, id: 'r2' }), false, 'a run whose actions were not kept');
});

test('the PASS lines of the baseline: held, changed, or no quoted evidence; a run only of a baseline cannot be accepted again', () => {
  const v = bl.judgePasses('[s1] PASS — open "Shop"\n[a1] PASS — shows "Welcome, anna"\n[a2] PASS — the button is disabled\n[a3] FAIL — x', ['Shop\nWelcome, Bob']);
  assert.deepEqual(v.map((x) => [x.ref, x.result]), [['s1', 'held'], ['a1', 'changed'], ['a2', 'no evidence']]);
  assert.deepEqual(v[1].missing, ['Welcome, anna']);
  const c = { runId: 'r1', acceptedAt: Date.parse('2026-11-02'), ran: 2, of: 3, stop: '"click Save" failed in the replay: timeout', checks: v, held: 1, allHeld: false, seconds: 4 };
  const p = bl.promptText(c);
  assert.match(p, /REGRESSION REPLAY[\s\S]*2026-11-02[\s\S]*broke at: "click Save"[\s\S]*not seen again: "Welcome, anna"[\s\S]*same evidence again: s1/);
  assert.equal(bl.promptText({ ...c, allHeld: true }), '');
  assert.match(uiTest.uiPrompt({ goal: 'g', url: 'http://h/', baseline: p }), /REGRESSION REPLAY/);
  assert.match(uiTest.acceptBlocker({ agent: 'uitest', status: 'done', report: '[s1] PASS — a\n[a1] PASS — b', reportStatus: 'VERIFIED', baseline: { allHeld: true, runId: 'r1' } }), /only replayed the accepted run r1/);
});

let pw = null;
try { pw = require('../lib/pentest-browser').loadPlaywright(); } catch (_) { /* none */ }

test('a real replay: the unchanged page holds every check; a changed message hands the run to the agent with what changed', { skip: pw ? false : 'Playwright is not installed', timeout: 120000 }, async () => {
  let greeting = 'Welcome';
  const page = () => `<!doctype html><title>Reg</title><h1>Register</h1><label>Name <input id="n"></label><button id="go">Register</button><p id="out" role="status"></p>
<script>document.getElementById('go').onclick = () => { document.getElementById('out').textContent = '${greeting}, ' + document.getElementById('n').value; };</script>`;
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(page()); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const baseline = {
    runId: 'abc123', at: Date.now(), goal: 'Register', url: base + '/',
    report: '[s1] PASS — open the page, it shows "Register"\n[s2] PASS — type the name and press Register\n[a1] PASS — the page greets "Welcome, anna_ftabc123"',
    steps: [
      { kind: 'action', tool: 'browser_navigate', code: `await page.goto('${base}/');` },
      { kind: 'action', tool: 'browser_type', code: "await page.getByRole('textbox', { name: 'Name' }).fill('anna_ftabc123');" },
      { kind: 'action', tool: 'browser_click', code: "await page.getByRole('button', { name: 'Register' }).click();" },
    ],
  };
  try {
    // s2 quotes nothing: a machine cannot confirm it, so even an unchanged page goes to the agent.
    const blind = await bl.check({ baseline, url: base + '/' });
    assert.equal(blind.allHeld, false);
    assert.deepEqual(blind.checks.map((c) => c.result), ['held', 'no evidence', 'held']);
    const quoted = { ...baseline, report: baseline.report.replace('type the name and press Register', 'type the name, press "Register"') };
    const same = await bl.check({ baseline: quoted, url: base + '/' });
    assert.equal(same.ran, 3, same.stop);
    assert.equal(same.allHeld, true, JSON.stringify(same.checks));
    assert.match(bl.text(same), /3 of 3 check\(s\) held.*the run ends without the agent/);
    greeting = 'Hello';
    const changed = await bl.check({ baseline: quoted, url: base + '/' });
    assert.equal(changed.allHeld, false);
    assert.deepEqual(changed.checks.filter((c) => c.result === 'changed').map((c) => [c.ref, c.missing]), [['a1', ['Welcome, anna_ftabc123']]]);
    assert.match(bl.promptText(changed), /a1\] PASS — the page greets "Welcome, anna_ftabc123"  \(not seen again: "Welcome, anna_ftabc123"\)/);
  } finally { server.close(); }
});
