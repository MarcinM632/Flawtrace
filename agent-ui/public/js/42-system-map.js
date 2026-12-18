// QA Agents UI: System map. Klasyczny skrypt: wszystkie pliki z js/ dzielą jeden zakres globalny i ładują się po kolei.
/* One picture of how a task is tested here: the Full test flow, the agents and their skills, the kinds of testing and
   where it sits in development. Everything comes from /api/system-map (lib/system-map.js), read from the code and this
   install, so the page shows the state the app is in now. The user's draft of the process and the mock run are in
   43-system-map-draft.js; this file draws the board for both. */
let SM = null, SM_SEL = 'static', SM_VIEW = 'current', SM_TAB = 'flow';
/** The mock run on the board: status and note per step, null when no run is shown. */
let SM_RUN = null;
const smAgo = (t) => {
  if (!t) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago';
};
const SM_KIND = { input: 'Context', agent: 'Agent', system: 'No model', check: 'Automatic check', quality: 'Second agent', human: 'You', output: 'Result' };
const SM_ICON = { input: 'i-layers', agent: 'i-chip', system: 'i-gauge', check: 'i-gauge', quality: 'i-shield', human: 'i-check', output: 'i-inbox' };
const SM_RUNS = { done: 'done', failed: 'failed', cancelled: 'cancelled', running: 'running', queued: 'queued' };
const SM_STATE = { done: 'Done', failed: 'Failed', paused: 'Paused', waiting: 'Waits for you', skipped: 'Skipped', notReached: 'Not reached', checking: 'Checking', running: 'Running' };
const SM_DOT = { done: 'ok', failed: 'bad', paused: 'warn', waiting: 'warn', checking: 'warn', running: 'warn', skipped: 'muted', notReached: 'muted' };
const smAgent = (k) => (SM.agents || []).find((a) => a.key === k);
const smChip = (k) => { const a = smAgent(k); return a ? `<span class="smap-ag${a.available ? '' : ' off'}" title="${esc(a.available ? a.role : a.reason)}"><span class="st-dot ${a.available ? 'ok' : 'muted'}"></span>${esc(a.label)}</span>` : ''; };
const smPlural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const smIcon = (kind) => `<svg width="12" height="12" aria-hidden="true"><use href="#${SM_ICON[kind] || 'i-chip'}"/></svg>`;
const firstSentenceUi = (t) => { const m = /^(.+?[.!?])(\s|$)/.exec(String(t || '')); return m ? m[1] : String(t || ''); };
/** The nodes of the process on show: the current one, or the user's draft laid into it. */
const smNodes = () => (SM_VIEW === 'draft' && SM.draftFlow ? SM.draftFlow.nodes : SM.flow);
const smDraftOn = () => SM_VIEW === 'draft';

async function loadSystemMap() {
  const root = $('#smapRoot');
  if (!root) return;
  if (!SM) $('#smapSum').textContent = 'Reading the agents, skills and sources…';
  // Coming back to the tab starts from a still board: a mock run left playing in the background is stopped.
  if (typeof smRunClear === 'function') smRunClear();
  try { SM = await api('/api/system-map'); }
  catch (e) { $('#smapSum').innerHTML = `<span class="smap-err">${esc(e.message)}</span> <button type="button" class="btn sm" id="smapRetry">Retry</button>`; $('#smapRetry').onclick = loadSystemMap; return; }
  smRender();
}

function smRender() {
  const s = SM.summary;
  $('#smapSum').innerHTML = [
    `${smPlural(s.agents, 'agent', 'agents')}, ${s.ready} ready to run`,
    smPlural(s.skills, 'skill', 'skills'),
    s.sources ? `${s.sources} of 4 sources connected` : `no sources connected yet (<a href="#sources" data-tab-link="sources">Sources</a>)`,
    s.fullTests ? `${smPlural(s.fullTests, 'Full test', 'Full tests')}, the last ${smAgo(s.lastFullTest)}` : 'no Full test run yet',
  ].join('<span class="smap-sep">·</span>');
  smRenderViewSwitch(); smRenderFlow(); smRenderDetail();
  if (typeof smRunRender === 'function') smRunRender();
  smRenderAgents(); smRenderTesting(); smRenderLoop();
}

/* ---- tabs ---- */
function smShowTab(t) {
  SM_TAB = t;
  document.querySelectorAll('#smapTabs [data-smt]').forEach((b) => { const on = b.dataset.smt === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
  document.querySelectorAll('#smapRoot [data-smp]').forEach((p) => { p.hidden = p.dataset.smp !== t; });
}

/* ---- 1. the flow ---- */
function smRenderViewSwitch() {
  document.querySelectorAll('#smapView [data-view]').forEach((b) => { const on = b.dataset.view === SM_VIEW; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  const n = SM.changes || 0;
  $('#smapChanges').textContent = n ? String(n) : '';
  $('#smapChanges').hidden = !n;
  $('#smapDraftBar').hidden = !smDraftOn();
  const lost = (SM.draftFlow && SM.draftFlow.orphans) || [];
  $('#smapFlowSub').textContent = smDraftOn()
    ? 'Your draft: add steps with +, take optional ones out, then play it with a mock run. Steps marked "runs in Full test" run there when you add them to a test; the rest is a design.'
      + (lost.length ? ` Not shown, their place is no longer on the board: ${lost.join(', ')}. The next change to the draft leaves them out.` : '')
    : 'The Full test as it runs now, left to right. Pick a step to see what it does, who runs it and with which skills.';
}
function smRenderFlow() {
  const nodes = smNodes();
  const cols = [];
  for (const n of nodes) if (n.col != null) (cols[n.col] = cols[n.col] || []).push(n);
  // Bands: one label over each run of columns of the same stage.
  const bands = [];
  cols.forEach((c, i) => { const st = (c && c[0] && c[0].stage) || ''; const last = bands[bands.length - 1]; if (last && last.st === st) last.to = i; else bands.push({ st, from: i, to: i }); });
  const draft = smDraftOn();
  const passed = (i) => SM_RUN && cols[i] && cols[i].some((n) => SM_RUN.state[n.id] && SM_RUN.state[n.id] !== 'notReached');
  const body = cols.map((list, i) => {
    const gate = list.find((n) => n.gate && !n.off);
    const mini = list.filter((n) => n.kind === 'system'), full = list.filter((n) => n.kind !== 'system');
    const plus = draft && i ? `<button type="button" class="smap-plus" data-smadd="after" data-target="${esc(cols[i - 1][0].id)}" title="Add a step after ${esc(cols[i - 1][0].name)}" aria-label="Add a step after ${esc(cols[i - 1][0].name)}">+</button>` : '';
    return `<div class="smap-col${i ? ' join' : ''}${passed(i) ? ' passed' : ''}" style="grid-column:${i + 1}">
      <div class="smap-gate"><span class="smap-no">${i + 1}</span><span>${gate ? esc(gate.gate) : ''}</span></div>
      <div class="smap-stack">${plus}${mini.map(smMini).join('')}${full.map(smNode).join('')}
        ${draft ? `<button type="button" class="smap-with" data-smadd="with" data-target="${esc(list[0].id)}">+ alongside</button>` : ''}</div></div>`;
  }).join('');
  const end = draft ? `<div class="smap-col join smap-endcol" style="grid-column:${cols.length + 1}"><div class="smap-gate"></div><div class="smap-stack"><button type="button" class="smap-addend" data-smadd="after" data-target="${esc(cols[cols.length - 1][0].id)}">+ Add a step at the end</button></div></div>` : '';
  const colOf = (id) => { const n = nodes.find((x) => x.id === id && x.col != null); return n ? n.col : null; };
  const span = nodes.filter((n) => n.span).map((n) => {
    // The draft's columns come from the server (spanCols); the current process has fixed ones.
    const a = n.spanCols ? n.spanCols[0] : colOf(n.span[0]) ?? 1, b = n.spanCols ? Math.max(a, n.spanCols[1]) : colOf(n.span[1]) ?? Math.max(a, cols.length - 3);
    const rs = SM_RUN && SM_RUN.state[n.id];
    return `<button type="button" class="smap-vband${SM_SEL === n.id ? ' on' : ''}${n.ready ? '' : ' off'}${rs ? ' run-' + rs : ''}" data-smap="${esc(n.id)}" aria-pressed="${SM_SEL === n.id}" style="grid-column:${a + 1}/${b + 2}">
      <span class="st-dot ${rs ? SM_DOT[rs] : n.ready ? 'ok' : 'muted'}"></span><b>${esc(n.name)}</b><span>${esc(rs && SM_RUN.note[n.id] ? SM_RUN.note[n.id] : firstSentenceUi(n.what))}</span>${n.skills ? `<span class="smap-n">${smPlural(n.skills, 'skill', 'skills')}</span>` : ''}</button>`;
  }).join('');
  const total = cols.length + (draft ? 1 : 0);
  $('#smapFlow').style.setProperty('--sm-cols', String(total));
  $('#smapFlow').innerHTML = bands.map((b) => `<div class="smap-band" style="grid-column:${b.from + 1}/${b.to + 2}">${esc(b.st)}</div>`).join('') + body + end + span;
  smRenderLegend();
}
/** Classes and the state line of a node: its mock-run state when a run is shown, else its readiness. */
function smNodeState(n) {
  const rs = SM_RUN && SM_RUN.state[n.id];
  if (rs) return { cls: ' run-' + rs, dot: SM_DOT[rs], text: SM_STATE[rs] || rs };
  if (n.off) return { cls: ' gone', dot: 'muted', text: 'Taken out in your draft' };
  if (n.custom) { const r = (SM.runnable || {})[n.id]; return { cls: '', dot: r && r.runs ? 'ok' : 'muted', text: r && r.runs ? 'Proposed · runs in Full test' : 'Proposed · design only' }; }
  return { cls: n.ready ? '' : ' off', dot: n.ready ? 'ok' : 'muted', text: n.ready ? (n.optional ? 'Optional' : 'Ready') : (n.reason || 'Not available') };
}
function smMini(n) {
  const st = smNodeState(n);
  return `<button type="button" class="smap-mini${SM_SEL === n.id ? ' on' : ''}${st.cls}" data-smap="${esc(n.id)}" aria-pressed="${SM_SEL === n.id}" title="${esc(n.what)}">
    <span class="st-dot ${st.dot}"></span><b>${esc(n.name)}</b><span>${SM_RUN && SM_RUN.state[n.id] ? esc(st.text) : n.ready ? 'no model' : esc(n.reason || '')}</span></button>`;
}
function smNode(n) {
  const names = (n.agents || []).map((k) => (smAgent(k) || {}).label).filter(Boolean);
  const who = n.kind === 'human' ? 'You' : n.kind === 'input' ? 'Read by every agent' : n.newAgent ? 'A new agent: ' + n.newAgent : names.join(' · ') || (n.custom && n.kind === 'agent' ? 'A new agent' : 'The app, no model');
  const st = smNodeState(n);
  return `<button type="button" class="smap-node k-${n.kind}${n.custom ? ' custom' : ''}${st.cls}${SM_SEL === n.id ? ' on' : ''}" data-smap="${esc(n.id)}" aria-pressed="${SM_SEL === n.id}">
    <span class="smap-kind">${smIcon(n.kind)}${SM_KIND[n.kind] || ''}${n.skills ? `<span class="smap-n">${smPlural(n.skills, 'skill', 'skills')}</span>` : ''}</span>
    <b>${esc(n.name)}</b>
    <span class="smap-who">${esc(who)}</span>
    <span class="smap-state"><span class="st-dot ${st.dot}"></span><span class="smap-r">${esc(st.text)}</span></span>
  </button>`;
}
function smRenderLegend() {
  const items = [['agent', 'Agent'], ['system', 'No model'], ['human', 'You decide'], ['output', 'Result']].map(([k, l]) => `<span class="smap-lg k-${k}">${smIcon(k)}${l}</span>`);
  if (smDraftOn()) items.push('<span class="smap-lg lg-custom">Proposed</span>', '<span class="smap-lg lg-gone">Taken out</span>');
  if (SM_RUN) items.push(...['done', 'failed', 'waiting', 'skipped'].map((s) => `<span class="smap-lg"><span class="st-dot ${SM_DOT[s]}"></span>${SM_STATE[s]}</span>`));
  $('#smapLegend').innerHTML = items.join('');
}

function smRenderDetail() {
  if (typeof smEditing === 'function' && smEditing()) return smRenderEditor();
  const nodes = smNodes();
  const n = nodes.find((x) => x.id === SM_SEL) || nodes[0];
  const ags = (n.agents || []).map(smAgent).filter(Boolean);
  const seen = new Set();
  const skills = n.custom
    ? (n.skillNames || []).map((name) => smSkillInfo(name))
    : ags.flatMap((a) => a.skills).filter((k) => { const id = k.from + '/' + k.name; if (seen.has(id)) return false; seen.add(id); return true; });
  const last = ags.map((a) => a.last && { a, ...a.last }).filter(Boolean).sort((x, y) => y.at - x.at)[0];
  const src = n.id === 'sources' ? SM.sources : null;
  const rs = SM_RUN && SM_RUN.state[n.id];
  const draftActions = smDraftOn()
    ? n.custom ? `<div class="smap-d-act"><button type="button" class="btn sm" data-smedit="${esc(n.id)}">Edit step</button><button type="button" class="btn sm ghost" data-smdel="${esc(n.id)}">Remove from the draft</button></div>`
      : n.canOff ? `<div class="smap-d-act"><button type="button" class="btn sm" data-smoff="${esc(n.id)}">${n.off ? 'Put it back in the draft' : 'Take it out of the draft'}</button><span class="muted-note">${n.off ? 'Taken out in your draft.' : 'You can choose not to run it in Full test, so a draft may leave it out.'}</span></div>`
      : `<div class="smap-d-act"><span class="muted-note">Every test goes through this step, so a draft keeps it.</span></div>`
    : '';
  $('#smapDetail').innerHTML = `
    <div class="smap-d-h"><span class="smap-d-kind">${smIcon(n.kind)}${SM_KIND[n.kind] || ''}</span><h3>${esc(n.name)}</h3>${n.custom ? '<span class="pill">Proposed</span>' : n.optional ? '<span class="pill">Optional</span>' : ''}</div>
    ${n.gate ? `<p class="smap-d-gate">${esc(n.gate)}</p>` : ''}
    ${rs ? `<p class="smap-d-run"><span class="st-dot ${SM_DOT[rs]}"></span><b>Mock run: ${esc(SM_STATE[rs] || rs)}.</b> ${esc(SM_RUN.note[n.id] || '')}</p>` : ''}
    <p>${esc(n.what || (n.custom ? 'No description yet.' : ''))}</p>
    ${n.custom ? smRunsLine(n) : ''}
    <dl class="smap-io"><dt>Gets</dt><dd>${esc(n.gets || '—')}</dd><dt>Hands on</dt><dd>${esc(n.gives || '—')}</dd>
      ${n.custom ? `<dt>Runs it</dt><dd>${esc(n.kind === 'human' ? 'You' : n.newAgent ? 'A new agent: ' + n.newAgent : ags.length ? ags.map((a) => a.label).join(', ') : n.kind === 'agent' ? 'A new agent' : 'The app, no model')}</dd>${n.stopsOnFail ? '<dt>On failure</dt><dd>Stops the test</dd>' : ''}` : ''}</dl>
    ${src ? `<ul class="smap-src">${[['Jira', src.jira], ['Confluence', src.confluence], ['Repositories', src.repos], ['API endpoints', src.endpoints], ['Knowledge files', src.knowledge]].map(([l, v]) => `<li><span class="st-dot ${v ? 'ok' : 'muted'}"></span>${l}<span>${v === true ? 'connected' : v ? v : 'not connected'}</span></li>`).join('')}</ul>` : ''}
    ${!n.custom && !n.ready && n.reason ? `<p class="smap-why"><span class="st-dot muted"></span>${esc(String(n.reason).replace(/\.$/, ""))}. <a href="#sources" data-tab-link="sources">Open Sources</a></p>` : ''}
    ${!n.custom && ags.length ? `<div class="smap-d-sec"><h4>Runs it</h4><div class="smap-ags">${n.agents.map(smChip).join('')}</div></div>` : ''}
    ${(n.standIns || []).length ? `<div class="smap-d-sec"><h4>Can stand in</h4><div class="smap-ags">${n.standIns.map(smChip).join('')}</div><p class="muted-note">Chosen per test or per address in Full test.</p></div>` : ''}
    ${skills.length ? `<div class="smap-d-sec"><h4>Skills</h4><ul class="smap-skills">${skills.map((k) => `<li><code>${esc(k.name)}</code><span>${esc(k.description || k.title || '')}</span></li>`).join('')}</ul></div>` : ''}
    ${!n.custom && ags.length ? `<div class="smap-d-sec"><h4>Last run</h4><p class="muted-note">${last ? `${esc(last.a.label)}, ${smAgo(last.at)}, ${esc(SM_RUNS[last.status] || last.status || '')}${last.runs ? ' · ' + smPlural(last.runs, 'run', 'runs') + ' in total' : ''}` : 'No runs yet.'}</p></div>` : ''}
    ${draftActions}
    ${n.tab && !smDraftOn() ? `<a href="#${esc(n.tab)}" data-tab-link="${esc(n.tab)}" class="btn sm">Open ${esc(n.name)}</a>` : ''}`;
}
/** Whether a draft step can run in a Full test, and why not. */
/* When a step of the draft runs in a Full test. A step placed alongside a phase reads that phase's report, so it runs right after it; only beside the tracks do steps run at the same time. */
const SM_WHEN = { start: 'before the static review', static: 'right after the static review', whitebox: 'right after the whitebox', analysis: 'right after the test analysis', design: 'right after the test design', execute: 'at the same time as the API and UI tracks', confirm: 'after you confirm the results' };
function smRunsLine(n) {
  const r = (SM.runnable || {})[n.id];
  if (!r) return '';
  return r.runs
    ? `<p class="smap-why"><span class="st-dot ok"></span>Runs in a Full test when you tick "Add the steps of my process draft" there, ${esc(SM_WHEN[r.slot] || 'in its place')}. Agent steps are paid for like any phase. <a href="#fulltest" data-tab-link="fulltest">Open Full test</a></p>`
    : `<p class="smap-why"><span class="st-dot muted"></span>A design only, not run in a Full test: ${esc(r.why)}.</p>`;
}
/** A skill of the library by name, for steps of the draft. */
function smSkillInfo(name) {
  for (const a of SM.agents || []) { const k = a.skills.find((x) => x.name === name); if (k) return k; }
  return { name, description: '' };
}

/* ---- 2. agents ---- */
function smRenderAgents() {
  const html = SM.groups.map((g) => {
    const list = SM.agents.filter((a) => a.group === g.id);
    if (!list.length) return '';
    return `<div class="smap-grp"><h3>${esc(g.title)}</h3><div class="smap-cards">${list.map((a) => {
      const own = a.skills.filter((k) => k.from === 'own'), shared = a.skills.filter((k) => k.from !== 'own');
      const chip = (k) => `<span class="smap-skill" title="${esc(k.description || k.title)}">${esc(k.name)}</span>`;
      return `<article class="smap-card${a.available ? '' : ' off'}">
        <header><span class="st-dot ${a.available ? 'ok' : 'muted'}"></span><b>${esc(a.label)}</b>${a.last ? `<span class="smap-last">${smAgo(a.last.at)}</span>` : ''}</header>
        <p>${esc(a.role)}</p>
        ${a.available ? '' : `<p class="smap-why">${esc(a.reason)}</p>`}
        ${a.skills.length ? `<div class="smap-skillrow">${own.map(chip).join('')}${shared.length ? `<span class="smap-from">${esc(shared[0].from)}</span>${shared.map(chip).join('')}` : ''}</div>` : ''}
        <footer class="mono">${esc(a.instructions)}</footer>
      </article>`;
    }).join('')}</div></div>`;
  }).join('');
  $('#smapAgents').innerHTML = html;
  $('#smapFoundation').innerHTML = `<h3>What every agent stands on</h3><div class="smap-found">${SM.foundation.map((f) => `
    <div class="smap-f"><b>${esc(f.name)}</b><span>${esc(f.detail)}</span>${f.path ? `<code>${esc(f.path)}</code>` : f.tab ? `<a href="#${esc(f.tab)}" data-tab-link="${esc(f.tab)}">Open Structure</a>` : ''}</div>`).join('')}</div>`;
}

/* ---- 3. kinds of testing ---- */
function smRenderTesting() {
  $('#smapTesting').innerHTML = `<div class="tbl-wrap"><table class="tbl smap-tbl"><thead><tr><th>Testing</th><th>When</th><th>Who</th><th>What proves it</th><th>What it becomes</th></tr></thead><tbody>${SM.testing.map((t) => `
    <tr><td>${esc(t.type)}</td><td>${esc(t.level)}</td><td><div class="smap-ags">${t.who.map((w) => smChip(w.key)).join('')}</div></td><td>${esc(t.proof)}</td><td>${esc(t.becomes)}</td></tr>`).join('')}</tbody></table></div>`;
}

/* ---- 4. development loop ---- */
function smRenderLoop() {
  $('#smapLoop').innerHTML = `<ol class="smap-loop">${SM.loop.map((l) => {
    const st = l.on === undefined ? '' : l.on ? '<span class="smap-on"><span class="st-dot ok"></span>connected</span>' : `<span class="smap-on off"><span class="st-dot muted"></span>${esc(l.off)}</span>`;
    return `<li><a href="#${esc(l.tab)}" data-tab-link="${esc(l.tab)}"><b>${esc(l.name)}</b><span>${esc(l.detail)}</span>${st}</a></li>`;
  }).join('')}</ol><p class="muted-note smap-back">Then the next ticket: what the registry and the metrics show aims the next review.</p>`;
}

{
  const root = $('#smapRoot');
  if (root) {
    root.addEventListener('click', (e) => {
      const t = /** @type {HTMLElement} */ (e.target);
      const tab = t.closest('[data-smt]');
      if (tab) return smShowTab(/** @type {HTMLElement} */ (tab).dataset.smt);
      if (!SM) return;
      const view = t.closest('#smapView [data-view]');
      if (view) { SM_VIEW = /** @type {HTMLElement} */ (view).dataset.view; if (typeof smEditClose === 'function') smEditClose(); if (typeof smRunClear === 'function') smRunClear(); smRenderViewSwitch(); smRenderFlow(); smRenderDetail(); if (typeof smRunRender === 'function') smRunRender(); return; }
      if (typeof smDraftClick === 'function' && smDraftClick(t)) return;
      const b = t.closest('[data-smap]');
      if (!b) return;
      if (typeof smEditClose === 'function') smEditClose();
      SM_SEL = /** @type {HTMLElement} */ (b).dataset.smap;
      smRenderFlow(); smRenderDetail();
      const d = $('#smapDetail'); if (d && d.getBoundingClientRect().top > innerHeight - 120) d.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    $('#smapTabs').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const tabs = [...document.querySelectorAll('#smapTabs [data-smt]')];
      const i = tabs.findIndex((x) => x.classList.contains('on'));
      const next = /** @type {HTMLElement} */ (tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]);
      smShowTab(next.dataset.smt); next.focus();
    });
  }
}
