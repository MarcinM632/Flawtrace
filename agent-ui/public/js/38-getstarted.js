// Flawtrace: Get started. The whole setup on one page, in four steps a newcomer can finish in about five minutes:
// connect the AI, give the app's address (Quick test explores it), optionally add documents and connections, and let
// the onboarding write the knowledge files every agent reads. Then one click to the first test.
// Where each step stands comes from GET /api/getstarted, so the page can be left and resumed at any time.
const GS={st:null,det:null,open:null,src:'',msg:{},busy:{},teachAfter:false,timer:0,llm:null};
const GS_KEYS=[
  {id:'anthropic',name:'Anthropic',url:'https://console.anthropic.com/settings/keys',re:/^sk-ant-/},
  {id:'gemini',name:'Google',url:'https://aistudio.google.com/apikey',re:/^AIza[\w-]{20,}$/},
  {id:'openai',name:'OpenAI',url:'https://platform.openai.com/api-keys',re:/^sk-[\w-]{20,}$/},
];
const gsKeyOf=k=>GS_KEYS.find(x=>x.re.test(String(k||'').trim()))||null;
const GS_DOC_EXT=/\.(md|markdown|txt|csv|json|ya?ml|feature)$/i;

async function gsLoad(){
  try{GS.st=await api('/api/getstarted')}catch(e){$('#gsRoot').innerHTML=`<div class="chk bad">${esc(e.message)}</div>`;return}
  if(!GS.llm)try{GS.llm=await api('/api/llm')}catch(_){GS.llm=null}
  if(GS.llm&&GS.llm.testFailed&&!GS.msg.ai)GS.msg.ai={ok:false,text:gsAiHint(GS.llm.testFailed)};
  if(GS.open==null)GS.open=GS.st.next;
  gsPaint();gsNav();gsPoll();
  if(!GS.det&&!(GS.st.steps[0].done)&&!(GS.llm&&GS.llm.hosted)){GS.det={};try{GS.det=await api('/api/llm/detect')}catch(_){}gsPaint()}
}
function gsNav(){
  const b=$('#nb-start');if(!b||!GS.st)return;
  b.hidden=true;
}
function gsPoll(){
  clearTimeout(GS.timer);
  const s=GS.st;if(!s)return;
  const busy=s.steps.some(x=>x.running)||GS.teachAfter;
  if(!busy)return;
  GS.timer=setTimeout(async()=>{
    if($('#view-start').hidden){gsPoll();return}
    const before=s.steps.map(x=>x.done+''+x.running).join();
    try{GS.st=await api('/api/getstarted')}catch(_){gsPoll();return}
    const app=GS.st.steps[1];
    if(GS.teachAfter&&!app.running){GS.teachAfter=false;await gsTeach(true);return}
    // A step that has just finished opens the next one.
    const after=GS.st.steps.map(x=>x.done+''+x.running).join();
    if(before!==after&&GS.open!=='sources'){const n=GS.st.next;if(n!==GS.open&&GS.st.steps.find(x=>x.key===GS.open)?.done)GS.open=n}
    gsPaint();gsNav();gsPoll();
  },2500);
}

/* ---------- painting ---------- */
const GS_STEPS=[
  {key:'ai',t:'Connect AI',time:'1 min',lead:''},
  {key:'app',t:'Your app',time:'1 min',lead:'Flawtrace opens it in a browser and maps it. Read-only.'},
  {key:'sources',t:'Sources',time:'2 min',lead:'More context for the agents.'},
  {key:'teach',t:'Teach the agents',time:'2 min',lead:'Builds the product knowledge from steps 2 and 3.'},
];
const GS_OK='<svg width="12" height="12"><use href="#i-check"/></svg>';
// Typed values survive a repaint (an error, a finished exploration). Kept in this page only, never stored.
GS.form={};
function gsKeep(){document.querySelectorAll('#gsRoot input[id]:not([type=file]),#gsRoot textarea[id]').forEach(el=>{GS.form[el.id]=el.value})}
function gsRestore(){for(const [id,v] of Object.entries(GS.form)){const el=document.getElementById(id);if(el&&!el.value&&v)el.value=v}}
const gsForget=(...ids)=>ids.forEach(id=>{delete GS.form[id];const el=document.getElementById(id);if(el)el.value=''});
function gsPaint(){
  const s=GS.st,root=$('#gsRoot');if(!s||!root)return;
  gsKeep();
  const pct=Math.round(100*s.done/s.total);
  root.innerHTML=`
  <section class="panel gs-head">
    <div class="gs-head-t"><h2>${s.ready?'Setup complete':'Set up Flawtrace'}</h2>
      <p>${s.ready?'Pick a test below.':'4 steps, about 5 minutes.'}</p></div>
    <div class="gs-meter" role="progressbar" aria-valuemin="0" aria-valuemax="${s.total}" aria-valuenow="${s.done}" aria-label="Setup progress"><span style="width:${pct}%"></span></div>
  </section>
  <ol class="gs-steps">${GS_STEPS.map((d,i)=>gsStepHtml(d,i,s.steps[i])).join('')}
    <li class="gs-step gs-go ${s.ready?'open':''}" id="gs-test"><div class="gs-num">${s.ready?'<svg width="14" height="14"><use href="#i-check"/></svg>':'5'}</div>
      <div class="gs-body"><div class="gs-title"><h3>Start testing</h3></div>
      ${gsTestHtml(s)}</div></li>
  </ol>`;
  gsRestore();
  gsWire();
}
function gsStepHtml(d,i,st){
  const open=GS.open===d.key;
  const state=st.done?'done':st.running?'running':'';
  const badge=st.done?'<span class="gs-badge ok">Done</span>':st.running?'<span class="gs-badge run">Running</span>':st.optional?'<span class="gs-badge">Optional</span>':'';
  return `<li class="gs-step ${state} ${open?'open':''}" id="gs-${d.key}">
    <div class="gs-num">${st.done?'<svg width="14" height="14"><use href="#i-check"/></svg>':i+1}</div>
    <div class="gs-body">
      <button type="button" class="gs-title" data-gs-open="${d.key}" aria-expanded="${open}"><h3>${d.t}</h3>${badge}<span class="gs-time">${d.time}</span></button>
      <div class="gs-sum">${gsSummary(d.key)}</div>
      ${open?`<div class="gs-pane">${d.lead?`<p class="gs-lead">${d.lead}</p>`:''}${gsPane(d.key)}</div>`:''}
    </div></li>`;
}
const gsPl=(n,w)=>`${n} ${w}${n===1?'':'s'}`;
function gsSummary(k){
  const s=GS.st;
  if(k==='ai'){const a=s.ai;if(!s.steps[0].done)return '';const p=GS.llm&&GS.llm.providers.find(x=>x.id===a.provider);return [esc(p?p.label:a.provider),a.model?esc(a.model):''].filter(Boolean).join(', ')}
  if(k==='app'){const q=s.app.quick;if(!q)return s.app.apiBaseUrl?esc(s.app.apiBaseUrl):'';
    if(q.status==='done')return `${esc(q.url)}, ${gsPl(q.pages,'page')}, ${gsPl(q.findings,'finding')}`;
    if(q.status==='failed')return `<span class="bad-t">${esc(q.url)}: ${esc(q.error||'failed')}</span>`;
    return `${esc(q.url)}: ${esc(q.progress||'starting')}`}
  if(k==='sources'){const c=s.connected,a=[];if(c.docs)a.push(gsPl(c.docs,'document'));if(c.jira)a.push('Jira');if(c.confluence)a.push('Confluence');if(c.repos)a.push(c.repos===1?'1 repository':c.repos+' repositories');return a.join(', ')}
  if(k==='teach'){const o=s.onboarding;if(o.running){const cur=(o.steps.find(x=>x.status==='running')||{}).label;return esc(cur||'Running')}
    if(o.status==='failed'||o.error)return `<span class="bad-t">${esc(o.error||'failed')}</span>`;
    return o.status==='done'&&o.files.length?gsPl(o.files.length,'file'):''}
  return '';
}
const gsMsg=k=>{const m=GS.msg[k];return m?`<div class="gs-msg ${m.ok?'ok':'bad'}" role="status">${esc(m.text)}</div>`:''};

function gsPane(k){
  const s=GS.st;
  if(k==='ai'){
    const v=GS.llm,det=GS.det||{};
    const can=id=>v&&v.providers.some(p=>p.id===id);
    // A subscription instead of a key: Claude through Claude Code, ChatGPT through Codex.
    const sub=(o)=>{
      const d=det[o.tool]||{};
      const state=!GS.det||GS.det[o.tool]===undefined?'<span>Checking</span>'
        :d.found&&d.loggedIn?'<span class="ok-t">Signed in</span>'
        :d.found?'<span>Not signed in</span>'
        :`<span>Not installed. Run <code>${o.install}</code>, then <code>${o.login}</code>. <button type="button" class="linkish" data-gs-recheck>Check again</button></span>`;
      const btns=d.found?`<span class="gs-row">${d.loggedIn?'':`<button type="button" class="btn sm" data-gs-login="${o.tool}">Sign in</button>`}<button type="button" class="${d.loggedIn?'go sm':'btn sm'}" data-gs-use="${o.tool}" ${GS.busy.ai?'disabled':''}>Use</button></span>`:'';
      return `<div class="gs-opt ${d.found&&d.loggedIn?'rec':''}"><div><b>${o.t}</b>${state}</div>${btns}</div>`;
    };
    const subs=[can('claude-cli')&&sub({tool:'claude',t:'Claude (Claude Code)',install:'npm i -g @anthropic-ai/claude-code',login:'claude'}),
      can('acp')&&sub({tool:'codex',t:'ChatGPT (Codex)',install:'npm i -g @openai/codex',login:'codex login'})].filter(Boolean).join('');
    const kp=gsKeyOf(GS.keyDraft);
    return `${subs?`<p class="gs-sub">Subscription</p>${subs}<p class="gs-sub">API key</p>`:''}
      <div class="gs-opt col"><label class="gs-field"><span>Anthropic, OpenAI or Google key</span>
        <input id="gsKey" type="password" autocomplete="off" spellcheck="false" placeholder="Paste key" value="${esc(GS.keyDraft||'')}"></label>
        <div class="gs-detect" id="gsKeyDet">${kp?`${GS_OK} ${kp.name}`:''}</div>
        <button type="button" class="go" id="gsKeyGo" ${GS.busy.ai?'disabled':''}>${GS.busy.ai?'Connecting':'Connect'}</button>
        <details class="gs-how"><summary>Get a key</summary>
          <p class="gs-note">${GS_KEYS.map(x=>`<a href="${x.url}" target="_blank" rel="noopener">${x.name}</a>`).join(', ')}. A subscription is not an API key.</p>
          <ol class="gs-note gs-list"><li>Open the link and sign in (or create a developer account).</li><li>Add credit or a payment method there: the provider bills each run by use, not Flawtrace.</li><li>Create a key, copy it and paste it above.</li></ol>
          <p class="gs-note">Set a monthly limit under Settings &rarr; AI provider, so a run never costs more than you planned.</p></details>
      </div>
      ${gsMsg('ai')}
      <p class="gs-alt"><button type="button" class="linkish" id="gsAiMore">Other providers</button></p>`;
  }
  if(k==='app'){
    const q=s.app.quick,run=q&&(q.status==='running'||q.status==='queued');
    if(run)return `<div class="gs-live"><span class="gs-spin" aria-hidden="true"></span><div><b>${esc(q.url)}</b><span>${esc(q.progress||'Starting')}</span></div></div>
      <p class="gs-note">Runs in the background. Continue with step 3.</p>
      <div class="gs-row"><button type="button" class="go sm" data-gs-open="sources">Step 3</button><button type="button" class="btn sm" id="gsQtOpen">Watch</button></div>`;
    return `<form id="gsAppForm" class="gs-opt col" autocomplete="off">
        <label class="gs-field"><span>App URL</span>
          <input id="gsUrl" type="url" inputmode="url" required placeholder="https://test.your-app.com" value="${esc((q&&q.url)||'')}"></label>
        <details class="gs-how"${GS.signIn?' open':''} id="gsSignIn"><summary>Login (optional)</summary>
          <div class="gs-grid"><label class="gs-field"><span>User or e-mail</span><input id="gsUser" autocomplete="off"></label>
          <label class="gs-field"><span>Password <small>not saved</small></span><input id="gsPass" type="password" autocomplete="new-password"></label></div></details>
        <button type="submit" class="go" ${GS.busy.app?'disabled':''}>${GS.busy.app?'Starting':(q&&q.status==='done'?'Explore again':'Explore')}</button>
      </form>${gsMsg('app')}
      ${q&&q.status==='done'?'<div class="gs-row"><button type="button" class="btn sm" id="gsQtOpen">Results</button></div>':''}`;
  }
  if(k==='sources'){
    const c=s.connected;
    const tile=(id,t,on)=>`<button type="button" class="gs-tile ${GS.src===id?'on':''} ${on?'done':''}" data-gs-src="${id}" aria-pressed="${GS.src===id}"><b>${on?GS_OK+' ':''}${t}</b></button>`;
    const any=c.docs||c.jira||c.confluence||c.repos;
    return `<div class="gs-tiles">${tile('docs','Documents',c.docs)}${tile('jira','Jira',c.jira)}${tile('confluence','Confluence',c.confluence)}${tile('repo','Repository',c.repos)}</div>
      <div id="gsSrcForm">${gsSrcForm()}</div>${gsMsg('sources')}
      <div class="gs-row"><button type="button" class="go sm" data-gs-open="teach">${any?'Next':'Skip'}</button></div>`;
  }
  if(k==='teach'){
    const o=s.onboarding,ai=s.steps[0].done,app=s.steps[1];
    if(!ai)return '<div class="gs-msg bad">Connect AI first.</div><button type="button" class="btn sm" data-gs-open="ai">Step 1</button>';
    if(o.running)return `<ol class="gs-prog">${o.steps.map(x=>`<li class="${x.status}"><span class="gs-dot"></span>${esc(x.label)}${x.note?` <small>${esc(x.note)}</small>`:''}</li>`).join('')}</ol>`;
    if(GS.teachAfter)return '<div class="gs-live"><span class="gs-spin" aria-hidden="true"></span><div><b>Waiting for step 2</b><span>Starts when it finishes.</span></div></div>';
    const has=o.status==='done'&&o.files.length>0;
    const none=!app.done&&!app.running&&!s.connected.docs&&!s.connected.jira&&!s.connected.confluence&&!s.connected.repos;
    return `<p class="gs-note">Writes: overview, glossary, business rules, flows, known defects, agent briefing.</p>
      ${none?'<div class="gs-msg bad">Add your app (step 2) or a source (step 3) first.</div>':''}
      <div class="gs-row"><button type="button" class="go" id="gsTeach" ${GS.busy.teach?'disabled':''}>${app.running?'Start after step 2':has?'Run again':'Start'}</button>
      ${has?'<button type="button" class="btn sm" id="gsObOpen">View</button>':''}</div>${gsMsg('teach')}`;
  }
  return '';
}
const GS_ATL='<a href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noopener">Atlassian API token</a>';
function gsSrcForm(){
  const v=GS.src;
  if(!v)return '';
  if(v==='docs'){
    const list=GS.st.docs.map(d=>`<li><code>${esc(d.path.replace(/^docs\//,''))}</code><small>${Math.max(1,Math.round(d.bytes/1024))} KB</small><button type="button" class="btn icon sm" data-gs-rm="${esc(d.path)}" title="Remove" aria-label="Remove ${esc(d.path)}"><svg width="12" height="12"><use href="#i-x"/></svg></button></li>`).join('');
    return `<div class="gs-opt col">
      <label class="gs-drop" id="gsDrop"><input type="file" id="gsFiles" multiple accept=".md,.markdown,.txt,.csv,.json,.yaml,.yml,.feature" hidden>
        <b>Drop files or click</b><span>md, txt, csv, json, yaml, feature</span></label>
      <details class="gs-how"><summary>Paste text</summary>
        <label class="gs-field"><span>Name</span><input id="gsPasteName" placeholder="checkout-rules" autocomplete="off"></label>
        <label class="gs-field"><span>Text</span><textarea id="gsPaste" rows="6"></textarea></label>
        <button type="button" class="btn sm" id="gsPasteGo">Add</button></details>
      ${list?`<ul class="gs-docs">${list}</ul>`:''}</div>`;
  }
  if(v==='jira')return `<div class="gs-opt col">
      <div class="gs-grid">
        <label class="gs-field"><span>Jira URL <small>any Jira page</small></span><input id="gsJUrl" placeholder="https://your-company.atlassian.net" autocomplete="off"></label>
        <label class="gs-field"><span>Project key <small>optional</small></span><input id="gsJProj" placeholder="SHOP" autocomplete="off"></label>
        <label class="gs-field"><span>E-mail</span><input id="gsJMail" type="email" autocomplete="off"></label>
        <label class="gs-field"><span>API token <small>${GS_ATL}</small></span><input id="gsJTok" type="password" autocomplete="off"></label></div>
      <button type="button" class="go sm" id="gsJGo" ${GS.busy.src?'disabled':''}>${GS.busy.src?'Checking':'Connect'}</button></div>`;
  if(v==='confluence')return `<div class="gs-opt col">
      <div class="gs-grid">
        <label class="gs-field"><span>Confluence URL <small>any page</small></span><input id="gsCUrl" placeholder="https://your-company.atlassian.net/wiki" autocomplete="off"></label>
        <label class="gs-field"><span>Space key <small>optional</small></span><input id="gsCSp" placeholder="PROD" autocomplete="off"></label>
        <label class="gs-field"><span>E-mail <small>empty: same as Jira</small></span><input id="gsCMail" type="email" autocomplete="off"></label>
        <label class="gs-field"><span>API token <small>empty: same as Jira</small></span><input id="gsCTok" type="password" autocomplete="off"></label></div>
      <button type="button" class="go sm" id="gsCGo" ${GS.busy.src?'disabled':''}>${GS.busy.src?'Checking':'Connect'}</button></div>`;
  if(v==='repo')return `<div class="gs-opt col">
      <div class="gs-grid"><label class="gs-field"><span>Repository URL <small>HTTPS or a local folder</small></span><input id="gsRUrl" placeholder="https://github.com/org/app.git" autocomplete="off"></label>
      <label class="gs-field"><span>Branch <small>optional</small></span><input id="gsRBr" placeholder="main" autocomplete="off"></label>
      <label class="gs-field"><span>Token <small>private repositories only</small></span><input id="gsRTok" type="password" autocomplete="off"></label></div>
      <details class="gs-how"><summary>Create a read-only token</summary><ul>
        <li>GitHub: <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">fine-grained token</a>, this repository, Contents: Read-only.</li>
        <li>GitLab: Settings &gt; Access tokens, role Reporter, scope read_repository.</li>
        <li>Bitbucket: Repository settings &gt; Access tokens, Repositories: Read.</li></ul></details>
      <button type="button" class="go sm" id="gsRGo" ${GS.busy.src?'disabled':''}>${GS.busy.src?'Cloning':'Add'}</button></div>`;
  return '';
}
function gsTestHtml(s){
  const card=(go,t,d)=>`<button type="button" class="gs-card" data-gs-go="${go}"><b>${t}</b><span>${d}</span></button>`;
  return `${s.ready?'':'<p class="gs-note">Works best after steps 1 to 4.</p>'}<div class="gs-cards">
    ${card('uitest','UI test','Check a page in the browser.')}
    ${card('fulltest','Full test',s.connected.jira?'From a Jira ticket to tests and bugs.':'From a change to tests and bugs.')}
    ${card('cicd','CI/CD','Check every pull request.')}
    ${card('ai','AI and MCP','Test a chat or an MCP server.')}
  </div>`;
}

/* ---------- actions ---------- */
function gsWire(){
  const root=$('#gsRoot');
  root.querySelectorAll('[data-gs-open]').forEach(b=>b.onclick=()=>{const k=b.dataset.gsOpen;GS.open=GS.open===k&&b.classList.contains('gs-title')?'':k;gsPaint();if(GS.open==='ai'&&!GS.det&&!(GS.llm&&GS.llm.hosted)){GS.det={};api('/api/llm/detect').then(d=>{GS.det=d;if(GS.open==='ai')gsPaint()}).catch(()=>{})}const el=$('#gs-'+k);if(el&&GS.open)el.scrollIntoView({block:'nearest',behavior:'smooth'})});
  root.querySelectorAll('[data-gs-go]').forEach(b=>b.onclick=()=>gsGo(b.dataset.gsGo));
  root.querySelectorAll('[data-gs-src]').forEach(b=>b.onclick=()=>{GS.src=GS.src===b.dataset.gsSrc?'':b.dataset.gsSrc;GS.msg.sources=null;gsPaint()});
  root.querySelectorAll('[data-gs-rm]').forEach(b=>b.onclick=()=>gsDocRemove(b.dataset.gsRm));
  const on=(id,ev,fn)=>{const el=$('#'+id);if(el)el[ev]=fn};
  on('gsKey','oninput',e=>{GS.keyDraft=e.target.value;const k=gsKeyOf(e.target.value);$('#gsKeyDet').innerHTML=k?`${GS_OK} ${k.name}`:e.target.value.trim()?'Unknown key format':''});
  on('gsKey','onkeydown',e=>{if(e.key==='Enter')gsConnectKey()});
  on('gsKeyGo','onclick',gsConnectKey);
  root.querySelectorAll('[data-gs-use]').forEach(b=>b.onclick=()=>gsConnect(b.dataset.gsUse==='claude'?{provider:'claude-cli'}:{provider:'acp',acpPreset:'codex'}));
  root.querySelectorAll('[data-gs-login]').forEach(b=>b.onclick=async()=>{
    try{const r=await post('/api/llm/login',{tool:b.dataset.gsLogin});GS.msg.ai={ok:true,text:'Sign in in the browser window.'+(r&&r.url?' Link: '+r.url:'')}}catch(e){GS.msg.ai={ok:false,text:e.message}}
    gsPaint();gsWatchLogin(b.dataset.gsLogin,0)});
  root.querySelectorAll('[data-gs-recheck]').forEach(b=>b.onclick=gsRecheck);
  on('gsAiMore','onclick',()=>{if(typeof openSetup==='function')openSetup(0)});
  on('gsAppForm','onsubmit',e=>{e.preventDefault();gsExplore()});
  on('gsSignIn','ontoggle',e=>{GS.signIn=e.target.open});
  on('gsQtOpen','onclick',()=>{const q=GS.st.app.quick;showTab('quicktest');if(q&&typeof qtOpen==='function')qtOpen(q.id)});
  on('gsTeach','onclick',()=>gsTeach(false));
  on('gsObOpen','onclick',()=>showTab('onboarding'));
  on('gsJGo','onclick',()=>gsSaveSource('jira'));
  on('gsCGo','onclick',()=>gsSaveSource('confluence'));
  on('gsRGo','onclick',gsSaveRepo);
  on('gsPasteGo','onclick',()=>{const t=$('#gsPaste').value;if(!t.trim()){GS.msg.sources={ok:false,text:'Paste text first.'};gsPaint();return}gsDocsUpload([{name:($('#gsPasteName').value.trim()||'pasted-notes')+'.md',content:t}])});
  const drop=$('#gsDrop'),inp=$('#gsFiles');
  if(drop&&inp){
    inp.onchange=()=>gsReadFiles(inp.files);
    drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')};
    drop.ondragleave=()=>drop.classList.remove('over');
    drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');gsReadFiles(e.dataTransfer.files)};
  }
}
async function gsRecheck(){GS.det=null;gsPaint();try{GS.det=await api('/api/llm/detect')}catch(_){GS.det={}}gsPaint()}
// After "Sign in": look every 5 s for up to 3 minutes whether the tool is signed in now.
function gsWatchLogin(tool,n){
  if(n>36)return;
  setTimeout(async()=>{try{const d=await api('/api/llm/detect');GS.det=d;if(d[tool]&&d[tool].loggedIn){GS.msg.ai={ok:true,text:'Signed in. Click Use.'};gsPaint();return}const u=d.login&&d.login[tool]&&d.login[tool].url;if(u&&!GS.loginUrl){GS.loginUrl=u;GS.msg.ai={ok:true,text:'Sign-in link: '+u};gsPaint()}}catch(_){}gsWatchLogin(tool,n+1)},5000);
}
function gsGo(t){
  if(t==='ai'){showTab('quicktest');if(typeof qtKind==='function')qtKind('ai');return}
  showTab(t);
}
async function gsConnectKey(){
  const key=String(($('#gsKey')||{}).value||GS.keyDraft||'').trim();
  if(!key){GS.msg.ai={ok:false,text:'Paste a key first.'};gsPaint();return}
  const k=gsKeyOf(key);
  if(!k){GS.msg.ai={ok:false,text:'Not an Anthropic, OpenAI or Google key. For others use Other providers.'};gsPaint();return}
  await gsConnect({provider:k.id,key});
}
async function gsConnect(b){
  GS.busy.ai=true;GS.msg.ai=null;gsPaint();
  try{
    await post('/api/llm',{model:'',...b});
    const t=await post('/api/llm/test',{});
    if(t.ok){GS.keyDraft='';gsForget('gsKey');GS.llm=await api('/api/llm').catch(()=>GS.llm);const lab=GS.llm&&(GS.llm.providers.find(p=>p.id===GS.llm.selected)||{}).label;GS.msg.ai={ok:true,text:`Connected: ${lab||'AI'}${GS.llm&&GS.llm.model?', '+GS.llm.model:''}.`};GS.st=await api('/api/getstarted');GS.open=GS.st.next}
    else{GS.msg.ai={ok:false,text:gsAiHint(t.error)};GS.llm=await api('/api/llm').catch(()=>GS.llm);GS.st=await api('/api/getstarted').catch(()=>GS.st);GS.open='ai'}
  }catch(e){GS.msg.ai={ok:false,text:e.message}}
  GS.busy.ai=false;gsPaint();gsNav();
}
// Turns the provider's error into what to do about it.
function gsAiHint(err){
  const e=String(err||'');
  if(/401|invalid.*key|authentication|unauthor|API key not valid/i.test(e))return 'The provider refused this key: it is mistyped, revoked or belongs to another provider. Create a new key in the provider\'s console and paste it here.';
  if(/credit|billing|quota|insufficient|429/i.test(e))return 'The key works, but the provider account has no credit left or hit its rate limit. Add credit in the provider\'s console (Billing), then click Connect again.';
  if(/Choose a model name/i.test(e))return 'Could not read the model list. Set a model under Other providers.';
  if(/model .*(does not exist|not found)/i.test(e))return 'Model not available for this key. Change it under Other providers.';
  if(/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|timed? ?out/i.test(e))return 'Cannot reach the provider. Check the network or proxy.';
  if(/ENOENT|spawn/i.test(e))return 'Claude Code not found.';
  return 'No answer: '+e;
}
async function gsExplore(){
  const url=$('#gsUrl').value.trim();
  let u;try{u=new URL(url)}catch(_){GS.msg.app={ok:false,text:'Enter a full URL (https://...).'};gsPaint();return}
  if(!/^https?:$/.test(u.protocol)){GS.msg.app={ok:false,text:'Enter a full URL (https://...).'};gsPaint();return}
  GS.busy.app=true;GS.msg.app=null;
  const user=$('#gsUser')?$('#gsUser').value:'',pass=$('#gsPass')?$('#gsPass').value:'';
  gsPaint();
  try{await post('/api/quicktest',{url:u.toString(),username:user,password:pass,mode:'safe'});gsForget('gsPass');GS.st=await api('/api/getstarted')}
  catch(e){GS.msg.app={ok:false,text:e.message}}
  GS.busy.app=false;gsPaint();gsNav();gsPoll();
}
async function gsTeach(auto){
  const s=GS.st;
  if(s.steps[1].running&&!auto){GS.teachAfter=true;GS.open='teach';gsPaint();gsPoll();return}
  GS.busy.teach=true;GS.msg.teach=null;GS.open='teach';gsPaint();
  try{await post('/api/onboarding/start',{depth:'quick'});GS.st=await api('/api/getstarted')}
  catch(e){GS.msg.teach={ok:false,text:e.message}}
  GS.busy.teach=false;gsPaint();gsNav();gsPoll();
}
async function gsSaveSource(kind){
  const v=id=>($('#'+id)||{}).value?.trim()||'';
  let patch,need;
  if(kind==='jira'){patch={jira:{url:v('gsJUrl'),projects:v('gsJProj').toUpperCase(),email:v('gsJMail'),token:v('gsJTok')}};need=!patch.jira.url?'Jira URL':!patch.jira.token?'API token':!/^https?:\/\//i.test(patch.jira.url)?'a full URL (https://...)':''}
  else{patch={confluence:{url:v('gsCUrl'),spaces:v('gsCSp'),email:v('gsCMail'),token:v('gsCTok')}};need=!patch.confluence.url?'Confluence URL':!/^https?:\/\//i.test(patch.confluence.url)?'a full URL (https://...)':''}
  if(need){GS.msg.sources={ok:false,text:'Missing: '+need+'.'};gsPaint();return}
  // Empty e-mail or token for Confluence keeps the saved one (or the Jira one): only filled fields are sent.
  if(kind==='confluence'){for(const f of ['email','token'])if(!patch.confluence[f])delete patch.confluence[f]}
  GS.busy.src=true;GS.msg.sources=null;gsPaint();
  try{
    await post('/api/sources',patch);
    const t=await post('/api/sources/test',{});
    const r=t[kind];
    GS.msg.sources=r?{ok:r.ok,text:r.message}:{ok:false,text:'Saved, not checked.'};
    GS.st=await api('/api/getstarted');if(r&&r.ok){GS.src='';gsForget('gsJUrl','gsJProj','gsJMail','gsJTok','gsCUrl','gsCSp','gsCMail','gsCTok')}
  }catch(e){GS.msg.sources={ok:false,text:e.message}}
  GS.busy.src=false;gsPaint();gsNav();
}
async function gsSaveRepo(){
  const url=$('#gsRUrl').value.trim(),branch=$('#gsRBr').value.trim(),token=$('#gsRTok').value.trim();
  if(!url){GS.msg.sources={ok:false,text:'Missing: repository URL.'};gsPaint();return}
  if(/^https?:\/\/[^/]*@/.test(url)){GS.msg.sources={ok:false,text:'Remove the login from the URL. Use the Token field.'};gsPaint();return}
  GS.busy.src=true;GS.msg.sources=null;gsPaint();
  try{
    const cur=await api('/api/sources');
    const repos=(cur.repos||[]).filter(r=>r.url!==url).map(r=>({name:r.name,url:r.url,branch:r.branch,token:r.token||undefined}));
    repos.push({url,branch,...(token?{token}:{})});
    await post('/api/sources',{repos});
    const r=await post('/api/sources/repos/sync',{});
    const mine=(r.view&&r.view.repos||[]).find(x=>x.url===url);
    const res=(r.results||[]).find(x=>mine&&x.name===mine.name);
    if(res&&!res.ok){
      GS.msg.sources={ok:false,text:res.message};
      // A repository that cannot be read is not kept, so it does not fail every later sync.
      await post('/api/sources',{repos:repos.filter(x=>x.url!==url)});
    }else GS.msg.sources={ok:true,text:`Repository added${res&&res.message?': '+res.message:''}.${res&&res.note?' '+res.note:''}`};
    GS.st=await api('/api/getstarted');if(res&&res.ok){GS.src='';gsForget('gsRUrl','gsRBr','gsRTok')}
  }catch(e){GS.msg.sources={ok:false,text:e.message}}
  GS.busy.src=false;gsPaint();gsNav();
}
async function gsReadFiles(list){
  const files=[...(list||[])];if(!files.length)return;
  const bad=files.filter(f=>!GS_DOC_EXT.test(f.name));
  if(bad.length){GS.msg.sources={ok:false,text:`${bad.map(f=>f.name).join(', ')}: text files only (md, txt, csv, json, yaml, feature).`};gsPaint();return}
  const big=files.filter(f=>f.size>1024*1024);
  if(big.length){GS.msg.sources={ok:false,text:`${big.map(f=>f.name).join(', ')}: over 1 MB.`};gsPaint();return}
  const out=await Promise.all(files.map(f=>f.text().then(content=>({name:f.name,content}))));
  gsDocsUpload(out);
}
async function gsDocsUpload(files){
  GS.msg.sources=null;
  try{const r=await post('/api/getstarted/docs',{files});gsForget('gsPaste','gsPasteName');GS.msg.sources={ok:true,text:`Added ${gsPl(r.saved.length,'document')}.`};GS.st=await api('/api/getstarted')}
  catch(e){GS.msg.sources={ok:false,text:e.message}}
  gsPaint();gsNav();
}
async function gsDocRemove(p){
  try{await api('/api/getstarted/docs',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:p})});GS.st=await api('/api/getstarted')}catch(e){GS.msg.sources={ok:false,text:e.message}}
  gsPaint();gsNav();
}
// The nav counter is filled in at once, not only when the page is opened.
api('/api/getstarted').then(s=>{GS.st=GS.st||s;gsNav()}).catch(()=>{});
