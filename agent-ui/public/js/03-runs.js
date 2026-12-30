// QA Agents UI: runs. Klasyczny skrypt: wszystkie pliki z js/ dzielą jeden zakres globalny i ładują się po kolei (kolejność jest istotna).
/* ---------- runs: shared plumbing for Analyses, QA MCP and Autotests ---------- */
/* Each tab keeps its own history; the Analyses list holds everything that is neither. */
const OWN_TABS=['qamcp','pentest','uitest','autotest','planning','analysis','design','implementation','execution','completion'];
const FLOW_PHASES=['planning','analysis','design','implementation','execution','completion'];
const TAB_OF=a=>FLOW_PHASES.includes(a)?'flow':OWN_TABS.includes(a)?a:'runs';
const RUN_TABS=['runs','qamcp','pentest','uitest','autotest','flow'];
const PANEL={runs:'#detail',qamcp:'#qDetail',pentest:'#ptDetail',uitest:'#uDetail',autotest:'#aDetail',flow:'#flDetail'};
const LIST={runs:'#list',qamcp:'#qList',pentest:'#ptList',uitest:'#uList',autotest:'#aList',flow:'#flList'};
const LIST_COUNT={runs:'#listCount',qamcp:'#qListCount',pentest:'#ptListCount',uitest:'#uListCount',autotest:'#aListCount',flow:'#flListCount'};
/* ---------- Test Flow chaining ---------- */
/* Which phase's finished report feeds which phase's input. Monitoring & control has no per-ticket
   report, so it is never a link in this chain — "push to next phase" simply does not exist there. */
const FLOW_NEXT={planning:'analysis',analysis:'design',design:'implementation',implementation:'execution',execution:'completion'};
const FLOW_LABEL={planning:'Planning',analysis:'Analysis',design:'Design',implementation:'Implementation',execution:'Execution',completion:'Completion'};
/* One prompt runs the whole chain: each finished phase is handed to the next one automatically; the
   Push button on a report stays available for re-running a single step. */
let flowMode='auto',flowAutoSince=Date.now();
try{
  flowAutoSince=Number(localStorage.getItem('flow.autoSince'))||flowAutoSince;
}catch(_){}
/* Arms the automatic hand-over from this moment only, so runs finished long before are never pushed on. A browser that
   has started no chain is armed from the moment it opened: it used to be "since ever", and opening the app in a new
   browser then moved every finished run on to its next phase, a paid run each. */
function armFlow(){
  flowAutoSince=Date.now();
  try{localStorage.setItem('flow.autoSince',String(flowAutoSince))}catch(_){}
}
/* Auto mode: when the run-status poll below sees a chainable run finish, push it on its own —
   no click needed — and follow it by switching to the phase it just started, so the whole
   Planning-to-Completion pass is something you watch happen, not something you have to drive. */
const flowPushing=new Set(),flowFailed=new Set(),flowSummarized=new Set();
async function autoPushCheck(list){
  if(flowMode!=='auto')return;
  for(const r of list){
    /* Completion has no next phase to push to — the chain's last step opens Run Summary instead,
       once per finished Completion run, same arm-from-now-on guard as a normal push. */
    if(r.agent==='completion'){
      if(r.status!=='done'||flowSummarized.has(r.id))continue;
      if(!r.finishedAt||r.finishedAt<flowAutoSince)continue;
      flowSummarized.add(r.id);
      toast('The whole flow for '+runName(r).slice(0,60)+' has finished. Open Summary above the report.');
      continue;
    }
    if(r.status!=='done'||r.pushedTo||!FLOW_NEXT[r.agent]||flowPushing.has(r.id)||flowFailed.has(r.id))continue;
    /* Only the runs of a Test Flow chain move on by themselves: a single run is only that, and a Full test or CI run decides its own next step. */
    if(!/^flow-(start|auto|manual)$/.test(r.source||''))continue;
    if(!r.finishedAt||r.finishedAt<flowAutoSince)continue;
    flowPushing.add(r.id);
    /* Only jump the view to the new phase if the tester is actually looking at the run that just
       finished — otherwise an unrelated auto-push (a different ticket's chain moving on in the
       background) would yank them away from a report they're in the middle of reading. */
    const watching=current&&current.id===r.id;
    try{
      const next=await post('/api/runs/'+r.id+'/push',{auto:true});
      r.pushedTo=next.id;
      if(watching){showTab('flow');await open(next.id)}
      else toast(FLOW_LABEL[r.agent]+' for '+runName(r).slice(0,60)+' finished and moved on to '+FLOW_LABEL[next.agent]+'.');
    }catch(e){flowFailed.add(r.id)}
    finally{flowPushing.delete(r.id)}
  }
}
const LIST_EMPTY={
  runs:'Nothing here yet.',
  qamcp:'Nothing here yet.',
  pentest:'Nothing here yet.',
  uitest:'Nothing here yet.',
  autotest:'Nothing here yet.',
  flow:'Nothing here yet.',
};
const GUIDE={
  runs:[
    ['Select the agent','Each agent covers one product area and reads its own repositories.'],
    ['Enter the ticket','Enter a Jira key or describe what to check. Without a key, the agent checks your description against Jira, Confluence and the code.'],
    ['Review the report','Follow the activity log while the run is in progress. Confirmed defects can be added to the registry or replicated in QA MCP.'],
  ],
  qamcp:[
    ['Describe the process','Write the steps in plain words.'],
    ['The agent runs it','Every read and write is sent to the environment shown in the form.'],
    ['Check the evidence','The log lists every endpoint called and every value read. The result is a short verdict with replication steps.'],
    ['Create autotests','A finished run can be turned into API tests with pytest or UI tests with Playwright.'],
  ],
  pentest:[
    ['Name an area, or leave it blank','A feature, endpoint group, or nothing for a full sweep of the whole connected API.'],
    ['The agent runs a full engagement','It maps the attack surface, then works every category persistently: authentication, session and tokens, object- and function-level access control (IDOR/BOLA), mass assignment, business logic, rate limiting, SSRF, misconfiguration and injection — from OWASP WSTG and API Security Top 10, trying many bypass tactics per control, only against the environment you connected.'],
    ['Check the evidence','Every finding cites the call that proved it, with severity and the OWASP/CWE category, and related weaknesses are chained into a real attack path. A confirmed finding is retested before it is reported.'],
  ],
  uitest:[
    ['Give the page','Enter the page address and what to verify. If the page needs a login, enter the user name and password. For a scenario with several users, such as a request and its approval, add each of them there.'],
    ['The agent walks the page','It works in its own headless browser, logs in, does the scenario step by step and checks every expected result on the page.'],
    ['Accept the result','Only a fully passed run (every step and check PASS) can be accepted. After you accept it, the agent writes a Playwright test in TypeScript from exactly what it verified.'],
  ],
  autotest:[
    ['Describe the case','Describe one behaviour as you would in a test plan.'],
    ['Choose a folder','If left empty, the folder is chosen by topic.'],
    ['Review the tests','Each test checks one thing and has a short scenario and a descriptive name.'],
  ],
  flow:[
    ['Enter the task','Enter a Jira key or describe the task. Attach any data files the agents should read.'],
    ['One prompt, six phases','Planning, Analysis, Design, Implementation, Execution and Completion run one after another. Each phase receives the report of the one before it.'],
    ['Follow and review','The bar above the report shows where the flow is. Click a phase to read its report, or open the summary for the whole ticket.'],
  ],
};

/* Autotests has two tabs over one history: pytest (API tests) and Playwright (UI tests). Each run remembers its layer. */
let aLayer='api'; try{if(localStorage.getItem('at.layer')==='ui')aLayer='ui'}catch(_){}
const runLayer=r=>r.layer==='ui'?'ui':'api';
const tabRuns=t=>RUNS.filter(r=>TAB_OF(r.agent)===t&&(t!=='autotest'||runLayer(r)===aLayer));
const LAYER_UI={
  api:{title:'Write an API test',empty:'Nothing here yet.',
    placeholder:`The case as in a test plan, e.g. changing a group's default must not overwrite an account's own value`,
    folder:'Picked by topic if left blank',notes:'e.g. add it to the existing test_create_item.py'},
  ui:{title:'Write a UI test',empty:'Nothing here yet.',
    placeholder:`What a user does on a screen, e.g. filtering notifications by rule shows only that rule's notifications`,
    folder:'Picked by menu section if left blank',notes:'e.g. extend the existing page object for this screen',
    hint:''},
};
let AT_META=null, AT_API_HINT='';
/* Language and tool of the tests the agent writes. Python keeps the full flow (the app runs the tests itself);
   the other stacks produce a ready project folder with the command to run it. */
const STACK_UI={
  python:{label:'Python',layer:null},
  'ts-playwright':{label:'TypeScript · Playwright',layer:'ui',title:'Write a Playwright test (TypeScript)'},
  'java-restassured':{label:'Java · REST Assured',layer:'api',title:'Write an API test (Java, REST Assured)'},
  'java-selenium':{label:'Java · Selenium',layer:'ui',title:'Write a UI test (Java, Selenium)'},
  'js-cypress':{label:'JavaScript · Cypress',layer:'ui',title:'Write a UI test (JavaScript, Cypress)'},
};
let aStack='python'; try{const k=localStorage.getItem('at.stack');if(STACK_UI[k])aStack=k}catch(_){}
function setAStack(k){
  aStack=STACK_UI[k]?k:'python';
  try{localStorage.setItem('at.stack',aStack)}catch(_){}
  document.querySelectorAll('#aStack button').forEach(b=>{const on=b.dataset.k===aStack;b.classList.toggle('on',on);b.setAttribute('aria-selected',String(on))});
  const py=aStack==='python';
  $('#aLayer').hidden=!py;
  if(!py)setALayer(STACK_UI[aStack].layer);else setALayer(aLayer);
  if(!py)$('#aTitle').textContent=STACK_UI[aStack].title;
}
$('#aStack').onclick=e=>{const b=e.target.closest('button[data-k]');if(b&&b.dataset.k!==aStack)setAStack(b.dataset.k)};

/* A track of a Full test is called like its task; its own request is an instruction for the agent. */
const runName=r=>String(r.title||r.ticket);
const runItem=r=>`
    <div class="item ${current&&current.id===r.id?'on':''}" data-id="${r.id}" title="${esc(runName(r).slice(0,300))}">
      <div class="it-main"><b>${esc(runName(r).slice(0,80))}</b><small><span class="ag">${esc(r.label)}</span><span>·</span><span>${fmt(r.startedAt)}</span><span>·</span><span>${r.queued?'queued':dur(r)}</span></small></div>
      ${r.queued?`<span title="${esc(queuedText(r.queued))}">${pill('queued','Queued')}</span>`:pill(r.status,STAT[r.status])}
    </div>`;

let runsSig='';
async function refreshAll(){
  /* Karta w tle nie odpytuje serwera; po powrocie odświeżamy od razu (visibilitychange). */
  if(document.hidden)return;
  let next;
  try{next=await api('/api/runs');setConn(true)}catch(e){setConn(false);return}
  /* Bez zmian w danych i bez trwających runów nie przebudowujemy list (koniec migotania i utraty hovera). */
  const sig=JSON.stringify(next);
  if(sig===runsSig){
    if(next.some(r=>r.status==='running'))next.forEach(r=>{if(r.status!=='running'||r.queued)return;const it=document.querySelector('.item[data-id="'+r.id+'"] small span:last-child');if(it)it.textContent=dur(r)});
    return;
  }
  runsSig=sig;RUNS=next;renderPipe();
  autoPushCheck(next);
  for(const t of RUN_TABS){
    const rs=tabRuns(t);
    $(LIST[t]).innerHTML=rs.length?rs.map(runItem).join(''):`<div class="list-empty">${t==='autotest'?LAYER_UI[aLayer].empty:LIST_EMPTY[t]}</div>`;
    $(LIST_COUNT[t]).textContent=rs.length?`${rs.length} run${rs.length===1?'':'s'}`:'';
    const live=rs.filter(r=>r.status==='running').length, nb=$('#nb-'+t);
    nb.hidden=!live; nb.textContent=live; nb.title=live?`${live} running`:'';
    if(!current||TAB_OF(current.agent)!==t)renderOverview(t,rs);
  }
  renderFlowSteps();
}
RUN_TABS.forEach(t=>{
  $(LIST[t]).onclick=e=>{const it=e.target.closest('.item');if(it)open(it.dataset.id)};
  /* The overview's recent-runs table opens a run the same way the history list does. */
  $(PANEL[t]).addEventListener('click',e=>{const r=e.target.closest('tr[data-id]');if(r)open(r.dataset.id)});
});

/* With no run open, the right-hand panel summarises the tab's history instead of sitting empty. */
function renderOverview(t,rs){
  const el=$(PANEL[t]);
  const n=k=>rs.filter(r=>r.status===k).length;
  const fin=rs.filter(r=>r.finishedAt).map(secs).sort((a,b)=>a-b);
  const med=fin.length?fin[Math.floor((fin.length-1)/2)]:null;
  const cost=rs.reduce((s,r)=>s+(r.costUsd||0),0);
  const kpi=(l,v,c='')=>`<div class="kpi"><div class="l">${l}</div><div class="v ${c}">${v}</div></div>`;
  const recent=rs.slice(0,8);
  const how=`<ol class="tip-steps">${GUIDE[t].map(([b,x])=>`<li><b>${b}.</b> ${x}</li>`).join('')}</ol>`;
  if(!rs.length){
    el.innerHTML=`<div class="empty">${ico('inbox',28)}<b class="tip-anchor">No runs yet</b><span class="help">${how}</span><span>Results show up here.</span></div>`;
    return;
  }
  el.innerHTML=`<div class="ov">
    <div class="ov-head"><h3>Overview</h3><div class="help">${how}</div></div>
    <div class="kpis">
      ${kpi('Runs',rs.length)}
      ${kpi('Running',n('running'),n('running')?'warn':'')}
      ${kpi('Completed',n('done'),n('done')?'ok':'')}
      ${kpi('Failed',n('failed'),n('failed')?'bad':'')}
      ${kpi('Median time',med==null?'—':fmtSecs(med))}
      ${kpi('Cost',cost?'$'+cost.toFixed(2):'—')}
    </div>
    <div class="ov-sec"><h4>Recent</h4><div style="overflow-x:auto"><table class="dtbl">
      <thead><tr><th>Subject</th><th>Agent</th><th>Started</th><th class="r">Time</th><th class="r">Cost</th><th>Status</th></tr></thead>
      <tbody>${recent.map(r=>`<tr data-id="${r.id}">
        <td class="t" title="${esc(runName(r).slice(0,300))}">${esc(runName(r).slice(0,90))}</td>
        <td>${esc(r.label)}</td><td>${fmt(r.startedAt)}</td>
        <td class="r mono">${dur(r)}</td><td class="r mono">${r.costUsd?'$'+r.costUsd.toFixed(2):'—'}</td>
        <td>${pill(r.status,STAT[r.status])}</td></tr>`).join('')}</tbody></table></div></div>
  </div>`;
}

/* ---------- analyses ---------- */
/* Run buttons follow the availability of each agent; the hint under the field says what is missing. */
const AVAIL={qamcp:['#qGo','#qHint'],pentest:['#ptGo','#ptHint'],planning:['#flGo','#flHint']};
function applyAvailability(){
  for(const [mode,[go,hint]] of Object.entries(AVAIL)){
    const a=agents.find(x=>x.mode===mode);if(!a||!$(go))continue;
    $(go).disabled=!a.available;
    /* A missing test environment is already shown by the status line above the prompt: no second message. */
    const h=$(hint);if(h)h.innerHTML=a.available||/Sources/.test(a.reason||'')?'':esc(a.reason||'Not available.');
  }
  /* The flow button follows Planning; a later phase that cannot run is named in the hint instead of failing mid-chain. */
  const missing=FLOW_PHASES.map(k=>agents.find(a=>a.mode===k)).filter(a=>a&&!a.available&&a.mode!=='planning');
  const fh=$('#flHint');
  if(missing.length&&fh&&!fh.textContent)fh.innerHTML='Stops before '+esc(missing[0].label)+(/Sources/.test(missing[0].reason||'')?': no test environment.':': '+esc(missing[0].reason||'not available.'));
  const at=agents.find(a=>a.mode==='autotest');
  if(at){AT_API_HINT=at.hint||''; if(!at.available)$('#aGo').disabled=true}
}
async function refreshAvailability(){try{agents=await api('/api/agents');applyAvailability()}catch(_){}}
async function init(){
  RUN_TABS.forEach(t=>$(LIST[t]).innerHTML='<div class="sk"></div><div class="sk"></div><div class="sk"></div>');
  try{agents=await api('/api/agents');setConn(true)}
  catch(e){
    setConn(false);
    RUN_TABS.forEach(t=>$(PANEL[t]).innerHTML=emptyBox('inbox','Cannot reach the server','Retrying in a few seconds. Check that the Agent UI server is running.'));
    return setTimeout(init,4000);
  }
  applyAvailability();
  setALayer(aLayer);setAStack(aStack);
  /* Preferuj agenta, który faktycznie ma czym wystartować; gdy żaden nie ma, renderAgents()
     wyjaśni dlaczego, zamiast zostawić pierwszego z listy wyglądającego na wybranego. */
  sel=(analysisAgents().find(a=>a.available)||analysisAgents()[0]||agents[0]).key; bSel=sel;
  renderAgents(); await refreshAll(); await loadBugs(); applyHash(); jobsPoll();
  /* Co 3 s, gdy coś trwa; co 12 s, gdy nic (lista i tak odpowiada 304, gdy bez zmian). */
  (async function loop(){await refreshAll();setTimeout(loop,RUNS.some(r=>r.status==='running')?3000:12000)})();
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshAll()});
  tick=setInterval(()=>{if(current&&current.status==='running'&&$('#elapsed'))$('#elapsed').textContent=dur(current)},1000);
}
const emptyBox=(icon,t,s)=>`<div class="empty">${ico(icon,28)}<b>${esc(t)}</b><span>${esc(s)}</span></div>`;

/* QA MCP and Autotests have their own tabs and forms, so neither appears in the Analyses picker. */
const analysisAgents=()=>agents.filter(a=>!OWN_TABS.includes(a.key)&&(!a.spare||a.key===sel||RUNS.some(r=>r.agent===a.key)));
function renderAgents(){
  const list=analysisAgents();
  if(list.length&&!list.some(a=>a.key===sel))sel=list[0].key;
  /* Niedostępny agent zostaje klikalny: wybranie go pokazuje, czego mu brakuje. Wyszarzony
     przycisk, który nic nie mówi poza tooltipem, jest tym, co czyni ten picker nieruchomym. */
  $('#agents').innerHTML=list.map(a=>`<button data-k="${a.key}" class="${a.key===sel?'on':''}${a.available?'':' muted'}"${a.available?'':` title="No CLAUDE.md in ${esc(a.dir||'')}"`}>${esc(a.label)}</button>`).join('');
  const a=agents.find(x=>x.key===sel)||{};
  showAgentWarning(a,list);
  $('#hint').textContent='';
  $('#ticketLabel').textContent=a.freeform?'Ticket or requirement':'Ticket key';
  const t=$('#ticket');
  t.placeholder=a.freeform?'Ticket key or task description. Add any context you want the agent to consider.':'Ticket key';
  t.style.height=a.freeform?'':'38px';t.style.minHeight=a.freeform?'':'0';
  $('#goKbd').parentNode.innerHTML=a.freeform?'or press <kbd>Ctrl</kbd> + <kbd id="goKbd">Enter</kbd>':'or press <kbd id="goKbd">Enter</kbd>';
}
$('#agents').onclick=e=>{const b=e.target.closest('button');if(b&&b.dataset.k){sel=b.dataset.k;renderAgents()}};

/* Dlaczego nic się nie da uruchomić — z nazwą katalogu, którego brakuje, bo to jedyna
   informacja, na podstawie której tester może to naprawić. Run gaśnie razem z tym. */
function showAgentWarning(a,list){
  const w=$('#agentWarn');
  const go=$('#go');
  if(a.available!==false){w.hidden=true;go.disabled=false;showEstimate(go,a.key||sel);return}
  const allGone=list.length&&list.every(x=>!x.available);
  w.hidden=false;
  w.textContent=allGone
    ? `No analysis agent found in ${a.agentsRoot||'?'} . Set QA_AGENTS_ROOT to the folder with the agent directories and restart the server.`
    : `${a.label} cannot run: no CLAUDE.md in ${a.dir||'?'}.`;
  go.disabled=true;
}

$('#go').onclick=async()=>{
  $('#err').textContent='';$('#go').disabled=true;
  try{const m=await post('/api/runs',{agent:sel,ticket:$('#ticket').value,notes:$('#notes').value,dataFiles:FILES.runs});await open(m.id);FILE_UI.runs.clear()}
  catch(e){$('#err').textContent=e.message}
  $('#go').disabled=!((agents.find(x=>x.key===sel)||{}).available!==false);
};
/* ---------- QA MCP ---------- */
/* The strip answers, before the run starts, the one question worth knowing: which environment
   is this pointed at. Every request the process makes goes through — reads and writes alike. */
async function loadEnvStatus(sel='#qEnv'){
  const el=$(sel);
  let s; try{s=await api('/api/env-status')}catch(e){el.innerHTML=`<span class="b bad">status unavailable</span>`;return}
  if(!s.configured){el.innerHTML=`<span class="b bad">No test environment</span><a class="qenv-a" href="#sources" data-tab-link="sources">Connect in Sources</a>`;return}
  const host=(s.hosts[0]||'').replace(/^https?:\/\//,'').split('/')[0];
  el.innerHTML=[
    `<span class="b ok">${esc(host||'test environment')}</span>`,
    `<span class="b">${s.endpoints} endpoints</span>`,
    s.readOnly?`<span class="b" title="Only GET requests are sent">read only</span>`:'',
  ].join('');
}
$('#qGo').onclick=async()=>{
  $('#qErr').textContent='';$('#qGo').disabled=true;
  try{
    const m=await post('/api/runs',{agent:'qamcp',url:(($('#qProcess').value.match(/https?:\/\/[^\s<>"')]+/)||[''])[0]),ticket:$('#qProcess').value,notes:$('#qNotes').value,at:$('#qAt').value,dataFiles:FILES.qamcp});
    $('#qBrief').innerHTML='';
    await open(m.id);
    FILE_UI.qamcp.clear();
  }catch(e){$('#qErr').textContent=e.message}
  $('#qGo').disabled=false;
};
$('#qProcess').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#qGo').click()}
});

/* ---------- Pentest ---------- */
/* A blank box means "full sweep"; the agent needs ten characters, so the request carries a fixed phrase instead
   of forcing the box non-empty. */
$('#ptGo').onclick=async()=>{
  $('#ptErr').textContent='';$('#ptGo').disabled=true;
  try{
    const txt=$('#ptProcess').value.trim();
    const m=await post('/api/runs',{agent:'pentest',ticket:txt||'Full sweep of the whole connected API, every category of the methodology.',notes:''});
    await open(m.id);
    $('#ptProcess').value='';
  }catch(e){$('#ptErr').textContent=e.message}
  $('#ptGo').disabled=false;
};
$('#ptProcess').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#ptGo').click()}
});

/* ---------- Test Flow: one prompt starts Planning; the chain does the rest ---------- */
$('#flGo').onclick=async()=>{
  $('#flErr').textContent='';$('#flGo').disabled=true;
  try{
    const m=await post('/api/runs',{agent:'planning',chain:true,ticket:$('#flTask').value,notes:'',dataFiles:FILES.flow});
    if(flowMode==='auto')armFlow();
    await open(m.id);
    FILE_UI.flow.clear();
  }catch(e){$('#flErr').textContent=e.message}
  $('#flGo').disabled=false;
};
$('#flTask').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#flGo').click()}
});

/* The bar above the report: the six phases of one ticket and where each stands. */
const FL_ST={done:'Done',running:'Running…',failed:'Failed',cancelled:'Cancelled'};
function renderFlowSteps(){
  const el=$('#flSteps');if(!el)return;
  const fr=RUNS.filter(r=>TAB_OF(r.agent)==='flow');
  const ticket=current&&TAB_OF(current.agent)==='flow'?current.ticket:(fr.slice().sort((a,b)=>b.startedAt-a.startedAt)[0]||{}).ticket;
  if(ticket==null){el.innerHTML='';return}
  const latest=k=>fr.filter(r=>r.agent===k&&r.ticket===ticket).sort((a,b)=>b.startedAt-a.startedAt)[0];
  el.innerHTML=FLOW_PHASES.map((k,i)=>{
    const r=latest(k);
    return `<button type="button" class="fl-s ${r?r.status:''} ${current&&r&&current.id===r.id?'on':''}" ${r?`data-fl-open="${r.id}"`:'disabled'}><span class="n">${i+1}</span><b>${esc(FLOW_LABEL[k])}</b><span class="st">${r?(FL_ST[r.status]||esc(r.status)):'Waiting'}</span></button>`;
  }).join('')+`<button type="button" class="fl-s" data-fl-summary="1"><span class="n">&Sigma;</span><b>Summary</b><span class="st">All phases</span></button>`;
  el.dataset.ticket=ticket;
}
$('#flSteps').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.flOpen)open(b.dataset.flOpen);
  else if(b.dataset.flSummary)rsAutoOpen($('#flSteps').dataset.ticket);
};

/* ---------- Autotests ---------- */
/* Areas are read from tests/ itself, so the suggestions cannot drift from what is there. */
async function loadAutotestMeta(){
  const el=$('#aEnv');
  let m; try{m=await api('/api/autotest-meta')}catch(e){el.innerHTML=`<span class="b bad">repo unreachable</span>`;return}
  if(!m.available){
    el.innerHTML=`<span class="b bad">autotests/ not found</span><span class="note">${esc(m.repo)}</span>`;
    $('#aGo').disabled=true;return;
  }
  $('#aGo').disabled=false;
  AT_META=m;renderAutotestMeta();
}
/* Areas and counts of the active tab: tests/<area> for pytest, tests/ui/<area> for Playwright. */
function renderAutotestMeta(){
  const m=AT_META; if(!m)return;
  const ui=aLayer==='ui', part=ui?(m.ui||{folders:[],tests:0}):m;
  $('#folderList').innerHTML=part.folders.map(f=>`<option value="${esc(f)}">`).join('');
  $('#aEnv').innerHTML=[
    `<span class="b ok">autotests/${ui?'tests/ui/':''}</span>`,
    `<span class="b">${part.tests} test file${part.tests===1?'':'s'} · ${part.folders.length} area${part.folders.length===1?'':'s'}</span>`,
    '',
  ].join('');
}
function setALayer(l){
  aLayer=l==='ui'?'ui':'api';
  try{localStorage.setItem('at.layer',aLayer)}catch(_){}
  const L=LAYER_UI[aLayer];
  document.querySelectorAll('#aLayer button').forEach(b=>{const on=b.dataset.l===aLayer;b.classList.toggle('on',on);b.setAttribute('aria-selected',String(on))});
  $('#aTitle').textContent=L.title;
  $('#aCase').placeholder=L.placeholder;
  $('#aFolder').placeholder=L.folder;
  $('#aNotes').placeholder=L.notes;
  $('#aHint').textContent='';
  renderAutotestMeta();
  /* A run of the other layer stays in its own tab's history, so its detail closes with the switch. */
  if(current&&TAB_OF(current.agent)==='autotest'&&runLayer(current)!==aLayer){if(es){es.close();es=null}current=null}
  runsSig='';refreshAll();
}
$('#aLayer').onclick=e=>{const b=e.target.closest('button[data-l]');if(b&&b.dataset.l!==aLayer)setALayer(b.dataset.l)};
$('#aGo').onclick=async()=>{
  $('#aErr').textContent='';$('#aGo').disabled=true;
  try{
    const m=await post('/api/runs',{agent:'autotest',layer:aLayer,stack:aStack,ticket:$('#aCase').value,notes:$('#aNotes').value,folder:$('#aFolder').value,dataFiles:FILES.autotest});
    await open(m.id);
    FILE_UI.autotest.clear();
  }catch(e){$('#aErr').textContent=e.message}
  $('#aGo').disabled=false;
};
$('#aCase').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#aGo').click()}
});

$('#ticket').addEventListener('keydown',e=>{
  const ff=(agents.find(a=>a.key===sel)||{}).freeform;
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#go').click()}
});

/* Live character count under the long free-text fields; the server limit is 8000. */
function bindCount(inputSel,cntSel,max){
  const el=$(inputSel),c=$(cntSel);
  const upd=()=>{const n=el.value.trim().length;c.textContent=n?n+' / '+max+' chars':'';c.classList.toggle('over',n>max)};
  el.addEventListener('input',upd);upd();
}
bindCount('#qProcess','#qCnt',8000);bindCount('#aCase','#aCnt',8000);bindCount('#ptProcess','#ptCnt',8000);

/* ---------- run detail ---------- */
const KIND={endpoint:['ep','API'],tool:['tool','TOOL'],text:['say','MSG'],status:['st','SYS']};
/* HTTP method of each endpoint of the test environment, from the Tools catalogue; loaded once, then paints the endpoint lines by method. */
const EPM={map:null,p:null};
function paintEp(el){
  const mt=EPM.map&&EPM.map[el.dataset.ep];if(!mt)return;
  el.classList.add('m-'+mt);el.querySelector('.k').textContent=mt;
}
function epMethods(){
  if(!EPM.map&&!EPM.p)EPM.p=api('/api/tools').then(d=>{
    const m={};(d.groups||[]).forEach(g=>g.endpoints.forEach(e=>{m[e.name]=e.method}));
    EPM.map=m;document.querySelectorAll('.feed .ln.ep[data-ep]').forEach(paintEp);
  }).catch(()=>{EPM.p=null});
}
async function open(id){
  if(es){es.close();es=null}
  const d=await api('/api/runs/'+id); current=d.meta; current.view=d.view;current.chat=d.chat;current.batteries=d.batteries;current.quality=d.quality;
  const m=d.meta, tab=TAB_OF(m.agent), panel=PANEL[tab];
  m.eps=d.events.filter(e=>e.type==='endpoint'||e.type==='browser').length;
  /* An autotest run opens in the tab of its own layer (e.g. from QA MCP's Create autotests with Playwright). */
  if(tab==='autotest'&&runLayer(m)!==aLayer)setALayer(runLayer(m));
  /* One detail panel at a time. The other tabs fall back to their overview, so the ids below stay unique. */
  RUN_TABS.forEach(t=>{if(t!==tab)renderOverview(t,tabRuns(t))});
  const t=String(m.ticket);
  const req=[];
  if(tab==='autotest')req.push(['Type',m.stack&&STACK_UI[m.stack]?STACK_UI[m.stack].label:runLayer(m)==='ui'?'Playwright · UI test':'pytest · API test']);
  if(t.length>70||m.title)req.push(['Input',esc(t)]);
  if(m.notes)req.push(['Context',esc(m.notes)]);
  if(m.folder)req.push(['Area',`<span class="mono">tests/${esc(m.folder)}</span>`]);
  if(m.dataFiles&&m.dataFiles.length)req.push([m.dataFiles.length===1?'Data file':'Data files',m.dataFiles.map(f=>`<span class="mono">${esc(f)}</span>`).join(', ')]);
  if(m.brief)req.push(['Brief',esc(m.brief)]);
  const ftOf=(/^fulltest:(.+)$/.exec(m.source||'')||[])[1];
  if(ftOf)req.push(['Part of','<button class="linkbtn" data-open-ft="'+esc(ftOf)+'">Open the Full test</button>']);
  else if(/^\d{14}-/.test(m.source||''))req.push(['Source','<button class="linkbtn" data-open-run="'+esc(m.source)+'">Open the run this was made from</button>']);
  /* UI Tests split into parts (lib/ui-split.js): the whole run lists its parts, a part links back to the whole. */
  if(m.parts&&m.parts.length)req.push(['Parts',m.parts.map((p,i)=>`<button class="linkbtn" data-tab="uitest" data-open-run="${esc(p.id||'')}">${i+1}. ${esc(p.title)}</button> <span class="mono">${esc(p.status||'')}</span>`).join('<br>')]);
  if(m.parent)req.push(['Part of','<button class="linkbtn" data-tab="uitest" data-open-run="'+esc(m.parent)+'">Open the whole UI run</button>']);
  if(m.nav)req.push(['Navigation',esc(`${m.nav.actions} actions, ${m.nav.reads} reads${m.nav.checks?`, ${m.nav.actionsPerCheck} actions per check`:''}, ${m.nav.wasted} wasted, ${m.nav.memory&&m.nav.memory.used?m.nav.memory.used+" from remembered controls, ":""}${m.nav.pages} pages, ${m.nav.seconds} s`)]);
  const quoted=l=>l.map(q=>'"'+esc(q)+'"').join(', '),apart=(x,there)=>[x.missing&&x.missing.length?`${quoted(x.missing)} did not come back`:'',there&&there.length?`${quoted(there)} ${x.still?'is still there':'was there this time'}`:'',x.otherState?'a control was in another state':''].filter(Boolean).join('; ');
  /* FAIL lines replayed without the model (lib/ui-confirm.js): reproduced, or not (flaky, timing, data of the first run). */
  if(m.confirm&&m.confirm.fails&&m.confirm.fails.length){const c=m.confirm;req.push(['FAIL replay',esc(`${c.reproduced} of ${c.fails.length} reproduced in a fresh browser (${c.ran}/${c.of} actions, ${c.seconds} s)`)+c.fails.filter(f=>f.result!=='reproduced').map(f=>`<br><span class="mono">${esc(f.ref)}</span> ${esc(f.result)}${f.result==='not reached'?': the replay stopped before this check':(d=>d&&': '+d)(apart(f,f.came))}`).join('')+(c.stop?`<br><small class="muted">${esc(c.stop)}</small>`:'')]);}
  /* What the browser reported after the agent's actions (lib/ui-signals.js): failed calls and console errors. */
  /* The accepted run of the scenario replayed first, without the model (lib/ui-baseline.js). */
  if(m.baseline){const b=m.baseline;req.push(['Accepted run replay',esc(`${b.ran} of ${b.of} action(s), ${b.held} of ${b.checks.length} check(s) held (${b.seconds} s)`)+(b.allHeld?' — <b>nothing changed, the agent did not run</b>':'')+b.checks.filter(x=>x.result==='changed').map(x=>`<br><span class="mono">${esc(x.ref)}</span> changed: ${apart(x,x.still)}`).join('')+(b.stop?`<br><small class="muted">${esc(b.stop)}</small>`:'')]);}
  /* Visual check of the accepted scenario (lib/ui-visual.js): baseline, now and the difference, no model. */
  if(m.baseline&&m.baseline.visual&&m.baseline.visualKey){const v=m.baseline.visual,k=m.baseline.visualKey,img=(kind,n)=>`<a href="/api/ui-visual/${k}/${kind}/${n}?run=${encodeURIComponent(m.id)}" target="_blank" rel="noopener"><img class="vis-img" alt="${kind}" loading="lazy" src="/api/ui-visual/${k}/${kind}/${n}?run=${encodeURIComponent(m.id)}"></a>`;
    const bad=(v.points||[]).filter(p=>p.status!=='same'&&p.status!=='baseline');
    req.push(['Visual check',v.created?esc(`Baseline made: ${v.points.length} checkpoint(s)`):!bad.length?esc(`All ${v.points.length} checkpoint(s) look the same`):esc(`${bad.length} of ${v.points.length} checkpoint(s) look different`)+(v.accepted?' — <b>new look accepted</b>':` <button class="btn sm" data-vis-accept="${esc(k)}" data-run="${esc(m.id)}">Accept new look</button>`)
      +bad.map(p=>`<div class="vis-row"><div><span class="mono">${esc(p.path)}</span> ${esc(p.status)}${p.ratio?' · '+(p.ratio*100).toFixed(2)+' %':''}${p.size?' · '+esc(p.size):''}</div>${p.status==='changed'?`<div class="vis-imgs"><figure>${img('base',p.n)}<figcaption>baseline</figcaption></figure><figure>${img('now',p.n)}<figcaption>now</figcaption></figure><figure>${img('diff',p.n)}<figcaption>difference</figcaption></figure></div>`:''}</div>`).join('')]);}
  /* Accessibility of the visited pages (lib/ui-a11y.js): deterministic, outside the model and the report status. */
  if(m.a11y&&(m.a11y.pages||[]).length){const a=m.a11y;req.push(['Accessibility',esc(`${a.pages.filter(p=>!p.error).length} page(s), ${a.engine}: `)+(a.issues.length?esc(`${a.issues.length} issue(s)`):'no issues')+a.issues.slice(0,12).map(i=>`<br><span class="mono">${esc(i.impact)}</span> WCAG ${esc(i.wcag)} — ${esc(i.detail)} <small class="muted">${esc(i.pages.join(', '))}</small>`).join('')+(a.issues.length>12?`<br><small class="muted">and ${a.issues.length-12} more</small>`:'')+(a.stop?`<br><small class="muted">${esc(a.stop)}</small>`:'')]);}
  /* The run worked at another time (lib/clock.js). */
  if(m.at)req.push(['Date and time',esc(m.time?m.time.replace('T',' ').replace('Z',' UTC')+(m.time.startsWith(m.at.slice(0,10))?'':` (${m.at})`):m.at)]);
  /* What the application logged while the run worked on it (lib/inside.js). */
  if(m.appLog&&m.appLog.length)req.push(['Application log',`${m.appLog.length===1?'One error':m.appLog.length+' different errors'} during this run`+m.appLog.map(e=>`<details><summary><span class="mono">${esc(e.title)}</span>${e.times>1?` <small class="muted" style="white-space:nowrap">· ${e.times} times</small>`:''}</summary><pre class="mono">${esc(e.text)}</pre></details>`).join('')]);
  if(m.signals&&m.signals.length)req.push(['Browser signals',m.signals.slice(0,12).map(x=>`<span class="mono">${esc(x.line)}</span>${x.after?` <small class="muted">after ${esc(String(x.after).slice(0,60))}</small>`:''}`).join('<br>')+(m.signals.length>12?`<br><small class="muted">and ${m.signals.length-12} more</small>`:'')]);
  $(panel).innerHTML=`
    <div class="detail-head">
      <div class="dh-main">
        <div class="eyebrow"><b>${esc(m.label)}</b><span>·</span><span class="mono">${esc(m.id)}</span></div>
        <h3 id="title"></h3>
        <div class="metarow" id="meta"></div>
      </div>
      <div class="dh-actions"><span id="actions"></span><button class="btn icon" id="closeRun" title="Close" aria-label="Close run">${ico('x')}</button></div>
    </div>
    <div class="body">
      ${req.length?`<div class="section"><div class="sec-head"><h4>Request</h4></div><dl class="reqkv">${req.map(([k,v])=>`<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></div>`:''}
      ${m.agent==='uitest'?`<div class="section rp-sec" id="replay" hidden></div>`:''}
      <div class="section"><div class="sec-head"><h4>Activity log</h4><span class="sec-meta" id="evCount"></span></div><div class="feed" id="feed"></div></div>
      <div class="section" id="result"></div>
    </div>`;
  $('#closeRun').onclick=()=>{if(es){es.close();es=null}current=null;refreshAll()};
  if(m.agent==='uitest')replayLoad(m.id);
  const feed=$('#feed'); let n=0, live=false;
  const add=ev=>{
    if(ev.type==='end')return reload(id);
    const w=feed.querySelector('.wait'); if(w)w.remove();
    const [kind,tag]=KIND[ev.type]||['st',String(ev.type||'').toUpperCase()];
    const el=document.createElement('div');
    el.className='ln '+kind+(ev.who==='sub'?' sub':'');
    /* An endpoint line is the test's evidence, so the tool name is set apart from its argument. */
    const inner=ev.type==='endpoint'
      ? (()=>{const [nm,...rest]=String(ev.text).split(' · ');
              return `<b>${esc(nm)}</b>${rest.length?' · '+esc(rest.join(' · ')):''}`})()
      : esc(ev.type==='text'?enL(ev.text).slice(0,300):ev.text);
    el.innerHTML=`<span class="k">${tag}</span><span class="tx">${inner}</span>`;
    if(ev.type==='endpoint'){el.dataset.ep=String(ev.text).split(' · ')[0];paintEp(el);epMethods()}
    feed.appendChild(el);if(live)feed.scrollTop=feed.scrollHeight;
    const c=$('#evCount'); if(c)c.textContent=`${++n} event${n===1?'':'s'}`;
  };
  d.events.forEach(ev=>ev.type!=='end'&&add(ev));
  live=true;feed.scrollTop=feed.scrollHeight;
  if(!feed.children.length)feed.innerHTML='<div class="ln wait"><span class="k">…</span><span class="tx">Waiting for the first event…</span></div>';
  paint(m);
  if(m.status==='running'){
    es=new EventSource('/api/runs/'+id+'/events');let skip=d.events.length;
    es.onmessage=e=>{if(skip>0){skip--;return}add(JSON.parse(e.data))};
    es.onerror=()=>{es&&es.close()};
  }
  refreshAll();renderFlowSteps();
}
async function reload(id){const d=await api('/api/runs/'+id);current=d.meta;current.view=d.view;current.chat=d.chat;current.batteries=d.batteries;current.quality=d.quality;current.eps=d.events.filter(e=>e.type==='endpoint').length;paint(d.meta);refreshAll();if(es){es.close();es=null}}

/* Prompt boxes start as one line and grow with the text (CSS field-sizing where supported, this elsewhere). */
if(!(window.CSS&&CSS.supports('field-sizing','content')))document.querySelectorAll('.composer textarea').forEach(t=>{
  const fit=()=>{t.style.height='auto';if(!t.scrollHeight)return;t.style.height=Math.min(t.scrollHeight,Math.round(innerHeight*.5))+'px'};
  t.addEventListener('input',fit);fit();
});


/* UI Tests: odtworzenie przebiegu krok po kroku (zrzut po każdej akcji agenta). W trakcie przebiegu podgląd na żywo:
   co 2 s nowe kroki, widok podąża za ostatnim, dopóki użytkownik sam nie wybierze kroku. */
const RP={id:null,steps:[],i:0,follow:true,t:null};
async function replayLoad(id){
  if(RP.id!==id){RP.id=id;RP.steps=[];RP.i=0;RP.follow=true}
  clearTimeout(RP.t);
  const box=document.getElementById('replay');if(!box)return;
  let r;try{r=await api('/api/runs/'+id+'/replay')}catch(_){return}
  if(RP.id!==id||!document.getElementById('replay'))return;
  RP.steps=r.steps||[];RP.fails=r.fails||[];RP.kept=r.kept||'fails';
  if(RP.follow||RP.i>=RP.steps.length)RP.i=Math.max(0,RP.steps.length-1);
  replayRender(r.running);
  if(r.running)RP.t=setTimeout(()=>replayLoad(id),2000);
}
function replayRender(running){
  const box=document.getElementById('replay');if(!box)return;
  const st=RP.steps;
  /* Failure screenshots the agent saved for the tester (fail-<n>.jpeg): the model never saw them, so they cost no tokens. */
  const fails=(RP.fails||[]).length?`<div class="sec-head"><h4>Failure screenshots</h4><span class="sec-meta">${RP.fails.length}</span></div>
    <div class="rp-fails">${RP.fails.map(f=>`<figure><a href="/api/runs/${esc(RP.id)}/replay/${esc(f.file)}" target="_blank" rel="noopener"><img src="/api/runs/${esc(RP.id)}/replay/${esc(f.file)}" alt="${esc(f.line||f.file)}" loading="lazy"></a><figcaption>${f.line?esc(f.line):'<span class="muted">Not named in the report.</span>'}</figcaption></figure>`).join('')}</div>`:'';
  if(!st.length){box.hidden=!running&&!fails;box.innerHTML=running?'<div class="sec-head"><h4>Live view</h4></div><div class="rp-meta">Waiting for the first browser action…</div>':fails;return}
  box.hidden=false;
  /* After the run only the pictures around a failure are kept (lib/ui-replay.js): a run without any is a list of steps. */
  if(!running&&RP.kept!=='all'&&!st.some(x=>x.shot)){
    box.innerHTML=fails+`<div class="sec-head"><h4>Steps</h4><span class="sec-meta">${st.length}</span></div><p class="rp-meta">No step pictures kept: they are kept only around a failure.</p>
      <ol class="rp-list">${st.map(x=>`<li class="${x.error?'bad':''}">${esc(x.what)}${x.error?' — <b>failed</b>':''} <span class="rp-meta">${esc(x.url||'')} · ${x.at}s</span></li>`).join('')}</ol>`;
    return;
  }
  const s=st[RP.i]||st[0];
  const img=(x,cls)=>x.shot?`<img class="${cls}" src="/api/runs/${esc(RP.id)}/replay/${esc(x.shot)}" alt="${esc('Step '+x.n+': '+x.what)}">`:`<div class="${cls} rp-noshot">${running||RP.kept==='all'||cls==='rp-mini'?'no screenshot':'picture not kept: only the ones around a failure are'}</div>`;
  box.innerHTML=fails+`<div class="sec-head"><h4>${running?'<span class="rp-live"></span>Live view':'Replay'}</h4><span class="sec-meta">step ${s.n} of ${st.length}${running?' · following':''}</span></div>
    <div class="rp-stage">${img(s,'rp-main')}</div>
    <div class="rp-cap${s.error?' bad':''}"><b>${s.n}.</b> ${esc(s.what)}${s.error?' — <b>failed</b>':''}<span class="rp-meta"> ${esc(s.url||'')} · ${s.at}s</span></div>
    <div class="rp-ctl"><button class="btn sm ghost" id="rpPrev" ${RP.i?'':'disabled'}>‹ Previous</button><button class="btn sm ghost" id="rpNext" ${RP.i<st.length-1?'':'disabled'}>Next ›</button></div>
    <div class="rp-strip">${st.map((x,i)=>`<button class="rp-th${i===RP.i?' on':''}${x.error?' bad':''}" data-i="${i}" title="${esc(x.n+'. '+x.what)}">${img(x,'rp-mini')}<span>${x.n}</span></button>`).join('')}</div>`;
  const go=(i)=>{RP.i=Math.max(0,Math.min(st.length-1,i));RP.follow=RP.i===st.length-1;replayRender(running)};
  box.querySelector('#rpPrev').onclick=()=>go(RP.i-1);
  box.querySelector('#rpNext').onclick=()=>go(RP.i+1);
  box.querySelectorAll('.rp-th').forEach(b=>{b.onclick=()=>go(Number(b.dataset.i))});
  const on=box.querySelector('.rp-th.on');if(on)on.scrollIntoView({block:'nearest',inline:'center'});
}
/* Visual check: the tester accepts the new look of a run (lib/ui-visual.js); its images become the baseline. */
document.addEventListener('click',async e=>{
  const b=e.target.closest('button[data-vis-accept]');if(!b)return;
  b.disabled=true;
  try{const r=await post(`/api/ui-visual/${b.dataset.visAccept}/accept`,{run:b.dataset.run});b.replaceWith(Object.assign(document.createElement('b'),{textContent:`new look accepted (${r.accepted} image(s))`}))}
  catch(err){b.disabled=false;alert(err.message)}
});
