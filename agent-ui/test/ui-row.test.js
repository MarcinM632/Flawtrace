// The replay of a run's page steps on an environment other people use too. A real run on Vikunja recorded the button that
// removes a link by its place ("the 11th row"); repeated later, the click deleted three links of somebody else. The run
// now writes down which record it acted on (lib/ui-row.js), and the replay deletes nothing it did not make (lib/ui-own.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const row = require('../lib/ui-row');
const own = require('../lib/ui-own');
const { confirm, replay, stepsOf } = require('../lib/ui-confirm');
const { judgeUi } = require('../lib/defects');

const skip = require('../lib/pentest-browser').loadPlaywright() ? false : 'Playwright is not installed';

const TABLE = `- table [ref=e10]:
  - rowgroup [ref=e11]:
    - row [ref=e12]:
      - cell [ref=e13]:
        - paragraph [ref=e14]: ft17616c share
        - paragraph [ref=e15]:
          - text: Shared by
          - strong [ref=e16]: anna
        - textbox [ref=e17]: http://t.test/share/x1/auth
      - cell [ref=e18]:
        - combobox "View" [ref=e19]:
          - option "List" [selected]
      - cell [ref=e20]:
        - button [ref=e21] [cursor=pointer]
    - 'row "12 Bob: share Shared by anna" [ref=e30]':
      - cell "12" [ref=e31]
      - cell "Bob: share Shared by anna" [ref=e32]:
        - paragraph [ref=e33]: "Bob: share"
        - paragraph [ref=e34]:
          - text: Shared by
          - strong [ref=e35]: anna
      - cell [ref=e36]:
        - button [ref=e37] [cursor=pointer]`;
const CARDS = `- list [ref=e1]:
  - listitem [ref=e2]:
    - heading "To do" [level=2] [ref=e3]
    - generic [ref=e4]:
      - generic [ref=e5]:
        - generic [ref=e6]: Card of Bob
        - button [ref=e7]
      - generic [ref=e8]:
        - generic [ref=e9]: ft17616c card
        - generic [ref=e10]:
          - generic [ref=e11]:
            - button [ref=e12]
          - generic [ref=e13]:
            - button [ref=e14]
  - listitem [ref=e20]:
    - link [ref=e21]:
      - /url: /home
- button "Save" [ref=e40]`;
/** A part of a page with a form and the list of the links made so far, beside a part with a button of the same name. */
const PARTS = `- dialog "Share this project" [ref=e1]:
  - generic [ref=e2]:
    - heading "Shared with users" [level=3] [ref=e3]
    - button "Share" [disabled] [ref=e4]
  - generic [ref=e5]:
    - heading "Share links What is a share link?" [level=3] [ref=e6]
    - generic [ref=e7]:
      - text: Name
      - textbox "Name" [ref=e8]:
        - /placeholder: e.g. Lorem Ipsum
        - text: ft17616c share
      - button "Share" [ref=e9] [cursor=pointer]
    - table [ref=e10]:
      - rowgroup [ref=e11]:
        - row "ft17616c first Shared by anna http://t.test/share/x1/auth Remove a share" [ref=e12]:
          - cell "ft17616c first Shared by anna" [ref=e13]
          - cell "http://t.test/share/x1/auth" [ref=e14]:
            - textbox [ref=e15]: http://t.test/share/x1/auth
          - cell "Remove a share" [ref=e16]:
            - button "Remove a share" [ref=e17]
${['Ann', 'Tom', 'Eve', 'Max'].map((n, i) => `        - row "${n}'s link Remove a share" [ref=e${20 + 2 * i}]:
          - cell "${n}'s link" [ref=e${21 + 2 * i}]`).join('\n')}`;

test('the row of an element in a page snapshot: what only it says comes first; a card is a box beside others with the same control', () => {
  assert.deepEqual(row.rowOf(TABLE, 'e21'), { in: 'row', says: ['ft17616c share', 'View', 'Shared by', 'anna'], fields: ['http://t.test/share/x1/auth'] });
  assert.deepEqual(row.rowOf(TABLE, 'e37'), { in: 'row', says: ['Bob: share', '12', 'Shared by', 'anna'] }, 'a number says little about a record');
  assert.deepEqual(row.rowOf(CARDS, 'e14'), { in: 'box', says: ['ft17616c card'] }); assert.deepEqual(row.rowOf(CARDS, 'e7'), { in: 'box', says: ['Card of Bob'] });
  assert.deepEqual(row.rowOf(CARDS, 'e21'), { in: 'listitem', says: [] }, 'a menu of icons says nothing'); assert.deepEqual(row.rowOf(CARDS, 'e40'), { in: '', says: [] });
  // What goes to the log: a row per element, and nothing when the snapshot does not show one of them.
  assert.deepEqual(row.rowsOf(CARDS, { fields: [{ target: 'e40' }, { target: 'e14' }] }), [{ in: '', says: [] }, { in: 'box', says: ['ft17616c card'] }]);
  assert.equal(row.rowsOf(CARDS, { ref: 'e99' }), undefined); assert.equal(row.rowsOf(CARDS, { target: '#save' }), undefined); assert.equal(row.rowsOf('', { ref: 'e7' }), undefined);
});

test('a part of a page with a list in it: what the records in the list say does not tell which part it is', () => {
  const part = row.rowOf(PARTS, 'e9');
  assert.deepEqual([part.in, part.says, part.fields], ['box', ['Share links What is a share link?', 'Name', 'e.g. Lorem Ipsum', 'Share'], ['ft17616c share']]);
  assert.deepEqual(part.holds.slice(0, 3), ['ft17616c first Shared by anna', 'Remove a share', "Ann's link"]);
  assert.equal(row.rowOf(PARTS, 'e17').says[0], 'ft17616c first Shared by anna', 'a row of that list is a record of its own');
  // A card whose texts are all in a list of its own keeps them.
  const card = (n) => `  - generic [ref=c${n}]:\n    - list:\n      - listitem: ${n}\n      - listitem: Owner anna\n    - button "Delete" [ref=d${n}]`;
  assert.deepEqual(row.rowOf(`- generic [ref=e1]:\n${card(1)}\n${card('Bob')}`, 'dBob'), { in: 'box', says: ['Bob', 'Owner anna', 'Delete'] });
  // The picture of an icon font before a name is no part of it.
  assert.deepEqual(row.rowOf('- table:\n  - row [ref=e1]:\n    - cell "\uf007 Bob one" [ref=e2]\n    - button [ref=e3]', 'e3'), { in: 'row', says: ['Bob one'] });
});

test('a locator that names its element by its place, and the same one without the place', () => {
  const chain = (code) => stepsOf([{ kind: 'action', tool: 'browser_click', code }]).steps[0].chain, show = (c) => c.map((x) => `${x.name}(${x.args.join(', ')})`).join('.');
  const css = chain("await page.locator('tr:nth-child(11) > td:nth-child(4) > button').click();");
  assert.ok(row.byPlace(css)); assert.deepEqual(row.wider(css).map(show), ['locator(tr:nth-child(11) > td > button)', 'locator(tr > td:nth-child(4) > button)', 'locator(tr > td > button)']);
  const nth = chain("await page.getByRole('button', { name: 'Remove' }).nth(3).click();");
  assert.ok(row.byPlace(nth)); assert.equal(row.wider(nth).length, 1); assert.equal(row.wider(nth)[0].length, 1);
  assert.ok(!row.byPlace(chain("await page.getByRole('button', { name: 'Save' }).click();")));
});

test('the browser proxy writes the row of the clicked element to the log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-row-')), fake = path.join(dir, 'fake.js');
  fs.writeFileSync(fake, `require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l), snap = m.params && m.params.name === 'browser_snapshot';
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: snap ? ${JSON.stringify('### Page\n- Page URL: https://t.example.com/\n' + TABLE)} : '### Ran Playwright code\\n\`\`\`js\\nawait page.locator("tr:nth-child(1) button").click();\\n\`\`\`\\n- Page URL: https://t.example.com/' }] } }) + '\\n'); });`);
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'ui-budget-proxy.js'), path.join(dir, 'ui-limit.json'), '9', '20', 'https://t.example.com', '0', '0', '0', '--', process.execPath, fake]);
  const wait = new Map(); let buf = '', n = 0;
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (wait.has(m.id)) wait.get(m.id)(m); } });
  const ask = (name, args) => new Promise((ok) => { wait.set(++n, ok); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
  try {
    await ask('browser_snapshot', {}); await ask('browser_click', { element: 'Remove', target: 'e21' }); await ask('browser_click', { element: 'Remove', target: '#other' });
    const clicks = require('../lib/ui-nav').read(dir).filter((l) => l.tool === 'browser_click');
    assert.deepEqual(clicks[0].rows, [{ in: 'row', says: ['ft17616c share', 'View', 'Shared by', 'anna'], fields: ['http://t.test/share/x1/auth'] }]); assert.equal(clicks[1].rows, undefined);
    assert.equal(stepsOf(clicks).steps[0].row.says[0], 'ft17616c share');
  } finally { p.kill(); }
});

test('what a request deletes, and what a write made', () => {
  const del = (method, at, body = '', type = 'Fetch') => { const x = own.deletes({ method, url: 'http://t.test' + at, body, type }); return x && x.ids; };
  assert.deepEqual(del('DELETE', '/api/v2/projects/3/shares/114'), ['114']); assert.deepEqual(del('DELETE', '/tasks/5/favourite'), [], 'a mark on a record, not the record');
  assert.deepEqual(del('DELETE', '/items?ids=1,2'), ['1', '2']); assert.deepEqual(del('DELETE', '/items', '[4,5]'), ['4', '5']);
  assert.deepEqual(del('POST', '/items/58', '_method=delete'), ['58']); assert.deepEqual(del('POST', '/links/remove', '{"id":114}'), ['114']); assert.deepEqual(del('GET', '/items/58/delete', '', 'Document'), ['58']);
  assert.deepEqual(del('POST', '/graphql', JSON.stringify({ query: 'mutation D($id: ID!) { deleteItem(id: $id) { ok } }', variables: { id: '77' } })), ['77']);
  for (const [m, at, body] of [['POST', '/items', '{"id":3}'], ['GET', '/img/trash/icon-12345.svg'], ['DELETE', '/api/sessions/8f3a9c77aa'], ['POST', '/undelete/5'], ['OPTIONS', '/items/5']]) assert.equal(del(m, at, body), null, `${m} ${at}`);
  const made = (at, sent, answer, location) => { const m = own.made({ url: 'http://t.test' + at, sent, answer, location }); return [[...m.own], [...m.under]]; };
  // The parent (project 3) and the author (user 1) of a new record are not new.
  assert.deepEqual(made('/projects/3/shares', { name: 'x' }, { id: 117, hash: 'xvAblueRoSk9', project_id: 3, shared_by: { id: 1 } }), [['117', 'xvAblueRoSk9'], []]);
  assert.deepEqual(made('/projects/3/users', { user_id: 7 }, { id: 12, user_id: 7 }), [['12'], ['7']]); assert.deepEqual(made('/cart/add', { productId: 5 }, { ok: true }), [[], ['5']]);
  assert.deepEqual(made('/items/58', { name: 'n' }, { id: 58 }), [[], []], 'a change makes nothing'); assert.deepEqual(made('/items/search', { q: 'a' }, { results: [{ id: 1 }] }), [[], []]);
  assert.deepEqual(made('/items', { name: 'a' }, null, '/items/58')[0], ['58']); assert.deepEqual(made('/projects/3/items', { name: 'a' }, null, '/projects/3')[0], []);
  assert.deepEqual(made('/graphql', { query: '{ items { id } }' }, { data: { items: [{ id: '1' }] } }), [[], []]);
});

/** A small application with a list of links, as a table or as cards in a column. o.refuse: the fixed version refuses the link of the test. */
async function app(o = {}) {
  const db = new Map(['Bob one', 'Bob two', 'Kate'].map((name, i) => [i + 1, { id: i + 1, name }])), log = [];
  let seq = 3;
  const parts = `<!doctype html><title>Links</title><div role="dialog" aria-label="Share this project"><div><h3>Shared with users</h3><button disabled>Share</button></div>
<div><h3>Share links <span>What is a share link?</span></h3><div><label>Name <input id="n" placeholder="e.g. Lorem Ipsum"></label><button id="c">Share</button></div><table><tbody id="l"></tbody></table></div></div><p id="m" role="status"></p><script>
const $ = (i) => document.getElementById(i);
async function draw() { const all = await (await fetch('/api/links')).json(); $('l').innerHTML = all.map((x) => '<tr><td>' + x.name + '</td><td><button aria-label="Remove a share">x</button></td></tr>').join(''); }
$('c').onclick = async () => { const r = await fetch('/api/links', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: $('n').value }) }); $('m').textContent = r.ok ? 'The link was created' : 'The password is too short'; draw(); };
draw();</script>`;
  const page = (cards) => `<!doctype html><title>Links</title><h1>Links</h1><label>Name <input id="n"></label><button id="c">Create</button><p id="m" role="status"></p><ul><li id="l"></li></ul><div id="d"></div>
<style>.card { margin: 4px }</style><script>
const $ = (i) => document.getElementById(i), icon = '<svg width="16" height="16"></svg>';
async function draw() { const all = await (await fetch('/api/links')).json();
  $('l').innerHTML = ${cards ? `'<h2>Open</h2><div>' + all.map((x) => '<div class="card"><p>' + x.name + '</p><div class="actions"><button class="edit">' + icon + '</button><button class="remove" data-id="' + x.id + '">' + icon + '</button></div></div>').join('') + '</div>'` : `'<table><tbody>' + all.map((x) => '<tr><td><p>' + x.name + '</p><p>Shared by <b>anna</b></p></td><td class="actions"><button class="remove" data-id="' + x.id + '">' + icon + '</button></td></tr>').join('') + '</tbody></table>'`};
  for (const b of document.querySelectorAll('.remove')) b.onclick = () => { $('d').innerHTML = '<div role="dialog"><button id="y">Do it!</button></div>'; $('y').onclick = async () => { $('d').innerHTML = ''; const r = await fetch('/api/links/' + b.dataset.id, { method: 'DELETE' }); $('m').textContent = r.ok ? 'Removed' : 'Failed'; draw(); }; }; }
$('c').onclick = async () => { const r = await fetch('/api/links', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: $('n').value }) }); $('m').textContent = r.ok ? 'The link was created' : 'The password is too short'; draw(); };
draw();</script>`;
  const server = http.createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const send = (code, b) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(b)); };
    if (!q.url.startsWith('/api/')) { r.setHeader('content-type', 'text/html'); return r.end(q.url.startsWith('/parts') ? parts : page(q.url.startsWith('/cards'))); }
    const id = Number(q.url.split('/')[3]);
    if (q.method === 'GET') return send(200, [...db.values()]);
    log.push(`${q.method} ${q.url}`);
    if (q.method === 'DELETE') { db.delete(id); return send(200, { message: 'ok' }); }
    if (o.refuse) return send(o.refuse, { message: 'no' });
    const x = { id: ++seq, name: JSON.parse(raw).name, project_id: 2 }; db.set(x.id, x); return send(201, x);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(undefined)));
  return { o, db, log, url: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`, names: () => [...db.values()].map((x) => x.name), stop: () => { server.closeAllConnections(); server.close(); } };
}
const TAG = 'ft17616c', FOREIGN = ['Bob one', 'Bob two', 'Kate'];
const act = (code, rows) => ({ kind: 'action', tool: 'browser_click', code, ...(rows ? { rows } : {}) });
/** The steps of a run: make a link, remove it by the button in its row, which was the `n`th then. */
const steps = (url, remove, rows) => [act(`await page.goto('${url}');`), act(`await page.getByRole('textbox', { name: 'Name' }).fill('${TAG} share');`, [{ in: '', says: [] }]), act("await page.getByRole('button', { name: 'Create' }).click();", [{ in: '', says: [] }]), act(remove, rows), act("await page.getByRole('button', { name: 'Do it!' }).click();", [{ in: '', says: [] }])];
const ROW = [{ in: 'row', says: [`${TAG} share`, 'Shared by', 'anna'] }], CARD = [{ in: 'box', says: [`${TAG} share`] }];

test('a table: the replay removes its own link, wherever it stands now, and never the one in the recorded place', { skip, timeout: 120000 }, async () => {
  const a = await app();
  try {
    // In the run its link was the second of the list; now it is the fourth.
    const go = (rows) => replay({ url: a.url, tag: TAG, timeout: 2000, navLines: steps(a.url, "await page.locator('tr:nth-child(2) > .actions > .remove').click();", rows) });
    let r = await go(ROW);
    assert.deepEqual([r.stop, r.ran, r.trouble], ['', 5, []]); assert.deepEqual(a.names(), FOREIGN); assert.deepEqual(a.log, ['POST /api/links', 'DELETE /api/links/4']);
    // An older run did not write the row down: the replay stops before the click.
    r = await go(null);
    assert.equal(r.ran, 3); assert.match(r.stop, /by its place in the list, and another record is there now/); assert.deepEqual(a.names().slice(0, 3), FOREIGN);
    // The fixed version refuses the link: there is nothing of its own to remove, and the failure is gone all the same.
    a.db.delete(5); a.o.refuse = 412; r = await go(ROW);
    assert.equal(r.ran, 3); assert.match(r.stop, /the record this step acted on \("fr[0-9a-f]{6} share"\) is not on the page now/); assert.deepEqual(a.names(), FOREIGN);
    const shown = ['The link was created'], v = judgeUi(shown, r, {}, undefined, {}, { after: 3 });
    assert.equal(v.result, 'not reproduced', v.why); assert.match(v.why, /3 of 5 action\(s\), past the one after which the run showed/);
    assert.equal(judgeUi(shown, r, {}, undefined, {}, { after: 5 }).result, 'inconclusive', 'the failure came later in the run'); assert.equal(judgeUi(shown, r).result, 'inconclusive', 'an older defect');
    // An error of the server is no fix.
    a.o.refuse = 500; r = await go(ROW); assert.deepEqual(r.trouble, ['HTTP 500 to POST /api/links']);
    const e = judgeUi(shown, r, {}, undefined, {}, { after: 3 }); assert.equal(e.result, 'inconclusive'); assert.match(e.why, /application itself failed on the way \(HTTP 500 to POST \/api\/links\)/);
    assert.equal(judgeUi(shown, r, {}, undefined, {}, { after: 3, trouble: r.trouble }).result, 'not reproduced', 'it failed like that in the run already');
    // The check right after the run writes both down for the retest.
    const c = await confirm({ report: '[s1] FAIL — the page showed "The password is too short"', seen: ['The password is too short'], url: a.url, tag: TAG, navLines: steps(a.url, '', ROW).slice(0, 3) });
    assert.deepEqual([c.fails[0].result, c.fails[0].after, c.trouble], ['reproduced', 3, ['HTTP 500 to POST /api/links']]);
  } finally { a.stop(); }
});

test('cards in one column: the right card and the right button of it', { skip, timeout: 120000 }, async () => {
  const a = await app();
  try {
    const url = a.url + '/cards', go = (rows) => replay({ url, tag: TAG, timeout: 2000, navLines: steps(url, "await page.locator('.card:nth-child(1) > .actions > button:nth-child(2)').click();", rows) });
    let r = await go(CARD);
    assert.deepEqual([r.stop, r.ran], ['', 5]); assert.deepEqual(a.names(), FOREIGN); assert.equal(a.log.pop(), 'DELETE /api/links/4');
    // Its own card is not there, somebody else's is the only one: the name in the field of the form does not make it its own.
    a.o.refuse = 412; a.db.delete(2); a.db.delete(3); r = await go(CARD);
    assert.equal(r.ran, 3, r.stop); assert.deepEqual(a.names(), ['Bob one']);
  } finally { a.stop(); }
});

test('a button that has its name in another part of the page too, beside a list that changed since the run', { skip, timeout: 120000 }, async () => {
  const a = await app();
  try {
    // The links listed in the run are gone, the replay's own first one was refused; three other ones are there now.
    const url = a.url + '/parts', click = (code) => act(code, [row.rowOf(PARTS, 'e9')]);
    const r = await replay({ url, tag: TAG, timeout: 2000, navLines: [act(`await page.goto('${url}');`), act(`await page.getByRole('textbox', { name: 'Name' }).fill('${TAG} share');`, [{ in: '', says: [] }]), click("await page.getByRole('button', { name: 'Share' }).nth(1).click();")] });
    assert.deepEqual([r.stop, r.ran], ['', 3]); assert.equal(a.names().length, 4); assert.match(a.names()[3], /^fr[0-9a-f]{6} share$/); assert.ok(r.texts.some((t) => t.includes('The link was created')));
  } finally { a.stop(); }
});

test('a request that deletes the record of somebody else is held back, however the page is built', { skip, timeout: 120000 }, async () => {
  const a = await app();
  try {
    // The run removed the only link there was, by the name of the button; now the only one is Bob's.
    a.db.delete(2); a.db.delete(3); a.o.refuse = 412;
    const url = a.url + '/cards', lines = steps(url, "await page.locator('.remove').click();", [{ in: '', says: [] }]);
    let r = await replay({ url, tag: TAG, timeout: 2000, navLines: lines });
    assert.equal(r.ran, 4); assert.match(r.stop, /would have deleted a record this replay did not make \(DELETE \/api\/links\/1\).*held back/); assert.deepEqual(a.names(), ['Bob one']); assert.ok(!a.log.some((l) => l.startsWith('DELETE')));
    assert.ok(!r.texts.some((t) => t.includes('Failed')), 'what the page says about the held request is no evidence');
    // Data prepared for the retest may go.
    r = await replay({ url, tag: TAG, timeout: 2000, navLines: lines, allow: ['1'] });
    assert.deepEqual([r.stop, a.names()], ['', []]);
  } finally { a.stop(); }
});
