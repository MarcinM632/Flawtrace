// QA Agents UI: Full tests. Klasyczny skrypt: wszystkie pliki z js/ dzielą jeden zakres globalny i ładują się po kolei (kolejność jest istotna).
/* ---------- Full tests: the whole flow of one task, from 0 to 100% (server side: lib/pipeline.js) ---------- */
/** @type {any[]} */
const FT_STAGES=[
  ['static','Static review','Is the task consistent, possible and complete?',()=> 'static'],
  ['whitebox','Whitebox','The change in the code, its integrations and what it breaks',v=>v.options.family],
  ['design','Test design','Blackbox checks, aimed by the two phases above',()=> 'design'],
  ['api','QA MCP (API)','Runs the checks that endpoints can verify',()=> 'execution'],
  ['ui','UI Tests','Runs the checks that are visible on the page',()=> 'uitest'],
];
const FT_PILL={running:['p-running','Running'],done:['p-done','Done'],failed:['p-failed','Failed'],cancelled:['p-cancelled','Cancelled'],skipped:['p-cancelled','Skipped'],pending:['p-cancelled','Waiting'],paused:['p-failed','Needs you'],waiting:['p-failed','Needs you']};
const FT_STAGE_OF={env:'Environment check',static:'Static review',whitebox:'Whitebox',design:'Test design',execute:'Execution',confirm:'Confirmation',done:'Finished'};
let FT={cases:[],sel:null,view:null,sig:'',conf:null,ag:null,decisions:{},docs:null,timer:null,defects:[],jira:false};
const ftPill=s=>{const [c,l]=FT_PILL[s]||FT_PILL.pending;return `<span class="pill ${c}"><span class="d"></span>${l}</span>`};
const ftMoney=n=>n?'$'+Number(n).toFixed(2):'$0';

/* ---- form ---- */
const FT_KEYS=['ftFam','ftUrl','ftBudget'];
/* Which phases the user wants. Static and design are the base of the others, but none is forced: any subset runs. */
/** @type {any[]} */
const FT_PRESETS=[['all','Everything',['static','whitebox','design','api','ui']],['review','Review only',['static','whitebox']],['design','Review + design',['static','whitebox','design']],['exec','Execute only',['api','ui']]];
const FT_DEFAULT_SEL=['static','whitebox','design','api'];
function ftSel(){try{const a=JSON.parse(localStorage.getItem('ft.sel')||'null');if(Array.isArray(a))return a.filter(k=>FT_STAGES.some(s=>s[0]===k))}catch(_){}return FT_DEFAULT_SEL.slice()}
function ftSetSel(a){FT.pick=a;try{localStorage.setItem('ft.sel',JSON.stringify(a))}catch(_){}ftRenderForm()}
/* A phase that cannot run right now, with the reason (shown on the card). */
function ftBlocked(k){
  const ag=FT.ag;if(!ag)return '';
  if(k==='api'&&!ag.api)return 'No test environment connected under Sources';
  if(k==='whitebox'&&!ag.whitebox.length)return 'The Analyses agent is not available';
  if(k==='ui'&&!ag.ui)return 'UI Tests is not available';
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
  const fam=$('#ftFam');
  const labels={core:'CORE',svc:'SVC',mcp:'mcp-server'};
  const cur=fam.value||'core';
  fam.innerHTML=['core','svc','mcp'].map(k=>`<option value="${k}"${ag.whitebox.includes(k)?'':' disabled'}>${labels[k]}${ag.whitebox.includes(k)?'':' (not available)'}</option>`).join('');
  fam.value=cur;
  /* The picker: one card per phase, any subset. A phase that cannot run says why and stays off. */
  $('#ftPicks').innerHTML=FT_STAGES.map(([k,name,desc])=>{
    const bl=ftBlocked(k),sel=on.has(k)&&!bl;
    /* The card shows only why a phase cannot run; what it does is in the tooltip. */
    const what=k==='whitebox'||k==='ui'?desc+'. '+FT_NEEDS[k]+'.':desc;
    return `<button type="button" class="ft-pick${sel?' on':''}" data-pick="${k}" aria-pressed="${sel}" ${bl?'disabled':''} title="${esc(what)}"><span class="ft-pick-ck">${sel?'✓':''}</span><span class="ft-pick-tx"><b>${name}</b>${bl?`<small>${esc(bl)}</small>`:''}</span></button>`;
  }).join('');
  $('#ftPresets').innerHTML='<span class="muted-note">Presets</span>'+FT_PRESETS.map(([id,label,keys])=>`<button type="button" class="chip${keys.filter(k=>!ftBlocked(k)).length===FT.pick.length&&keys.filter(k=>!ftBlocked(k)).every(k=>on.has(k))?' on':''}" data-preset="${id}">${label}</button>`).join('');
  $('#ftUiBox').hidden=!on.has('ui');
  const names=Object.fromEntries(FT_STAGES.map(s=>[s[0],s[1]]));
  const plan=FT_STAGES.map(s=>s[0]).filter(k=>on.has(k)).map(k=>names[k]+(k==='ui'&&!$('#ftUrl').value.trim()?' (needs a page address)':''));
  $('#ftPlan').textContent=plan.length?'':'Pick at least one phase.';
  $('#ftGo').disabled=!plan.length;
  if(plan.length)showEstimate($('#ftGo'),'fulltest','&phases='+FT.pick.join(',')+'&family='+encodeURIComponent($('#ftFam').value||'core'));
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
    const v=await post('/api/fulltest',{task:$('#ftTask').value,details:$('#ftDetails').value,family:$('#ftFam').value,stages,url:$('#ftUrl').value,username:$('#ftUser').value,password:$('#ftPass').value,budgetUsd:$('#ftBudget').value,expectVersion:$('#ftVersion').value});
    $('#ftTask').value='';$('#ftDetails').value='';$('#ftPass').value='';
    FT.sel=v.id;FT.decisions={};FT.docs=null;await ftRefresh(true);
  }catch(e){$('#ftErr').textContent=e.message}
  ftRenderForm();
}

/* Evidence beside a result to confirm: the calls the error cites (request and answer), or the run with the browser steps. */
function ftEvidence(i){
  if(i.evidence&&i.evidence.length)return '<details class="ft-ev"><summary>Evidence: '+i.evidence.map(e=>esc(e.ref+' '+(e.endpoint||'')+(e.status!=null?' → '+e.status:''))).join(', ')+'</summary>'
    +i.evidence.map(e=>'<div class="mono"><b>'+esc(e.ref)+'</b> '+esc(e.url||e.endpoint)+(e.request?'<pre>sent: '+esc(e.request)+'</pre>':'')+'<pre>answer: '+esc(e.response)+'</pre></div>').join('')+'</details>';
  if(i.noEvidence)return '<div class="ft-sub chk warn">No evidence: the error cites no call of this run. Check it yourself before you confirm it as a defect.</div>';
  if(i.runId)return '<div class="ft-sub"><a href="#run-'+encodeURIComponent(i.runId)+'">Open the UI run with every browser step</a></div>';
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
    <div class="top"><span class="tk">${esc(String(c.ticket).slice(0,70))}</span>${c.sample?'<span class="ft-tag">Sample</span>':''}${ftPill(c.status)}</div>
    <small>${esc(FT_STAGE_OF[c.stage]||'')}${c.stage?' · ':''}${new Date(c.createdAt).toLocaleString()} · ${ftMoney(c.costUsd)}</small></div>`).join('')
    :'<div class="list-empty">No full tests yet. Run the first one above.</div>';
}

/* ---- detail ---- */
function ftStageRow(v,[k,name,desc,agentOf]){
  const s=v.stages[k];
  const link=s.runId?`<button class="btn sm" data-ft-open="${s.runId}" data-ft-agent="${agentOf(v)}">Open run</button>`:'';
  return `<div class="ft-row"><div class="ft-main"><b>${name}</b> ${ftPill(s.status)}<div class="ft-sub">${esc(s.note||desc)}</div></div><div class="ft-side">${s.costUsd?`<span class="muted-note">${ftMoney(s.costUsd)}${s.costUnknown?'+':''}</span>`:s.costUnknown?'<span class="muted-note">cost unknown</span>':''}${link}</div></div>`;
}
/* The environment check before execution: up, sign-in, API key, the expected version. */
const FT_ENV={running:['p-running','Checking'],ok:['p-done','Ready'],failed:['p-failed','Not ready'],'deploy-wait':['p-running','Waiting for deploy'],recheck:['p-running','Checking']};
function ftEnvRow(v){
  const e=v.env;
  const exp=v.options.commit?'commit '+v.options.commit.slice(0,7):v.options.expectVersion?'version '+v.options.expectVersion:'';
  if(!e)return (v.stages.api.status==='pending'||v.stages.ui.status==='pending')?`<div class="ft-row"><div class="ft-main"><b>Environment check</b> ${ftPill('pending')}<div class="ft-sub">Before execution: the environment answers, the sign-in and the API key work${exp?', '+esc(exp)+' is deployed':''}. Seconds, no model.</div></div></div>`:'';
  const [c,l]=FT_ENV[e.status]||FT_ENV.running;
  const wait=e.status==='deploy-wait'&&e.until?` Checking again every 30 s until ${new Date(e.until).toLocaleTimeString()}.`:'';
  const lines=(e.checks||[]).map(x=>`<li>${x.ok?(x.warn?'⚠':'✓'):'✗'} <b>${esc(x.name)}</b>: ${esc(x.detail)}</li>`).join('');
  const ver=e.version?` · reports ${esc(e.version.value)}`:'';
  return `<div class="ft-row"><div class="ft-main"><b>Environment check</b> <span class="pill ${c}"><span class="d"></span>${l}</span><div class="ft-sub">${exp?'Expected '+esc(exp)+ver+'. ':ver?'Version'+ver+'. ':''}${esc(e.status==='deploy-wait'?String(e.reason||'').replace(/\.?$/,'.'):'')}${wait}</div>${lines?`<ul class="ft-list">${lines}</ul>`:''}</div></div>`;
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
function ftConfirmHtml(v){
  const c=v.confirm;
  if(c.status==='pending')return '<div class="ft-sub">Appears when the execution tracks have finished.</div>';
  if(c.status==='done'){
    if(c.auto)return '<div class="ft-sub">Nothing failed, so nothing needed confirmation.</div>';
    return ftCompareHtml(v)+'<ul class="ft-list">'+c.items.filter(i=>i.decision!=='defect').map(i=>`<li>Not a defect · ${i.layer.toUpperCase()} · ${esc(i.title)}</li>`).join('')+'</ul>'+(c.note?`<div class="ft-sub">Your note: ${esc(c.note)}</div>`:'')+ftDefectsHtml();
  }
  const broken=['api','ui'].filter(k=>['failed','cancelled'].includes(v.stages[k].status));
  return `<div class="ft-sub">Decide for each result: one row is one problem, the surest first. Confirmed defects go to the documentation, and autotests will assert the correct behaviour for them. Nothing is run again.</div>`
    +ftCompareHtml(v)+(broken.length?`<div class="ft-warn">${broken.map(k=>k.toUpperCase()).join(' and ')} track did not finish, so its results are missing.</div>`:'')
    +c.items.map(i=>{const d=FT.decisions[i.id]||'defect';return `<div class="ft-item"><div class="ft-main"><div class="ft-tags"><span class="rv-kind">${i.layer.toUpperCase()}</span>${ftTags(i)}${ftSeenTag(v,i)}</div><b>${esc(i.title)}</b>${i.detail?`<div class="ft-sub">${esc(i.detail)}</div>`:''}${ftRelated(i)}${ftEvidence(i)}</div>
      <div class="seg" data-ft-dec="${esc(i.id)}"><button data-v="defect" class="${d==='defect'?'on':''}">Defect</button><button data-v="not-defect" class="${d==='not-defect'?'on':''}">Not a defect</button></div></div>`}).join('')
    +`<div class="field"><label for="ftNote">Note <span class="opt">optional</span></label><textarea id="ftNote" rows="2" placeholder="Anything the autotests and the documentation should know."></textarea></div>
      <button class="go" data-ft-act="confirm">Confirm results</button>`;
}
/* Confirmed defects: filed in Jira with the evidence, retested without a model after the fix (lib/defects.js). */
const FT_DSTATE={open:['Open',''],retesting:['Retesting…',''],reproduces:['Still reproduces','warn'],fixed:['No longer reproduces','ok']};
function ftDefectsHtml(){
  const ds=FT.defects||[];if(!ds.length)return '';
  return '<div class="ft-sub">Confirmed defects. A retest replays the steps of the run without a model (API calls over HTTP, browser actions in a fresh browser) and looks for the same faulty behaviour. It also runs by itself when the Jira issue moves to a done status, or when a push names the issue and its commit is deployed.</div>'
    +ds.map(d=>{const [st,cl]=FT_DSTATE[d.state]||[d.state,''];const last=d.retests[0];
      return `<div class="ft-item"><div class="ft-main"><div class="ft-tags"><span class="rv-kind">${d.layer.toUpperCase()}</span><span class="chk ${cl}">${esc(st)}</span>${d.jira?`<a href="${esc(d.jira.url)}" target="_blank" rel="noopener">${esc(d.jira.key)}</a>${d.jira.status?` <span class="muted-note">${esc(d.jira.status)}</span>`:''}`:''}${d.azure?` <a href="${esc(d.azure.url)}" target="_blank" rel="noopener">Azure #${esc(d.azure.id)}</a>`:''}${d.linear?` <a href="${esc(d.linear.url)}" target="_blank" rel="noopener">${esc(d.linear.id)}</a>`:''}</div>
        <b>${esc(d.title)}</b>${last?`<div class="ft-sub">Last retest (${esc(last.reason)}, ${new Date(last.at).toLocaleString()}): <b>${esc(last.result)}</b>, ${esc(last.why)}${last.commentError?` <span class="ft-warn">Jira comment failed: ${esc(last.commentError)}</span>`:''}</div>`:''}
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
    const a=v.autotests[k];const s=v.stages[k];
    const st=a?(a.state==='failed'?`<span class="ft-warn">${esc(a.error)}</span>`:`${a.state==='writing'?'Writing…':'Started'} ${a.runId?`<button class="btn sm" data-ft-open="${a.runId}" data-ft-agent="autotest">Open run</button>`:''}`):'';
    return `<div class="ft-row"><div class="ft-main"><b>${label}</b><div class="ft-sub">${a?st:s.status==='done'?'From the confirmed run. Saving to the repository stays in the Autotests tab, after the tests are verified.':'No finished run on this track.'}</div></div>
      <div class="ft-side"><button class="btn sm" data-ft-at="${k}" ${ok&&s.status==='done'&&!a&&!v.sample?'':'disabled'} ${v.sample?'title="Sample data has no run to write autotests from."':''}>Create</button></div></div>`;
  };
  return (ok?'':'<div class="ft-sub">Available after you confirm the results.</div>')+one('api','API autotests (pytest)')+one('ui','UI autotests (Playwright)');
}
function ftDocsHtml(v){
  const d=FT.docs;
  const target=FT.conf||{};
  const pub=v.docs?`<div class="ft-sub">Published: <a href="${esc(v.docs.url)}" target="_blank" rel="noopener">${esc(v.docs.url)}</a></div>`:'';
  return `<div class="ft-sub">Built from the results of this flow, with no model call, so it costs nothing. Publishing is always your click.</div>${pub}
    <div class="ft-actions"><button class="btn sm" data-ft-act="docs">${d?'Refresh preview':'Preview'}</button>
    <button class="btn sm" data-ft-act="download" ${d?'':'disabled'}>Download .md</button>
    <button class="btn sm" data-ft-act="publish" ${target.ready&&v.stages.design.status==='done'?'':'disabled'} title="${esc(target.ready?'':target.reason||'')}">Publish to Confluence</button></div>
    ${target.ready?'':`<div class="ft-sub">${esc(target.reason||'')} <a href="#sources" data-tab-link="sources">Open Sources</a></div>`}
    ${d?`<details class="rv-raw" open><summary>Preview</summary><pre>${esc(d.markdown)}</pre></details>`:''}`;
}
function ftRenderDetail(){
  const v=FT.view,box=$('#ftDetail');
  if(!v){box.innerHTML=emptyBox('inbox','No full test selected','Run one above, or pick one from the history.');return}
  const busy=!v.sample&&['running','paused','waiting'].includes(v.status);
  const pause=v.pause?`<div class="ft-pause"><b>${esc(FT_STAGE_OF[v.pause.stage]||'Flow')}</b>: ${esc(v.pause.reason)}
    <div class="ft-actions">${v.pause.actions.includes('continue')?`<button class="go" data-ft-act="continue">${v.pause.stage==='env'?'Run anyway':'Continue'}</button>`:''}${v.pause.actions.includes('retry')?`<button class="btn" data-ft-act="retry">${v.pause.stage==='env'?'Check again':'Retry this phase'}</button>`:''}</div></div>`:'';
  const gate=v.static&&v.static.verdict?`<span class="rv-kind">${esc(v.static.verdict)}</span>`:'';
  box.innerHTML=`<div class="panel-h"><h2>${esc(v.ticket)}</h2>${ftPill(v.status)}<span class="grow"></span><span class="muted-note">${ftMoney(v.costUsd)}${v.options.budgetUsd?' of '+ftMoney(v.options.budgetUsd):''}</span>${busy?'<button class="btn sm danger" data-ft-act="stop">Stop</button>':''}</div>
  <div class="panel-b ft-body">${v.sample?'<div class="ft-sample"><b>Sample data.</b> Written by hand from the demo shop\'s known defects, not recorded from a live run, and no AI was called. Decide on the results to see how confirmation works: a sample never feeds the lessons, the defects or the accuracy figures. <button class="btn sm" type="button" data-ft-sample-del>Remove sample</button></div>':''}${pause}
    <h5 class="ft-h">1 · Run ${gate}</h5>${FT_STAGES.slice(0,3).map(s=>ftStageRow(v,s)).join('')}${ftEnvRow(v)}${FT_STAGES.slice(3).map(s=>ftStageRow(v,s)).join('')}
    <h5 class="ft-h">2 · Confirm results</h5>${ftConfirmHtml(v)}
    <h5 class="ft-h">3 · Autotests</h5>${ftAutotestsHtml(v)}
    <h5 class="ft-h">4 · Documentation</h5>${ftDocsHtml(v)}</div>`;
}

/* ---- data ---- */
async function ftRefresh(force){
  let d;try{d=await api('/api/fulltest')}catch(e){return}
  FT.cases=d.cases;FT.conf=d.confluence;FT.ag=d.agents;
  if(!FT.sel&&FT.cases.length)FT.sel=FT.cases[0].id;
  ftRenderList();
  if(FT.sel){
    try{
      const v=await api('/api/fulltest/'+FT.sel);
      const sig=JSON.stringify([v.status,v.updatedAt,v.costUsd,v.docs,v.autotests,v.pause,v.stages.static.status,v.stages.whitebox.status,v.stages.design.status,v.stages.api.status,v.stages.ui.status,v.confirm.status,v.env&&v.env.status,v.env&&v.env.at]);
      FT.view=v;await ftDefects();
      const dsig=JSON.stringify((FT.defects||[]).map(d=>[d.state,d.jira&&d.jira.key,d.jira&&d.jira.status,d.retests.length,!!d.pending]));
      if(force||sig+dsig!==FT.sig){FT.sig=sig+dsig;ftRenderDetail()}
    }catch(e){FT.view=null;ftRenderDetail()}
  }else ftRenderDetail();
  if(force)ftRenderForm();
}
async function loadFullTests(){await ftRefresh(true);ftPoll();ftLoadAccuracy()}
/* Accuracy: precision from the tester's decisions (per layer, per confidence, per week) and the benchmark (lib/accuracy.js). */
const FT_CONF_NAME={confirmed:'Repeated',likely:'Not repeated',check:'Check by hand'};
async function ftLoadAccuracy(){
  let a;try{a=await api('/api/accuracy')}catch(_){return}
  const d=a.decisions,b=a.benchmark,box=$('#ftAcc');
  $('#ftAccPanel').hidden=false;
  const pc=x=>x==null?'–':Math.round(x*100)+'%';
  const kpi=(label,t,tip)=>`<div class="acc-k" title="${esc(tip||'')}"><span>${label}</span><b>${t&&t.decided?pc(t.precision):'–'}</b><small>${t&&t.decided?t.defects+' of '+t.decided:'no decisions'}</small></div>`;
  const max=Math.max(1,...d.trend.map(w=>w.decided));
  const bars=d.trend.map(w=>`<i title="${esc(w.week)}: ${w.decided?pc(w.precision)+' of '+w.decided:'no decisions'}" style="height:${Math.max(2,Math.round(w.decided/max*28))}px" class="${w.decided?(w.precision>=0.8?'hi':w.precision>=0.5?'mid':'lo'):'none'}"></i>`).join('');
  const conf=Object.entries(d.byConfidence).filter(([k])=>FT_CONF_NAME[k]).map(([k,v])=>`${FT_CONF_NAME[k]} ${pc(v.precision)}`).join(' · ');
  const bl=b.latest?`Benchmark ${pc(b.latest.recall)} found (${b.latest.found}/${b.latest.total}), ${b.latest.falseAlarms} false alarm${b.latest.falseAlarms===1?'':'s'}${b.baseline?`, baseline ${pc(b.baseline.recall)}`:''} · ${esc(String(b.latest.at||'').slice(0,10))}`:'Benchmark not run yet';
  box.innerHTML=d.decided?`<div class="acc-row">${kpi('All',d,'Results confirmed as defects, out of all you decided on')}${kpi('API',d.byLayer.api)}${kpi('UI',d.byLayer.ui)}<div class="acc-trend" title="Precision per week, last 8 weeks">${bars}</div></div>
    <div class="acc-foot">${conf?`<span title="Precision by the confidence the app gave the result">${esc(conf)}</span>`:''}<span>${bl}</span></div>`
    :`<div class="acc-foot"><span>No decisions yet: confirm the results of a Full test and precision shows here.</span><span>${bl}</span></div>`;
}
function ftPoll(){
  clearTimeout(FT.timer);
  const live=!$('#view-fulltest').hidden&&!document.hidden;
  if(!$('#view-fulltest').hidden)FT.timer=setTimeout(async()=>{if(live)await ftRefresh(false);ftPoll()},FT.cases.some(c=>['running'].includes(c.status))?3000:10000);
}
async function ftAct(a,body){
  const id=FT.sel;if(!id)return;
  try{
    if(a==='docs'){FT.docs=await api('/api/fulltest/'+id+'/docs');ftRenderDetail();return}
    if(a==='download'){const b=new Blob([FT.docs.markdown],{type:'text/markdown'});const u=URL.createObjectURL(b);const l=document.createElement('a');l.href=u;l.download=(FT.view.ticket.replace(/[^\w-]+/g,'-').slice(0,60)||'full-test')+'.md';l.click();setTimeout(()=>URL.revokeObjectURL(u),2000);return}
    if(a==='publish'){
      if(!confirm('Publish this documentation to Confluence space '+((FT.conf&&FT.conf.space)||'')+'? An existing page with the same title is updated.'))return;
      const r=await post('/api/fulltest/'+id+'/publish',{});toast('Published: '+r.url);
    }else if(a==='confirm'){
      await post('/api/fulltest/'+id+'/confirm',{decisions:FT.decisions,note:($('#ftNote')||{}).value||''});FT.decisions={};
    }else await post('/api/fulltest/'+id+'/'+a,body||{});
  }catch(e){toast(e.message,'err')}
  await ftRefresh(true);
}

/* ---- events ---- */
$('#ftGo').onclick=ftStart;
$('#ftTask').addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();ftStart()}});
['ftUrl','ftFam'].forEach(k=>{$('#'+k).addEventListener('input',ftRenderForm)});
$('#ftPicks').onclick=e=>{const b=e.target.closest('[data-pick]');if(!b||b.disabled)return;const k=b.dataset.pick,s=new Set(FT.pick||[]);s.has(k)?s.delete(k):s.add(k);ftSetSel(FT_STAGES.map(x=>x[0]).filter(x=>s.has(x)))};
$('#ftPresets').onclick=e=>{const b=e.target.closest('[data-preset]');if(!b)return;const pr=FT_PRESETS.find(x=>x[0]===b.dataset.preset);if(pr)ftSetSel(pr[2].filter(k=>!ftBlocked(k)))};
$('#ftList').onclick=e=>{const it=e.target.closest('[data-ft]');if(it){FT.sel=it.dataset.ft;FT.decisions={};FT.docs=null;FT.sig='';ftRefresh(true)}};
$('#ftDetail').onclick=async e=>{
  if(e.target.closest('[data-ft-sample-del]')){try{await api('/api/demo/sample',{method:'DELETE'});FT.sel=null;FT.view=null;FT.sig='';await ftRefresh(true);if(typeof DEMO!=='undefined'&&DEMO){DEMO={...DEMO,sample:false};demoRender()}toast('Sample removed.')}catch(err){toast(err.message,'bad')}return}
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
    try{const d=await post('/api/defects/'+id+'/'+(retest?'retest':'file'),{});toast(retest?'Retest: '+((d.retests[0]||{}).result||d.state):'Filed: '+d.jira.key)}catch(err){toast(err.message,'err')}
    await ftRefresh(true);return;
  }
  const dec=e.target.closest('[data-ft-dec] button');
  if(dec){const id=dec.parentNode.dataset.ftDec;FT.decisions[id]=dec.dataset.v;dec.parentNode.querySelectorAll('button').forEach(b=>b.classList.toggle('on',b===dec));return}
  const at=e.target.closest('[data-ft-at]');
  if(at){at.disabled=true;try{await post('/api/fulltest/'+FT.sel+'/autotests',{layer:at.dataset.ftAt});toast('Autotests started. Open the run to follow it.')}catch(err){toast(err.message,'err')}await ftRefresh(true);return}
  const a=e.target.closest('[data-ft-act]');
  if(a){a.disabled=true;await ftAct(a.dataset.ftAct);a.disabled=false}
};
ftRestore();ftRenderForm();
