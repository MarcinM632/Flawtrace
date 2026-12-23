// Performance test of the API in Sources (lib/load.js): the form, the running test and the results.
/** @type {{ d: any, sel: string, timer: any, first: boolean, mode: string, steps: any[], notes: string[], reqs: any[] | null }} */
const PF={d:null,sel:'',timer:null,first:true,mode:'paths',steps:[],notes:[],reqs:null};
const pfMs=n=>n>=1000?(Math.round(n/100)/10)+' s':Math.round(n)+' ms';
async function loadPerformance(){
  try{PF.d=await api('/api/performance')}catch(e){PF.d=null;$('#pfOut').innerHTML=`<div class="chk bad">${esc(e.message)}</div>`;$('#pfGo').disabled=true;return}
  if(PF.first){PF.first=false;const last=PF.d.runs[0];
    if(last)pfUse(last.plan)}
  pfRender();
}
/* The form with the settings of an earlier test. Accounts are not saved, so they have to be entered again. */
function pfUse(p){
  $('#pfUsers').value=p.users;$('#pfTime').value=p.stepS;$('#pfGoal').value=p.goalMs;$('#pfErrors').value=p.goalErrors;
  const s=p.scenario;
  if(s){PF.steps=s.steps.map(pfStep);PF.notes=[];$('#pfPause').value=s.pauseS;$('#pfAuth').value=s.auth;$('#pfUsersBox').open=s.own}else $('#pfPaths').value=p.paths.join('\n');
  pfMode(s?'scenario':'paths');
}
const pfStep=s=>({...s,text:s.body===null||s.body===undefined?'':JSON.stringify(s.body,null,2)});
function pfMode(m){
  PF.mode=m;const sc=m==='scenario';
  document.querySelectorAll('[data-pf-mode]').forEach(b=>{const on=b.dataset.pfMode===m;b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on))});
  $('#pfOnePaths').hidden=sc;$('#pfScenario').hidden=!sc;$('#pfPauseBox').hidden=!sc;
  if(sc){pfEditor();if(!PF.reqs){PF.reqs=[];api('/api/performance/requests').then(r=>{PF.reqs=r.requests;$('#pfReqs').innerHTML=r.requests.map(x=>`<option value="${esc(x.endpoint)}">${esc(x.summary.slice(0,80))}</option>`).join('')}).catch(()=>{PF.reqs=null})}}
}
function pfEditor(){
  $('#pfNotes').innerHTML=PF.notes.length?`<div class="chk warn">Check before you start:<ul>${PF.notes.map(n=>`<li>${esc(n)}</li>`).join('')}</ul></div>`:'';
  $('#pfSteps').innerHTML=PF.steps.map((s,i)=>`<div class="td-step" data-pf-step="${i}"><div class="td-row">
    <label>Name<input data-f="name" value="${esc(s.name)}" maxlength="40" spellcheck="false" autocomplete="off"></label>
    <label>Request<select data-f="method">${['GET','POST','PUT','PATCH','DELETE'].map(m=>`<option${m===s.method?' selected':''}>${m}</option>`).join('')}</select></label>
    <label class="td-path">Path<input data-f="path" class="mono" value="${esc(s.path)}" spellcheck="false" autocomplete="off"></label>
    <label class="pf-once"><input type="checkbox" class="su-cb" data-f="once"${s.once?' checked':''}> Once per user</label>
    <span class="pf-move"><button type="button" class="btn sm" data-pf-up="${i}" aria-label="Move ${esc(s.name)} up"${i?'':' disabled'}>↑</button><button type="button" class="btn sm" data-pf-up="${i+1}" aria-label="Move ${esc(s.name)} down"${i<PF.steps.length-1?'':' disabled'}>↓</button><button type="button" class="btn sm" data-pf-rm="${i}" aria-label="Remove step ${esc(s.name)}">Remove</button></span></div>
    ${['GET','DELETE'].includes(s.method)?'':`<textarea class="mono" data-f="text" rows="${Math.min(24,Math.max(1,s.text.split('\n').length))}" spellcheck="false" aria-label="Body of ${esc(s.name)}, JSON" placeholder="No body">${esc(s.text)}</textarea>`}</div>`).join('');
  const w=PF.steps.find(s=>!s.once),n=w?w.name:'orders';
  $('#pfWords').innerHTML=`<dl class="pf-words">${[[n,'the id of the record that step made, or the first one it found'],[n+'.status','a value from the answer of that step; in lists count from 0: items.0.price'],['user}} {{password','the account of the user'],['unique','text that is different in every pass'],['today+3','a date, here in three days; also today and now']].map(([k,t])=>`<dt class="mono">{{${esc(k)}}}</dt><dd>${esc(t)}</dd>`).join('')}</dl>`;
}
function pfRender(){
  const d=PF.d;if(!d)return;
  const live=d.runs.find(r=>r.status==='running');
  $('#pfBase').innerHTML=d.base?`Paths are added to <span class="mono">${esc(d.base)}</span>.${PF.mode==='scenario'?d.readOnly?' The environment is read only in Sources, so a scenario may only read.':'':' Only GET requests are sent.'}`:'Add the address of the test environment API in <a href="#sources" data-tab-link="sources">Sources</a> first.';
  $('#pfGo').disabled=!d.base||!!live;$('#pfGo').textContent=live?'Running…':'Start test';$('#pfStop').hidden=!live;$('#pfStop').disabled=!!(live&&live.stopping);$('#pfStop').textContent=live&&live.stopping?'Stopping…':'Stop';
  const nb=$('#nb-performance');nb.hidden=!live;
  const used=new Set($('#pfPaths').value.split('\n').map(x=>x.trim()));
  const sg=d.suggestions.filter(s=>!used.has(s.path)).slice(0,12);
  $('#pfSuggest').innerHTML=sg.length?'<span>From your specification:</span>'+sg.map(s=>`<button type="button" class="btn sm mono" data-pf-add="${esc(s.path)}" title="${esc(s.summary)}">${esc(s.path)}</button>`).join(''):'';
  const r=d.runs.find(x=>x.id===PF.sel)||d.runs[0];
  $('#pfOut').innerHTML=r?pfResult(r,d.runs):'<div class="muted-note">No test yet. Start with a few paths your users open most.</div>';
  $('#pfHist').innerHTML=d.runs.length>1?d.runs.map(x=>`<button type="button" class="pf-h${x===r?' on':''}" data-pf-run="${x.id}"><span class="qt-chip ${pfChip(x)[0]}">${pfChip(x)[1]}</span><span>${esc(fmt(x.at))}</span><span class="cx-dim">${pfWhat(x.plan)}, up to ${x.plan.users} user${x.plan.users>1?'s':''}${x.push?`, push ${esc(x.push.commit.slice(0,8))}`:''}</span></button>`).join(''):'';
  $('#pfHistBox').hidden=d.runs.length<2;
  clearTimeout(PF.timer);
  if(live)PF.timer=setTimeout(()=>{if(!$('#view-performance').hidden)loadPerformance()},1500);
}
const pfWhat=p=>p.scenario?`scenario of ${p.scenario.steps.length} step${p.scenario.steps.length>1?'s':''}`:`${p.paths.length} path${p.paths.length>1?'s':''}`;
const pfChip=r=>r.status==='running'?['','running']:r.status==='cancelled'?['warn','stopped']:r.status==='failed'?['bad','no result']:r.result.verdict==='pass'?['ok','goal met']:['bad','goal missed'];
function pfResult(r,all){
  const j=r.result,p=r.plan,old=r.against||j&&j.against&&all.find(x=>x.id===j.against);
  const good=s=>s.requests&&s.p95<=p.goalMs&&s.failed/s.requests*100<=p.goalErrors&&s.failed<s.requests;
  const delta=s=>{const o=old&&old.steps.find(x=>x.users===s.users);if(!o)return '';const list=j.slower.some(x=>x.users===s.users)?'bad':j.faster.some(x=>x.users===s.users)?'ok':'';const n=Math.round(s.p95-o.p95);return `<span class="pf-d ${list}">${n>0?'+':n<0?'−':'±'}${pfMs(Math.abs(n))}</span>`};
  const errs=s=>s.failed?`<span class="${good(s)?'':'pf-bad'}" title="${esc(Object.entries(s.errors).map(([k,n])=>k+': '+n).join('\n'))}">${Math.round(s.failed/s.requests*1000)/10} %</span>`:'0';
  const row=(s,name,first)=>`<tr${first&&!good(s)?' class="pf-miss"':''}><td>${name}</td><td class="r">${s.perSecond===undefined?s.requests:s.perSecond}</td><td class="r">${s.requests>s.failed?pfMs(s.p50):'–'}</td><td class="r"><b>${s.requests>s.failed?pfMs(s.p95):'–'}</b>${first?delta(s):''}</td><td class="r">${s.requests>s.failed?pfMs(s.p99):'–'}</td><td class="r">${errs(s)}</td></tr>`;
  const table=(head,unit,rows)=>`<div class="tr-wrap"><table class="dtbl pf-t"><thead><tr><th>${head}</th><th class="r">${unit}</th><th class="r">Half within</th><th class="r">95 % within</th><th class="r">99 % within</th><th class="r">Errors</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const worst=r.steps[r.steps.length-1];
  const left=p.steps.length-r.steps.length;
  return `${j?`<p class="pf-say">${esc(j.text)}</p>`:r.status==='running'&&r.cleaning!==undefined?`<p class="pf-say">Deleting what the test created: ${r.cleaning} left.</p>`:r.status==='running'&&p.scenario&&r.stopping?'<p class="pf-say">Stopping. Open requests are finished first.</p>':r.status==='running'?`<p class="pf-say">Testing with ${p.steps[Math.min(r.steps.length,p.steps.length-1)]} user${p.steps[Math.min(r.steps.length,p.steps.length-1)]>1?'s':''} at once. About ${Math.max(1,Math.round(left*p.stepS))} s left.</p>`:''}
    ${r.error?`<div class="chk bad">${esc(r.error)}</div>`:''}${r.note?`<div class="chk warn">${esc(r.note)}</div>`:''}
    ${j&&j.note?`<div class="chk warn">${esc(j.note)}</div>`:''}${pfRecords(r)}
    ${j&&(j.slower.length||(j.slowerParts||[]).length)?`<div class="chk bad">Slower than on ${esc(fmt(old?old.at:r.at))}: ${[...j.slower.map(x=>`with ${x.users} user${x.users>1?'s':''} ${pfMs(x.from)} → ${pfMs(x.to)}`),...(j.slowerParts||[]).map(x=>`${esc(x.name)} ${pfMs(x.from)} → ${pfMs(x.to)}`)].join(', ')}.</div>`:''}
    ${j&&j.busy?'<div class="chk warn">This computer was busy during the test, so the times may be too high. Close other programs and run it again.</div>':''}
    ${r.steps.length?table('Users at once','Requests/s',r.steps.map(s=>row(s,s.users,true)).join('')):''}
    <p class="muted-note">Goal: 95 % of answers within ${pfMs(p.goalMs)}, at most ${p.goalErrors} % errors. ${p.stepS} s with each number of users.${old?` Change against ${esc(fmt(old.at))}.`:''}</p>
    ${worst&&worst.flows&&worst.flows.done?`<p class="muted-note">Whole scenario with ${worst.users} user${worst.users>1?'s':''}, without the pauses: half within ${pfMs(worst.flows.p50)}, 95 % within ${pfMs(worst.flows.p95)}. Finished ${worst.flows.done} time${worst.flows.done>1?'s':''}${worst.flows.broken?`, broken off ${worst.flows.broken}`:''}.</p>`:''}
    ${worst&&worst.paths.length>1?`<h3 class="pf-sub">${p.scenario?'Steps':'Paths'}, with ${worst.users} user${worst.users>1?'s':''}</h3>`+table(p.scenario?'Step':'Path','Requests',(p.scenario?worst.paths:[...worst.paths].sort((a,b)=>b.p95-a.p95)).map(s=>row(s,p.scenario?esc(s.path):`<span class="mono">${esc(s.path)}</span>`)).join('')):''}
    ${r.status!=='running'?`<div class="pf-acts"><button type="button" class="btn sm" data-pf-again="${r.id}">Use these settings</button><button type="button" class="btn sm" data-pf-del="${r.id}">Delete</button>${r.push?`<span class="cx-dim">Started by push ${esc(r.push.commit.slice(0,8))} on ${esc(r.push.branch)}.</span>`:r.status==='done'?'<a href="#cicd" data-tab-link="cicd">Repeat it after each push</a>':''}</div>`:''}`;
}
/* What a scenario created, and whether it is gone. */
function pfRecords(r){
  const c=r.records;if(!c||(!c.made&&!c.left))return r.maybe?pfMaybe(r):'';
  const n=x=>`${x} record${x===1?'':'s'}`;
  return `<div class="chk ${c.left?'warn':'ok'}">${c.left?`${n(c.made)} created, ${c.left} still on the environment. ${esc(c.text)} See <a href="#testdata" data-tab-link="testdata">Test data</a>.`:`${n(c.made)} created and deleted again.`}</div>${r.maybe?pfMaybe(r):''}`;
}
const pfMaybe=r=>`<div class="chk warn">${r.maybe} request${r.maybe===1?'':'s'} that create${r.maybe===1?'s':''} a record got no answer. A record may have stayed that Flawtrace does not know.</div>`;
(function(){
  const root=$('#view-performance');if(!root)return;
  const act=async f=>{$('#pfErr').textContent='';try{PF.d=await f();pfRender()}catch(e){$('#pfErr').textContent=e.message}};
  $('#pfGo').onclick=()=>{
    const users=Number($('#pfUsers').value)||1;
    const b={users:$('#pfUsers').value,stepS:$('#pfTime').value,goalMs:$('#pfGoal').value,goalErrors:$('#pfErrors').value},sc=PF.mode==='scenario';
    if(sc){
      $('#pfErr').textContent='';
      try{b.scenario={steps:PF.steps.map(s=>{let body=null;if(s.text.trim()&&!['GET','DELETE'].includes(s.method))try{body=JSON.parse(s.text)}catch(e){throw new Error(`${s.name}: the body is not valid JSON. ${e.message}`)}return {name:s.name,method:s.method,path:s.path,once:s.once,body}}),pauseS:$('#pfPause').value,auth:$('#pfAuth').value,accounts:$('#pfAccounts').value}}catch(e){$('#pfErr').textContent=e.message;return}
    }else b.paths=$('#pfPaths').value;
    const writes=sc&&PF.steps.some(s=>s.method!=='GET'&&!s.once);
    if(!confirm(`Send ${sc?'the scenario':'GET requests'} to ${PF.d.base} with up to ${users} user${users>1?'s':''} at once?\n\n${writes?'It creates records again and again and deletes them after the test. E-mails and other effects of the application cannot be taken back.\n\n':''}Others who use this environment will notice the load. Use a test environment you are allowed to load.`))return;
    PF.sel='';
    act(()=>post('/api/performance',b).catch(e=>{if(e.code!=='STAY')throw e;if(!confirm(`${e.message}\n\nStart anyway?`))return PF.d;return post('/api/performance',{...b,stay:true})}));
  };
  $('#pfStop').onclick=()=>act(()=>post('/api/performance/stop',{}));
  document.querySelectorAll('[data-pf-mode]').forEach(b=>b.addEventListener('click',()=>{pfMode(b.dataset.pfMode);pfRender()}));
  const add=async()=>{
    const want=$('#pfAdd').value.trim();if(!want)return;$('#pfErr').textContent='';
    try{const r=await post('/api/performance/draft',{want:/^\//.test(want)?'GET '+want:want,have:PF.steps.map(s=>({name:s.name,method:s.method,path:s.path}))});
      const fresh=r.steps.map(pfStep),at=PF.steps.filter(s=>s.once).length;
      if(fresh[0].once)PF.steps.splice(at,0,...fresh);else PF.steps.push(...fresh);
      PF.notes=[...new Set([...PF.notes,...r.notes])];
      if(fresh[0].once)$('#pfUsersBox').open=true;if(r.auth&&!$('#pfAuth').value.trim())$('#pfAuth').value=r.auth;
      $('#pfAdd').value='';pfEditor();$('#pfAdd').focus()}catch(e){$('#pfErr').textContent=e.message}
  };
  $('#pfAddGo').onclick=add;
  $('#pfAdd').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();add()}});
  $('#pfSteps').addEventListener('input',e=>{const t=e.target,box=t.closest('[data-pf-step]'),k=t.dataset.f;if(!box||!k)return;const s=PF.steps[+box.dataset.pfStep];s[k]=k==='once'?t.checked:t.value;if(k==='method'){pfEditor();const again=document.querySelector(`[data-pf-step="${box.dataset.pfStep}"] [data-f=method]`);if(again)again.focus()}});
  root.addEventListener('click',e=>{
    const b=e.target.closest('[data-pf-up],[data-pf-rm],[data-pf-add],[data-pf-run],[data-pf-again],[data-pf-del]');if(!b)return;const k=b.dataset;
    if(k.pfUp){const i=+k.pfUp;[PF.steps[i-1],PF.steps[i]]=[PF.steps[i],PF.steps[i-1]];pfEditor()}
    else if(k.pfRm){PF.steps.splice(+k.pfRm,1);if(!PF.steps.length)PF.notes=[];pfEditor()}
    else if(k.pfAdd){const t=$('#pfPaths');t.value=(t.value.trim()?t.value.trim()+'\n':'')+k.pfAdd;pfRender()}
    else if(k.pfRun){PF.sel=k.pfRun;pfRender()}
    else if(k.pfAgain){pfUse(PF.d.runs.find(x=>x.id===k.pfAgain).plan);pfRender()}
    else if(k.pfDel&&confirm('Delete this result?')){PF.sel='';act(()=>api('/api/performance/'+k.pfDel,{method:'DELETE'}))}
  });
})();
