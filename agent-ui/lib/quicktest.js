// "Quick test": testowanie aplikacji webowej z samego adresu (bez Jiry, Confluence, repozytorium i specyfikacji).
// Jedno zadanie = eksploracja w przeglądarce (zawsze w trybie bezpiecznym, bez zapisów) → defekty z mapy →
// specyfikacja z obserwacji i baza wiedzy serwisu (dla reszty aplikacji) → w trybie środowiska testowego testy
// formularzy z technik ISTQB → eksport testów Playwright. Zadania idą po kolei (przeglądarka jest ciężka), stan
// i zrzuty w <data>/quicktests/<id>/. Hasło i sesja żyją tylko w pamięci, nigdy w pliku.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const explorer = require('./explorer');
const xf = require('./explore-findings');
const em = require('./explore-model');
const formRunner = require('./form-runner');
const kb = require('./knowledge-base');
const guard = require('./net-guard');

/** @param {any} [opts] */
function create({ dataDir, specsDir = () => '', knowledgeDir = () => '', explore = explorer.explore, runForms = formRunner.run, appLog = (_url) => null } = {}) {
  const root = path.join(dataDir, 'quicktests');
  const jobs = new Map();
  let chain = Promise.resolve();
  const dirOf = (id) => path.join(root, id);
  const save = (j) => { try { fs.mkdirSync(dirOf(j.id), { recursive: true }); const tmp = path.join(dirOf(j.id), 'job.json.tmp'); fs.writeFileSync(tmp, JSON.stringify(j)); fs.renameSync(tmp, path.join(dirOf(j.id), 'job.json')); } catch (_) { /* zapis najlepszym wysiłkiem */ } };
  // Wczytanie poprzednich zadań; przerwane restartem serwera oznaczamy jako przerwane.
  try {
    for (const id of fs.readdirSync(root)) {
      try { const j = JSON.parse(fs.readFileSync(path.join(root, id, 'job.json'), 'utf8')); if (j.status === 'running' || j.status === 'queued') { j.status = 'failed'; j.error = 'the server restarted during the test'; } jobs.set(j.id, j); } catch (_) { /* uszkodzone */ }
    }
  } catch (_) { /* brak katalogu */ }

  const log = (j, text) => { j.log.push({ at: new Date().toISOString(), text: String(text).slice(0, 300) }); if (j.log.length > 300) j.log.shift(); j.progress = text; };

  async function runJob(j, secret) {
    j.status = 'running'; j.startedAt = new Date().toISOString(); save(j);
    const watched = appLog(j.url); // the log of the application, when it is set for this address
    try {
      const map = await explore({
        url: j.url, maxPages: j.maxPages, login: secret.username ? { username: secret.username, password: secret.password } : null,
        allowWrites: false, screenshotDir: dirOf(j.id),
        onProgress: (p) => { if (j.cancel) throw new Error('cancelled'); log(j, p.text); },
        site: { headers: {} }, // the whole site: www., an API on its own host, a sign-in on another address
      });
      if (map.wall) throw new Error(`The site stopped the test browser (${map.wall.by || 'a bot check'}). Let it in for UI Tests: "Access to the site" there explains how.`);
      if (!map.pages.some((p) => p.status)) throw new Error(`No page of the application could be opened. ${(map.notes || []).join(' ') || (map.pages[0] || {}).error || ''}`.trim());
      if (map.login && !map.login.ok) log(j, 'Not signed in: ' + (map.notes || []).slice(-1)[0]);
      const findings = xf.findings(map);
      j.map = { ...map, pages: map.pages.map((p) => ({ ...p, text: undefined })) };
      j.findings = findings;
      // Wiedza dla reszty aplikacji: specyfikacja z obserwacji i baza wiedzy serwisu.
      try { const f = specsDir() && em.saveSpec(map, specsDir()); if (f) { j.spec = path.basename(f); log(j, `Observed API saved as ${j.spec} (${map.api.length} endpoint(s))`); } } catch (e) { log(j, 'Could not save the observed API: ' + e.message); }
      try { if (knowledgeDir()) { const d = kb.store(knowledgeDir()).writeDoc(em.kbDoc(map, findings)); j.kb = d.source; log(j, `Knowledge base "${d.source}" updated`); } } catch (e) { log(j, 'Could not update the knowledge base: ' + e.message); }
      j.models = em.formModels(map).map((m) => ({ ...m, html: undefined }));
      save(j);
      if (j.mode === 'test' && map.forms.length) {
        if (j.cancel) throw new Error('cancelled');
        log(j, `Testing ${map.forms.length} form(s) with boundary values and partitions`);
        const r = await runForms({ forms: map.forms, origin: map.origin, storageState: map.storageState || null, onProgress: (p) => { if (j.cancel) throw new Error('cancelled'); if (p.text) log(j, p.text); } });
        j.forms = r;
        for (const f of r.forms) for (const it of f.items.filter((x) => x.verdict === 'fail')) {
          findings.push({ id: `X${findings.length + 1}`, kind: 'form', severity: 'Major', title: `Form "${f.name}" on ${f.page}: ${it.field} = ${JSON.stringify(it.value)} — ${it.expect === 'reject' ? 'must be refused' : 'must be accepted'}`, where: f.page, detail: it.why, evidence: `${it.id}${it.writes && it.writes.length ? ' · ' + it.writes.map((w) => `${w.method} ${w.path} → ${w.status}`).join(', ') : ''}${it.message ? ` · page: "${it.message}"` : ''}`, item: it.id });
        }
      } else if (j.mode === 'safe' && map.forms.length) log(j, `${map.forms.length} form(s) found; their boundary tests need the test-environment mode (they send data)`);
      if (watched) try {
        for (const e of await watched.errors()) findings.push({ id: `X${findings.length + 1}`, kind: 'app-log', severity: 'Major', title: `The application logged an error: ${e.title}`, where: watched.where, detail: `${e.times > 1 ? `${e.times} times ` : ''}while the test was going. The pages may show nothing of it.`, evidence: e.text });
      } catch (e) { log(j, 'The log of the application could not be read: ' + e.message); }
      // Scenariusze dla agenta UI Tests z tego, co eksplorator zobaczył (jeden klik w zakładce wyniku).
      try { j.scenarios = require('./explore-scenarios').scenarios(j); } catch (_) { j.scenarios = []; }
      // An AI assistant on a page: offered for the AI assistant test (one click in the result).
      j.aiChats = map.pages.filter((p) => p.chat).slice(0, 5).map((p) => ({ url: p.url, route: p.route, ...p.chat }));
      if (j.aiChats.length) log(j, `An AI assistant / chat was found on ${j.aiChats.map((c) => c.route).join(', ')}`);
      j.status = 'done'; j.gaps = gapsOf(j);
      log(j, `Done: ${map.pages.length} page(s), ${map.api.length} API endpoint(s), ${findings.length} finding(s), ${j.scenarios.length} suggested UI test(s)`);
    } catch (e) {
      j.status = e && e.message === 'cancelled' ? 'cancelled' : 'failed';
      j.error = j.status === 'cancelled' ? null : String(e && e.message || e).split('\n')[0];
      log(j, j.status === 'cancelled' ? 'Stopped' : 'Failed: ' + j.error);
    }
    j.finishedAt = new Date().toISOString();
    save(j);
  }

  /** @param {any} [opts] */
  async function start({ url, username = '', password = '', mode = 'safe', maxPages = 25, confirmTestEnvironment = false } = {}) {
    let u;
    try { u = new URL(String(url || '').trim()); } catch (_) { throw Object.assign(new Error('Give the full address of the application, e.g. https://test.example.com'), { status: 400 }); }
    if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Only http(s) addresses can be tested.'), { status: 400 });
    if (guard.hosted()) await guard.assertPublicUrl(u.toString()).catch((e) => { throw Object.assign(new Error(e.message), { status: 400 }); });
    if (mode !== 'safe' && mode !== 'test') throw Object.assign(new Error('mode is "safe" or "test"'), { status: 400 });
    if (mode === 'test' && !confirmTestEnvironment) throw Object.assign(new Error('The test-environment mode sends data through the forms. Confirm that this address is a test environment.'), { status: 400 });
    const j = { id: crypto.randomBytes(6).toString('hex'), url: u.toString(), origin: u.origin, mode, maxPages: Math.max(1, Math.min(60, Number(maxPages) || 25)), signedIn: !!username, status: 'queued', createdAt: new Date().toISOString(), log: [], progress: 'Queued', findings: [], map: null, forms: null };
    jobs.set(j.id, j); save(j);
    const secret = { username: String(username || '').slice(0, 200), password: String(password || '').slice(0, 200) };
    chain = chain.then(() => runJob(j, secret), () => runJob(j, secret));
    return summary(j);
  }
  const summary = (j) => ({ id: j.id, url: j.url, mode: j.mode, status: j.status, progress: j.progress, createdAt: j.createdAt, finishedAt: j.finishedAt, error: j.error, signedIn: j.signedIn, gaps: (j.gaps || []).length,
    stats: j.map ? j.map.stats : null, findings: (j.findings || []).length, critical: (j.findings || []).filter((f) => f.severity === 'Critical').length, forms: j.forms ? j.forms.summary : null });
  const list = () => [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50).map(summary);
  const get = (id) => { const j = jobs.get(id); if (!j) throw Object.assign(new Error('Not found'), { status: 404 }); return j; };
  function cancel(id) { const j = get(id); if (j.status === 'queued' || j.status === 'running') { j.cancel = true; if (j.status === 'queued') { j.status = 'cancelled'; save(j); } } return summary(j); }
  function remove(id) { const j = get(id); if (j.status === 'running') throw Object.assign(new Error('Stop it first.'), { status: 409 }); jobs.delete(id); fs.rmSync(dirOf(id), { recursive: true, force: true }); }
  function screenshot(id, file) { get(id); if (!/^p\d{1,3}\.jpg$/.test(file)) throw Object.assign(new Error('Not found'), { status: 404 }); return fs.readFileSync(path.join(dirOf(id), file)); }
  const idle = () => chain;
  return { start, list, get, summary, cancel, remove, screenshot, idle };
}

/** What a finished Quick test did not test: [{ what, why }]. A test with gaps is never shown as plainly done. */
function gapsOf(j) {
  const m = j.map, out = [];
  if (!m || j.status !== 'done') return out;
  if (m.login && !m.login.ok) out.push({ what: 'Everything behind the sign-in', why: 'the sign-in did not succeed, so only what an anonymous user sees was tested' });
  for (const n of m.notes || []) if (/^Stopped at/.test(n)) out.push({ what: 'More pages', why: n });
  const closed = (m.pages || []).filter((p) => p.error && !p.status);
  if (closed.length) out.push({ what: closed.slice(0, 5).map((p) => p.route).join(', ') + (closed.length > 5 ? ` and ${closed.length - 5} more` : ''), why: 'the page did not open' });
  const busy = require('./explore-findings').limited(m);
  if (busy.length) out.push({ what: busy.slice(0, 5).join(', ') + (busy.length > 5 ? ` and ${busy.length - 5} more` : ''), why: 'the application answered 429 (too many requests) to the pace of this test, so a part of these pages may be missing; raise its limit on the test environment to test all of them' });
  if (j.mode !== 'test' && (m.forms || []).length) out.push({ what: `${m.forms.length} form(s)`, why: 'the safe mode sends nothing; test them on a test environment' });
  const done = (j.forms && j.forms.forms) || [];
  for (const f of done) {
    const c = f.control || {}, none = (f.items || []).filter((x) => ['blocked', 'unclear'].includes(x.verdict)), cut = none.length;
    if (c.verdict === 'blocked' || (c.verdict === 'skip' && !/^no field with a constraint/.test(c.why || ''))) out.push({ what: `Form "${f.name}" on ${f.page}`, why: c.why });
    else if (cut) out.push({ what: `Form "${f.name}" on ${f.page}`, why: `${cut} of ${f.items.length} case(s) gave no answer: ${none[0].why}` });
  }
  if (j.mode === 'test' && (m.forms || []).length > done.length) out.push({ what: `${m.forms.length - done.length} form(s)`, why: 'the test ended before their turn' });
  return out;
}

module.exports = { create, gapsOf };
