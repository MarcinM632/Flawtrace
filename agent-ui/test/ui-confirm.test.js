// Potwierdzenie FAIL w UI Tests bez modelu (lib/ui-confirm.js): zapisany kod akcji jest parsowany (nigdy wykonywany
// jako JS), odtwarzany w świeżej przeglądarce, a dowód każdej linii FAIL szukany ponownie na stronie.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const uc = require('../lib/ui-confirm');

test('the recorded code is parsed into allowed Playwright calls with literal arguments; anything else stops the replay', () => {
  assert.deepEqual(uc.literals(`'it\\'s "quoted"', { name: 'Save', exact: true }, 2, [\`a\`]`), [`it's "quoted"`, { name: 'Save', exact: true }, 2, ['a']]);
  assert.throws(() => uc.literals('`${process.env.X}`'), /template/);
  assert.throws(() => uc.literals('process.env.X'), /not a literal/);
  const s = uc.parseLine("await page.getByRole('textbox', { name: 'Email' }).first().fill('a@b.c');");
  assert.equal(s.kind, 'locator');
  assert.deepEqual(s.chain.map((c) => c.name), ['getByRole', 'first']);
  assert.deepEqual([s.call.name, s.call.args], ['fill', ['a@b.c']]);
  assert.equal(uc.parseLine("await page.goto('http://h/x');").kind, 'page');
  assert.equal(uc.parseLine("await page.keyboard.press('Enter');").kind, 'keyboard');
  for (const bad of [
    "await page.evaluate(() => fetch('/x'));",
    "await page.getByRole('button').click(); require('fs').rmSync('/')",
    "await page.getByRole('button').evaluate('x');",
    "await page.context().clearCookies();",
    'const x = 1;',
  ]) assert.throws(() => uc.parseLine(bad), undefined, bad);
  const { steps, stop } = uc.stepsOf([
    { kind: 'read', tool: 'browser_snapshot' },
    { kind: 'action', tool: 'browser_type', code: "await page.getByRole('textbox', { name: 'A' }).fill('1');\nawait page.getByRole('textbox', { name: 'A' }).press('Enter');" },
    { kind: 'action', tool: 'browser_click', error: true, code: "await page.getByText('x').click();" },
    { kind: 'action', tool: 'browser_evaluate', code: "await page.evaluate(() => 1);" },
    { kind: 'action', tool: 'browser_click', code: "await page.getByText('never').click();" },
  ]);
  assert.equal(steps.length, 2, 'failed actions are skipped; the replay stops at the first line it cannot replay');
  assert.match(stop, /cannot be replayed/);
});

test('the verdict per FAIL line: reproduced, not reproduced, no evidence', () => {
  const report = '[s1] PASS — open\n[s4] FAIL — Create account without an email → the page shows "Saved! Welcome anna"\n[a1] FAIL — expected "Email is required", the page showed "Order #991 confirmed"\n[a2] FAIL — expected "Email is required"';
  const seen = ['- status: Saved! Welcome anna\n- heading "Order #991 confirmed"'];
  const v = uc.judge(report, seen, ['Sign up\nSaved! Welcome anna']);
  assert.deepEqual(v.map((x) => [x.ref, x.result]), [['s4', 'reproduced'], ['a1', 'not reproduced'], ['a2', 'no evidence']]);
  assert.deepEqual(v[1].missing, ['Order #991 confirmed']);
});

let pw = null;
try { pw = require('../lib/pentest-browser').loadPlaywright(); } catch (_) { /* none */ }

test('a real replay in a fresh browser: the refused sign-up still says "Saved!" (reproduced); invented evidence is not', { skip: pw ? false : 'Playwright is not installed', timeout: 120000 }, async () => {
  const app = await require('../bench/web-app').start({ bugs: true });
  const base = app.url || `http://127.0.0.1:${app.port}`;
  try {
    const navLines = [
      { kind: 'action', tool: 'browser_navigate', code: `await page.goto('${base}/signup');` },
      { kind: 'action', tool: 'browser_type', code: "await page.getByRole('textbox', { name: 'Username' }).fill('<secret>UI_USER</secret>');" },
      { kind: 'action', tool: 'browser_type', code: "await page.getByRole('spinbutton', { name: 'Age' }).fill('30');" },
      { kind: 'action', tool: 'browser_click', code: "await page.getByRole('button', { name: 'Create account' }).click();" },
    ];
    const report = '[s4] FAIL — Create account without an email → the page shows "Saved! Welcome anna_k"\n[a1] FAIL — expected an error, the page showed "Order #991 confirmed"';
    const seen = ['status: Saved! Welcome anna_k', 'heading "Order #991 confirmed"'];
    const c = await uc.confirm({ report, seen, navLines, url: base + '/signup', secrets: { UI_USER: 'anna_k' } });
    assert.equal(c.ran, 4, c.stop);
    assert.equal(c.stop, '');
    assert.deepEqual(c.fails.map((f) => [f.ref, f.result, f.after]), [['s4', 'reproduced', 4], ['a1', 'not reproduced', undefined]], 'after how many actions the failure was on the page'); assert.equal(c.trouble, undefined);
    assert.match(uc.text(c), /1 FAIL line\(s\) reproduced, 1 not reproduced/);
    // Another site is never opened by the replay.
    const off = await uc.confirm({ report, seen, navLines: [{ kind: 'action', tool: 'browser_navigate', code: "await page.goto('https://example.org/');" }], url: base + '/signup' });
    assert.match(off.stop, /another site/);
    // No FAIL lines: nothing is replayed.
    assert.equal(await uc.confirm({ report: '[s1] PASS — ok', seen, navLines, url: base }), null);
  } finally { (app.close ? app.close() : app.server.close()); }
});

test('the replay types a fresh data tag, so data the run left behind ("already taken") does not hide a real FAIL', { skip: pw ? false : 'Playwright is not installed', timeout: 120000 }, async () => {
  const taken = new Set(['anna_ftabc123']); // left by the run itself
  const page = `<!doctype html><title>Reg</title><label>Name <input id="n"></label><button id="go">Register</button><p id="out" role="status"></p>
<script>document.getElementById('go').onclick = async () => { const r = await fetch('/register', { method: 'POST', body: document.getElementById('n').value }); document.getElementById('out').textContent = await r.text(); };</script>`;
  const http = require('node:http');
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') { res.setHeader('content-type', 'text/html'); return res.end(page); }
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      if (taken.has(b)) return res.end('Name already taken');
      taken.add(b);
      res.end('Welcome, ' + b.toUpperCase()); // the defect: the name is shown in capitals
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const navLines = [
      { kind: 'action', tool: 'browser_navigate', code: `await page.goto('${base}/');` },
      { kind: 'action', tool: 'browser_type', code: "await page.getByRole('textbox', { name: 'Name' }).fill('anna_ftabc123');" },
      { kind: 'action', tool: 'browser_click', code: "await page.getByRole('button', { name: 'Register' }).click();" },
    ];
    const report = '[a1] FAIL — expected "Welcome, anna_ftabc123", the page showed "Welcome, ANNA_FTABC123"';
    const seen = ['- status: Welcome, ANNA_FTABC123'];
    const without = await uc.confirm({ report, seen, navLines, url: base + '/' });
    assert.equal(without.fails[0].result, 'not reproduced', 'the same name again: "already taken"');
    const withTag = await uc.confirm({ report, seen, navLines, url: base + '/', tag: 'ftabc123' });
    assert.equal(withTag.fails[0].result, 'reproduced', withTag.stop);
    assert.ok([...taken].some((n) => /^anna_fr[0-9a-f]{6}$/.test(n)), 'the replay registered its own name');
  } finally { server.close(); }
});
