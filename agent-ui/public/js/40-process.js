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
  if(m.delta==null)return '';
  const pts=m.unit==='%'?' pts':'';
  const d=(m.delta>0?'+':m.delta<0?'−':'±')+pmFmt(Math.abs(m.delta),m.unit==='%'?'':m.unit).replace(/[%]/,'')+pts;
  const cls=m.trend==='better'?'ok':m.trend==='worse'?'bad':'';
  const arrow=m.delta>0?'▲':m.delta<0?'▼':'•';
  const word=m.trend==='better'?'better':m.trend==='worse'?'worse':'';
  return `<span class="pm-delta ${cls}" title="Change against the period before${word?': '+word:''}">${arrow} ${esc(d)}</span>`;
}
const PM_STATE={good:'On target',watch:'Worth watching',problem:'Needs work',unknown:'Not enough data'};
const PM_GROUPS=['effectiveness','efficiency','leadtime','predictability','quality'];
let PM_DATA=null, PM_TAB=(()=>{try{return sessionStorage.getItem('pm-tab')||'overview'}catch(_){return 'overview'}})();
const pmLevel=m=>m.value==null?'none':((m.health&&m.health.level)||'unknown');
function pmCard(m){
  const has=m.value!=null, lv=pmLevel(m), h=m.health||{};
  const bd=(m.breakdown||[]).length?`<ul class="pm-bd">${m.breakdown.map(b=>`<li><span>${esc(b.label)}</span><b>${b.value==null?'':b.count?esc(String(b.value)):esc(pmFmt(b.value,b.unit||m.unit))}${b.n!=null&&!b.count?` <small>n=${b.n}</small>`:''}</b></li>`).join('')}</ul>`:'';
  const meta=[];
  if(has&&m.previous&&m.previous.value!=null)meta.push(`before ${esc(pmFmt(m.previous.value,m.unit))}`);
  else if(has&&m.previous)meta.push('no data before');
  if(has&&h.target!=null)meta.push(`target ${esc(pmFmt(h.target,m.unit))}`);
  meta.push(m.better==='up'?'higher is better':m.better==='down'?'lower is better':'for orientation');
  return `<article class="pm-card hl-${lv==='none'?'unknown':lv}${has?'':' pm-empty'}" id="pm-${esc(m.key)}">
    <div class="pm-head"><span class="pm-state ${lv}">${has?esc(PM_STATE[lv]||''):'No data yet'}</span><span class="pm-ref">${esc(m.ref)}</span></div>
    <h3>${esc(m.label)}</h3>
    ${m.plain?`<p class="pm-plain">${esc(m.plain)}</p>`:''}
    ${has?`<div class="pm-val"><b>${esc(pmFmt(m.value,m.unit))}</b>${pmDelta(m)}</div>
      <div class="pm-meta">${meta.map(x=>`<span>${x}</span>`).join('')}</div>
      <p class="pm-detail">${esc(m.detail||'')}${m.n?` <span class="pm-n">n=${m.n}</span>`:''}</p>${bd}`
      :`<p class="pm-reason">${esc(m.reason||'No data.')}</p>`}
    <details class="pm-how"><summary>How it is computed</summary><p>${esc(m.formula)}.</p>${m.note?`<p>${esc(m.note)}</p>`:''}</details>
  </article>`;
}
function pmCounts(g){
  const c={good:0,watch:0,problem:0,unknown:0,none:0};
  g.metrics.forEach(m=>c[pmLevel(m)]++);return c;
}
/* One tile per area: its plain question, a bar of the health of its metrics, and its weakest metric. */
function pmArea(g){
  const c=pmCounts(g), tot=g.metrics.length;
  const seg=k=>c[k]?`<i class="${k}" style="flex:${c[k]}" title="${c[k]} ${esc((PM_STATE[k]||'no data').toLowerCase())}"></i>`:'';
  const worst=g.metrics.find(m=>pmLevel(m)==='problem')||g.metrics.find(m=>pmLevel(m)==='watch');
  const state=c.problem?'problem':c.watch?'watch':c.good?'good':'unknown';
  const say=c.problem?`${c.problem} need${c.problem>1?'':'s'} work`:c.watch?`${c.watch} worth watching`:c.good?`${c.good} on target`:'Not enough data yet';
  return `<button type="button" class="pm-area a-${state}" data-goto="${esc(g.key)}">
    <span class="pm-area-t">${esc(g.short)}</span>
    <span class="pm-area-q">${esc(g.question)}</span>
    <span class="pm-stack">${seg('problem')}${seg('watch')}${seg('good')}${seg('unknown')}${seg('none')}</span>
    <span class="pm-area-s"><b class="${state}">${esc(say)}</b><small>${c.unknown+c.none?`${c.unknown+c.none} of ${tot} need more data`:`all ${tot} measured`}</small></span>
    ${worst?`<span class="pm-area-w">Weakest: ${esc(worst.label)} <b>${esc(pmFmt(worst.value,worst.unit))}</b></span>`:''}
    <span class="pm-area-go">Open →</span>
  </button>`;
}
function pmBadges(){
  if(!PM_DATA)return;
  PM_DATA.groups.forEach(g=>{
    const c=pmCounts(g), el=document.querySelector(`#pmTabs [data-pt="${g.key}"] .pm-badge`);if(!el)return;
    const n=c.problem||c.watch;el.hidden=!n;el.textContent=String(n);el.className='pm-badge '+(c.problem?'problem':'watch');
    el.title=c.problem?`${c.problem} need work`:`${c.watch} worth watching`;
  });
}
function pmRender(){
  const t=PM_TAB, isGroup=PM_GROUPS.includes(t);
  document.querySelectorAll('#pmTabs [data-pt]').forEach(b=>{const on=b.dataset.pt===t;b.classList.toggle('on',on);b.setAttribute('aria-selected',String(on))});
  document.querySelectorAll('#view-process .pm-pane').forEach(p=>p.hidden=p.dataset.pane!==(isGroup?'group':t));
  $('#pmPeriod').hidden=!(t==='overview'||isGroup);
  if(t==='improve')loadImprovements();
  if(t==='build')mbOpen();
  if(!PM_DATA)return;
  if(t==='overview'){
    $('#pmAreas').innerHTML=PM_DATA.groups.map(pmArea).join('');
    const bad=PM_DATA.groups.flatMap(g=>g.metrics).filter(m=>pmLevel(m)==='problem').length;
    $('#pmNext').innerHTML=bad?`<div class="pm-cta"><div><b>${bad} metric${bad>1?'s need':' needs'} work.</b><span>The Improve tab suggests ready actions and checks whether they helped.</span></div><button class="btn primary" data-goto="improve">Start improving</button></div>`:'';
  }
  if(isGroup){
    const g=PM_DATA.groups.find(x=>x.key===t);
    const c=pmCounts(g);
    $('#pmGHead').innerHTML=`<div><h2>${esc(g.short)} <span class="pm-ref">${esc(g.title)} · ${esc(g.ref)}</span></h2><p>${esc(g.question)}</p></div>
      <div class="pm-gsum">${['problem','watch','good','unknown'].filter(k=>c[k]).map(k=>`<span class="pm-state ${k}">${c[k]} ${esc(PM_STATE[k].toLowerCase())}</span>`).join('')}${c.none?`<span class="pm-state none">${c.none} without data</span>`:''}</div>`;
    $('#pmGrid').innerHTML=g.metrics.map(pmCard).join('');
  }
  if(t==='about')$('#pmGaps').innerHTML=PM_DATA.gaps.map(g=>`<li><b>${esc(g.label)}</b> <span class="pm-ref">${esc(g.ref)}</span><br><span class="muted-note">Needs ${esc(g.needs)}</span></li>`).join('');
}
function pmShowTab(t){
  PM_TAB=t;try{sessionStorage.setItem('pm-tab',t)}catch(_){}
  pmRender();
  $('#pmTabs').scrollIntoView({block:'nearest'});
}
async function loadProcessMetrics(){
  const seq=++PM_SEQ;
  $('#pmSum').textContent='Computing…';
  pmRender();
  let r;
  try{r=await api('/api/process-metrics?days='+PM_DAYS)}catch(e){if(seq===PM_SEQ){$('#pmSum').textContent='';toast(e.message,'err')}return}
  if(seq!==PM_SEQ)return;
  PM_DATA=r;
  const range=r.days?`the last ${r.days} days`:'all time';
  $('#pmSum').textContent=`${r.measured} of ${r.total} metrics have data for ${range}. Arrows compare with the ${r.days?r.days+' days':'period'} before.`;
  pmBadges();pmRender();
  if(PM_TAB!=='improve')loadImprovements();
}
document.querySelectorAll('#pmDays button').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('#pmDays button').forEach(x=>x.classList.toggle('on',x===b));
  PM_DAYS=Number(b.dataset.d);loadProcessMetrics();
});
$('#pmTabs').addEventListener('click',e=>{const b=e.target.closest('[data-pt]');if(b)pmShowTab(b.dataset.pt)});
$('#pmTabs').addEventListener('keydown',e=>{
  if(e.key!=='ArrowRight'&&e.key!=='ArrowLeft')return;
  const bs=[...document.querySelectorAll('#pmTabs [data-pt]')],i=bs.findIndex(b=>b.dataset.pt===PM_TAB);
  const n=bs[(i+(e.key==='ArrowRight'?1:-1)+bs.length)%bs.length];pmShowTab(n.dataset.pt);n.focus();
});

/* ---------- the improvement cycle: measure → choose → try → check (ISTQB ITP 2.4, 6) ---------- */
let IMP=null, IMP_ALL=false;
const groupOf=k=>{const g=PM_DATA&&PM_DATA.groups.find(g=>g.metrics.some(m=>m.key===k));return g?g.key:'overview'};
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
    <div class="imp-act">${d.inPilot?'<span class="chip info">A pilot is running</span>':`<button class="btn primary sm" data-imp="${esc(d.metric)}">Improve this</button>`}<button class="btn sm imp-stop" data-goto="${esc(groupOf(d.metric))}" data-metric="${esc(d.metric)}">See the metric</button></div>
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
  const due=IMP.active.filter(r=>r.verdict&&!['running','waiting'].includes(r.verdict.state)).length;
  const bd=$('#pmBadgeImprove');bd.hidden=!(due||IMP.active.length);bd.textContent=String(due||IMP.active.length);
  bd.className='pm-badge '+(due?'problem':'info');bd.title=due?`${due} pilot(s) ready to check`:`${IMP.active.length} pilot(s) running`;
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
  if(b.dataset.goto){pmShowTab(b.dataset.goto);if(b.dataset.metric){const c=document.getElementById('pm-'+b.dataset.metric);if(c){c.scrollIntoView({block:'center'});c.classList.add('pm-flash');setTimeout(()=>c.classList.remove('pm-flash'),1600)}}return}
  if(b.dataset.imp)return impOpen(b.dataset.imp);
  if(b.dataset.go)return showTab(b.dataset.go);
  if(b.dataset.stop)return impStopOpen(b.dataset.stop);
  if(b.dataset.dec==='keep'){if(confirm('Keep this action as the way your team tests from now on?'))impDecide(b.dataset.id,'keep');return}
  if(b.dataset.dec==='retry'){const m=b.dataset.metric;if(await impDecide(b.dataset.id,'retry'))impOpen(m)}
});
