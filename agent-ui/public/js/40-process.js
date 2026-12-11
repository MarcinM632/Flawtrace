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
  return `<article class="pm-card${has?'':' pm-empty'}">
    <div class="pm-head"><h3>${esc(m.label)}</h3><span class="pm-ref">${esc(m.ref)}</span></div>
    ${has?`<div class="pm-val"><b>${esc(pmFmt(m.value,m.unit))}</b>${pmDelta(m)}</div>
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
