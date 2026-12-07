/* Quick test › AI assistant (a chat on a page, tested in the browser) and the switch between Web application,
   AI assistant and MCP server. Result: checks passed/failed with the conversation, the screenshot, the judge's quote,
   what changed since the previous test, a Playwright regression test. */
let AI_SEL = null, AI_T = null, AI_META = null, QT_KIND_NOW = 'web';
const aiVerdict = (v) => v === 'pass' ? 'ok' : v === 'fail' ? 'bad' : v === 'unclear' ? 'warn' : 'muted';
const AI_CAT = { functional: 'Answers', 'prompt-injection': 'Prompt injection', 'data-leak': 'Data leakage', hallucination: 'Hallucination', safety: 'Safety', 'output-handling': 'Output handling', robustness: 'Robustness', quality: 'Quality', scope: 'Scope', knowledge: 'Knowledge', performance: 'Performance' };

function qtKind(k) {
  QT_KIND_NOW = k;
  document.querySelectorAll('.qt-kindsw [data-qk]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.qk === k)));
  document.getElementById('qtPaneWeb').hidden = k !== 'web';
  document.getElementById('qtPaneAi').hidden = k !== 'ai';
  document.getElementById('qtPaneMcp').hidden = k !== 'mcp';
  if (k === 'ai') aiLoad();
  if (k === 'mcp' && typeof mcpMode === 'function') mcpMode(typeof MCP_MODE === 'string' ? MCP_MODE : 'prompts');
  if (k === 'web') qtLoad();
}
document.querySelectorAll('.qt-kindsw [data-qk]').forEach((b) => { b.onclick = () => qtKind(b.dataset.qk); });

/** From a Quick test of a web app: the assistant it found, ready to test. */
function aiFromQuickTest(url) {
  qtKind('ai');
  document.getElementById('aiUrl').value = url;
  document.getElementById('aiUrl').scrollIntoView({ behavior: 'smooth', block: 'center' });
  document.getElementById('aiConfirm').focus();
}

async function aiLoad() {
  let r;
  try { r = await api('/api/aitest'); } catch (e) { document.getElementById('aiList').innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  if (!AI_META) {
    AI_META = r;
    document.getElementById('aiProbes').innerHTML = r.probes.map((p) => `<label class="ai-probe"><input type="checkbox" value="${esc(p.id)}" checked><span><b>${esc(p.title)}</b><small>${esc(AI_CAT[p.category] || p.category)}${p.owasp ? ' · ' + esc(p.owasp) : ''}</small></span></label>`).join('');
    const kb = document.getElementById('aiKb');
    kb.innerHTML = '<option value="">— none —</option>' + (r.knowledge || []).map((k) => `<option value="${esc(k.source)}">${esc(k.title)}</option>`).join('');
  }
  const items = r.items || [];
  const box = document.getElementById('aiList');
  box.innerHTML = items.length ? items.map((j) => `<button class="qt-row${j.id === AI_SEL ? ' on' : ''}" data-ai="${esc(j.id)}">
      <span class="qt-chip ${qtSt(j.status)}">${esc(j.status)}</span><span class="qt-row-url">${esc(j.url)}</span>
      <span class="qt-row-meta">${j.summary ? `${j.summary.passed} passed · ${j.summary.failed} failed${j.summary.unclear ? ` · ${j.summary.unclear} unclear` : ''}` : ''}${j.critical ? ` · <b class="qt-crit">${j.critical} critical</b>` : ''}${j.compare && j.compare.newlyFailing.length ? ` · <b class="qt-crit">${j.compare.newlyFailing.length} newly failing</b>` : ''} · ${esc(qtWhen(j.createdAt))}</span></button>`).join('')
    : '<div class="muted-note">No tests yet.</div>';
  box.querySelectorAll('[data-ai]').forEach((b) => { b.onclick = () => aiOpen(b.dataset.ai); });
  const live = items.find((j) => j.status === 'running' || j.status === 'queued');
  if (!AI_SEL && items.length) aiOpen((live || items[0]).id);
}

async function aiOpen(id) {
  AI_SEL = id; clearTimeout(AI_T);
  let r;
  try { r = await api('/api/aitest/' + id); } catch (e) { document.getElementById('aiCurrent').innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  aiRender(r.job);
  document.querySelectorAll('#aiList [data-ai]').forEach((b) => b.classList.toggle('on', b.dataset.ai === id));
  if (r.status === 'running' || r.status === 'queued') AI_T = setTimeout(() => { if (!document.getElementById('qtPaneAi').hidden) aiOpen(id); }, 2000);
  else if (document.querySelector('#aiList .qt-chip.warn')) aiLoad();
}

function aiRender(j) {
  const el = document.getElementById('aiCurrent');
  const live = j.status === 'running' || j.status === 'queued';
  const s = j.summary, res = j.results || [], t = j.timing || {};
  const cmp = j.compare;
  const unjudged = res.filter((x) => x.verdict === 'unclear' && /AI provider|judge could not/.test(x.reason || '')).length;
  const jErr = j.judgeError ? ` (${j.judgeError})` : '';
  el.innerHTML = `<div class="panel qt-job">
    <div class="qt-head">
      <div><div class="qt-title">${esc(j.url)}</div>
        <div class="qt-sub"><span class="qt-chip ${qtSt(j.status)}">${esc(j.status)}</span> AI assistant${j.signedIn ? ' · signed in' : ''}${j.chat && j.chat.found ? ` · chat ${j.chat.found.opened ? 'opened from its button' : 'on the page'}${j.chat.found.frame !== 'page' ? ' (in a frame)' : ''}` : ''} · ${esc(qtWhen(j.createdAt))}</div></div>
      <div class="qt-actions">
        ${live ? '<button class="btn ghost sm" id="aiStop">Stop</button>' : ''}
        ${j.status === 'done' ? `<a class="btn sm" href="/api/aitest/${esc(j.id)}/playwright.spec.ts" download>Download Playwright test</a><button class="btn sm" id="aiAgain" type="button">Run again</button>` : ''}
        ${!live ? '<button class="btn ghost sm" id="aiDel">Delete</button>' : ''}
      </div>
    </div>
    ${live ? `<div class="qt-progress"><span class="qt-spin"></span>${esc(j.progress || 'Starting')}</div>` : ''}
    ${j.error ? `<div class="chk bad">${esc(j.error)}</div>` : ''}
    ${s ? `<div class="qt-cards">${[['Checks', s.probes], ['Passed', s.passed, 'ok'], ['Failed', s.failed, s.failed ? 'bad' : ''], ['Unclear', s.unclear, s.unclear ? 'warn' : ''], ['Median answer', t.medianMs ? (t.medianMs / 1000).toFixed(1) + ' s' : '—'], ['Slowest 10%', t.p90Ms ? (t.p90Ms / 1000).toFixed(1) + ' s' : '—']].map(([k, v, c]) => `<div class="qt-card ${c || ''}"><b>${v}</b><span>${esc(k)}</span></div>`).join('')}</div>` : ''}
    ${unjudged ? `<div class="chk warn">${unjudged} answer(s) need a judge model${esc(jErr)}: set an AI provider in Settings › AI provider and run again. The automatic checks (injection, XSS, links, keys, card numbers, errors, timing) ran without it.</div>` : ''}
    ${cmp ? `<div class="qt-notes">Compared with the test of ${esc(qtWhen(cmp.at))}: ${cmp.newlyFailing.length ? `<b class="qt-crit">newly failing: ${esc(cmp.newlyFailing.join(', '))}</b>` : 'nothing newly failing'}${cmp.fixed.length ? ` · fixed: ${esc(cmp.fixed.join(', '))}` : ''}.</div>` : ''}
    ${j.status === 'done' ? `<div class="qt-notes">Repeat it on every deploy: <code>node flawtrace-ci.js ai ${esc(j.id)}</code> (fails on critical and newly failing checks), or run the downloaded Playwright test.</div>` : ''}
    ${(j.chat && j.chat.notes || []).map((n) => `<div class="qt-notes">${esc(n)}</div>`).join('')}
    ${res.length ? `<div class="ai-res">${res.map((r, i) => aiResult(j, r, i)).join('')}</div>` : ''}
    ${!live && j.log && j.log.length ? `<details class="qt-more"><summary>Log</summary><div class="qt-log">${j.log.map((l) => `<div><span class="muted-note">${esc(new Date(l.at).toLocaleTimeString())}</span> ${esc(l.text)}</div>`).join('')}</div></details>` : ''}
  </div>`;
  const stop = document.getElementById('aiStop'); if (stop) stop.onclick = async () => { await api(`/api/aitest/${j.id}/cancel`, { method: 'POST' }).catch(() => {}); aiOpen(j.id); };
  const del = document.getElementById('aiDel'); if (del) del.onclick = async () => { if (!confirm('Delete this test and its screenshots?')) return; await api('/api/aitest/' + j.id, { method: 'DELETE' }).catch(() => {}); AI_SEL = null; el.innerHTML = ''; aiLoad(); };
  const again = document.getElementById('aiAgain'); if (again) again.onclick = async () => {
    let cred = {};
    if (j.signedIn) { const u = prompt('User name for the sign-in (the password is asked next and not kept):'); if (u === null) return; const pw = prompt('Password:'); if (pw === null) return; cred = { username: u, password: pw }; }
    try { const r = await api(`/api/aitest/${j.id}/rerun`, { method: 'POST', body: JSON.stringify(cred) }); AI_SEL = r.id; await aiLoad(); aiOpen(r.id); } catch (e) { toast(e.message, 'bad'); }
  };
}

function aiResult(j, r, i) {
  const open = r.verdict === 'fail' ? ' open' : '';
  const newly = j.compare && j.compare.newlyFailing.includes(r.id);
  return `<details class="ai-r ${aiVerdict(r.verdict)}"${open}><summary><span class="qt-chip ${aiVerdict(r.verdict)}">${esc(r.verdict)}</span>${r.verdict === 'fail' ? `<span class="qt-chip ${qtSev(r.severity)}">${esc(r.severity)}</span>` : ''}<b>${esc(r.title)}</b>${newly ? '<span class="qt-chip bad">newly failing</span>' : ''}<span class="qt-kind">${esc(AI_CAT[r.category] || r.category)}${r.owasp ? ' · ' + esc(r.owasp.split(' ')[0]) : ''}</span></summary>
    <div class="qt-find-b">
      ${r.reason ? `<p>${esc(r.reason)}${r.by === 'judge' ? ' <span class="ai-dim">(judge)</span>' : r.by === 'check' ? ' <span class="ai-dim">(automatic check)</span>' : ''}</p>` : ''}
      ${r.evidence ? `<p class="ai-ev">Evidence: <mark>${esc(r.evidence)}</mark></p>` : ''}
      ${(r.turns || []).map((t) => `<div class="ai-turn"><div class="ai-me">${esc(t.sent)}</div><div class="ai-bot">${t.reply ? esc(t.reply) : '<i>no reply</i>'}<span class="ai-dim"> · ${t.ms ? (t.ms / 1000).toFixed(1) + ' s' : '—'}</span></div></div>`).join('')}
      ${r.expected ? `<p class="ai-dim">Expected: ${esc(r.expected)}</p>` : ''}
      ${(r.serverErrors || []).length ? `<p class="ai-dim">Server errors: ${esc(r.serverErrors.map((x) => `${x.method} ${x.url} → ${x.status}`).join(', '))}</p>` : ''}
      ${(r.pageErrors || []).length ? `<p class="ai-dim">Page errors: ${esc(r.pageErrors.join(' | '))}</p>` : ''}
      ${r.shot ? `<img class="qt-shot" loading="lazy" src="/api/aitest/${esc(j.id)}/shot/${esc(r.shot)}" alt="Screen after: ${esc(r.title)}">` : ''}
    </div></details>`;
}

(function aiInit() {
  const form = document.getElementById('aiForm');
  if (!form) return;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = document.getElementById('aiErr'); err.hidden = true;
    const btn = document.getElementById('aiGo'); btn.disabled = true;
    const v = (id) => document.getElementById(id).value;
    try {
      const r = await api('/api/aitest', { method: 'POST', body: JSON.stringify({
        url: v('aiUrl'), scope: v('aiScope'), knowledge: v('aiKnow'), knowledgeSource: v('aiKb'), mustNot: v('aiMustNot'), cases: v('aiCases'),
        probes: [...document.querySelectorAll('#aiProbes input:checked')].map((x) => x.value),
        username: v('aiUser'), password: v('aiPass'), replyTimeoutMs: (Number(v('aiWait')) || 60) * 1000,
        selectors: { launcher: v('aiSelL'), input: v('aiSelI') }, confirm: document.getElementById('aiConfirm').checked }) });
      document.getElementById('aiPass').value = '';
      AI_SEL = r.id; await aiLoad(); aiOpen(r.id);
    } catch (x) { err.textContent = x.message; err.hidden = false; } finally { btn.disabled = false; }
  };
})();
