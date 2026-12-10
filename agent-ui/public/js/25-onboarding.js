// QA Agents UI: Onboarding. Klasyczny skrypt: dzieli zakres globalny z innymi plikami z js/ (kolejność ładowania jest istotna).
/* ---------- Onboarding: the app reads the connected sources and writes what the agents need to know about the product (server side: lib/onboarding.js) ---------- */
const OB={d:null,sel:null,timer:null,sig:''};
const OB_DEPTH=[['quick','Quick','About 40 documents. Cheapest, good for a first look.'],['standard','Standard','About 90 documents. The usual choice.'],['deep','Deep','About 200 documents. For a large product; costs the most.']];
const OB_STEP_PILL={pending:['p-cancelled','Waiting'],running:['p-running','Running'],done:['p-done','Done'],failed:['p-failed','Failed'],cancelled:['p-cancelled','Stopped']};
const OB_NAMES={'services/map.md':'Service map (from the code)','product/architecture.md':'Services and how they work together','product/ui.md':'Screens','product/gaps.md':'What the sources do not say','product/overview.md':'Product overview','product/glossary.md':'Glossary','product/business-rules.md':'Business rules','product/test-flows.md':'Key flows and test data','product/known-defects.md':'Known defects and fragile areas','product/digest.md':'Briefing for every agent','lessons/confirmed-defects.md':'Confirmed defects','lessons/false-alarms.md':'False alarms'};
const obPill=s=>{const [c,l]=OB_STEP_PILL[s]||OB_STEP_PILL.pending;return `<span class="pill ${c}"><span class="d"></span>${l}</span>`};
const obName=p=>OB_NAMES[p]||(/^product\/service-/.test(p)?'Service: '+p.replace(/^product\/service-/,'').replace(/\.md$/,''):'')||p.replace(/^[a-z]+\//,'').replace(/\.new\.md$/,' (new draft)').replace(/\.md$/,'');

function obSourcesHtml(s){
  const chip=(ok,label,hint)=>`<span class="ob-src ${ok?'on':''}" title="${esc(hint)}"><span class="ob-dot"></span>${label}</span>`;
  return chip(s.jira,'Jira',s.jira?'Bugs, epics and stories are read':'Not connected')
    +chip(s.confluence,'Confluence',s.confluence?'Pages are read':'Not connected')
    +chip(s.repos>0,'Repositories'+(s.repos?' · '+s.repos:''),s.repos?'Code, READMEs and docs are read; the service map comes from the code':'None cloned')
    +chip(s.api,'API specification',s.api?'The application model is read':'Not imported')
    +chip(s.knowledge>0,'Knowledge files'+(s.knowledge?' · '+s.knowledge:''),'Your own documents in the knowledge folder');
}
function obRenderForm(){
  const d=OB.d;if(!d)return;
  const s=d.sources;
  const none=!(s.jira||s.confluence||s.repos>0||s.api||s.knowledge>0);
  $('#obSources').innerHTML=obSourcesHtml(s);
  $('#obNone').hidden=!none;
  const run=d.running;
  $('#obGo').disabled=run||none;$('#obScan').disabled=run||none;
  const cur=$('#obDepth').value||'standard';
  $('#obDepth').innerHTML=OB_DEPTH.map(([k,l])=>`<option value="${k}">${l}</option>`).join('');$('#obDepth').value=cur;
  $('#obDepthNote').textContent=(OB_DEPTH.find(x=>x[0]===$('#obDepth').value)||OB_DEPTH[1])[2];
  $('#obLlm').innerHTML=d.llm==='acp'?'Runs on your own agent. Slower than an API key.':'';
}
function obRenderProgress(){
  const d=OB.d,box=$('#obProgress');
  if(!d||!d.steps||!d.steps.length){box.hidden=true;return}
  box.hidden=false;
  const head=d.status==='running'?'Working…':d.status==='done'?(d.scanOnly?'Scan finished':'Finished'):d.status==='failed'?'Failed':d.status==='cancelled'?'Stopped':'';
  const scan=d.scan&&d.scanOnly?`<div class="ft-sub">${d.scan.docs} documents read (${esc(Object.entries(d.scan.counts||{}).map(([k,v])=>v+' '+k).join(', ')||'none')}).${d.scanOnly?` A full run would make about <b>${d.scan.estimatedCalls}</b> model calls.`:''}</div>`:'';
  box.querySelector('.panel-b').innerHTML=`<div class="ob-head"><b>${head}</b>${d.status==='running'?'<button class="btn sm danger" id="obStop">Stop</button>':''}<span class="grow"></span>${d.calls?`<span class="muted-note">${d.calls} model calls${d.costUsd?' · $'+d.costUsd.toFixed(2):''}</span>`:''}</div>
    ${d.error?`<div class="ft-warn">${esc(d.error)}</div>`:''}${scan}
    ${d.incremental?`<div class="ft-sub">Incremental: <b>${d.incremental.changed}</b> new or changed document${d.incremental.changed===1?'':'s'} read, ${d.incremental.unchanged} unchanged (${d.incremental.reusedFacts} fact${d.incremental.reusedFacts===1?'':'s'} kept)${d.incremental.removed?`, ${d.incremental.removed} gone`:''}${(d.outputs||[]).some(o=>o.unchanged)?` · ${(d.outputs||[]).filter(o=>o.unchanged).length} file(s) unchanged, not rewritten`:''}.</div>`:''}
    ${obServicesHtml(d)}
    ${d.steps.map(s=>`<div class="ft-row"><div class="ft-main"><b>${esc(s.label)}</b> ${obPill(s.status)}<div class="ft-sub">${esc(s.note||'')}</div></div></div>`).join('')}
    <details class="rv-raw"><summary>Log</summary><pre>${esc((d.log||[]).join('\n'))}</pre></details>`;
}
/* How old the newest document about a service is: knowledge that rests on old pages may be out of date. */
function obAge(ms){if(!ms)return '<span class="muted-note">–</span>';const d=Math.floor((Date.now()-ms)/864e5);const t=d<1?'today':d<2?'yesterday':d<60?d+' days ago':Math.round(d/30)+' months ago';return `<span class="${d>180?'ob-gap':''}" title="${esc(new Date(ms).toLocaleDateString())}">${t}</span>`}
const OB_KIND={ui:'UI',api:'API','ui+api':'UI + API',worker:'Worker',unknown:'?'};
function obServicesHtml(d){
  const m=d.map;if(!m||!m.names||!m.names.length)return'';
  const cov=new Map(((d.quality&&d.quality.coverage)||[]).map(r=>[r.service,r]));
  const rows=m.names.map(x=>{const c=cov.get(x.name);const gap=c&&c.missing.length?`<span class="ob-gap" title="No source says anything about ${esc(c.missing.join(', '))}">${c.missing.length} gap${c.missing.length>1?'s':''}</span>`:c?'<span class="ob-ok">covered</span>':'';
    return `<tr><td class="mono">${esc(x.name)}</td><td>${OB_KIND[x.kind]||esc(x.kind)}</td><td class="num">${x.screens||'–'}</td><td class="num">${x.endpoints||'–'}</td><td class="num">${c?c.facts:'–'}</td><td>${obAge(c&&c.newest)}</td><td>${gap}</td></tr>`}).join('');
  const f=d.facts||{};
  const q=[f.ungrounded?`${f.ungrounded} rejected as not in the sources`:'',f.refuted?`${f.refuted} removed as not what the source says`:'',f.reassigned?`${f.reassigned} moved to their own service`:'',d.quality&&d.quality.ungroundedLines?`${d.quality.ungroundedLines} unsupported line(s) removed`:''].filter(Boolean).join(' · ');
  return `<div class="ob-svc"><div class="ob-svc-h"><b class="tip-anchor">Services</b><span class="help">Read from the code: each repository or package is a service. Every fact is filed under exactly one of them, and a fact naming something its sources do not contain is thrown away. Newest source is the date of the latest Jira issue, Confluence page or knowledge file read about the service: older than half a year is marked.</span><span class="grow"></span><span class="muted-note">${m.edges} dependenc${m.edges===1?'y':'ies'}${q?' · '+esc(q):''}</span></div>
    <table class="ob-svc-t"><thead><tr><th>Service</th><th>Kind</th><th class="num">Screens</th><th class="num">Endpoints</th><th class="num">Facts</th><th class="tip-anchor">Newest source</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <details class="ob-map" id="obMap"><summary>Map Jira components, labels and Confluence pages to services</summary><p class="help">Documents are filed under a service by the names they mention. Where a Jira component, a label, a Confluence space or page title, or a knowledge folder means one service, say so here once: it wins over the guess. Changed documents are read again on the next run.</p>
      <textarea id="obMapText" rows="5" class="mono" placeholder="Payments = billing-api&#10;checkout-ui = web-shop&#10;SHOP = web-shop"></textarea>
      <div class="hint" id="obMapHint"></div><div class="ob-acts"><button class="btn sm" type="button" id="obMapSave">Save mapping</button></div></details></div>`;
}
/* The team's mapping: one "name = service" per line (lib/onboarding.js saveMapping). */
async function obMapLoad(){
  try{const r=await api('/api/onboarding/mapping');$('#obMapText').value=Object.entries(r.mapping).map(([k,v])=>k+' = '+v).join('\n');$('#obMapHint').textContent='Services: '+r.services.join(', ')}catch(e){$('#obMapHint').textContent=e.message}
}
async function obMapSave(){
  const mapping={},bad=[];
  $('#obMapText').value.split('\n').map(l=>l.trim()).filter(Boolean).forEach(l=>{const i=l.lastIndexOf('=');if(i<1)bad.push(l);else mapping[l.slice(0,i).trim()]=l.slice(i+1).trim()});
  if(bad.length){toast('Write each line as: name = service ('+bad[0]+')','err');return}
  try{await api('/api/onboarding/mapping',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({mapping})});toast('Mapping saved. It applies on the next run.');obMapLoad()}catch(e){toast(e.message,'err')}
}
function obRenderFiles(){
  const d=OB.d,box=$('#obFiles');if(!d)return;
  const fs_=d.files||[];
  if(!fs_.length){box.innerHTML='<div class="list-empty">Nothing yet.</div>';$('#obView').hidden=true;return}
  box.innerHTML=fs_.map(f=>`<div class="item ${f.path===OB.sel?'on':''}" data-obf="${esc(f.path)}"><div class="top"><span class="tk">${esc(obName(f.path))}</span><span class="rv-kind">${f.generated?'generated':'edited by you'}</span></div><small>${esc(f.path)} · ${(f.bytes/1024).toFixed(1)} KB · ${new Date(f.modified).toLocaleString()}</small></div>`).join('');
}
async function obOpen(p){
  OB.sel=p;obRenderFiles();
  try{const r=await api('/api/onboarding/file?path='+encodeURIComponent(p));$('#obView').hidden=false;$('#obViewTitle').textContent=obName(p);$('#obViewText').textContent=r.text}catch(e){toast(e.message,'err')}
}
async function obRefresh(force){
  let d;try{d=await api('/api/onboarding')}catch(_){return}
  const sig=JSON.stringify([d.status,d.steps,d.log&&d.log.length,d.calls,(d.files||[]).map(f=>f.path+f.modified),d.sources,d.llm]);
  OB.d=d;
  if(force||sig!==OB.sig){const was=OB.sig;OB.sig=sig;obRenderForm();obRenderProgress();obRenderFiles();if(was&&!d.running)obFactsLoad()}
}
async function loadOnboarding(){await obRefresh(true);obPoll();obFactsLoad()}
function obPoll(){
  clearTimeout(OB.timer);
  if($('#view-onboarding').hidden)return;
  OB.timer=setTimeout(async()=>{if(!document.hidden)await obRefresh(false);obPoll()},OB.d&&OB.d.running?1500:8000);
}
async function obStart(scanOnly){
  $('#obErr').textContent='';
  try{await post('/api/onboarding/start',{depth:$('#obDepth').value,language:$('#obLang').value,scanOnly,full:$('#obFull').checked});OB.sig='';await obRefresh(true)}
  catch(e){$('#obErr').textContent=e.message}
}
$('#obGo').onclick=()=>obStart(false);
$('#obScan').onclick=()=>obStart(true);
$('#obDepth').addEventListener('input',obRenderForm);
$('#obProgress').addEventListener('toggle',e=>{if(e.target.id==='obMap'&&e.target.open)obMapLoad()},true);
$('#obProgress').onclick=async e=>{if(e.target.closest('#obMapSave')){obMapSave();return}if(e.target.closest('#obStop')){try{await post('/api/onboarding/stop',{})}catch(err){toast(err.message,'err')}await obRefresh(true)}};
$('#obFiles').onclick=e=>{const it=e.target.closest('[data-obf]');if(it)obOpen(it.dataset.obf)};

/* People check the facts of the last run: true or wrong (lib/onboarding.js factsList, reviewFact). */
const OBF={offset:0,t:null};
const OBF_TYPE={purpose:'Purpose',module:'Module',screen:'Screen',actor:'Actor',term:'Term',rule:'Rule',flow:'Flow',integration:'Integration',defect:'Defect',risk:'Risk',env:'Environment'};
function obFactsStats(st){return st&&st.reviewed?`${st.reviewed} checked by people · ${Math.round(st.share*100)}% true · ${st.wrong} wrong, left out`:'None checked yet'}
async function obFactsLoad(){
  const qs=new URLSearchParams(/** @type {any} */ ({service:$('#obFactsSvc').value,state:$('#obFactsState').value,q:$('#obFactsQ').value,offset:OBF.offset,limit:30}));
  let r;try{r=await api('/api/onboarding/facts?'+qs)}catch(e){$('#obFacts').innerHTML=`<div class="chk bad">${esc(e.message)}</div>`;return}
  const panel=$('#obFactsPanel');panel.hidden=!r.services.length&&!r.total&&!r.stats.reviewed;
  const sel=$('#obFactsSvc'),cur=sel.value;sel.innerHTML='<option value="">All</option>'+r.services.map(x=>`<option ${x===cur?'selected':''}>${esc(x)}</option>`).join('');
  $('#obFactsStats').textContent=obFactsStats(r.stats);
  const rows=r.facts.map(f=>`<div class="ft-item" data-fact="${f.id}"><div class="ft-main"><div class="ft-tags"><span class="rv-kind">${esc(OBF_TYPE[f.type]||f.type)}</span>${f.service?`<span class="ft-tag mono">${esc(f.service)}</span>`:''}${f.src.length?`<span class="ft-tag" title="Sources of the last run">${esc(f.src.join(', '))}</span>`:''}</div><div>${esc(f.text)}</div></div>
    <div class="seg"><button data-v="true" class="${f.review==='true'?'on':''}">True</button><button data-v="wrong" class="${f.review==='wrong'?'on':''}">Wrong</button></div></div>`).join('');
  const more=r.total>OBF.offset+r.facts.length;
  $('#obFacts').innerHTML=(rows||'<div class="list-empty">No fact here.</div>')+`<div class="ob-acts"><span class="muted-note">${r.total?`${OBF.offset+1}–${OBF.offset+r.facts.length} of ${r.total}`:''}</span>${OBF.offset?'<button class="btn sm" type="button" data-obf-page="-1">Previous</button>':''}${more?'<button class="btn sm" type="button" data-obf-page="1">Next</button>':''}</div>`;
}
$('#obFacts').onclick=async e=>{
  const pg=e.target.closest('[data-obf-page]');if(pg){OBF.offset=Math.max(0,OBF.offset+30*Number(pg.dataset.obfPage));obFactsLoad();return}
  const b=e.target.closest('[data-v]'),row=e.target.closest('[data-fact]');if(!b||!row)return;
  const v=b.classList.contains('on')?'':b.dataset.v;
  try{const r=await post('/api/onboarding/facts/'+row.dataset.fact,{verdict:v});row.querySelectorAll('[data-v]').forEach(x=>x.classList.toggle('on',x.dataset.v===r.review));$('#obFactsStats').textContent=obFactsStats(r.stats)}catch(err){toast(err.message,'err')}
};
['obFactsSvc','obFactsState'].forEach(id=>$('#'+id).addEventListener('change',()=>{OBF.offset=0;obFactsLoad()}));
$('#obFactsQ').addEventListener('input',()=>{clearTimeout(OBF.t);OBF.t=setTimeout(()=>{OBF.offset=0;obFactsLoad()},250)});
