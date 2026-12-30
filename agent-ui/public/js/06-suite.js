// QA Agents UI: suite. Klasyczny skrypt: wszystkie pliki z js/ dzielą jeden zakres globalny i ładują się po kolei (kolejność jest istotna).
/* ---------- test suite: pick tests from the repo and run them ---------- */
const SU={hist:null,outOpen:false,tests:[],last:{},held:[],sel:new Set(),closed:new Set(),q:'',marker:'',status:'',run:null,view:null,editing:null,poll:null,error:null,loaded:false};
const suAgo=t=>{if(!t)return '';const s=Math.max(0,Math.round((Date.now()-t)/1000));return s<60?'just now':s<3600?Math.round(s/60)+' min ago':s<86400?Math.round(s/3600)+' h ago':Math.round(s/86400)+' d ago'};
const suOutcome=id=>{
  const live=SU.run&&(SU.run.status==='running'||SU.run.status==='cancelling')?SU.run.results[id]:null;
  if(live)return {o:live,live:true};
  const l=SU.last[id];return l?{o:l.outcome,at:l.at}:{o:null};
};
const suRunning=()=>SU.run&&(SU.run.status==='running'||SU.run.status==='cancelling');
const suShort=id=>id.replace(/^tests\//,'');
function suVisible(t){
  if(SU.q){const q=SU.q.toLowerCase();if(!(t.file+' '+t.name+' '+t.param).toLowerCase().includes(q))return false}
  if(SU.marker&&!t.markers.includes(SU.marker))return false;
  if(SU.status){const o=suOutcome(t.id).o;
    if(SU.status==='passed'&&o!=='passed')return false;
    if(SU.status==='failed'&&o!=='failed'&&o!=='error')return false;
    if(SU.status==='notrun'&&o)return false}
  return true;
}
async function loadSuite(){
  try{
    const d=await api('/api/suite');
    SU.tests=d.tests||[];SU.last=d.last||{};SU.held=d.quarantine||[];SU.error=d.error||null;SU.loaded=true;
    const ids=new Set(SU.tests.map(t=>t.id));[...SU.sel].forEach(i=>{if(!ids.has(i))SU.sel.delete(i)});
    if(d.run&&(d.run.status==='running'||d.run.status==='cancelling')){await suPoll(true)}
    else if(!SU.run){const r=await api('/api/suite/run');SU.run=r.run}
  }catch(e){SU.error=e.message}
  renderSuite();suLoadHist();
}

/* ---------- Autotests: Write / Smoke / System / Suite runner ---------- */
/* One tab, four phases of the ISTQB flow this app's own autotest suite follows: Write is test
   implementation (turning a designed case into a script, already tagged with its ISTQB level —
   SMOKE/INTEGRATION/SYSTEM — by the writing agent, see pytest.ini); Smoke and System are each a
   fixed, named pack you run in full, not a cherry-picked selection (that's what makes a smoke pack
   a build-verification gate rather than just "some tests"); Suite runner is the general-purpose
   picker behind both, and behind any ad-hoc regression run. */
let AT_SUB='write';
const AT_SUB_DESC={
  write:'Describe a test case and the agent writes it as an automated test with the correct level marker.',
  smoke:'A short set of checks that confirms the environment is ready for testing. Run it after every new build.',
  system:'End to end tests of the complete system. Run them before a release to confirm that everything still works together.',
  suite:'Select and run any test from the repository.',
  report:'How healthy the suite is: pass rate, unstable tests, failures to investigate and what to improve next.',
};
const PACKS={
  SMOKE:{listId:'#smList',goId:'#smGo',countId:'#smCount',detailId:'#smDetail',nbId:'#nb-smoke',label:'smoke'},
  SYSTEM:{listId:'#sysList',goId:'#sysGo',countId:'#sysCount',detailId:'#sysDetail',nbId:'#nb-system',label:'system'},
};
function atSetSub(sub){
  if(!['write','smoke','system','suite','report'].includes(sub))sub='write';
  AT_SUB=sub;
  document.querySelectorAll('#atSub [data-s]').forEach(b=>{const on=b.dataset.s===sub;b.classList.toggle('on',on);b.setAttribute('aria-selected',String(on))});
  document.querySelectorAll('#view-autotest .at-pane').forEach(el=>{el.hidden=el.dataset.pane!==sub});
  /* What each pane does is the tooltip of its tab, not a line of text under the tabs. */
  document.querySelectorAll('.at-tabs [data-s]').forEach(b=>{if(AT_SUB_DESC[b.dataset.s])b.title=AT_SUB_DESC[b.dataset.s]});
  try{history.replaceState(null,'','#autotest/'+sub)}catch(e){}
  if(sub==='write')return;
  if(sub==='report'){loadHealth();return}
  if(!SU.loaded){loadSuite();return} // loadSuite()'s own renderSuite() call reaches atRefreshActivePane()
  atRefreshActivePane();
}
$('#atSub').onclick=e=>{const b=e.target.closest('[data-s]');if(b)atSetSub(b.dataset.s)};

/** Whatever Smoke/System/Suite-runner pane is on screen right now, repainted — the one place both
   loadSuite() and the run-status poller go through, so none of the three drifts out of sync with
   a run that finished, or with a fresh test list. */
function atRefreshActivePane(){
  if(!SU.loaded||$('#view-autotest').hidden)return;
  if(AT_SUB==='smoke')renderPack('SMOKE');
  else if(AT_SUB==='system')renderPack('SYSTEM');
  else if(AT_SUB==='suite'){renderSuiteList();renderSuiteDetail()}
}
const suPackTests=marker=>SU.tests.filter(t=>t.markers.includes(marker));
const suPackFiles=marker=>[...new Set(suPackTests(marker).map(t=>t.file))];
function renderPack(marker){
  const p=PACKS[marker];if(!p)return;
  const tests=suPackTests(marker);
  $(p.countId).textContent=tests.length?tests.length+' test'+(tests.length===1?'':'s'):'';
  const box=$(p.listId);
  if(!tests.length){
    box.innerHTML=`<div class="muted-note">No test is tagged <span class="mono">@pytest.mark.${marker}</span> yet. ${marker==='SMOKE'?'Smoke tests are stored in the smoke folder.':'UI tests are system tests by default. Write one in the Write tab.'}</div>`;
  }else{
    const byFile=new Map();
    tests.forEach(t=>{if(!byFile.has(t.file))byFile.set(t.file,[]);byFile.get(t.file).push(t)});
    box.innerHTML=[...byFile.entries()].map(([file,ts])=>`<div class="su-file"><div class="su-row su-fl"><span class="mono">${esc(file.split('/').pop())}</span><span class="su-n">${ts.length}</span></div>`
      +ts.map(t=>`<div class="su-row su-t"><span class="su-body"><span class="su-nm">${esc(t.name.replace(/^test_/,'').replace(/_/g,' '))}${t.param?`<span class="su-pm mono">[${esc(t.param)}]</span>`:''}</span><span class="su-meta">${suDot(t.id)}</span></span></div>`).join('')
      +'</div>').join('');
  }
  const go=$(p.goId);
  go.disabled=!tests.length||suRunning();
  go.innerHTML=suRunning()?ico('play',13)+' Running…':ico('play',13)+` Run ${p.label} pack`+(tests.length?` (${tests.length})`:'');
  go.onclick=()=>{if(suRunning())return;const files=suPackFiles(marker);if(files.length)suStart(files)};
  $(p.detailId).innerHTML=suRunBlock(SU.run,p.label[0].toUpperCase()+p.label.slice(1)+' pack — latest run',false);
  const cancelBtn=$(p.detailId).querySelector('#suCancel');
  if(cancelBtn)cancelBtn.onclick=()=>api('/api/suite/cancel',{method:'POST'}).then(()=>suPoll(false)).catch(e=>toast(e.message,'bad'));
  const nb=$(p.nbId);
  if(nb)nb.hidden=!(suRunning()&&(SU.run.targets||[]).some(t=>suPackFiles(marker).includes(t)));
}
function suGroups(){
  const folders=new Map();
  for(const t of SU.tests.filter(suVisible)){
    const parts=t.file.split('/');const folder=parts.length>2?parts.slice(1,-1).join('/'):'(root)';
    if(!folders.has(folder))folders.set(folder,new Map());
    const f=folders.get(folder);if(!f.has(t.file))f.set(t.file,[]);f.get(t.file).push(t);
  }
  return folders;
}
function suCheck(ids){const n=ids.filter(i=>SU.sel.has(i)).length;return n===0?'':n===ids.length?'checked':'part'}
const suBox=(key,ids,label)=>{const c=suCheck(ids);return `<input type="checkbox" class="su-cb" data-ids="${esc(key)}" ${c==='checked'?'checked':''} data-part="${c==='part'?1:0}" aria-label="${esc(label)}">`};
function suDot(id){
  const x=suOutcome(id);
  const cls=x.o==='passed'?'ok':x.o==='failed'||x.o==='error'?'bad':x.o==='flaky'?'warn':x.o?'mut':'none';
  const txt=x.live?(x.o==='passed'?'passed':x.o):x.o?(x.o==='passed'?'passed':x.o)+' · '+suAgo(x.at):'not run';
  return `<span class="su-st ${cls}"><i></i>${esc(txt)}</span>`;
}
function renderSuiteList(){
  const box=$('#suTree');if(!box)return;
  if(!SU.loaded){box.innerHTML='<div class="sk"></div><div class="sk"></div>';return}
  const groups=suGroups();
  const allMarkers=[...new Set(SU.tests.flatMap(t=>t.markers))].sort();
  const ms=$('#suMarker');const cur=SU.marker;
  ms.innerHTML='<option value="">Any marker</option>'+allMarkers.map(m=>`<option ${m===cur?'selected':''}>${esc(m)}</option>`).join('');
  let h='';
  if(SU.error)h+=`<div class="chk bad" style="margin-bottom:10px">${esc(SU.error)}</div>`;
  if(!groups.size)h+=`<div class="muted-note">${SU.tests.length?'No test matches the filter.':'There are no tests in autotests/ yet.'}</div>`;
  for(const [folder,files] of groups){
    const fIds=[...files.values()].flat().map(t=>t.id);const fk='d:'+folder;
    h+=`<div class="su-folder"><div class="su-row su-fh">${suBox(fk,fIds,folder)}<button class="su-tg" data-tg="${esc(fk)}">${SU.closed.has(fk)?'▸':'▾'} ${esc(folder)}</button><span class="su-n">${fIds.length}</span></div>`;
    if(!SU.closed.has(fk))for(const [file,tests] of files){
      const ids=tests.map(t=>t.id);const k='f:'+file;
      h+=`<div class="su-file"><div class="su-row su-fl">${suBox(k,ids,file)}<button class="su-tg" data-tg="${esc(k)}" title="${esc(file)}">${SU.closed.has(k)?'▸':'▾'} <span class="mono">${esc(file.split('/').pop())}</span></button><span class="su-n">${tests.length}</span>
        <button class="su-lnk" data-run-file="${esc(file)}" title="Run this file now"${suRunning()?' disabled':''}>Run</button><button class="su-lnk" data-edit="${esc(file)}">Edit</button></div>`;
      if(!SU.closed.has(k))for(const t of tests){
        h+=`<label class="su-row su-t" title="${esc(t.id)}"><input type="checkbox" class="su-cb" data-ids="t:${esc(t.id)}" ${SU.sel.has(t.id)?'checked':''}>
          <span class="su-body"><span class="su-nm">${esc(t.name.replace(/^test_/,'').replace(/_/g,' '))}${t.param?`<span class="su-pm mono">[${esc(t.param)}]</span>`:''}</span>
          <span class="su-meta">${suDot(t.id)}${t.markers.map(m=>`<span class="su-mk">${esc(m)}</span>`).join('')}</span></span></label>`;
      }
      h+='</div>';
    }
    h+='</div>';
  }
  box.innerHTML=h;
  box.querySelectorAll('input[data-part="1"]').forEach(i=>{i.indeterminate=true});
  const vis=SU.tests.filter(suVisible).length;
  $('#suCount').textContent=SU.sel.size+' selected · '+vis+' of '+SU.tests.length+' shown';
  const nbs=$('#nb-suiterun');if(nbs){nbs.hidden=!suRunning();nbs.textContent=suRunning()?1:''}
  const go=$('#suGo');go.disabled=!SU.sel.size||suRunning();
  go.innerHTML=suRunning()?ico('play',13)+' Running…':ico('play',13)+' Run selected'+(SU.sel.size?' ('+SU.sel.size+')':'');
}
function suIdsOf(key){
  if(key.startsWith('t:'))return [key.slice(2)];
  if(key.startsWith('f:'))return SU.tests.filter(t=>t.file===key.slice(2)&&suVisible(t)).map(t=>t.id);
  const folder=key.slice(2);return SU.tests.filter(t=>suVisible(t)&&(t.file.split('/').slice(1,-1).join('/')||'(root)')===folder).map(t=>t.id);
}
/* Whole files go as the file path, so a big selection stays short and pytest runs it as it is on disk. */
function suTargets(){
  const out=[];const byFile=new Map();
  SU.tests.forEach(t=>{if(!byFile.has(t.file))byFile.set(t.file,[]);byFile.get(t.file).push(t.id)});
  for(const [file,ids] of byFile){
    const picked=ids.filter(i=>SU.sel.has(i));
    if(!picked.length)continue;
    if(picked.length===ids.length)out.push(file);else out.push(...picked);
  }
  return out;
}
async function suStart(targets){
  try{
    await api('/api/suite/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({targets})});
    SU.view=null;SU.editing=null;SU.run={status:'running',results:{},messages:{},output:'',total:null,startedAt:Date.now(),targets};
    renderSuite();suPoll(false);
  }catch(e){toast(e.message,'bad')}
}
async function suPoll(once){
  if(SU.poll){clearTimeout(SU.poll);SU.poll=null}
  try{
    const d=await api('/api/suite/run');SU.run=d.run;
    const nb=$('#nb-suiterun');if(nb){nb.hidden=!suRunning();nb.textContent=suRunning()?1:'';}
    /* Karta Autotests zamknięta (albo inny jej subtab): nie przebudowujemy drzewa; po powrocie loadSuite()/atSetSub() odświeży wszystko. */
    const paneHidden=$('#view-autotest').hidden||AT_SUB==='write';
    if(!paneHidden){
      const frame=SU.run?SU.run.status+'|'+Object.keys(SU.run.results||{}).length+'|'+(SU.run.output||'').length:'';
      if(frame!==SU.frame){SU.frame=frame;atRefreshActivePane()}
    }
    if(suRunning()){SU.poll=setTimeout(()=>suPoll(false),document.hidden||paneHidden?5000:1500);return}
    if(!once){await loadSuite()}
  }catch(e){SU.poll=setTimeout(()=>suPoll(false),3000)}
}
function suRunBlock(r,title,past){
  if(!r)return '<div class="muted-note">Nothing has been run yet. Tick some tests on the left and press Run selected.</div>';
  const res=r.results||{};const ids=Object.keys(res);
  const passed=ids.filter(i=>res[i]==='passed').length,failed=ids.filter(i=>res[i]==='failed'||res[i]==='error').length,flaky=ids.filter(i=>res[i]==='flaky').length;
  const running=!past&&(r.status==='running'||r.status==='cancelling');
  /* The quarantine is the one of today, so an older run is shown without it. */
  const held=past?[]:SU.held,heldOf=i=>held.find(x=>x.id===i||x.id===i.split('::')[0]);
  const quiet=ids.filter(i=>(res[i]==='failed'||res[i]==='error')&&heldOf(i)),known=quiet.filter(i=>heldOf(i).defect);
  const fixed=running?[]:held.filter(x=>x.defect&&x.passing&&ids.some(i=>heldOf(i)===x));
  const total=r.total||null;
  const pct=total?Math.min(100,Math.round(ids.length/total*100)):null;
  const state=running?(r.status==='cancelling'?'Cancelling…':'Running'):r.status==='cancelled'?'Cancelled':r.status==='failed'?'Failed':failed>quiet.length?'Finished with failures':quiet.length?'Passed, except the quarantine':flaky?'Passed, with unstable tests':'All passed';
  const cls=running?'':failed>quiet.length||r.status==='failed'?'bad':r.status==='cancelled'?'':quiet.length?'warn':'ok';
  let h=`<div class="sec-head"><h4>${esc(title)}</h4><span class="tag-s">${esc(state)}</span><span class="grow"></span>`
    +(running?'<button class="btn sm danger" id="suCancel">Cancel</button>':'')+`</div>`
    +`<div class="chk ${cls}${!failed&&flaky&&!running?' warn':''}"><b>${passed} passed, ${failed} failed${quiet.length?` (${quiet.length} in quarantine)`:''}${flaky?`, ${flaky} flaky`:''}</b>${total?` · ${ids.length} of ${total} done`:` · ${ids.length} done`}`
    +(r.finishedAt?` · ${Math.max(1,Math.round((r.finishedAt-r.startedAt)/1000))} s`:running?' · running…':'')
    +(flaky&&!running?`<div style="margin-top:6px">Flaky: failed, then passed when run again alone. Not counted as passed: it depends on timing, order or data left by another test.</div>`:'')
    +(running&&r.note?`<div style="margin-top:6px">${esc(r.note)}</div>`:'')
    +(r.paced&&!running?`<div style="margin-top:6px">${r.paced} test${r.paced>1?'s were':' was'} refused first for the pace of the run (HTTP 429, too many requests) and ran again after a wait.</div>`:'')
    +(quiet.length&&!running?`<div style="margin-top:6px">${known.length===quiet.length?`${quiet.length===1?'The test':'The tests'} in quarantine fail${quiet.length===1?'s':''} because of a known defect`:`Tests in quarantine fail for reasons you already know`}: that does not turn a push red.</div>`:'')
    +(fixed.length?`<div class="su-fixed" style="margin-top:6px"><b>${fixed.length} test${fixed.length===1?'':'s'} of a known defect pass${fixed.length===1?'es':''} now: the defect looks fixed.</b> Release ${fixed.length===1?'it':'them'} from quarantine, so that a later failure counts again. <button class="btn sm" type="button" data-su-release="${esc(fixed.map(x=>x.id).join('\n'))}">Release</button></div>`:'')
    +(r.error?`<div style="margin-top:6px">${esc(r.error)}</div>`:'')
    +(pct!==null&&running?`<div class="su-bar"><i style="width:${pct}%"></i></div>`:'')+'</div>';
  if(ids.length){
    h+='<ul class="su-res">'+ids.sort((a,b)=>Number(res[a]==='passed')-Number(res[b]==='passed')).map(i=>{
      const o=res[i];const bad=o==='failed'||o==='error';const msg=(r.messages||{})[i],q=bad&&heldOf(i);
      return `<li><div class="su-rh"><span class="tg ${o==='passed'?'ok':bad?'bad':o==='flaky'?'warn':''}">${esc(o.toUpperCase())}</span>${q?`<span class="tg" title="${esc(q.reason||'')}">${q.defect?'KNOWN DEFECT':'QUARANTINED'}</span>`:''}<span class="mono">${esc(suShort(i))}</span></div>`
        +((bad||o==='flaky')&&msg?`<details ${bad?'open':''}><summary>why it failed</summary><pre>${esc(msg)}</pre></details>`:'')+'</li>';
    }).join('')+'</ul>';
  }
  if(r.output)h+=`<details class="su-out" ${SU.outOpen?'open':''}><summary>pytest output</summary><pre>${esc(r.output.slice(-12000))}</pre></details>`;
  return h;
}
async function renderSuiteDetail(){
  const box=$('#sDetail');if(!box)return;
  if(SU.editing){
    const e=SU.editing;
    box.innerHTML=`<div class="panel-b"><div class="sec-head"><h4>Edit <span class="mono">${esc(e.path)}</span></h4><span class="grow"></span><button class="btn sm" id="suEdCancel">Close</button></div>
      <textarea id="suEd" class="su-ed mono" spellcheck="false">${esc(e.content)}</textarea>
      <div class="stg-act" style="margin-top:10px"><button class="btn" id="suEdSave">${ico('check',13)} Save</button><span class="stg-note" style="margin:0">The file is saved only if pytest can still collect the tests. Otherwise it stays as it was.</span></div>
      <div id="suEdErr"></div></div>`;
    $('#suEdCancel').onclick=()=>{SU.editing=null;renderSuiteDetail()};
    $('#suEdSave').onclick=async()=>{
      const b=$('#suEdSave');b.disabled=true;$('#suEdErr').innerHTML='';
      try{await api('/api/suite/file',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({path:e.path,content:$('#suEd').value})});
        toast('Saved '+e.path);e.content=$('#suEd').value;await loadSuite()}
      catch(err){$('#suEdErr').innerHTML=`<div class="chk bad" style="margin-top:10px">${esc(err.message)}</div>`}
      b.disabled=false;
    };
    return;
  }
  let h='<div class="panel-b">';
  h+=SU.view?`<div style="margin-bottom:10px"><button class="btn sm" id="suBack">← Back to the latest run</button></div>`+suRunBlock(SU.view,'Run from '+new Date(SU.view.startedAt).toLocaleString(),true)
    :suRunBlock(SU.run,suRunning()?'Current run':'Latest run',false);
  { const r=SU.view||(!suRunning()&&SU.run); if(r&&r.id&&r.finishedAt){
    const tmr=typeof TM!=='undefined'?TM:{};
    h+=`<div class="su-export"><span class="tip-anchor su-exp-l">Results elsewhere</span><p class="help">JUnit XML is imported by Xray, TestRail, Zephyr, Azure Test Plans and CI servers. To send it in one click, set them up under Sources &gt; Test management.</p><a class="btn sm" href="/api/suite/history/${encodeURIComponent(r.id)}/junit" download>JUnit XML</a>${tmr.xray&&tmr.xray.ready?`<button class="btn sm" data-su-exp="xray" data-run="${esc(r.id)}">Send to Xray</button>`:''}${tmr.testrail&&tmr.testrail.ready?`<button class="btn sm" data-su-exp="testrail" data-run="${esc(r.id)}">Send to TestRail</button>`:''}${tmr.zephyr&&tmr.zephyr.ready?`<button class="btn sm" data-su-exp="zephyr" data-run="${esc(r.id)}">Send to Zephyr</button>`:''}<span class="su-exp-out"></span></div>`; } }
  h+='<div class="sec-head" style="margin-top:22px"><h4>History</h4><span class="sec-meta">last 30 runs</span></div><div id="suHist"><div class="muted-note">Loading…</div></div></div>';
  box.innerHTML=h;
  if($('#suCancel'))$('#suCancel').onclick=()=>api('/api/suite/cancel',{method:'POST'}).then(()=>suPoll(false)).catch(e=>toast(e.message,'bad'));
  if($('#suBack'))$('#suBack').onclick=()=>{SU.view=null;renderSuiteDetail()};
  box.querySelectorAll('[data-su-exp]').forEach(b=>b.onclick=async()=>{const out=box.querySelector('.su-exp-out');b.disabled=true;out.textContent='Sending…';
    try{const r=await post('/api/suite/history/'+encodeURIComponent(b.dataset.run)+'/export',{to:b.dataset.suExp});
      out.innerHTML=r.to==='xray'?`Test Execution ${r.url?`<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.key)}</a>`:esc(r.key||'created')}`
        :r.to==='zephyr'?`Test cycle ${r.url?`<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.key)}</a>`:esc(r.key||'created')}`
        :`TestRail run <a href="${esc(r.url)}" target="_blank" rel="noopener">R${esc(r.runId)}</a>: ${r.sent} result(s)${r.unmapped.length?`, ${r.unmapped.length} test(s) without a case id not sent`:''}`}
    catch(err){out.textContent=err.message}b.disabled=false});
  const so=box.querySelector('.su-out');if(so)so.addEventListener('toggle',()=>{SU.outOpen=so.open});
  suPaintHist();
}
async function suLoadHist(){try{SU.hist=await api('/api/suite/history')}catch(_){SU.hist=SU.hist||[]}suPaintHist()}
function suPaintHist(){
  const el=$('#suHist');if(!el)return;
  if(!SU.hist){el.innerHTML='<div class="muted-note">Loading…</div>';return}
  el.innerHTML=SU.hist.length?'<div class="su-hist">'+SU.hist.map(x=>`<button data-h="${esc(x.id)}"><span>${esc(new Date(x.startedAt).toLocaleString())}</span><span class="mono">${x.passed} passed · ${x.failed} failed</span><span class="su-n">${esc(x.status)}</span></button>`).join('')+'</div>':'<div class="muted-note">No runs yet.</div>';
  el.querySelectorAll('[data-h]').forEach(b=>b.onclick=async()=>{SU.view=await api('/api/suite/history/'+b.dataset.h);renderSuiteDetail()});
}
function renderSuite(){atRefreshActivePane()}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-su-release]');if(!b)return;
  b.disabled=true;
  try{for(const id of b.dataset.suRelease.split('\n'))await api('/api/suite/quarantine',{method:'DELETE',body:JSON.stringify({id})});toast('Released: their failures count again');await loadSuite()}
  catch(err){toast(err.message,'bad');b.disabled=false}
});
(function suiteInit(){
  const tree=$('#suTree');
  tree.addEventListener('change',e=>{
    const cb=e.target.closest('.su-cb');if(!cb)return;
    const ids=suIdsOf(cb.dataset.ids);
    ids.forEach(i=>cb.checked?SU.sel.add(i):SU.sel.delete(i));
    renderSuiteList();
  });
  tree.addEventListener('click',e=>{
    const tg=e.target.closest('[data-tg]');
    if(tg){const k=tg.dataset.tg;SU.closed.has(k)?SU.closed.delete(k):SU.closed.add(k);renderSuiteList();return}
    const rf=e.target.closest('[data-run-file]');
    if(rf){suStart([rf.dataset.runFile]);return}
    const ed=e.target.closest('[data-edit]');
    if(ed){api('/api/suite/file?path='+encodeURIComponent(ed.dataset.edit)).then(j=>{SU.editing=j;SU.view=null;renderSuiteDetail();scrollTo(0,0)}).catch(err=>toast(err.message,'bad'))}
  });
  $('#suQ').oninput=debounce(e=>{SU.q=e.target.value;renderSuiteList()});
  $('#suMarker').onchange=e=>{SU.marker=e.target.value;renderSuiteList()};
  $('#suStatus').onchange=e=>{SU.status=e.target.value;renderSuiteList()};
  $('#suAll').onclick=()=>{SU.tests.filter(suVisible).forEach(t=>SU.sel.add(t.id));renderSuiteList()};
  $('#suNone').onclick=()=>{SU.sel.clear();renderSuiteList()};
  $('#suFailed').onclick=()=>{SU.sel.clear();SU.tests.filter(t=>['failed','error'].includes(suOutcome(t.id).o)).forEach(t=>SU.sel.add(t.id));renderSuiteList()};
  $('#suGo').onclick=()=>{const t=suTargets();if(t.length)suStart(t)};
})();


/* ---------- Report: suite health from the run history (TAE: reporting and continuous improvement) ---------- */
async function loadHealth(){
  const box=$('#rpPane');
  if(!box.innerHTML)box.innerHTML='<div class="panel-b"><div class="sk"></div><div class="sk"></div></div>';
  try{renderHealth(await api('/api/suite/health'))}
  catch(e){box.innerHTML='<div class="panel-b"><div class="err">'+esc(e.message)+'</div></div>'}
}
const SU_KIND_SHORT={environment:'ENVIRONMENT',auth:'LOGIN',contract:'CONTRACT','test-code':'TEST CODE',assertion:'VALUE',unknown:''};
const suKind=(k,labels)=>SU_KIND_SHORT[k]?`<span class="tg${k==='assertion'||k==='contract'?' bad':k==='environment'||k==='auth'?' warn':''}" title="${esc((labels||{})[k]||'')}">${SU_KIND_SHORT[k]}</span> `:'';
function renderHealth(h){
  const box=$('#rpPane');
  if(!h.runs){
    box.innerHTML='<div class="panel-b">'+emptyBox('chart','No test runs yet','Run the Smoke pack, the System pack or any tests from the Suite runner. This page then shows how healthy the suite is.')+'</div>';
    return;
  }
  const kpi=(l,v,c='')=>`<div class="kpi"><div class="l">${l}</div><div class="v ${c}">${v}</div></div>`;
  const sc=h.score==null?'—':h.score, scc=h.score==null?'':h.score>=85?'ok':h.score>=60?'warn':'bad';
  const max=Math.max(1,...h.trend.map(t=>t.total));
  const bars=h.trend.map(t=>{
    const ph=Math.round((t.passed/max)*100), fh=Math.round((t.failed/max)*100);
    return `<div class="rp-bar" title="${esc(fmtFull(t.at))}: ${t.passed} passed, ${t.failed} failed${t.seconds!=null?', '+fmtSecs(t.seconds):''}"><span class="f" style="height:${fh}%"></span><span class="p" style="height:${ph}%"></span></div>`;
  }).join('');
  const short=id=>esc(id.replace(/^tests\//,''));
  const list=(items,fn,empty)=>items.length?`<div class="rp-list">${items.map(fn).join('')}</div>`:`<div class="muted-note">${empty}</div>`;
  const q=h.quarantine||[],QS=new Set(q.map(x=>x.id)),SG=new Map((h.suggestQuarantine||[]).map(x=>[x.id,x.why])),KL=h.kindLabels||{};
  const tips=[];
  const done=q.filter(x=>x.defect&&x.passing).length;
  if(done)tips.push(`<b>${done}</b> test${done===1?'':'s'} of a known defect pass${done===1?'es':''} now: the defect looks fixed. Release ${done===1?'it':'them'} from quarantine (below), so that a later failure counts again.`);
  if(SG.size)tips.push(`<b>${SG.size}</b> unstable test${SG.size===1?' is':'s are'} worth a quarantine (button below): ${SG.size===1?'it':'they'} would still run, without turning pushes red.`);
  const env=h.failingNow.filter(f=>f.kind==='environment'&&!f.quarantined).length;
  if(env)tips.push(`<b>${env}</b> failure${env===1?'':'s'} now ${env===1?'is':'are'} the environment not answering, not the product: check the environment before reading them as defects.`);
  if(h.flaky.length)tips.push(`<b>${h.flaky.length}</b> unstable test${h.flaky.length===1?'':'s'} pass and fail with no code change. Remove fixed waits, isolate the data they use or retry only the racing check.`);
  if(h.alwaysFailing.length)tips.push(`<b>${h.alwaysFailing.length}</b> test${h.alwaysFailing.length===1?'':'s'} failed in every run. Either the product has a defect (report it in the Bug registry) or the test is out of date.`);
  if(h.tests&&h.everRun<h.tests)tips.push(`<b>${h.tests-h.everRun}</b> of ${h.tests} tests were never run from this app. Run them in the Suite runner.`);
  const lv=h.levels.filter(l=>l.tests);
  if(h.tests&&!lv.some(l=>l.level==='SMOKE'))tips.push('No test is tagged <span class="mono">SMOKE</span>, so there is no quick check that the environment is ready.');
  if(!tips.length)tips.push('Nothing needs attention right now.');
  box.innerHTML=`<div class="panel-h"><h2>Suite health</h2><span class="meta-r">${h.runs} run${h.runs===1?'':'s'} in history</span></div>
  <div class="panel-b rp">
    <div class="kpis">
      ${kpi('Health score',sc,scc)}
      ${kpi('Last pass rate',h.lastPassRate==null?'—':h.lastPassRate+'%')}
      ${kpi('Unstable tests',h.flaky.length,h.flaky.length?'warn':'ok')}
      ${kpi('Always failing',h.alwaysFailing.length,h.alwaysFailing.length?'bad':'ok')}
      ${kpi('Failing now',h.failingNow.length,h.failingNow.length?'bad':'ok')}
      ${kpi('Tests run',h.tests?h.everRun+' / '+h.tests:'—')}
    </div>
    <div class="rp-cols">
      <div><h4>Results per run <span class="opt">oldest to newest</span></h4><div class="rp-chart">${bars}</div></div>
      <div><h4>By test level</h4>${lv.length?`<table class="dtbl"><thead><tr><th>Level</th><th class="r">Tests</th><th class="r">Passed</th><th class="r">Failed</th><th class="r">Not run</th></tr></thead><tbody>${lv.map(l=>`<tr><td>${l.level}</td><td class="r mono">${l.tests}</td><td class="r mono">${l.passed}</td><td class="r mono">${l.failed}</td><td class="r mono">${l.notRun}</td></tr>`).join('')}</tbody></table>`:'<div class="muted-note">No tests carry a level marker.</div>'}</div>
    </div>
    <h4>What to improve next</h4><ul class="rp-tips">${tips.map(t=>`<li>${t}</li>`).join('')}</ul>
    <h4>Failing now</h4>${list(h.failingNow,f=>`<div class="rp-row"><span class="mono">${short(f.id)}</span><span class="note wrap">${f.kind?suKind(f.kind,KL):''}${f.quarantined?`<span class="tg">${f.defect?'KNOWN DEFECT':'QUARANTINED'}</span> `:''}${esc(f.message||'')}</span></div>`,'Every test that ran last passed.')}
    <h4>Unstable tests</h4>${list(h.flaky,f=>`<div class="rp-row"><span class="mono">${short(f.id)}</span><span class="note">failed ${f.fails} of ${f.runs} runs, changed result ${f.flips} times</span>${QS.has(f.id)?'<span class="tg">QUARANTINED</span>':SG.has(f.id)?`<button class="btn sm" type="button" data-q-add="${esc(f.id)}" data-q-why="${esc(SG.get(f.id))}">Quarantine</button>`:''}</div>`,'No test changed its result between runs.')}
    <h4>Quarantine</h4><p class="help">A quarantined test still runs and its result is shown, but its failure does not turn a push red. Use it for a test that fails for reasons the change cannot cause (timing, shared data), and fix it soon: while it is here it protects nothing. A test saved for a known defect waits here until the defect is fixed.</p>
    ${list(q,x=>`<div class="rp-row"><span class="mono">${short(x.id)}</span><span class="note wrap">${x.passing?'<span class="tg ok">PASSES NOW</span> ':x.defect?'<span class="tg">KNOWN DEFECT</span> ':''}${esc(x.reason||'')}${x.at?' · since '+esc(fmtFull(x.at)):''}</span><button class="btn sm" type="button" data-q-del="${esc(x.id)}">Release</button></div>`,'No test is in quarantine.')}
  </div>`;
  box.querySelectorAll('[data-q-add]').forEach(b=>{b.onclick=async()=>{try{await api('/api/suite/quarantine',{method:'POST',body:JSON.stringify({id:b.dataset.qAdd,reason:b.dataset.qWhy})});toast('In quarantine: it still runs, but does not fail a push');loadHealth&&loadHealth()}catch(e){toast(e.message,'bad')}}});
  box.querySelectorAll('[data-q-del]').forEach(b=>{b.onclick=async()=>{try{await api('/api/suite/quarantine',{method:'DELETE',body:JSON.stringify({id:b.dataset.qDel})});toast('Released: its failures count again');loadHealth&&loadHealth()}catch(e){toast(e.message,'bad')}}});
}
