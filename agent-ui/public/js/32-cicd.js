/* CI/CD tab, shared part: loading, change reviews (list, detail, a diff by hand), CI tokens, the webhook secret and
   "Send generated tests to a repository". The repositories, the setup wizard and the pushes are in 33-cicd-push.js. */
let CI = null, CI_SEL = null, CI_T = null;
const ciSev = (s) => s === 'critical' ? 'bad' : s === 'major' ? 'warn' : 'muted';
const ciVerdict = (v) => v === 'fail' ? ['bad', 'blocks merge'] : v === 'warn' ? ['warn', 'check'] : v === 'incomplete' ? ['warn', 'not fully reviewed'] : v === 'pass' ? ['ok', 'clean'] : ['muted', ''];
const ciWhen = (t) => { try { return new Date(t).toLocaleString(); } catch (e) { return ''; } };
const ciAgo = (t) => {
  const s = Math.max(0, (Date.now() - t) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : ciWhen(t);
};

async function ciLoad() {
  try { CI = await api('/api/cicd'); } catch (e) { toast(e.message, 'bad'); return; }
  const note = document.getElementById('ciReach');
  note.hidden = CI.reachable;
  note.innerHTML = CI.reachable ? '' : `<b>GitHub and GitLab cannot reach ${esc(CI.url)}.</b> Webhooks and pipelines need an address they can reach: start Flawtrace with <code>QA_PUBLIC_URL</code> (for example a tunnel), or use Flawtrace Cloud. "Run now" works anyway.`;
  ciTokens();
  ciReviews();
  ciPubFill();
  ciPushRender();
  if (window.CI_DEEP) { const id = window.CI_DEEP; window.CI_DEEP = null; ciShowReview(id); }
}

/* ------------------------------------------------ tokens ------------------------------------------------ */
function ciTokens() {
  const box = document.getElementById('ciToks');
  document.getElementById('ciToksN').textContent = CI.tokens.length ? `(${CI.tokens.length})` : '';
  box.innerHTML = CI.tokens.map((t) => `<div class="ci-tok"><span><b>${esc(t.name)}</b> <span class="mono">ftci_…${esc(t.hint)}</span></span>
      <span class="cx-dim">${t.lastUsed ? 'used ' + esc(ciAgo(t.lastUsed)) : 'not used yet'}</span>
      <button class="btn sm" type="button" data-ci-revoke="${esc(t.id)}">Revoke</button></div>`).join('');
  box.querySelectorAll('[data-ci-revoke]').forEach((b) => { b.onclick = async () => {
    if (!confirm('Revoke this token? Pipelines that use it stop working until they get a new one.')) return;
    try { await api('/api/cicd/tokens/' + b.dataset.ciRevoke, { method: 'DELETE' }); await ciLoad(); } catch (e) { toast(e.message, 'bad'); }
  }; });
}
/** Creates a token and shows it once in `box`. */
async function ciNewToken(name, box) {
  const t = await api('/api/cicd/tokens', { method: 'POST', body: JSON.stringify({ name }) });
  box.hidden = false;
  box.innerHTML = `<div class="ci-secret"><div>Copy it now: it is shown only once.</div>
    <div class="cx-inline"><input class="mono" readonly value="${esc(t.token)}"><button class="btn sm" type="button">Copy</button></div></div>`;
  box.querySelector('button').onclick = (e) => copyText(t.token, e.currentTarget);
  box.querySelector('input').onclick = (e) => e.target.select();
  CI.tokens = (await api('/api/cicd')).tokens; ciTokens();
  return t;
}
document.getElementById('ciTokGo').onclick = async () => {
  try { await ciNewToken(document.getElementById('ciTokName').value, document.getElementById('ciTokNew')); document.getElementById('ciTokName').value = ''; } catch (e) { toast(e.message, 'bad'); }
};

/* ------------------------------------------------ webhook secret ------------------------------------------------ */
document.getElementById('ciHookShow').onclick = (e) => { const i = document.getElementById('ciHookSecret'); i.type = i.type === 'password' ? 'text' : 'password'; e.currentTarget.textContent = i.type === 'password' ? 'Show' : 'Hide'; };
document.getElementById('ciHookNew').onclick = async () => {
  if (!confirm('Make a new secret? Webhooks with the old one stop working until you paste the new one into GitHub/GitLab.')) return;
  try { CI.push = await api('/api/cicd/push/secret', { method: 'POST' }); ciPushRender(); toast('New secret made: update the webhooks'); } catch (e) { toast(e.message, 'bad'); }
};
document.querySelectorAll('#view-cicd [data-copy-from]').forEach((b) => { b.onclick = (e) => copyText(document.getElementById(b.dataset.copyFrom).value, e.currentTarget); });

/* ------------------------------------------------ reviews ------------------------------------------------ */
function ciReviews() {
  ciFeedbackStats();
  const box = document.getElementById('ciReviews');
  const items = CI.reviews || [];
  box.innerHTML = items.length ? items.map((r) => {
    const [cls, word] = ciVerdict(r.verdict);
    const c = r.counts || {};
    const st = r.status === 'done' ? `<span class="qt-chip ${cls}">${esc(word)}</span>` : `<span class="qt-chip ${r.status === 'error' ? 'bad' : 'warn'}">${esc(r.status)}</span>`;
    return `<button class="qt-row${r.id === CI_SEL ? ' on' : ''}" data-ci="${esc(r.id)}">${st}<span class="qt-row-url">${esc(r.title || r.ref || 'Change ' + r.id)}</span>
      <span class="qt-row-meta">${esc(r.repo || 'pasted diff')}${r.status === 'done' ? ` · ${c.critical || 0} critical · ${c.major || 0} major · ${c.minor || 0} minor` : ''} · ${esc(ciAgo(r.created))}</span></button>`;
  }).join('') : '<div class="cx-empty-s">No change reviews yet. They appear when a pull request or a push is reviewed.</div>';
  box.querySelectorAll('[data-ci]').forEach((b) => { b.onclick = () => ciOpen(b.dataset.ci); });
  const live = items.some((r) => r.status === 'queued' || r.status === 'running');
  const nb = document.getElementById('nb-cicd'); if (nb) nb.hidden = !live;
}

async function ciOpen(id) {
  CI_SEL = id; clearTimeout(CI_T);
  document.querySelectorAll('#ciReviews [data-ci]').forEach((b) => b.classList.toggle('on', b.dataset.ci === id));
  let j;
  try { j = await api('/api/cicd/reviews/' + id); } catch (e) { document.getElementById('ciReview').innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  const el = document.getElementById('ciReview');
  if (j.status === 'queued' || j.status === 'running') {
    el.innerHTML = `<div class="ci-detail"><div class="cx-dim">${j.status === 'queued' ? 'Waiting for a free slot…' : 'Reviewing the added lines…'}</div></div>`;
    CI_T = setTimeout(async () => { await ciOpen(id); if (!document.getElementById('view-cicd').hidden) { CI = await api('/api/cicd'); ciReviews(); } }, 2500);
    return;
  }
  if (j.status === 'error') { el.innerHTML = `<div class="ci-detail"><div class="chk bad">${esc(j.error)}</div></div>`; return; }
  const r = j.result, s = r.stats;
  const [cls, word] = ciVerdict(r.verdict);
  el.innerHTML = `<div class="ci-detail">
    <div class="ci-dh"><span class="qt-chip ${cls}">${esc(word)}</span><b>${esc(j.title || j.ref || 'Change')}</b>${j.prUrl ? ` <a href="${esc(j.prUrl)}" target="_blank" rel="noopener">open the change</a>` : ''}
      <button class="btn sm ci-del" type="button" data-ci-del="${esc(j.id)}">Delete</button></div>
    ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
    ${j.ticket && j.ticket.key ? `<div class="cx-dim">Checked against ticket <b>${esc(j.ticket.key)}</b>${j.ticket.title ? ' — ' + esc(j.ticket.title) : ''}</div>` : ''}
    <div class="ci-stats"><span>${s.reviewed} of ${s.files} files</span>${s.tokens ? `<span>${s.tokens.toLocaleString()} tokens${s.model ? ' · ' + esc(s.model) : ''}</span>` : ''}<span>${s.addedLines} added lines</span><span>${Math.max(1, Math.round(s.ms / 1000))} s</span>${s.proposed ? `<span>${s.kept} of ${s.proposed} findings confirmed in the diff</span>` : ''}${s.dependenciesChecked ? `<span>${s.dependenciesChecked} dependencies checked</span>` : ''}</div>
    ${r.modelError ? `<div class="chk warn">${esc(r.modelError)}</div>` : ''}
    ${r.findings.length ? r.findings.map((f) => `<div class="ci-f ${ciSev(f.severity)}">
        <div class="ci-fh"><span class="qt-chip ${ciSev(f.severity)}">${esc(f.severity)}</span><span class="mono ci-loc">${esc(f.file)}:${f.line}</span><b>${esc(f.title)}</b>${f.removed ? '<span class="cx-dim">removed code</span>' : ''}<span class="cx-dim">${esc(f.category)}${f.source && f.source !== 'model' ? ' · ' + esc(f.source === 'osv' ? 'known vulnerability' : 'secret scan') : ''}</span></div>
        ${f.quote ? `<pre class="ci-q">${esc(f.quote)}</pre>` : ''}
        ${f.why ? `<p>${esc(f.why)}</p>` : ''}${f.fix ? `<p><b>Fix:</b> ${esc(f.fix)}</p>` : ''}${f.url ? `<p><a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url)}</a></p>` : ''}
        ${f.fp ? ciMarkBar(f) : ''}
        ${f.fp ? ciTestBox(j, f) : ''}</div>`).join('')
      : '<div class="chk ok">Nothing risky found in the added lines.</div>'}
    ${(r.suppressed || []).length ? `<details class="ci-more"><summary>Not repeated (${r.suppressed.length}): the team marked them earlier</summary>${r.suppressed.map((f) => `<div class="ci-sup"><span class="mono">${esc(f.file)}:${f.line}</span> ${esc(f.title)} <span class="cx-dim">${f.mark === 'accepted' ? 'accepted risk' : 'not a bug'}</span> <button class="btn sm" type="button" data-ci-mark="" data-fp="${esc(f.fp)}">Raise it again</button></div>`).join('')}</details>` : ''}
    ${r.context && (r.context.definitions || r.context.filesWithSurroundings) ? `<div class="cx-dim">Context read: ${r.context.filesWithSurroundings} changed file(s) in full, ${r.context.definitions} definition(s) of called functions.</div>` : ''}
    ${r.config ? `<div class="cx-dim">.flawtrace.yml: ${r.config.error ? esc(r.config.error) : [r.config.failOn && 'fail on ' + r.config.failOn, r.config.ignore && r.config.ignore + ' ignored path(s)', r.config.criticalPaths && r.config.criticalPaths + ' critical path(s)', r.config.instructions && 'team instructions'].filter(Boolean).join(', ') || 'read'}</div>` : ''}
    ${r.skipped.length ? `<details class="ci-more"><summary>Not reviewed (${r.skipped.length})</summary>${r.skipped.map((x) => `<div><span class="mono">${esc(x.file)}</span> — ${esc(x.why)}</div>`).join('')}</details>` : ''}
    ${r.dropped.length ? `<details class="ci-more"><summary>Dropped suggestions (${r.dropped.length}): they did not point at changed code</summary>${r.dropped.map((x) => `<div><span class="mono">${esc(x.file)}:${esc(x.line)}</span> ${esc(x.title)} — ${esc(x.why)}</div>`).join('')}</details>` : ''}
    <details class="ci-more"><summary>The comment as posted on the pull request</summary><pre class="ci-pre">${esc(j.markdown)}</pre></details>
  </div>`;
  el.querySelectorAll('[data-ci-mark]').forEach((b) => { b.onclick = async () => {
    const verdict = b.dataset.ciMark || null;
    const was = b.classList.contains('on');
    try { await api(`/api/cicd/reviews/${j.id}/feedback`, { method: 'POST', body: JSON.stringify({ fp: b.dataset.fp, verdict: was ? null : verdict }) }); }
    catch (e) { toast(e.message, 'bad'); return; }
    toast(was || !verdict ? 'Mark removed' : verdict === 'confirmed' ? 'Marked as a real problem' : 'Will not be raised again on this repository');
    ciOpen(j.id); ciFeedbackStats();
  }; });
  el.querySelectorAll('[data-ci-test]').forEach((b) => { b.onclick = async () => {
    b.disabled = true; const old = b.textContent; b.textContent = 'Writing the test…';
    try { await api(`/api/cicd/reviews/${j.id}/findings/${b.dataset.ciTest}/test`, { method: 'POST' }); ciOpen(j.id); }
    catch (e) { toast(e.message, 'bad'); b.disabled = false; b.textContent = old; }
  }; });
  el.querySelectorAll('[data-ci-test-pr]').forEach((b) => { b.onclick = async () => {
    b.disabled = true;
    try { const r = await api(`/api/cicd/reviews/${j.id}/findings/${b.dataset.ciTestPr}/test/publish`, { method: 'POST' }); toast(`Pull request opened into ${r.base}`); window.open(r.url, '_blank', 'noopener'); }
    catch (e) { toast(e.message, 'bad'); } finally { b.disabled = false; }
  }; });
  el.querySelectorAll('[data-ci-test-copy]').forEach((b) => { b.onclick = (e) => copyText((j.tests[b.dataset.ciTestCopy] || {}).code || '', e.currentTarget); });
  el.querySelectorAll('[data-ci-bug]').forEach((b) => { b.onclick = () => ciToBugs(j, j.result.findings.find((x) => x.fp === b.dataset.ciBug)); });
  const del = el.querySelector('[data-ci-del]');
  if (del) del.onclick = async () => { if (!confirm('Delete this review?')) return; try { await api('/api/cicd/reviews/' + j.id, { method: 'DELETE' }); CI_SEL = null; el.innerHTML = ''; await ciLoad(); } catch (e) { toast(e.message, 'bad'); } };
}
/** Not a bug / accepted risk hide the finding in the next reviews of the repository; confirmed counts towards precision. */
function ciMarkBar(f) {
  const b = (v, label, title) => `<button class="btn sm${f.mark === v ? ' on' : ''}" type="button" data-ci-mark="${v}" data-fp="${esc(f.fp)}" title="${esc(title)}">${label}</button>`;
  return `<div class="ci-mark">${b('confirmed', 'Real problem', 'The review was right')}${b('not-a-bug', 'Not a bug', 'Wrong finding: it will not be raised again on this repository')}${b('accepted', 'Accept the risk', 'Known and accepted: it will not be raised again on this repository')}</div>`;
}
async function ciFeedbackStats() {
  const box = document.getElementById('ciPrecision');
  if (!box) return;
  try {
    const f = await api('/api/cicd/feedback');
    const s = f.stats;
    box.innerHTML = s.confirmed + s.notABug ? `How often the review was right, by your team's marks: <b>${s.precision}%</b> (${s.confirmed} real, ${s.notABug} not a bug${s.accepted ? `, ${s.accepted} accepted risks` : ''}).` : 'Mark findings as "Real problem" or "Not a bug" and this shows how often the review is right.';
  } catch (_) { box.textContent = ''; }
}

/** "Write a test" for a finding: the test that fails until the problem is fixed, to copy or to send as a PR into the change's branch. */
function ciTestBox(j, f) {
  const t = j.tests && j.tests[f.fp];
  const bug = f.mark === 'confirmed' ? `<button class="btn sm" type="button" data-ci-bug="${esc(f.fp)}">Add to Bug registry</button>` : '';
  if (!t) return `<div class="ci-mark"><button class="btn sm" type="button" data-ci-test="${esc(f.fp)}" title="A test that fails today because of this problem and passes once it is fixed">Write a test for this</button>${bug}</div>`;
  const syn = t.syntax === 'ok' ? 'syntax checked' : /^error/.test(t.syntax) ? `<span class="bad">${esc(t.syntax)}</span>` : 'not run';
  return `<details class="ci-more ci-test" open><summary>Test: <span class="mono">${esc(t.path)}</span> <span class="cx-dim">${esc(t.framework)} · ${syn}</span></summary>
    ${t.why ? `<p class="cx-dim">${esc(t.why)}</p>` : ''}<pre class="ci-pre">${esc(t.code)}</pre>${t.run ? `<div class="cx-dim">Run: <code>${esc(t.run)}</code></div>` : ''}
    <div class="ci-mark"><button class="btn sm" type="button" data-ci-test-copy="${esc(f.fp)}">Copy</button>${j.ref ? `<button class="btn sm" type="button" data-ci-test-pr="${esc(f.fp)}" title="A pull request into ${esc(j.ref)}, so the fix and its test land together">Send as a PR into the change's branch</button>` : ''}<button class="btn sm" type="button" data-ci-test="${esc(f.fp)}">Write again</button>${bug}</div></details>`;
}

/** A confirmed finding into the Bug registry: the form is filled in, the person picks the app and saves. */
function ciToBugs(j, f) {
  if (!f) return;
  showTab('bugs');
  setTimeout(() => {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    set('bService', String(j.repo || '').split('/').pop() || '');
    set('bTitle', f.title);
    set('bTicket', (j.ticket && j.ticket.key) || '');
    set('bSeverity', { critical: 'krytyczny', major: 'wazny', minor: 'drobny' }[f.severity] || 'wazny');
    set('bNotes', `${f.file}:${f.line}\n${f.why}${f.fix ? '\nFix: ' + f.fix : ''}\nFound by the Flawtrace change review: ${location.origin}/#cicd/review/${j.id}${j.prUrl ? '\nChange: ' + j.prUrl : ''}`);
    toast('Pick the app and press Add to save it in the registry');
    const t = document.getElementById('bTitle'); if (t) t.focus();
  }, 300);
}

/* Other CI systems: the review in Jenkins, Bitbucket Pipelines or Azure Pipelines. */
async function ciOther() {
  try {
    const w = await api('/api/cicd/workflow?provider=' + document.getElementById('ciOtherProv').value);
    document.getElementById('ciOtherPath').textContent = w.path;
    document.getElementById('ciOther').textContent = w.text;
    document.getElementById('ciOtherCopy').onclick = (e) => copyText(w.text, e.currentTarget);
  } catch (e) { toast(e.message, 'bad'); }
}
document.getElementById('ciOtherProv').onchange = ciOther;
document.getElementById('ciOtherBox').addEventListener('toggle', (e) => { if (e.target.open) ciOther(); });

/** Opens a review in the Activity panel. */
function ciShowReview(id) { cxActivity('reviews'); ciOpen(id); document.getElementById('ciReview').scrollIntoView({ behavior: 'smooth', block: 'start' }); }

document.getElementById('ciDiffGo').onclick = async () => {
  const diff = document.getElementById('ciDiff').value;
  if (!diff.trim()) { toast('Paste a diff first.', 'bad'); return; }
  const b = document.getElementById('ciDiffGo'); b.disabled = true;
  try {
    const j = await api('/api/cicd/review', { method: 'POST', body: JSON.stringify({ diff, title: document.getElementById('ciDiffTitle').value }) });
    await ciLoad(); ciShowReview(j.id);
  } catch (e) { toast(e.message, 'bad'); } finally { b.disabled = false; }
};

/* --------------------------------------------- tests to the repository --------------------------------------------- */
function ciPubHelp() {
  const gl = document.getElementById('ciPubProv').value === 'gitlab';
  document.querySelector('#ciPub .ci-gl').hidden = !gl;
  document.getElementById('ciPubHelp').innerHTML = gl
    ? 'Token: a project access token with the <code>api</code> scope and the Developer role. Stored encrypted, never written to the repository.'
    : 'Token: a fine-grained token for this repository with <b>Contents</b> and <b>Pull requests</b> set to "Read and write". Stored encrypted, never written to the repository.';
}
function ciPubFill() {
  const p = CI.publish;
  document.getElementById('ciPubProv').value = p.provider;
  document.getElementById('ciPubRepo').value = p.repo;
  document.getElementById('ciPubFolder').value = p.folder;
  document.getElementById('ciPubPipe').checked = p.pipeline !== false;
  document.getElementById('ciPubBase').value = p.baseBranch;
  document.getElementById('ciPubApi').value = (p.apiUrl || '').replace(/\/api\/v4$/, '');
  document.getElementById('ciPubTok').placeholder = p.tokenSet ? `saved (${p.tokenHint}), type to replace` : 'paste the token';
  document.getElementById('ciSendSaved').disabled = !p.configured;
  document.getElementById('ciLast').innerHTML = p.last ? `<div class="cx-hint">Last sent: <a href="${esc(p.last.url)}" target="_blank" rel="noopener">${esc(p.last.title)}</a> · ${p.last.count} file(s) · ${esc(ciAgo(p.last.at))}</div>` : '';
  ciPubHelp();
}
document.getElementById('ciPubProv').onchange = ciPubHelp;
document.getElementById('ciPub').onsubmit = async (e) => {
  e.preventDefault();
  const msg = document.getElementById('ciPubMsg');
  const tok = document.getElementById('ciPubTok').value;
  try {
    CI.publish = await api('/api/cicd/publish', { method: 'PUT', body: JSON.stringify({ provider: document.getElementById('ciPubProv').value, repo: document.getElementById('ciPubRepo').value, folder: document.getElementById('ciPubFolder').value, baseBranch: document.getElementById('ciPubBase').value, apiUrl: document.getElementById('ciPubApi').value, pipeline: document.getElementById('ciPubPipe').checked, ...(tok ? { token: tok } : {}) }) });
    document.getElementById('ciPubTok').value = '';
    ciPubFill(); msg.className = 'ci-msg ok'; msg.textContent = 'Saved';
  } catch (err) { msg.className = 'ci-msg bad'; msg.textContent = err.message; }
};
document.getElementById('ciPubTest').onclick = async () => {
  const msg = document.getElementById('ciPubMsg');
  msg.className = 'ci-msg'; msg.textContent = 'Checking…';
  try {
    const t = await api('/api/cicd/publish/test', { method: 'POST' });
    msg.className = 'ci-msg ' + (t.canWrite === false ? 'bad' : 'ok');
    msg.textContent = t.canWrite === false ? `${t.name}: the token can read but not write` : `${t.name}: access OK (default branch ${t.defaultBranch})`;
  } catch (err) { msg.className = 'ci-msg bad'; msg.textContent = err.message; }
};

/** Sends tests to the repository; used here and by the buttons on runs and Quick tests. */
async function ciSend(payload, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/cicd/publish', { method: 'POST', body: JSON.stringify(payload) });
    toast(`${r.files.length} file(s) sent: pull request on ${r.branch}`);
    window.open(r.url, '_blank', 'noopener');
    if (!document.getElementById('view-cicd').hidden) ciLoad();
    return r;
  } catch (e) {
    toast(/Choose the repository|Add a token/.test(e.message) ? e.message + ' Set it up in CI/CD › Settings.' : e.message, 'bad');
  } finally { if (btn) btn.disabled = false; }
}
document.getElementById('ciSendSaved').onclick = (e) => ciSend({ source: 'saved' }, e.currentTarget);
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-ci-send]');
  if (b) { e.preventDefault(); ciSend({ source: b.dataset.ciSend, id: b.dataset.id }, b); }
});

/* ------------------------------------------------ AI use of reviews ------------------------------------------------ */
async function ciAiLoad() {
  let st;
  try { st = await api('/api/cicd/settings'); } catch (_) { return; }
  document.getElementById('ciAiModel').value = st.reviewModel || '';
  document.getElementById('ciAiMax').value = st.reviewMaxTokens;
  document.getElementById('ciAiDay').value = st.reviewDayTokens;
  document.getElementById('ciAiUsed').textContent = st.usedToday ? `· ${st.usedToday.toLocaleString()} tokens today` : '';
}
document.getElementById('ciAi').onsubmit = async (e) => {
  e.preventDefault();
  const msg = document.getElementById('ciAiMsg');
  try {
    await api('/api/cicd/settings', { method: 'PUT', body: JSON.stringify({ reviewModel: document.getElementById('ciAiModel').value, reviewMaxTokens: document.getElementById('ciAiMax').value, reviewDayTokens: document.getElementById('ciAiDay').value }) });
    msg.className = 'ci-msg ok'; msg.textContent = 'Saved'; ciAiLoad();
  } catch (err) { msg.className = 'ci-msg bad'; msg.textContent = err.message; }
};
document.getElementById('ciAiBox').addEventListener('toggle', (e) => { if (e.target.open) ciAiLoad(); });

/* "Run it in your pipeline": the ready file for one AI test (MCP server, AI assistant, MCP prompts). Three steps: copy
   the file, create a token and add it as a secret, push. The file is generated by the server (lib/ci.js aiWorkflow) and
   tested by running it (test/ai-pipeline-run.test.js). The box stays open across the re-renders of a running view. */
const CI_PIPE_OPEN = {}; // kind:target -> provider shown
function ciPipeBox(kind, target) {
  return `<details class="ci-more ci-pipe" data-pipe-kind="${esc(kind)}" data-pipe-target="${esc(target)}"><summary>Run it in your pipeline (GitHub Actions or GitLab CI)</summary><div class="ci-pipe-body cx-dim">Loading…</div></details>`;
}
function ciPipeBind(root) {
  (root || document).querySelectorAll('details[data-pipe-kind]').forEach((d) => {
    const key = d.dataset.pipeKind + ':' + d.dataset.pipeTarget;
    d.addEventListener('toggle', () => { if (d.open) { if (!d.dataset.loaded) ciPipeLoad(d, CI_PIPE_OPEN[key] || 'github'); } else delete CI_PIPE_OPEN[key]; });
    if (CI_PIPE_OPEN[key]) d.open = true;
  });
}
async function ciPipeLoad(d, provider) {
  const body = d.querySelector('.ci-pipe-body');
  const key = d.dataset.pipeKind + ':' + d.dataset.pipeTarget;
  let w;
  try { w = await api(`/api/cicd/ai-workflow?provider=${provider}&kind=${encodeURIComponent(d.dataset.pipeKind)}&target=${encodeURIComponent(d.dataset.pipeTarget)}`); }
  catch (e) { body.innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  d.dataset.loaded = '1'; CI_PIPE_OPEN[key] = provider;
  const gh = provider === 'github';
  const where = gh ? 'Settings › Secrets and variables › Actions › New repository secret' : 'Settings › CI/CD › Variables (masked)';
  body.innerHTML = `<div class="cx-inline"><label>CI system <select data-pipe-prov><option value="github"${gh ? ' selected' : ''}>GitHub Actions</option><option value="gitlab"${gh ? '' : ' selected'}>GitLab CI</option></select></label></div>
    <ol>
      <li>${gh ? `Save this file as <code>${esc(w.path)}</code>` : 'Add this job to your <code>.gitlab-ci.yml</code>'}. <button class="btn sm" type="button" data-pipe-copy>Copy the file</button></li>
      <li>Add the ${gh ? 'secret' : 'variable'} <code>FLAWTRACE_TOKEN</code> in ${where}. <button class="btn sm" type="button" data-pipe-token>Create a token</button><div data-pipe-tokbox hidden></div></li>
      ${w.secrets.includes('MCP_TOKEN') ? `<li>Only if the server needs an access token: also <code>MCP_TOKEN</code>.</li>` : ''}
      <li>Push it. The test runs after every push to the default branch, every night and by hand, and the job fails when the test fails or cannot run.</li>
    </ol>
    <pre class="ci-pre">${esc(w.text)}</pre>`;
  body.querySelector('[data-pipe-prov]').onchange = (e) => { delete d.dataset.loaded; ciPipeLoad(d, e.target.value); };
  body.querySelector('[data-pipe-copy]').onclick = (e) => copyText(w.text, e.currentTarget);
  body.querySelector('[data-pipe-token]').onclick = async (e) => {
    const btn = e.currentTarget, box = body.querySelector('[data-pipe-tokbox]'); // currentTarget is gone after the await
    try {
      const t = await api('/api/cicd/tokens', { method: 'POST', body: JSON.stringify({ name: 'AI test ' + d.dataset.pipeKind }) });
      btn.hidden = true; box.hidden = false;
      box.innerHTML = `<div class="ci-secret"><div>Copy it now: it is shown only once.</div><div class="cx-inline"><input class="mono" readonly value="${esc(t.token)}"><button class="btn sm" type="button">Copy</button></div></div>`;
      box.querySelector('button').onclick = (ev) => copyText(t.token, ev.currentTarget);
      box.querySelector('input').onclick = (ev) => ev.target.select();
    } catch (err) { toast(err.message, 'bad'); }
  };
}
