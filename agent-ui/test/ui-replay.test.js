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
  const kept = replay.persist(dir, root, 'run1');
  assert.equal(kept.filter((s) => s.shot).length, 3);
  assert.equal(replay.file(root, '', 'run1', 'replay-1.jpeg'), path.join(root, 'run1', 'replay-1.jpeg'));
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
