// QA Agents UI: System map, the user's draft of the process and the mock run. Klasyczny skrypt (wspólny zakres globalny),
// ładuje się po 42-system-map.js i korzysta z jego stanu (SM, SM_VIEW, SM_SEL, SM_RUN) i funkcji rysujących.
/* The draft is a design: the user adds steps, takes optional ones out and plays a task through it with a mock run.
   Editing runs nothing; steps something can run are added to a Full test when the tester ticks them there (lib/process-draft.js
   runnable(), lib/pipeline.js). "Copy as proposal" turns the draft into markdown for a ticket or a plan. The server
   checks and keeps the draft (lib/process-draft.js) and plays the mock run by the pipeline's rules (lib/process-sim.js). */

/* ---------- the draft ---------- */
/** The step being added or edited, or null. */
let SM_EDIT = null;
const smEditing = () => !!SM_EDIT;
const smEditClose = () => { SM_EDIT = null; };
const SM_KINDS = [['agent', 'Agent step'], ['check', 'Automatic check'], ['human', 'Your decision'], ['output', 'Result']];
/** Ready-made steps a team often adds. Each opens the editor filled in; nothing is saved until Save. */
const SM_IDEAS = [
  { name: 'Accessibility check', kind: 'check', agent: 'uitest', skills: ['ui-evidence'], place: 'with', target: 'ui',
    what: 'Checks the pages the UI track visits for accessibility: labels, contrast, keyboard use, focus order.', gets: 'The pages and screenshots of the UI track.', gives: 'Accessibility findings with the element and the rule.' },
  { name: 'Contract check against the API spec', kind: 'check', agent: 'qamcp', skills: ['evidence-from-calls'], place: 'with', target: 'api',
    what: 'Compares every response the API track gets with the OpenAPI contract: fields, types, status codes.', gets: 'The call log of the API track and the API specification from Sources.', gives: 'Mismatches between the API and its contract.' },
  { name: 'Security quick scan', kind: 'agent', agent: 'pentest', skills: ['owasp-sweep', 'proof-and-retest'], place: 'with', target: 'api',
    what: 'A short OWASP sweep of the endpoints this change touches, inside the stated limits.', gets: 'The endpoints of the change.', gives: 'Security findings with the call that proves each.', stopsOnFail: false },
  { name: 'Performance smoke', kind: 'check', agent: '', place: 'with', target: 'api',
    what: 'Times the main calls of the change against a budget the team sets.', gets: 'The calls of the change.', gives: 'Calls slower than the budget.' },
  { name: 'Exploratory session', kind: 'agent', agent: 'uitest', skills: ['ui-flow-verification'], place: 'after', target: 'design',
    what: 'Explores the area around the change without a script, to find what the designed checks did not think of.', gets: 'The page address and the design.', gives: 'Findings outside the designed checks.' },
  { name: 'Product owner sign-off', kind: 'human', place: 'after', target: 'confirm', gate: 'The product owner accepts the result',
    what: 'Someone from the product side reads the result and accepts it or sends it back.', gets: 'The confirmed results.', gives: 'Accepted, or back to development with a reason.', stopsOnFail: true },
  { name: 'Release note', kind: 'output', place: 'with', target: 'docs',
    what: 'Writes the release note of the change from the confirmed results.', gets: 'The whole case.', gives: 'A release note.' },
];

function smEditOpen(step, isNew) {
  SM_EDIT = { isNew, step: { kind: 'agent', place: 'after', agent: '', newAgent: '', skills: [], what: '', gets: '', gives: '', gate: '', stopsOnFail: false, ...step } };
  smRenderDetail();
  const d = $('#smapDetail'); if (d) { d.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); const f = /** @type {HTMLInputElement|null} */ (d.querySelector('#smeName')); if (f) f.focus(); }
}
/** Steps a new or edited step may be placed by: base steps on the board, and draft steps saved before it. */
function smTargets(editId) {
  const steps = (SM.draft && SM.draft.steps) || [];
  const upTo = editId ? steps.findIndex((s) => s.id === editId) : steps.length;
  const allowed = new Set(steps.slice(0, upTo < 0 ? steps.length : upTo).map((s) => s.id));
  return smNodes().filter((n) => n.col != null && (!n.custom || allowed.has(n.id))).sort((a, b) => a.col - b.col);
}
function smRenderEditor() {
  const s = SM_EDIT.step;
  // An agent step with no agent chosen yet is a new agent; the select must not silently pick the first one.
  if (s.kind === 'agent' && !s.agent) s.agent = 'new';
  const agents = (SM.agents || []).filter((a) => a.key !== 'verifier');
  const showAgent = s.kind === 'agent' || s.kind === 'check';
  const lib = new Map();
  for (const a of SM.agents || []) for (const k of a.skills) if (!lib.has(k.name)) lib.set(k.name, k);
  const skillList = [...lib.values()].sort((a, b) => a.name.localeCompare(b.name));
  const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`;
  $('#smapDetail').innerHTML = `
    <form class="smap-edit" id="smapEdit" novalidate>
      <div class="smap-d-h"><h3>${SM_EDIT.isNew ? 'New step' : 'Edit step'}</h3><span class="pill">Draft</span></div>
      <p class="muted-note">Saving changes your draft, not a test already running. A step runs in a Full test only when you add the draft there.</p>
      <label class="smap-f1"><span>Name</span><input id="smeName" maxlength="60" value="${esc(s.name || '')}" placeholder="e.g. Accessibility check" required></label>
      <div class="smap-f2">
        <label><span>Kind</span><select id="smeKind">${SM_KINDS.map(([v, l]) => opt(v, l, s.kind)).join('')}</select></label>
        <label><span>Place it</span><div class="smap-inline"><select id="smePlace">${opt('after', 'After', s.place)}${opt('with', 'Alongside', s.place)}</select>
          <select id="smeTarget">${smTargets(SM_EDIT.isNew ? '' : s.id).filter((n) => n.id !== s.id).map((n) => opt(n.id, (n.col + 1) + '. ' + n.name, s.target)).join('')}</select></div></label>
      </div>
      ${showAgent ? `<div class="smap-f2">
        <label><span>Runs it</span><select id="smeAgent">${s.kind === 'check' ? opt('', 'The app, no model', s.agent) : ''}${agents.map((a) => opt(a.key, a.label, s.agent)).join('')}${opt('new', 'A new agent…', s.agent)}</select></label>
        ${s.agent === 'new' ? `<label><span>New agent's name</span><input id="smeNewAgent" maxlength="60" value="${esc(s.newAgent || '')}" placeholder="e.g. Accessibility agent"></label>` : '<span></span>'}
      </div>
      ${s.agent ? `<fieldset class="smap-skillpick"><legend>Skills it should use <span class="muted-note">${(s.skills || []).length ? (s.skills || []).length + ' chosen' : 'pick from the library'}</span></legend>
        ${skillList.map((k) => `<label title="${esc(k.description || '')}"><input type="checkbox" data-skill="${esc(k.name)}"${(s.skills || []).includes(k.name) ? ' checked' : ''}><span>${esc(k.name)}</span></label>`).join('')}</fieldset>` : ''}` : ''}
      <label class="smap-f1"><span>What it does</span><textarea id="smeWhat" rows="3" maxlength="400" placeholder="One or two sentences.">${esc(s.what || '')}</textarea></label>
      <div class="smap-f2">
        <label><span>Gets</span><input id="smeGets" maxlength="400" value="${esc(s.gets || '')}" placeholder="What it starts from"></label>
        <label><span>Hands on</span><input id="smeGives" maxlength="400" value="${esc(s.gives || '')}" placeholder="What the next steps get"></label>
      </div>
      <label class="smap-f1"><span>Gate <span class="muted-note">written on the arrow into it, optional</span></span><input id="smeGate" maxlength="120" value="${esc(s.gate || '')}" placeholder="e.g. Only for changes that touch payments"></label>
      ${s.kind !== 'output' ? `<label class="smap-check"><input type="checkbox" id="smeStops"${s.stopsOnFail ? ' checked' : ''}><span>A failure stops the test</span></label>` : ''}
      <p class="smap-err" id="smeErr" hidden></p>
      <div class="smap-d-act"><button type="submit" class="btn primary sm">${SM_EDIT.isNew ? 'Add to the draft' : 'Save'}</button><button type="button" class="btn sm ghost" data-smcancel>Cancel</button>
        ${SM_EDIT.isNew ? '' : `<button type="button" class="btn sm ghost smap-danger" data-smdel="${esc(s.id)}">Remove</button>`}</div>
    </form>`;
  const f = $('#smapEdit');
  f.addEventListener('input', smEditRead);
  f.addEventListener('change', (e) => { smEditRead(); const id = /** @type {HTMLElement} */ (e.target).id; if (id === 'smeKind' || id === 'smeAgent') { if (id === 'smeKind' && SM_EDIT.step.kind !== 'check' && !SM_EDIT.step.agent) SM_EDIT.step.agent = SM_EDIT.step.kind === 'agent' ? 'new' : ''; smRenderEditor(); } });
  f.addEventListener('submit', (e) => { e.preventDefault(); smEditSave(); });
}
function smEditRead() {
  if (!SM_EDIT) return;
  const s = SM_EDIT.step, v = (id) => { const e = /** @type {HTMLInputElement|null} */ (document.getElementById(id)); return e ? e.value : undefined; };
  for (const [k, id] of [['name', 'smeName'], ['kind', 'smeKind'], ['place', 'smePlace'], ['target', 'smeTarget'], ['agent', 'smeAgent'], ['newAgent', 'smeNewAgent'], ['what', 'smeWhat'], ['gets', 'smeGets'], ['gives', 'smeGives'], ['gate', 'smeGate']]) { const x = v(id); if (x !== undefined) s[k] = x; }
  const stops = /** @type {HTMLInputElement|null} */ (document.getElementById('smeStops')); if (stops) s.stopsOnFail = stops.checked;
  const picks = document.querySelectorAll('#smapEdit [data-skill]');
  if (picks.length) s.skills = [...picks].filter((x) => /** @type {HTMLInputElement} */ (x).checked).map((x) => /** @type {HTMLElement} */ (x).dataset.skill);
}
async function smEditSave() {
  smEditRead();
  const s = SM_EDIT.step;
  const err = $('#smeErr');
  if (!String(s.name || '').trim()) { err.textContent = 'Give the step a name.'; err.hidden = false; return; }
  const steps = [...((SM.draft && SM.draft.steps) || [])];
  const i = steps.findIndex((x) => x.id === s.id);
  if (i >= 0) steps[i] = s; else steps.push(s);
  const ok = await smDraftSave({ ...SM.draft, steps }, (e) => { err.textContent = e.message; err.hidden = false; });
  if (!ok) return;
  const saved = SM.draft.steps[i >= 0 ? i : SM.draft.steps.length - 1];
  SM_EDIT = null; SM_SEL = saved ? saved.id : SM_SEL;
  smRenderFlow(); smRenderDetail(); smRunRender();
}
/** Saves the whole draft; the server checks it and answers with the board as it now is. */
async function smDraftSave(draft, onErr) {
  try {
    const r = await api('/api/system-map/draft', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ draft }) });
    SM = r; smRunClear(); smRenderViewSwitch();
    if (r.dropped && r.dropped.length) toast(`Left out, its place is no longer on the board: ${r.dropped.join(', ')}.`, 'err');
    return true;
  } catch (e) { if (onErr) onErr(e); else toast(e.message, 'err'); return false; }
}
/** The board's clicks that belong to the draft. True when handled. */
function smDraftClick(t) {
  const add = t.closest('[data-smadd]');
  if (add) { smEditOpen({ place: add.dataset.smadd, target: add.dataset.target, name: '' }, true); return true; }
  const ed = t.closest('[data-smedit]');
  if (ed) { const s = (SM.draft.steps || []).find((x) => x.id === ed.dataset.smedit); if (s) smEditOpen({ ...s }, false); return true; }
  const del = t.closest('[data-smdel]');
  if (del) {
    const id = del.dataset.smdel, steps = SM.draft.steps || [];
    const s = steps.find((x) => x.id === id);
    const users = steps.filter((x) => x.target === id);
    if (!confirm(`Remove "${s ? s.name : id}" from the draft?${users.length ? ' The steps placed by it (' + users.map((x) => x.name).join(', ') + ') go too.' : ''}`)) return true;
    const gone = new Set([id]);
    for (const x of steps) if (gone.has(x.target)) gone.add(x.id);
    SM_EDIT = null; SM_SEL = 'static';
    smDraftSave({ ...SM.draft, steps: steps.filter((x) => !gone.has(x.id)) }).then(() => { smRenderFlow(); smRenderDetail(); smRunRender(); });
    return true;
  }
  const off = t.closest('[data-smoff]');
  if (off) {
    const id = off.dataset.smoff, cur = new Set(SM.draft.off || []);
    if (cur.has(id)) cur.delete(id); else cur.add(id);
    smDraftSave({ ...SM.draft, off: [...cur] }).then(() => { smRenderFlow(); smRenderDetail(); smRunRender(); });
    return true;
  }
  if (t.closest('[data-smcancel]')) { SM_EDIT = null; smRenderDetail(); return true; }
  return false;
}
/* The draft bar: ideas, proposal, export, import, reset. */
{
  const bar = $('#smapDraftBar');
  if (bar) {
    const sel = /** @type {HTMLSelectElement} */ ($('#smapIdea'));
    sel.innerHTML = '<option value="">Add a ready-made step…</option>' + SM_IDEAS.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join('');
    sel.addEventListener('change', () => {
      const x = SM_IDEAS[Number(sel.value)]; sel.value = '';
      if (!x || !SM) return;
      const onBoard = smNodes().some((n) => n.id === x.target && n.col != null);
      const agentOk = !x.agent || (SM.agents || []).some((a) => a.key === x.agent);
      smEditOpen({ ...x, target: onBoard ? x.target : 'design', agent: agentOk ? x.agent : (x.kind === 'agent' ? 'new' : '') }, true);
    });
    $('#smapCopy').addEventListener('click', async () => {
      try {
        const r = await api('/api/system-map/proposal');
        try { await navigator.clipboard.writeText(r.markdown); toast('The proposal is copied as markdown.'); }
        catch (_) { SM_EDIT = null; $('#smapDetail').innerHTML = `<div class="smap-d-h"><h3>Proposal</h3></div><p class="muted-note">Copy it from here:</p><textarea class="smap-proposal" readonly rows="16">${esc(r.markdown)}</textarea>`; }
      } catch (e) { toast(e.message, 'err'); }
    });
    $('#smapExport').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(SM.draft, null, 2)], { type: 'application/json' }));
      a.download = 'process-draft.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    const file = /** @type {HTMLInputElement} */ ($('#smapImportFile'));
    $('#smapImport').addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0]; file.value = '';
      if (!f) return;
      let d; try { d = JSON.parse(await f.text()); } catch (_) { toast('That file is not a draft (not JSON).', 'err'); return; }
      if (!d || typeof d !== 'object' || (!Array.isArray(d.steps) && !Array.isArray(d.off))) { toast('That file is not a process draft: it has no steps.', 'err'); return; }
      if (SM.changes && !confirm('Replace your draft with the imported one?')) return;
      if (await smDraftSave(d)) { SM_EDIT = null; smRenderFlow(); smRenderDetail(); smRunRender(); toast('Draft imported.'); }
    });
    $('#smapReset').addEventListener('click', async () => {
      if (!SM || (!SM.changes && !(SM.draft && SM.draft.note)) || !confirm('Start the draft again from the current process? Your steps are removed.')) return;
      try { SM = await api('/api/system-map/draft', { method: 'DELETE' }); SM_EDIT = null; SM_SEL = 'static'; smRunClear(); smRender(); } catch (e) { toast(e.message, 'err'); }
    });
  }
}

/* ---------- the mock run ---------- */
/** The switches of the mock run (a preset, then the user's changes). */
let SM_SC = null, SM_TIMER = 0, SM_HALF = 0;
const SM_TICK_MS = 650;
const smReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function smScenario(preset) {
  const p = (SM.scenarios || []).find((x) => x.id === preset) || (SM.scenarios || [])[0] || { id: 'pass', set: {} };
  return { ...(SM.simDefaults || {}), ...p.set, preset: p.id, custom: {} };
}
function smRunClear() { clearTimeout(SM_TIMER); clearTimeout(SM_HALF); SM_TIMER = 0; SM_HALF = 0; SM_RUN = null; }
function smRunRender() {
  const box = $('#smapRun');
  if (!box || !SM) return;
  if (!SM_SC) SM_SC = smScenario('pass');
  const sc = SM_SC;
  const src = SM.sources || {};
  const sel = (id, cur, opts) => `<select data-sc="${id}">${opts.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const chk = (id, label, hint) => `<label class="smap-sw"><input type="checkbox" data-sc="${id}"${sc[id] ? ' checked' : ''}><span>${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span></label>`;
  const customs = smDraftOn() ? smNodes().filter((n) => n.custom && (n.kind === 'agent' || n.kind === 'check') && !n.off) : [];
  const log = SM_RUN ? SM_RUN.events.filter((e) => e.tick <= SM_RUN.tick) : [];
  const nameOf = (id) => { const n = smNodes().find((x) => x.id === id) || SM.flow.find((x) => x.id === id); return n ? n.name : id; };
  const done = SM_RUN && SM_RUN.tick >= SM_RUN.ticks;
  box.innerHTML = `
    <label class="smap-f1"><span>Scenario</span><select id="smapPreset">${(SM.scenarios || []).map((p) => `<option value="${esc(p.id)}"${p.id === sc.preset ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}${sc.preset === 'custom' ? '<option value="custom" selected>Your own settings</option>' : ''}</select></label>
    <details class="smap-switches"${sc.preset === 'custom' ? ' open' : ''}><summary>Conditions</summary>
      <div class="smap-swgrid">
        <label><span>Review verdict</span>${sel('review', sc.review, [['ok', 'TASK OK'], ['rework', 'NEEDS REWORK'], ['blocked', 'BLOCKED']])}</label>
        <label><span>Environment</span>${sel('env', sc.env, [['ok', 'Ready'], ['old', 'Old version deployed'], ['down', 'Down']])}</label>
        <label><span>API track</span>${sel('api', sc.api, [['pass', 'Passes'], ['defect', 'Finds a defect'], ['broken', 'Breaks early']])}</label>
        <label><span>UI track</span>${sel('ui', sc.ui, [['pass', 'Passes'], ['defect', 'Finds a defect'], ['broken', 'Breaks early'], ['partial', 'Runs in part']])}</label>
        ${customs.map((n) => `<label><span>${esc(n.name)}</span><select data-sccustom="${esc(n.id)}">${[['pass', 'Passes'], ['fail', 'Fails']].map(([v, l]) => `<option value="${v}"${(sc.custom[n.id] || 'pass') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`).join('')}
      </div>
      <div class="smap-swlist">
        ${chk('codeChange', 'The change is in the code', src.repos ? '' : 'no repository connected here')}
        ${chk('whiteboxAgent', 'The whitebox agent is available', 'else the test goes on without it')}
        ${chk('analysis', 'Test analysis is picked for this test', 'chosen per test in Full test')}
        ${chk('environment', 'A test environment is connected', src.api ? 'connected here' : 'not connected here')}
        ${chk('pageAddress', 'A page address is given (UI track)', '')}
        ${chk('waitDeploy', 'The test waits for a deploy', 'else an old version pauses the test')}
        ${chk('confirmDefects', 'You confirm what failed', '')}
        ${chk('autotests', 'You ask for autotests', '')}
      </div>
    </details>
    <div class="smap-runbtns"><button type="button" class="btn primary sm" id="smapPlay">${SM_RUN && !done ? 'Playing…' : SM_RUN ? 'Play again' : 'Play the run'}</button><button type="button" class="btn sm" id="smapStep"${SM_RUN && (done || SM_TIMER || SM_HALF) ? ' disabled' : ''}>Step</button>${SM_RUN ? '<button type="button" class="btn sm ghost" id="smapClear">Clear</button>' : ''}</div>
    <p class="muted-note smap-runwhich">On ${smDraftOn() ? 'your draft' : 'the current process'}. No model is called and nothing is spent.</p>
    ${SM_RUN && done ? `<p class="smap-outcome o-${esc(SM_RUN.outcome.status)}"><span class="st-dot ${SM_RUN.outcome.status === 'done' ? 'ok' : SM_RUN.outcome.status === 'failed' ? 'bad' : 'warn'}"></span>${esc(SM_RUN.outcome.text)}</p>` : ''}
    ${log.length ? `<ol class="smap-log">${log.filter((e, i) => e.status !== 'notReached' && !(e.status === 'checking' && log.slice(0, i).some((x) => x.id === e.id && x.status === 'checking'))).map((e) => `<li data-smap="${esc(e.id)}"><span class="st-dot ${SM_DOT[e.status] || 'muted'}"></span><b>${esc(nameOf(e.id))}</b><span>${esc(SM_STATE[e.status] || e.status)}${e.note ? ': ' + esc(e.note) : ''}</span></li>`).join('')}</ol>` : ''}`;
  box.querySelector('#smapPreset').addEventListener('change', (e) => { SM_SC = smScenario(/** @type {HTMLSelectElement} */ (e.target).value); smRunClear(); smRenderFlow(); smRenderDetail(); smRunRender(); });
  box.querySelectorAll('[data-sc]').forEach((el) => el.addEventListener('change', () => {
    const x = /** @type {HTMLInputElement} */ (el);
    SM_SC = { ...SM_SC, [x.dataset.sc]: x.type === 'checkbox' ? x.checked : x.value, preset: 'custom' };
    smRunClear(); smRenderFlow(); smRenderDetail(); smRunRender();
  }));
  box.querySelectorAll('[data-sccustom]').forEach((el) => el.addEventListener('change', () => {
    const x = /** @type {HTMLSelectElement} */ (el);
    SM_SC = { ...SM_SC, custom: { ...SM_SC.custom, [x.dataset.sccustom]: x.value }, preset: 'custom' };
    smRunClear(); smRenderFlow(); smRenderDetail(); smRunRender();
  }));
  box.querySelector('#smapPlay').addEventListener('click', () => smPlay(false));
  box.querySelector('#smapStep').addEventListener('click', () => smPlay(true));
  const clr = box.querySelector('#smapClear'); if (clr) clr.addEventListener('click', () => { smRunClear(); smRenderFlow(); smRenderDetail(); smRunRender(); });
}
/** Starts a mock run (or goes one step in it). The server plays it; the board shows it tick by tick. */
async function smPlay(oneStep) {
  if (SM_RUN && (SM_TIMER || SM_HALF)) return; // playing: Play and Step wait for it
  if (!SM_RUN || SM_RUN.tick >= SM_RUN.ticks || !oneStep) {
    const { preset, ...rest } = SM_SC;
    let r;
    try { r = await api('/api/system-map/simulate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ view: SM_VIEW, scenario: { ...rest, preset: preset === 'custom' ? 'pass' : preset } }) }); }
    catch (e) { toast(e.message, 'err'); return; }
    smRunClear();
    SM_RUN = { ...r, tick: 0, state: {}, note: {} };
  }
  if (oneStep) return smTick(false);
  if (smReduced()) { while (SM_RUN.tick < SM_RUN.ticks) smApply(SM_RUN.tick + 1); smRenderFlow(); smRenderDetail(); smRunRender(); return; }
  const loop = () => { if (!SM_RUN) return; smTick(true); if (SM_RUN && SM_RUN.tick < SM_RUN.ticks) SM_TIMER = setTimeout(loop, SM_TICK_MS); else SM_TIMER = 0; };
  loop();
}
/** Shows the next tick: its steps first as running, then as they ended. */
function smTick(animated) {
  if (!SM_RUN || SM_RUN.tick >= SM_RUN.ticks) return;
  const next = SM_RUN.tick + 1;
  const ids = SM_RUN.events.filter((e) => e.tick === next && e.status !== 'notReached').map((e) => e.id);
  if (animated && ids.length) {
    for (const id of ids) SM_RUN.state[id] = 'running';
    smRenderFlow();
    const run = SM_RUN;
    SM_HALF = setTimeout(() => { SM_HALF = 0; if (SM_RUN !== run) return; smApply(next); smRenderFlow(); smRenderDetail(); smRunRender(); }, SM_TICK_MS / 2);
  } else { smApply(next); smRenderFlow(); smRenderDetail(); smRunRender(); }
}
function smApply(t) {
  for (const e of SM_RUN.events) if (e.tick === t) { SM_RUN.state[e.id] = e.status; SM_RUN.note[e.id] = e.note; }
  SM_RUN.tick = t;
}
