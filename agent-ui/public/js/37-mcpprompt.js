/* Quick test › MCP server › Prompt tests: many prompts through a model that uses the server's tools; the result is
   a short exact report — P(correct) with its 95% interval, the TP/FP/FN/TN matrix, how each configuration, category
   and tool does, unstable prompts and the worst examples with their conversations. */
let MP_SEL = null, MP_T = null, MP_META = null, MCP_MODE = 'prompts';
const mpPct = (x, d = 0) => (x === null || x === undefined ? '—' : (x * 100).toFixed(d) + '%');

function mcpMode(m) {
  MCP_MODE = m;
  document.querySelectorAll('.mcp-modes [data-mm]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mm === m)));
  document.getElementById('mcpPromptPane').hidden = m !== 'prompts';
  document.getElementById('mcpChecksPane').hidden = m !== 'checks';
  if (m === 'prompts') mpLoad(); else mcpLoad();
}
document.querySelectorAll('.mcp-modes [data-mm]').forEach((b) => { b.onclick = () => mcpMode(b.dataset.mm); });

async function mpLoad() {
  let r;
  try { r = await api('/api/mcpprompt'); } catch (e) { document.getElementById('mpList').innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  if (!MP_META) {
    MP_META = r;
    document.getElementById('mpCats').innerHTML = Object.entries(r.categories).filter(([k]) => k !== 'robust').map(([k, v]) => `<label class="ai-probe"><input type="checkbox" value="${esc(k)}" checked><span><b>${esc(k)}</b><small>${esc(v)}</small></span></label>`).join('');
  }
  document.getElementById('mpProv').textContent = r.nativeTools ? `Runs on ${r.provider} / ${r.model} with real tool calling.` : `The current AI provider (${r.provider}) has no tool-calling API here: the model calls tools through a JSON protocol instead. For results closest to real clients, set an API-key provider (Anthropic, OpenAI, Gemini or OpenAI-compatible) in Settings.`;
  const items = r.items || [];
  const box = document.getElementById('mpList');
  box.innerHTML = items.length ? items.map((j) => `<button class="qt-row${j.id === MP_SEL ? ' on' : ''}" data-mp="${esc(j.id)}">
      <span class="qt-chip ${qtSt(j.status)}">${esc(j.status)}</span><span class="qt-row-url">${esc(j.server ? `${j.server.name} — ${j.target}` : j.target)}</span>
      <span class="qt-row-meta">${j.result ? `P(correct) ${mpPct(j.result.correct.p, 1)} [${mpPct(j.result.correct.lo)}–${mpPct(j.result.correct.hi)}] · TP ${j.result.matrix.tp} FP ${j.result.matrix.fp} FN ${j.result.matrix.fn} TN ${j.result.matrix.tn}` : esc(j.progress || '')} · ${j.configs} config(s) × ${j.repeats} · ${esc(qtWhen(j.createdAt))}</span></button>`).join('')
    : '<div class="muted-note">No tests yet.</div>';
  box.querySelectorAll('[data-mp]').forEach((b) => { b.onclick = () => mpOpen(b.dataset.mp); });
  const live = items.find((j) => j.status === 'running' || j.status === 'queued');
  if (!MP_SEL && items.length) mpOpen((live || items[0]).id);
}

async function mpOpen(id) {
  MP_SEL = id; clearTimeout(MP_T);
  let r;
  try { r = await api('/api/mcpprompt/' + id); } catch (e) { document.getElementById('mpCurrent').innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  mpRender(r.job);
  document.querySelectorAll('#mpList [data-mp]').forEach((b) => b.classList.toggle('on', b.dataset.mp === id));
  if (r.status === 'running' || r.status === 'queued') MP_T = setTimeout(() => { if (!document.getElementById('mcpPromptPane').hidden && !document.getElementById('qtPaneMcp').hidden) mpOpen(id); }, 2000);
  else if (document.querySelector('#mpList .qt-chip.warn')) mpLoad();
}

function mpRender(j) {
  const el = document.getElementById('mpCurrent');
  const live = j.status === 'running' || j.status === 'queued';
  const r = j.result;
  let body = '';
  if (r) {
    // The full visual report is one self-contained page (also downloadable); here it is shown in place.
    const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    body = `<iframe class="mp-report" id="mpReport" title="MCP prompt test report" src="/api/mcpprompt/${esc(j.id)}/report.html?theme=${theme}" loading="lazy"></iframe>`;
  }
  el.innerHTML = `<div class="panel qt-job">
    <div class="qt-head">
      <div><div class="qt-title">${esc(r && r.server ? `${r.server.name} ${r.server.version || ''}` : j.target)}</div>
        <div class="qt-sub"><span class="qt-chip ${qtSt(j.status)}">${esc(j.status)}</span> ${esc(j.target)} · ${(j.cases || []).length || '…'} prompts × ${j.repeats} repeats × ${(j.configs || []).length} configuration(s), ${j.concurrency} at a time · ${esc(qtWhen(j.createdAt))}</div></div>
      <div class="qt-actions">
        ${live ? '<button class="btn ghost sm" id="mpStop">Stop</button>' : ''}
        ${r ? `<a class="btn sm" href="/api/mcpprompt/${esc(j.id)}/report.html" target="_blank" rel="noopener">Open report</a><a class="btn sm" href="/api/mcpprompt/${esc(j.id)}/report.html?download=1" download>HTML</a><a class="btn sm" href="/api/mcpprompt/${esc(j.id)}/report.md" download>Markdown</a><a class="btn sm" href="/api/mcpprompt/${esc(j.id)}/report.csv" download>CSV</a><a class="btn sm" href="/api/mcpprompt/${esc(j.id)}/report.json" download>JSON</a><button class="btn sm" id="mpAgain" type="button">Run again</button>` : ''}
        ${!live ? '<button class="btn ghost sm" id="mpDel">Delete</button>' : ''}
      </div>
    </div>
    ${live ? `<div class="qt-progress"><span class="qt-spin"></span>${esc(j.progress || 'Starting')}</div>` : ''}
    ${j.error ? `<div class="chk bad">${esc(j.error)}</div>` : ''}
    ${body}
    ${r ? `<div class="qt-notes">In a pipeline: <code>node flawtrace-ci.js mcp-prompts ${esc(j.id)}</code> repeats these prompts and fails when P(correct) drops below <code>FLAWTRACE_MIN_CORRECT</code> (default 0.9) or below the last result's interval.</div>` : ''}
  </div>`;
  const stop = document.getElementById('mpStop'); if (stop) stop.onclick = async () => { await api(`/api/mcpprompt/${j.id}/cancel`, { method: 'POST' }).catch(() => {}); mpOpen(j.id); };
  const del = document.getElementById('mpDel'); if (del) del.onclick = async () => { if (!confirm('Delete this test?')) return; await api('/api/mcpprompt/' + j.id, { method: 'DELETE' }).catch(() => {}); MP_SEL = null; el.innerHTML = ''; mpLoad(); };
  const again = document.getElementById('mpAgain'); if (again) again.onclick = async () => {
    let token = '';
    if ((j.headerNames || []).length) { token = prompt('Access token for the server (not kept between tests):'); if (token === null) return; }
    try { const x = await api(`/api/mcpprompt/${j.id}/rerun`, { method: 'POST', body: JSON.stringify({ token }) }); MP_SEL = x.id; await mpLoad(); mpOpen(x.id); } catch (e) { toast(e.message, 'bad'); }
  };
}

// The report page tells its height, so it shows without a second scrollbar.
addEventListener('message', (e) => { const f = document.getElementById('mpReport'); if (!f || e.source !== f.contentWindow || !e.data || !e.data.mcpReportHeight) return; const h = Math.min(40000, Math.round(e.data.mcpReportHeight)); if (Math.abs(f.offsetHeight - h) > 2) f.style.height = h + 'px'; });

(function mpInit() {
  const form = document.getElementById('mpForm');
  if (!form) return;
  const allow = document.getElementById('mpAllow');
  allow.oninput = () => { form.querySelector('.mp-conf').hidden = !allow.value.trim(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = document.getElementById('mpErr'); err.hidden = true;
    const btn = document.getElementById('mpGo'); btn.disabled = true;
    const v = (id) => document.getElementById(id).value.trim();
    try {
      const r = await api('/api/mcpprompt', { method: 'POST', body: JSON.stringify({
        url: v('mpUrl'), token: v('mpTok'), repeats: Number(v('mpRep')) || 3, concurrency: Number(v('mpConc')) || 3, perTool: Number(v('mpPer')) || 3,
        categories: [...document.querySelectorAll('#mpCats input:checked')].map((x) => x.value), cases: v('mpCases'), generate: document.getElementById('mpGen').checked,
        models: v('mpModels'), systems: [v('mpSys1'), v('mpSys2')], allowTools: v('mpAllow'), confirmTestServer: document.getElementById('mpConfirm').checked, judge: document.getElementById('mpJudge').checked, robust: document.getElementById('mpRobust').checked }) });
      document.getElementById('mpTok').value = '';
      MP_SEL = r.id; await mpLoad(); mpOpen(r.id);
    } catch (x) { err.textContent = x.message; err.hidden = false; } finally { btn.disabled = false; }
  };
})();
