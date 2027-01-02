// QA Agents UI: Full tests. Klasyczny skrypt: wszystkie pliki z js/ dzielą jeden zakres globalny i ładują się po kolei (kolejność jest istotna).
/* ---------- Full tests: the whole flow of one task, from 0 to 100% (server side: lib/pipeline.js) ---------- */
const ftAg=(v,k,d)=>(v.options&&v.options.agents&&v.options.agents[k])||d;
/** @type {any[]} */
const FT_STAGES=[
  ['static','Static review','Is the task consistent, possible and complete?',v=>ftAg(v,'static','static')],
  ['whitebox','Whitebox','The change in the code, its integrations and what it breaks',v=>ftAg(v,'whitebox',v.options.family)],
  ['analysis','Test analysis','Strategy, test conditions with priority and the coverage matrix that aim the design (what Test Flow\'s Analysis did)',v=>ftAg(v,'analysis','analysis')],
  ['design','Test design','Blackbox checks, aimed by the phases above',v=>ftAg(v,'design','design')],
  ['api','QA MCP (API)','Runs the checks that endpoints can verify',v=>ftAg(v,'api','execution')],
  ['ui','UI Tests','Runs the checks that are visible on the page',v=>ftAg(v,'ui','uitest')],
];
const FT_PILL={queued:['p-queued','Queued'],running:['p-running','Running'],done:['p-done','Done'],failed:['p-failed','Failed'],cancelled:['p-cancelled','Cancelled'],skipped:['p-cancelled','Skipped'],pending:['p-cancelled','Waiting'],paused:['p-failed','Needs you'],waiting:['p-failed','Needs you']};
const FT_STAGE_OF={step:'Your step',env:'Environment check',data:'Test data',static:'Static review',whitebox:'Whitebox',analysis:'Test analysis',design:'Test design',execute:'Execution',confirm:'Confirmation',done:'Finished'};
const FT_LOGINS=loginForm('ft');
let FT={cases:[],sel:null,view:null,sig:'',conf:null,ag:null,decisions:{},docs:null,timer:null,defects:[],jira:false,share:null,shareMsg:null,prDraft:''};
const ftPill=s=>{const [c,l]=FT_PILL[s]||FT_PILL.pending;return `<span class="pill ${c}"><span class="d"></span>${l}</span>`};
const ftMoney=n=>n?'$'+Number(n).toFixed(2):'$0';

/* ---- form ---- */
const FT_KEYS=['ftFam','ftUrl','ftBudget'];
/* Which phases the user wants. Static and design are the base of the others, but none is forced: any subset runs. */
/** @type {any[]} */
const FT_PRESETS=[['all','Everything',['static','whitebox','analysis','design','api','ui']],['review','Review only',['static','whitebox']],['design','Review + design',['static','whitebox','design']],['exec','Execute only',['api','ui']]];
const FT_DEFAULT_SEL=['static','whitebox','design','api'];
function ftSel(){try{const a=JSON.parse(localStorage.getItem('ft.sel')||'null');if(Array.isArray(a))return a.filter(k=>FT_STAGES.some(s=>s[0]===k))}catch(_){}return FT_DEFAULT_SEL.slice()}
function ftSetSel(a){FT.pick=a;try{localStorage.setItem('ft.sel',JSON.stringify(a))}catch(_){}ftRenderForm()}
/* A phase that cannot run right now, with the reason (shown on the card). */
function ftBlocked(k){
  const ag=FT.ag;if(!ag)return '';
  if(k==='api'&&!ag.api)return 'No test environment connected under Sources';
  if(k==='whitebox'&&!ag.whitebox.length)return 'The Analyses agent is not available';
  if(k==='ui'&&!ag.ui)return 'UI Tests is not available';
  if(k==='analysis'&&ag.analysis===false)return 'The Analysis agent is not available';
  return '';
}
const FT_NEEDS={whitebox:'Runs only when the change is already in the code',ui:'Needs a page address'};
function ftRestore(){try{const s=JSON.parse(localStorage.getItem('ft.opts')||'{}');for(const k of FT_KEYS){const e=$('#'+k);if(!e||s[k]===undefined)continue;if(e.type==='checkbox')e.checked=!!s[k];else e.value=s[k]}}catch(_){}}
function ftSaveOpts(){try{const s={};for(const k of FT_KEYS){const e=$('#'+k);s[k]=e.type==='checkbox'?e.checked:e.value}localStorage.setItem('ft.opts',JSON.stringify(s))}catch(_){}}
function ftRenderForm(){
  const ag=FT.ag||{whitebox:[],api:false,ui:true};
  if(!FT.pick)FT.pick=ftSel();
  FT.pick=FT.pick.filter(k=>!ftBlocked(k));
  const on=new Set(FT.pick);
  void ag;
  /* The picker: one card per phase, any subset. A phase that cannot run says why and stays off. */
  $('#ftPicks').innerHTML=FT_STAGES.map(([k,name,desc])=>{
    const bl=ftBlocked(k),sel=on.has(k)&&!bl;
    /* The card shows only why a phase cannot run; what it does is in the tooltip. */
    const what=k==='whitebox'||k==='ui'?desc+'. '+FT_NEEDS[k]+'.':desc;
    return `<button type="button" class="ft-pick${sel?' on':''}" data-pick="${k}" aria-pressed="${sel}" ${bl?'disabled':''} title="${esc(what)}"><span class="ft-pick-ck">${sel?'✓':''}</span><span class="ft-pick-tx"><b>${name}</b>${bl?`<small>${esc(bl)}</small>`:''}</span></button>`;
  }).join('');
  $('#ftPresets').innerHTML='<span class="muted-note">Presets</span>'+FT_PRESETS.map(([id,label,keys])=>`<button type="button" class="chip${keys.filter(k=>!ftBlocked(k)).length===FT.pick.length&&keys.filter(k=>!ftBlocked(k)).every(k=>on.has(k))?' on':''}" data-preset="${id}">${label}</button>`).join('');
  $('#ftUiBox').hidden=!on.has('ui');
  ftRenderData(on);
  ftRenderDraft();
  arFormAgents();
  const names=Object.fromEntries(FT_STAGES.map(s=>[s[0],s[1]]));
  const plan=FT_STAGES.map(s=>s[0]).filter(k=>on.has(k)).map(k=>names[k]+(k==='ui'&&!$('#ftUrl').value.trim()?' (needs a page address)':''));
  $('#ftPlan').textContent=plan.length?'':'Pick at least one phase.';
  $('#ftGo').disabled=!plan.length;
  ftEstimate(plan.length>0);
}
/* The data sets of the Test data page; the choice is kept for the next test. */
function ftRenderData(on){
  const sets=FT.dataSets||[],e=$('#ftData');
  $('#ftDataBox').hidden=!sets.length||!(on.has('api')||on.has('ui'));
  if(FT.dataSet===undefined)try{FT.dataSet=localStorage.getItem('ft.data')||''}catch(_){FT.dataSet=''}
  if(!sets.some(s=>s.id===FT.dataSet))FT.dataSet='';
  e.innerHTML='<option value="">None</option>'+sets.map(s=>`<option value="${esc(s.id)}"${s.id===FT.dataSet?' selected':''}>${esc(s.name)}</option>`).join('');
}
$('#ftData').onchange=()=>{FT.dataSet=$('#ftData').value;try{localStorage.setItem('ft.data',FT.dataSet)}catch(_){}};
/* The estimate beside Run: the picked phases, and the agent steps of the draft when it is added. */
function ftEstimate(any=true){
  if(!any)return;
  const st=FT.draftOn?((FT.draft||{}).steps||[]).filter(x=>x.agent).map(x=>x.agent+':'+x.slot):[];
  showEstimate($('#ftGo'),'fulltest','&phases='+FT.pick.join(',')+'&family='+encodeURIComponent($('#ftFam').value||'core')+(st.length?'&steps='+encodeURIComponent(st.join(',')):''));
}
/* The tester's own steps from the System map draft: off by default, copied into the test when it starts. */
const FT_SLOT={start:'before the review',static:'after the static review',whitebox:'after the whitebox',analysis:'after the analysis',design:'after the design',execute:'with the tracks',confirm:'after you confirm'};
function ftRenderDraft(){
  const box=$('#ftDraft'),d=FT.draft||{steps:[],designOnly:[]};
  box.hidden=!d.steps.length&&!d.designOnly.length;
  if(box.hidden)return;
  const n=d.steps.length;
  box.innerHTML=(n?`<label class="ft-draft-on"><input type="checkbox" id="ftDraftOn"${FT.draftOn?' checked':''}> <span>Add ${n===1?'the step':'the '+n+' steps'} of my process draft</span></label>
    <ul class="ft-draft-list">${d.steps.map(x=>`<li><b>${esc(x.name)}</b> <span class="muted-note">${x.kind==='human'?'your decision, ':''}${esc(FT_SLOT[x.slot]||x.slot)}${x.stopsOnFail?', stops the test when it fails':''}</span></li>`).join('')}</ul>
    <div class="help">From the System map. Agent steps run real agents and are paid for like any phase; when added, the estimate beside Run includes them.</div>`:'')
    +(d.designOnly.length?`<div class="help">Not run, a design only: ${d.designOnly.map(x=>`${esc(x.name)} (${esc(x.why)})`).join('; ')}. <a href="#systemmap" data-tab-link="systemmap">Open the System map</a></div>`:'');
  const cb=$('#ftDraftOn');if(cb)cb.onchange=()=>{FT.draftOn=cb.checked;ftEstimate(!$('#ftGo').disabled)};
}
/* Before anything is spent: is the task ready to be tested? Shown once per task text; pressing Run again starts anyway. */
function ftReadyHtml(r){
  return '<div class="ft-ready"><b>Before you start</b>'+r.items.map(i=>'<div class="chk '+(i.level==='stop'?'bad':'warn')+'">'+esc(i.text)+'</div>').join('')
    +'<div class="hint">Fix the task and run again, or press Run full test once more to start as it is.</div></div>';
}
async function ftStart(){
  $('#ftErr').textContent='';$('#ftGo').disabled=true;
  const stages=Object.fromEntries(FT_STAGES.map(x=>[x[0],(FT.pick||[]).includes(x[0])]));
  const sig=JSON.stringify([$('#ftTask').value,$('#ftDetails').value,stages,$('#ftUrl').value]);
  if(FT.readySig!==sig){
    try{
      const r=await post('/api/fulltest/readiness',{task:$('#ftTask').value,details:$('#ftDetails').value,stages,url:$('#ftUrl').value});
      if(r.items&&r.items.length){FT.readySig=sig;$('#ftErr').innerHTML=ftReadyHtml(r);ftRenderForm();return}
    }catch(_){/* the check is advice; a failed check never blocks the start */}
  }
  FT.readySig=null;
  try{
    ftSaveOpts();
    const agents=arChosen();if(['core','svc','mcp'].includes(agents.whitebox))$('#ftFam').value=agents.whitebox;
    const v=await post('/api/fulltest',{draftSteps:!!(FT.draftOn&&(FT.draft||{steps:[]}).steps.length),task:$('#ftTask').value,details:$('#ftDetails').value,at:$('#ftAt').value,family:$('#ftFam').value,agents,stages,url:$('#ftUrl').value,...FT_LOGINS.body(),budgetUsd:$('#ftBudget').value,expectVersion:$('#ftVersion').value,dataSet:$('#ftDataBox').hidden?'':$('#ftData').value});
    $('#ftTask').value='';$('#ftDetails').value='';FT_LOGINS.clear();
    if($('#ftRemember').checked&&!$('#ftRememberBox').hidden)arRemember(agents);
    FT.sel=v.id;FT.decisions={};FT.docs=null;await ftRefresh(true);
  }catch(e){$('#ftErr').textContent=e.message}
  ftRenderForm();
}

/* Failure screenshots the agent saved for the tester (fail-<n>.jpeg): small, each opens full size. */
function ftShots(list,src){return (list||[]).length?'<div class="fail-shots">'+list.map(f=>`<a href="${esc(src(f))}" target="_blank" rel="noopener" title="${esc(f)}"><img src="${esc(src(f))}" alt="Failure screenshot ${esc(f)}" loading="lazy"></a>`).join('')+'</div>':''}
/* Evidence beside a result to confirm: the calls the error cites (request and answer), or the run with the browser steps. */
function ftEvidence(i){
  if(i.evidence&&i.evidence.length)return '<details class="ft-ev"><summary>Evidence: '+i.evidence.map(e=>esc(e.ref+' '+(e.endpoint||'')+(e.status!=null?' → '+e.status:''))).join(', ')+'</summary>'
    +i.evidence.map(e=>'<div class="mono"><b>'+esc(e.ref)+'</b> '+esc(e.url||e.endpoint)+(e.request?'<pre>sent: '+esc(e.request)+'</pre>':'')+'<pre>answer: '+esc(e.response)+'</pre>'+(e.log?'<pre>logged: '+esc(e.log)+'</pre>':'')+'</div>').join('')+'</details>';
  if(i.noEvidence)return '<div class="ft-sub chk warn">No evidence: the error cites no call of this run. Check it yourself before you confirm it as a defect.</div>';
  if(i.runId)return ftShots(i.shots,f=>'/api/runs/'+encodeURIComponent(i.runId)+'/replay/'+encodeURIComponent(f))+'<div class="ft-sub"><button type="button" class="linkbtn" data-tab="uitest" data-open-run="'+esc(i.runId)+'">Open the UI run with every browser step</button></div>';
  return '';
}

/* Why a result is where it is in the list: severity, how sure it is, the lines of one cause, the same thing in another phase. */
const FT_CONF={confirmed:['Repeated','ok'],likely:['Not repeated',''],check:['Check by hand','warn']};
function ftTags(i){
  const c=FT_CONF[i.confidence];
  return (i.severity?`<span class="ft-tag ${i.severity==='critical'||i.severity==='high'?'bad':''}">${esc(i.severity)}</span>`:'')
    +(c?`<span class="ft-tag ${c[1]}" title="${esc(i.why||'')}">${c[0]}</span>`:'');
}
function ftRelated(i){
  return (i.also&&i.also.length?`<div class="ft-sub">Looks like the same problem as: ${i.also.map(a=>esc(a.title)).join('; ')}</div>`:'')
    +(i.members&&i.members.length?`<details class="ft-ev"><summary>${i.members.length} failed ${i.members.length===1?'line':'lines'}: ${i.members.map(m=>esc(m.ref)).join(', ')}</summary>${i.members.map(m=>`<div class="ft-sub"><b>${esc(m.ref)}</b> ${esc(m.text)}</div>`).join('')}</details>`:'')
    +(i.confidence==='check'&&!i.noEvidence&&i.why?`<div class="ft-sub chk warn">${esc(i.why)}</div>`:'');
}

/* ---- list ---- */
function ftRenderList(){
  $('#ftListCount').textContent=FT.cases.length?String(FT.cases.length):'';
  $('#ftList').innerHTML=FT.cases.length?FT.cases.map(c=>`<div class="item ${c.id===FT.sel?'on':''}" data-ft="${c.id}" title="${esc(c.ticket)}">
    <div class="top"><span class="tk">${esc(String(c.ticket).length>70?String(c.ticket).slice(0,69).trimEnd()+"…":c.ticket)}</span>${c.sample?'<span class="ft-tag">Sample</span>':''}${ftEnd(c)}</div>
    <small>${esc(FT_STAGE_OF[c.stage]||'')}${c.stage?' · ':''}${new Date(c.createdAt).toLocaleString()} · ${ftMoney(c.costUsd)}</small></div>`).join('')
    :'<div class="list-empty">No full tests yet. Run the first one above.</div>';
  /* Test Flow is inside Full test now; the runs of its earlier chains stay readable from here. */
  const oldFlow=RUNS.some(r=>TAB_OF(r.agent)==='flow'&&!/^fulltest:|^ci/.test(r.source||''));
  if(oldFlow)$('#ftList').insertAdjacentHTML('beforeend','<div class="muted-note ft-oldflow"><a href="#flow" data-tab-link="flow">Earlier Test Flow runs</a></div>');
}

/* ---- detail ---- */
function ftStageRow(v,[k,name,desc,agentOf]){
  const s=v.stages[k]||{status:'skipped',note:'not selected'};
  const link=s.runId?`<button class="btn sm" data-ft-open="${s.runId}" data-ft-agent="${agentOf(v)}">Open run</button>`:'';
  return `<div class="ft-row"><div class="ft-main"><b class="tip-anchor">${name}</b><span class="help">${esc(desc)}</span> <span class="ft-agent">${esc(arLabel(agentOf(v)))}</span> ${ftPill(s.queued?'queued':s.status)}${s.reused?'<div class="ft-sub">Kept from the earlier test: not run again, and its cost is not counted here.</div>':''}${s.queued?`<div class="ft-sub">${esc(queuedText(s.queued))}</div>`:''}${s.note?`<div class="ft-sub">${esc(enT(s.note))}</div>`:''}</div><div class="ft-side">${s.costUsd?`<span class="muted-note">${ftMoney(s.costUsd)}${s.costUnknown?'+':''}</span>`:s.costUnknown?'<span class="muted-note">cost unknown</span>':''}${s.priorUsd&&!s.reused?`<span class="muted-note" title="What the earlier tries of this phase cost. It counts in the total and the budget.">earlier tries ${ftMoney(s.priorUsd)}</span>`:''}${link}</div></div>`;
}
/* The tester's steps of one slot, as rows like the phases. */
function ftStepRows(v,slot){
  return ((v.options&&v.options.steps)||[]).filter(x=>x.slot===slot).map(x=>{
    const s=(v.steps||{})[x.id]||{status:'pending'};
    const pill=s.status==='waiting'?'waiting':s.status;
    const link=s.runId?`<button class="btn sm" data-ft-open="${esc(s.runId)}" data-ft-agent="${esc(x.agent)}">Open run</button>`:'';
    const who=x.kind==='human'?'You':arLabel(x.agent);
    return `<div class="ft-row ft-step"><div class="ft-main"><b class="tip-anchor">${esc(x.name)}</b><span class="help">Your step, from the process draft on the System map${x.what?': '+esc(x.what):''}${x.stopsOnFail?' A failure stops the test.':''}</span> <span class="ft-agent">${esc(who)}</span> ${ftPill(pill)}${s.reused?'<div class="ft-sub">Kept from the earlier test.</div>':''}${s.note?`<div class="ft-sub">${esc(s.note)}</div>`:''}</div><div class="ft-side">${s.costUsd?`<span class="muted-note">${ftMoney(s.costUsd)}</span>`:''}${s.priorUsd&&!s.reused?`<span class="muted-note" title="What the earlier tries of this step cost. It counts in the total and the budget.">earlier tries ${ftMoney(s.priorUsd)}</span>`:''}${link}</div></div>`;
  }).join('');
}
const ftRowsWith=(v,list)=>list.map(s=>ftStageRow(v,s)+ftStepRows(v,s[0])).join('');
/* The environment check before execution: up, sign-in, API key, the expected version. */
const FT_ENV={running:['p-running','Checking'],ok:['p-done','Ready'],failed:['p-failed','Not ready'],'deploy-wait':['p-running','Waiting for deploy'],recheck:['p-running','Checking']};
function ftEnvRow(v){
  const e=v.env;
  const exp=v.options.commit?'commit '+v.options.commit.slice(0,7):v.options.expectVersion?'version '+v.options.expectVersion:'';
  if(!e)return (v.stages.api.status==='pending'||v.stages.ui.status==='pending')?`<div class="ft-row"><div class="ft-main"><b class="tip-anchor">Environment check</b><span class="help">Before execution: the environment answers, the sign-in and the API key work${exp?', '+esc(exp)+' is deployed':''}. No model call.</span> ${ftPill('pending')}</div></div>`:'';
  const [c,l]=FT_ENV[e.status]||FT_ENV.running;
  const wait=e.status==='deploy-wait'&&e.until?` Checking again every 30 s until ${new Date(e.until).toLocaleTimeString()}.`:'';
  const lines=(e.checks||[]).map(x=>`<li>${x.ok?(x.warn?'⚠':'✓'):'✗'} <b>${esc(x.name)}</b>: ${esc(x.detail)}</li>`).join('');
  const ver=e.version?` · reports ${esc(e.version.value)}`:'';
  return `<div class="ft-row"><div class="ft-main"><b>Environment check</b> <span class="pill ${c}"><span class="d"></span>${l}</span><div class="ft-sub">${exp?'Expected '+esc(exp)+ver+'. ':ver?'Version'+ver+'. ':''}${esc(e.status==='deploy-wait'?String(e.reason||'').replace(/\.?$/,'.'):'')}${wait}</div>${lines?`<ul class="ft-list">${lines}</ul>`:''}</div></div>`;
}
/* The test data of this test: created before execution, deleted when the test ends (lib/pipeline.js dataReady, settleData). */
const FT_DATA={'':['p-cancelled','Waiting'],waiting:['p-queued','Queued'],preparing:['p-running','Creating'],ready:['p-done','Ready'],failed:['p-failed','Not created'],cleaning:['p-running','Deleting'],cleaned:['p-done','Deleted'],left:['p-failed','Not all deleted']};
function ftDataRow(v){
  const o=v.options.dataSet,d=v.data;if(!o||((!d||!d.status)&&['done','cancelled','failed'].includes(v.status)))return '';
  const [c,l]=FT_DATA[d?d.status:'']||FT_DATA[''];
  return `<div class="ft-row"><div class="ft-main"><b class="tip-anchor">Test data</b><span class="help">Created before execution and deleted when the test ends, after you confirm the results. No model call.</span> <span class="pill ${c}"><span class="d"></span>${l}</span><div class="ft-sub">${esc(o.name)} (${esc(o.about)})${d&&d.text?'. '+esc(d.text):''}${d&&d.status==='left'?' <a href="#testdata" data-tab-link="testdata">Open Test data</a>':''}</div></div></div>`;
}
/* ---- the same ticket tested before (lib/pipeline.js compare) ---- */
const FT_SEEN={new:['New',''],again:['Still there','bad'],rejected:['Rejected last time','warn']};
function ftSeenTag(v,i){const m=v.compare&&v.compare.marks[i.id],t=m&&FT_SEEN[m];return t?`<span class="ft-tag ${t[1]}" title="Compared with the run of ${esc(new Date(v.compare.prevAt).toLocaleString())}">${t[0]}</span>`:''}
function ftCompareHtml(v){
  const c=v.compare;if(!c)return '';
  const n=c.counts,parts=[`${n.new} new`,`${n.again} still there`];if(n.rejected)parts.push(`${n.rejected} rejected last time`);parts.push(`${n.gone} not seen again`);
  return `<div class="ft-cmp"><span class="tip-anchor">Compared with the run of ${esc(new Date(c.prevAt).toLocaleString())}: ${parts.join(', ')}.</span><span class="help">The same ticket was tested before. Results are matched by their wording, layer by layer, only where both runs executed that layer. A defect of the last run that this run did not see again may be fixed, or this run did not reach it.</span>`
    +(c.gone.length?`<details class="ft-ev"><summary>Not seen again (fixed?)</summary><ul class="ft-list">${c.gone.map(g=>`<li>${g.layer.toUpperCase()} · ${esc(g.title)}</li>`).join('')}</ul></details>`:'')+'</div>';
}
/* Errors in the log of the application during the tests (lib/inside.js): shown beside the results, never a result by themselves. */
function ftAppLogHtml(v){
  const l=v.appLog||[];if(!l.length)return '';
  return `<details class="ft-ev"><summary>The application logged ${l.length===1?'an error':l.length+' different errors'} during the tests</summary>${l.map(e=>`<pre class="mono">${e.times>1?e.times+' times: ':''}${esc(e.text)}</pre>`).join('')}</details>`;
}
function ftConfirmHtml(v){return ftAppLogHtml(v)+ftConfirmBody(v)}
function ftConfirmBody(v){
  const c=v.confirm;
  if(v.checking)return '<div class="ft-sub">Repeating the failed calls without the model, to see whether they fail again…</div>';
  if(c.status==='pending')return '<div class="ft-sub">Appears when the execution tracks have finished.</div>';
  if(c.status==='done'){
    if(c.auto)return `<div class="ft-sub">${v.outcome==='reviewed'?'No test was executed: only the phases above ran.':v.gaps.length?'Nothing failed in what was tested.':'Nothing failed, so nothing needed confirmation.'}</div>`;
    return ftCompareHtml(v)+ftAloneHtml(v)+'<ul class="ft-list">'+c.items.filter(i=>i.decision!=='defect').map(i=>`<li>Not a defect · ${i.layer.toUpperCase()} · ${esc(i.title)}</li>`).join('')+'</ul>'+(c.note?`<div class="ft-sub">Your note: ${esc(c.note)}</div>`:'')+ftDefectsHtml();
  }
  const broken=['api','ui'].filter(k=>['failed','cancelled'].includes(v.stages[k].status));
  return `<div class="ft-sub">Decide for each result: one row is one problem, the surest first. Confirmed defects go to the documentation, and autotests will assert the correct behaviour for them. Nothing is run again.</div>`
    +ftCompareHtml(v)+(broken.length?`<div class="ft-warn">${broken.map(k=>k.toUpperCase()).join(' and ')} track did not finish, so its results are missing.</div>`:'')
    +(c.items.some(i=>i.layer==='step')?'<div class="ft-sub">A STEP row is one of your own steps from the process draft. It is kept in this test, but not filed in the Bug registry: it has no calls or page steps to retest.</div>':'')
    +ftAloneHtml(v)+c.items.filter(i=>!i.decision).map(i=>{const d=FT.decisions[i.id]||'defect';return `<div class="ft-item"><div class="ft-main"><div class="ft-tags"><span class="rv-kind">${i.layer.toUpperCase()}</span>${ftTags(i)}${ftSeenTag(v,i)}</div><b>${esc(i.title)}</b>${i.detail?`<div class="ft-sub">${esc(i.detail)}</div>`:''}${v.options.autopilot==='on'&&i.because?`<div class="ft-sub">Needs you: ${esc(i.because)}.</div>`:''}${ftRelated(i)}${ftEvidence(i)}</div>
      <div class="seg" data-ft-dec="${esc(i.id)}"><button data-v="defect" class="${d==='defect'?'on':''}">Defect</button><button data-v="not-defect" class="${d==='not-defect'?'on':''}">Not a defect</button></div></div>`}).join('')
    +`<div class="field"><label for="ftNote">Note <span class="opt">optional</span></label><textarea id="ftNote" rows="2" placeholder="Anything the autotests and the documentation should know."></textarea></div>
      <button class="go" data-ft-act="confirm">Confirm results</button>`;
}
/* What the app settled without a person: shown with the reason, and a person can take it back or agree. */
function ftAloneHtml(v){
  const l=v.confirm.items.filter(i=>i.auto==='confirmed'&&i.decision&&(v.options.autopilot==='on'||i.judged));if(!l.length)return '';
  if(v.options.autopilot!=='on')return '';
  return `<div class="ft-sub">Settled by the app: ${l.length}. Look at a few of them now and then: each answer counts for the trust figure below.</div>`+l.map(i=>`<div class="ft-item"><div class="ft-main"><div class="ft-tags"><span class="rv-kind">${i.layer.toUpperCase()}</span>${ftTags(i)}<span class="ft-tag ${i.decision==='defect'?'ok':'warn'}">${i.decision==='defect'?'Confirmed by the app':'Taken back by you'}</span></div><b>${esc(i.title)}</b><div class="ft-sub">${esc(i.because||'')}.</div>${ftEvidence(i)}</div>
    <div class="seg" data-ft-judge="${esc(i.id)}"><button data-v="defect" class="${i.judged&&i.decision==='defect'?'on':''}">Right</button><button data-v="not-defect" class="${i.decision==='not-defect'?'on':''}">Not a defect</button></div></div>`).join('');
}
/* What the test planned and did not check. */
function ftGapsHtml(v){
  const g=v.gaps||[];if(!g.length)return '';
  return `<div class="ft-gaps"><b>Not tested</b><div class="ft-sub">This test says nothing about these parts:</div><ul>${g.map(x=>`<li><b>${esc(x.what)}</b>: ${esc(enS(x.why))}</li>`).join('')}</ul></div>`;
}
/* The end of a test in one word: a test with gaps is never shown as plainly done. */
const FT_OUT={defects:['p-failed','Defects found'],incomplete:['p-queued','Incomplete'],passed:['p-done','Passed'],reviewed:['p-done','Reviewed']};
const ftEnd=c=>{const o=c.status==='done'&&FT_OUT[c.outcome];return o?`<span class="pill ${o[0]}"><span class="d"></span>${o[1]}</span>`:ftPill(c.status)};
/* Confirmed defects: filed in Jira with the evidence, retested without a model after the fix (lib/defects.js). */
const FT_DSTATE={open:['Open',''],retesting:['Retesting…',''],reproduces:['Still reproduces','warn'],fixed:['No longer reproduces','ok'],rejected:['Not a defect after all','warn']};
function ftDefectsHtml(){
  const ds=FT.defects||[];if(!ds.length)return '';
  const can=ds.some(d=>d.state!=='fixed'&&!d.retestable&&d.state!=='retesting'&&!d.pending);
  return `<div class="ft-actions"><button class="btn sm" data-ft-act="retest-all" ${can?'':'disabled'} title="${can?'':'Nothing to retest: each defect is fixed, queued, or cannot be replayed without a model.'}">Retest open defects</button></div>`
    +'<div class="ft-sub">Confirmed defects. A retest replays the steps of the run without a model (API calls over HTTP, browser actions in a fresh browser) and looks for the same faulty behaviour. It also runs by itself when the Jira issue moves to a done status, or when a push names the issue and its commit is deployed.</div>'
    +ds.map(d=>{const [st,cl]=FT_DSTATE[d.state]||[d.state,''];const last=d.retests[0];
      return `<div class="ft-item"><div class="ft-main"><div class="ft-tags"><span class="rv-kind">${d.layer.toUpperCase()}</span><span class="ft-tag ${cl}">${esc(st)}</span>${d.jira?`<a href="${esc(d.jira.url)}" target="_blank" rel="noopener">${esc(d.jira.key)}</a>${d.jira.status?` <span class="muted-note">${esc(d.jira.status)}</span>`:''}`:''}${d.azure?` <a href="${esc(d.azure.url)}" target="_blank" rel="noopener">Azure #${esc(d.azure.id)}</a>`:''}${d.linear?` <a href="${esc(d.linear.url)}" target="_blank" rel="noopener">${esc(d.linear.id)}</a>`:''}</div>
        <b>${esc(d.title)}</b>${d.sameAs?'<div class="ft-sub">The same as a defect found before, which is still open, so no second issue was filed.</div>':''}${d.filing?`<div class="ft-sub">Waiting to be filed${d.filing.error?': '+esc(d.filing.error):''}.</div>`:''}${d.fileError?`<div class="ft-warn">Could not be filed: ${esc(d.fileError)}</div>`:''}${ftShots(d.shots,f=>'/api/defects/'+encodeURIComponent(d.id)+'/shots/'+encodeURIComponent(f))}${last?`<div class="ft-sub">Last retest (${esc(last.reason)}, ${new Date(last.at).toLocaleString()}): <b>${esc(last.result)}</b>, ${esc(last.why)}${last.commentError?` <span class="ft-warn">Jira comment failed: ${esc(last.commentError)}</span>`:''}</div>`:''}
        ${d.pending?`<div class="ft-sub">Retest queued: ${esc(d.pending.reason)}${d.pending.note?', '+esc(d.pending.note):''}</div>`:''}${d.retestable?`<div class="ft-sub">No retest without a model: ${esc(d.retestable)}.</div>`:''}</div>
        <div class="ft-side"><button class="btn sm" data-df-file="${esc(d.id)}" ${d.jira||!FT.jira?'disabled':''} title="${FT.jira?'':'Connect Jira with a token under Sources'}">${d.jira?'Filed':'File in Jira'}</button>
        ${FT.azure||d.azure?`<button class="btn sm" data-df-azure="${esc(d.id)}" ${d.azure?'disabled':''}>${d.azure?'In Azure':'File in Azure'}</button>`:''}
        ${FT.linear||d.linear?`<button class="btn sm" data-df-linear="${esc(d.id)}" ${d.linear?'disabled':''}>${d.linear?'In Linear':'File in Linear'}</button>`:''}
        <button class="btn sm" data-df-retest="${esc(d.id)}" ${d.retestable||d.state==='retesting'?'disabled':''}>Retest</button></div></div>`}).join('');
}
async function ftDefects(){
  if(!FT.view||FT.view.confirm.status!=='done'||FT.view.confirm.auto){FT.defects=[];return}
  try{const r=await api('/api/defects?case='+encodeURIComponent(FT.view.id));FT.defects=r.defects;FT.jira=r.jira;FT.azure=r.azure;FT.linear=r.linear}catch(_){FT.defects=[]}
}
function ftAutotestsHtml(v){
  const ok=v.confirm.status==='done';
  const one=(k,label)=>{
    const a=v.autotests[k],s=v.stages[k],r=a&&a.result||{};
    const st=a?`<span class="${r.bad?'ft-warn':''}">${esc(r.text||a.error||a.state)}</span>`:'';
    return `<div class="ft-row"><div class="ft-main"><b>${label}</b><div class="ft-sub">${a?st:s.status==='done'?'From the confirmed run. Saving to the repository stays in the Autotests tab, after the tests are verified.':'No finished run on this track.'}</div></div>
      <div class="ft-side">${a&&a.runId?`<button class="btn sm" data-ft-open="${esc(a.runId)}" data-ft-agent="autotest">Open run</button>`:''}${!a||r.again?`<button class="btn sm" data-ft-at="${k}" ${ok&&s.status==='done'&&!v.sample?'':'disabled'} ${v.sample?'title="Sample data has no run to write autotests from."':''}>${a?'Create again':'Create'}</button>`:''}</div></div>`;
  };
  return (ok?'':'<div class="ft-sub">Available after you confirm the results.</div>')+one('api','API autotests (pytest)')+one('ui','UI autotests (Playwright)');
}
function ftDocsHtml(v){
  const d=FT.docs;
  const target=FT.conf||{};
  const pub=v.docs?`<div class="ft-sub">Published: <a href="${esc(v.docs.url)}" target="_blank" rel="noopener">${esc(v.docs.url)}</a></div>`:'';
  return `<span class="help">Built from this flow's results. No model call, no cost. Nothing is published until you click.</span>${pub}
    <div class="ft-actions"><button class="btn sm" data-ft-act="docs">${d?'Refresh preview':'Preview'}</button>
    <button class="btn sm" data-ft-act="download">Download .md</button>
    <button class="btn sm" data-ft-act="publish" ${target.ready&&v.stages.design.status==='done'?'':'disabled'} title="${esc(target.ready?'':target.reason||'')}">Publish to Confluence</button></div>
    ${target.ready?'':`<div class="ft-sub">${esc(target.reason||'')} <a href="#sources" data-tab-link="sources">Open Sources</a></div>`}
    ${d?`<details class="rv-raw" open><summary>Preview</summary><pre>${esc(d.markdown)}</pre></details>`:''}`;
}
/* Run again from a phase (lib/pipeline.js rerun): a new test that keeps the phases before it and runs the rest anew. */
const FT_FROM_NAME={static:'Static review',whitebox:'Whitebox',analysis:'Test analysis',design:'Test design',execute:'Execution'};
const FT_FROM_KEEP={static:[],whitebox:['static'],analysis:['static','whitebox'],design:['static','whitebox','analysis'],execute:['static','whitebox','analysis','design']};
/* The logins live only in the server's memory: after a restart they are asked for again, before the phases that need them. */
function ftLoginHtml(v){
  if(!v.needsLogin||v.sample)return '';
  if(v.pause&&v.pause.stage==='login')return `<div class="ft-logins" id="ftLost">${loginRows('ftLost',v.options.users)}</div>`; // the pause says why
  return `<div class="ft-logins" id="ftLost">${loginRows('ftLost',v.options.users)}<p class="hint">The app restarted and logins are not saved. Enter ${v.options.users?'them':'the login'} again to retry, run again or retest a UI defect.</p></div>`;
}
const ftLogin=()=>loginTyped($('#ftLost'));
function ftRerunHtml(v){
  const ok=f=>FT_FROM_KEEP[f].every(k=>k==='whitebox'||k==='analysis'||!v.stages[k]||['done','skipped'].includes(v.stages[k].status));
  const froms=Object.keys(FT_FROM_NAME).filter(ok);
  const def=froms.includes('execute')?'execute':froms[froms.length-1];
  return `<div class="ft-rerun"><span class="tip-anchor">Run again from</span><span class="help">A new test of the same task. The phases before the one you choose keep their results from this test, with no model call and no cost; the chosen phase and all after it run anew. Use it after a fix is deployed, or when one phase went wrong. The new test is compared with this one.</span>
    <select id="ftFrom" aria-label="Phase to run again from">${Object.keys(FT_FROM_NAME).map(f=>`<option value="${f}" ${f===def?'selected':''} ${froms.includes(f)?'':'disabled'}>${FT_FROM_NAME[f]}</option>`).join('')}</select>
    <button class="btn sm" data-ft-act="rerun">Run again</button></div>`;
}
/* Share the result: a comment on the Jira issue of the ticket and on the pull / merge request (lib/case-share.js). */
async function ftShareLoad(){
  const v=FT.view;FT.share=null;
  if(!v||v.sample||v.status==='running')return;
  try{FT.share=await api('/api/fulltest/'+v.id+'/share')}catch(_){FT.share=null}
}
function ftShareHtml(v){
  const s=FT.share;
  if(v.sample)return '<div class="ft-sub">Sample data has no result to post.</div>';
  if(v.status==='running'||!s)return '<div class="ft-sub">Available when the test ends.</div>';
  const at=t=>new Date(t).toLocaleString();
  const j=s.posted.jira,pr=s.posted.pr,r=FT.shareMsg||{};
  return `<span class="help">The verdict, the phases, the confirmed defects and a link back, written from the data with no model call. Nothing is posted until you click.</span>
    <div class="ft-row"><div class="ft-main"><b>Jira issue</b>${s.jira.key?` <span class="muted-note">${esc(s.jira.key)}</span>`:''}<div class="ft-sub">${j?`Posted ${esc(at(j.at))}${j.url?` · <a href="${esc(j.url)}" target="_blank" rel="noopener">open</a>`:''}. Posting again adds a new comment.`:esc(s.jira.reason||'A comment on the issue of this ticket.')}</div>${r.jira&&!r.jira.ok?`<div class="ft-warn">${esc(r.jira.error)}</div>`:''}</div>
      <div class="ft-side"><button class="btn sm" data-ft-act="share-jira" ${s.jira.ready?'':'disabled'}>${j?'Post again':'Post to Jira'}</button></div></div>
    <div class="ft-row"><div class="ft-main"><b>Pull request</b><div class="ft-sub">${pr?`Posted ${esc(at(pr.at))}${pr.commentUrl?` · <a href="${esc(pr.commentUrl)}" target="_blank" rel="noopener">open</a>`:''}. Posting again updates the same comment.`:'GitHub pull request or GitLab merge request. The token of the Git account under Sources is used.'}</div>
      <input id="ftPrUrl" class="ft-pr" type="url" placeholder="https://github.com/owner/repo/pull/12" value="${esc(FT.prDraft||s.prUrl||'')}" aria-label="Pull request address">${r.pr&&!r.pr.ok?`<div class="ft-warn">${esc(r.pr.error)}</div>`:''}</div>
      <div class="ft-side"><button class="btn sm" data-ft-act="share-pr">${pr?'Update comment':'Post to PR'}</button></div></div>
    <details class="rv-raw"><summary>Preview of the comment</summary><pre>${esc(s.preview)}</pre></details>`;
}
function ftRenderDetail(){
  const v=FT.view,box=$('#ftDetail');
  if(!v){box.innerHTML=emptyBox('inbox','No full test selected','Run one above, or pick one from the history.');return}
  const busy=!v.sample&&['running','paused','waiting'].includes(v.status);
  const pst=v.pause&&/^step:/.test(v.pause.stage)?((v.options.steps||[]).find(x=>x.id===v.pause.stage.slice(5))||null):null;
  const pname=pst?pst.name:(FT_STAGE_OF[v.pause&&v.pause.stage]||'Flow');
  const pause=v.pause&&v.pause.stage==='login'?`<div class="ft-pause"><b>Sign-in</b>: ${esc(v.pause.reason)}${ftLoginHtml(v)}
    <div class="ft-actions"><button class="go" data-ft-act="retry">Sign in and go on</button><button class="btn" data-ft-act="continue">Go on without a login</button></div></div>`:v.pause?`<div class="ft-pause"><b>${esc(pname)}</b>: ${esc(v.pause.reason)}${v.pause.retryAt?`<div class="ft-sub">It tries again by itself at ${new Date(v.pause.retryAt).toLocaleTimeString()} (try ${esc(v.pause.retry)}).</div>`:''}
    <div class="ft-actions">${v.pause.actions.includes('continue')?`<button class="go" data-ft-act="continue">${v.pause.stage==='env'?'Run anyway':v.pause.stage==='data'?'Go on without data':pst&&pst.kind==='human'?'Go on':'Continue'}</button>`:''}${v.pause.actions.includes('retry')?`<button class="btn" data-ft-act="retry">${v.pause.stage==='env'?'Check again':v.pause.stage==='data'?'Try again':pst?'Retry this step':'Retry this phase'}</button>`:''}</div></div>`:'';
  const origin=v.options.rerunOf?`<div class="ft-sub ft-origin">Run again from ${esc(FT_FROM_NAME[v.options.rerunOf.from]||v.options.rerunOf.from)}. The earlier phases are kept from <button class="linkish" data-ft-go="${esc(v.options.rerunOf.id)}">the earlier test</button>.</div>`:'';
  const gate=v.static&&v.static.verdict?`<span class="rv-kind">${esc(enS(v.static.verdict))}</span>`:'';
  box.innerHTML=`<div class="panel-h"><h2>${esc(v.ticket)}</h2>${ftEnd(v)}<span class="grow"></span><span class="muted-note">${ftMoney(v.costUsd)}${v.options.budgetUsd?' of '+ftMoney(v.options.budgetUsd):''}${v.costUsd&&(FT.defects||[]).length?' · '+ftMoney(v.costUsd/FT.defects.length)+' per confirmed defect':''}</span>${busy?'<button class="btn sm danger" data-ft-act="stop">Stop</button>':''}</div>
  <div class="panel-b ft-body">${v.sample?'<div class="ft-sample"><b class="tip-anchor">Sample data</b><span class="help">Written by hand from the demo shop\'s known defects, not from a live run. It never feeds the lessons, defects or accuracy figures.</span> <button class="btn sm" type="button" data-ft-sample-del>Remove sample</button></div>':''}${pause}${v.pause&&v.pause.stage==='login'?'':ftLoginHtml(v)}${origin}${ftGapsHtml(v)}
    <h5 class="ft-h">1 · Run ${gate}</h5>${ftStepRows(v,'start')}${ftRowsWith(v,FT_STAGES.slice(0,4))}${ftEnvRow(v)}${ftDataRow(v)}${FT_STAGES.slice(4).map(s=>ftStageRow(v,s)).join('')}${ftStepRows(v,'execute')}
${!busy&&!v.sample?ftRerunHtml(v):''}
    <h5 class="ft-h">2 · Confirm results</h5>${ftConfirmHtml(v)}${ftStepRows(v,'confirm')}
    <h5 class="ft-h">3 · Autotests</h5>${ftAutotestsHtml(v)}
    <h5 class="ft-h">4 · Documentation</h5>${ftDocsHtml(v)}
    <h5 class="ft-h">5 · Share the result</h5>${ftShareHtml(v)}</div>`;
}

/* ---- data ---- */
async function ftRefresh(force){
  let d;try{d=await api('/api/fulltest')}catch(e){return}
  FT.cases=d.cases;FT.conf=d.confluence;FT.ag=d.agents;FT.draft=d.draft||null;FT.dataSets=d.dataSets||[];
  if(!FT.sel&&FT.cases.length)FT.sel=FT.cases[0].id;
  ftRenderList();
  if(FT.sel){
    try{
      const v=await api('/api/fulltest/'+FT.sel);
      const sig=JSON.stringify([v.status,v.updatedAt,v.costUsd,v.docs,v.autotests,v.pause,v.stages.static.status,v.stages.whitebox.status,v.stages.analysis&&v.stages.analysis.status,v.stages.design.status,v.stages.api.status,v.stages.ui.status,v.confirm.status,v.env&&v.env.status,v.env&&v.env.at,v.data&&v.data.status+v.data.text,Object.values(v.steps||{}).map(x=>x.status+(x.note||''))]);
      FT.view=v;await ftDefects();await ftShareLoad();
      const dsig=JSON.stringify([(FT.defects||[]).map(d=>[d.state,d.jira&&d.jira.key,d.jira&&d.jira.status,d.retests.length,!!d.pending]),FT.share&&FT.share.posted]);
      if(force||sig+dsig!==FT.sig){FT.sig=sig+dsig;ftRenderDetail()}
    }catch(e){FT.view=null;ftRenderDetail()}
  }else ftRenderDetail();
  if(force)ftRenderForm();
}
async function loadFullTests(){arLoad();await ftRefresh(true);ftPoll();ftLoadAccuracy()}
/* Accuracy: precision from the tester's decisions (per layer, per confidence, per week) and the benchmark (lib/accuracy.js). */
const FT_CONF_NAME={confirmed:'Repeated',likely:'Not repeated',check:'Check by hand'};
async function ftLoadAccuracy(){
  let a,sp=null;try{[a,sp]=await Promise.all([api('/api/accuracy'),api('/api/spend').catch(()=>null)])}catch(_){return}
  const d=a.decisions,b=a.benchmark,box=$('#ftAcc');
  $('#ftAccPanel').hidden=false;
  const pc=x=>x==null?'–':Math.round(x*100)+'%';
  const kpi=(label,t,tip)=>`<div class="acc-k" title="${esc(tip||'')}"><span>${label}</span><b>${t&&t.decided?pc(t.precision):'–'}</b><small>${t&&t.decided?t.defects+' of '+t.decided:'no decisions'}</small></div>`;
  const max=Math.max(1,...d.trend.map(w=>w.decided));
  const bars=d.trend.map(w=>`<i title="${esc(w.week)}: ${w.decided?pc(w.precision)+' of '+w.decided:'no decisions'}" style="height:${Math.max(2,Math.round(w.decided/max*28))}px" class="${w.decided?(w.precision>=0.8?'hi':w.precision>=0.5?'mid':'lo'):'none'}"></i>`).join('');
  const conf=Object.entries(d.byConfidence).filter(([k])=>FT_CONF_NAME[k]).map(([k,v])=>`${FT_CONF_NAME[k]} ${pc(v.precision)}`).join(' · ');
  // a run of other tickets than the baseline (the desk) names its tickets and is not set against it
  const bt=b.latest&&b.latest.tickets||[],other=!!(b.baseline&&b.baseline.tickets)&&[...bt].sort().join()!==[...b.baseline.tickets].sort().join();
  const bl=b.latest?`Benchmark ${other?esc(bt.join(', '))+': ':''}${b.latest.total?`${pc(b.latest.recall)} found (${b.latest.found}/${b.latest.total}), `:''}${b.latest.falseAlarms} false alarm${b.latest.falseAlarms===1?'':'s'}${b.latest.clean!=null?`, ${b.latest.clean} reported on the change without a defect`:''}${b.baseline&&!other?`, baseline ${pc(b.baseline.recall)}`:''}${b.latest.agents?` · agents swapped: ${esc(Object.entries(b.latest.agents).map(([k,v])=>k+'='+v).join(', '))}`:''} · ${esc(String(b.latest.at||'').slice(0,10))}`:'Benchmark not run yet';
  box.innerHTML=d.decided?`<div class="acc-row">${kpi('All',d,'Results confirmed as defects, out of all you decided on')}${kpi('API',d.byLayer.api)}${kpi('UI',d.byLayer.ui)}<div class="acc-trend" title="Precision per week, last 8 weeks">${bars}</div></div>
    <div class="acc-foot">${conf?`<span title="Precision by the confidence the app gave the result">${esc(conf)}</span>`:''}<span>${bl}</span></div>`
    :`<div class="acc-foot"><span>No decisions yet: confirm the results of a Full test and precision shows here.</span><span>${bl}</span></div>`;
  if(b.latest&&b.latest.efficiency)box.insertAdjacentHTML('beforeend',ftEffHtml(b.latest.efficiency));
  if(sp)box.insertAdjacentHTML('beforeend',ftSpendHtml(sp));
  ftLoadAuto();
  ftBench();
}
/* Working without a person: the mode, where confirmed defects go, and how far the app can be trusted (lib/autopilot.js). */
const FT_AUTO=[['off','You decide','You decide on every result.'],['compare','Compare','You still decide on every result. The app writes down what it would have said and compares it with you.'],['on','Without you','The app confirms what it is sure of and calls you only for the rest.']];
async function ftLoadAuto(save){
  const box=$('#ftAuto');if(!box)return;
  let a;try{a=await api('/api/autopilot',save?{method:'POST',body:JSON.stringify(save)}:undefined)}catch(e){if(save)toast(e.message,'bad');return}
  const pc=x=>(Math.round(x*1000)/10)+'%',t=a.trust,b=a.bench,line=(name,r)=>r.judged?`${name}: ${r.judged} checked, ${r.wrong} wrong; at most ${pc(r.upper)} can be wrong.${r.proven?' Proven.':` ${r.missing} more without a mistake to prove ${pc(r.target)}.`}`:`${name}: nothing checked yet, ${r.missing} without a mistake needed to prove ${pc(r.target)}.`;
  const proven=t.proven||b.proven;
  box.innerHTML=`<div class="seg" role="group" aria-label="Who decides">${FT_AUTO.map(([k,n,d])=>`<button type="button" data-auto-mode="${k}" title="${esc(d)}" class="${a.mode===k?'on':''}" aria-pressed="${a.mode===k}">${n}</button>`).join('')}</div>
    <div class="ft-sub">${esc((FT_AUTO.find(x=>x[0]===a.mode)||FT_AUTO[0])[2])}</div>
    ${a.mode==='on'?`<div class="field"><label for="ftFileTo">File confirmed defects in</label><select id="ftFileTo"><option value="">Nowhere, keep them here</option>${[['jira','Jira'],['azure','Azure Boards'],['linear','Linear']].map(([k,n])=>`<option value="${k}" ${a.fileTo===k?'selected':''} ${a.trackers[k]?'':'disabled'}>${n}${a.trackers[k]?'':' (not connected)'}</option>`).join('')}</select></div>`:''}
    <div class="ft-sub">${esc(line('In your tests',t))}</div><div class="ft-sub">${esc(line('In the benchmark',b))}</div>
    ${a.mode==='on'&&!proven?'<div class="ft-warn">Not proven yet: look at what it settles, or use Compare first.</div>':''}`;
  box.querySelectorAll('[data-auto-mode]').forEach(x=>{x.onclick=()=>{
    if(x.dataset.autoMode==='on'&&a.mode!=='on'&&!proven&&!confirm('It is not proven yet how often the app is right on its own. Switch it on anyway? You can take back each decision.'))return;
    ftLoadAuto({mode:x.dataset.autoMode})}});
  const f=$('#ftFileTo');if(f)f.onchange=()=>ftLoadAuto({fileTo:f.value});
}
/* How each phase of the last benchmark worked (lib/stage-efficiency.js): tokens, turns, tool calls, skills, problems left. */
function ftEffHtml(e){
  const n=x=>Number(x||0).toLocaleString('en-US');
  const rows=Object.entries(e).map(([k,o])=>`<tr><td>${esc(k)}</td><td>${n(o.tokens)}</td><td>${n(o.turns)}</td><td>${n(o.tools)}</td><td>${ftMoney(o.costUsd)}</td><td class="${o.skillsMissing?'warn':''}">${o.skillsMissing||'–'}</td><td class="${o.auditIssues||o.verifierIssues?'warn':''}">${(o.auditIssues||0)+(o.verifierIssues||0)||'–'}</td></tr>`).join('');
  return `<details class="acc-eff"><summary>Per phase in the last benchmark</summary><table><thead><tr><th>Phase</th><th>Tokens</th><th>Turns</th><th>Tool calls</th><th>Cost</th><th title="Skills the agent was told to load and did not">Skills not loaded</th><th title="Problems the report check and the verifier left in the final reports">Problems left</th></tr></thead><tbody>${rows}</tbody></table></details>`;
}
/* This month's spend against the monthly budget, and the cost of one confirmed defect (lib/spend.js). */
function ftSpendHtml(sp){
  const lim=sp.limitUsd?` of ${ftMoney(sp.limitUsd)}`:'';
  const bar=sp.limitUsd?`<span class="spend-bar ${sp.usedPct>=100?'lo':sp.usedPct>=80?'mid':'hi'}" title="${sp.usedPct}% of the monthly budget"><i style="width:${Math.min(100,sp.usedPct)}%"></i></span>`:'';
  const per=sp.perDefectUsd!=null?`${ftMoney(sp.perDefectUsd)} per confirmed defect (${sp.defects})`:'no defect confirmed yet';
  return `<div class="acc-spend"><span class="tip-anchor"><b>This month</b> ${ftMoney(sp.spentUsd)}${lim}</span><span class="help">Agent runs started this calendar month, ${sp.runs} so far${sp.costUnknown?`, ${sp.costUnknown} with no known cost (an agent on a subscription reports none)`:''}. ${sp.limitUsd?'When the monthly budget is used up, new runs do not start until the 1st.':'No monthly budget is set.'} Set it in Settings &gt; AI provider.</span>${bar}<span class="muted-note">${per}</span>${sp.over?'<span class="ft-warn">Budget used up: new runs will not start.</span>':''}</div>`;
}
/* The benchmark run from here (lib/benchmark-runner.js): the seeded shop, recall and false alarms. Local installs only. */
const FTB={timer:0,pick:['BENCH-2'],was:false};
async function ftBench(){
  clearTimeout(FTB.timer);
  let el=$('#ftBench');
  let st;try{st=await api('/api/benchmark')}catch(_){if(el)el.hidden=true;return}
  if(!el){el=document.createElement('div');el.id='ftBench';el.className='bench';$('#ftAcc').appendChild(el)}
  el.hidden=false;
  const r=st.run;
  if(st.running){
    FTB.was=true;
    el.innerHTML=`<div class="bench-row">${pill('running','Running')}<span class="bench-t">${esc(r.tickets.join(', '))}</span><span class="bench-p" title="${esc(r.progress||'')}">${esc(r.progress||'Starting the shop and a second Flawtrace')}</span><button type="button" class="btn sm" id="ftBenchStop">Stop</button></div>`;
    $('#ftBenchStop').onclick=async()=>{try{await post('/api/benchmark/stop',{})}catch(e){toast(e.message,'err')}ftBench()};
    FTB.timer=setTimeout(()=>{if(!$('#view-fulltest').hidden)ftBench()},5000);
    return;
  }
  if(FTB.was){FTB.was=false;ftLoadAccuracy();return}
  const last=r&&!r.ok?`<span class="bench-last">${r.stopped?'Last run stopped':r.lost?'Last run was interrupted when the app stopped':'Last run failed'}${r.progress?': '+esc(r.progress):''}</span>`:'';
  const box=t=>`<label class="bench-c"><input type="checkbox" value="${t}" ${FTB.pick.includes(t)?'checked':''}> ${t}</label>`;
  el.innerHTML=`<div class="bench-row"><span class="bench-t tip-anchor">Benchmark</span><span class="help">Runs the chosen tickets against an application with known defects and scores what the agents report. BENCH-1 to 3: a shop. BENCH-4: purchase requests with an approval by several users. BENCH-5: a change without a defect, to count false alarms. It uses your AI account: about $${st.perTicketUsd} per ticket at most. BENCH-2 alone takes about 20 minutes.</span>${st.tickets.map(box).join('')}<button type="button" class="btn sm" id="ftBenchGo">Run benchmark</button></div>${last}`;
  el.querySelectorAll('.bench-c input').forEach(i=>i.onchange=()=>{
    // one run tests one application: choosing a ticket of the other one clears the rest
    if(i.checked)el.querySelectorAll('.bench-c input:checked').forEach(x=>{if((st.desk||[]).includes(x.value)!==(st.desk||[]).includes(i.value))x.checked=false});
    FTB.pick=[...el.querySelectorAll('.bench-c input:checked')].map(x=>x.value)});
  $('#ftBenchGo').onclick=async()=>{
    const t=FTB.pick;if(!t.length)return toast('Choose at least one ticket','err');
    if(!confirm(`Run the benchmark (${t.join(', ')}) on this machine? It uses your AI account, up to about $${t.length*st.perTicketUsd}.`))return;
    try{await post('/api/benchmark/run',{tickets:t,budget:st.perTicketUsd})}catch(e){return toast(e.message,'err')}
    ftBench();
  };
}
function ftPoll(){
  clearTimeout(FT.timer);
  const live=!$('#view-fulltest').hidden&&!document.hidden;
  if(!$('#view-fulltest').hidden)FT.timer=setTimeout(async()=>{if(live)await ftRefresh(false);ftPoll()},FT.cases.some(c=>['running'].includes(c.status))||Object.values((FT.view||{}).autotests||{}).some(a=>a.result&&a.result.busy)?3000:10000);
}
async function ftAct(a,body){
  const id=FT.sel;if(!id)return;
  try{
    if(a==='docs'){FT.docs=await api('/api/fulltest/'+id+'/docs');ftRenderDetail();return}
    if(a==='download'){const d=FT.docs||await api('/api/fulltest/'+id+'/docs'),b=new Blob([d.markdown],{type:'text/markdown'});const u=URL.createObjectURL(b);const l=document.createElement('a');l.href=u;l.download=(FT.view.ticket.replace(/[^\w-]+/g,'-').slice(0,60)||'full-test')+'.md';l.click();setTimeout(()=>URL.revokeObjectURL(u),2000);return}
    if(a==='publish'){
      if(!confirm('Publish this documentation to Confluence space '+((FT.conf&&FT.conf.space)||'')+'? An existing page with the same title is updated.'))return;
      const r=await post('/api/fulltest/'+id+'/publish',{});toast('Published: '+r.url);
    }else if(a==='rerun'){
      const from=($('#ftFrom')||{}).value||'execute';
      const n=await post('/api/fulltest/'+id+'/rerun',{from,...ftLogin()});
      FT.sel=n.id;FT.decisions={};FT.docs=null;FT.sig='';toast('Running again from '+FT_FROM_NAME[from]+'.');
    }else if(a==='retest-all'){
      const r=await post('/api/defects/case/'+id+'/retest',ftLogin());
      toast(r.queued+' defect(s) queued for a retest'+(r.left?', '+r.left+' left out':'')+'.');
    }else if(a==='share-jira'||a==='share-pr'){
      const jira=a==='share-jira',pr=jira?'':(($('#ftPrUrl')||{}).value||'').trim();
      if(!jira&&!pr){toast('Paste the address of the pull request first.','err');return}
      if(!jira)FT.prDraft=pr;
      const r=await post('/api/fulltest/'+id+'/share',jira?{jira:true}:{pr});
      FT.shareMsg=r;const one=r.jira||r.pr;
      if(one&&one.ok)toast(jira?'Posted to '+one.key+'.':(one.edited?'The comment on the pull request was updated.':'Posted to the pull request.'));
    }else if(a==='confirm'){
      await post('/api/fulltest/'+id+'/confirm',{decisions:FT.decisions,note:($('#ftNote')||{}).value||''});FT.decisions={};
    }else await post('/api/fulltest/'+id+'/'+a,body||(a==='retry'?ftLogin():{}));
  }catch(e){toast(e.message,'err')}
  await ftRefresh(true);
}

/* ---- agents by address: which agent runs each phase, for an application address (lib/agent-routes.js) ---- */
let AR={phases:null,rules:[],match:null,sel:{},edit:null,seq:0};
const arLabel=k=>{for(const ph of Object.values(AR.phases||{})){const a=ph.agents.find(x=>x.key===k);if(a)return a.label}return k};
/* The default agent of a phase: whitebox uses the first available app agent, the rest their own. */
function arDefault(k){
  const ph=AR.phases&&AR.phases[k];if(!ph)return '';
  if(ph.def)return ph.def;
  const a=ph.agents.find(x=>x.available)||ph.agents[0];return a?a.key:'';
}
/* What this test will use: the choice made here, else the address's saved agent, else the default. */
const arPick=k=>AR.sel[k]||(AR.match&&AR.match.agents[k])||arDefault(k);
function arChosen(){const o={};for(const k of (FT.pick||[]))if(AR.phases&&AR.phases[k])o[k]=arPick(k);return o}
function arSelect(k,val,attr){
  const ph=AR.phases[k];
  return `<select ${attr} aria-label="${esc(ph.label)} agent"${ph.agents.filter(a=>!a.spare||a.key===val).length<2?' disabled':''}>${ph.agents.filter(a=>!a.spare||a.key===val).map(a=>`<option value="${esc(a.key)}"${a.key===val?' selected':''}${a.available?'':' disabled'}>${esc(a.label)}${a.available?'':' (not available)'}</option>`).join('')}</select>`;
}
/* The agent row of the form, one select per selected phase. */
function arFormAgents(){
  const box=$('#ftAgents');if(!box)return;
  if(!AR.phases){box.innerHTML='';return}
  const keys=(FT.pick||[]).filter(k=>AR.phases[k]);
  box.innerHTML=keys.length?keys.map(k=>{const v=arPick(k),saved=AR.match&&AR.match.agents[k];
    return `<label class="ft-ag${saved&&saved===v?' saved':''}"><span>${esc(AR.phases[k].label)}</span>${arSelect(k,v,`data-ar-phase="${k}"`)}</label>`}).join(''):'<span class="muted-note">Select a phase first.</span>';
  const url=$('#ftUrl').value.trim();
  const route=$('#ftRoute');
  route.hidden=!AR.match;
  if(AR.match)route.innerHTML=`<span class="ft-route-chip">Saved agents for <b>${esc(AR.match.name||AR.match.address)}</b></span>`;
  const chosen=arChosen(),differs=!AR.match||keys.some(k=>(AR.match.agents[k]||arDefault(k))!==chosen[k]);
  let host='';try{host=new URL(/^https?:\/\//i.test(url)?url:'https://'+url).host}catch(_){}
  $('#ftRememberBox').hidden=!url||!host||!differs||!keys.length;
  $('#ftRememberTx').textContent=AR.match?`Update the agents saved for ${AR.match.address}`:`Remember these agents for ${host}`;
}
async function arLoad(){
  try{const r=await api('/api/agent-routes');AR.phases=r.phases;AR.rules=r.rules;arRenderList();arFormAgents()}catch(_){/* the form works with the defaults */}
}
let AR_T=0;
function arLookup(){
  clearTimeout(AR_T);const url=$('#ftUrl').value.trim(),seq=++AR.seq;
  AR_T=setTimeout(async()=>{
    let m=null;if(url){try{m=(await api('/api/agent-routes?url='+encodeURIComponent(url))).match}catch(_){}}
    if(seq!==AR.seq)return;
    const was=AR.match&&AR.match.id;AR.match=m;if((m&&m.id)!==was)AR.sel={};arFormAgents();
  },250);
}
async function arRemember(agents){
  const url=$('#ftUrl').value.trim();
  try{
    if(AR.match)await api('/api/agent-routes/'+AR.match.id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({address:AR.match.address,name:AR.match.name,agents:{...AR.match.agents,...agents}})});
    else{let u;try{u=new URL(/^https?:\/\//i.test(url)?url:'https://'+url)}catch(_){return}await api('/api/agent-routes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({address:u.host,agents})})}
    $('#ftRemember').checked=false;await arLoad();arLookup();toast('Agents saved for this address.');
  }catch(e){toast(e.message,'err')}
}
/* The list of saved addresses, and the form to add or change one. */
function arRenderList(){
  const list=$('#arList');if(!list)return;
  list.innerHTML=AR.rules.length?AR.rules.map(r=>`<div class="ar-row">
      <div class="ar-addr"><b>${esc(r.name||r.address)}</b>${r.name?`<small>${esc(r.address)}</small>`:''}</div>
      <div class="ar-chips">${Object.entries(r.agents).map(([k,a])=>`<span class="ar-chip"><small>${esc((AR.phases[k]||{}).label||k)}</small>${esc(arLabel(a))}</span>`).join('')}</div>
      <div class="ar-btns"><button type="button" class="btn sm" data-ar-edit="${r.id}">Change</button><button type="button" class="btn sm" data-ar-del="${r.id}" aria-label="Remove">Remove</button></div>
    </div>`).join(''):'<div class="muted-note">No address has its own agents yet. Every Full test uses the default agents.</div>';
}
function arOpenForm(r){
  AR.edit=r||null;
  $('#arForm').hidden=false;$('#arErr').textContent='';
  $('#arAddr').value=r?r.address:($('#ftUrl').value.trim()||'');$('#arName').value=r?r.name||'':'';
  $('#arPhases').innerHTML=Object.entries(AR.phases).map(([k,ph])=>`<label class="ft-ag"><span>${esc(ph.label)}</span><select data-ar-f="${k}" aria-label="${esc(ph.label)} agent"><option value="">Default (${esc(arLabel(arDefault(k)))})</option>${ph.agents.filter(a=>!a.spare||(r&&r.agents[k]===a.key)).map(a=>`<option value="${esc(a.key)}"${r&&r.agents[k]===a.key?' selected':''}>${esc(a.label)}${a.available?'':' (not available)'}</option>`).join('')}</select></label>`).join('');
  $('#arAddr').focus();
}
$('#arAdd').onclick=()=>{if(AR.phases)arOpenForm(null)};
$('#arCancel').onclick=()=>{$('#arForm').hidden=true;AR.edit=null};
$('#arForm').onsubmit=async e=>{
  e.preventDefault();$('#arErr').textContent='';
  const agents={};document.querySelectorAll('#arPhases [data-ar-f]').forEach(s=>{if(s.value)agents[s.dataset.arF]=s.value});
  const b={address:$('#arAddr').value,name:$('#arName').value,agents};
  try{
    if(AR.edit)await api('/api/agent-routes/'+AR.edit.id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(b)});
    else await api('/api/agent-routes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});
    $('#arForm').hidden=true;AR.edit=null;await arLoad();arLookup();toast('Saved.');
  }catch(x){$('#arErr').textContent=x.message}
};
$('#arList').onclick=async e=>{
  const ed=e.target.closest('[data-ar-edit]');if(ed){arOpenForm(AR.rules.find(r=>r.id===ed.dataset.arEdit));return}
  const del=e.target.closest('[data-ar-del]');if(!del)return;
  const r=AR.rules.find(x=>x.id===del.dataset.arDel);
  if(!confirm(`Remove the agents saved for ${r?r.address:'this address'}? Its Full tests go back to the default agents.`))return;
  try{await api('/api/agent-routes/'+del.dataset.arDel,{method:'DELETE'});await arLoad();arLookup()}catch(x){toast(x.message,'err')}
};
$('#ftAgents').addEventListener('change',e=>{const s=e.target.closest('[data-ar-phase]');if(!s)return;AR.sel[s.dataset.arPhase]=s.value;arFormAgents()});

/* ---- events ---- */
$('#ftGo').onclick=ftStart;
$('#ftTask').addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();ftStart()}});
$('#ftUrl').addEventListener('input',()=>{ftRenderForm();arLookup()});
$('#ftPicks').onclick=e=>{const b=e.target.closest('[data-pick]');if(!b||b.disabled)return;const k=b.dataset.pick,s=new Set(FT.pick||[]);s.has(k)?s.delete(k):s.add(k);ftSetSel(FT_STAGES.map(x=>x[0]).filter(x=>s.has(x)))};
$('#ftPresets').onclick=e=>{const b=e.target.closest('[data-preset]');if(!b)return;const pr=FT_PRESETS.find(x=>x[0]===b.dataset.preset);if(pr)ftSetSel(pr[2].filter(k=>!ftBlocked(k)))};
/* From a run back to the Full test it belongs to. */
document.addEventListener('click',e=>{const b=e.target.closest('[data-open-ft]');if(!b)return;FT.sel=b.dataset.openFt;FT.decisions={};FT.docs=null;FT.sig='';showTab('fulltest');ftRefresh(true)});
$('#ftList').onclick=e=>{const it=e.target.closest('[data-ft]');if(it){FT.sel=it.dataset.ft;FT.shareMsg=null;FT.prDraft='';FT.decisions={};FT.docs=null;FT.sig='';ftRefresh(true)}};
$('#ftDetail').onclick=async e=>{
  if(e.target.closest('[data-ft-sample-del]')){try{await api('/api/demo/sample',{method:'DELETE'});FT.sel=null;FT.view=null;FT.sig='';await ftRefresh(true);if(typeof DEMO!=='undefined'&&DEMO){DEMO={...DEMO,sample:false};demoRender()}toast('Sample removed.')}catch(err){toast(err.message,'bad')}return}
  const go=e.target.closest('[data-ft-go]');
  if(go){FT.sel=go.dataset.ftGo;FT.decisions={};FT.docs=null;FT.sig='';await ftRefresh(true);return}
  const o=e.target.closest('[data-ft-open]');
  if(o){const a=o.dataset.ftAgent;showTab(a==='static'||a==='core'||a==='svc'||a==='mcp'?'runs':TAB_OF(a));try{await open(o.dataset.ftOpen)}catch(_){}return}
  const az=e.target.closest('[data-df-azure]');
  if(az){if(!confirm('Create a Bug in Azure Boards with the steps and the evidence of this defect?'))return;az.disabled=true;az.textContent='Filing…';
    try{const d=await post('/api/defects/'+az.dataset.dfAzure+'/azure',{});toast('Filed: Azure #'+d.azure.id)}catch(err){toast(err.message,'err')}await ftRefresh(true);return}
  const ln=e.target.closest('[data-df-linear]');
  if(ln){if(!confirm('Create an issue in Linear with the steps and the evidence of this defect?'))return;ln.disabled=true;ln.textContent='Filing…';
    try{const d=await post('/api/defects/'+ln.dataset.dfLinear+'/linear',{});toast('Filed: '+d.linear.id)}catch(err){toast(err.message,'err')}await ftRefresh(true);return}
  const df=e.target.closest('[data-df-file],[data-df-retest]');
  if(df){
    const id=df.dataset.dfFile||df.dataset.dfRetest,retest=!!df.dataset.dfRetest;
    if(!retest&&!confirm('Create a Bug in Jira with the steps and the evidence of this defect?'))return;
    df.disabled=true;df.textContent=retest?'Retesting…':'Filing…';
    try{const d=await post('/api/defects/'+id+'/'+(retest?'retest':'file'),retest?ftLogin():{});toast(retest?'Retest: '+((d.retests[0]||{}).result||d.state):'Filed: '+d.jira.key)}catch(err){toast(err.message,'err')}
    await ftRefresh(true);return;
  }
  const jd=e.target.closest('[data-ft-judge] button');
  if(jd){const item=jd.parentElement.dataset.ftJudge,to=jd.dataset.v;
    if(to==='not-defect'&&!confirm('Take this decision back? If an issue was filed, it gets a comment that says so.'))return;
    try{FT.view=await api('/api/fulltest/'+FT.sel+'/judge',{method:'POST',body:JSON.stringify({item,decision:to})});await ftRefresh(true);ftLoadAuto()}catch(x){toast(x.message,'bad')}return}
  const dec=e.target.closest('[data-ft-dec] button');
  if(dec){const id=dec.parentNode.dataset.ftDec;FT.decisions[id]=dec.dataset.v;dec.parentNode.querySelectorAll('button').forEach(b=>b.classList.toggle('on',b===dec));return}
  const at=e.target.closest('[data-ft-at]');
  if(at){at.disabled=true;try{await post('/api/fulltest/'+FT.sel+'/autotests',{layer:at.dataset.ftAt});toast('Autotests started. Open the run to follow it.')}catch(err){toast(err.message,'err')}await ftRefresh(true);return}
  const a=e.target.closest('[data-ft-act]');
  if(a){a.disabled=true;await ftAct(a.dataset.ftAct);a.disabled=false}
};
ftRestore();ftRenderForm();arLoad().then(arLookup);
