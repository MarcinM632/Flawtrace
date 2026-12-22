// Performance test of the API in Sources (lib/load.js): the form, the running test and the results.
const PF={d:null,sel:'',timer:null,first:true};
const pfMs=n=>n>=1000?(Math.round(n/100)/10)+' s':Math.round(n)+' ms';
async function loadPerformance(){
  try{PF.d=await api('/api/performance')}catch(e){PF.d=null;$('#pfOut').innerHTML=`<div class="chk bad">${esc(e.message)}</div>`;$('#pfGo').disabled=true;return}
  if(PF.first){PF.first=false;const last=PF.d.runs[0];
    if(last){$('#pfPaths').value=last.plan.paths.join('\n');$('#pfUsers').value=last.plan.users;$('#pfTime').value=last.plan.stepS;$('#pfGoal').value=last.plan.goalMs;$('#pfErrors').value=last.plan.goalErrors}}
  pfRender();
}
function pfRender(){
  const d=PF.d;if(!d)return;
  const live=d.runs.find(r=>r.status==='running');
  $('#pfBase').innerHTML=d.base?`Paths are added to <span class="mono">${esc(d.base)}</span>. Only GET requests are sent.`:'Add the address of the test environment API in <a href="#sources" data-tab-link="sources">Sources</a> first.';
  $('#pfGo').disabled=!d.base||!!live;$('#pfGo').textContent=live?'Running…':'Start test';$('#pfStop').hidden=!live;
  const nb=$('#nb-performance');nb.hidden=!live;
  const used=new Set($('#pfPaths').value.split('\n').map(x=>x.trim()));
  const sg=d.suggestions.filter(s=>!used.has(s.path)).slice(0,12);
  $('#pfSuggest').innerHTML=sg.length?'<span>From your specification:</span>'+sg.map(s=>`<button type="button" class="btn sm mono" data-pf-add="${esc(s.path)}" title="${esc(s.summary)}">${esc(s.path)}</button>`).join(''):'';
  const r=d.runs.find(x=>x.id===PF.sel)||d.runs[0];
  $('#pfOut').innerHTML=r?pfResult(r,d.runs):'<div class="muted-note">No test yet. Start with a few paths your users open most.</div>';
  $('#pfHist').innerHTML=d.runs.length>1?d.runs.map(x=>`<button type="button" class="pf-h${x===r?' on':''}" data-pf-run="${x.id}"><span class="qt-chip ${pfChip(x)[0]}">${pfChip(x)[1]}</span><span>${esc(fmt(x.at))}</span><span class="cx-dim">${x.plan.paths.length} path${x.plan.paths.length>1?'s':''}, up to ${x.plan.users} user${x.plan.users>1?'s':''}</span></button>`).join(''):'';
  $('#pfHistBox').hidden=d.runs.length<2;
  clearTimeout(PF.timer);
  if(live)PF.timer=setTimeout(()=>{if(!$('#view-performance').hidden)loadPerformance()},1500);
}
const pfChip=r=>r.status==='running'?['','running']:r.status==='cancelled'?['warn','stopped']:r.status==='failed'?['bad','no result']:r.result.verdict==='pass'?['ok','goal met']:['bad','goal missed'];
function pfResult(r,all){
  const j=r.result,p=r.plan,old=j&&j.against&&all.find(x=>x.id===j.against);
  const good=s=>s.requests&&s.p95<=p.goalMs&&s.failed/s.requests*100<=p.goalErrors&&s.failed<s.requests;
  const delta=s=>{const o=old&&old.steps.find(x=>x.users===s.users);if(!o)return '';const list=j.slower.some(x=>x.users===s.users)?'bad':j.faster.some(x=>x.users===s.users)?'ok':'';const n=Math.round(s.p95-o.p95);return `<span class="pf-d ${list}">${n>0?'+':n<0?'−':'±'}${pfMs(Math.abs(n))}</span>`};
  const errs=s=>s.failed?`<span class="${good(s)?'':'pf-bad'}" title="${esc(Object.entries(s.errors).map(([k,n])=>k+': '+n).join('\n'))}">${Math.round(s.failed/s.requests*1000)/10} %</span>`:'0';
  const row=(s,name,first)=>`<tr${first&&!good(s)?' class="pf-miss"':''}><td>${name}</td><td class="r">${s.perSecond===undefined?s.requests:s.perSecond}</td><td class="r">${s.requests>s.failed?pfMs(s.p50):'–'}</td><td class="r"><b>${s.requests>s.failed?pfMs(s.p95):'–'}</b>${first?delta(s):''}</td><td class="r">${s.requests>s.failed?pfMs(s.p99):'–'}</td><td class="r">${errs(s)}</td></tr>`;
  const table=(head,unit,rows)=>`<div class="tr-wrap"><table class="dtbl pf-t"><thead><tr><th>${head}</th><th class="r">${unit}</th><th class="r">Half within</th><th class="r">95 % within</th><th class="r">99 % within</th><th class="r">Errors</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const worst=r.steps[r.steps.length-1];
  const left=p.steps.length-r.steps.length;
  return `${j?`<p class="pf-say">${esc(j.text)}</p>`:r.status==='running'?`<p class="pf-say">Testing with ${p.steps[Math.min(r.steps.length,p.steps.length-1)]} user${p.steps[Math.min(r.steps.length,p.steps.length-1)]>1?'s':''} at once. About ${Math.max(1,Math.round(left*p.stepS))} s left.</p>`:''}
    ${r.error?`<div class="chk bad">${esc(r.error)}</div>`:''}${r.note?`<div class="chk warn">${esc(r.note)}</div>`:''}
    ${j&&j.slower.length?`<div class="chk bad">Slower than on ${esc(fmt(old?old.at:r.at))}: ${j.slower.map(x=>`with ${x.users} user${x.users>1?'s':''} ${pfMs(x.from)} → ${pfMs(x.to)}`).join(', ')}.</div>`:''}
    ${j&&j.busy?'<div class="chk warn">This computer was busy during the test, so the times may be too high. Close other programs and run it again.</div>':''}
    ${r.steps.length?table('Users at once','Requests/s',r.steps.map(s=>row(s,s.users,true)).join('')):''}
    <p class="muted-note">Goal: 95 % of answers within ${pfMs(p.goalMs)}, at most ${p.goalErrors} % errors. ${p.stepS} s per step.${old?` Change against ${esc(fmt(old.at))}.`:''}</p>
    ${worst&&worst.paths.length>1?`<h3 class="pf-sub">Paths, with ${worst.users} user${worst.users>1?'s':''}</h3>`+table('Path','Requests',[...worst.paths].sort((a,b)=>b.p95-a.p95).map(s=>row(s,`<span class="mono">${esc(s.path)}</span>`)).join('')):''}
    ${r.status!=='running'?`<div class="pf-acts"><button type="button" class="btn sm" data-pf-again="${r.id}">Use these settings</button><button type="button" class="btn sm" data-pf-del="${r.id}">Delete</button></div>`:''}`;
}
(function(){
  const root=$('#view-performance');if(!root)return;
  const act=async f=>{$('#pfErr').textContent='';try{PF.d=await f();pfRender()}catch(e){$('#pfErr').textContent=e.message}};
  $('#pfGo').onclick=()=>{
    const users=Number($('#pfUsers').value)||1;
    if(!confirm(`Send GET requests to ${PF.d.base} with up to ${users} user${users>1?'s':''} at once?\n\nOthers who use this environment will notice the load. Use a test environment you are allowed to load.`))return;
    PF.sel='';act(()=>post('/api/performance',{paths:$('#pfPaths').value,users:$('#pfUsers').value,stepS:$('#pfTime').value,goalMs:$('#pfGoal').value,goalErrors:$('#pfErrors').value}));
  };
  $('#pfStop').onclick=()=>act(()=>post('/api/performance/stop',{}));
  root.addEventListener('click',e=>{
    const b=e.target.closest('[data-pf-add],[data-pf-run],[data-pf-again],[data-pf-del]');if(!b)return;const k=b.dataset;
    if(k.pfAdd){const t=$('#pfPaths');t.value=(t.value.trim()?t.value.trim()+'\n':'')+k.pfAdd;pfRender()}
    else if(k.pfRun){PF.sel=k.pfRun;pfRender()}
    else if(k.pfAgain){const p=PF.d.runs.find(x=>x.id===k.pfAgain).plan;$('#pfPaths').value=p.paths.join('\n');$('#pfUsers').value=p.users;$('#pfTime').value=p.stepS;$('#pfGoal').value=p.goalMs;$('#pfErrors').value=p.goalErrors;pfRender()}
    else if(k.pfDel&&confirm('Delete this result?')){PF.sel='';act(()=>api('/api/performance/'+k.pfDel,{method:'DELETE'}))}
  });
})();
