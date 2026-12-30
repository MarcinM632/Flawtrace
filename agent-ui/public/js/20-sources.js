// QA Agents UI: sources. Jira, Confluence, repositories, the knowledge base and the API of the test environment.
const SRC={data:null,specs:[],repos:[],checked:false};
const MASK='********';
const SRC_STEPS=['Test environment API','Jira','Confluence','Code repositories','Knowledge base','Check'];
const SRC_TICK='<svg width="12" height="12"><use href="#i-check"/></svg>';
const srcStepsDone=s=>[s.api,s.jira,s.confluence,s.repos>0,s.knowledge>0&&s.rulesFilled,SRC.checked];

/* Status of the required step, read once on load; the first-run banner and start page depend on it. */
const srcStatus=api('/api/sources').then(d=>{if(!SRC.data)SRC.data=d;return d.status}).catch(()=>null);
const SETUP_HIDE='setup.banner.hidden';
function updateSetupBanner(){
  const b=$('#setupBanner');if(!b)return;
  const s=SRC.data&&SRC.data.status;
  let hidden=false;try{hidden=sessionStorage.getItem(SETUP_HIDE)==='1'}catch(_){}
  const onSources=!$('#view-sources').hidden;
  const onQuick=$('#view-quicktest')&&!$('#view-quicktest').hidden;
  const onStart=$('#view-start')&&!$('#view-start').hidden;
  b.hidden=!s||s.api||hidden||onSources||onQuick||onStart||(typeof GS!=='undefined'&&GS.st&&GS.st.ready);
}
// Dopóki konfiguracja nie jest skończona, nowy użytkownik zaczyna od strony Get started (5 minut, krok po kroku).
function srcFirstRun(){const n=NAV_N;fetch('/api/getstarted').then(r=>r.json()).then(g=>{if(g&&g.steps&&!g.ready&&!(location.hash||'').slice(1)&&NAV_N===n)showTab('start')}).catch(()=>{})}
// 01-core.js ładuje się przed tym plikiem i nie widzi jeszcze srcFirstRun — wywołanie startowe jest tutaj.
if(!(location.hash||'').slice(1))srcFirstRun();
srcStatus.then(updateSetupBanner);
$('#setupBannerX').onclick=()=>{try{sessionStorage.setItem(SETUP_HIDE,'1')}catch(_){}updateSetupBanner()};

/* Knowledge base status in Sources: at top level, because saving any source refreshes it too (srcSave). */
function kbBadge(st){return st==='ready'?'ok':st==='running'||st==='queued'?'warn':st==='error'?'bad':'muted';}
function renderKb(d){
  const box=$('#srcKbServices'); if(!box) return;
  const svc=(d&&d.services)||[];
  if(!svc.length){box.innerHTML='<div class="muted-note">No sources connected yet.</div>';return;}
  box.innerHTML=svc.map(s=>{
    const c=Object.entries(s.counts||{}).filter(([,v])=>v).map(([k,v])=>`${k} ${v}`).join(', ');
    const label={ready:'ready',running:'building…',queued:'queued',error:'error','not-built':'not built yet'}[s.status]||s.status;
    return `<div class="chk ${kbBadge(s.status)}"><b>${esc(s.source)}</b> — ${esc(label)}${s.error?': '+esc(s.error):''}${c?`<div class="muted-note">${esc(c)}</div>`:''}</div>`;
  }).join('');
  if(svc.some(s=>s.status==='running'||s.status==='queued')){clearTimeout(KB_T);KB_T=setTimeout(loadKb,2500);}
}
let KB_T=0;
function loadKb(){api('/api/knowledge/base').then(renderKb).catch(()=>{});}

async function loadSources(){
  try{SRC.data=await api('/api/sources')}catch(e){$('#srcSt').innerHTML=`<div class="chk bad">${esc(e.message)}</div>`;return}
  const d=SRC.data;
  $('#srcBase').value=d.api.baseUrl||'';
  $('#srcAuthH').value=d.api.authHeader||'Authorization';
  $('#srcAuthV').value=d.api.authValue||'';
  $('#srcRO').checked=!!d.api.readOnly;
  $('#srcDbUrl').value=d.database.url||'';$('#srcDbPass').value=d.database.password||'';$('#srcLog').value=d.logs.target||'';
  if(d.database.url||d.logs.target)$('#srcInside').open=true;
  $('#srcClockSet').value=d.clock.set;$('#srcClockReset').value=d.clock.reset;$('#srcClockRead').value=d.clock.read;
  if(d.clock.set)$('#srcClock').open=true;
  document.querySelectorAll('#srcInside [data-local-only]').forEach(x=>{x.hidden=!!d.cloud});
  $('#srcJiraUrl').value=d.jira.url||'';$('#srcJiraProj').value=d.jira.projects||'';
  $('#srcJiraEmail').value=d.jira.email||'';$('#srcJiraToken').value=d.jira.token||'';
  $('#srcConfUrl').value=d.confluence.url||'';$('#srcConfSpaces').value=d.confluence.spaces||'';$('#srcConfPubSpace').value=d.confluence.publishSpace||'';$('#srcConfPubParent').value=d.confluence.publishParent||'';
  $('#srcConfEmail').value=d.confluence.email||'';$('#srcConfToken').value=d.confluence.token||'';
  $('#srcKbDir').value=d.knowledgeDir||'';$('#srcKbDir').placeholder=d.knowledgeDefault||'knowledge';
  SRC.specs=(d.api.specs||[]).map(s=>({...s}));
  SRC.repos=(d.repos||[]).map(r=>({...r}));
  const g=d.git||{};$('#srcGitProv').value=g.provider||'';$('#srcGitUrl').value=g.url||'';$('#srcGitToken').value=g.token||'';srcGitShow();
  renderSources();
  api('/api/sources/knowledge').then(k=>{
    $('#srcKbMeta').textContent=k.files.length+' documents';
    $('#srcKbFiles').innerHTML=k.files.length?k.files.map(f=>`<span>${esc(f.path)}</span>`).join(''):'<div class="muted-note">The folder is empty. Add Markdown or text files that describe how the team tests.</div>';
  }).catch(()=>{});

loadKb();
}

function renderSources(){
  const s=SRC.data.status;
  const done=srcStepsDone(s);
  $('#srcSt').innerHTML=SRC_STEPS.map((t,i)=>`<li class="${done[i]?'done':''}" data-go="${i+1}"><span class="step-n${done[i]?' done':''}">${done[i]?SRC_TICK:i+1}</span><span>${t}</span></li>`).join('');
  document.querySelectorAll('#view-sources .step-h .step-n').forEach(el=>{const i=+el.dataset.step-1;el.classList.toggle('done',!!done[i]);el.innerHTML=done[i]?SRC_TICK:String(i+1)});
  const n=done.filter(Boolean).length;
  $('#srcProgress').textContent=n+' of 6 done';
  const c=$('#srcCount');if(c){c.textContent=n+'/6';c.hidden=false}
  updateSetupBanner();
  $('#srcApiMeta').textContent=s.endpoints?s.endpoints+' endpoints':'';
  $('#srcRepoMeta').textContent=s.reposTotal?s.repos+' of '+s.reposTotal+' ready':'';
  const files=SRC.data.specFiles||[];
  $('#srcSpecs').innerHTML=(SRC.specs.length?SRC.specs.map((x,i)=>`<div class="src-row" data-i="${i}"><input data-k="name" value="${esc(x.name||'')}" placeholder="Name" aria-label="Name"><input data-k="url" value="${esc(x.url||'')}" placeholder="https://test.example.com/v3/api-docs" aria-label="Address of the OpenAPI or Swagger JSON"><button type="button" class="btn icon" data-del title="Remove"><svg width="13" height="13"><use href="#i-x"/></svg></button></div>`).join('')
    :files.length?'':'<div class="muted-note">No specification yet. Add the address of an OpenAPI or Swagger document (JSON or YAML), or of a Swagger UI page.</div>')
    +files.map(f=>`<div class="src-file"><span class="src-file-n">${esc(f.title||f.name)}</span><span class="src-file-k">${f.observed?'seen by a Quick test':'uploaded file'} · ${srcOps(f)}${f.left?`; ${f.left} more left out: described above, or not under the address of the test environment`:''}</span><button type="button" class="btn sm" data-spec-rm="${esc(f.name)}" aria-label="Remove ${esc(f.title||f.name)}">Remove</button></div>`).join('');
  $('#srcRepos').innerHTML=SRC.repos.length?SRC.repos.map((x,i)=>`<div class="src-row repo" data-i="${i}"><input data-k="name" value="${esc(x.name||'')}" placeholder="Name" aria-label="Name"><input data-k="url" value="${esc(x.url||'')}" placeholder="https://git.example.com/team/service.git or a local folder" aria-label="Clone address or local folder"><input data-k="branch" value="${esc(x.branch||'')}" placeholder="Branch" aria-label="Branch"><button type="button" class="btn icon" data-del title="Remove"><svg width="13" height="13"><use href="#i-x"/></svg></button></div>`).join('')
    :'<div class="muted-note">No repository yet.</div>';
}

function srcRowsInput(box,list){
  box.addEventListener('input',e=>{const r=e.target.closest('[data-i]');if(r&&e.target.dataset.k)list()[+r.dataset.i][e.target.dataset.k]=e.target.value});
  box.addEventListener('click',e=>{const b=e.target.closest('[data-del]');if(!b)return;list().splice(+b.closest('[data-i]').dataset.i,1);renderSources()});
}
srcRowsInput($('#srcSpecs'),()=>SRC.specs);
srcRowsInput($('#srcRepos'),()=>SRC.repos);
$('#srcSpecAdd').onclick=()=>{SRC.specs.push({name:'',url:''});renderSources();const r=$('#srcSpecs').lastElementChild;if(r)r.querySelector('[data-k="url"]').focus()};
$('#srcRepoAdd').onclick=()=>{SRC.repos.push({name:'',url:'',branch:''});renderSources();const r=$('#srcRepos').lastElementChild;if(r)r.querySelector('[data-k="url"]').focus()};

/* The Git account: one token for the private repositories of GitHub or GitLab, and a list to add them from. */
function srcGitShow(){const on=!!$('#srcGitProv').value;$('#srcGitUrl').closest('.field').hidden=!on;$('#srcGitToken').closest('.field').hidden=!on;$('#srcGitList').hidden=!on;if(!on){$('#srcGitRepos').hidden=true;$('#srcGitErr').textContent=''}}
$('#srcGitProv').onchange=srcGitShow;
const SRC_GIT={list:[],q:''};
function srcGitRender(){
  const box=$('#srcGitRepos'),have=new Set(SRC.repos.map(r=>r.url));
  const q=SRC_GIT.q.toLowerCase(),list=SRC_GIT.list.filter(r=>!q||r.name.toLowerCase().includes(q));
  const rows=list.slice(0,80).map(r=>`<li><span class="git-n">${esc(r.name)}</span>${r.private?'<span class="git-p">private</span>':''}<span class="git-d">${r.updated?esc(new Date(r.updated).toLocaleDateString()):''}</span>${have.has(r.url)?'<span class="git-added">Added</span>':`<button type="button" class="btn sm" data-gitadd="${esc(r.url)}">Add</button>`}</li>`).join('');
  box.innerHTML=`<div class="git-filter"><input id="srcGitQ" placeholder="Filter ${SRC_GIT.list.length} repositories" value="${esc(SRC_GIT.q)}" autocomplete="off"></div><ul class="git-list">${rows||'<li class="muted-note">No repository matches.</li>'}</ul>${list.length>80?`<div class="muted-note">${list.length-80} more: filter by name.</div>`:''}`;
  box.hidden=false;
  const f=$('#srcGitQ');f.oninput=()=>{SRC_GIT.q=f.value;const at=f.selectionStart;srcGitRender();const g=$('#srcGitQ');g.focus();g.setSelectionRange(at,at)};
}
$('#srcGitRepos').addEventListener('click',e=>{
  const b=e.target.closest('[data-gitadd]');if(!b)return;
  const r=SRC_GIT.list.find(x=>x.url===b.dataset.gitadd);if(!r)return;
  SRC.repos.push({name:r.name.split('/').pop(),url:r.url,branch:''});renderSources();srcGitRender();
  $('#srcRepoErr').textContent='';toast('Added '+r.name+'. Save and sync to fetch it.');
});
$('#srcGitList').onclick=async()=>{
  const b=$('#srcGitList'),err=$('#srcGitErr');err.textContent='';b.disabled=true;
  try{await srcSave();const r=await api('/api/sources/git/repos');SRC_GIT.list=r.repos||[];srcGitRender()}
  catch(e){err.textContent=e.message}
  finally{b.disabled=false}
};

function srcForm(){
  return {
    jira:{url:$('#srcJiraUrl').value,email:$('#srcJiraEmail').value,token:$('#srcJiraToken').value,projects:$('#srcJiraProj').value},
    confluence:{url:$('#srcConfUrl').value,email:$('#srcConfEmail').value,token:$('#srcConfToken').value,spaces:$('#srcConfSpaces').value,publishSpace:$('#srcConfPubSpace').value,publishParent:$('#srcConfPubParent').value},
    api:{baseUrl:$('#srcBase').value,authHeader:$('#srcAuthH').value||'Authorization',authValue:$('#srcAuthV').value,readOnly:$('#srcRO').checked,specs:SRC.specs},
    database:{url:$('#srcDbUrl').value,password:$('#srcDbPass').value},logs:{target:$('#srcLog').value},
    clock:{set:$('#srcClockSet').value,reset:$('#srcClockReset').value,read:$('#srcClockRead').value},
    repos:SRC.repos,
    git:{provider:$('#srcGitProv').value,url:$('#srcGitUrl').value,token:$('#srcGitToken').value},
    knowledgeDir:$('#srcKbDir').value,
  };
}
async function srcSave(){SRC.data=await post('/api/sources',srcForm());SRC.specs=SRC.data.api.specs.map(s=>({...s}));SRC.repos=SRC.data.repos.map(r=>({...r}));renderSources();setTimeout(loadKb,400);return SRC.data}
const _kbRebuild=$('#srcKbRebuild');if(_kbRebuild)_kbRebuild.onclick=async()=>{_kbRebuild.disabled=true;try{renderKb(await post('/api/knowledge/init',{}))}catch(e){}finally{_kbRebuild.disabled=false;setTimeout(loadKb,800)}};
/* What an imported specification gives: its endpoints, or why there are none. */
const srcOps=r=>r.webhooks?`only ${r.webhooks} webhook${r.webhooks===1?'':'s'}: the application sends them itself, so there is nothing to call`:`${r.operations} endpoint${r.operations===1?'':'s'}`;
const srcResult=rows=>'<div class="src-res">'+rows.map(r=>`<div class="chk ${r.ok?'ok':'bad'}"><b>${esc(r.label||r.name)}</b>: ${esc((r.ok?(r.operations!=null?srcOps(r):r.message||'ready'):r.message)+(r.note?'. '+r.note:''))}</div>`).join('')+'</div>';
const srcBusy=(btn,on,text)=>{btn.disabled=on;if(text)btn.textContent=text};

$('#srcApiSave').onclick=async()=>{
  const b=$('#srcApiSave');$('#srcApiErr').textContent='';srcBusy(b,true,'Importing…');
  try{
    await srcSave();
    const t=await api('/api/tools/rescan',{method:'POST'});
    const h=t.history[0]||{fetched:[]};
    $('#srcApiOut').innerHTML=(h.fetched||[]).length?srcResult(h.fetched):'';
    toast(t.total+' endpoints imported');
    await loadSources();refreshAvailability();
  }catch(e){$('#srcApiErr').textContent=e.message}
  srcBusy(b,false,'Save and import endpoints');
};
/* The database and the log of the application (lib/inside.js): saved and tried at once. */
const SRC_INSIDE={database:'Database',logs:'Application log'};
$('#srcInsideSave').onclick=async()=>{
  const b=$('#srcInsideSave');$('#srcInsideErr').textContent='';$('#srcInsideOut').innerHTML='';srcBusy(b,true,'Checking…');
  try{
    const d=await srcSave();
    $('#srcDbUrl').value=d.database.url;$('#srcDbPass').value=d.database.password; // a password typed in the address moved to its field
    const r=await post('/api/sources/inside',{}),rows=Object.entries(r).map(([k,v])=>({label:SRC_INSIDE[k]||k,...v}));
    $('#srcInsideOut').innerHTML=rows.length?srcResult(rows):'<div class="src-res"><div class="muted-note">Saved. Nothing is connected.</div></div>';
  }catch(e){$('#srcInsideErr').textContent=e.message}
  srcBusy(b,false,'Save and check');
};
/* The time of the application (lib/clock.js): saved, moved by a day and set back. */
$('#srcClockSave').onclick=async()=>{
  const b=$('#srcClockSave');$('#srcClockErr').textContent='';$('#srcClockOut').innerHTML='';srcBusy(b,true,'Checking…');
  try{
    await srcSave();
    const r=(await post('/api/sources/clock',{})).result;
    $('#srcClockOut').innerHTML=r?srcResult([{label:'Time of the application',...r}]):'<div class="src-res"><div class="muted-note">Saved. The time cannot be moved.</div></div>';
  }catch(e){$('#srcClockErr').textContent=e.message}
  srcBusy(b,false,'Save and check');
};
$('#srcSpecs').addEventListener('click',async e=>{
  const b=e.target.closest('[data-spec-rm]');if(!b)return;
  if(!confirm('Remove this specification? The agents will no longer see its endpoints.'))return;
  try{await api('/api/sources/specs/'+encodeURIComponent(b.dataset.specRm),{method:'DELETE'});SRC.data=await api('/api/sources');renderSources();refreshAvailability()}catch(err){$('#srcApiErr').textContent=err.message}
});
$('#srcSpecFile').onclick=()=>$('#srcSpecInput').click();
$('#srcSpecInput').onchange=async e=>{
  const f=e.target.files[0];e.target.value='';if(!f)return;
  try{const r=await post('/api/sources/specs/upload',{name:f.name,text:await f.text()});toast(r.webhooks?`${f.name}: ${srcOps(r)}`:`${srcOps(r)} imported from ${f.name}`);await loadSources();refreshAvailability()}
  catch(err){$('#srcApiErr').textContent=err.message}
};
for(const [id,label] of [['#srcJiraSave','Jira'],['#srcConfSave','Confluence'],['#srcKbSave','Knowledge base']]){
  $(id).onclick=async()=>{
    try{
      await srcSave();toast(label+' saved');if(id==='#srcKbSave')loadSources();
      // Saving Jira starts loading every Jira page of the app and checks the connection, so the result is visible at once.
      if(id==='#srcJiraSave'&&SRC.data.status.jira){srcJiraCheck();srcJiraLoad(true)}
    }catch(e){toast(e.message,'bad')}
  };
}

/* Step 2: check what the app reads from Jira and compare it with what each page has loaded. */
const jWhen=t=>t?new Date(t).toLocaleString():'';
const jLink=x=>x&&x.link?` <a href="${esc(x.link)}" target="_blank" rel="noopener">Open in Jira</a>`:'';
const jJql=x=>x&&x.jql?`<code class="src-jql">${esc(x.jql)}</code>`:'';
const jErr=x=>`<span class="src-bad">${esc(x.error)}</span>`;
const jSample=x=>x&&x.sample&&x.sample.length?'<ul class="src-sample">'+x.sample.map(i=>`<li><b>${esc(i.key)}</b> ${esc(i.summary)} <span>${esc(i.status)}</span></li>`).join('')+'</ul>':'';
const jState=s=>s.busy?'loading now':s.ok===false?jErr({error:s.error||'failed'}):s.fetchedAt?'loaded '+jWhen(s.fetchedAt):'not loaded yet';
const jSame=(jira,app,s)=>jira==null||!s||!s.fetchedAt||s.busy?'':jira===app?' <span class="src-eq">matches</span>':` <span class="src-eq off">differs by ${Math.abs(jira-app)}</span>`;
const jRow=(what,jira,app)=>`<tr><th>${what}</th><td>${jira}</td><td>${app}</td></tr>`;

function renderJiraCheck(){
  const j=SRC.jiraLast,a=SRC.jiraApp;if(!a)return;
  const rows=[];
  if(j){
    if(j.account.error){$('#srcJiraOut').innerHTML=`<div class="src-res"><div class="chk bad"><b>Jira</b>: ${esc(j.account.error)}</div></div>`;return}
    rows.push(jRow('Account',`Signed in as <b>${esc(j.account.name||'')}</b>${j.account.email?' ('+esc(j.account.email)+')':''}`,'Workspace shows the tasks of this account'));
    rows.push(j.mine.error?jRow('My open tasks',jErr(j.mine),''):jRow('My open tasks',`<b>${j.mine.count}</b>${jLink(j.mine)}${jJql(j.mine)}${jSample(j.mine)}`,`Workspace: <b>${a.workspace.count}</b>, ${jState(a.workspace)}${jSame(Math.min(j.mine.count,500),a.workspace.count,a.workspace)}`));
    if(!j.keys.length)rows.push(jRow('Projects','<span class="src-bad">No project keys. Releases, the bug registry and the defect charts stay empty until you add them in Projects above.</span>',''));
    let bugsJira=0,bugsKnown=true;
    for(const p of j.projects||[]){
      if(p.error){rows.push(jRow(esc(p.key),jErr(p),''));bugsKnown=false;continue}
      bugsJira+=p.bugs.count;
      const rel=(a.releases||[]).find(r=>r.jiraKey===p.key);
      rows.push(`<tr class="src-jp"><th colspan="3">${esc(p.key)} · ${esc(p.name)}${p.product?' <span>feeds product '+esc(p.product)+'</span>':' <span>not linked to a product, only the first three projects are</span>'}</th></tr>`);
      rows.push(jRow('Open tasks',`<b>${p.open.count}</b>${jLink(p.open)}`,''));
      rows.push(jRow('Bugs',`<b>${p.bugs.count}</b>${jLink(p.bugs)}`,''));
      if(!p.releases.length)rows.push(jRow('Releases','No unreleased versions in this project.',rel?jState(rel):''));
      for(const v of p.releases){
        const av=rel&&rel.versions.find(x=>x.name===v.name);
        rows.push(jRow('Release '+esc(v.name)+(v.releaseDate?' <span class="src-sub">'+esc(v.releaseDate)+'</span>':''),`<b>${v.count}</b> issues${jLink(v)}`,
          !rel?'':av?`Releases: <b>${av.count}</b>${rel.current===v.name?' (current)':''}${jSame(v.count,av.count,rel)}`:rel.busy?'loading now':!v.count?'Not listed, the version has no issues yet':rel.fetchedAt?'<span class="src-bad">Not loaded yet. Click Load into the app now.</span>':jState(rel)));
      }
      if(p.moreReleases)rows.push(jRow('',`${p.moreReleases} more unreleased versions are not listed here.`,''));
    }
    if((j.projects||[]).length){
      rows.push(jRow('Bugs in all projects',`<b>${bugsJira}</b>${bugsKnown?'':' <span class="src-sub">projects with an error are not counted</span>'}`,`Bug registry: <b>${a.bugs.count}</b> from Jira, ${jState(a.bugs)}<br>Defect charts: <b>${a.defects.count}</b>, ${jState(a.defects)}${bugsKnown?jSame(bugsJira,a.defects.count,a.defects):''}`));
    }
    if(j.person){
      const x=j.person;
      if(x.error)rows.push(jRow('Person',jErr(x),''));
      else if(!x.users.length)rows.push(jRow('Person',`<span class="src-bad">Nobody in Jira matches "${esc(x.query)}".</span>`,''));
      else rows.push(jRow('Tasks of '+esc(x.user.name),`<b>${x.tasks.count}</b> open${jLink(x.tasks)}${jJql(x.tasks)}${jSample(x.tasks)}${x.users.length>1?'<div class="src-sub">Also matches: '+x.users.slice(1).map(u=>esc(u.name)).join(', ')+'. Type a fuller name or the email to pick another person.</div>':''}`,''));
    }
    if(j.ticket)rows.push(j.ticket.error?jRow('Ticket',jErr(j.ticket),''):jRow('Ticket '+esc(j.ticket.key),`<pre class="src-ticket">${esc(j.ticket.text)}</pre>`,'This is the text the agents receive'));
  }else{
    rows.push(jRow('Workspace','',`<b>${a.workspace.count}</b> tasks, ${jState(a.workspace)}`));
    for(const r of a.releases)rows.push(jRow('Releases '+esc(r.product),'',`${r.versions.map(v=>esc(v.name)+': '+v.count).join(', ')||'none'}, ${jState(r)}`));
    rows.push(jRow('Bug registry','',`<b>${a.bugs.count}</b> from Jira, ${jState(a.bugs)}`));
    rows.push(jRow('Defect charts','',`<b>${a.defects.count}</b>, ${jState(a.defects)}`));
  }
  $('#srcJiraOut').innerHTML=`<table class="src-jt"><thead><tr><th></th><th>In Jira</th><th>In the app</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

async function srcJiraCheck(){
  const b=$('#srcJiraCheck');$('#srcJiraErr').textContent='';srcBusy(b,true,'Checking…');
  try{const r=await post('/api/sources/jira/check',{person:$('#srcJiraPerson').value,key:$('#srcJiraKey').value});SRC.jiraLast=r.jira;SRC.jiraApp=r.app;renderJiraCheck()}
  catch(e){$('#srcJiraErr').textContent=e.message}
  srcBusy(b,false,'Check Jira data');
}
const jBusy=a=>a.workspace.busy||a.bugs.busy||a.defects.busy||a.releases.some(r=>r.busy);
async function srcJiraLoad(quiet){
  const b=$('#srcJiraLoad');$('#srcJiraErr').textContent='';srcBusy(b,true,'Loading…');
  try{
    SRC.jiraApp=await post('/api/sources/jira/load',{});renderJiraCheck();
    for(let i=0;i<100;i++){
      await new Promise(r=>setTimeout(r,3000));
      SRC.jiraApp=await api('/api/sources/jira/loaded');renderJiraCheck();
      if(!jBusy(SRC.jiraApp))break;
    }
    if(!quiet)toast('Jira data loaded into the app');
  }catch(e){$('#srcJiraErr').textContent=e.message}
  srcBusy(b,false,'Load into the app now');
}
$('#srcJiraCheck').onclick=()=>srcJiraCheck();
$('#srcJiraLoad').onclick=()=>srcJiraLoad(false);
$('#srcRepoSave').onclick=async()=>{
  const b=$('#srcRepoSave');$('#srcRepoErr').textContent='';srcBusy(b,true,'Syncing…');
  try{await srcSave();const r=await api('/api/sources/repos/sync',{method:'POST'});$('#srcRepoOut').innerHTML=srcResult(r.results);SRC.data=r.view;renderSources()}
  catch(e){$('#srcRepoErr').textContent=e.message}
  srcBusy(b,false,'Save and sync');
};
$('#srcTest').onclick=async()=>{
  const b=$('#srcTest');srcBusy(b,true,'Testing…');
  try{
    const r=await api('/api/sources/test',{method:'POST'});
    const names={jira:'Jira',confluence:'Confluence',api:'Test environment',...SRC_INSIDE};
    const rows=Object.entries(r).map(([k,v])=>({label:names[k]||k,ok:v.ok,message:v.message}));
    $('#srcTestOut').innerHTML=rows.length?srcResult(rows):'<div class="src-res"><div class="muted-note">Nothing to test yet. Start with step 1.</div></div>';
    SRC.checked=rows.length>0&&rows.every(x=>x.ok)&&!!(SRC.data&&SRC.data.status.api);
    renderSources();
  }catch(e){toast(e.message,'bad')}
  srcBusy(b,false,'Test connections');
};

/* Step 6: a read-only process on the first GET endpoint, ready to run in QA MCP. */
$('#srcTry').onclick=async()=>{
  let t;try{t=await api('/api/tools')}catch(e){return toast(e.message,'bad')}
  const eps=t.groups.flatMap(g=>g.endpoints).filter(e=>e.method==='GET');
  const e=eps.find(x=>!x.params.some(p=>p.required))||eps[0];
  if(!e)return toast('Import the endpoints in step 1 first.','bad');
  showTab('qamcp');
  const q=$('#qProcess');q.value=`Call ${e.method} ${e.path} and check that the answer is HTTP 200.`;q.focus();
};

/* Steps in the overview scroll to their panel. */
$('#srcSt').addEventListener('click',e=>{
  const li=e.target.closest('[data-go]');if(!li)return;
  const h=document.querySelector(`#view-sources .step-h .step-n[data-step="${li.dataset.go}"]`);
  if(h)h.closest('.panel').scrollIntoView({behavior:'smooth',block:'start'});
});

/* Full guide: GETTING_STARTED.md rendered with a small Markdown subset. */
function mdInline(s){
  return esc(s)
    .replace(/`([^`]+)`/g,'<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g,'<b>$1</b>')
    .replace(/(https?:\/\/[^\s<|)]+)/g,'<a href="$1" target="_blank" rel="noopener">$1</a>');
}
function mdRender(md){
  const out=[],lines=md.replace(/\r/g,'').split('\n');
  for(let i=0;i<lines.length;i++){
    const l=lines[i];
    if(/^```/.test(l)){const code=[];while(++i<lines.length&&!/^```/.test(lines[i]))code.push(lines[i]);out.push('<pre><code>'+esc(code.join('\n'))+'</code></pre>');continue}
    const h=l.match(/^(#{1,3})\s+(.*)$/);if(h){out.push(`<h${h[1].length}>${mdInline(h[2])}</h${h[1].length}>`);continue}
    if(/^\|/.test(l)){
      const rows=[];while(i<lines.length&&/^\|/.test(lines[i]))rows.push(lines[i++]);i--;
      const cells=r=>r.replace(/^\||\|$/g,'').split('|').map(c=>c.trim());
      const body=rows.slice(2).map(r=>'<tr>'+cells(r).map(c=>'<td>'+mdInline(c)+'</td>').join('')+'</tr>').join('');
      out.push('<table><thead><tr>'+cells(rows[0]).map(c=>'<th>'+mdInline(c)+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table>');continue;
    }
    if(/^(\d+\.|-)\s/.test(l)){
      const ol=/^\d/.test(l),items=[];
      while(i<lines.length&&/^(\d+\.|-)\s/.test(lines[i]))items.push(lines[i++].replace(/^(\d+\.|-)\s+/,''));i--;
      out.push(`<${ol?'ol':'ul'}>`+items.map(x=>'<li>'+mdInline(x)+'</li>').join('')+`</${ol?'ol':'ul'}>`);continue;
    }
    if(l.trim())out.push('<p>'+mdInline(l)+'</p>');
  }
  return out.join('');
}
$('#srcGuide').onclick=async()=>{
  try{const g=await api('/api/guide');$('#guideBody').innerHTML=mdRender(g.text);$('#guideModal').hidden=false;$('#guideBody').scrollTop=0}
  catch(e){toast(e.message,'bad')}
};
$('#guideClose').onclick=()=>{$('#guideModal').hidden=true};
$('#guideModal').addEventListener('mousedown',e=>{if(e.target.id==='guideModal')$('#guideModal').hidden=true});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#guideModal').hidden)$('#guideModal').hidden=true});
document.addEventListener('click',e=>{const a=e.target.closest('[data-tab-link]');if(a){e.preventDefault();showTab(a.dataset.tabLink)}});
