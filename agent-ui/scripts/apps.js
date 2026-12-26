#!/usr/bin/env node
// Quick test against real open-source applications (bench/apps.json), each in its own container. No model, no tokens.
//
//   npm run apps                          all of them
//   npm run apps -- --only gitea,grafana  some of them
//   npm run apps -- --mirror mirror.gcr.io   take the images from there (a limit of Docker Hub)
//   npm run apps -- --out results.json --at-once 2
//
// An application this project did not write shows what our own benchmark cannot: a menu, a window, a form of a kind we never
// met. The run fails when an application falls below its floor. What it reports as a defect is printed to be read: a false
// one is a defect of Flawtrace.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const opt = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const docker = (args, ms = 300000) => new Promise((ok, no) => execFile('docker', args, { timeout: ms, maxBuffer: 1 << 24 }, (e, out, err) => (e ? no(new Error(String(err || e.message).trim().split('\n').pop())) : ok(String(out).trim()))));

/** What a run reached, the same measures the floor names. */
function measure(j) {
  const m = j.map || { pages: [], forms: [], login: null }, f = (j.forms && j.forms.forms) || [];
  return {
    status: j.status, signedIn: m.login ? !!m.login.ok : null, pages: m.pages.filter((p) => p.status).length, forms: m.forms.length,
    formsTested: f.filter((x) => x.control && x.control.verdict === 'pass').length, checks: j.forms ? j.forms.summary.items : 0,
    findings: (j.findings || []).length,
  };
}
/** Below the floor: a list of sentences, empty when it holds. */
function below(got, floor = {}) {
  const out = [];
  if (got.status !== 'done') out.push(`the test ended as "${got.status}"`);
  for (const [k, v] of Object.entries(floor)) if (typeof v === 'boolean' ? got[k] !== v : !(got[k] >= v)) out.push(`${k}: ${got[k]}, the floor is ${v}`);
  return out;
}

async function one(app, { mirror, log }) {
  const name = `ft-app-${app.id}-${process.pid}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-app-')), t0 = Date.now();
  try {
    // The address is a part of the settings of some applications, so the port is chosen before the start.
    const port = await new Promise((r) => { const s = require('net').createServer(); s.listen(0, '127.0.0.1', () => { const p = /** @type {any} */ (s.address()).port; s.close(() => r(p)); }); });
    const fill = (s) => String(s).replace(/\{port\}/g, String(port)), url = `http://127.0.0.1:${port}`;
    await docker(['run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}:${app.port}`, ...Object.entries(app.env || {}).flatMap(([k, v]) => ['-e', `${k}=${fill(v)}`]), (mirror ? mirror + '/' : '') + app.image, ...(app.args || [])]);
    const end = Date.now() + 120000;
    for (;;) { try { const r = await fetch(url + (app.ready || '/'), { redirect: 'manual' }); if (r.status < 500) break; } catch (_) { /* starting */ } if (Date.now() > end) throw new Error('the application did not start: ' + (await docker(['logs', '--tail', '3', name]).catch((e) => e.message))); await sleep(500); }
    await sleep(2000);
    const retry = async (f) => { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i > 9) throw e; await sleep(1500); } } };
    for (const a of app.exec || []) await retry(() => docker(['exec', name, ...a]));
    for (const p of app.post || []) await retry(async () => { const r = await fetch(url + p.path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p.body) }); if (!r.ok) throw new Error(`POST ${p.path} answered ${r.status}`); });
    const q = require('../lib/quicktest').create({ dataDir: dir });
    const j = await q.start({ url: url + (app.start || '/'), mode: 'test', confirmTestEnvironment: true, username: app.user || '', password: app.password || '', maxPages: 25 });
    log(`${app.id}: started on ${url}`);
    await q.idle();
    const job = q.get(j.id), got = { id: app.id, ...measure(job), seconds: Math.round((Date.now() - t0) / 1000) };
    return { ...got, error: job.error || '', below: below(got, app.floor), notes: (job.map || {}).notes || [], list: (job.findings || []).map((f) => `${f.severity} ${f.kind}: ${f.title} [${f.where}]`), formList: ((job.forms || {}).forms || []).map((f) => `${f.name} (${f.page}): ${f.control ? f.control.verdict + ', ' + f.control.why : ''}; ${f.items.length} case(s)`), routes: ((job.map || {}).pages || []).map((p) => p.route) };
  } catch (e) { return { id: app.id, status: 'not run', error: e.message, below: [e.message], list: [], formList: [], notes: [], routes: [], seconds: Math.round((Date.now() - t0) / 1000) }; } finally {
    await docker(['rm', '-f', name]).catch(() => {}); fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const all = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'bench', 'apps.json'), 'utf8')).apps;
  const only = opt('only').split(',').filter(Boolean), todo = all.filter((a) => !only.length || only.includes(a.id));
  if (!todo.length) throw new Error('No such application. Known: ' + all.map((a) => a.id).join(', '));
  const results = [], queue = [...todo], log = (m) => console.log(new Date().toISOString().slice(11, 19), m);
  await Promise.all(Array.from({ length: Math.max(1, Number(opt('at-once', '2'))) }, async () => { while (queue.length) { const a = queue.shift(); const r = await one(a, { mirror: opt('mirror'), log }); results.push(r); log(`${r.id}: ${r.status}${r.error ? ' (' + r.error.slice(0, 160) + ')' : ''}, ${r.seconds} s`); } }));
  results.sort((a, b) => todo.findIndex((x) => x.id === a.id) - todo.findIndex((x) => x.id === b.id));
  console.log('\n' + ['application', 'signed in', 'pages', 'forms', 'tested', 'checks', 'findings', 'seconds'].map((h, i) => h.padEnd(i ? 10 : 14)).join(''));
  for (const r of results) console.log([r.id, r.signedIn == null ? '-' : r.signedIn ? 'yes' : 'NO', r.pages, r.forms, r.formsTested, r.checks, r.findings, r.seconds].map((v, i) => String(v == null ? '-' : v).padEnd(i ? 10 : 14)).join(''));
  if (opt('out')) fs.writeFileSync(opt('out'), JSON.stringify(results, null, 1));
  if (process.argv.includes('--list')) for (const r of results) console.log(`\n== ${r.id}\n${[...r.notes.map((x) => 'note: ' + x), ...r.list, ...r.formList.map((x) => 'form ' + x)].join('\n')}`);
  const bad = results.filter((r) => r.below.length);
  for (const r of bad) console.log(`BELOW THE FLOOR ${r.id}: ${r.below.join('; ')}`);
  if (bad.length) process.exitCode = 1; else console.log('\nOK');
}

if (require.main === module) main().catch((e) => { console.error(e.message || e); process.exitCode = 2; });
module.exports = { below, measure };
