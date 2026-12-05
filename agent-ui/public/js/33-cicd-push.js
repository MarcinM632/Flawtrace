/* CI/CD › Agents on every push: rules (which pushes, which agents), the webhook addresses and secret, "Run now",
   and the list of recent pushes with what each started (quick review, Full test) and the verdict sent to the commit. */
let CIP_T = null;
const CIP_CHECKS = [['review', 'quick review'], ['static', 'static'], ['whitebox', 'whitebox'], ['design', 'design'], ['api', 'API'], ['ui', 'UI']];
const cipVerdict = (e) => e.status === 'done'
  ? (e.verdict === 'fail' ? ['bad', 'problems found'] : e.verdict === 'error' ? ['warn', 'needs a look'] : ['ok', 'passed'])
  : e.status === 'running' ? ['warn', 'running'] : e.status === 'queued' ? ['muted', 'waiting'] : e.status === 'failed' ? ['bad', 'could not start'] : ['muted', e.status];

function ciPushRender() {
  const P = CI && CI.push;
  if (!P) return;
  document.getElementById('ciHookGh').value = P.hooks.github;
  document.getElementById('ciHookGl').value = P.hooks.gitlab;
  document.getElementById('ciHookSecret').value = P.secret;
  // Rules
  const box = document.getElementById('ciRules');
  box.innerHTML = P.rules.length ? P.rules.map((r) => {
    const at = r.autotests || {};
    const on = [...CIP_CHECKS.filter(([k]) => r.checks[k]).map(([, l]) => l), at.api ? 'API autotests' + (at.apiFiles && at.apiFiles.length ? ` (${at.apiFiles.length} file(s))` : '') : '', at.ui ? 'UI autotests' : ''].filter(Boolean).join(' · ');
    return `<div class="ci-tok${r.enabled ? '' : ' off'}"><span><b>${esc(r.name)}</b> <span class="muted-note">${esc(r.repo || 'any repository')} @ ${esc(r.branches || 'all branches')}${r.provider !== 'any' ? ' · ' + esc(r.provider) : ''}</span></span>
      <span class="ci-agents">${esc(on)}${r.statusTokenSet ? ' · status on commit' : ''}${r.waitFor && r.waitFor !== 'review' ? ' · pipeline waits for ' + (r.waitFor === 'all' ? 'everything' : 'autotests') : ''}${r.budgetUsd ? ' · $' + r.budgetUsd + ' max' : ''}</span>
      <span class="ci-tok-acts"><label class="ci-inline" title="Switch the rule on or off"><input type="checkbox" data-cr-on="${esc(r.id)}"${r.enabled ? ' checked' : ''}> on</label>
      <button class="btn sm ghost" type="button" data-cr-edit="${esc(r.id)}">Edit</button><button class="btn sm ghost" type="button" data-cr-del="${esc(r.id)}">Delete</button></span></div>`;
  }).join('') : '<div class="muted-note">No rules yet: pushes are not checked. Add one.</div>';
  box.querySelectorAll('[data-cr-edit]').forEach((b) => { b.onclick = () => cipEdit(P.rules.find((r) => r.id === b.dataset.crEdit)); });
  box.querySelectorAll('[data-cr-del]').forEach((b) => { b.onclick = async () => {
    if (!confirm('Delete this rule? Pushes it matched are no longer checked.')) return;
    try { CI.push = await api('/api/cicd/push/rules/' + b.dataset.crDel, { method: 'DELETE' }); ciPushRender(); } catch (e) { toast(e.message, 'bad'); }
  }; });
  box.querySelectorAll('[data-cr-on]').forEach((c) => { c.onchange = async () => {
    const r = P.rules.find((x) => x.id === c.dataset.crOn);
    try { CI.push = await api('/api/cicd/push/rules', { method: 'PUT', body: JSON.stringify({ id: r.id, enabled: c.checked }) }); ciPushRender(); } catch (e) { toast(e.message, 'bad'); c.checked = !c.checked; }
  }; });
  // Sources repositories for the rule form, rules for "Run now"
  const src = document.getElementById('crSrc'), keep = src.value;
  src.innerHTML = '<option value="">Find by address (automatic)</option>' + P.repos.map((r) => `<option value="${esc(r.name)}">${esc(r.name)}${r.ready ? '' : ' (not cloned yet)'}</option>`).join('');
  src.value = keep;
  const rr = document.getElementById('ciRunRule'), keepR = rr.value;
  rr.innerHTML = P.rules.length ? P.rules.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('') : '<option value="">add a rule first</option>';
  if (keepR) rr.value = keepR;
  document.getElementById('ciRunGo').disabled = !P.rules.length;
  cipEvents();
}

function cipEvents() {
  const P = CI.push, box = document.getElementById('ciPushes');
  box.innerHTML = P.events.length ? P.events.map((e) => {
    const [cls, word] = cipVerdict(e);
    const acts = [
      e.reviewId ? `<a href="#" data-cip-review="${esc(e.reviewId)}">quick review</a>` : '',
      e.caseId ? `<a href="#" data-cip-case="${esc(e.caseId)}">agents (Full test)</a>` : '',
    ].filter(Boolean).join(' · ');
    return `<div class="ci-push">
      <div class="ci-dh"><span class="qt-chip ${cls}">${esc(word)}</span><b class="mono">${esc(e.after.slice(0, 8))}</b><span>${esc(e.repo)} @ <b>${esc(e.branch)}</b></span>
        <span class="muted-note">${e.commits} commit(s) · ${esc(e.via)}${e.pusher ? ' · ' + esc(e.pusher) : ''} · ${esc(ciWhen(e.at))}</span>
        ${e.status !== 'running' ? `<button class="btn sm ghost ci-del" type="button" data-cip-del="${esc(e.id)}" title="Remove from the list">×</button>` : ''}</div>
      ${e.message ? `<div class="ci-push-msg">${esc(e.message)}</div>` : ''}
      <div class="ci-push-meta">${e.ruleName ? 'Rule <b>' + esc(e.ruleName) + '</b>' : ''}${acts ? ' · ' + acts : ''}${e.base ? ` · range <span class="mono">${esc(e.base.slice(0, 8))}..${esc(e.after.slice(0, 8))}</span>` : ''}${e.sourceRepo ? ' · code: ' + esc(e.sourceRepo) : ''}${e.compareUrl ? ` · <a href="${esc(e.compareUrl)}" target="_blank" rel="noopener">compare</a>` : ''}</div>
      ${cipAutotests(e)}
      ${e.summary ? `<div class="ci-push-meta">${esc(e.summary)}</div>` : ''}
      ${e.note ? `<div class="ci-push-meta warn">${esc(e.note)}</div>` : ''}
      ${(e.skipped || []).length ? `<div class="ci-push-meta warn">Not run: ${e.skipped.map((s) => esc(s.check) + ' — ' + esc(s.why)).join('; ')}</div>` : ''}
      ${e.statusNote ? `<div class="ci-push-meta muted-note">${esc(e.statusNote)}</div>` : ''}
    </div>`;
  }).join('') : '<div class="muted-note">No pushes yet. Connect a webhook or the pipeline file, or use "Run now".</div>';
  box.querySelectorAll('[data-cip-review]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); ciOpen(a.dataset.cipReview); document.getElementById('ciReview').scrollIntoView({ behavior: 'smooth', block: 'start' }); }; });
  box.querySelectorAll('[data-cip-case]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); FT.sel = a.dataset.cipCase; showTab('fulltest'); }; });
  box.querySelectorAll('[data-cip-del]').forEach((b) => { b.onclick = async () => { try { await api('/api/cicd/push/events/' + b.dataset.cipDel, { method: 'DELETE' }); await cipRefresh(); } catch (e) { toast(e.message, 'bad'); } }; });
  // Follow running pushes while the tab is open.
  clearTimeout(CIP_T);
  if (P.events.some((e) => e.status === 'running' || e.status === 'queued')) CIP_T = setTimeout(() => { if (!document.getElementById('view-cicd').hidden) cipRefresh(); }, 5000);
  const nb = document.getElementById('nb-cicd');
  if (nb && P.events.some((e) => e.status === 'running')) nb.hidden = false;
}
function cipAutotests(e) {
  const a = e.autotests;
  if (!a) return '';
  const part = (k, p) => {
    if (!p) return '';
    const cls = p.state === 'failed' ? ' bad' : p.state === 'passed' ? ' ok' : p.state === 'error' ? ' warn' : '';
    const head = p.state === 'waiting' ? (a.state === 'waiting' && a.notBefore > Date.now() ? `waits for the deploy until ${new Date(a.notBefore).toLocaleTimeString()}` : 'waiting')
      : p.state === 'running' ? (p.note || 'running') : p.text || p.state;
    const fails = (p.failures || []).map((x) => `<div class="ci-at bad">✗ ${esc(x.test)}${x.why ? ' — ' + esc(x.why) : ''}</div>`).join('');
    return `<div class="ci-at${cls}"><b>${k} autotests:</b> ${esc(head)}</div>${fails}`;
  };
  return `<div class="ci-push-meta">${part('API', a.api)}${part('UI', a.ui)}</div>`;
}
async function cipRefresh() { try { const d = await api('/api/cicd'); CI.push = d.push; CI.reviews = d.reviews; ciPushRender(); ciReviews(); } catch (_) { /* next time */ } }

/* ---- rule form ---- */
function cipFormUi() {
  const ui = document.querySelector('#crChecks [data-ck="ui"]').checked || document.getElementById('crAtUi').checked;
  document.querySelector('#ciRuleForm .cr-atapi').hidden = !document.getElementById('crAtApi').checked;
  document.querySelectorAll('#ciRuleForm .cr-ui').forEach((l) => { l.hidden = !ui; });
  const prov = document.getElementById('crProv').value;
  document.querySelector('#ciRuleForm .cr-gl').hidden = prov !== 'gitlab';
  document.getElementById('crTokHelp').innerHTML = 'Token for commit statuses: '
    + (prov === 'gitlab' ? 'a GitLab project access token with the <code>api</code> scope (Developer).' : prov === 'github' ? 'a GitHub fine-grained token with <b>Commit statuses: Read and write</b> on the repository.' : 'GitHub: a fine-grained token with <b>Commit statuses: Read and write</b>; GitLab: a project access token with <code>api</code>.')
    + ' Without it the result is only shown here (the token from section 3 is used when it is for the same repository). Stored encrypted.';
}
function cipEdit(r) {
  const f = document.getElementById('ciRuleForm');
  f.hidden = false;
  r = r || { id: '', name: '', provider: 'any', repo: '', branches: '', sourceRepo: '', checks: { review: true, whitebox: true }, family: 'core', url: '', username: '', budgetUsd: 5, failOn: 'critical', failOnProblems: true, apiUrl: '' };
  document.getElementById('crId').value = r.id;
  document.getElementById('crName').value = r.name;
  document.getElementById('crProv').value = r.provider;
  document.getElementById('crRepo').value = r.repo;
  document.getElementById('crBranches').value = r.branches;
  document.getElementById('crSrc').value = r.sourceRepo || '';
  document.querySelectorAll('#crChecks [data-ck]').forEach((c) => { c.checked = !!r.checks[c.dataset.ck]; });
  document.getElementById('crFam').value = r.family;
  document.getElementById('crBudget').value = r.budgetUsd;
  document.getElementById('crFailOn').value = r.failOn;
  document.getElementById('crUrl').value = r.url;
  document.getElementById('crUser').value = r.username;
  document.getElementById('crPass').value = ''; document.getElementById('crPass').placeholder = r.passwordSet ? 'saved — type to replace' : '';
  document.getElementById('crTok').value = ''; document.getElementById('crTok').placeholder = r.statusTokenSet ? `saved (${r.statusTokenHint}) — type to replace` : 'paste a token';
  document.getElementById('crApi').value = (r.apiUrl || '').replace(/\/api\/v4$/, '');
  document.getElementById('crFailProb').checked = r.failOnProblems !== false;
  const at = r.autotests || { api: false, apiFiles: [], ui: false, delayMin: 0 };
  const L = (CI.push && CI.push.autotests) || { api: [], ui: false, uiSpecs: 0 };
  document.getElementById('crAtApi').checked = !!at.api;
  document.getElementById('crAtUi').checked = !!at.ui;
  document.getElementById('crAtApiInfo').textContent = L.api.length ? `Python suite (${L.api.length} file(s) in autotests/tests), on the environment selected in the app` : 'no saved API tests yet (autotests/tests is empty)';
  document.getElementById('crAtUiInfo').textContent = L.ui ? `Playwright project autotests/${L.uiFolder} (${L.uiSpecs} spec file(s)), on the page address below` : `no saved UI test project yet (accept a UI Tests run into autotests/${L.uiFolder || 'ts-playwright'})`;
  document.getElementById('crAtFiles').innerHTML = L.api.length ? L.api.map((p) => `<label><input type="checkbox" value="${esc(p)}"${(at.apiFiles || []).includes(p) ? ' checked' : ''}>${esc(p.replace(/^tests\//, ''))}</label>`).join('') : '<span class="ci-at">no files saved yet</span>';
  document.getElementById('crAtDelay').value = at.delayMin || 0;
  document.getElementById('crWait').value = r.waitFor || 'review';
  document.getElementById('crMsg').textContent = '';
  cipFormUi();
  f.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  document.getElementById('crName').focus();
}
document.getElementById('ciRuleAdd').onclick = () => cipEdit(null);
document.getElementById('crCancel').onclick = () => { document.getElementById('ciRuleForm').hidden = true; };
document.getElementById('crProv').onchange = cipFormUi;
document.querySelectorAll('#crChecks [data-ck]').forEach((c) => { c.onchange = cipFormUi; });
document.getElementById('crAtApi').onchange = cipFormUi;
document.getElementById('crAtUi').onchange = cipFormUi;
document.getElementById('ciRuleForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const checks = {};
  document.querySelectorAll('#crChecks [data-ck]').forEach((c) => { checks[c.dataset.ck] = c.checked; });
  const pass = document.getElementById('crPass').value, tok = document.getElementById('crTok').value;
  const b = {
    id: document.getElementById('crId').value || undefined, name: document.getElementById('crName').value, provider: document.getElementById('crProv').value,
    repo: document.getElementById('crRepo').value, branches: document.getElementById('crBranches').value, sourceRepo: document.getElementById('crSrc').value, checks,
    family: document.getElementById('crFam').value, budgetUsd: document.getElementById('crBudget').value, failOn: document.getElementById('crFailOn').value,
    url: document.getElementById('crUrl').value, username: document.getElementById('crUser').value, apiUrl: document.getElementById('crApi').value,
    failOnProblems: document.getElementById('crFailProb').checked, waitFor: document.getElementById('crWait').value,
    autotests: { api: document.getElementById('crAtApi').checked, ui: document.getElementById('crAtUi').checked, delayMin: document.getElementById('crAtDelay').value, apiFiles: [...document.querySelectorAll('#crAtFiles input:checked')].map((c) => c.value) },
    ...(pass ? { password: pass } : {}), ...(tok ? { statusToken: tok } : {}),
  };
  const msg = document.getElementById('crMsg');
  try {
    CI.push = await api('/api/cicd/push/rules', { method: 'PUT', body: JSON.stringify(b) });
    document.getElementById('ciRuleForm').hidden = true;
    ciPushRender(); toast('Rule saved');
  } catch (e) { msg.className = 'ci-msg bad'; msg.textContent = e.message; }
};

/* ---- webhook ---- */
document.getElementById('ciHookShow').onclick = (e) => { const i = document.getElementById('ciHookSecret'); i.type = i.type === 'password' ? 'text' : 'password'; e.currentTarget.textContent = i.type === 'password' ? 'Show' : 'Hide'; };
document.getElementById('ciHookNew').onclick = async () => {
  if (!confirm('Make a new secret? Webhooks with the old one stop working until you paste the new one into GitHub/GitLab.')) return;
  try { CI.push = await api('/api/cicd/push/secret', { method: 'POST' }); ciPushRender(); toast('New secret made: update the webhooks'); } catch (e) { toast(e.message, 'bad'); }
};
document.querySelectorAll('#ciPushSec [data-copy-from]').forEach((b) => { b.onclick = (e) => copyText(document.getElementById(b.dataset.copyFrom).value, e.currentTarget); });

/* ---- run now ---- */
document.getElementById('ciRunGo').onclick = async (ev) => {
  const btn = ev.currentTarget, ruleId = document.getElementById('ciRunRule').value;
  if (!ruleId) return;
  if (!confirm('Run this rule now on the newest commit of the branch? The agents and autotests it selects start (and the agents cost) as on a real push.')) return;
  btn.disabled = true;
  try {
    const e = await api('/api/cicd/push/run', { method: 'POST', body: JSON.stringify({ ruleId, branch: document.getElementById('ciRunBranch').value }) });
    toast(`Started on ${e.after.slice(0, 8)} (${e.branch})`);
    await cipRefresh();
  } catch (e) { toast(e.message, 'bad'); } finally { btn.disabled = false; }
};
