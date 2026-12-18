// Odtworzenie przebiegu UI Tests: proxy przeglądarki zleca zrzut po każdej udanej akcji (poza modelem i poza limitem
// agenta), dziennik nawigacji wiąże zrzut z krokiem, lib/ui-replay.js składa kroki i przenosi je w trwałe miejsce.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const replay = require('../lib/ui-replay');

// Atrapa serwera Playwright MCP: odpowiada na akcje tekstem z adresem strony, a browser_take_screenshot zapisuje plik
// i odsyła obraz. Jak prawdziwy serwer: nazwę względną liczy od swojego katalogu roboczego, nie od --output-dir.
const FAKE = `
const fs = require('fs'), path = require('path');
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method !== 'tools/call') return process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }) + '\\n');
  const { name, arguments: a } = m.params;
  if (name === 'browser_take_screenshot') { fs.writeFileSync(path.resolve(a.filename), 'JPEG'); return process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }] } }) + '\\n'); }
  const failed = a && a.element === 'missing button';
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { isError: failed || undefined, content: [{ type: 'text', text: '- Page URL: https://t.example.com/' + (a.url ? 'home' : 'form') }] } }) + '\\n');
});`;

function session(dir, calls, replayMax) {
  return new Promise((resolve) => {
    const shots = path.join(dir, 'shots'); fs.mkdirSync(shots, { recursive: true });
    const server = path.join(dir, 'fake.js'); fs.writeFileSync(server, FAKE);
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'ui-budget-proxy.js'), path.join(dir, 'ui-limit.json'), '20', '20', 'https://t.example.com', '5', String(replayMax), '--', process.execPath, server, '--output-dir', shots], { cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'rp-cwd-')) });
    const got = [];
    let buf = '';
    p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    calls.forEach((c, i) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: c }) + '\n'));
    setTimeout(() => { p.stdin.end(); p.kill(); resolve(got); }, 1500);
  });
}

test('proxy: zrzut po każdej udanej akcji, odpowiedzi na zrzuty nie trafiają do agenta, limit agenta nietknięty', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-'));
  const got = await session(dir, [
    { name: 'browser_navigate', arguments: { url: 'https://t.example.com/home' } },
    { name: 'browser_snapshot', arguments: {} },
    { name: 'browser_type', arguments: { element: 'Name field', ref: 'e3', text: 'S3cret typed value' } },
    { name: 'browser_click', arguments: { element: 'missing button', ref: 'e9' } },
    { name: 'browser_click', arguments: { element: 'Save button', ref: 'e5' } },
  ], 10);
  assert.deepEqual(got.map((m) => m.id), [1, 2, 3, 4, 5], 'the agent gets exactly its own answers');
  assert.ok(!got.some((m) => String(m.id).startsWith('fxr-')));
  const steps = replay.live(dir);
  assert.deepEqual(steps.map((s) => [s.n, s.what, !!s.shot, s.error]), [
    [1, 'Open https://t.example.com/home', true, false],
    [2, 'Type into Name field', true, false],
    [3, 'Click missing button', false, true], // nieudana akcja: bez zrzutu, oznaczona
    [4, 'Click Save button', true, false],
  ]);
  assert.ok(!JSON.stringify(steps).includes('S3cret'), 'typed text never reaches the replay');
  assert.ok(!fs.existsSync(path.join(dir, 'ui-limit.json')), 'replay screenshots do not use the agent budget');
  // Trwały zapis, serwowanie tylko nazw replay-N.jpeg, sprzątanie starych.
  const root = path.join(dir, 'replays');
  // A failed run keeps the picture before the failed action and the last one; the working copies go.
  const kept = replay.persist(dir, root, 'run1').steps;
  assert.deepEqual(kept.map((s) => s.shot), [null, 'replay-2.jpeg', null, 'replay-3.jpeg']);
  assert.equal(replay.file(root, '', 'run1', 'replay-2.jpeg'), path.join(root, 'run1', 'replay-2.jpeg'));
  assert.equal(replay.file(root, '', 'run1', 'replay-1.jpeg'), null);
  assert.ok(!fs.existsSync(path.join(dir, 'shots')), 'the working screenshots are removed');
  assert.equal(replay.file(root, '', 'run1', '../ui-nav.jsonl'), null);
  for (let i = 0; i < replay.KEEP + 3; i++) { fs.mkdirSync(path.join(root, 'old' + i), { recursive: true }); }
  replay.prune(root);
  assert.equal(fs.readdirSync(root).length, replay.KEEP);
});

test('proxy: limit zrzutów odtworzenia i wyłączenie (0)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp0-'));
  const calls = Array.from({ length: 4 }, (_, i) => ({ name: 'browser_click', arguments: { element: 'B' + i, ref: 'e' + i } }));
  await session(dir, calls, 2);
  assert.deepEqual(replay.live(dir).map((s) => !!s.shot), [true, true, false, false]);
  const off = fs.mkdtempSync(path.join(os.tmpdir(), 'rpoff-'));
  await session(off, calls, 0);
  assert.equal(fs.readdirSync(path.join(off, 'shots')).length, 0);
});

test('proxy: a failure screenshot is saved but never shown to the model, and has its own cap', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpf-'));
  const got = await session(dir, [
    { name: 'browser_navigate', arguments: { url: 'https://t.example.com/home' } },
    { name: 'browser_take_screenshot', arguments: { filename: 'fail-1.jpeg' } },
    { name: 'browser_take_screenshot', arguments: { filename: '../../etc/fail-2.png' } },
    { name: 'browser_take_screenshot', arguments: { filename: 'look.png' } },
  ], 0);
  const byId = Object.fromEntries(got.map((m) => [m.id, m]));
  assert.match(byId[2].result.content[0].text, /Saved as fail-1\.jpeg\. It is not shown to you/);
  assert.ok(!JSON.stringify(byId[2]).includes('"image"'), 'no image reaches the agent');
  assert.match(byId[3].result.content[0].text, /Saved as fail-2\.jpeg/, 'a path is cut to its name, in the output folder');
  assert.equal(byId[4].result.content[0].type, 'image', 'a screenshot for looks still shows the page');
  assert.ok(fs.existsSync(path.join(dir, 'shots', 'fail-1.jpeg')) && fs.existsSync(path.join(dir, 'shots', 'fail-2.jpeg')));
  const r = replay.persist(dir, path.join(dir, 'replays'), 'r', { report: '[s2] FAIL — the total is 0. Screenshot: fail-1.jpeg' });
  assert.deepEqual(r.fails, [{ file: 'fail-1.jpeg', line: '[s2] FAIL — the total is 0.' }, { file: 'fail-2.jpeg', line: '' }]);
  assert.ok(replay.file(path.join(dir, 'replays'), '', 'r', 'fail-1.jpeg'));
  // The cap: the budget counts failure screenshots apart from the ones for looks.
  const { budget, MAX_FAIL_SHOTS, failShot } = require('../lib/ui-budget');
  const b = budget({ actions: 5, reads: 50, shots: 1 });
  for (let i = 1; i <= MAX_FAIL_SHOTS; i++) assert.equal(b.take('browser_take_screenshot', { filename: `fail-${i}.jpeg` }).ok, true);
  assert.equal(b.take('browser_take_screenshot', { filename: 'fail-99.jpeg' }).ok, false);
  assert.equal(b.take('browser_take_screenshot', {}).ok, true, 'the screenshot for looks is still there');
  assert.equal(failShot({ filename: 'page.png' }), '');
});

test('persist: a passed run keeps no pictures; QA_UI_REPLAY_KEEP=all keeps every one', () => {
  const list = [{ shot: 'replay-1.jpeg' }, { shot: 'replay-2.jpeg', error: false }, { shot: null, error: true }, { shot: 'replay-3.jpeg' }];
  assert.equal(replay.keepShots(list, true).size, 0);
  assert.deepEqual([...replay.keepShots(list, false)].sort(), ['replay-2.jpeg', 'replay-3.jpeg']);
  process.env.QA_UI_REPLAY_KEEP = 'all';
  try { assert.equal(replay.keepShots(list, true).size, 3); } finally { delete process.env.QA_UI_REPLAY_KEEP; }
});

test('split run: failure screenshots of the parts are numbered on, so the joined report names each one once', () => {
  const { merge } = require('../lib/ui-split');
  const part = (id, line, files) => ({ title: id, meta: { id, report: `## Steps\n${line}\n## Checks\n(none)`, reportStatus: 'FAILED', costUsd: 0, failShots: files.map((file) => ({ file, line })) } });
  const m = merge([part('p1', '[s1] FAIL — A. Screenshot: fail-1.jpeg', ['fail-1.jpeg']), part('p2', '[s1] FAIL — B. Screenshot: fail-01.png', ['fail-1.jpeg'])]);
  assert.deepEqual(m.shots, [{ file: 'fail-1.jpeg', runId: 'p1', from: 'fail-1.jpeg' }, { file: 'fail-2.jpeg', runId: 'p2', from: 'fail-1.jpeg' }]);
  assert.match(m.report, /\[s2\] FAIL — B\. Screenshot: fail-2\.jpeg/);
  const F = require('../lib/findings');
  assert.deepEqual(F.uiItems(m.report).map((i) => i.shots), [['fail-1.jpeg'], ['fail-2.jpeg']]);
});

test('a failure screenshot uses no page read of the budget', () => {
  const { budget } = require('../lib/ui-budget');
  const b = budget({ actions: 5, reads: 2 });
  for (let i = 1; i <= 5; i++) assert.equal(b.take('browser_take_screenshot', { filename: `fail-${i}.jpeg` }).ok, true);
  assert.equal(b.take('browser_snapshot', {}).ok, true);
  assert.equal(b.take('browser_snapshot', {}).ok, true, 'both page reads are still there');
});
