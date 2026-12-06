/* CI/CD tab, shared part: loading, change reviews (list, detail, a diff by hand), CI tokens, the webhook secret and
   "Send generated tests to a repository". The repositories, the setup wizard and the pushes are in 33-cicd-push.js. */
let CI = null, CI_SEL = null, CI_T = null;
const ciSev = (s) => s === 'critical' ? 'bad' : s === 'major' ? 'warn' : 'muted';
const ciVerdict = (v) => v === 'fail' ? ['bad', 'blocks merge'] : v === 'warn' ? ['warn', 'check'] : v === 'pass' ? ['ok', 'clean'] : ['muted', ''];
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
    <div class="ci-stats"><span>${s.reviewed} of ${s.files} files</span><span>${s.addedLines} added lines</span><span>${Math.max(1, Math.round(s.ms / 1000))} s</span>${s.proposed ? `<span>${s.kept} of ${s.proposed} findings confirmed in the diff</span>` : ''}${s.dependenciesChecked ? `<span>${s.dependenciesChecked} dependencies checked</span>` : ''}</div>
    ${r.modelError ? `<div class="chk warn">${esc(r.modelError)}</div>` : ''}
    ${r.findings.length ? r.findings.map((f) => `<div class="ci-f ${ciSev(f.severity)}">
        <div class="ci-fh"><span class="qt-chip ${ciSev(f.severity)}">${esc(f.severity)}</span><span class="mono ci-loc">${esc(f.file)}:${f.line}</span><b>${esc(f.title)}</b>${f.removed ? '<span class="cx-dim">removed code</span>' : ''}<span class="cx-dim">${esc(f.category)}${f.source && f.source !== 'model' ? ' · ' + esc(f.source === 'osv' ? 'known vulnerability' : 'secret scan') : ''}</span></div>
        ${f.quote ? `<pre class="ci-q">${esc(f.quote)}</pre>` : ''}
        ${f.why ? `<p>${esc(f.why)}</p>` : ''}${f.fix ? `<p><b>Fix:</b> ${esc(f.fix)}</p>` : ''}${f.url ? `<p><a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url)}</a></p>` : ''}</div>`).join('')
      : '<div class="chk ok">Nothing risky found in the added lines.</div>'}
    ${r.skipped.length ? `<details class="ci-more"><summary>Not reviewed (${r.skipped.length})</summary>${r.skipped.map((x) => `<div><span class="mono">${esc(x.file)}</span> — ${esc(x.why)}</div>`).join('')}</details>` : ''}
    ${r.dropped.length ? `<details class="ci-more"><summary>Dropped suggestions (${r.dropped.length}): they did not point at changed code</summary>${r.dropped.map((x) => `<div><span class="mono">${esc(x.file)}:${esc(x.line)}</span> ${esc(x.title)} — ${esc(x.why)}</div>`).join('')}</details>` : ''}
    <details class="ci-more"><summary>The comment as posted on the pull request</summary><pre class="ci-pre">${esc(j.markdown)}</pre></details>
  </div>`;
  const del = el.querySelector('[data-ci-del]');
  if (del) del.onclick = async () => { if (!confirm('Delete this review?')) return; try { await api('/api/cicd/reviews/' + j.id, { method: 'DELETE' }); CI_SEL = null; el.innerHTML = ''; await ciLoad(); } catch (e) { toast(e.message, 'bad'); } };
}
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
    toast(/Choose the repository|Add a token/.test(e.message) ? e.message + ' Set it up in CI/CD › Settings.' : e.message, 'bad');
  } finally { if (btn) btn.disabled = false; }
}
document.getElementById('ciSendSaved').onclick = (e) => ciSend({ source: 'saved' }, e.currentTarget);
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-ci-send]');
  if (b) { e.preventDefault(); ciSend({ source: b.dataset.ciSend, id: b.dataset.id }, b); }
});
