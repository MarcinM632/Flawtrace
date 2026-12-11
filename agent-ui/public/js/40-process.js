/* ---------- process improvement metrics (ISTQB ITP 4.4, TM 2.6) ---------- */
let PM_DAYS=90, PM_SEQ=0;
function pmFmt(v,unit){
  if(v==null||!Number.isFinite(v))return '—';
  if(unit==='%')return (Math.abs(v)>=10?v.toFixed(0):v.toFixed(1))+'%';
  if(unit==='USD')return '$'+(v>=10?v.toFixed(0):v.toFixed(2));
  if(unit==='x')return v.toFixed(2)+'×';
  if(unit==='h')return v.toFixed(1)+' h';
  if(unit==='d')return v.toFixed(1)+' d';
  if(unit==='min')return v.toFixed(0)+' min';
  return Math.abs(v)>=10?v.toFixed(0):v.toFixed(2);
}
function pmDelta(m){
  if(m.delta==null||!m.previous)return m.previous&&m.previous.value==null?'<span class="pm-prev">no data before</span>':'';
  const pts=m.unit==='%'?' pts':'';
  const d=(m.delta>0?'+':m.delta<0?'−':'±')+pmFmt(Math.abs(m.delta),m.unit==='%'?'':m.unit).replace(/[%]/,'')+pts;
  const cls=m.trend==='better'?'ok':m.trend==='worse'?'bad':'';
  const arrow=m.delta>0?'▲':m.delta<0?'▼':'•';
  return `<span class="pm-delta ${cls}" title="Before: ${esc(pmFmt(m.previous.value,m.unit))} (n=${m.previous.n})">${arrow} ${esc(d)}</span><span class="pm-prev">before ${esc(pmFmt(m.previous.value,m.unit))}</span>`;
}
function pmCard(m){
  const has=m.value!=null;
  const bd=(m.breakdown||[]).length?`<ul class="pm-bd">${m.breakdown.map(b=>`<li><span>${esc(b.label)}</span><b>${b.value==null?'':b.count?esc(String(b.value)):esc(pmFmt(b.value,b.unit||m.unit))}${b.n!=null&&!b.count?` <small>n=${b.n}</small>`:''}</b></li>`).join('')}</ul>`:'';
  const h=m.health||{};
  const tgt=h.target!=null&&has?`<span class="pm-tgt">target ${esc(pmFmt(h.target,m.unit))}</span>`:'';
  return `<article class="pm-card${has?'':' pm-empty'} hl-${esc(h.level||'unknown')}">
    <div class="pm-head"><h3>${esc(m.label)}</h3><span class="pm-ref">${esc(m.ref)}</span></div>
    ${has?`<div class="pm-val"><b>${esc(pmFmt(m.value,m.unit))}</b>${pmDelta(m)}${tgt}</div>
      <p class="pm-detail">${esc(m.detail||'')}${m.n?` <span class="pm-n">n=${m.n}</span>`:''}</p>${bd}`
      :`<p class="pm-reason">${esc(m.reason||'No data.')}</p>`}
    <details class="pm-how"><summary>How it is computed</summary><p>${esc(m.formula)}.${m.better?` ${m.better==='up'?'Higher':'Lower'} is better.`:' Informational: no direction is better.'}</p>${m.note?`<p>${esc(m.note)}</p>`:''}</details>
  </article>`;
}
async function loadProcessMetrics(){
  const seq=++PM_SEQ;
  $('#pmSum').textContent='Computing…';
  let r;
  try{r=await api('/api/process-metrics?days='+PM_DAYS)}catch(e){if(seq===PM_SEQ){$('#pmSum').textContent='';toast(e.message,'err')}return}
  if(seq!==PM_SEQ)return;
  loadImprovements();
  const range=r.days?`last ${r.days} days`:'all time';
  $('#pmSum').textContent=`${r.measured} of ${r.total} metrics measurable for the ${range}.`;
  $('#pmGroups').innerHTML=r.groups.map(g=>`<section class="panel">
    <div class="panel-h"><h2>${esc(g.title)} <span class="pm-ref">${esc(g.ref)}</span></h2></div>
    <div class="panel-b"><p class="help">${esc(g.question)}</p><div class="pm-grid">${g.metrics.map(pmCard).join('')}</div></div>
  </section>`).join('');
  $('#pmGaps').innerHTML=r.gaps.map(g=>`<li><b>${esc(g.label)}</b> <span class="pm-ref">${esc(g.ref)}</span><br><span class="muted-note">Needs ${esc(g.needs)}</span></li>`).join('');
}
document.querySelectorAll('#pmDays button').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('#pmDays button').forEach(x=>x.classList.toggle('on',x===b));
  PM_DAYS=Number(b.dataset.d);loadProcessMetrics();
});

/* ---------- the improvement cycle: measure → choose → try → check (ISTQB ITP 2.4, 6) ---------- */
let IMP=null, IMP_ALL=false;
const IMP_LEVEL={problem:['Needs work','bad'],watch:['Worth watching','warn']};
const IMP_VERDICT={running:['In progress','info'],waiting:['Waiting for data','info'],improved:['Target reached','ok'],partly:['Clearly better','ok'],slightly:['Slightly better','warn'],'not-improved':['No improvement','bad'],inconclusive:['Not enough data','warn']};
const IMP_END={kept:['Kept as standard','ok'],replaced:['Replaced','warn'],stopped:['Stopped','muted']};
const dayFmt=t=>new Date(t).toLocaleDateString(undefined,{day:'numeric',month:'short'});
/* A bar from 0 to a sensible maximum, with the current value and the target on it. */
function impBar(value,target,unit,better){
  if(value==null)return '';
  const max=unit==='%'?100:Math.max(value,target||0)*1.25||1;
  const pos=v=>Math.max(0,Math.min(100,v/max*100));
  const good=target==null?null:better==='up'?value>=target:value<=target;
  return `<div class="imp-bar" role="img" aria-label="Now ${esc(pmFmt(value,unit))}${target!=null?', target '+esc(pmFmt(target,unit)):''}">
    <i class="fill ${good?'ok':'bad'}" style="width:${pos(value)}%"></i>${target!=null?`<i class="tgt" style="left:${pos(target)}%"></i>`:''}</div>`;
}
function impDiagCard(d){
  const [lv,cls]=IMP_LEVEL[d.level]||['',''];
  const goal=d.target!=null?`target ${pmFmt(d.target,d.unit)}`:`getting ${d.better==='up'?'lower':'higher'} than before`;
  return `<article class="imp-card">
    <div class="imp-card-h"><span class="chip ${cls}">${esc(lv)}</span><span class="pm-ref">${esc(d.group)}</span></div>
    <h4>${esc(d.label)}</h4>
    <div class="imp-now"><b>${esc(pmFmt(d.value,d.unit))}</b><span>${esc(goal)}</span></div>
    ${impBar(d.value,d.target,d.unit,d.better)}
    <p class="pm-detail">${esc(d.detail)} <span class="pm-n">n=${d.n}</span></p>
    ${d.inPilot?'<span class="chip info">A pilot is running</span>':`<button class="btn primary sm" data-imp="${esc(d.metric)}">Improve this</button>`}
  </article>`;
}
function impActiveCard(r){
  const v=r.verdict||{state:'running',text:''};
  const [vl,vc]=IMP_VERDICT[v.state]||['',''];
  const now=Date.now(),span=r.checkAt-r.startedAt;
  const prog=Math.max(2,Math.min(100,(now-r.startedAt)/span*100));
  const cur=r.current&&r.current.value!=null?pmFmt(r.current.value,r.unit):'—';
  const judged=['improved','partly','slightly','not-improved','inconclusive'].includes(v.state);
  const canKeep=['improved','partly'].includes(v.state);
  return `<article class="imp-pilot v-${esc(v.state)}">
    <div class="imp-card-h"><span class="chip ${vc}">${esc(vl)}</span><span class="pm-ref">${esc(r.label)} · ${esc(r.ref)}</span></div>
    <h4>${esc(r.title)}</h4>
    <div class="imp-nums">
      <div><small>Before</small><b>${esc(pmFmt(r.baseline.value,r.unit))}</b></div>
      <div class="arrow">→</div>
      <div><small>Now</small><b>${esc(cur)}</b><small>n=${(r.current&&r.current.n)||0}</small></div>
      <div class="arrow">→</div>
      <div><small>Target</small><b>${esc(pmFmt(r.target,r.unit))}</b></div>
    </div>
    <div class="imp-time"><div class="imp-track"><i style="width:${prog}%"></i></div><span>${esc(dayFmt(r.startedAt))} – check ${esc(dayFmt(r.checkAt))}</span></div>
    <p class="imp-verdict">${esc(v.text)}</p>
    <details class="imp-todo"${judged?'':' open'}><summary>What to do</summary><ol>${(r.steps||[]).map(x=>`<li>${esc(x)}</li>`).join('')}</ol><p class="muted-note">${esc(r.why)}</p></details>
    <div class="imp-act">
      ${canKeep?`<button class="btn primary sm" data-dec="keep" data-id="${r.id}">Keep it as our standard</button>`:''}
      ${judged?`<button class="btn sm" data-dec="retry" data-id="${r.id}" data-metric="${esc(r.metric)}">Try another action</button>`:''}
      ${r.tab?`<button class="btn sm" data-go="${esc(r.tab)}">Open ${esc((PAGE[r.tab]||[])[1]||r.tab)}</button>`:''}
      <button class="btn sm imp-stop" data-stop="${r.id}">Stop</button>
    </div>
  </article>`;
}
function impHistRow(r){
  const [el,ec]=IMP_END[r.status]||[r.status,''];
  const res=r.result||{};
  return `<li><span class="chip ${ec}">${esc(el)}</span><span class="t"><b>${esc(r.title)}</b><small>${esc(r.label)} · ${esc(pmFmt(r.baseline.value,r.unit))} → ${esc(pmFmt(res.value,r.unit))}${r.reason?' · '+esc(r.reason):''}</small></span><span class="d">${esc(dayFmt(r.endedAt||r.startedAt))}</span></li>`;
}
function impStep(){
  const a=IMP.active,due=a.some(r=>r.verdict&&r.verdict.state!=='running'&&r.verdict.state!=='waiting');
  const s=due?4:a.length?3:IMP.diagnosis.length?2:1;
  document.querySelectorAll('#impSteps li').forEach(li=>{const n=+li.dataset.s;li.classList.toggle('on',n===s);li.classList.toggle('done',n<s)});
}
async function loadImprovements(){
  try{IMP=await api('/api/improvements')}catch(e){$('#impDiag').innerHTML=`<p class="pm-reason">${esc(e.message)}</p>`;return}
  const free=IMP.limits.maxActive-IMP.active.length;
  $('#impActive').innerHTML=IMP.active.length?`<h3 class="imp-h">Running now <small>${IMP.active.length} of ${IMP.limits.maxActive}</small></h3><div class="imp-grid">${IMP.active.map(impActiveCard).join('')}</div>`:'';
  const d=IMP.diagnosis, shown=IMP_ALL?d:d.slice(0,3);
  $('#impDiag').innerHTML=!d.length
    ?`<div class="imp-empty"><b>Nothing needs work right now.</b><span>Every metric with enough data is at its target. Weak spots appear here as soon as the data shows them.</span></div>`
    :`${free<=0?`<p class="imp-note">${IMP.limits.maxActive} improvements are running. Check one of them before starting another, so their effects stay apart.</p>`:''}
      <div class="imp-grid">${shown.map(impDiagCard).join('')}</div>${d.length>3?`<button class="btn sm" id="impMore">${IMP_ALL?'Show fewer':`Show ${d.length-3} more`}</button>`:''}`;
  if(free<=0)document.querySelectorAll('#impDiag [data-imp]').forEach(b=>{b.disabled=true;b.title='Check a running improvement first.'});
  $('#impHist').innerHTML=IMP.history.length?`<details class="imp-log"><summary>What we learned <small>${IMP.history.length}</small></summary><ul>${IMP.history.map(impHistRow).join('')}</ul></details>`:'';
  impStep();
}
/* The guided choice: an action from the list and a pilot length. Everything else is set by the app. */
function impOpen(metric){
  const d=IMP&&IMP.diagnosis.find(x=>x.metric===metric);if(!d)return;
  let action='',days=30;
  const body=()=>{
    const tgt=d.target!=null?pmFmt(d.target,d.unit):`${d.better==='up'?'20% higher':'20% lower'} than now`;
    $('#impMBody').innerHTML=`<p class="imp-m-sub">Now <b>${esc(pmFmt(d.value,d.unit))}</b>, target <b>${esc(tgt)}</b>.</p>
      <p class="imp-m-label">1. Pick one action</p>
      <div class="imp-opts" role="radiogroup">${d.actions.map(a=>`<label class="imp-opt${a.key===action?' on':''}"><input type="radio" name="impA" value="${esc(a.key)}"${a.key===action?' checked':''}><span><b>${esc(a.title)}</b><small>${esc(a.why)}</small></span></label>`).join('')}</div>
      <p class="imp-m-label">2. How long to try it</p>
      <div class="seg" id="impDays">${IMP.limits.days.map(n=>`<button type="button" data-n="${n}" class="${n===days?'on':''}">${n} days</button>`).join('')}</div>
      <div class="imp-m-sum">${action?`Flawtrace freezes today's value as the baseline and measures <b>${esc(d.label.toLowerCase())}</b> again on <b>${esc(dayFmt(Date.now()+days*864e5))}</b>. It needs at least ${IMP.limits.minN} observations to judge; until then it waits.`:'Pick an action to see the plan.'}</div>`;
    $('#impMBody').querySelectorAll('input[name=impA]').forEach(i=>i.onchange=()=>{action=i.value;body()});
    $('#impDays').querySelectorAll('button').forEach(b=>b.onclick=()=>{days=+b.dataset.n;body()});
    $('#impMGo').disabled=!action;
  };
  $('#impMKicker').textContent='Improve the process · '+d.group;
  $('#impMTitle').textContent=d.label;
  $('#impMGo').textContent='Start the pilot';
  $('#impMGo').onclick=async()=>{
    $('#impMGo').disabled=true;
    try{await api('/api/improvements',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({metric,action,days})});impClose();toast('Pilot started. Do the steps on its card.');loadImprovements()}
    catch(e){toast(e.message,'err');$('#impMGo').disabled=false}
  };
  body();$('#impModal').hidden=false;
}
function impStopOpen(id){
  let reason='';
  $('#impMKicker').textContent='Stop the improvement';$('#impMTitle').textContent='Why are you stopping it?';
  $('#impMBody').innerHTML=`<div class="imp-opts" role="radiogroup">${IMP.limits.stopReasons.map(r=>`<label class="imp-opt"><input type="radio" name="impR" value="${esc(r)}"><span><b>${esc(r)}</b></span></label>`).join('')}</div><p class="muted-note">The reason goes into the learning log, so the next team does not try the same thing blind.</p>`;
  $('#impMBody').querySelectorAll('input[name=impR]').forEach(i=>i.onchange=()=>{reason=i.value;$('#impMBody').querySelectorAll('.imp-opt').forEach(l=>l.classList.toggle('on',l.contains(i)));$('#impMGo').disabled=false});
  $('#impMGo').textContent='Stop it';$('#impMGo').disabled=true;
  $('#impMGo').onclick=()=>impDecide(id,'stop',reason);
  $('#impModal').hidden=false;
}
async function impDecide(id,decision,reason){
  try{await api('/api/improvements/'+id+'/decide',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({decision,reason})});impClose();toast(decision==='keep'?'Kept. It is now part of how you test.':decision==='retry'?'Closed. Pick another action.':'Stopped.');await loadImprovements();return true}
  catch(e){toast(e.message,'err');return false}
}
function impClose(){$('#impModal').hidden=true}
$('#impMCancel').onclick=impClose;
$('#impModal').addEventListener('click',e=>{if(e.target.id==='impModal')impClose()});
addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#impModal').hidden)impClose()});
$('#view-process').addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.id==='impMore'){IMP_ALL=!IMP_ALL;loadImprovements();return}
  if(b.dataset.imp)return impOpen(b.dataset.imp);
  if(b.dataset.go)return showTab(b.dataset.go);
  if(b.dataset.stop)return impStopOpen(b.dataset.stop);
  if(b.dataset.dec==='keep'){if(confirm('Keep this action as the way your team tests from now on?'))impDecide(b.dataset.id,'keep');return}
  if(b.dataset.dec==='retry'){const m=b.dataset.metric;if(await impDecide(b.dataset.id,'retry'))impOpen(m)}
});
