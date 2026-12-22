#!/usr/bin/env node
// Do the generated API autotests catch the real defects? Runs a pytest suite twice: against the benchmark shop with its
// seeded defects, and against the reference shop where every one is fixed (eval/shop/fixed). Per test:
//   catches  fails on the defective shop, passes on the fixed one: it finds a real defect
//   wrong    fails on the fixed shop: it asserts something the tickets do not ask (or was "fixed" into the bug)
//   weak     passes on both: it checks nothing the seeded defects break
// A catching test is named by the seeded defect its name and failure message point at (eval/expected.js).
// The suite reads the shop address from BASE_URL / API_BASE_URL (the convention of lib/api-mutation.js).
//   node eval/autotest-check.js <folder with the tests, e.g. a staged autotests copy> [--json]
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { buildApp, buildFixed } = require('./build-shop');
const expected = require('./expected');
const { matches } = require('../lib/eval-score');

const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.on('error', no); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });

async function startShop(dir) {
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(dir, 'server.js')], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error('the shop did not start')), 15000);
    proc.stdout.on('data', (d) => { if (/(Shop|Desk) on/.test(String(d))) { clearTimeout(t); ok(); } });
    proc.on('exit', (c) => { clearTimeout(t); no(new Error('the shop exited with ' + c)); });
  });
  return { proc, base: 'http://127.0.0.1:' + port };
}

/** { "<file>::<test>": { failed, message } } from a JUnit XML file of pytest. */
function junit(xml) {
  const out = {};
  const unxml = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#10;/g, '\n').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  for (const m of String(xml).matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = (n) => unxml((new RegExp('\\b' + n + '="([^"]*)"').exec(m[1]) || [])[1]);
    const body = m[3] || '';
    const f = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    const skipped = /<skipped\b/.test(body);
    out[`${attr('classname')}::${attr('name')}`] = { failed: !!f, skipped, message: f ? unxml(((/message="([^"]*)"/.exec(f[2]) || [])[1] || '') + '\n' + (f[3] || '')).slice(0, 2000) : '' };
  }
  return out;
}

function runPytest(dir, base, xmlFile) {
  return new Promise((resolve) => {
    const env = { ...process.env, BASE_URL: base, API_BASE_URL: base, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' };
    const py = process.platform === 'win32' ? 'python' : 'python3';
    const proc = spawn(py, ['-m', 'pytest', '-q', '--color=no', '-p', 'no:cacheprovider', '--junitxml=' + xmlFile, '-o', 'junit_family=xunit2'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    proc.stdout.on('data', (c) => { out += c; }); proc.stderr.on('data', (c) => { out += c; });
    proc.on('error', () => resolve({ unavailable: true, output: 'Python is not available' }));
    proc.on('close', (code) => resolve({ code, output: out.slice(-4000), results: fs.existsSync(xmlFile) ? junit(fs.readFileSync(xmlFile, 'utf8')) : {} }));
  });
}

/** The seeded defects of an application that an API test can show. */
const defectsOf = (app) => expected.DEFECTS.filter((d) => expected.appOf(d.ticket) === app && d.layers.includes('api'));

/** Compares the two runs. Pure, for tests: defective and fixed are junit() maps. */
function classify(defective, fixed, defects = defectsOf('shop')) {
  const tests = [];
  for (const id of new Set([...Object.keys(defective), ...Object.keys(fixed)])) {
    const d = defective[id], f = fixed[id];
    if (!d || !f || d.skipped || f.skipped) { tests.push({ id, kind: 'not-run' }); continue; }
    const kind = f.failed ? 'wrong' : d.failed ? 'catches' : 'weak';
    const text = id.replace(/[_:.]/g, ' ') + '\n' + d.message;
    const defect = kind === 'catches' ? (defects.find((x) => matches(x, text)) || {}).id || null : null;
    tests.push({ id, kind, ...(defect ? { defect } : {}), ...(kind === 'wrong' ? { message: f.message.split('\n')[0].slice(0, 300) } : {}) });
  }
  const n = (k) => tests.filter((t) => t.kind === k).length;
  return { tests: tests.length, catches: n('catches'), wrong: n('wrong'), weak: n('weak'), notRun: n('not-run'),
    defects: [...new Set(tests.map((t) => t.defect).filter(Boolean))].sort(), list: tests };
}

async function check(dir, app = 'shop') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autotest-check-'));
  const shops = [];
  try {
    const bad = await startShop(buildApp(path.join(tmp, 'defective'), app)); shops.push(bad);
    const good = await startShop(buildFixed(path.join(tmp, 'fixed'), app)); shops.push(good);
    const a = await runPytest(dir, bad.base, path.join(tmp, 'defective.xml'));
    if (a.unavailable) return { error: a.output };
    const b = await runPytest(dir, good.base, path.join(tmp, 'fixed.xml'));
    if (!Object.keys(a.results).length) return { error: 'pytest collected no test: ' + a.output.slice(-500) };
    return classify(a.results, b.results, defectsOf(app));
  } finally {
    for (const s of shops) s.proc.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const text = (r) => r.error ? 'Autotests: ' + r.error
  : `Autotests: ${r.tests} test(s); catch a real defect ${r.catches}${r.defects.length ? ' (' + r.defects.join(' ') + ')' : ''}, wrong ${r.wrong} (fail on the fixed shop), weak ${r.weak} (pass on both)${r.notRun ? ', not run ' + r.notRun : ''}`
    + r.list.filter((t) => t.kind === 'wrong').map((t) => `\n  wrong: ${t.id}${t.message ? ' — ' + t.message : ''}`).join('');

module.exports = { check, classify, junit, text };

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(dir)) { console.error('Usage: node eval/autotest-check.js <folder with the pytest tests> [--app desk] [--json]'); process.exit(1); }
  check(path.resolve(dir), process.argv.includes('--app') ? process.argv[process.argv.indexOf('--app') + 1] : 'shop').then((r) => { console.log(process.argv.includes('--json') ? JSON.stringify(r, null, 2) : text(r)); process.exit(r.error ? 1 : 0); }, (e) => { console.error(e.message); process.exit(1); });
}
