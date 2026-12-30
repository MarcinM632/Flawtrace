// What a page showed and when (lib/ui-shown.js). On Vikunja a fixed bug was called "still there", because the text of the
// failure stood in the field the repeat itself had typed it into; and a saved scenario passed without the agent although
// saving, deleting or the state of a button was broken, because the name had been somewhere on some page.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const s = require('../lib/ui-shown');
const bl = require('../lib/ui-baseline');
const uc = require('../lib/ui-confirm');
const D = require('../lib/defects');

const pw = require('../lib/pentest-browser').loadPlaywright();
const skip = pw ? false : 'Playwright is not installed';
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));

test('what a line says of a quoted text: that it is there, or that it is not', () => {
  const at = (line) => s.quotes(line).map((x) => [x.q, x.no]);
  for (const [line, no] of /** @type {[string, boolean][]} */ ([
    ['the list no longer shows "Xxx"', true], ['after the link is deleted the page shows "Xxx"', false], ['"Xxx" was removed from the list', true], ['no message "Xxx" appears after Save', true],
    ['the page does not show "Xxx"', true], ["the page doesn't show \"Xxx\"", true], ['the list contains 3 rows and "Xxx" is not among them', true], ['button "Delete Xxx" is not shown', true], ['the status is not "Saved"', true],
    ['the dialog "Delete task" closes', true], ['the list no longer contains the row with the name "Xxx"', true], ['lista nie pokazuje "Xxx"', true], ['"Xxx" zniknął z listy', true], ['the page is missing "Xxx"', true],
    ['button "Next" is not disabled', false], ['"Next" is no longer disabled', false], ['link "Xxx" is not deleted', false], ['"Xxx" has not been removed', false], ['after the link is deleted the status is "Done"', false],
    ['"Save" is enabled without a name', false], ['without a name the page shows "Name is required"', false], ['the message "Xxx was deleted" appears', false], ['the status should read "Code expired"', false], ['a password of 7 letters is refused: "Too short"', false],
  ])) assert.equal(at(line)[0][1], no, line);
  assert.deepEqual(at('the list shows only "Yyy", not "Xxx"'), [['Yyy', false], ['Xxx', true]]);
  assert.deepEqual(at('it does not show "Yyy" or "Xxx"'), [['Yyy', true], ['Xxx', true]]);
  assert.deepEqual(at('it shows "Yyy" instead of "Xxx"'), [['Yyy', false], ['Xxx', true]]);
  assert.deepEqual(at('"Yyy" and "Xxx" are gone after Delete'), [['Yyy', true], ['Xxx', true]]);
  assert.deepEqual(at('the list shows "Yyy" and "Xxx" is gone'), [['Yyy', false], ['Xxx', true]]);
  // Of a step only what the page showed after it is told of the page.
  assert.deepEqual(s.quotes('[s4] FAIL — pressed "Delete" → "Xxx" stays in the list').map((x) => [x.q, x.told]), [['Delete', false], ['Xxx', true]]);
  assert.deepEqual(s.speaks('[s2] PASS — selected "Admin" in combobox "Role"').state, false, 'what was done is no state');
  assert.deepEqual(['[a1] FAIL — after Delete the list still shows "Xxx"', '[a2] PASS — button "Next" is disabled', '[a3] PASS — heading "Checked out"', '[a4] FAIL — the field "Name" is empty'].map((l) => { const x = s.speaks(l); return [x.stays, x.state, x.field]; }),
    [[true, false, false], [false, true, false], [false, false, false], [false, false, true]]);
});

test('a page: a typed name in its field is not shown by the application, on a page opened later it is; the states of controls', () => {
  const r = s.reader(), form = (name, rest = '') => `- heading "Links" [level=1] [ref=e2]\n- textbox "Name (optional)" [ref=e4]:\n  - /placeholder: Name\n  - text: ${name}\n- 'row "1 ${name} Delete" [ref=e5]':\n  - cell "1" [ref=e6]\n  - cell "${name}" [ref=e7]:\n    - textbox "Row" [ref=e8]: ${name}\n  - button "Delete" [disabled] [ref=e9]${rest}`;
  r.did({ typed: ['my link'] });
  const one = r.read({ snapshot: form('my link'), text: 'Links', url: 'http://t.test/a' });
  assert.equal(s.level(one, 'my link'), s.TYPED, 'neither the field nor the row that is named after it'); assert.equal(s.level(one, 'Links'), s.SHOWN);
  assert.deepEqual([...one.states.get('delete')], ['disabled']); assert.deepEqual([...one.states.get('row')], ['']);
  const saved = r.read({ snapshot: form('my link', '\n- listitem [ref=e10]: my link'), text: 'Links', url: 'http://t.test/a' });
  assert.equal(s.level(saved, 'my link'), s.SHOWN);
  assert.equal(s.level(r.read({ snapshot: form('my link'), url: 'http://t.test/a/1/edit' }), 'my link'), s.BACK, 'another page put it there');
  assert.equal(s.level(r.read({ snapshot: form('other'), url: 'http://t.test/a' }), 'other'), s.SHOWN, 'a value nobody typed');
  const all = s.seenPage(['### Ran Playwright code\n```js\nawait page.getByRole(\'textbox\').fill(\'my link\');\n```\n### Snapshot\n```yaml\n' + form('my link') + '\n```'], ['my link']);
  assert.equal(s.level(all, 'my link'), s.TYPED, 'the code of the step only repeats what was typed');
});

test('the code of the browser server: a comment is no step, a call over several lines is one, a drag names two elements', () => {
  const steps = (code, more = {}) => uc.stepsOf([{ kind: 'action', tool: 'x', code, ...more }]);
  assert.deepEqual(steps("// Press Escape\nawait page.keyboard.press('Escape');").steps.map((x) => [x.kind, x.call.args]), [['keyboard', ['Escape']]]);
  assert.deepEqual(steps("await page.getByRole('link', { name: 'Two' }).click({\n  button: 'right'\n});").steps[0].call.args, [{ button: 'right' }]);
  assert.deepEqual(steps("await page.getByText('Card (1)').dragTo(page.getByText('Done'));").steps[0].call.to.map((c) => c.args[0]), ['Done']);
  assert.match(steps("await page.locator('li:nth-child(2)').dragTo(page.getByText('Done'));").stop, /place of a list/);
  assert.match(steps("await page.getByText('a').dragTo(page.evaluate('x'));").stop, /not allowed/);
  assert.equal(steps('await page.setViewportSize({ width: 900, height: 700 });').steps[0].call.args[0].width, 900);
  assert.deepEqual(steps("await page.getByLabel('A').fill('1');\nawait page.getByLabel('A').press('Enter');").steps.map((x) => x.act), [1, 1], 'two lines, one action');
  const asked = steps(undefined, { answer: { accept: true } }).steps[0];
  assert.deepEqual([asked.kind, asked.accept], ['dialog', true]); assert.match(steps(undefined).stop, /recorded no code/);
});

test('the browser proxy keeps the pages of a run beside its log, and what was answered to a question of the browser', async () => {
  const dir = tmp('ft-pages-'), shots = path.join(dir, 'shots'), fake = path.join(dir, 'fake.js'), yaml = '- heading "Links" [level=1] [ref=e2]';
  const answers = { browser_snapshot: `### Page\n- Page URL: https://t.example.com/\n### Snapshot\n\`\`\`yaml\n${yaml}\n\`\`\``, browser_click: `### Ran Playwright code\n\`\`\`js\nawait page.getByText('x').click();\n\`\`\`\n### Page\n- Page URL: https://t.example.com/\n### Snapshot\n- [Snapshot](some/where/page-1.yml)`, browser_handle_dialog: '### Page\n- Page URL: https://t.example.com/' };
  fs.writeFileSync(fake, `const a = ${JSON.stringify(answers)}; require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: a[m.params.name] }] } }) + '\\n'); });`);
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'ui-budget-proxy.js'), path.join(dir, 'ui-limit.json'), '9', '20', 'https://t.example.com', '0', '0', '0', '--', process.execPath, fake, '--output-dir', shots]);
  const wait = new Map(); let buf = '', n = 0;
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (wait.has(m.id)) wait.get(m.id)(m); } });
  const ask = (name, args) => new Promise((ok) => { wait.set(++n, ok); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
  try {
    await ask('browser_snapshot', {}); await ask('browser_click', { element: 'x', target: '#x' }); await ask('browser_snapshot', { target: '#part' }); await ask('browser_handle_dialog', { accept: true, promptText: 'Eve' });
    const log = require('../lib/ui-nav').read(dir);
    assert.match(log[0].page, /^seen-\w+-1\.yml$/); assert.equal(fs.readFileSync(path.join(shots, log[0].page), 'utf8'), yaml);
    assert.equal(log[1].page, 'page-1.yml'); assert.equal(log[2].page, undefined, 'a part of the page is not the page');
    assert.deepEqual(log[3].answer, { accept: true, text: 'Eve' }); assert.equal(s.isStep(log[3]), true);
  } finally { p.kill(); }
});

/**
 * A list with links that are added and deleted (the browser asks first), and a button that is disabled on a full list.
 * mode switches its bugs on and off.
 */
async function app() {
  const mode = { save: true, del: true, full: true, late: 0 }; let items = [];
  const server = http.createServer((q, r) => {
    let b = ''; q.on('data', (c) => { b += c; }).on('end', () => {
      if (q.method === 'POST') { const x = JSON.parse(b || '{}'); if (q.url === '/add' && mode.save) items.push(x.name); if (q.url === '/del' && mode.del) items = items.filter((i) => i !== x.name); return setTimeout(() => r.end('{}'), mode.late); }
      if (q.url === '/items') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify(items)); }
      r.setHeader('content-type', 'text/html');
      return r.end(`<!doctype html><title>Links</title><h1>Projects</h1><label>Name <input id="n"></label><button id="add">Add</button><ul id="l"></ul><button ${mode.full ? 'disabled' : ''}>Next</button><script>
        const el = (i) => document.getElementById(i), post = (u, b) => fetch(u, { method: 'POST', body: JSON.stringify(b) }).then(draw);
        const draw = async () => { const x = await (await fetch('/items')).json(); el('l').innerHTML = ''; for (const i of x) { const li = document.createElement('li'), d = document.createElement('button'); li.textContent = i + ' '; d.textContent = 'Delete'; d.onclick = () => { if (confirm('Delete ' + i + '?')) post('/del', { name: i }); }; li.append(d); el('l').append(li); } };
        el('add').onclick = () => post('/add', { name: el('n').value }); el('n').onkeydown = (e) => { if (e.key === 'Enter') el('add').click(); }; draw();</script>`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  return { mode, url: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/`, clean: () => { items = []; }, close: () => server.close() };
}
const NAME = 'ftabc123 one', act = (code) => ({ kind: 'action', tool: 'browser_x', code }), yes = { kind: 'action', tool: 'browser_handle_dialog', answer: { accept: true } };
const add = [act(`await page.getByRole('textbox', { name: 'Name' }).fill('${NAME}');`), act("await page.getByRole('button', { name: 'Add' }).click();")];
const del = [act(`await page.getByRole('listitem').filter({ hasText: '${NAME}' }).getByRole('button', { name: 'Delete' }).click();`), yes];
/** A run on the app: its steps, done in a browser, with the page kept after each of them as the proxy keeps it. */
async function run(a, steps) {
  a.clean();
  const dir = tmp('ft-run-'), lines = [act(`await page.goto('${a.url}');`), ...steps], seen = [], b = await pw.chromium.launch();
  try {
    const page = await b.newPage(), answers = lines.filter((l) => l.answer).map((l) => l.answer.accept);
    page.on('dialog', (d) => { seen.push(`- ["confirm" dialog with message "${d.message()}"]`); return answers.shift() ? d.accept() : d.dismiss(); });
    const nav = [];
    for (const [i, l] of lines.entries()) {
      if (l.code) await new (Object.getPrototypeOf(async () => {}).constructor)('page', l.code)(page);
      if (lines[i + 1] && lines[i + 1].answer) { nav.push({ ...l, url: page.url() }); continue; } // the question is open: there is no page to read
      await page.waitForTimeout(400);
      const text = await page.locator('body').ariaSnapshot({ mode: 'ai' }), file = `page-${i}.yml`;
      fs.writeFileSync(path.join(dir, file), text); seen.push('```yaml\n' + text + '\n```');
      nav.push({ ...l, url: page.url() }, { kind: 'read', tool: 'browser_snapshot', url: page.url(), page: file });
    }
    return { nav, seen, was: s.ofRun(nav, dir) };
  } finally { await b.close(); }
}

test('on a real page', { skip, timeout: 300000, concurrency: true }, (t) => Promise.all([
  t.test('a saved scenario: broken saving, broken deleting and another state of a button hand the run to the agent', scenario),
  t.test('a retest without a model: the failure is there again on the broken page and gone on the fixed one', retest),
  t.test('the replay presses keys and answers the questions of the browser as the run did', keys),
]));

async function scenario() {
  const a = await app(), dir = tmp('ft-bl-');
  /** The accepted run of a scenario, kept as the app keeps it. */
  const accepted = async (goal, steps, report) => {
    const { nav, seen, was } = await run(a, steps), id = goal.replace(/\W/g, '');
    assert.ok(bl.saveSteps(dir, id, nav, s.facts(report, was, s.seenPage(seen, was.typed)))); assert.ok(bl.accept(dir, { id, url: a.url, ticket: goal, report, reportStatus: 'VERIFIED' }));
    return async () => { a.clean(); const c = await bl.check({ baseline: bl.find(dir, { url: a.url, goal }), url: a.url }); return { ok: c.allHeld, checks: c.checks, prompt: bl.promptText(c), stop: c.stop }; };
  };
  try {
    const saves = await accepted('adds', add, `[s1] PASS — press "Add"\n[a1] PASS — after "Add" the list shows "${NAME}"`);
    let c = await saves(); assert.equal(c.ok, true, JSON.stringify(c));
    a.mode.save = false; c = await saves(); a.mode.save = true;
    assert.equal(c.ok, false, 'the name is only in the field it was typed into'); assert.deepEqual(c.checks[1].missing, [NAME]); assert.match(c.prompt, /not seen again: "ftabc123 one"/);
    a.mode.late = 4000; c = await saves(); a.mode.late = 0; assert.equal(c.ok, true, 'a slow answer is waited for: ' + JSON.stringify(c));

    const deletes = await accepted('deletes', [...add, ...del], `[s1] PASS — press "Delete" → the browser asks "Delete ${NAME}?"\n[a1] PASS — after "Delete" the list no longer shows "${NAME}"`);
    c = await deletes(); assert.equal(c.ok, true, JSON.stringify(c));
    a.mode.del = false; c = await deletes(); a.mode.del = true;
    assert.equal(c.ok, false, 'it was gone then and is there now'); assert.deepEqual(c.checks[1].still, [NAME]); assert.match(c.prompt, /still there: "ftabc123 one"/);

    const full = await accepted('full', [], '[a1] PASS — button "Next" is disabled under "Projects"');
    c = await full(); assert.equal(c.ok, true, JSON.stringify(c));
    a.mode.full = false; c = await full(); a.mode.full = true;
    assert.equal(c.ok, false); assert.deepEqual(c.checks[0].missing, ['Next (disabled)'], 'the state of the accepted run');

    // A scenario accepted before the pages were kept: what only a page could tell is no evidence, so the agent runs.
    const old = { ...bl.find(dir, { url: a.url, goal: 'full' }), shown: undefined };
    assert.equal((await bl.check({ baseline: old, url: a.url })).checks[0].result, 'no evidence');
  } finally { a.close(); }
}

async function retest() {
  const a = await app();
  /** A defect found on the broken page, confirmed by the repeat right after the run, as the app keeps it. */
  const found = async (steps, line) => {
    const { nav, seen, was } = await run(a, steps); a.clean();
    const c = await uc.confirm({ report: line, seen, navLines: nav, url: a.url, was });
    assert.equal(c.fails[0].result, 'reproduced', JSON.stringify(c));
    const store = D.create({ dataDir: tmp('ft-def-'), sources: { read: () => ({}), jiraRest: () => null }, runMeta: () => ({ id: 'r1', url: a.url, confirm: c }), uiSteps: () => nav.filter(s.isStep), replayUi: (o) => uc.replay(o) });
    const ref = c.fails[0].ref, d = store.fromCase({ id: 'c', ticket: 'T-1', options: {}, stages: { ui: { runId: 'r1' } }, confirm: { items: [{ id: `ui:${ref}`, layer: 'ui', title: 't', decision: 'defect', members: [{ ref, text: line }] }] } })[0];
    assert.equal(d.retestable, '');
    return async () => { a.clean(); return (await store.retest(d.id)).retests[0]; };
  };
  try {
    a.mode.del = false;
    let again = await found([...add, ...del], `[a1] FAIL — after "Delete" the list still shows "${NAME}"`);
    let r = await again(); assert.equal(r.result, 'reproduces', r.why); assert.match(r.why, /shows again: .*ftabc123 one/);
    a.mode.del = true; r = await again(); assert.equal(r.result, 'not reproduced', r.why); assert.match(r.why, /no longer shows .*"ftabc123 one" where the test showed it/);

    a.mode.full = false;
    again = await found([], '[a1] FAIL — "Next" under "Projects" should be disabled, but it is enabled');
    r = await again(); assert.equal(r.result, 'reproduces', r.why);
    a.mode.full = true; r = await again(); assert.equal(r.result, 'not reproduced', r.why); assert.match(r.why, /"Next" is now disabled \(in the test: enabled, not selected\)/);

    a.mode.save = false;
    again = await found(add, `[a1] FAIL — after "Add" the list does not show "${NAME}"`);
    r = await again(); assert.equal(r.result, 'reproduces', r.why); assert.match(r.why, /shows again: "Add"|does not show "ftabc123 one"/);
    a.mode.save = true; r = await again(); assert.equal(r.result, 'not reproduced', r.why); assert.match(r.why, /now shows "ftabc123 one", which was missing/);
  } finally { a.close(); }
}

async function keys() {
  const a = await app();
  const go = (nav, tag = '') => { a.clean(); return uc.replay({ url: a.url, navLines: [act(`await page.goto('${a.url}');`), ...nav], tag }); };
  try {
    const enter = act("// Press Enter\nawait page.keyboard.press('Enter');");
    let r = await go([add[0], enter, ...del], 'ftabc123');
    assert.equal(r.stop, ''); assert.equal(r.ran, 5); assert.ok(r.texts.includes(`Delete ${NAME}?`), 'the question is on the record, in the words of the run');
    assert.equal(s.level(r.pages[r.pages.length - 1], NAME), s.TYPED, 'deleted');
    r = await go([...add, del[0], { ...yes, answer: { accept: false } }]);
    assert.equal(r.stop, ''); assert.equal(s.level(r.pages[r.pages.length - 1], NAME), s.SHOWN, 'refused, so it stays');
    r = await go([...add, yes]); assert.match(r.stop, /asked nothing this time/);
  } finally { a.close(); }
}
