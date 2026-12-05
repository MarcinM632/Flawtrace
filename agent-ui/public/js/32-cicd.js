/* Zakładka CI/CD: tokeny dla pipeline'u, gotowy plik workflow (GitHub/GitLab), przegląd zmian (PR/MR) z wynikiem
   na liniach, ręczny przegląd wklejonego diffu i wysyłka testów do repozytorium zespołu jako PR/MR. */
let CI = null, CI_SEL = null, CI_T = null;
const ciSev = (s) => s === 'critical' ? 'bad' : s === 'major' ? 'warn' : 'muted';
const ciVerdict = (v) => v === 'fail' ? ['bad', 'blocks merge'] : v === 'warn' ? ['warn', 'check'] : v === 'pass' ? ['ok', 'clean'] : ['muted', ''];
const ciWhen = (t) => { try { return new Date(t).toLocaleString(); } catch (e) { return ''; } };
const ciProv = () => (document.querySelector('input[name="ciProv"]:checked') || {}).value || 'github';

async function ciLoad() {
  try { CI = await api('/api/cicd'); } catch (e) { toast(e.message, 'bad'); return; }
  const note = document.getElementById('ciReach');
  note.hidden = CI.reachable;
  note.innerHTML = CI.reachable ? '' : `<b>A CI runner cannot reach ${esc(CI.url)}.</b> Pipelines run on other machines. Start Flawtrace with <code>QA_PUBLIC_URL</code> set to an address they can reach (for example a tunnel), or use Flawtrace Cloud. "Try it now" below works anyway.`;
  ciTokens();
  ciWorkflow();
  ciReviews();
  ciPubFill();
  ciPushRender();
}

function ciTokens() {
  const box = document.getElementById('ciToks');
  box.innerHTML = CI.tokens.length ? CI.tokens.map((t) => `<div class="ci-tok"><span><b>${esc(t.name)}</b> <span class="mono">ftci_…${esc(t.hint)}</span></span>
      <span class="muted-note">${t.lastUsed ? 'used ' + esc(ciWhen(t.lastUsed)) : 'not used yet'}</span>
      <button class="btn sm ghost" type="button" data-ci-revoke="${esc(t.id)}">Revoke</button></div>`).join('') : '';
  box.querySelectorAll('[data-ci-revoke]').forEach((b) => { b.onclick = async () => {
    if (!confirm('Revoke this token? Pipelines that use it stop getting reviews until you give them a new one.')) return;
    try { await api('/api/cicd/tokens/' + b.dataset.ciRevoke, { method: 'DELETE' }); await ciLoad(); } catch (e) { toast(e.message, 'bad'); }
  }; });
}

document.getElementById('ciTokGo').onclick = async () => {
  const name = document.getElementById('ciTokName').value;
  try {
    const t = await api('/api/cicd/tokens', { method: 'POST', body: JSON.stringify({ name }) });
    const box = document.getElementById('ciTokNew');
    box.hidden = false;
    box.innerHTML = `<div class="ci-secret"><div>Copy it now — it is shown only once. Save it in your repository as the secret <b>FLAWTRACE_TOKEN</b>.</div>
      <div class="ci-row"><input class="mono" readonly value="${esc(t.token)}" id="ciTokVal"><button class="btn sm" type="button" id="ciTokCopy"><svg width="13" height="13"><use href="#i-copy"/></svg> Copy</button></div></div>`;
    document.getElementById('ciTokCopy').onclick = (e) => copyText(t.token, e.currentTarget);
    document.getElementById('ciTokVal').onclick = (e) => e.target.select();
    document.getElementById('ciTokName').value = '';
    CI.tokens = (await api('/api/cicd')).tokens; ciTokens();
  } catch (e) { toast(e.message, 'bad'); }
};

async function ciWorkflow() {
  const prov = ciProv(), failOn = document.getElementById('ciFailOn').value;
  let w;
  try { w = await api(`/api/cicd/workflow?provider=${prov}&failOn=${failOn}&push=${document.getElementById('ciWfPush').checked ? 1 : 0}`); } catch (e) { toast(e.message, 'bad'); return; }
  document.getElementById('ciWfPath').textContent = w.path;
  document.getElementById('ciWf').textContent = w.text;
  document.getElementById('ciHow').innerHTML = prov === 'gitlab'
    ? 'Add the job to <code>.gitlab-ci.yml</code> (it uses the <code>test</code> stage). In <b>Settings › CI/CD › Variables</b> add <b>FLAWTRACE_TOKEN</b> (masked). For a comment on the merge request add <b>GITLAB_TOKEN</b>: a project access token with the <code>api</code> scope. Findings also appear in the merge request\'s Code Quality widget.'
    : 'Save the file in <code>.github/workflows/</code>. In <b>Settings › Secrets and variables › Actions</b> add the secret <b>FLAWTRACE_TOKEN</b>. Nothing else: the comment uses the token GitHub gives every workflow. To block merging on failures, make "Flawtrace change review" a required check in the branch protection rules.';
  document.getElementById('ciWfCopy').onclick = (e) => copyText(w.text, e.currentTarget);
  document.getElementById('ciWfDl').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([w.text], { type: 'text/yaml' }));
    a.download = prov === 'gitlab' ? 'flawtrace-review.gitlab-ci.yml' : 'flawtrace-review.yml';
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
}
document.querySelectorAll('input[name="ciProv"]').forEach((r) => { r.onchange = ciWorkflow; });
document.getElementById('ciFailOn').onchange = ciWorkflow;
document.getElementById('ciWfPush').onchange = ciWorkflow;

/* ------------------------------------------------ reviews ------------------------------------------------ */
function ciReviews() {
  const box = document.getElementById('ciReviews');
  const items = CI.reviews || [];
  box.innerHTML = items.length ? items.map((r) => {
    const [cls, word] = ciVerdict(r.verdict);
    const c = r.counts || {};
    const st = r.status === 'done' ? `<span class="qt-chip ${cls}">${esc(word)}</span>` : `<span class="qt-chip ${r.status === 'error' ? 'bad' : 'warn'}">${esc(r.status)}</span>`;
    return `<button class="qt-row${r.id === CI_SEL ? ' on' : ''}" data-ci="${esc(r.id)}">${st}<span class="qt-row-url">${esc(r.title || r.ref || 'Change ' + r.id)}</span>
      <span class="qt-row-meta">${esc(r.repo || 'pasted diff')}${r.status === 'done' ? ` · ${c.critical || 0} critical · ${c.major || 0} major · ${c.minor || 0} minor${r.ms ? ' · ' + Math.max(1, Math.round(r.ms / 1000)) + ' s' : ''}` : ''} · ${esc(ciWhen(r.created))}</span></button>`;
  }).join('') : '<div class="muted-note">No reviews yet. Open a pull request with the pipeline file added, or paste a diff above.</div>';
  box.querySelectorAll('[data-ci]').forEach((b) => { b.onclick = () => ciOpen(b.dataset.ci); });
  const live = items.some((r) => r.status === 'queued' || r.status === 'running');
  const nb = document.getElementById('nb-cicd'); if (nb) nb.hidden = !live;
  if (!CI_SEL && items.length) ciOpen(items[0].id);
}

async function ciOpen(id) {
  CI_SEL = id; clearTimeout(CI_T);
  document.querySelectorAll('#ciReviews [data-ci]').forEach((b) => b.classList.toggle('on', b.dataset.ci === id));
  let j;
  try { j = await api('/api/cicd/reviews/' + id); } catch (e) { document.getElementById('ciReview').innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  const el = document.getElementById('ciReview');
  if (j.status === 'queued' || j.status === 'running') {
    el.innerHTML = `<div class="ci-detail"><div class="muted-note">${j.status === 'queued' ? 'Waiting for a free slot…' : 'Reviewing the added lines…'}</div></div>`;
    CI_T = setTimeout(async () => { await ciOpen(id); if (!document.getElementById('view-cicd').hidden) { CI = await api('/api/cicd'); ciReviews(); } }, 2500);
    return;
  }
  if (j.status === 'error') { el.innerHTML = `<div class="ci-detail"><div class="chk bad">${esc(j.error)}</div></div>`; return; }
  const r = j.result, s = r.stats;
  const [cls, word] = ciVerdict(r.verdict);
  el.innerHTML = `<div class="ci-detail">
    <div class="ci-dh"><span class="qt-chip ${cls}">${esc(word)}</span><b>${esc(j.title || j.ref || 'Change')}</b>${j.prUrl ? ` <a href="${esc(j.prUrl)}" target="_blank" rel="noopener">open the pull request</a>` : ''}
      <button class="btn sm ghost ci-del" type="button" data-ci-del="${esc(j.id)}" title="Delete this review">Delete</button></div>
    ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
    <div class="ci-stats"><span>${s.reviewed} of ${s.files} files</span><span>${s.addedLines} added lines</span><span>${Math.max(1, Math.round(s.ms / 1000))} s</span>${s.proposed ? `<span>${s.kept} of ${s.proposed} model findings confirmed in the diff</span>` : ''}${s.dependenciesChecked ? `<span>${s.dependenciesChecked} dependencies checked</span>` : ''}</div>
    ${r.modelError ? `<div class="chk warn">${esc(r.modelError)}</div>` : ''}
    ${r.findings.length ? r.findings.map((f) => `<div class="ci-f ${ciSev(f.severity)}">
        <div class="ci-fh"><span class="qt-chip ${ciSev(f.severity)}">${esc(f.severity)}</span><span class="mono ci-loc">${esc(f.file)}:${f.line}</span><b>${esc(f.title)}</b>${f.removed ? '<span class="muted-note">removed code</span>' : ''}<span class="muted-note">${esc(f.category)}${f.source && f.source !== 'model' ? ' · ' + esc(f.source === 'osv' ? 'known vulnerability' : 'secret scan') : ''}</span></div>
        ${f.quote ? `<pre class="ci-q">${esc(f.quote)}</pre>` : ''}
        ${f.why ? `<p>${esc(f.why)}</p>` : ''}${f.fix ? `<p><b>Fix:</b> ${esc(f.fix)}</p>` : ''}${f.url ? `<p><a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url)}</a></p>` : ''}</div>`).join('')
      : '<div class="chk ok">Nothing risky found in the added lines.</div>'}
    ${r.skipped.length ? `<details class="ci-more"><summary>Not reviewed (${r.skipped.length})</summary>${r.skipped.map((x) => `<div><span class="mono">${esc(x.file)}</span> — ${esc(x.why)}</div>`).join('')}</details>` : ''}
    ${r.dropped.length ? `<details class="ci-more"><summary>Dropped suggestions (${r.dropped.length}) — they did not point at changed code</summary>${r.dropped.map((x) => `<div><span class="mono">${esc(x.file)}:${esc(x.line)}</span> ${esc(x.title)} — ${esc(x.why)}</div>`).join('')}</details>` : ''}
    <details class="ci-more"><summary>Comment as posted on the pull request</summary><pre class="ci-pre">${esc(j.markdown)}</pre></details>
  </div>`;
  const del = el.querySelector('[data-ci-del]');
  if (del) del.onclick = async () => { if (!confirm('Delete this review?')) return; try { await api('/api/cicd/reviews/' + j.id, { method: 'DELETE' }); CI_SEL = null; el.innerHTML = ''; await ciLoad(); } catch (e) { toast(e.message, 'bad'); } };
}

document.getElementById('ciDiffGo').onclick = async () => {
  const diff = document.getElementById('ciDiff').value;
  if (!diff.trim()) { toast('Paste a diff first.', 'bad'); return; }
  const b = document.getElementById('ciDiffGo'); b.disabled = true;
  try {
    const j = await api('/api/cicd/review', { method: 'POST', body: JSON.stringify({ diff, title: document.getElementById('ciDiffTitle').value }) });
    CI_SEL = j.id; await ciLoad(); ciOpen(j.id);
    document.getElementById('ciReview').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { toast(e.message, 'bad'); } finally { b.disabled = false; }
};

/* --------------------------------------------- tests to the repository --------------------------------------------- */
function ciPubHelp() {
  const gl = document.getElementById('ciPubProv').value === 'gitlab';
  document.querySelector('#ciPub .ci-gl').hidden = !gl;
  document.getElementById('ciPubHelp').innerHTML = gl
    ? 'A project access token with the <code>api</code> scope and the Developer role. It is stored encrypted and never written to the repository.'
    : 'A fine-grained personal access token for this repository with <b>Contents</b> and <b>Pull requests</b> set to "Read and write". It is stored encrypted and never written to the repository.';
}
function ciPubFill() {
  const p = CI.publish;
  document.getElementById('ciPubProv').value = p.provider;
  document.getElementById('ciPubRepo').value = p.repo;
  document.getElementById('ciPubFolder').value = p.folder;
  document.getElementById('ciPubBase').value = p.baseBranch;
  document.getElementById('ciPubApi').value = (p.apiUrl || '').replace(/\/api\/v4$/, '');
  document.getElementById('ciPubTok').placeholder = p.tokenSet ? `saved (${p.tokenHint}) — type to replace` : 'paste the token';
  document.getElementById('ciSendSaved').disabled = !p.configured;
  document.getElementById('ciLast').innerHTML = p.last ? `<div class="muted-note">Last sent: <a href="${esc(p.last.url)}" target="_blank" rel="noopener">${esc(p.last.title)}</a> · ${p.last.count} file(s) · ${esc(ciWhen(p.last.at))}</div>` : '';
  ciPubHelp();
}
document.getElementById('ciPubProv').onchange = ciPubHelp;
document.getElementById('ciPub').onsubmit = async (e) => {
  e.preventDefault();
  const msg = document.getElementById('ciPubMsg');
  const tok = document.getElementById('ciPubTok').value;
  try {
    CI.publish = await api('/api/cicd/publish', { method: 'PUT', body: JSON.stringify({ provider: document.getElementById('ciPubProv').value, repo: document.getElementById('ciPubRepo').value, folder: document.getElementById('ciPubFolder').value, baseBranch: document.getElementById('ciPubBase').value, apiUrl: document.getElementById('ciPubApi').value, ...(tok ? { token: tok } : {}) }) });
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
    toast(/Choose the repository|Add a token/.test(e.message) ? e.message + ' Open CI/CD to set it up.' : e.message, 'bad');
  } finally { if (btn) btn.disabled = false; }
}
document.getElementById('ciSendSaved').onclick = (e) => ciSend({ source: 'saved' }, e.currentTarget);
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-ci-send]');
  if (b) { e.preventDefault(); ciSend({ source: b.dataset.ciSend, id: b.dataset.id }, b); }
});
