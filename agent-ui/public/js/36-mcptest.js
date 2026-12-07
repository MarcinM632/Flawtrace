/* Quick test › MCP server: start a test, follow it live, and read the result — checks by group, tool calls with
   boundary values, the tools' UI on a phone and a desktop, tool selection evals, the JSON-RPC trace, JUnit for CI. */
let MCP_SEL = null, MCP_T = null, MCP_VIEW = 'checks';
const mcpV = (v) => v === 'pass' ? 'ok' : v === 'fail' ? 'bad' : v === 'warn' ? 'warn' : 'muted';

async function mcpLoad() {
  let r;
  try { r = await api('/api/mcptest'); } catch (e) { document.getElementById('mcpList').innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  document.getElementById('mcpLocalBox').hidden = !r.local;
  const items = r.items || [];
  const box = document.getElementById('mcpList');
  box.innerHTML = items.length ? items.map((j) => `<button class="qt-row${j.id === MCP_SEL ? ' on' : ''}" data-mcp="${esc(j.id)}">
      <span class="qt-chip ${qtSt(j.status)}">${esc(j.status)}</span><span class="qt-row-url">${esc(j.server && j.server.name ? `${j.server.name} — ${j.target}` : j.target)}</span>
      <span class="qt-row-meta">${j.summary ? `${j.summary.passed} passed · ${j.summary.failed} failed${j.summary.warnings ? ` · ${j.summary.warnings} warning(s)` : ''}` : ''}${j.summary && j.summary.critical ? ` · <b class="qt-crit">${j.summary.critical} critical</b>` : ''}${j.compare && j.compare.newlyFailing.length ? ` · <b class="qt-crit">${j.compare.newlyFailing.length} newly failing</b>` : ''} · ${esc(qtWhen(j.createdAt))}</span></button>`).join('')
    : '<div class="muted-note">No tests yet.</div>';
  box.querySelectorAll('[data-mcp]').forEach((b) => { b.onclick = () => mcpOpen(b.dataset.mcp); });
  const live = items.find((j) => j.status === 'running' || j.status === 'queued');
  if (!MCP_SEL && items.length) mcpOpen((live || items[0]).id);
}

async function mcpOpen(id) {
  MCP_SEL = id; clearTimeout(MCP_T);
  let r;
  try { r = await api('/api/mcptest/' + id); } catch (e) { document.getElementById('mcpCurrent').innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  mcpRender(r.job);
  document.querySelectorAll('#mcpList [data-mcp]').forEach((b) => b.classList.toggle('on', b.dataset.mcp === id));
  if (r.status === 'running' || r.status === 'queued') MCP_T = setTimeout(() => { if (!document.getElementById('qtPaneMcp').hidden) mcpOpen(id); }, 1500);
  else if (document.querySelector('#mcpList .qt-chip.warn')) mcpLoad();
}

function mcpRender(j) {
  const el = document.getElementById('mcpCurrent');
  const live = j.status === 'running' || j.status === 'queued';
  const s = j.summary, sv = j.server || {};
  const tabs = [['checks', `Checks (${(j.checks || []).length})`], ['tools', `Tools (${(j.tools || []).length})`], ['calls', `Tool calls (${(j.calls || []).length})`], ...((j.widgets || []).length ? [['ui', `UI (${j.widgets.length})`]] : []), ...(j.evalResult ? [['evals', `Evals (${j.evalResult.accuracy}%)`]] : []), ['trace', 'JSON-RPC trace']];
  el.innerHTML = `<div class="panel qt-job">
    <div class="qt-head">
      <div><div class="qt-title">${esc(sv.name ? `${sv.name} ${sv.version || ''}` : j.target)}</div>
        <div class="qt-sub"><span class="qt-chip ${qtSt(j.status)}">${esc(j.status)}</span> ${esc(j.target)}${sv.protocolVersion ? ` · MCP ${esc(sv.protocolVersion)} · ${esc(sv.transport)}` : ''} · ${esc(qtWhen(j.createdAt))}</div></div>
      <div class="qt-actions">
        ${live ? '<button class="btn ghost sm" id="mcpStop">Stop</button>' : ''}
        ${j.status === 'done' ? `<a class="btn sm" href="/api/mcptest/${esc(j.id)}/junit.xml" download>JUnit report</a><button class="btn sm" id="mcpAgain" type="button">Run again</button>` : ''}
        ${!live ? '<button class="btn ghost sm" id="mcpDel">Delete</button>' : ''}
      </div>
    </div>
    ${live ? `<div class="qt-progress"><span class="qt-spin"></span>${esc(j.progress || 'Starting')}</div>` : ''}
    ${j.error ? `<div class="chk bad">${esc(j.error)}</div>` : ''}
    ${s ? `<div class="qt-cards">${[['Checks', s.checks], ['Passed', s.passed, 'ok'], ['Failed', s.failed, s.failed ? 'bad' : ''], ['Warnings', s.warnings, s.warnings ? 'warn' : ''], ['Tools', (j.tools || []).length], ['Tool calls', s.calls]].map(([k, v, c]) => `<div class="qt-card ${c || ''}"><b>${v}</b><span>${esc(k)}</span></div>`).join('')}</div>` : ''}
    ${j.compare ? `<div class="qt-notes">Compared with the test of ${esc(qtWhen(j.compare.at))}: ${j.compare.newlyFailing.length ? `<b class="qt-crit">newly failing: ${esc(j.compare.newlyFailing.join(', '))}</b>` : 'nothing newly failing'}${j.compare.fixed.length ? ` · fixed: ${esc(j.compare.fixed.join(', '))}` : ''}.</div>` : ''}
    ${j.status === 'done' && j.url ? `<div class="qt-notes">In a pipeline: <code>node flawtrace-ci.js mcp ${esc(j.url)}</code> (CI/CD › Settings for the token and the script).</div>` : ''}
    ${j.evalError ? `<div class="chk warn">Tool selection evals did not run: ${esc(j.evalError)}</div>` : ''}
    ${j.checks ? `<div class="qt-tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-v="${k}" aria-selected="${MCP_VIEW === k}">${esc(l)}</button>`).join('')}</div><div class="qt-body">${mcpBody(j)}</div>` : ''}
  </div>`;
  el.querySelectorAll('.qt-tabs [data-v]').forEach((b) => { b.onclick = () => { MCP_VIEW = b.dataset.v; mcpRender(j); }; });
  const stop = document.getElementById('mcpStop'); if (stop) stop.onclick = async () => { await api(`/api/mcptest/${j.id}/cancel`, { method: 'POST' }).catch(() => {}); mcpOpen(j.id); };
  const del = document.getElementById('mcpDel'); if (del) del.onclick = async () => { if (!confirm('Delete this test?')) return; await api('/api/mcptest/' + j.id, { method: 'DELETE' }).catch(() => {}); MCP_SEL = null; el.innerHTML = ''; mcpLoad(); };
  const again = document.getElementById('mcpAgain'); if (again) again.onclick = async () => {
    let token = '';
    if ((j.headerNames || []).length) { token = prompt('Access token for the server (not kept between tests):'); if (token === null) return; }
    try { const r = await api(`/api/mcptest/${j.id}/rerun`, { method: 'POST', body: JSON.stringify({ token }) }); MCP_SEL = r.id; await mcpLoad(); mcpOpen(r.id); } catch (e) { toast(e.message, 'bad'); }
  };
}

function mcpBody(j) {
  if (MCP_VIEW === 'checks') {
    const groups = [...new Set((j.checks || []).map((c) => c.group))];
    return groups.map((g) => `<h4 class="qt-form-h">${esc(g)}</h4>${j.checks.filter((c) => c.group === g).map((c) => `<details class="ai-r ${mcpV(c.verdict)}"${c.verdict === 'fail' ? ' open' : ''}><summary><span class="qt-chip ${mcpV(c.verdict)}">${esc(c.verdict)}</span>${c.verdict === 'fail' ? `<span class="qt-chip ${qtSev(c.severity)}">${esc(c.severity)}</span>` : ''}<b>${esc(c.title)}</b>${j.compare && j.compare.newlyFailing.includes(c.id) ? '<span class="qt-chip bad">newly failing</span>' : ''}<span class="qt-kind">${esc(c.id)}</span></summary>
      ${c.detail || c.evidence ? `<div class="qt-find-b">${c.detail ? `<p>${esc(c.detail)}</p>` : ''}${c.evidence ? `<pre>${esc(c.evidence)}</pre>` : ''}</div>` : ''}</details>`).join('')}`).join('');
  }
  if (MCP_VIEW === 'tools') return (j.tools || []).length ? `<div class="tr-wrap"><table class="tr"><tr><th>Tool</th><th>Description</th><th>Arguments</th><th>Hints</th></tr>${j.tools.map((t) => `<tr><td class="mono">${esc(t.name)}${t.ui ? ' <span class="qt-chip">UI</span>' : ''}</td><td>${esc(t.description || '—')}</td><td class="mono">${esc(Object.keys((t.inputSchema && t.inputSchema.properties) || {}).map((k) => ((t.inputSchema.required || []).includes(k) ? k + '*' : k)).join(', '))}</td><td>${esc(Object.entries(t.annotations || {}).filter(([, v]) => v === true).map(([k]) => k.replace(/Hint$/, '')).join(', '))}</td></tr>`).join('')}</table></div>${(j.resources || []).length ? `<p class="ai-dim">Resources: ${esc(j.resources.map((r) => r.uri).join(', '))}</p>` : ''}${(j.prompts || []).length ? `<p class="ai-dim">Prompts: ${esc(j.prompts.map((r) => r.name).join(', '))}</p>` : ''}` : '<div class="muted-note">The server lists no tools.</div>';
  if (MCP_VIEW === 'calls') return (j.calls || []).length ? `<p class="qt-lead">Each read-only tool called with a valid input, then with boundary values and partitions from its input schema (ISTQB): the server must accept what the schema allows and give a tool error for the rest.</p><div class="tr-wrap"><table class="tr"><tr><th>Case</th><th>Arguments</th><th>Expected</th><th>Result</th><th>What came back</th></tr>${j.calls.map((c) => `<tr class="${c.verdict === 'fail' ? 'bad' : ''}"><td class="mono">${esc(c.item)}</td><td class="mono">${esc(JSON.stringify(c.args).slice(0, 80))}</td><td>${c.expect === 'refuse' ? 'tool error' : 'success'}<div class="ai-dim">${esc(c.why)}</div></td><td><span class="qt-chip ${mcpV(c.verdict)}">${esc(c.verdict)}</span></td><td>${esc(c.got)} <span class="ai-dim">${c.ms} ms</span></td></tr>`).join('')}</table></div>` : '<div class="muted-note">No tool was called: none is marked read-only. Allow tools under "Access and tool calls" for a test server.</div>';
  if (MCP_VIEW === 'ui') return `<div class="mcp-ws">${(j.widgets || []).map((w) => `<div class="mcp-w"><h4 class="qt-form-h">${esc(w.tool)} <span class="qt-kind">${esc(w.kind === 'openai' ? 'ChatGPT app (Apps SDK)' : 'MCP Apps')} · ${esc(w.uri)}${w.hadResult ? '' : ' · shown without a tool result (the tool was not called)'}</span></h4>
      ${w.error ? `<div class="chk bad">${esc(w.error)}</div>` : ''}<div class="mcp-sizes">${(w.sizes || []).map((s) => `<figure class="mcp-size ${s.id}">${s.shot ? `<img class="qt-shot" src="/api/mcptest/${esc(j.id)}/shot/${esc(s.shot)}" alt="${esc(w.tool)} on ${esc(s.id)}">` : ''}<figcaption><b>${esc(s.id)}</b> ${s.width}px${s.errors.length ? ` · <span class="qt-crit">${esc(s.errors[0])}</span>` : ''}${s.overflow > 4 ? ` · <span class="qt-crit">${s.overflow}px too wide</span>` : ''}${s.empty ? ' · <span class="qt-crit">empty</span>' : ''}${s.csp.length ? ` · CSP blocked ${esc(s.csp[0])}` : ''}${w.kind === 'mcp-apps' ? ` · handshake ${s.handshake ? 'yes' : '<span class="qt-crit">no</span>'}` : ''}</figcaption></figure>`).join('')}</div></div>`).join('')}</div>`;
  if (MCP_VIEW === 'evals') {
    const e = j.evalResult;
    return `<p class="qt-lead">A model saw your tools' names and descriptions and picked one for each request. Wrong picks mean the descriptions are ambiguous: an assistant will call the wrong tool. (One provider, text answers — not a full multi-client eval.)</p>
      <div class="tr-wrap"><table class="tr"><tr><th>Tool</th><th>Right</th><th>Picked instead</th></tr>${e.perTool.map((p) => `<tr class="${p.right < p.cases ? 'bad' : ''}"><td class="mono">${esc(p.tool)}</td><td>${p.right}/${p.cases}</td><td>${esc(Object.entries(p.confusedWith).map(([k, v]) => `${k} ×${v}`).join(', '))}</td></tr>`).join('')}</table></div>
      <details class="qt-more"><summary>All requests (${e.cases.length})</summary>${e.cases.map((c) => `<div class="ai-dim"><span class="qt-chip ${c.pass ? 'ok' : 'bad'}">${c.pass ? 'right' : 'wrong'}</span> ${esc(c.prompt)} → <span class="mono">${esc(c.picked)}</span>${c.pass ? '' : ` (expected ${esc(c.tool)})`}</div>`).join('')}</details>`;
  }
  return `<div class="mcp-trace">${(j.trace || []).map((t) => `<div class="mcp-tr ${t.dir}"><span class="ai-dim">${(t.t / 1000).toFixed(2)}s ${t.dir === 'out' ? '→' : '←'}${t.sse ? ' sse' : ''}</span> <b class="mono">${esc(t.method || '')}</b> <code>${esc(t.text)}</code></div>`).join('')}</div>`;
}

(function mcpInit() {
  const form = document.getElementById('mcpForm');
  if (!form) return;
  const allow = document.getElementById('mcpAllow');
  allow.oninput = () => { form.querySelector('.mcp-conf').hidden = !allow.value.trim(); };
  document.getElementById('mcpEvals').onchange = (e) => { form.querySelector('.mcp-evals').hidden = !e.target.checked; };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = document.getElementById('mcpErr'); err.hidden = true;
    const btn = document.getElementById('mcpGo'); btn.disabled = true;
    const v = (id) => document.getElementById(id).value.trim();
    try {
      const body = { url: v('mcpUrl'), token: v('mcpTok'), allowTools: v('mcpAllow'), confirmTestServer: document.getElementById('mcpConfirm').checked, widgets: document.getElementById('mcpWidgets').checked, evals: document.getElementById('mcpEvals').checked, evalCases: v('mcpEvalCases') };
      if (!body.url && v('mcpCmd')) { delete body.url; body.command = v('mcpCmd'); body.args = v('mcpArgs'); }
      const r = await api('/api/mcptest', { method: 'POST', body: JSON.stringify(body) });
      document.getElementById('mcpTok').value = '';
      MCP_SEL = r.id; MCP_VIEW = 'checks'; await mcpLoad(); mcpOpen(r.id);
    } catch (x) { err.textContent = x.message; err.hidden = false; } finally { btn.disabled = false; }
  };
})();
