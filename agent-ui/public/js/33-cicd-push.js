/* CI/CD › Repositories: one card per checked repository (a push rule), the three-step setup wizard
   (repository → what to check → connect) and the Activity list of pushes with their results. */
let CIP_T = null;
const CX_AGENTS = [['whitebox', 'Whitebox'], ['static', 'Static review'], ['analysis', 'Test analysis'], ['design', 'Test design'], ['api', 'API tests'], ['ui', 'UI tests']];
const cxKey = (s) => {
  let v = String(s || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const ssh = /^(?:ssh:\/\/)?git@[^:/]+[:/](.+)$/.exec(v);
  if (ssh) v = ssh[1]; else if (/^[a-z]+:\/\//i.test(v)) { try { v = new URL(v).pathname.replace(/^\/+/, '').replace(/\/-\/.*$/, ''); } catch (_) { return ''; } }
  return /^[\w.-]+(\/[\w.-]+)+$/.test(v) ? v.replace(/\.git$/, '').toLowerCase() : '';
};
const cxVerdict = (e) => e.status === 'done'
  ? (e.verdict === 'fail' ? ['bad', 'failed'] : e.verdict === 'error' ? ['warn', 'needs a look'] : e.warn ? ['warn', 'passed with a warning'] : ['ok', 'passed'])
  : e.status === 'running' ? ['warn', 'checking'] : e.status === 'queued' ? ['muted', 'waiting'] : e.status === 'failed' ? ['bad', 'could not start'] : ['muted', e.status];
const cxWhat = (r) => {
  const at = r.autotests || {};
  return [r.checks.review ? 'Change review' : '', r.apiChanges === 'fail' ? 'API changes' : '', ...CX_AGENTS.filter(([k]) => r.checks[k]).map(([, l]) => l), at.api ? 'API autotests' : '', at.ui ? 'UI autotests' : '', at.perf ? 'Performance' : '', ...cxAiNames(r)].filter(Boolean);
};
const CX_AI_KIND = { mcp: 'MCP server', ai: 'AI assistant', 'mcp-prompts': 'MCP prompts' };
const cxAiNames = (r) => (r.aiTests || []).map((t) => `${CX_AI_KIND[t.kind] || t.kind}: ${(CX_AI.find((x) => x.kind === t.kind && x.target === t.target) || {}).label || t.target}`);
/** What can be tested in the pipeline: MCP servers by address, saved AI assistant and MCP prompt tests. */
let CX_AI = [];
async function cxAiLoad() {
  const get = (u) => api(u).then((r) => r.items || []).catch(() => []);
  const [mcp, ai, mp] = await Promise.all([get('/api/mcptest'), get('/api/aitest'), get('/api/mcpprompt')]);
  const seen = new Set(), out = [];
  const add = (x) => { const k = x.kind + ' ' + x.target; if (!seen.has(k)) { seen.add(k); out.push(x); } };
  mcp.filter((j) => /^https?:\/\//i.test(j.target || '')).forEach((j) => add({ kind: 'mcp', target: j.target, label: j.server && j.server.name ? `${j.server.name} (${j.target})` : j.target }));
  ai.filter((j) => j.status === 'done').forEach((j) => add({ kind: 'ai', target: j.id, label: j.url }));
  mp.filter((j) => j.status === 'done').forEach((j) => add({ kind: 'mcp-prompts', target: j.id, label: j.server ? `${j.server.name} (${j.target})` : j.target }));
  CX_AI = out;
  return out;
}
function cxAiRender(r) {
  const chosen = r.aiTests || [];
  const list = [...CX_AI];
  for (const t of chosen) if (!list.some((x) => x.kind === t.kind && x.target === t.target)) list.push({ kind: t.kind, target: t.target, label: t.target + ' (no longer saved)' });
  $w('cxAi').innerHTML = list.map((x, i) => {
    const c = chosen.find((t) => t.kind === x.kind && t.target === x.target);
    const tok = x.kind !== 'ai' ? `<input class="cx-ai-tok" data-ai-tok="${i}" type="password" autocomplete="new-password" placeholder="${c && c.tokenSet ? 'access token saved, type to replace' : 'access token, if the server needs one'}"${c ? '' : ' hidden'}>` : '';
    return `<label class="cx-opt"><input type="checkbox" data-ai="${i}"${c ? ' checked' : ''}><span><b>${esc(CX_AI_KIND[x.kind])}</b><small class="mono">${esc(x.label)}</small>${tok}</span></label>`;
  }).join('');
  $w('cxAi').querySelectorAll('[data-ai]').forEach((cb) => { cb.onchange = () => { const t = $w('cxAi').querySelector(`[data-ai-tok="${cb.dataset.ai}"]`); if (t) t.hidden = !cb.checked; }; });
  $w('cxAi').querySelectorAll('.cx-ai-tok').forEach((t) => { t.onclick = (e) => e.preventDefault(); });
  $w('cxAi').dataset.list = JSON.stringify(list.map(({ kind, target }) => ({ kind, target })));
  $w('cxAiInfo').textContent = list.length ? 'They run from the pipeline file of step 3 and fail it on a critical finding. MCP tokens stay in Flawtrace, not in the repository.'
    : 'Nothing to choose yet. Run a test in AI Testing, MCP Testing or MCP Prompts first; it appears here.';
}
function cxAiBody() {
  const list = JSON.parse($w('cxAi').dataset.list || '[]');
  return [...$w('cxAi').querySelectorAll('[data-ai]:checked')].map((cb) => {
    const x = list[Number(cb.dataset.ai)], t = $w('cxAi').querySelector(`[data-ai-tok="${cb.dataset.ai}"]`);
    return { kind: x.kind, target: x.target, ...(t && t.value.trim() ? { token: t.value.trim() } : {}) };
  });
}
const cxHost = (r) => (r.apiUrl ? r.apiUrl.replace(/\/api\/v4$/, '') : 'https://gitlab.com');

/* =============================================== repositories =============================================== */
function ciPushRender() {
  const P = CI && CI.push;
  if (!P) return;
  document.getElementById('ciHookSecret').value = P.secret;
  document.getElementById('cxRepoList').innerHTML = P.repos.map((r) => `<option value="${esc(cxKey(r.url) || r.name)}">`).join('');
  const box = document.getElementById('cxRepos');
  if (!P.rules.length) {
    box.innerHTML = `<div class="cx-empty"><b class="tip-anchor">No repositories</b><span class="help">Every push to an added repository gets a change review, the agents you pick, your saved autotests and a performance test.</span></div>`;
  } else {
    box.innerHTML = P.rules.map((r) => {
      const evs = P.events.filter((e) => e.ruleId === r.id);
      const last = evs[0];
      const connected = evs.some((e) => e.via === 'webhook' || e.via === 'pipeline');
      const [cls, word] = last ? cxVerdict(last) : ['', ''];
      const lastTxt = last ? `<span class="qt-chip ${cls}">${esc(word)}</span> last push <span class="mono">${esc(last.after.slice(0, 8))}</span> on ${esc(last.branch)} · ${esc(ciAgo(last.at))}` : '';
      return `<div class="cx-repo${r.enabled ? '' : ' off'}">
        <div class="cx-repo-main">
          <div class="cx-repo-t"><b>${esc(r.repo || r.name)}</b><span class="cx-tag">${r.provider === 'gitlab' ? 'GitLab' : r.provider === 'github' ? 'GitHub' : 'GitHub/GitLab'}</span><span class="cx-tag">${esc(r.branches || 'all branches')}</span>${r.enabled ? '' : '<span class="cx-tag warn">paused</span>'}</div>
          <div class="cx-repo-what">On every push: ${esc(cxWhat(r).join(' · ') || 'nothing')}</div>
          <div class="cx-repo-last">${lastTxt || ''}${!connected ? `${lastTxt ? ' · ' : ''}<span class="cx-warn-t">Not connected yet: no push has arrived from ${r.provider === 'gitlab' ? 'GitLab' : 'GitHub'}.</span> <a href="#" data-cx-connect="${esc(r.id)}">Connect it</a>` : ''}</div>
        </div>
        <div class="cx-repo-acts">
          <button class="btn sm" type="button" data-cx-run="${esc(r.id)}">Run now</button>
          <button class="btn sm" type="button" data-cx-edit="${esc(r.id)}">Edit</button>
          <button class="btn sm" type="button" data-cx-connect="${esc(r.id)}">Connect</button>
          <button class="btn sm" type="button" data-cx-pause="${esc(r.id)}">${r.enabled ? 'Pause' : 'Resume'}</button>
          <button class="btn sm danger" type="button" data-cx-del="${esc(r.id)}">Remove</button>
        </div></div>`;
    }).join('');
  }
  const rule = (id) => P.rules.find((r) => r.id === id);
  box.querySelectorAll('[data-cx-edit]').forEach((b) => { b.onclick = () => cxOpen(rule(b.dataset.cxEdit), 1); });
  box.querySelectorAll('[data-cx-connect]').forEach((b) => { b.onclick = (ev) => { ev.preventDefault(); cxOpen(rule(b.dataset.cxConnect), 3); }; });
  box.querySelectorAll('[data-cx-run]').forEach((b) => { b.onclick = () => cxRunNow(b.dataset.cxRun, '', b); });
  box.querySelectorAll('[data-cx-pause]').forEach((b) => { b.onclick = async () => {
    const r = rule(b.dataset.cxPause);
    try { CI.push = await api('/api/cicd/push/rules', { method: 'PUT', body: JSON.stringify({ id: r.id, enabled: !r.enabled }) }); ciPushRender(); } catch (e) { toast(e.message, 'bad'); }
  }; });
  box.querySelectorAll('[data-cx-del]').forEach((b) => { b.onclick = async () => {
    if (!confirm('Stop checking this repository? Its pushes are no longer checked. Remove the webhook or the pipeline file in the repository too.')) return;
    try { CI.push = await api('/api/cicd/push/rules/' + b.dataset.cxDel, { method: 'DELETE' }); ciPushRender(); } catch (e) { toast(e.message, 'bad'); }
  }; });
  cxPushes();
}

async function cxRunNow(ruleId, branch, btn) {
  const r = CI.push.rules.find((x) => x.id === ruleId) || { checks: {} };
  const paid = CX_AGENTS.some(([k]) => r.checks[k]);
  if (!confirm(`Run now on the newest commit of ${branch ? 'branch "' + branch + '"' : 'the default branch'}:\n\n${cxWhat(r).join(', ')}\n\n`
    + (paid ? `The agents use the AI budget (at most ${r.budgetUsd ? '$' + r.budgetUsd : 'no limit'}).` : 'No agent runs, so there is no AI cost beyond the change review.'))) return;
  if (btn) btn.disabled = true;
  try {
    const e = await api('/api/cicd/push/run', { method: 'POST', body: JSON.stringify({ ruleId, branch }) });
    toast(`Checking ${e.after.slice(0, 8)} on ${e.branch}`);
    await cipRefresh(); cxActivity('pushes');
    document.getElementById('ciPushes').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { toast(e.message, 'bad'); } finally { if (btn) btn.disabled = false; }
}

/* =============================================== activity =============================================== */
function cxActivity(which) {
  document.querySelectorAll('#cxAct button').forEach((b) => b.classList.toggle('on', b.dataset.v === which));
  document.getElementById('cxActPushes').hidden = which !== 'pushes';
  document.getElementById('cxActReviews').hidden = which !== 'reviews';
  if (which === 'reviews' && !CI_SEL && (CI.reviews || []).length) ciOpen(CI.reviews[0].id);
}
document.querySelectorAll('#cxAct button').forEach((b) => { b.onclick = () => cxActivity(b.dataset.v); });

const CX_KIND = { environment: 'ENVIRONMENT', auth: 'LOGIN', contract: 'CONTRACT', 'test-code': 'TEST CODE', assertion: 'VALUE' };
function cxAutotests(e) {
  const a = e.autotests;
  if (!a) return [];
  return [['API', a.api], ['UI', a.ui]].filter(([, p]) => p).map(([k, p]) => {
    const head = p.state === 'waiting' ? (a.notBefore > Date.now() ? `starts at ${new Date(a.notBefore).toLocaleTimeString()} (after the deploy)` : 'waiting')
      : p.state === 'running' ? (p.note || 'running') : p.state === 'passed' || p.state === 'failed' ? `${p.passed} passed, ${p.failed} failed` : p.state === 'skipped' ? 'not needed: the change does not affect them' : p.text || p.state;
    const cls = p.state === 'failed' ? 'bad' : p.state === 'passed' || p.state === 'skipped' ? 'ok' : p.state === 'error' ? 'warn' : '';
    return `<span class="cx-res ${cls}"><b>${k} autotests</b> ${esc(head)}</span>${(p.failures || []).map((x) => `<div class="cx-fail${x.quarantined ? ' cx-dim' : ''}">${x.quarantined ? '○' : '✗'} ${esc(x.test)}${x.kind && CX_KIND[x.kind] ? ` <span class="tg">${CX_KIND[x.kind]}</span>` : ''}${x.quarantined ? ' <span class="tg">QUARANTINED</span>' : ''}${x.why ? ' — ' + esc(x.why) : ''}</div>`).join('')}${p.state === 'error' && p.text ? `<div class="cx-fail warn">${esc(p.text)}</div>` : ''}${p.impact ? `<div class="ci-push-meta">${esc(p.impact)}</div>` : ''}`;
  });
}
/** The performance test of a push, against the reference of its rule. */
function cxPerf(e) {
  const a = e.autotests, p = a && a.perf;
  if (!p) return '';
  const said = String(p.text || '').replace(/^Performance: /, ''), wait = p.state === 'waiting' ? (a.notBefore > Date.now() ? `starts at ${new Date(a.notBefore).toLocaleTimeString()} (after the deploy)` : 'waiting') : p.state === 'running' ? p.note || 'running' : '';
  const cls = p.state === 'failed' ? 'bad' : p.state === 'warn' || p.state === 'error' ? 'warn' : p.state === 'passed' ? 'ok' : '';
  const acts = [p.runId ? `<a href="#" data-cip-perf="${esc(p.runId)}">open the result</a>` : '', p.accepted ? '<span class="cx-dim">now the reference</span>' : p.canAccept ? `<button class="btn sm" type="button" data-cip-ref="${esc(e.id)}" title="From now on pushes are compared with this result">Use as reference</button>` : ''].filter(Boolean).join(' ');
  return `<span class="cx-res ${cls}"><b>Performance</b> ${esc(wait || said)} ${acts}</span>`;
}
/** What the pushed specification files change for the callers of the API. */
function cxContract(c) {
  return c.files.map((f) => (f.note && !f.breaking && !f.other ? `<div class="tl-ct"><b>${esc(f.file)}</b>: ${esc(f.note)}</div>` : contractHtml(f, f.file) + (f.note ? `<div class="tl-ct cx-dim">${esc(f.note)}</div>` : ''))).join('');
}
/** What the push reaches, from the service map: changed services (with endpoints and screens) and those that depend on them. */
function cxImpact(e) {
  const im = e.impact;
  if (!im || !(im.services || []).length) return '';
  const what = (s) => [s.endpoints.length ? s.endpoints.length + ' endpoint' + (s.endpoints.length > 1 ? 's' : '') : '', s.screens.length ? s.screens.length + ' screen' + (s.screens.length > 1 ? 's' : '') : ''].filter(Boolean).join(', ');
  const tip = (s) => [...s.endpoints, ...s.screens].join('\n');
  const ch = im.services.map((s) => `<b title="${esc(tip(s))}">${esc(s.name)}</b>${what(s) ? ` <span class="cx-dim">(${esc(what(s))})</span>` : ''}${s.whole ? ' <span class="cx-dim">whole service</span>' : ''}`).join(', ');
  const dep = (im.dependents || []).map((d) => `<span title="${esc('calls ' + d.through + ' via ' + d.via)}">${esc(d.name)}${d.depth > 1 ? ' <span class="cx-dim">(indirectly)</span>' : ''}</span>`).join(', ');
  return `<div class="ci-push-meta cx-impact"><b>Reaches</b> ${ch}${dep ? ` → depends on it: ${dep}` : ' · no other service depends on it'}${im.unmapped ? ` <span class="cx-dim">· ${im.unmapped} file(s) outside every service</span>` : ''}</div>`;
}
function cxPushes() {
  const P = CI.push, box = document.getElementById('ciPushes');
  box.innerHTML = P.events.length ? P.events.map((e) => {
    const [cls, word] = cxVerdict(e);
    const res = [
      e.reviewId ? `<span class="cx-res"><b>Change review</b> <a href="#" data-cip-review="${esc(e.reviewId)}">open</a></span>` : '',
      e.caseId ? `<span class="cx-res"><b>Agents</b> <a href="#" data-cip-case="${esc(e.caseId)}">open the Full test</a></span>` : '',
      ...cxAutotests(e),
      cxPerf(e),
      e.contract ? cxContract(e.contract) : '',
    ].filter(Boolean).join('');
    return `<div class="ci-push">
      <div class="ci-dh"><span class="qt-chip ${cls}">${esc(word)}</span><b>${esc(e.repo)}</b><span>on <b>${esc(e.branch)}</b></span><span class="mono cx-dim">${esc(e.after.slice(0, 8))}</span>
        <span class="cx-dim">${e.pusher ? esc(e.pusher) + ' · ' : ''}${esc(ciAgo(e.at))}${e.compareUrl ? ` · <a href="${esc(e.compareUrl)}" target="_blank" rel="noopener">changes</a>` : ''}</span>
        ${e.status !== 'running' ? `<button class="btn sm ci-del" type="button" data-cip-del="${esc(e.id)}" title="Remove from the list">×</button>` : ''}</div>
      ${e.message ? `<div class="ci-push-msg">${esc(e.message)}</div>` : ''}
      ${cxImpact(e)}
      ${res ? `<div class="cx-results">${res}</div>` : ''}
      ${e.note ? `<div class="ci-push-meta warn">${esc(e.note)}</div>` : ''}
      ${(e.skipped || []).length ? `<div class="ci-push-meta warn">Not run: ${e.skipped.map((s) => esc(s.check) + ' (' + esc(s.why) + ')').join('; ')}</div>` : ''}
      ${e.statusNote ? `<div class="ci-push-meta">${esc(e.statusNote)}</div>` : ''}
      ${e.notifyNote ? `<div class="ci-push-meta warn">${esc(e.notifyNote)}</div>` : ''}
    </div>`;
  }).join('') : '<div class="cx-empty-s">No pushes yet.</div>';
  box.querySelectorAll('[data-cip-review]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); ciShowReview(a.dataset.cipReview); }; });
  box.querySelectorAll('[data-cip-case]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); FT.sel = a.dataset.cipCase; showTab('fulltest'); }; });
  box.querySelectorAll('[data-cip-perf]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); PF.sel = a.dataset.cipPerf; showTab('performance'); loadPerformance().then(() => $w('pfOut').scrollIntoView({ block: 'center' })); }; });
  box.querySelectorAll('[data-cip-ref]').forEach((b) => { b.onclick = async () => {
    if (!confirm('Compare later pushes with this result?\n\nDo this when the change in speed is meant. The earlier reference is replaced.')) return;
    try { CI.push = await api('/api/cicd/push/reference', { method: 'POST', body: JSON.stringify({ eventId: b.dataset.cipRef }) }); ciPushRender(); } catch (e) { toast(e.message, 'bad'); }
  }; });
  box.querySelectorAll('[data-cip-del]').forEach((b) => { b.onclick = async () => { try { await api('/api/cicd/push/events/' + b.dataset.cipDel, { method: 'DELETE' }); await cipRefresh(); } catch (e) { toast(e.message, 'bad'); } }; });
  clearTimeout(CIP_T);
  if (P.events.some((e) => e.status === 'running' || e.status === 'queued')) CIP_T = setTimeout(() => { if (!document.getElementById('view-cicd').hidden) cipRefresh(); }, 5000);
  const nb = document.getElementById('nb-cicd');
  if (nb && P.events.some((e) => e.status === 'running')) nb.hidden = false;
}
async function cipRefresh() { try { const d = await api('/api/cicd'); CI.push = d.push; CI.reviews = d.reviews; ciPushRender(); ciReviews(); } catch (_) { /* next time */ } }

/* =============================================== wizard =============================================== */
const CX_LOGINS = loginForm('cx');
const W = { id: '', step: 1, prov: 'github', how: 'webhook' };
/** @type {(id: string) => any} */
const $w = (id) => document.getElementById(id);
const cxSeg = (box, v) => box.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));

function cxOpen(r, step = 1) {
  const L = (CI.push && CI.push.autotests) || { api: [], ui: false, uiSpecs: 0, uiFolder: 'ts-playwright' };
  r = r || { id: '', name: '', provider: 'github', repo: '', branches: '', sourceRepo: '', checks: { review: true, whitebox: true }, family: 'core', url: '', username: '', budgetUsd: 5, failOn: 'critical', failOnProblems: true, apiUrl: '', autotests: {}, waitFor: 'review' };
  W.id = r.id; W.prov = r.provider === 'gitlab' ? 'gitlab' : 'github';
  // The pipeline file is the default: one file, one secret, and the AI tests run only there. A repository already
  // connected by webhook (and never by the pipeline) stays on the webhook.
  const via = (CI.push.events || []).filter((e) => e.ruleId === r.id).map((e) => e.via);
  W.how = via.includes('webhook') && !via.includes('pipeline') ? 'webhook' : 'pipeline';
  $w('cxAi').innerHTML = ''; $w('cxAiInfo').textContent = 'Loading…';
  cxAiLoad().then(() => { if (W.id === r.id) cxAiRender(r); });
  $w('cxWizTitle').textContent = r.id ? `Edit ${r.repo || r.name}` : 'Add a repository';
  cxSeg($w('cxProv'), W.prov);
  $w('cxRepo').value = r.repo;
  const some = !!r.branches;
  document.querySelector(`input[name="cxBr"][value="${some ? 'some' : 'all'}"]`).checked = true;
  $w('cxBranches').value = r.branches;
  $w('cxApi').value = (r.apiUrl || '').replace(/\/api\/v4$/, '');
  $w('cxReview').checked = !!r.checks.review;
  $w('cxFailOn').value = r.failOn || 'critical'; $w('cxApiChanges').value = r.apiChanges || 'report';
  document.querySelectorAll('#cxWiz [data-ck]').forEach((c) => { c.checked = !!r.checks[c.dataset.ck]; });
  $w('cxBudget').value = r.budgetUsd; $w('cxDaily').value = r.daily || '';
  const at = r.autotests || {};
  $w('cxAtApi').checked = !!at.api; $w('cxAtUi').checked = !!at.ui; $w('cxAtImpact').checked = !!at.impact;
  $w('cxNotify').value = ''; $w('cxNotify').placeholder = r.notifySet ? `saved (${r.notifyHint}), type to replace` : 'incoming webhook address (https://...)';
  $w('cxNotifyOn').value = r.notifyOn || 'problems'; $w('cxNotifyMsg').textContent = '';
  $w('cxAtApiInfo').textContent = L.api.length ? `${L.api.length} saved test file(s), run on the environment selected in Flawtrace.` : 'None saved yet. Accept tests in Autotests first.';
  $w('cxAtUiInfo').textContent = L.ui ? `${L.uiSpecs} saved Playwright file(s), run on the deployed page.` : 'None saved yet. Accept a UI Tests run first.';
  $w('cxAtFiles').innerHTML = L.api.map((p) => `<label class="cx-radio"><input type="checkbox" value="${esc(p)}"${(at.apiFiles || []).includes(p) ? ' checked' : ''}> <span class="mono">${esc(p.replace(/^tests\//, ''))}</span></label>`).join('');
  $w('cxAtFilesBox').hidden = !L.api.length;
  // The one that is set stays in the list, also when its test was deleted on the Performance page.
  const perf = at.perf, tests = CI.push.performance, when = (x) => `${x.label}, up to ${x.users} user${x.users > 1 ? 's' : ''}, ${fmt(x.at)}`;
  $w('cxPerfBox').hidden = !tests;
  $w('cxPerf').innerHTML = '<option value="">None</option>' + (perf ? `<option value="set" selected>${esc(when(perf))} (current)</option>` : '') + (tests || []).map((x) => `<option value="${esc(x.id)}"${x.problem ? ' disabled' : ''}>${esc(when(x))}${x.problem ? ` (not possible: ${esc(x.problem)})` : ''}</option>`).join('');
  $w('cxPerfSlow').value = (perf && perf.onSlow) || 'warn'; $w('cxPerfAcc').value = '';
  W.perf = perf || null;
  $w('cxUrl').value = r.url; CX_LOGINS.set(r);
  $w('cxDelay').value = at.delayMin || 0;
  $w('cxName').value = r.name && r.name !== r.repo ? r.name : '';
  $w('cxSrc').innerHTML = '<option value="">Found by the address (automatic)</option>' + CI.push.repos.map((x) => `<option value="${esc(x.name)}">${esc(x.name)}${x.ready ? '' : ' (not cloned yet)'}</option>`).join('');
  $w('cxSrc').value = r.sourceRepo || '';
  // One product: nothing to choose. The agents are named after the Jira projects of Sources (loaded in 03-runs.js).
  const fam = agents.filter((a) => ['core', 'svc', 'mcp'].includes(a.key) && (!a.spare || a.key === r.family));
  $w('cxFam').innerHTML = fam.map((a) => `<option value="${esc(a.key)}">${esc(a.label)}</option>`).join('');
  $w('cxFam').value = r.family || 'core'; $w('cxFamBox').hidden = fam.length < 2;
  $w('cxFailProb').checked = r.failOnProblems !== false;
  $w('cxWait').value = r.waitFor || 'review';
  $w('cxTok').value = ''; $w('cxTok').placeholder = r.statusTokenSet ? `saved (${r.statusTokenHint}), type to replace` : 'paste a token';
  $w('cxTokMsg').textContent = ''; $w('cxMsg1').textContent = ''; $w('cxMsg2').textContent = '';
  $w('cxRunBranch').value = '';
  $w('cxWiz').hidden = false; $w('cxHome').hidden = true;
  cxStep(r.id ? step : 1);
  $w('cxWiz').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function cxClose() { $w('cxWiz').hidden = true; $w('cxHome').hidden = false; }

function cxStep(n) {
  W.step = n;
  document.querySelectorAll('#cxWiz .cx-page').forEach((p) => { p.hidden = Number(p.dataset.p) !== n; });
  document.querySelectorAll('#cxSteps li').forEach((li) => { const s = Number(li.dataset.s); li.classList.toggle('on', s === n); li.classList.toggle('done', s < n); });
  cxForm();
  if (n === 3) cxConnect();
  // The button that leads on is at the bottom of a step: the next one is read from its top.
  if (!$w('cxWiz').hidden && $w('cxWiz').getBoundingClientRect().top < 0) $w('cxWiz').scrollIntoView({ block: 'start' });
}
function cxForm() {
  const some = document.querySelector('input[name="cxBr"]:checked').value === 'some';
  $w('cxBranches').hidden = !some; $w('cxBrHint').hidden = !some;
  document.querySelector('#cxWiz .cx-gl').hidden = W.prov !== 'gitlab';
  $w('cxFailRow').hidden = !$w('cxReview').checked;
  const agents = [...document.querySelectorAll('#cxWiz [data-ck]')].filter((c) => c.checked).map((c) => c.dataset.ck);
  $w('cxBudgetRow').hidden = !agents.length;
  // Whether the agents can read the code: the repository must be connected in Sources.
  const hint = $w('cxCodeHint');
  if (agents.includes('whitebox') || agents.includes('static')) {
    const key = cxKey($w('cxRepo').value);
    const src = $w('cxSrc').value ? CI.push.repos.find((x) => x.name === $w('cxSrc').value) : CI.push.repos.find((x) => cxKey(x.url) === key);
    hint.hidden = false;
    hint.className = 'cx-hint' + (src && src.ready ? '' : ' warn');
    hint.innerHTML = src ? (src.ready ? `Whitebox and Static read the code from <b>${esc(src.name)}</b> in Sources.` : `<b>${esc(src.name)}</b> is still being cloned in Sources.`)
      : 'This repository is not connected in Sources, so Whitebox and Static cannot read its code. <a href="#" id="cxToSources">Connect it in Sources</a>.';
    const ln = document.getElementById('cxToSources'); if (ln) ln.onclick = (e) => { e.preventDefault(); showTab('sources'); };
  } else hint.hidden = true;
  const pv = $w('cxPerf').value, tests = CI.push.performance || [], pt = pv === 'set' ? W.perf : tests.find((x) => x.id === pv);
  $w('cxPerfSlowRow').hidden = !pt; $w('cxPerfAccRow').hidden = !(pt && pt.signsIn);
  $w('cxPerfAcc').placeholder = pv === 'set' && pt && pt.accountsSet ? 'saved, type to replace' : 'anna@example.com password';
  $w('cxPerfInfo').innerHTML = !pt ? (tests.length ? '' : 'Nothing to choose yet. Run a test in <a href="#performance" data-tab-link="performance">Performance</a> first; it appears here.')
    : `Takes about ${Math.max(1, Math.ceil(pt.seconds / 60))} min, twice that when it looks slower: only a slowdown seen in both runs counts. Others who use the environment will notice the load.${pt.signsIn ? ' Accounts are kept in Flawtrace with this repository.' : ''}`;
  const ui = agents.includes('ui') || $w('cxAtUi').checked, auto = !!pt || $w('cxAtApi').checked || $w('cxAtUi').checked;
  $w('cxEnv').hidden = !(ui || auto);
  $w('cxUrlRow').hidden = !ui; $w('cxLoginRow').hidden = !ui;
  const n = document.querySelectorAll('#cxAtFiles input:checked').length;
  $w('cxAtFilesN').textContent = n ? `(${n} chosen)` : '(all of them now)';
  $w('cxAtImpactRow').hidden = !$w('cxAtApi').checked;
}
document.querySelectorAll('#cxWiz input, #cxWiz select').forEach((el) => { el.addEventListener('change', cxForm); });
$w('cxRepo').addEventListener('input', cxForm);
$w('cxProv').querySelectorAll('button').forEach((b) => { b.onclick = () => { W.prov = b.dataset.v; cxSeg($w('cxProv'), W.prov); cxForm(); }; });
document.querySelectorAll('#cxWiz [data-go]').forEach((b) => { b.onclick = () => {
  const to = Number(b.dataset.go);
  if (to === 2 && W.step === 1) {
    const key = cxKey($w('cxRepo').value);
    if (!key) { $w('cxMsg1').textContent = 'Give the repository as owner/name or its address.'; return; }
    $w('cxRepo').value = key; $w('cxMsg1').textContent = '';
  }
  cxStep(to);
}; });
$w('cxAdd').onclick = () => cxOpen(null);
$w('cxWizClose').onclick = cxClose;
$w('cxDone').onclick = () => { cxClose(); ciPushRender(); };

function cxBody() {
  const checks = { review: $w('cxReview').checked };
  document.querySelectorAll('#cxWiz [data-ck]').forEach((c) => { checks[c.dataset.ck] = c.checked; });
  const some = document.querySelector('input[name="cxBr"]:checked').value === 'some';
  const { password, ...login } = CX_LOGINS.body(); // an empty password keeps the saved one
  return {
    id: W.id || undefined, name: $w('cxName').value.trim() || $w('cxRepo').value, provider: W.prov, repo: $w('cxRepo').value,
    branches: some ? $w('cxBranches').value : '', sourceRepo: $w('cxSrc').value, checks, family: $w('cxFam').value || 'core',
    budgetUsd: $w('cxBudget').value, daily: $w('cxDaily').value, failOn: $w('cxFailOn').value, url: $w('cxUrl').value, userLabel: '', users: [], ...login,
    apiUrl: W.prov === 'gitlab' ? $w('cxApi').value : '', failOnProblems: $w('cxFailProb').checked, apiChanges: $w('cxApiChanges').value,
    autotests: { api: $w('cxAtApi').checked, ui: $w('cxAtUi').checked, delayMin: $w('cxDelay').value, impact: $w('cxAtImpact').checked, perf: $w('cxPerf').value ? { id: $w('cxPerf').value === 'set' ? '' : $w('cxPerf').value, onSlow: $w('cxPerfSlow').value, accounts: $w('cxPerfAcc').value } : null, apiFiles: [...document.querySelectorAll('#cxAtFiles input:checked')].map((c) => c.value) },
    aiTests: cxAiBody(),
    ...(password ? { password } : {}),
  };
}
$w('cxSave').onclick = async () => {
  const b = cxBody();
  if (missing(b)) { $w("cxMsg2").textContent = missing(b); return; }
  const before = new Set(CI.push.rules.map((r) => r.id));
  try {
    CI.push = await api('/api/cicd/push/rules', { method: 'PUT', body: JSON.stringify(b) });
    if (!W.id) W.id = (CI.push.rules.find((r) => !before.has(r.id)) || {}).id || '';
    $w('cxMsg2').textContent = ''; CX_LOGINS.clear(); $w('cxPerfAcc').value = '';
    ciPushRender();
    cxStep(3);
  } catch (e) { $w('cxMsg2').textContent = e.message; }
  function missing(x) { return Object.values(x.checks).some(Boolean) || x.autotests.api || x.autotests.ui || x.autotests.perf || x.aiTests.length || x.apiChanges === 'fail' ? '' : 'Choose at least one thing to check.'; }
};

/* ---- step 3: connect ---- */
$w('cxHow').querySelectorAll('button').forEach((b) => { b.onclick = () => { W.how = b.dataset.v; cxConnect(); }; });
function cxStepRow(n, html) { return `<li><span class="cx-n">${n}</span><div>${html}</div></li>`; }
function cxCopyRow(label, value, secret) {
  return `<div class="cx-copy"><span class="cx-k">${label}</span><input class="mono" readonly value="${esc(value)}"${secret ? ' type="password"' : ''}><button class="btn sm" type="button" data-cx-copy>Copy</button></div>`;
}
async function cxConnect() {
  const r = CI.push.rules.find((x) => x.id === W.id);
  if (!r) return;
  cxSeg($w('cxHow'), W.how);
  const gh = r.provider !== 'gitlab';
  const repo = r.repo;
  const reach = $w('cxReach3');
  reach.hidden = CI.reachable;
  reach.innerHTML = CI.reachable ? '' : `${gh ? 'GitHub' : 'GitLab'} cannot reach <b>${esc(CI.url)}</b>. Start Flawtrace with <code>QA_PUBLIC_URL</code> set to a public address (for example a tunnel) before you connect, or "Run now" only.`;
  $w('cxWaitBox').hidden = W.how !== 'pipeline';
  const todo = $w('cxTodo');
  if (W.how === 'webhook') {
    const hook = CI.push.hooks[gh ? 'github' : 'gitlab'];
    const link = gh ? `https://github.com/${repo}/settings/hooks/new` : `${cxHost(r)}/${repo}/-/hooks`;
    todo.innerHTML = [
      cxStepRow(1, `Open the <a href="${esc(link)}" target="_blank" rel="noopener">webhook settings of ${esc(repo)}</a>${gh ? ' (Settings › Webhooks › Add webhook)' : ' (Settings › Webhooks)'}.`),
      cxStepRow(2, `Paste the address${gh ? ' as <b>Payload URL</b>' : ' as <b>URL</b>'}:${cxCopyRow('Address', hook)}`),
      cxStepRow(3, `Paste the secret${gh ? ' as <b>Secret</b>, and set <b>Content type</b> to <code>application/json</code>' : ' as <b>Secret token</b>'}:${cxCopyRow('Secret', CI.push.secret, true)}`),
      cxStepRow(4, gh ? 'Keep <b>Just the push event</b> and press <b>Add webhook</b>.' : 'Tick <b>Push events</b> and press <b>Add webhook</b>.'),
      cxStepRow(5, 'Push a commit. It appears under Activity, and the card of the repository shows it is connected.'),
      ...((r.aiTests || []).length ? ['<li class="cx-hint warn">The AI tests you chose run only from the pipeline file. Choose <b>Pipeline file</b> above to run them.</li>'] : []),
    ].join('');
  } else {
    let w = null;
    try { w = await api(`/api/cicd/workflow?provider=${gh ? 'github' : 'gitlab'}&failOn=${r.failOn || 'critical'}&push=1`); } catch (e) { toast(e.message, 'bad'); return; }
    const secrets = gh ? `https://github.com/${repo}/settings/secrets/actions/new` : `${cxHost(r)}/${repo}/-/settings/ci_cd`;
    todo.innerHTML = [
      cxStepRow(1, `Create a token for the pipeline (the only secret it needs): <button class="btn sm" type="button" id="cxTokNew">Create token</button><div id="cxTokOut" hidden></div>`),
      cxStepRow(2, `Save it in the <a href="${esc(secrets)}" target="_blank" rel="noopener">${gh ? 'Actions secrets' : 'CI/CD variables'} of ${esc(repo)}</a> as <b>FLAWTRACE_TOKEN</b>${gh ? '' : ' (masked)'}.`),
      cxStepRow(3, `Add this file to the repository as <code>${esc(w.path)}</code>${gh ? '' : ' (or add the job to your existing one)'}:
        <div class="cx-inline"><button class="btn sm" type="button" id="cxWfCopy">Copy the file</button><button class="btn sm" type="button" id="cxWfDl">Download</button></div>
        <details class="cx-more"><summary>Show the file</summary><pre class="ci-pre">${esc(w.text)}</pre></details>`),
      cxStepRow(4, `Push it. Pull requests get a change review${gh ? '; to block merging, make the "review" job a required check in the branch protection rules' : ''}.${(r.aiTests || []).length ? ` The AI tests (${r.aiTests.length}) run after each push to the default branch and every night${gh ? '' : ' (add a pipeline schedule under Build › Pipeline schedules)'}.` : ''} What runs is chosen here, in Flawtrace: change it any time, the file stays the same.`),
    ].join('');
    $w('cxTokNew').onclick = async (e) => { e.currentTarget.disabled = true; try { await ciNewToken(`${gh ? 'GitHub' : 'GitLab'} ${repo}`, $w('cxTokOut')); } catch (x) { toast(x.message, 'bad'); e.currentTarget.disabled = false; } };
    $w('cxWfCopy').onclick = (e) => copyText(w.text, e.currentTarget);
    $w('cxWfDl').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([w.text], { type: 'text/yaml' }));
      a.download = gh ? 'flawtrace-review.yml' : 'flawtrace.gitlab-ci.yml';
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };
  }
  todo.querySelectorAll('[data-cx-copy]').forEach((b) => { b.onclick = (e) => copyText(b.previousElementSibling.value, e.currentTarget); });
  $w('cxTokHelp').innerHTML = gh ? 'A fine-grained token for this repository with <b>Commit statuses: Read and write</b>. Without it the result is shown only here. The token stays in Flawtrace.'
    : 'A project access token with the <code>api</code> scope. Without it the result is shown only here. The token stays in Flawtrace.';
}
$w('cxWait').onchange = async () => {
  try { CI.push = await api('/api/cicd/push/rules', { method: 'PUT', body: JSON.stringify({ id: W.id, waitFor: $w('cxWait').value }) }); toast('Saved'); } catch (e) { toast(e.message, 'bad'); }
};
function cxNotifyMsg(cls, text) { const m = $w('cxNotifyMsg'); m.className = 'ci-msg ' + cls; m.textContent = text; }
$w('cxNotifySave').onclick = async () => {
  const v = $w('cxNotify').value.trim(), r0 = CI.push.rules.find((x) => x.id === W.id) || {};
  if (!v && !r0.notifySet) { cxNotifyMsg('bad', 'Paste the address first.'); return; }
  try {
    CI.push = await api('/api/cicd/push/rules', { method: 'PUT', body: JSON.stringify({ id: W.id, notifyOn: $w('cxNotifyOn').value, ...(v ? { notifyUrl: v } : {}) }) });
    const r = CI.push.rules.find((x) => x.id === W.id);
    $w('cxNotify').value = ''; $w('cxNotify').placeholder = `saved (${r.notifyHint}), type to replace`;
    cxNotifyMsg('ok', 'Saved');
  } catch (e) { cxNotifyMsg('bad', e.message); }
};
$w('cxNotifyTest').onclick = async () => {
  if ($w('cxNotify').value.trim()) await $w('cxNotifySave').onclick();
  try { await api('/api/cicd/push/notify-test', { method: 'POST', body: JSON.stringify({ ruleId: W.id }) }); cxNotifyMsg('ok', 'Sent. Check the channel.'); } catch (e) { cxNotifyMsg('bad', e.message); }
};
$w('cxTokSave').onclick = async () => {
  const v = $w('cxTok').value.trim(), msg = $w('cxTokMsg');
  if (!v) { msg.className = 'ci-msg bad'; msg.textContent = 'Paste the token first.'; return; }
  try {
    CI.push = await api('/api/cicd/push/rules', { method: 'PUT', body: JSON.stringify({ id: W.id, statusToken: v }) });
    const r = CI.push.rules.find((x) => x.id === W.id);
    $w('cxTok').value = ''; $w('cxTok').placeholder = `saved (${r.statusTokenHint}), type to replace`;
    msg.className = 'ci-msg ok'; msg.textContent = 'Saved';
  } catch (e) { msg.className = 'ci-msg bad'; msg.textContent = e.message; }
};
$w('cxRun').onclick = (e) => cxRunNow(W.id, $w('cxRunBranch').value.trim(), e.currentTarget);
