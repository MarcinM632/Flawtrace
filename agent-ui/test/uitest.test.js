const test = require('node:test');
const { after } = test;
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ui = require('../lib/uitest');

const REPORT = `[s1] PASS — open the page → heading "Login"
[s2] PASS — fill textbox "Username" and "Password", click button "Log in" → heading "Dashboard"
[a1] PASS — heading "Dashboard" is visible (after s2)
[a2] PASS — URL ends with /dashboard (after s2)`;
const meta = (over = {}) => ({ agent: 'uitest', status: 'done', report: REPORT, reportStatus: 'VERIFIED', url: 'https://t.example.com/login', ticket: 'Log in and see the dashboard', hasLogin: true, ...over });

test('guard stops after too many browser steps', () => {
  const g = ui.guard('https://t.example.com');
  let why = '';
  for (let i = 0; i <= ui.MAX_STEPS + ui.GRACE && !why; i++) why = g.check('browser_click', { element: 'b' + i });
  assert.match(why, /browser steps/);
});

test('reading the page does not use up the action limit', () => {
  const g = ui.guard('https://t.example.com');
  for (let i = 0; i < ui.MAX_STEPS + ui.GRACE + 5; i++) assert.strictEqual(g.check(i % 2 ? 'browser_snapshot' : 'browser_network_request', {}), '');
  assert.strictEqual(g.steps(), 0);
});

test('budget: actions and reads apart, a warning near the end, then refusal with the order to report', () => {
  const { budget } = require('../lib/ui-budget');
  const b = budget({ actions: 6, reads: 50 });
  assert.match(b.take('browser_click').note, /5 browser action/);
  for (let i = 0; i < 5; i++) assert.ok(b.take('browser_click', { target: 'b' + i }).ok);
  for (let i = 0; i < 5; i++) assert.ok(b.take('browser_snapshot').ok, 'the result of the last action can still be read');
  const no = b.take('browser_click');
  assert.strictEqual(no.ok, false);
  assert.match(no.text, /Not checked/);
  assert.strictEqual(b.take('browser_snapshot').ok, false);
  assert.strictEqual(budget({ actions: 6, reads: 50, exhausted: 'used up' }).take('browser_click').ok, false, 'a resumed session gets no new budget');
});

test('budget proxy: passes calls, adds the warning, refuses over the limit and leaves the reason for the app', async () => {
  const fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui budget-'));
  const server = path.join(dir, 'server.js');
  fs.writeFileSync(server, "require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'real' }] } })); });");
  const limit = path.join(dir, 'ui-limit.json');
  const run = async (n, act = '1', args = {}) => {
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'ui-budget-proxy.js'), limit, act, '9', 'https://t.example.com', '--', process.execPath, server]);
    let out = ''; p.stdout.on('data', (c) => { out += c; });
    for (let i = 1; i <= n; i++) p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'browser_click', arguments: args } }) + '\n');
    p.stdin.end();
    await new Promise((r) => p.on('close', r));
    return Object.fromEntries(out.trim().split('\n').map((l) => JSON.parse(l)).map((m) => [m.id, m.result]));
  };
  const off = await run(1, '9', { url: 'https://evil.example.org/' });
  assert.strictEqual(off[1].isError, true);
  const loop = await run(6, '9');
  assert.strictEqual(loop[6].isError, true);
  assert.strictEqual(ui.limitReason(dir), '', 'a single refused call does not make the run partial');
  const first = await run(2);
  assert.strictEqual(first[1].content[0].text, 'real');
  assert.match(first[1].content[1].text, /0 browser action/);
  assert.strictEqual(first[2].isError, true);
  assert.match(ui.limitReason(dir), /used up/);
  assert.strictEqual((await run(1))[1].isError, true, 'the correction turn starts with the budget used up');
  const log = require('../lib/ui-nav').read(dir);
  assert.ok(log.some((l) => l.refused === 'offsite' && l.target === 'https://evil.example.org/'), 'an off-site refusal is in the navigation log');
  assert.ok(log.some((l) => l.refused === 'repeat'), 'a repeat refusal is in the navigation log');
  assert.ok(log.some((l) => !l.refused && l.tool === 'browser_click' && l.ms >= 0), 'a passed call is logged with its time');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a partial run cannot be VERIFIED or accepted', () => {
  assert.match(ui.partialStatus('VERIFIED'), /^BLOCKED/);
  assert.strictEqual(ui.partialStatus('FAILED'), 'FAILED');
  assert.ok(ui.partialReason('no-such-dir', '## Checks\n[a1] PASS — x\n## Not checked\n- the 200.00 order\n## Findings\nNone'));
  assert.strictEqual(ui.partialReason('no-such-dir', '## Checks\n## Not checked\nNone\n## Findings\nNone'), '');
  assert.strictEqual(ui.partialReason('no-such-dir', '## Checks\n## Findings\nNone'), '');
  assert.match(ui.acceptBlocker(meta({ partial: 'used up' })), /partial/);
});

test('Not checked: only [skipped] or untagged items make a run partial; [UI cannot] and [other part] do not', () => {
  const rep = (nc) => `## Checks\n[a1] PASS — x\n## Not checked\n${nc}\n## Findings\nNone`;
  assert.equal(ui.partialReason('no-such-dir', rep('- [UI cannot] SAVE10 on 2026-12-31: the page cannot set the date\n- [other part] the order total')), '');
  assert.match(ui.partialReason('no-such-dir', rep('- [UI cannot] the date\n- [skipped] FIXED20 minimum: budget')), /1 planned check that was not performed/);
  assert.match(ui.partialReason('no-such-dir', rep('- the 200.00 order')), /not performed/, 'no tag counts as skipped');
  assert.deepEqual(ui.notChecked(rep('- [UI cannot] a\n  more about a\n- [skipped] b')).map((n) => n.kind), ['ui-cannot', 'skipped']);
  assert.match(ui.OVERRIDE_UITEST, /\[UI cannot\]/);
});

test('adding the same product several times does not stop the run', () => {
  const g = ui.guard('https://t.example.com');
  for (let i = 0; i < 10; i++) assert.strictEqual(g.check('browser_click', { target: 'li button' }), '');
});

test('budget: a repeated action is refused alone, a look at the page allows it again, and the run goes on', () => {
  const { budget, MAX_REPEAT } = require('../lib/ui-budget');
  const b = budget({ actions: 40, reads: 50 });
  for (let i = 0; i < MAX_REPEAT; i++) assert.ok(b.take('browser_click', { target: 'add' }).ok);
  const no = b.take('browser_click', { target: 'add' });
  assert.strictEqual(no.ok, false);
  assert.match(no.text, /NOT performed/);
  assert.ok(!no.reason, 'the whole budget is not used up, so the run is not partial');
  assert.ok(b.take('browser_snapshot', {}).ok);
  assert.ok(b.take('browser_click', { target: 'add' }).ok);
  assert.ok(b.take('browser_click', { target: 'other' }).ok);
});

test('budget: another site is refused without ending the run; a blind loop still ends with the budget', () => {
  const { budget } = require('../lib/ui-budget');
  const b = budget({ actions: 20, reads: 50, origin: 'https://t.example.com' });
  const no = b.take('browser_navigate', { url: 'https://evil.example.org/' });
  assert.match(no.text, /outside the page/);
  assert.ok(!no.reason);
  assert.ok(b.take('browser_navigate', { url: 'https://t.example.com/app' }).ok);
  let r; for (let i = 0; i < 30 && !(r && r.reason); i++) r = b.take('browser_click', { target: 'x' });
  assert.match(r.reason, /20 actions/);
});

test('guard stops an agent that keeps leaving the page under test', () => {
  const g = ui.guard('https://t.example.com/login');
  assert.strictEqual(g.check('browser_navigate', { url: 'https://t.example.com/app' }), '');
  let why = '', n = 0;
  while (!why && n < 20) { why = g.check('browser_navigate', { url: 'https://evil.example.org/' }); n++; }
  assert.match(why, /leave the page/);
  assert.strictEqual(n, 6);
});

test('scrub removes the password from any text', () => {
  assert.strictEqual(ui.scrub('typed hunter2 then hunter2', ['hunter2']), 'typed *** then ***');
  assert.strictEqual(ui.scrub('nothing here', ['hunter2']), 'nothing here');
  assert.strictEqual(ui.scrub('ab', ['ab']), 'ab', 'a secret shorter than 3 characters is not replaced (would mangle text)');
});

test('the prompt carries the login only when it was given', () => {
  const withLogin = ui.uiPrompt({ goal: 'g', url: 'https://t.example.com', username: 'anna', password: 'pw123' });
  assert.match(withLogin, /user name: anna/);
  assert.match(withLogin, /password: pw123/);
  const none = ui.uiPrompt({ goal: 'g', url: 'https://t.example.com' });
  assert.match(none, /no credentials were given/);
  assert.doesNotMatch(none, /password:/);
});

const W = fs.mkdtempSync(path.join(require('os').tmpdir(), 'uitest-w-'));
after(() => fs.rmSync(W, { recursive: true, force: true }));

test('playwright server is fast and bounded: images on request only, timeouts, one site, secrets file', () => {
  const s = ui.playwrightServer({ origin: 'https://t.example.com', workDir: W, secretsFile: 'w/secrets.env' });
  const a = s.args.join(' ');
  assert.match(a, /--image-responses allow/); // images only for a requested screenshot, capped by the proxy
  assert.match(a, /--timeout-action 8000/);
  // The network rules of the site run inside the browser server (lib/ui-net.js); only the cloud adds a list of hosts.
  assert.match(a, /--init-page \S*ui-policy\.js/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(W, 'ui-policy.json'), 'utf8')).url, 'https://t.example.com');
  assert.doesNotMatch(a, /--allowed-origins/);
  const hosted = require('../lib/hosted');
  hosted.HOSTED = true;
  try { assert.match(ui.playwrightServer({ origin: 'https://t.example.com', workDir: W, allowed: ['https://cdn.other.net'] }).args.join(' '), /--allowed-origins https:\/\/t\.example\.com;https:\/\/cdn\.other\.net/); } finally { hosted.HOSTED = false; }
  // A site entered by hand: a session of its own in that browser window, never the profile itself; the access header stays off the command line.
  const w = ui.playwrightServer({ origin: 'https://t.example.com', workDir: W, device: 'iPhone 13', access: { endpoint: 'http://127.0.0.1:9', headers: { 'x-key': 'top-secret' } } }).args.join(' ');
  assert.match(w, /--cdp-endpoint http:\/\/127\.0\.0\.1:9 --isolated/);
  assert.doesNotMatch(w, /--headless|--device|top-secret/);
  assert.match(a, /--secrets w[\\/]secrets\.env/);
  assert.doesNotMatch(ui.playwrightServer({ origin: 'https://t.example.com', workDir: W }).args.join(' '), /--secrets/);
});

test('mobile: a device emulates a phone (sets --device, drops the desktop viewport); default stays desktop', () => {
  const mobile = ui.playwrightServer({ origin: 'https://t.example.com', workDir: W, device: 'iPhone 13' }).args.join(' ');
  assert.match(mobile, /--device iPhone 13/);
  assert.doesNotMatch(mobile, /--viewport-size/);
  const desktop = ui.playwrightServer({ origin: 'https://t.example.com', workDir: W }).args.join(' ');
  assert.match(desktop, /--viewport-size 1280x720/);
  assert.doesNotMatch(desktop, /--device/);
});

test('parseReport counts steps, checks and failures', () => {
  assert.deepStrictEqual(ui.parseReport(REPORT), { steps: 2, checks: 2, fails: 0 });
  assert.strictEqual(ui.parseReport(REPORT.replace('[a2] PASS', '[a2] FAIL')).fails, 1);
});

test('only a fully passed, evidenced run can be accepted', () => {
  assert.strictEqual(ui.acceptBlocker(meta()), '');
  assert.match(ui.acceptBlocker(meta({ reportStatus: 'FAILED' })), /not VERIFIED/);
  assert.match(ui.acceptBlocker(meta({ reportStatus: 'BLOCKED' })), /not VERIFIED/);
  assert.match(ui.acceptBlocker(meta({ status: 'running' })), /Wait/);
  assert.match(ui.acceptBlocker(meta({ report: null })), /no report/);
  assert.match(ui.acceptBlocker(meta({ accepted: { at: 1 } })), /Already/);
  assert.match(ui.acceptBlocker(meta({ report: '[s1] PASS — x' })), /no numbered steps and checks/);
  assert.match(ui.acceptBlocker(meta({ report: REPORT.replace('[a1] PASS', '[a1] FAIL') })), /failed/, 'VERIFIED with a FAIL line inside is still refused');
  assert.match(ui.acceptBlocker(meta({ agent: 'qamcp' })), /Not a UI Tests/);
});

test('an accepted run can be accepted again only when its test does not exist', () => {
  const run = meta({ accepted: { at: 1, testRun: 't1' } }), test = (over) => ({ agent: 'autotest', status: 'done', files: [{ path: 'ts-playwright/tests/a.spec.ts' }], staging: { state: 'pending' }, ...over });
  assert.match(ui.acceptBlocker(run), /Already accepted/, 'nothing is known of the test');
  for (const there of [test({ status: 'running', files: [] }), test({}), test({ staging: { state: 'saved' } })]) assert.match(ui.acceptBlocker(run, there), /Already accepted/, JSON.stringify(there));
  for (const lost of [null, test({ status: 'failed' }), test({ status: 'cancelled' }), test({ files: [] }), test({ staging: { state: 'discarded' } })]) assert.strictEqual(ui.acceptBlocker(run, lost), '', JSON.stringify(lost));
  assert.match(ui.acceptBlocker({ ...run, reportStatus: 'FAILED' }, null), /not VERIFIED/, 'the other rules still hold');
});

test('the test-writing task has the report, the rules and env-var login, never the password', () => {
  const flow = ui.buildFlow(meta(), [{ type: 'browser', text: 'click · button "Log in"', input: '{"element":"button \\"Log in\\""}' }, { type: 'browser', text: 'snapshot', input: '{}' }]);
  assert.match(flow, /PAGE: https:\/\/t\.example\.com\/login/);
  assert.match(flow, /E2E_USERNAME and E2E_PASSWORD/);
  assert.match(flow, /storageState/);
  assert.match(flow, /\[a1\] PASS/);
  assert.match(flow, /click · button "Log in"/);
  assert.doesNotMatch(flow, /snapshot/, 'reading the page is not an action of the test');
  assert.match(ui.buildFlow(meta({ hasLogin: false }), []), /LOGIN: none/);
});

test('auditReport: status must follow the lines, FAIL needs Findings, sections are required', () => {
  const ok = 'STATUS: VERIFIED\n--- TREŚĆ ---\n## Steps\n[s1] PASS — open → heading "Login"\n## Checks\n[a1] PASS — heading "Login" (after s1)\n## Findings\nNone\n--- KONIEC TREŚCI ---';
  assert.deepEqual(ui.auditReport(ok, 'VERIFIED', { seen: ['- heading "Login" [ref=e1]'], actions: 1 }), []);
  const codes = (r, st, o) => ui.auditReport(r, st, o).map((i) => i.code).sort();
  assert.deepEqual(codes(ok.replace('[a1] PASS', '[a1] FAIL'), 'VERIFIED', { seen: ['heading "Login"'], actions: 1 }), ['status-mismatch', 'ui-findings-empty']);
  assert.deepEqual(codes(ok, 'FAILED', { seen: ['heading "Login"'], actions: 1 }), ['status-mismatch']);
  assert.deepEqual(codes('STATUS: VERIFIED\n[s1] PASS — x\n[a1] PASS — y', 'VERIFIED', { actions: 1 }), ['missing-section']);
});

test('quoted: a quoted text too short to prove anything still ends where it ends', () => {
  assert.deepEqual(ui.quoted('[s2] PASS — click button "OK" → the page shows "Saved" and "No" is gone'), ['Saved']);
  assert.deepEqual(ui.quoted('[a1] PASS — row "7" of table "Orders" has „Zapisano” and "Order 13…"'), ['Orders', 'Zapisano', 'Order 13']);
  const report = '## Steps\n[s1] PASS — click button "OK" → the page shows "Saved"\n## Checks\n[a1] PASS — heading "Saved" (after s1)\n## Findings\nNone';
  assert.deepEqual(ui.auditReport(report, 'VERIFIED', { seen: ['- heading "Saved"'], actions: 1 }), [], 'the words between two quotes are no evidence that is missing');
});

test('auditReport: quoted texts of PASS lines must have been shown by the browser or typed by the agent', () => {
  const r = '## Steps\n[s1] PASS — fill textbox "Email" with "a@b.test" → heading "Welcome"\n[s2] FAIL — click "Next" → page "Nowhere"\n## Checks\n[a1] PASS — text "Order 42 placed" (after s1)\n## Findings\n- Next is broken';
  const seen = ['- textbox "Email" [ref=e2]\n- heading "Welcome" [level=1]\n- button "Next"', '{"element":"Email","text":"a@b.test"}'];
  const iss = ui.auditReport(r, 'FAILED', { seen, actions: 3 });
  assert.deepEqual(iss.map((i) => i.code), ['ui-text-not-seen']);
  assert.deepEqual(iss[0].items, ['[a1] "Order 42 placed"'], 'a FAIL line may quote what was expected, when one of its quotes was shown');
  // A FAIL line none of whose quotes the browser ever returned: what the page showed is not in evidence.
  const bad = ui.auditReport(r.replace('click "Next" → page "Nowhere"', 'expected "Saved" → it showed "Error 500"'), 'FAILED', { seen, actions: 3 });
  assert.deepEqual(bad.map((i) => i.code), ['ui-fail-not-seen', 'ui-text-not-seen']);
  assert.deepEqual(bad[0].items, ['[s2] "Saved", "Error 500"']);
  assert.deepEqual(ui.auditReport('## Steps\n[s1] FAIL — the request returned 404\n## Checks\n## Findings\n1. x (s1)', 'FAILED', { seen, actions: 1 }).map((i) => i.code), [], 'a FAIL line without quotes is not judged');
  assert.deepEqual(ui.auditReport(r, 'FAILED', { seen: [], actions: 3, seenRecorded: false }), [], 'no snapshots recorded (older runner): no claim check');
});

test('auditReport: steps without browser actions are caught', () => {
  const r = '## Steps\n' + Array.from({ length: 9 }, (_, i) => `[s${i + 1}] PASS — step`).join('\n') + '\n## Checks\n[a1] PASS — ok\n## Findings\nNone';
  assert.deepEqual(ui.auditReport(r, 'VERIFIED', { actions: 0 }).map((i) => i.code), ['ui-no-actions']);
  assert.deepEqual(ui.auditReport(r, 'VERIFIED', { actions: 2 }).map((i) => i.code), ['ui-steps-without-actions']);
  assert.deepEqual(ui.auditReport(r, 'VERIFIED', { actions: 4 }), []);
});

test('correction prompt for a UI report names the problems and keeps the format', () => {
  const p = require('../lib/report-format').correctionPrompt('uitest', [{ code: 'ui-text-not-seen', text: '1 quoted text never appeared' }]);
  assert.match(p, /never appeared/); assert.match(p, /take a snapshot now/); assert.match(p, /Never write the password/);
});

test('navigation numbers: actions per check, wasted calls, pages and returns; typed values never logged', () => {
  const nav = require('../lib/ui-nav');
  assert.strictEqual(nav.pageUrl('### Page\n- Page URL: http://shop.test/#/cart\n- Page Title: Shop'), 'http://shop.test/#/cart');
  assert.strictEqual(nav.describe('browser_fill_form', { fields: [{ name: 'Password', value: 'Secret123' }] }), 'form: Password');
  assert.strictEqual(nav.describe('browser_type', { element: 'textbox "Password"', text: 'Secret123' }), 'textbox "Password"');
  assert.strictEqual(nav.kindOf('browser_find'), 'read');
  assert.strictEqual(nav.kindOf('browser_click'), 'action');
  const t = 1000;
  const lines = [
    { t, ms: 500, tool: 'browser_navigate', kind: 'action', url: 'http://s.test/' },
    { t: t + 600, ms: 100, tool: 'browser_snapshot', kind: 'read', url: 'http://s.test/' },
    { t: t + 800, ms: 300, tool: 'browser_click', kind: 'action', url: 'http://s.test/cart?x=1' },
    { t: t + 1200, ms: 300, tool: 'browser_click', kind: 'action', error: true },
    { t: t + 1600, ms: 200, tool: 'browser_navigate_back', kind: 'action', url: 'http://s.test/' },
    { t: t + 1900, ms: 0, tool: 'browser_click', kind: 'action', refused: 'repeat', error: true },
    { t: t + 2000, ms: 1000, tool: 'browser_click', kind: 'action', url: 'http://s.test/cart?x=2' },
  ];
  const m = nav.metrics(lines, { checks: 3 });
  assert.strictEqual(m.actions, 6);
  assert.strictEqual(m.reads, 1);
  assert.strictEqual(m.actionsPerCheck, 2);
  assert.deepStrictEqual([m.wasted, m.errors, m.back, m.refused.repeat], [3, 1, 1, 1]);
  assert.deepStrictEqual([m.pages, m.returns], [2, 2], 'the query string is not a new page; coming back twice is counted');
  assert.strictEqual(m.seconds, 3);
  assert.match(nav.text(m), /6 actions.*3 wasted/);
  assert.strictEqual(nav.metrics([]), null);
});

test('memory of controls: locators of worked actions are kept per page, a failing one is forgotten, typed values never', () => {
  const fs = require('fs'), path = require('path'), os = require('os');
  const mem = require('../lib/ui-memory');
  const nav = require('../lib/ui-nav');
  assert.equal(nav.ranCode("### Ran Playwright code\n```js\nawait page.getByRole('link', { name: 'Cart' }).click();\n```\n### Page\n- Page URL: http://s.test/#/cart"), "await page.getByRole('link', { name: 'Cart' }).click();");
  assert.deepEqual(mem.parseCode("await page.getByRole('textbox', { name: 'Code' }).fill('SAVE10');"), { locator: "getByRole('textbox', { name: 'Code' })", action: 'fill' });
  assert.equal(mem.parseCode("await page.goto('http://s.test/');"), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-mem-'));
  const o = 'http://s.test';
  const run = [
    { kind: 'action', tool: 'browser_navigate', from: '', code: "await page.goto('http://s.test/#/cart');" },
    { kind: 'action', tool: 'browser_fill_form', from: 'http://s.test/#/cart?x=1', code: "await page.getByRole('textbox', { name: 'Code' }).fill('SAVE10');\nawait page.getByRole('textbox', { name: 'Password' }).fill(process.env['UI_PASSWORD']);" },
    { kind: 'action', tool: 'browser_click', from: 'http://s.test/#/cart', code: "await page.getByRole('button', { name: 'Apply' }).click();" },
    { kind: 'action', tool: 'browser_click', from: 'http://s.test/#/cart', error: true, code: "await page.getByRole('button', { name: 'Broken' }).click();" },
    { kind: 'action', tool: 'browser_click', from: 'http://other.test/', code: "await page.getByRole('button', { name: 'Away' }).click();" },
  ];
  mem.learn(dir, o, run);
  const t = mem.text(dir, o);
  assert.match(t, /^- http:\/\/s\.test\/#\/cart: /);
  assert.match(t, /getByRole\('button', \{ name: 'Apply' \}\) \(click\)/);
  assert.doesNotMatch(t, /SAVE10|UI_PASSWORD|Broken|Away/, 'no values, no failed action, no other site');
  // The agent used a known locator and it no longer matched, twice: forgotten.
  const fail = { kind: 'action', tool: 'browser_click', from: 'http://s.test/#/cart', error: true, sel: "getByRole('button', { name: 'Apply' })" };
  mem.learn(dir, o, [fail]);
  assert.match(mem.text(dir, o), /Apply/, 'one failure against one success: kept');
  mem.learn(dir, o, [fail]);
  assert.doesNotMatch(mem.text(dir, o), /Apply/);
  assert.equal(mem.text(dir, 'http://new.test'), '');
  // How many actions of a run went straight to a remembered control, and how many of those no longer matched.
  const known = mem.locators(dir, o);
  assert.ok(known.has("getByRole('textbox', { name: 'Code' })"));
  const m = nav.metrics([
    { t: 1, kind: 'action', tool: 'browser_fill_form', sel: "getByRole('textbox', { name: 'Code' })" },
    { t: 2, kind: 'action', tool: 'browser_click', sel: "getByRole('textbox', { name: 'Code' })", error: true },
    { t: 3, kind: 'action', tool: 'browser_click', sel: "getByRole('button', { name: 'New' })" },
  ], { known });
  assert.deepEqual({ used: m.memory.used, failed: m.memory.failed }, { used: 1, failed: 1 });
  assert.match(nav.text(m), /1 from remembered controls \(1 no longer matched\)/);
  assert.equal(nav.metrics([{ t: 1, kind: 'action', tool: 'browser_click' }]).memory, undefined, 'no memory: no number');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('budget proxy: a snapshot ref is not logged as a locator, a locator is', async () => {
  const fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-sel-'));
  const server = path.join(dir, 'server.js');
  fs.writeFileSync(server, "require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'ok' }] } })); });");
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'ui-budget-proxy.js'), path.join(dir, 'ui-limit.json'), '9', '9', 'https://t.example.com', '--', process.execPath, server]);
  ['e12', 'f1e3', "getByRole('button', { name: 'Apply' })"].forEach((target, i) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'browser_click', arguments: { target } } }) + '\n'));
  p.stdin.end();
  await new Promise((r) => p.on('close', r));
  const sels = require('../lib/ui-nav').read(dir).map((l) => l.sel);
  assert.deepEqual(sels, [undefined, undefined, "getByRole('button', { name: 'Apply' })"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('screenshots: allowed on request, a few per run, then refused alone without ending the run', () => {
  const { budget } = require('../lib/ui-budget');
  const b = budget({ actions: 10, reads: 50, shots: 2 });
  assert.equal(b.take('browser_take_screenshot').ok, true);
  assert.equal(b.take('browser_take_screenshot').ok, true);
  const no = b.take('browser_take_screenshot');
  assert.equal(no.ok, false);
  assert.equal(no.kind, 'shots');
  assert.equal(no.reason, undefined, 'not the end of the budget');
  assert.equal(b.take('browser_snapshot').ok, true);
  const s = ui.playwrightServer({ origin: 'http://s.test', workDir: W });
  assert.equal(s.args[s.args.indexOf('--image-responses') + 1], 'allow');
  assert.match(ui.OVERRIDE_UITEST, /boxes: true/);
  assert.match(ui.OVERRIDE_UITEST, /browser_find/, 'cheaper reads: a part of the page or one control');
  const m = require('../lib/ui-nav').metrics([{ t: 1, ms: 1, tool: 'browser_take_screenshot', kind: 'read' }, { t: 2, ms: 0, tool: 'browser_take_screenshot', kind: 'read', refused: 'shots', error: true }]);
  assert.deepEqual([m.shots, m.refused.shots, m.wasted], [1, 1, 1]);
});

test('data tag: one per run, in the prompt, and the test writer is told to make it fresh at run time', () => {
  const u = require('../lib/uitest');
  // The id of a run begins with its date: two runs of one month must not share their data.
  assert.equal(u.dataTag('20261230163917-616c'), 'ft17616c'); assert.notEqual(u.dataTag('20261230163917-616c'), u.dataTag('20261201080000-1f2e'));
  assert.equal(u.dataTag('20261230163917-616c', "fill('anna_ft202612')"), 'ft202612', 'an older run is read with the tag it typed');
  assert.equal(u.dataTag('20261230163917-616c', "fill('anna_ft17616c')"), 'ft17616c');
  assert.match(u.uiPrompt({ goal: 'x', url: 'https://t.example.com', tag: 'ft3a9c1e' }), /TEST DATA:[\s\S]*anna_ft3a9c1e/);
  assert.doesNotMatch(u.uiPrompt({ goal: 'x', url: 'https://t.example.com' }), /TEST DATA:/);
  const flow = u.buildFlow({ id: '20261230163917-3a9c1e', url: 'https://t.example.com', ticket: 't', report: '[s1] PASS — typed anna_ft3a9c1e' }, []);
  assert.match(flow, /Date\.now\(\)\.toString\(36\)[\s\S]*ft3a9c1e/);
  assert.doesNotMatch(u.buildFlow({ id: '3a9c1e7f0b2d', url: 'https://t.example.com', ticket: 't', report: '[s1] PASS — no data' }, []), /fresh tag/);
});

test('siteRefused: a bot-protection page on the first step is the site refusing the browser, not a defect', () => {
  const blocked = `[s1] FAIL — Opened https://op.gg/pl → the page did not load. It answered HTTP 403 with the title "ERROR: The request could not be satisfied" and the heading "403 ERROR".

## Checks
[a1] FAIL — The page is shown; instead the page showed the heading "The request could not be satisfied." and the text "Request blocked." (after s1)`;
  const why = ui.siteRefused(blocked);
  assert.match(why, /refused the test browser \(HTTP 403\)/);
  assert.equal(ui.siteRefused(REPORT), '', 'a normal report is not a refusal');
  // An app that worked for several steps and then quotes "Access denied" itself is tested normally.
  assert.equal(ui.siteRefused(REPORT + '\n[s3] FAIL — open /admin → "Request blocked"'), '');
});
