/* Zakładka Quick test: testowanie aplikacji z samego adresu. Start, postęp na żywo, wynik: defekty z dowodami,
   strony ze zrzutami, API zaobserwowane w ruchu, testy formularzy, dziennik i eksport testów Playwright. */
let QT_SEL = null, QT_T = null, QT_VIEW = 'findings';
const qtSev = (s) => s === 'Critical' ? 'bad' : s === 'Major' ? 'warn' : 'muted';
/* Done, but not everything was tested: said in the state itself. */
/** Notes that the "Not tested" box does not already say. */
const qtNotes = (j) => (j.map.notes || []).filter((n) => !(Array.isArray(j.gaps) && j.gaps.some((g) => g.why === n)));
const qtGaps = (j) => j.status === 'done' && (Array.isArray(j.gaps) ? j.gaps.length : j.gaps) > 0;
const qtChip = (j) => qtGaps(j) ? '<span class="qt-chip warn">done, with gaps</span>' : `<span class="qt-chip ${qtSt(j.status)}${['running', 'queued'].includes(j.status) ? ' live' : ''}">${esc(j.status)}</span>`;
const qtSt = (s) => s === 'done' ? 'ok' : s === 'running' || s === 'queued' ? 'warn' : s === 'failed' ? 'bad' : 'muted';
const qtWhen = (iso) => { try { return new Date(iso).toLocaleString(); } catch (e) { return iso || ''; } };

async function qtLoad() {
  const box = document.getElementById('qtList');
  if (!box) return;
  let r;
  try { r = await api('/api/quicktest'); } catch (e) { box.innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  const items = r.items || [];
  box.innerHTML = items.length ? items.map((j) => `<button class="qt-row${j.id === QT_SEL ? ' on' : ''}" data-qt="${esc(j.id)}">
      ${qtChip(j)}<span class="qt-row-url">${esc(j.url)}</span>
      <span class="qt-row-meta">${j.stats ? `${j.stats.pages} pages · ` : ''}${j.findings} finding(s)${j.critical ? ` · <b class="qt-crit">${j.critical} critical</b>` : ''} · ${esc(j.mode === 'test' ? 'test env' : 'safe')} · ${esc(qtWhen(j.createdAt))}</span></button>`).join('')
    : '<div class="muted-note">No tests yet. Give an address above.</div>';
  box.querySelectorAll('[data-qt]').forEach((b) => { b.onclick = () => qtOpen(b.dataset.qt); });
  const live = items.find((j) => j.status === 'running' || j.status === 'queued');
  const nb = document.getElementById('nb-quicktest'); if (nb) nb.hidden = !live;
  if (!QT_SEL && items.length) qtOpen((live || items[0]).id);
}

async function qtOpen(id) {
  QT_SEL = id;
  clearTimeout(QT_T);
  let r;
  try { r = await api('/api/quicktest/' + id); } catch (e) { document.getElementById('qtCurrent').innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  qtRender(r.job);
  document.querySelectorAll('#qtList [data-qt]').forEach((b) => b.classList.toggle('on', b.dataset.qt === id));
  if (r.status === 'running' || r.status === 'queued') QT_T = setTimeout(() => { qtOpen(id); }, 2000);
  else if (document.querySelector('#qtList .qt-chip.live')) qtLoad();
}

function qtRender(j) {
  const el = document.getElementById('qtCurrent');
  const m = j.map;
  const f = j.findings || [];
  const n = (s) => f.filter((x) => x.severity === s).length;
  const live = j.status === 'running' || j.status === 'queued';
  const cards = m ? [
    ['Pages', m.stats.pages], ['API endpoints', m.stats.api], ['Forms', m.stats.forms],
    ['Critical', n('Critical'), n('Critical') ? 'bad' : ''], ['Major', n('Major'), n('Major') ? 'warn' : ''], ['Minor', n('Minor')],
    ...(m.stats.blockedWrites ? [['Writes blocked', m.stats.blockedWrites]] : []),
  ] : [];
  const tabs = [['findings', `Findings (${f.length})`], ...(j.scenarios && j.scenarios.length ? [['tests', `Suggested UI tests (${j.scenarios.length})`]] : []), ['pages', `Pages (${m ? m.pages.length : 0})`], ['api', `API (${m ? m.api.length : 0})`], ['forms', `Forms (${m ? m.forms.length : 0})`], ['log', 'Log']];
  el.innerHTML = `<div class="panel qt-job">
    <div class="qt-head">
      <div><div class="qt-title">${esc(j.url)}</div>
        <div class="qt-sub">${qtChip(j)} ${esc(j.mode === 'test' ? 'Test environment' : 'Safe mode')}${j.signedIn ? ' · signed in' + (m && m.login && !m.login.ok ? ' (failed)' : '') : ' · anonymous'} · ${esc(qtWhen(j.createdAt))}</div></div>
      <div class="qt-actions">
        ${live ? `<button class="btn ghost sm" id="qtStop">Stop</button>` : ''}
        ${j.status === 'done' ? `<a class="btn sm" href="/api/quicktest/${esc(j.id)}/playwright.spec.ts" download title="${m && m.login && m.login.ok ? 'They sign in with the account in E2E_USERNAME and E2E_PASSWORD' : 'One file for a Playwright project'}">Download Playwright tests</a> <button class="btn sm ghost" type="button" data-ci-send="quicktest" data-id="${esc(j.id)}" title="A new branch and a pull/merge request in your repository (set up in CI/CD)">Send to repository</button>` : ''}
        ${!live ? `<button class="btn ghost sm" id="qtDel">Delete</button>` : ''}
      </div>
    </div>
    ${live ? `<div class="qt-progress"><span class="qt-spin"></span>${esc(j.progress || 'Starting')}</div>` : ''}
    ${j.error ? `<div class="chk bad">${esc(j.error)}</div>` : ''}
    ${cards.length ? `<div class="qt-cards">${cards.map(([k, v, c]) => `<div class="qt-card ${c || ''}"><b>${v}</b><span>${esc(k)}</span></div>`).join('')}</div>` : ''}
    ${qtGaps(j) ? `<div class="ft-gaps"><b>Not tested</b><ul>${j.gaps.map((x) => `<li><b>${esc(x.what)}</b>: ${esc(x.why)}</li>`).join('')}</ul></div>` : ''}
    ${m && qtNotes(j).length ? `<div class="qt-notes">${qtNotes(j).map((x) => `<div>${esc(x)}</div>`).join('')}</div>` : ''}
    ${j.spec || j.kb ? `<div class="qt-notes"><div>The rest of Flawtrace can now use this application: ${j.spec ? `observed API saved as <b class="mono">${esc(j.spec)}</b>` : ''}${j.spec && j.kb ? ', ' : ''}${j.kb ? `knowledge base <b class="mono">${esc(j.kb)}</b>` : ''} — Test design, QA MCP and the knowledge base read them like an uploaded specification.</div></div>` : ''}
    ${(j.aiChats || []).length ? `<div class="chk ai-found">An AI assistant / chat is on ${j.aiChats.map((c) => `<b>${esc(c.route)}</b>`).join(', ')} (${esc(j.aiChats[0].hint)}). <button class="btn sm" type="button" data-ai-from="${esc(j.aiChats[0].url)}">Test the assistant</button></div>` : ''}
    ${m ? `<div class="qt-tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-v="${k}" aria-selected="${QT_VIEW === k}">${esc(l)}</button>`).join('')}</div><div class="qt-body">${qtBody(j)}</div>` : ''}
  </div>`;
  el.querySelectorAll('.qt-tabs [data-v]').forEach((b) => { b.onclick = () => { QT_VIEW = b.dataset.v; qtRender(j); }; });
  el.querySelectorAll('[data-ai-from]').forEach((b) => { b.onclick = () => aiFromQuickTest(b.dataset.aiFrom); });
  if (QT_VIEW === 'tests') qtWireScenarios(j);
  const stop = document.getElementById('qtStop'); if (stop) stop.onclick = async () => { await api(`/api/quicktest/${j.id}/cancel`, { method: 'POST' }).catch(() => {}); qtOpen(j.id); };
  const del = document.getElementById('qtDel'); if (del) del.onclick = async () => { if (!confirm('Delete this test and its screenshots?')) return; await api('/api/quicktest/' + j.id, { method: 'DELETE' }).catch(() => {}); QT_SEL = null; el.innerHTML = ''; qtLoad(); };
}

function qtShot(j, file, alt) { return file ? `<img class="qt-shot" loading="lazy" src="/api/quicktest/${esc(j.id)}/shot/${esc(file)}" alt="${esc(alt)}">` : ''; }

const QT_KIND = { defect: 'confirms a defect', form: 'form', detail: 'list → item', navigation: 'navigation' };
function qtBody(j) {
  const m = j.map;
  if (QT_VIEW === 'tests') {
    const sc = j.scenarios || [];
    return `<p class="qt-lead">Scenarios from what the explorer saw. The UI agent runs each one in its own browser, step by step, with a live view and a replay; a run that fully passes can be accepted as a Playwright test. Edit a scenario before running it if you like.</p>
      ${j.signedIn ? `<div class="qt-grid qt-cred"><label><span>User name (the app needs sign-in)</span><input id="qtsUser" autocomplete="off"></label><label><span>Password — not kept from the Quick test</span><input id="qtsPass" type="password" autocomplete="new-password"></label></div>` : ''}
      <div class="qt-sc-actions"><button class="btn sm" id="qtsAll">Run all ${sc.length}</button></div>
      <div class="qt-scs">${sc.map((x) => `<div class="qt-sc" data-sc="${esc(x.id)}"><div class="qt-sc-h"><b>${esc(x.title)}</b><span class="qt-kind">${esc(QT_KIND[x.kind] || x.kind)}</span></div>
        <textarea class="qt-sc-goal" rows="3">${esc(x.goal)}</textarea>
        <div class="qt-sc-f"><span class="qt-kind">${esc(x.url)}</span><button class="btn sm" data-run="${esc(x.id)}">Run with the UI agent</button></div></div>`).join('')}</div>`;
  }
  if (QT_VIEW === 'findings') {
    const f = j.findings || [];
    if (!f.length) return '<div class="muted-note">No defects found on the explored pages.</div>';
    return `<div class="qt-findings">${f.map((x) => `<details class="qt-find"><summary><span class="qt-chip ${qtSev(x.severity)}">${esc(x.severity)}</span> ${esc(x.title)}<span class="qt-kind">${esc(x.kind)}</span></summary>
      <div class="qt-find-b">${x.detail ? `<p>${esc(x.detail)}</p>` : ''}${x.evidence ? `<pre>${esc(x.evidence)}</pre>` : ''}${x.where ? `<p class="muted-note">Where: ${esc(x.where)}</p>` : ''}${qtShot(j, x.screenshot, x.title)}</div></details>`).join('')}</div>`;
  }
  if (QT_VIEW === 'pages') return `<div class="qt-pages">${m.pages.map((p) => `<div class="qt-page">${qtShot(j, p.screenshot, p.route)}
      <div class="qt-page-b"><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.route)}</a><span>${esc(p.title || '')}${p.headings && p.headings[0] ? ' — ' + esc(p.headings[0].text) : ''}</span>
      <span class="muted-note">${p.status || 'error'} · ${p.loadMs ? (p.loadMs / 1000).toFixed(1) + ' s' : p.busy ? 'keeps calling the server, load time not measured' : ''}${p.forms && p.forms.length ? ' · form: ' + esc(p.forms.join(', ')) : ''}${p.a11y && p.a11y.length ? ` · ${p.a11y.length} accessibility issue(s)` : ''}</span></div></div>`).join('')}</div>`;
  if (QT_VIEW === 'api') return m.api.length ? `<div class="tr-wrap"><table class="tr"><tr><th>Call</th><th>Statuses</th><th>Called from</th><th>Answer</th></tr>${m.api.map((a) => `<tr class="${Object.keys(a.statuses).some((s) => +s >= 500) ? 'bad' : ''}"><td class="mono">${esc(a.method)} ${esc(a.path)}</td><td>${Object.entries(a.statuses).map(([s, c]) => `${esc(s)}×${c}`).join(' ')}</td><td>${esc(a.pages.join(', '))}</td><td class="mono">${a.response && a.response.schema && a.response.schema.properties ? esc(Object.keys(a.response.schema.properties).slice(0, 8).join(', ')) : a.response && a.response.schema && a.response.schema.type === 'array' ? 'list' : '—'}</td></tr>`).join('')}</table></div>${m.blockedWrites.length ? `<p class="muted-note">Blocked in safe mode (not sent): ${esc([...new Set(m.blockedWrites.map((b) => `${b.method} ${b.path}`))].join(', '))}</p>` : ''}` : '<div class="muted-note">The application made no API calls on the explored pages.</div>';
  if (QT_VIEW === 'forms') {
    if (!m.forms.length) return '<div class="muted-note">No forms on the explored pages.</div>';
    const res = (j.forms && j.forms.forms) || [];
    return m.forms.map((fm) => {
      const r = res.find((x) => x.name === fm.name);
      const head = `<h4 class="qt-form-h">Form "${esc(fm.name)}" on ${esc(fm.page)}${fm.submit ? ` <span class="qt-kind">button "${esc(fm.submit.text)}"</span>` : ''}</h4>`;
      if (!r) return head + `<p class="muted-note">${j.mode === 'test' ? 'Not tested.' : 'Boundary-value and partition tests of this form run in the test-environment mode (they submit data).'}</p>`;
      if (r.control && r.control.verdict !== 'pass') return head + `<div class="chk warn">${esc(r.control.why)}</div>`;
      return head + `<div class="tr-wrap"><table class="tr"><tr><th>Case</th><th>Value</th><th>Expected</th><th>Result</th><th>What happened</th></tr>${r.items.map((it) => `<tr class="${it.verdict === 'fail' ? 'bad' : ''}"><td class="mono">${esc(it.id.split(':').slice(2).join(':'))}</td><td class="mono">${esc(typeof it.value === 'string' && it.value.length > 24 ? it.value.slice(0, 22) + `… (${it.value.length})` : JSON.stringify(it.value))}</td><td>${it.expect === 'reject' ? 'refused' : 'accepted'}</td><td><span class="qt-chip ${it.verdict === 'pass' ? 'ok' : it.verdict === 'fail' ? 'bad' : 'muted'}">${esc(it.verdict)}</span></td><td>${esc(it.why || '')}</td></tr>`).join('')}</table></div>`;
    }).join('');
  }
  return `<div class="qt-log">${(j.log || []).map((l) => `<div><span class="muted-note">${esc(new Date(l.at).toLocaleTimeString())}</span> ${esc(l.text)}</div>`).join('')}</div>`;
}

(function qtInit() {
  const form = document.getElementById('qtForm');
  if (!form) return;
  const confirmBox = form.querySelector('.qt-confirm');
  form.querySelectorAll('input[name=qtMode]').forEach((r) => { r.onchange = () => { confirmBox.hidden = form.querySelector('input[name=qtMode]:checked').value !== 'test'; }; });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = document.getElementById('qtErr'); err.hidden = true;
    const mode = form.querySelector('input[name=qtMode]:checked').value;
    const btn = document.getElementById('qtGo'); btn.disabled = true;
    try {
      const r = await api('/api/quicktest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        url: document.getElementById('qtUrl').value, username: document.getElementById('qtUser').value, password: document.getElementById('qtPass').value,
        maxPages: Number(document.getElementById('qtPages').value) || 25, mode, confirmTestEnvironment: document.getElementById('qtConfirm').checked }) });
      document.getElementById('qtPass').value = '';
      QT_SEL = r.id; QT_VIEW = 'findings';
      await qtLoad(); qtOpen(r.id);
    } catch (x) { err.textContent = x.message; err.hidden = false; } finally { btn.disabled = false; }
  };
})();

/* Podpowiedziany scenariusz → przebieg agenta UI Tests (ten sam, co z zakładki UI Tests): adres, cel, login. */
async function qtRunScenario(j, id, { openIt = true } = {}) {
  const card = document.querySelector(`.qt-sc[data-sc="${id}"]`);
  const sc = (j.scenarios || []).find((x) => x.id === id);
  if (!card || !sc) return null;
  const goal = card.querySelector('.qt-sc-goal').value.trim();
  const u = document.getElementById('qtsUser'), pw = document.getElementById('qtsPass');
  if (j.signedIn && (!u.value || !pw.value)) { toast('This application needs sign-in: enter the user name and password above.', 'bad'); (u.value ? pw : u).focus(); return null; }
  const btn = card.querySelector('[data-run]'); btn.disabled = true;
  try {
    const m = await post('/api/runs', { agent: 'uitest', url: sc.url, ticket: goal, username: u ? u.value : '', password: pw ? pw.value : '', device: '' });
    btn.textContent = 'Started'; card.classList.add('started');
    if (openIt) { showTab('uitest'); await open(m.id); }
    return m;
  } catch (e) { toast(e.message, 'bad'); btn.disabled = false; return null; }
}
function qtWireScenarios(j) {
  document.querySelectorAll('.qt-sc [data-run]').forEach((b) => { b.onclick = () => qtRunScenario(j, b.dataset.run); });
  const all = document.getElementById('qtsAll');
  if (all) all.onclick = async () => {
    all.disabled = true;
    let n = 0;
    for (const x of j.scenarios || []) if (await qtRunScenario(j, x.id, { openIt: false })) n++;
    if (n) { toast(`${n} UI test run(s) started — they run one after another in UI Tests.`); showTab('uitest'); }
    all.disabled = false;
  };
}
