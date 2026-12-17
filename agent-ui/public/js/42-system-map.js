// QA Agents UI: System map. Klasyczny skrypt: wszystkie pliki z js/ dzielą jeden zakres globalny i ładują się po kolei.
/* One picture of how a task is tested here: the Full test flow, the agents and their skills, the kinds of testing and
   where it sits in development. Everything comes from /api/system-map (lib/system-map.js), read from the code and this
   install, so the page shows the state the app is in now. */
let SM = null, SM_SEL = 'static';
const smAgo = (t) => {
  if (!t) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago';
};
const SM_KIND = { input: 'Context', agent: 'Agent', system: 'No model', quality: 'Second agent', human: 'You', output: 'Result' };
const SM_RUN = { done: 'done', failed: 'failed', cancelled: 'cancelled', running: 'running', queued: 'queued' };
const smAgent = (k) => (SM.agents || []).find((a) => a.key === k);
const smChip = (k) => { const a = smAgent(k); return a ? `<span class="smap-ag${a.available ? '' : ' off'}" title="${esc(a.available ? a.role : a.reason)}"><span class="st-dot ${a.available ? 'ok' : 'muted'}"></span>${esc(a.label)}</span>` : ''; };
const smPlural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

async function loadSystemMap() {
  const root = $('#smapRoot');
  if (!root) return;
  if (!SM) root.querySelector('#smapSum').textContent = 'Reading the agents, skills and sources…';
  try { SM = await api('/api/system-map'); }
  catch (e) { $('#smapSum').innerHTML = `<span class="smap-err">${esc(e.message)}</span> <button type="button" class="btn sm" id="smapRetry">Retry</button>`; $('#smapRetry').onclick = loadSystemMap; return; }
  smRender();
}

function smRender() {
  const s = SM.summary;
  const srcN = s.sources;
  $('#smapSum').innerHTML = [
    `${smPlural(s.agents, 'agent', 'agents')}, ${s.ready} ready to run`,
    smPlural(s.skills, 'skill', 'skills'),
    srcN ? `${srcN} of 4 sources connected` : `no sources connected yet (<a href="#sources" data-tab-link="sources">Sources</a>)`,
    s.fullTests ? `${smPlural(s.fullTests, 'Full test', 'Full tests')}, the last ${smAgo(s.lastFullTest)}` : 'no Full test run yet',
  ].join('<span class="smap-sep">·</span>');
  smRenderFlow(); smRenderDetail(); smRenderAgents(); smRenderTesting(); smRenderLoop();
}

/* ---- 1. the flow ---- */
/** @type {Array<[number, number, string]>} */
const SM_BANDS = [[0, 0, 'Prepare'], [1, 2, 'Review'], [3, 4, 'Design'], [5, 5, 'Run'], [6, 6, 'Check'], [7, 7, 'After']];
function smRenderFlow() {
  const cols = [];
  for (const n of SM.flow) if (n.col != null) (cols[n.col] = cols[n.col] || []).push(n);
  const bands = SM_BANDS.map(([a, b, t]) => `<div class="smap-band" style="grid-column:${a + 1}/${b + 2}">${t}</div>`).join('');
  const body = cols.map((list, i) => {
    const gate = list.find((n) => n.gate);
    // The execution column: the environment check is a small step on top, the two tracks under it.
    const mini = list.filter((n) => n.kind === 'system'), full = list.filter((n) => n.kind !== 'system');
    return `<div class="smap-col${i ? ' join' : ''}" style="grid-column:${i + 1}">
      <div class="smap-gate">${gate ? esc(gate.gate) : ''}</div>
      <div class="smap-stack">${mini.map(smMini).join('')}${full.map(smNode).join('')}</div></div>`;
  }).join('');
  const band = SM.flow.filter((n) => n.band).map((n) => `<button type="button" class="smap-vband${SM_SEL === n.id ? ' on' : ''}${n.ready ? '' : ' off'}" data-smap="${esc(n.id)}" aria-pressed="${SM_SEL === n.id}" style="grid-column:${n.band[0] + 1}/${n.band[1] + 2}">
      <span class="st-dot ${n.ready ? 'ok' : 'muted'}"></span><b>${esc(n.name)}</b><span>${esc(firstSentenceUi(n.what))}</span>${n.skills ? `<span class="smap-n">${smPlural(n.skills, 'skill', 'skills')}</span>` : ''}</button>`).join('');
  $('#smapFlow').style.setProperty('--sm-cols', String(cols.length));
  $('#smapFlow').innerHTML = bands + body + band;
}
const firstSentenceUi = (t) => { const m = /^(.+?[.!?])(\s|$)/.exec(String(t || '')); return m ? m[1] : String(t || ''); };
function smMini(n) {
  return `<button type="button" class="smap-mini${SM_SEL === n.id ? ' on' : ''}${n.ready ? '' : ' off'}" data-smap="${esc(n.id)}" aria-pressed="${SM_SEL === n.id}" title="${esc(n.what)}">
    <span class="st-dot ${n.ready ? 'ok' : 'muted'}"></span><b>${esc(n.name)}</b><span>${n.ready ? 'no model' : esc(n.reason || '')}</span></button>`;
}
function smNode(n) {
  const names = (n.agents || []).map((k) => (smAgent(k) || {}).label).filter(Boolean);
  const who = n.kind === 'human' ? 'You' : n.kind === 'input' ? 'Read by every agent' : names.join(' · ') || 'The app, no model';
  const state = n.ready ? (n.optional ? 'Optional' : 'Ready') : esc(n.reason || 'Not available');
  return `<button type="button" class="smap-node k-${n.kind}${n.ready ? '' : ' off'}${SM_SEL === n.id ? ' on' : ''}" data-smap="${esc(n.id)}" aria-pressed="${SM_SEL === n.id}">
    <span class="smap-kind">${SM_KIND[n.kind] || ''}${n.skills ? `<span class="smap-n">${smPlural(n.skills, 'skill', 'skills')}</span>` : ''}</span>
    <b>${esc(n.name)}</b>
    <span class="smap-who">${esc(who)}</span>
    <span class="smap-state"><span class="st-dot ${n.ready ? 'ok' : 'muted'}"></span><span class="smap-r">${state}</span></span>
  </button>`;
}
function smRenderDetail() {
  const n = SM.flow.find((x) => x.id === SM_SEL) || SM.flow[0];
  const ags = (n.agents || []).map(smAgent).filter(Boolean);
  const seen = new Set();
  const skills = ags.flatMap((a) => a.skills).filter((k) => { const id = k.from + '/' + k.name; if (seen.has(id)) return false; seen.add(id); return true; });
  const last = ags.map((a) => a.last && { a, ...a.last }).filter(Boolean).sort((x, y) => y.at - x.at)[0];
  const src = n.id === 'sources' ? SM.sources : null;
  $('#smapDetail').innerHTML = `
    <div class="smap-d-main">
      <div class="smap-d-h"><h3>${esc(n.name)}</h3>${n.optional ? '<span class="pill">Optional</span>' : ''}${n.gate ? `<span class="smap-d-gate">${esc(n.gate)}</span>` : ''}</div>
      <p>${esc(n.what)}</p>
      <dl class="smap-io"><dt>Gets</dt><dd>${esc(n.gets)}</dd><dt>Hands on</dt><dd>${esc(n.gives)}</dd></dl>
      ${src ? `<ul class="smap-src">${[['Jira', src.jira], ['Confluence', src.confluence], ['Repositories', src.repos], ['API endpoints', src.endpoints], ['Knowledge files', src.knowledge]].map(([l, v]) => `<li><span class="st-dot ${v ? 'ok' : 'muted'}"></span>${l}<span>${v === true ? 'connected' : v ? v : 'not connected'}</span></li>`).join('')}</ul>` : ''}
      ${!n.ready && n.reason ? `<p class="smap-why"><span class="st-dot muted"></span>${esc(n.reason)}. <a href="#sources" data-tab-link="sources">Open Sources</a></p>` : ''}
    </div>
    <div class="smap-d-side">
      ${ags.length ? `<div class="smap-d-sec"><h4>Runs it</h4><div class="smap-ags">${n.agents.map(smChip).join('')}</div></div>` : ''}
      ${(n.standIns || []).length ? `<div class="smap-d-sec"><h4>Can stand in</h4><div class="smap-ags">${n.standIns.map(smChip).join('')}</div><p class="muted-note">Chosen per test or per address in Full test.</p></div>` : ''}
      ${skills.length ? `<div class="smap-d-sec"><h4>Skills</h4><ul class="smap-skills">${skills.map((k) => `<li><code>${esc(k.name)}</code><span>${esc(k.description || k.title)}</span></li>`).join('')}</ul></div>` : ''}
      ${ags.length ? `<div class="smap-d-sec"><h4>Last run</h4><p class="muted-note">${last ? `${esc(last.a.label)}, ${smAgo(last.at)}, ${esc(SM_RUN[last.status] || last.status || '')}${last.runs ? ' · ' + smPlural(last.runs, 'run', 'runs') + ' in total' : ''}` : 'No runs yet.'}</p></div>` : ''}
      ${n.tab ? `<a href="#${esc(n.tab)}" data-tab-link="${esc(n.tab)}" class="btn sm">Open ${esc(n.name)}</a>` : ''}
    </div>`;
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
    <div class="smap-f"><b>${esc(f.name)}</b><span>${esc(f.detail)}</span>${f.path ? `<code>${esc(f.path)}</code>` : f.tab ? `<a href="#${f.tab}" data-tab-link="${f.tab}">Open Structure</a>` : ''}</div>`).join('')}</div>`;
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
  if (root) root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-smap]');
    if (!b || !SM) return;
    SM_SEL = b.dataset.smap;
    smRenderFlow(); smRenderDetail();
    const d = $('#smapDetail'); if (d && d.getBoundingClientRect().top > innerHeight - 120) d.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}
