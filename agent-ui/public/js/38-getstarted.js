// Flawtrace: Get started. The whole setup on one page, in four steps a newcomer can finish in about five minutes:
// connect the AI, give the app's address (Quick test explores it), optionally add documents and connections, and let
// the onboarding write the knowledge files every agent reads. Then one click to the first test.
// Where each step stands comes from GET /api/getstarted, so the page can be left and resumed at any time.
const GS={st:null,det:null,open:null,src:'',msg:{},busy:{},teachAfter:false,timer:0,llm:null};
const GS_KEYS=[
  {id:'anthropic',name:'Anthropic (Claude)',url:'https://console.anthropic.com/settings/keys',re:/^sk-ant-/},
  {id:'gemini',name:'Google (Gemini)',url:'https://aistudio.google.com/apikey',re:/^AIza[\w-]{20,}$/},
  {id:'openai',name:'OpenAI (GPT)',url:'https://platform.openai.com/api-keys',re:/^sk-[\w-]{20,}$/},
];
const gsKeyOf=k=>GS_KEYS.find(x=>x.re.test(String(k||'').trim()))||null;
const GS_DOC_EXT=/\.(md|markdown|txt|csv|json|ya?ml|feature)$/i;

async function gsLoad(){
  try{GS.st=await api('/api/getstarted')}catch(e){$('#gsRoot').innerHTML=`<div class="chk bad">${esc(e.message)}</div>`;return}
  if(!GS.llm)try{GS.llm=await api('/api/llm')}catch(_){GS.llm=null}
  if(GS.open==null)GS.open=GS.st.next;
  gsPaint();gsNav();gsPoll();
  if(!GS.det&&!(GS.st.steps[0].done)){GS.det={};try{GS.det=await api('/api/llm/detect')}catch(_){}gsPaint()}
}
// The nav shows "2/3" until the setup is done, so it can always be found again.
function gsNav(){
  const b=$('#nb-start');if(!b||!GS.st)return;
  b.hidden=GS.st.ready;b.textContent=`${GS.st.done}/${GS.st.total}`;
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
  {key:'ai',t:'Connect the AI',time:'1 min',lead:'The agents think with your own AI account. Flawtrace never sees your bills.'},
  {key:'app',t:'Show us your application',time:'1 min + 3 min in the background',lead:'Give the address of a test environment. Flawtrace opens it in a real browser, maps every page and form and writes what it learns for the agents.'},
  {key:'sources',t:'Add what you already have',time:'2 min',lead:'Specifications, Jira, Confluence or code make the agents understand the product, not just see it. Skip it if you have none at hand: you can add them later.'},
  {key:'teach',t:'Teach the agents',time:'2 min',lead:'One click. The AI reads everything from steps 2 and 3 and writes the product knowledge every agent reads before each test.'},
];
// What the user typed survives a repaint (an error message, a finished exploration), so a wrong token never means
// typing the address and e-mail again. Kept in this page only, never stored.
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
    <div class="gs-head-t"><h2>${s.ready?'You are all set':'Set up Flawtrace in about 5 minutes'}</h2>
      <p>${s.ready?'The agents know your product. Start a test below, or change any step.':'Four steps, top to bottom. Each one says exactly what to do. You can leave and come back: nothing is lost.'}</p></div>
    <div class="gs-meter" role="progressbar" aria-valuemin="0" aria-valuemax="${s.total}" aria-valuenow="${s.done}" aria-label="Setup progress"><span style="width:${pct}%"></span></div>
    <div class="gs-meter-l">${s.done} of ${s.total} required steps done</div>
  </section>
  <ol class="gs-steps">${GS_STEPS.map((d,i)=>gsStepHtml(d,i,s.steps[i])).join('')}
    <li class="gs-step gs-go ${s.ready?'open':''}" id="gs-test"><div class="gs-num">${s.ready?'<svg width="14" height="14"><use href="#i-check"/></svg>':'5'}</div>
      <div class="gs-body"><div class="gs-title"><h3>Start testing</h3><span class="gs-time">ready in one click</span></div>
      ${gsTestHtml(s)}</div></li>
  </ol>`;
  gsRestore();
  gsWire();
}
function gsStepHtml(d,i,st){
  const open=GS.open===d.key;
  const state=st.done?'done':st.running?'running':'';
  const badge=st.done?'<span class="gs-badge ok">Done</span>':st.running?'<span class="gs-badge run">Working…</span>':st.optional?'<span class="gs-badge">Optional</span>':'';
  return `<li class="gs-step ${state} ${open?'open':''}" id="gs-${d.key}">
    <div class="gs-num">${st.done?'<svg width="14" height="14"><use href="#i-check"/></svg>':i+1}</div>
    <div class="gs-body">
      <button type="button" class="gs-title" data-gs-open="${d.key}" aria-expanded="${open}"><h3>${d.t}</h3>${badge}<span class="gs-time">${d.time}</span></button>
      <div class="gs-sum">${gsSummary(d.key)}</div>
      ${open?`<div class="gs-pane"><p class="gs-lead">${d.lead}</p>${gsPane(d.key)}</div>`:''}
    </div></li>`;
}
function gsSummary(k){
  const s=GS.st;
  if(k==='ai'){const a=s.ai;if(!s.steps[0].done)return '';const p=GS.llm&&GS.llm.providers.find(x=>x.id===a.provider);return `${esc(p?p.label:a.provider)}${a.model?' · '+esc(a.model):''}${a.keyHint?' · key '+esc(a.keyHint):''}`}
  if(k==='app'){const q=s.app.quick;if(!q)return s.app.apiBaseUrl?'API '+esc(s.app.apiBaseUrl):'';
    if(q.status==='done')return `${esc(q.url)} · ${q.pages} page${q.pages===1?'':'s'} explored · ${q.findings} finding${q.findings===1?'':'s'}`;
    if(q.status==='failed')return `<span class="bad-t">${esc(q.url)}: ${esc(q.error||'failed')}</span>`;
    return `${esc(q.url)} · ${esc(q.progress||'starting')}`}
  if(k==='sources'){const c=s.connected,a=[];if(c.docs)a.push(c.docs+' document'+(c.docs>1?'s':''));if(c.jira)a.push('Jira');if(c.confluence)a.push('Confluence');if(c.repos)a.push(c.repos+' repositor'+(c.repos>1?'ies':'y'));return a.join(' · ')}
  if(k==='teach'){const o=s.onboarding;if(o.running){const cur=(o.steps.find(x=>x.status==='running')||{}).label;return esc(cur||'Working')}
    if(o.status==='failed'||o.error)return `<span class="bad-t">${esc(o.error||'failed')}</span>`;
    return o.files.length?`${o.files.length} knowledge file${o.files.length>1?'s':''} written`:''}
  return '';
}
const gsMsg=k=>{const m=GS.msg[k];return m?`<div class="gs-msg ${m.ok?'ok':'bad'}" role="status">${m.ok?'':'<b>Not yet:</b> '}${esc(m.text)}</div>`:''};

function gsPane(k){
  const s=GS.st;
  if(k==='ai'){
    const v=GS.llm,det=GS.det||{};
    const can=id=>v&&v.providers.some(p=>p.id===id);
    // A subscription instead of a key: Claude through Claude Code, ChatGPT through Codex. Each says exactly where it stands.
    const sub=(o)=>{
      const d=det[o.tool]||{};
      const state=!GS.det||GS.det[o.tool]===undefined?'<span>Checking this machine…</span>'
        :d.found&&d.loggedIn?`<span class="ok-t">Signed in on this machine.</span>`
        :d.found?`<span>Installed, not signed in yet. Click <b>Sign in</b>, finish in the browser window that opens, then <b>Use</b>.</span>`
        :`<span>Not on this machine yet. In a terminal run <code>${o.install}</code>, then <code>${o.login}</code> and sign in. Then <button type="button" class="linkish" data-gs-recheck>check again</button>.</span>`;
      const btns=d.found?`<span class="gs-row">${d.loggedIn?'':`<button type="button" class="btn sm" data-gs-login="${o.tool}">Sign in</button>`}<button type="button" class="${d.loggedIn?'go sm':'btn sm'}" data-gs-use="${o.tool}" ${GS.busy.ai?'disabled':''}>Use ${o.short}</button></span>`:'';
      return `<div class="gs-opt ${d.found&&d.loggedIn?'rec':''}"><div><b>${o.t}</b>${state}</div>${btns}</div>`;
    };
    const subs=[can('claude-cli')&&sub({tool:'claude',t:'Claude subscription (Pro, Max, Team) — Claude Code',short:'Claude Code',install:'npm i -g @anthropic-ai/claude-code',login:'claude'}),
      can('acp')&&sub({tool:'codex',t:'ChatGPT subscription (Plus, Pro, Team) — Codex',short:'ChatGPT',install:'npm i -g @openai/codex',login:'codex login'})].filter(Boolean).join('');
    const kp=gsKeyOf(GS.keyDraft);
    return `${subs?`<p class="gs-sub">With a subscription</p>${subs}<p class="gs-sub">Or with an API key</p>`:''}
      <div class="gs-opt col"><label class="gs-field"><span><b>Paste an API key</b> <small>Anthropic, OpenAI or Google: we tell which from the key</small></span>
        <input id="gsKey" type="password" autocomplete="off" spellcheck="false" placeholder="sk-ant-…   sk-…   AIza…" value="${esc(GS.keyDraft||'')}"></label>
        <div class="gs-detect" id="gsKeyDet">${kp?`<svg width="12" height="12"><use href="#i-check"/></svg> ${kp.name} key`:''}</div>
        <button type="button" class="go" id="gsKeyGo" ${GS.busy.ai?'disabled':''}>${GS.busy.ai?'Connecting and testing…':'Connect and test'}</button>
        <details class="gs-how"><summary>I don't have a key. Where do I get one?</summary><ol>
          <li>Open one of: ${GS_KEYS.map(x=>`<a href="${x.url}" target="_blank" rel="noopener">${x.name}</a>`).join(', ')}. Sign in or create an account.</li>
          <li>Click <b>Create key</b> (Google: <b>Create API key</b>). Name it <code>Flawtrace</code>.</li>
          <li>Copy the key (it is shown only once) and paste it above.</li></ol>
          <p class="gs-note">A Claude or ChatGPT <b>subscription is not an API key</b>: with a subscription use one of the options above.</p></details>
      </div>
      ${gsMsg('ai')}
      <p class="gs-alt"><button type="button" class="linkish" id="gsAiMore">Other options: a local model (Ollama, vLLM), Gemini CLI or another agent</button></p>`;
  }
  if(k==='app'){
    const q=s.app.quick,run=q&&(q.status==='running'||q.status==='queued');
    if(run)return `<div class="gs-live"><span class="gs-spin" aria-hidden="true"></span><div><b>Exploring ${esc(q.url)}</b><span>${esc(q.progress||'Starting the browser')}</span></div></div>
      <p class="gs-note">This takes 2–4 minutes and runs in the background. <b>Go on to step 3 now</b>; step 4 waits for it by itself.</p>
      <div class="gs-row"><button type="button" class="go sm" data-gs-open="sources">Next: step 3</button><button type="button" class="btn sm" id="gsQtOpen">Watch it live</button></div>`;
    return `<form id="gsAppForm" class="gs-opt col" autocomplete="off">
        <label class="gs-field"><span><b>Address of your test environment</b> <small>the page you open in the browser</small></span>
          <input id="gsUrl" type="url" inputmode="url" required placeholder="https://test.your-app.com" value="${esc((q&&q.url)||'')}"></label>
        <details class="gs-how"${GS.signIn?' open':''} id="gsSignIn"><summary>The app needs a sign-in</summary>
          <div class="gs-grid"><label class="gs-field"><span>User name or e-mail of a <b>test</b> account</span><input id="gsUser" autocomplete="off"></label>
          <label class="gs-field"><span>Password</span><input id="gsPass" type="password" autocomplete="new-password"></label></div>
          <p class="gs-note">Used only during this exploration, never saved.</p></details>
        <p class="gs-note"><svg width="12" height="12"><use href="#i-shield"/></svg> Safe mode: Flawtrace only reads. Every form submission and every write is blocked, so even a production address is not changed.</p>
        <button type="submit" class="go" ${GS.busy.app?'disabled':''}>${GS.busy.app?'Starting…':(q&&q.status==='done'?'Explore again':'Explore my app')}</button>
      </form>${gsMsg('app')}
      ${q&&q.status==='done'?`<div class="gs-row"><button type="button" class="btn sm" id="gsQtOpen">See what was found</button></div>`:''}`;
  }
  if(k==='sources'){
    const c=s.connected;
    const tile=(id,t,d,on)=>`<button type="button" class="gs-tile ${GS.src===id?'on':''} ${on?'done':''}" data-gs-src="${id}" aria-pressed="${GS.src===id}"><b>${on?'<svg width="12" height="12"><use href="#i-check"/></svg> ':''}${t}</b><span>${d}</span></button>`;
    return `<div class="gs-tiles">
        ${tile('docs','Documents',c.docs?`${c.docs} added`:'Specs, notes, test cases',c.docs)}
        ${tile('jira','Jira',c.jira?'Connected':'Tickets and bugs',c.jira)}
        ${tile('confluence','Confluence',c.confluence?'Connected':'Product pages',c.confluence)}
        ${tile('repo','Code repository',c.repos?`${c.repos} connected`:'GitHub, GitLab, Bitbucket',c.repos)}
      </div>
      <div id="gsSrcForm">${gsSrcForm()}</div>${gsMsg('sources')}
      <div class="gs-row"><button type="button" class="go sm" data-gs-open="teach">${(c.docs||c.jira||c.confluence||c.repos)?'Next: step 4':'Skip, go to step 4'}</button></div>`;
  }
  if(k==='teach'){
    const o=s.onboarding,ai=s.steps[0].done,app=s.steps[1];
    if(!ai)return `<div class="gs-msg bad"><b>Connect the AI first.</b> Step 1 takes a minute.</div><button type="button" class="btn sm" data-gs-open="ai">Go to step 1</button>`;
    if(o.running)return `<ol class="gs-prog">${o.steps.map(x=>`<li class="${x.status}"><span class="gs-dot"></span>${esc(x.label)}${x.note?` <small>${esc(x.note)}</small>`:''}</li>`).join('')}</ol>
      <p class="gs-note">About 1–3 minutes. You can leave this page.</p>`;
    if(GS.teachAfter)return `<div class="gs-live"><span class="gs-spin" aria-hidden="true"></span><div><b>Waiting for the exploration from step 2</b><span>The agents will start learning as soon as it is done, so its findings are included.</span></div></div>`;
    const what=['What the product is for, its modules and who uses it','The product\'s own words (glossary)','Business rules, limits and statuses','Key user flows with test data','Known defects and fragile areas','A two-minute briefing every agent gets at the start'];
    const has=!!o.files.length;
    return `<ul class="gs-what">${what.map(w=>`<li>${w}</li>`).join('')}</ul>
      <p class="gs-note">Every statement keeps a link to the source it came from. Nothing is invented: what the sources don't say is left out.</p>
      ${!app.done&&!s.connected.docs&&!s.connected.jira&&!s.connected.confluence&&!s.connected.repos&&!app.running?'<div class="gs-msg bad"><b>Nothing to learn from yet.</b> Do step 2 or add something in step 3.</div>':''}
      <div class="gs-row"><button type="button" class="go" id="gsTeach" ${GS.busy.teach?'disabled':''}>${app.running?'Teach as soon as step 2 is done':has?'Teach again with everything added':'Teach the agents'}</button>
      ${has?'<button type="button" class="btn sm" id="gsObOpen">Read what they learned</button>':''}</div>${gsMsg('teach')}`;
  }
  return '';
}
function gsSrcForm(){
  const v=GS.src;
  if(!v)return '<p class="gs-note">Pick what you have. Each one takes a minute; you can add more later under <b>Sources</b>.</p>';
  if(v==='docs'){
    const list=GS.st.docs.map(d=>`<li><code>${esc(d.path.replace(/^docs\//,''))}</code><small>${Math.max(1,Math.round(d.bytes/1024))} KB</small><button type="button" class="btn icon sm" data-gs-rm="${esc(d.path)}" title="Remove" aria-label="Remove ${esc(d.path)}"><svg width="12" height="12"><use href="#i-x"/></svg></button></li>`).join('');
    return `<div class="gs-opt col">
      <label class="gs-drop" id="gsDrop"><input type="file" id="gsFiles" multiple accept=".md,.markdown,.txt,.csv,.json,.yaml,.yml,.feature" hidden>
        <b>Drop files here or click to choose</b><span>Markdown, text, CSV, JSON, YAML, Gherkin. Word or PDF: save as text first.</span></label>
      <details class="gs-how"><summary>Or paste text (a spec, a README, a ticket)</summary>
        <label class="gs-field"><span>Title</span><input id="gsPasteName" placeholder="e.g. checkout-rules" autocomplete="off"></label>
        <label class="gs-field"><span>Text</span><textarea id="gsPaste" rows="6" placeholder="Paste here…"></textarea></label>
        <button type="button" class="btn sm" id="gsPasteGo">Add this text</button></details>
      ${list?`<ul class="gs-docs">${list}</ul>`:''}</div>`;
  }
  if(v==='jira')return `<div class="gs-opt col"><ol class="gs-steps-how">
      <li>Open <a href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noopener">Atlassian API tokens</a> and click <b>Create API token</b>. Name it <code>Flawtrace</code>, copy it.</li>
      <li>Paste the address of any Jira page, your e-mail and the token, and click <b>Connect Jira</b>. We check it right away, project included.</li></ol>
      <div class="gs-grid">
        <label class="gs-field"><span>Jira address <small>or paste any Jira page from the browser</small></span><input id="gsJUrl" placeholder="https://your-company.atlassian.net" autocomplete="off"></label>
        <label class="gs-field"><span>Project key(s) <small>SHOP in SHOP-123; empty: taken from the page you pasted</small></span><input id="gsJProj" placeholder="SHOP" autocomplete="off"></label>
        <label class="gs-field"><span>Your Atlassian e-mail <small>empty for Jira Data Center</small></span><input id="gsJMail" type="email" autocomplete="off"></label>
        <label class="gs-field"><span>API token</span><input id="gsJTok" type="password" autocomplete="off"></label></div>
      <button type="button" class="go sm" id="gsJGo" ${GS.busy.src?'disabled':''}>${GS.busy.src?'Checking…':'Connect Jira'}</button></div>`;
  if(v==='confluence')return `<div class="gs-opt col"><ol class="gs-steps-how">
      <li>Use the same Atlassian token as for Jira (or create one at <a href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noopener">Atlassian API tokens</a>).</li>
      <li>Easiest: open any page of your space and paste its address below. Flawtrace takes the site and the space key (<code>…/wiki/spaces/<b>PROD</b>/…</code>) from it.</li></ol>
      <div class="gs-grid">
        <label class="gs-field"><span>Confluence address <small>or paste any page of the space</small></span><input id="gsCUrl" placeholder="https://your-company.atlassian.net/wiki" autocomplete="off"></label>
        <label class="gs-field"><span>Space key(s)</span><input id="gsCSp" placeholder="PROD" autocomplete="off"></label>
        <label class="gs-field"><span>Your Atlassian e-mail <small>empty: same as Jira</small></span><input id="gsCMail" type="email" autocomplete="off"></label>
        <label class="gs-field"><span>API token <small>empty: same as Jira</small></span><input id="gsCTok" type="password" autocomplete="off"></label></div>
      <button type="button" class="go sm" id="gsCGo" ${GS.busy.src?'disabled':''}>${GS.busy.src?'Checking…':'Connect Confluence'}</button></div>`;
  if(v==='repo')return `<div class="gs-opt col"><ol class="gs-steps-how">
      <li>On GitHub, GitLab or Bitbucket click <b>Code</b> (GitLab: <b>Clone</b>) and copy the <b>HTTPS</b> address.</li>
      <li><b>Public repository:</b> that's all. <b>Private:</b> also paste a token that can only read it:
        <details class="gs-how"><summary>How to make a read-only token</summary><ul>
          <li><b>GitHub:</b> <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">New fine-grained token</a> → Repository access: <i>Only select repositories</i>, pick this one → Permissions: <i>Contents: Read-only</i> → Generate.</li>
          <li><b>GitLab:</b> in the project, <i>Settings → Access tokens</i> → role <i>Reporter</i>, scope <i>read_repository</i> → Create.</li>
          <li><b>Bitbucket:</b> in the repository, <i>Repository settings → Access tokens</i> → scope <i>Repositories: Read</i>.</li></ul></details></li></ol>
      <div class="gs-grid"><label class="gs-field"><span>Repository address <small>or the folder of a local copy</small></span><input id="gsRUrl" placeholder="https://github.com/your-org/your-app.git" autocomplete="off"></label>
      <label class="gs-field"><span>Branch <small>empty: the default one</small></span><input id="gsRBr" placeholder="main" autocomplete="off"></label>
      <label class="gs-field"><span>Access token <small>only for a private repository</small></span><input id="gsRTok" type="password" autocomplete="off" placeholder="github_pat_…  glpat-…"></label></div>
      <p class="gs-note">Read only: Flawtrace reads the README, docs and structure and never pushes. The token stays on this machine (in a settings file only your user can read, encrypted when a master key is set) and is sent only to the repository's own server.</p>
      <button type="button" class="go sm" id="gsRGo" ${GS.busy.src?'disabled':''}>${GS.busy.src?'Downloading…':'Add repository'}</button></div>`;
  return '';
}
function gsTestHtml(s){
  const c=s.connected;
  const card=(go,t,d,extra='')=>`<button type="button" class="gs-card" data-gs-go="${go}"${extra}><b>${t}</b><span>${d}</span></button>`;
  const cards=`<div class="gs-cards">
    ${card('uitest','Check a page through its UI','Describe what to check in one sentence. An agent clicks through it in a real browser and records the proof.')}
    ${c.jira?card('fulltest','Test a Jira ticket end to end','Give a ticket key. The agents plan, test, report bugs and write the autotests, with your approval in between.')
      :card('fulltest','Test a change end to end','Describe the change. The agents plan, test, report bugs and write the autotests, with your approval in between.')}
    ${card('cicd','Check every pull request','Two lines in your pipeline. Each change is reviewed and tested before it is merged.')}
    ${card('ai','Test an AI chat or MCP server','Tricky and heavy prompts, with a TP/FP/FN/TN report.')}
  </div>`;
  if(s.ready)return cards;
  const miss=[];if(!s.steps[0].done)miss.push('connect the AI (step 1)');if(!s.steps[1].done&&!s.steps[2].done)miss.push('give the address of your app (step 2) or add a source (step 3)');if(!s.steps[3].done)miss.push('teach the agents (step 4)');
  return `<p class="gs-note">Unlocks when you ${miss.join(', then ')}. You can also start right away: the agents will just know less about your product.</p>${cards}`;
}

/* ---------- actions ---------- */
function gsWire(){
  const root=$('#gsRoot');
  root.querySelectorAll('[data-gs-open]').forEach(b=>b.onclick=()=>{const k=b.dataset.gsOpen;GS.open=GS.open===k&&b.classList.contains('gs-title')?'':k;gsPaint();if(GS.open==='ai'&&!GS.det){GS.det={};api('/api/llm/detect').then(d=>{GS.det=d;if(GS.open==='ai')gsPaint()}).catch(()=>{})}const el=$('#gs-'+k);if(el&&GS.open)el.scrollIntoView({block:'nearest',behavior:'smooth'})});
  root.querySelectorAll('[data-gs-go]').forEach(b=>b.onclick=()=>gsGo(b.dataset.gsGo));
  root.querySelectorAll('[data-gs-src]').forEach(b=>b.onclick=()=>{GS.src=GS.src===b.dataset.gsSrc?'':b.dataset.gsSrc;GS.msg.sources=null;gsPaint()});
  root.querySelectorAll('[data-gs-rm]').forEach(b=>b.onclick=()=>gsDocRemove(b.dataset.gsRm));
  const on=(id,ev,fn)=>{const el=$('#'+id);if(el)el[ev]=fn};
  on('gsKey','oninput',e=>{GS.keyDraft=e.target.value;const k=gsKeyOf(e.target.value);$('#gsKeyDet').innerHTML=k?`<svg width="12" height="12"><use href="#i-check"/></svg> ${k.name} key`:e.target.value.trim()?'Not a key we recognise: check it was copied whole.':''});
  on('gsKey','onkeydown',e=>{if(e.key==='Enter')gsConnectKey()});
  on('gsKeyGo','onclick',gsConnectKey);
  root.querySelectorAll('[data-gs-use]').forEach(b=>b.onclick=()=>gsConnect(b.dataset.gsUse==='claude'?{provider:'claude-cli'}:{provider:'acp',acpPreset:'codex'}));
  root.querySelectorAll('[data-gs-login]').forEach(b=>b.onclick=async()=>{
    try{const r=await post('/api/llm/login',{tool:b.dataset.gsLogin});GS.msg.ai={ok:true,text:'A browser window opened. Sign in there; this page notices it by itself.'+(r&&r.url?' No window? Open '+r.url:'')}}catch(e){GS.msg.ai={ok:false,text:e.message}}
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
  on('gsPasteGo','onclick',()=>{const t=$('#gsPaste').value;if(!t.trim()){GS.msg.sources={ok:false,text:'Paste some text first.'};gsPaint();return}gsDocsUpload([{name:($('#gsPasteName').value.trim()||'pasted-notes')+'.md',content:t}])});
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
  setTimeout(async()=>{try{const d=await api('/api/llm/detect');GS.det=d;if(d[tool]&&d[tool].loggedIn){GS.msg.ai={ok:true,text:'Signed in. Click Use.'};gsPaint();return}const u=d.login&&d.login[tool]&&d.login[tool].url;if(u&&!GS.loginUrl){GS.loginUrl=u;GS.msg.ai={ok:true,text:'No browser window? Open this address to sign in: '+u};gsPaint()}}catch(_){}gsWatchLogin(tool,n+1)},5000);
}
function gsGo(t){
  if(t==='ai'){showTab('quicktest');if(typeof qtKind==='function')qtKind('ai');return}
  showTab(t);
}
async function gsConnectKey(){
  const key=String(($('#gsKey')||{}).value||GS.keyDraft||'').trim();
  if(!key){GS.msg.ai={ok:false,text:'Paste the key first, or use Claude Code above.'};gsPaint();return}
  const k=gsKeyOf(key);
  if(!k){GS.msg.ai={ok:false,text:'This does not look like an Anthropic (sk-ant-…), OpenAI (sk-…) or Google (AIza…) key. Copy it again, whole. For other providers use "Other options" below.'};gsPaint();return}
  await gsConnect({provider:k.id,key});
}
async function gsConnect(b){
  GS.busy.ai=true;GS.msg.ai=null;gsPaint();
  try{
    await post('/api/llm',{model:'',...b});
    const t=await post('/api/llm/test',{});
    if(t.ok){GS.keyDraft='';gsForget('gsKey');GS.llm=await api('/api/llm').catch(()=>GS.llm);const lab=GS.llm&&(GS.llm.providers.find(p=>p.id===GS.llm.selected)||{}).label;GS.msg.ai={ok:true,text:`Connected to ${lab||'the AI'}${GS.llm&&GS.llm.model?' (model '+GS.llm.model+')':''}. The AI answered.`};GS.st=await api('/api/getstarted');GS.open=GS.st.next}
    else GS.msg.ai={ok:false,text:gsAiHint(t.error)};
  }catch(e){GS.msg.ai={ok:false,text:e.message}}
  GS.busy.ai=false;gsPaint();gsNav();
}
// Turns the provider's error into what to do about it.
function gsAiHint(err){
  const e=String(err||'');
  if(/401|invalid.*key|authentication|unauthor|API key not valid/i.test(e))return 'The key was refused. Copy it again, whole, or create a new one.';
  if(/credit|billing|quota|insufficient|429/i.test(e))return 'The key works but the account has no credit or hit its limit. Add credit in the provider\'s console, or use another key.';
  if(/Choose a model name/i.test(e))return 'The key was saved, but the list of models could not be read with it. Open Other options below and type a model name from your provider\'s console.';
  if(/model .*(does not exist|not found)/i.test(e))return 'The provider does not offer this model to your key. Open Other options below and pick another model.';
  if(/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|timed? ?out/i.test(e))return 'The provider could not be reached from this machine. Check the internet connection or the company proxy, then try again.';
  if(/ENOENT|spawn/i.test(e))return 'Claude Code was not found on this machine. Install it, sign in once with "claude", then try again.';
  return 'The AI did not answer: '+e;
}
async function gsExplore(){
  const url=$('#gsUrl').value.trim();
  let u;try{u=new URL(url)}catch(_){GS.msg.app={ok:false,text:'Type the whole address, starting with https://'};gsPaint();return}
  if(!/^https?:$/.test(u.protocol)){GS.msg.app={ok:false,text:'The address has to start with https:// or http://'};gsPaint();return}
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
  if(kind==='jira'){patch={jira:{url:v('gsJUrl'),projects:v('gsJProj').toUpperCase(),email:v('gsJMail'),token:v('gsJTok')}};need=!patch.jira.url?'the Jira address':!patch.jira.token?'the API token':!/^https?:\/\//i.test(patch.jira.url)?'the whole address, starting with https://':''}
  else{patch={confluence:{url:v('gsCUrl'),spaces:v('gsCSp'),email:v('gsCMail'),token:v('gsCTok')}};need=!patch.confluence.url?'the Confluence address':!/^https?:\/\//i.test(patch.confluence.url)?'the whole address, starting with https://':''}
  if(need){GS.msg.sources={ok:false,text:'Fill in '+need+'.'};gsPaint();return}
  // Empty e-mail or token for Confluence keeps the saved one (or the Jira one): only filled fields are sent.
  if(kind==='confluence'){for(const f of ['email','token'])if(!patch.confluence[f])delete patch.confluence[f]}
  GS.busy.src=true;GS.msg.sources=null;gsPaint();
  try{
    await post('/api/sources',patch);
    const t=await post('/api/sources/test',{});
    const r=t[kind];
    GS.msg.sources=r?{ok:r.ok,text:(r.ok?(kind==='jira'?'Jira connected. ':'Confluence connected. ')+r.message:r.message)}:{ok:false,text:'Saved, but it could not be checked.'};
    GS.st=await api('/api/getstarted');if(r&&r.ok){GS.src='';gsForget('gsJUrl','gsJProj','gsJMail','gsJTok','gsCUrl','gsCSp','gsCMail','gsCTok')}
  }catch(e){GS.msg.sources={ok:false,text:e.message}}
  GS.busy.src=false;gsPaint();gsNav();
}
async function gsSaveRepo(){
  const url=$('#gsRUrl').value.trim(),branch=$('#gsRBr').value.trim(),token=$('#gsRTok').value.trim();
  if(!url){GS.msg.sources={ok:false,text:'Paste the repository address or folder.'};gsPaint();return}
  if(/^https?:\/\/[^/]*@/.test(url)){GS.msg.sources={ok:false,text:'Leave the user name and password out of the address. For a private repository paste a token in its own field.'};gsPaint();return}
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
    }else GS.msg.sources={ok:true,text:`Repository ready${res&&res.message?': latest commit '+res.message:''}.`};
    GS.st=await api('/api/getstarted');if(res&&res.ok){GS.src='';gsForget('gsRUrl','gsRBr','gsRTok')}
  }catch(e){GS.msg.sources={ok:false,text:e.message}}
  GS.busy.src=false;gsPaint();gsNav();
}
async function gsReadFiles(list){
  const files=[...(list||[])];if(!files.length)return;
  const bad=files.filter(f=>!GS_DOC_EXT.test(f.name));
  if(bad.length){GS.msg.sources={ok:false,text:`${bad.map(f=>f.name).join(', ')}: not a text document. Save Word or PDF files as text (.txt or .md) first.`};gsPaint();return}
  const big=files.filter(f=>f.size>1024*1024);
  if(big.length){GS.msg.sources={ok:false,text:`${big.map(f=>f.name).join(', ')}: larger than 1 MB. Split it or keep the important part.`};gsPaint();return}
  const out=await Promise.all(files.map(f=>f.text().then(content=>({name:f.name,content}))));
  gsDocsUpload(out);
}
async function gsDocsUpload(files){
  GS.msg.sources=null;
  try{const r=await post('/api/getstarted/docs',{files});gsForget('gsPaste','gsPasteName');GS.msg.sources={ok:true,text:`Added ${r.saved.length} document${r.saved.length>1?'s':''}. The agents learn from them in step 4.`};GS.st=await api('/api/getstarted')}
  catch(e){GS.msg.sources={ok:false,text:e.message}}
  gsPaint();gsNav();
}
async function gsDocRemove(p){
  try{await api('/api/getstarted/docs',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:p})});GS.st=await api('/api/getstarted')}catch(e){GS.msg.sources={ok:false,text:e.message}}
  gsPaint();gsNav();
}
// The nav counter is filled in at once, not only when the page is opened.
api('/api/getstarted').then(s=>{GS.st=GS.st||s;gsNav()}).catch(()=>{});
