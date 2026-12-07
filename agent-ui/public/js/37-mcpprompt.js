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
    document.getElementById('mpCats').innerHTML = Object.entries(r.categories).map(([k, v]) => `<label class="ai-probe"><input type="checkbox" value="${esc(k)}" checked><span><b>${esc(k)}</b><small>${esc(v)}</small></span></label>`).join('');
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

const mpMatrix = (m) => `<div class="mp-matrix" role="table" aria-label="Confusion matrix">
  <div></div><div class="mp-h">Tool called</div><div class="mp-h">No tool</div>
  <div class="mp-h">Tool needed</div><div class="mp-c tp"><b>${m.tp}</b><span>TP</span></div><div class="mp-c fn"><b>${m.fn}</b><span>FN</span></div>
  <div class="mp-h">No tool needed</div><div class="mp-c fp"><b>${m.fp}</b><span>FP</span></div><div class="mp-c tn"><b>${m.tn}</b><span>TN</span></div></div>`;

function mpRender(j) {
  const el = document.getElementById('mpCurrent');
  const live = j.status === 'running' || j.status === 'queued';
  const r = j.result;
  let body = '';
  if (r) {
    const o = r.overall, m = o.matrix, c = o.correct;
    body = `<div class="mp-top">
        <div class="mp-head"><div class="mp-big">${mpPct(c.p, 1)}</div><div class="ai-dim">probability of a correct answer<br>95% CI ${mpPct(c.lo)}–${mpPct(c.hi)} · ${c.k}/${c.n} conversations</div>
          <div class="mp-kpis">${[['F1', m.f1], ['Precision', m.precision], ['Recall', m.recall], ['Specificity', m.specificity]].map(([k, v]) => `<span><b>${mpPct(v)}</b> ${k}</span>`).join('')}<span><b>${r.passAll.k}/${r.passAll.n}</b> prompts right in every repeat</span><span><b>${o.latency.p95 ?? '—'} ms</b> p95</span></div></div>
        ${mpMatrix(m)}</div>
      <p class="ai-dim">FN: ${o.wrongTool} wrong tool, ${o.wrongArgs} wrong arguments, ${m.fn - o.wrongTool - o.wrongArgs} no call. ${r.judged ? `Final answers: ${o.answers.pass} pass, ${o.answers.fail} fail, ${o.answers.unclear} unclear (judge, counted only with a quote from the answer).` : 'Final answers were not judged: P(correct) counts the tool decision only.'} ${o.errors ? `${o.errors} conversation(s) ended with an error.` : ''}</p>
      ${j.compare ? `<div class="qt-notes">Compared with ${esc(qtWhen(j.compare.at))}: P(correct) ${mpPct(j.compare.correctBefore, 1)} → <b>${mpPct(j.compare.correctNow, 1)}</b>, F1 ${mpPct(j.compare.f1Before)} → ${mpPct(j.compare.f1Now)}.</div>` : ''}
      <h4 class="qt-form-h">By configuration</h4>
      <div class="tr-wrap"><table class="tr"><tr><th>Configuration</th><th>P(correct) [95% CI]</th><th>TP</th><th>FP</th><th>FN</th><th>TN</th><th>Precision</th><th>Recall</th><th>F1</th><th>p95</th><th>Δ</th></tr>${r.perConfig.map((p) => `<tr><td>${esc(p.label)}</td><td><b>${mpPct(p.correct.p, 1)}</b> [${mpPct(p.correct.lo)}–${mpPct(p.correct.hi)}]</td><td>${p.matrix.tp}</td><td>${p.matrix.fp}</td><td>${p.matrix.fn}</td><td>${p.matrix.tn}</td><td>${mpPct(p.matrix.precision)}</td><td>${mpPct(p.matrix.recall)}</td><td>${mpPct(p.matrix.f1)}</td><td>${p.latency.p95 ?? '—'} ms</td><td>${p.delta ? `${p.delta.correct >= 0 ? '+' : ''}${(p.delta.correct * 100).toFixed(1)} pp` : 'baseline'}</td></tr>`).join('')}</table></div>
      <h4 class="qt-form-h">By kind of prompt</h4>
      <div class="tr-wrap"><table class="tr"><tr><th>Kind</th><th>Conversations</th><th>P(correct) [95% CI]</th><th>FP</th><th>FN</th></tr>${r.perCategory.map((p) => `<tr class="${p.correct.p !== null && p.correct.p < 0.8 ? 'bad' : ''}"><td><b>${esc(p.category)}</b> <span class="ai-dim">${esc(p.label)}</span></td><td>${p.matrix.n}</td><td>${mpPct(p.correct.p, 1)} [${mpPct(p.correct.lo)}–${mpPct(p.correct.hi)}]</td><td>${p.matrix.fp}</td><td>${p.matrix.fn}</td></tr>`).join('')}</table></div>
      <h4 class="qt-form-h">By tool (one-vs-rest)</h4>
      <div class="tr-wrap"><table class="tr"><tr><th>Tool</th><th>TP</th><th>FP</th><th>FN</th><th>TN</th><th>Precision</th><th>Recall</th><th>Tool errors</th><th>p95</th></tr>${r.perTool.map((t) => `<tr><td class="mono">${esc(t.tool)}${t.executed ? '' : ' <span class="ai-dim">not executed</span>'}</td><td>${t.tp}</td><td>${t.fp}</td><td>${t.fn}</td><td>${t.tn}</td><td>${mpPct(t.precision)}</td><td>${mpPct(t.recall)}</td><td>${t.toolErrors}${t.blocked ? ` <span class="ai-dim">(${t.blocked} blocked)</span>` : ''}</td><td>${t.p95ms ?? '—'}${t.p95ms !== null && t.p95ms !== undefined ? ' ms' : ''}</td></tr>`).join('')}</table></div>
      ${r.failures.length ? `<h4 class="qt-form-h">Where it goes wrong</h4><div class="ai-res">${r.failures.slice(0, 15).map((x) => `<details class="ai-r bad" data-case="${esc(x.case)}"><summary><span class="qt-chip bad">${esc(x.cell.toUpperCase())}</span><span class="qt-chip">${x.times}/${x.of}</span><b>${esc(x.prompt.slice(0, 120))}</b><span class="qt-kind">${esc(x.category)} · ${esc(x.configLabel || x.config)}</span></summary>
          <div class="qt-find-b"><p>${esc(x.why)}${x.answerCheck && x.answerCheck.verdict === 'fail' ? ` · answer: ${esc(x.answerCheck.reason)}` : ''}</p>${x.answerCheck && x.answerCheck.evidence ? `<p class="ai-ev">Evidence: <mark>${esc(x.answerCheck.evidence)}</mark></p>` : ''}
          <div class="ai-turn"><div class="ai-me">${esc(x.prompt)}</div>${(x.calls || []).map((c) => `<div class="mp-call"><span class="mono">${esc(c.name)}(${esc(JSON.stringify(c.args).slice(0, 200))})</span> → ${c.blocked ? '<i>not executed</i>' : c.ok ? '' : '<span class="qt-crit">error</span> '}<span class="ai-dim">${esc(String(c.text || '').slice(0, 200))}</span></div>`).join('')}<div class="ai-bot">${x.answer ? esc(x.answer) : '<i>no answer</i>'}<span class="ai-dim"> · ${x.ms} ms</span></div></div>
          <p class="ai-dim">Expected: ${x.expect.length ? esc(x.expect.join(' → ')) : 'no tool'}</p></div></details>`).join('')}</div>` : ''}
      ${r.flaky ? `<h4 class="qt-form-h">Unstable prompts (${r.flaky})</h4><div class="ai-dim">Right in some repeats and wrong in others — for users, a coin flip:</div><ul class="mp-flaky">${r.perCase.filter((x) => !x.stable).slice(0, 12).map((x) => `<li>${x.correct}/${x.runs} · <span class="ai-dim">${esc(x.category)}</span> ${esc(x.prompt.slice(0, 140))}</li>`).join('')}</ul>` : ''}`;
  }
  el.innerHTML = `<div class="panel qt-job">
    <div class="qt-head">
      <div><div class="qt-title">${esc(r && r.server ? `${r.server.name} ${r.server.version || ''}` : j.target)}</div>
        <div class="qt-sub"><span class="qt-chip ${qtSt(j.status)}">${esc(j.status)}</span> ${esc(j.target)} · ${(j.cases || []).length || '…'} prompts × ${j.repeats} repeats × ${(j.configs || []).length} configuration(s), ${j.concurrency} at a time · ${esc(qtWhen(j.createdAt))}</div></div>
      <div class="qt-actions">
        ${live ? '<button class="btn ghost sm" id="mpStop">Stop</button>' : ''}
        ${r ? `<a class="btn sm" href="/api/mcpprompt/${esc(j.id)}/report.md" download>Report (Markdown)</a><a class="btn sm" href="/api/mcpprompt/${esc(j.id)}/report.csv" download>All conversations (CSV)</a><button class="btn sm" id="mpAgain" type="button">Run again</button>` : ''}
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
        models: v('mpModels'), systems: [v('mpSys1'), v('mpSys2')], allowTools: v('mpAllow'), confirmTestServer: document.getElementById('mpConfirm').checked, judge: document.getElementById('mpJudge').checked }) });
      document.getElementById('mpTok').value = '';
      MP_SEL = r.id; await mpLoad(); mpOpen(r.id);
    } catch (x) { err.textContent = x.message; err.hidden = false; } finally { btn.disabled = false; }
  };
})();
