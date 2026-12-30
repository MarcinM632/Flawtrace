// QA Agents UI: staging. Klasyczny skrypt: wszystkie pliki z js/ dzielą jeden zakres globalny i ładują się po kolei (kolejność jest istotna).
/* ---------- autotests: what was saved, and does pytest accept it ---------- */
function savedBlock(m){
  if(m.agent!=='autotest'||m.status==='running')return '';
  const f=m.files||[],c=m.collect,v=m.verify;
  if(!f.length&&!v&&(!c||m.status==='failed'))return '';
  const st=m.staging&&m.staging.state;
  const head=st==='pending'?['Waiting in staging','not in autotests/ yet · nothing was committed or pushed']
    :st==='saved'?['Saved to autotests/',(m.staging.known||[]).length?m.staging.known.length+' of the tests cover a known defect and went to quarantine until it is fixed · nothing was committed or pushed':'locally · nothing was committed or pushed']
    :st==='discarded'?['Discarded','these files were never added to autotests/']
    :['Saved locally','autotests/ · nothing was committed or pushed'];
  let h='<div class="sec-head" style="margin-top:20px"><h4>'+head[0]+'</h4><span class="sec-meta">'+head[1]+'</span></div>';
  if(f.length)h+='<ul class="files">'+f.map(x=>'<li><span class="tg'+(x.status==='new'?' ok':'')+'">'+(x.status==='new'?'NEW':'CHANGED')+'</span><span class="mono">'+esc(x.path)+'</span></li>').join('')+'</ul>';
  if(c){
    const cls=c.ok===true?'ok':c.ok===false?'bad':'';
    h+='<div class="chk '+cls+'">'+(c.ok===true?'pytest accepts the new tests: ':c.ok===false?'':'')+esc(c.summary||'')+(c.detail?'<pre>'+esc(c.detail)+'</pre>':'')+'</div>';
  }
  if(v&&!m.stack){
    const lab={passed:'VERIFIED',flaky:'FLAKY',defect:'POSSIBLE DEFECT',failing:'FAILING',unverified:'NOT RUN'}[v.state]||v.state;
    const cls=v.state==='passed'?'ok':(v.state==='unverified'?'warn':'bad');
    const att=(v.attempts||[]).map(a=>a.blocked==='lint'?'<div class="at"><b>Code check before running:</b> '+a.failed+' problem'+(a.failed>1?'s':'')+', sent back to the agent'+(a.lint&&a.lint.length?'<ul class="lint">'+a.lint.map(x=>'<li class="mono">'+esc(x)+'</li>').join('')+'</ul>':'')+(a.note?'<div class="at-note">'+esc(enT(a.note))+'</div>':'')+'</div>'
      :'<div class="at"><b>'+(a.repeat?(a.only?'Repeat run, only the failed':'Repeat run, all tests'):a.only?'Run '+(a.round+1)+', only the '+(a.count||a.only.length)+' that failed':'Run '+(a.round+1))+':</b> '+a.passed+' passed, '+a.failed+' failed'+(a.paced?' ('+a.paced+' first refused for the pace, HTTP 429, and run again after a wait)':'')
      +(a.cases&&a.cases.length?'</div>'+a.cases.map(caseCard).join(''):(a.note?'<div class="at-note">'+esc(enT(a.note))+'</div>':'')+'</div>')).join('');
    h+='<div class="sec-head" style="margin-top:20px"><h4>Run on the environment</h4><span class="sec-meta">the app ran these tests itself'+((v.attempts||[]).some(a=>a.note)?' and sent failures back to the agent':'')+'</span></div>'
      +'<div class="chk '+cls+' vf"><b>'+lab+'</b> · '+esc(v.summary||'')+att+(v.output?'<details><summary>pytest output</summary><pre>'+esc(v.output)+'</pre></details>':'')+'</div>'
      +qualityBlock(v);
  }
  if(m.stack&&m.quality)h+=qualityBlock({lint:m.quality});
  if(st==='saved'&&f.length)h+='<div class="stg"><div class="stg-act"><button class="btn sm" data-ci-send="run" data-id="'+esc(m.id)+'" title="A new branch and a pull/merge request in your repository (set up in CI/CD)">Send to repository as PR</button></div></div>';
  if(!m.stack&&st==='pending')h+=mutationBlock(m);
  h+=tsRunBlock(m);
  if(st==='pending'){
    const proj=!!m.stack;
    const ok=proj?f.length>0:v&&v.state==='passed';
    const known=!proj&&v&&v.state==='defect'?(v.failing||[]).length:0;
    h+='<div class="stg"><div class="stg-act">'
      +(ok?'<button class="btn" id="stSave">'+ico('check',13)+' Save to repo</button>':'')
      +(known?'<button class="btn" id="stSaveKnown">'+ico('check',13)+' Save as tests of a known defect</button>':'')
      +(ok?'<button class="btn sm" data-ci-send="run" data-id="'+esc(m.id)+'" title="A new branch and a pull/merge request in your repository (set up in CI/CD)">Send to repository as PR</button>':'')
      +'<button class="btn sm" id="stDiscard">Discard</button></div>'
      +'<div class="stg-note">'+(ok?proj?(m.stack!=='ts-playwright'?'This is a ready project folder. The app does not run it, so run it yourself with the command above.':!m.testRun||TR_BUSY.includes(m.testRun.state)?'This is a ready project folder. Nobody has run it yet: run the tests on the page first.':m.testRun.state==='passed'?'The tests passed on the page.':'The last run on the page did not pass. Look at it before you save.')+' It is added to autotests/ only when you click Save.':'These tests passed twice on the environment. They are added to autotests/ only when you click Save.'
        :known?'Save them when the evidence above shows a real defect. '+(known===1?'The failing test goes':'The '+known+' failing tests go')+' to quarantine: '+(known===1?'it still runs, but its failure does':'they still run, but their failures do')+' not turn a push red. After the fix '+(known===1?'it passes':'they pass')+', and the Suite runner tells you to release '+(known===1?'it':'them')+'.'
        :'Only tests that pass on the environment can be saved, so there is no Save button for this result. Nothing was added to autotests/.')+'</div></div>';
  }
  return h;
}
/* What the app noticed in the code of the tests (no model) and how long the slowest ones took on the environment. */
function qualityBlock(v){
  const l=v.lint,slow=v.slow||[];
  const notes=l?[...(l.errors||[]),...(l.warnings||[])]:[];
  if(!notes.length&&!slow.length)return l?'<div class="chk ok"><b>Code check</b> · no sleeps, skips or swallowed assertions; every test has a scenario, one level and a check</div>':'';
  let h='<div class="chk '+(l&&l.errors&&l.errors.length?'bad':'warn')+'"><b>Code check</b> · '+(l&&l.errors&&l.errors.length?l.errors.length+' problem'+(l.errors.length>1?'s':''):'no blocking problems')+(l&&l.warnings&&l.warnings.length?', '+l.warnings.length+' note'+(l.warnings.length>1?'s':''):'');
  if(notes.length)h+='<ul class="lint">'+notes.map(x=>'<li><span class="tg'+(x.level==='error'?' bad':'')+'">'+(x.level==='error'?'PROBLEM':'NOTE')+'</span> <span class="mono">'+esc(x.file+(x.line?':'+x.line:''))+'</span> '+esc(x.message)+'</li>').join('')+'</ul>';
  if(slow.length)h+='<div class="at"><b>Slowest tests:</b> '+slow.map(x=>'<span class="mono">'+esc(String(x.test).split('::').pop())+'</span> '+x.seconds+' s').join(', ')+'. Fewer calls and waiting for a condition make a test faster, never fewer checks.</div>';
  return h+'</div>';
}
/* ---------- TypeScript Playwright project: run it on the page and see the evidence ---------- */
const TR_BUSY=['preparing','installing','running','stability'];
const TR_LABEL={preparing:'Preparing the project',installing:'Installing Playwright and the browser (only the first time, about a minute)',running:'Running the tests in a browser',stability:'Checking stability: running the passing tests again'};
function tsRunBlock(m){
  if(m.stack!=='ts-playwright'||m.status!=='done'||!(m.staging&&m.staging.state==='pending'))return '';
  const tr=m.testRun,busy=!!tr&&TR_BUSY.includes(tr.state);
  let h='<div class="sec-head wraps" style="margin-top:20px"><h4>Run on the page</h4><span class="sec-meta">the app runs the project itself and keeps screenshots, video and a trace of every test</span></div><div class="tr">';
  if(busy){
    h+='<div class="chk warn"><b>'+esc(TR_LABEL[tr.state])+'</b> · '+Math.max(0,Math.round((Date.now()-tr.startedAt)/1000))+' s'
      +(tr.tail?'<details><summary>output</summary><pre>'+esc(tr.tail)+'</pre></details>':'')+'</div>'
      +'<div class="stg-act"><button class="btn sm" id="trCancel">Cancel</button></div>';
  }else{
    const us=m.users||[];
    // Written from a description, not from a run on a page: the app does not know the page yet.
    if(!m.source||!m.url)h+='<input type="url" class="tr-page" id="trPage" aria-label="Address of the page" placeholder="Address of the page, e.g. https://test.example.com/login" autocomplete="off" spellcheck="false" value="'+esc(trPage.id===m.id?trPage.v:m.url||'')+'">';
    h+=loginRows('tr',us)+'<div class="hint">'+(us.length>1
      ?'Each login is given to the tests for this run only (E2E_USERNAME and E2E_PASSWORD, then E2E_USERNAME_2 and E2E_PASSWORD_2, in this order). It is not saved. Leave a visitor without a login empty.'
      :'Only if the page has a login. It is given to the tests as E2E_USERNAME and E2E_PASSWORD for this run only. It is not saved.')+'</div>';
    h+='<div class="stg-act"><button class="btn" id="trRun">'+ico('play',13)+' '+(tr?'Run again':'Run the test')+'</button></div>';
  }
  if(tr&&!busy){
    const ok=tr.state==='passed',cls=ok?'ok':tr.state==='failed'||tr.state==='error'?'bad':'warn';
    const s=tr.stats;
    h+='<div class="chk '+cls+'"><b>'+esc({passed:'PASSED',failed:'FAILED',flaky:'UNSTABLE',error:'DID NOT RUN',cancelled:'CANCELLED'}[tr.state]||tr.state)+'</b>'
      +(tr.stability&&tr.stability.checked&&ok?' · stable in '+(tr.stability.repeats+1)+' runs':'')
      +(s?' · '+s.passed+' passed, '+s.failed+' failed'+(s.flaky?', '+s.flaky+' flaky':'')+(s.skipped?', '+s.skipped+' skipped':''):'')
      +(tr.finishedAt?' · '+Math.round((tr.finishedAt-tr.startedAt)/1000)+' s':'')
      +(tr.error?'<div>'+esc(tr.error)+'</div>':'')
      +(tr.stability&&tr.stability.unstable&&tr.stability.unstable.length?'<ul class="files">'+tr.stability.unstable.map(u=>'<li><span class="tg">'+u.passed+'/'+u.of+'</span><span>'+esc(u.title)+'</span>'+(u.error?'<pre>'+esc(u.error)+'</pre>':'')+'</li>').join('')+'</ul>':'')
      +(tr.selfHeal?'<div class="chk '+(tr.selfHeal.action==='redrive'?'warn':'')+'" style="margin:.4rem 0 0">'+ico(tr.selfHeal.action==='redrive'?'restart':'gear',13)+' <b>'+esc({redrive:'Re-drive from intent',patch:'Patch the test',investigate:'Investigate'}[tr.selfHeal.action]||tr.selfHeal.action)+'</b> · '+esc(tr.selfHeal.reason)+(tr.selfHeal.action==='redrive'?'<div class="stg-act"><button class="btn sm" id="shGo">'+ico('restart',13)+' Re-drive from intent</button></div>':'')+'</div>':'')
      +((tr.tests||[]).length?'<ul class="files">'+tr.tests.map(t=>'<li><span class="tg'+(t.status==='expected'?t.helper?'':' ok':t.status==='unexpected'?' bad':'')+'"'+(t.helper?' title="Runs before the tests, usually to sign in"':'')+'>'+esc(t.status==='expected'?t.helper?'SETUP':'PASS':t.status==='unexpected'?'FAIL':String(t.status).toUpperCase())+'</span><span>'+esc(t.title)+'</span> <span class="mono">'+(t.ms/1000).toFixed(1)+' s</span>'+(t.error?'<pre>'+esc(t.error)+'</pre>':'')+'</li>').join('')+'</ul>':'')
      +(tr.hasReport?'<div class="stg-act"><a class="btn" id="trReport" target="_blank" rel="noopener" href="/api/runs/'+encodeURIComponent(m.id)+'/test-report/">'+ico('chart',13)+' Open the report with screenshots and video</a></div>':'')
      +(tr.tail?'<details><summary>output</summary><pre>'+esc(tr.tail)+'</pre></details>':'')+'</div>';
  }
  return h+mutationBlock(m)+fixBlock(m)+'</div>';
}
/* A passing test is only worth something if it fails when the app is broken: the app breaks one API answer at a time. */
const MU_VERDICT={strong:['Strong: the tests catch most broken answers','ok'],weak:['Weak: the tests pass while the app is broken','bad'],none:['Not measurable','warn']};
function mutationBlock(m){
  const tr=m.testRun,mu=m.mutation;
  // Playwright UI tests after a green run on the page; Python API tests after they passed twice on the environment.
  const ready=(tr&&tr.state==='passed')||(!m.stack&&m.verify&&m.verify.state==='passed'&&m.staging&&m.staging.state==='pending');
  if(!ready)return '';
  let h='<div class="sec-head wraps" style="margin-top:20px"><h4>Does the test catch a broken app?</h4><span class="sec-meta">'+(m.stack?'the app breaks one thing at a time (a save that is refused, a list that comes back empty, another text or number) and runs the test again. What a stopped test leaves behind is removed the way the test itself removes it':'the app changes one answer of the API at a time (a number, a text, a missing field, an error turned into success) and runs the test again')+'</span></div>';
  if(mu&&mu.state==='running')return h+'<div class="chk warn"><b>Checking</b> · '+(mu.total?mu.done+' of '+mu.total+' broken versions':'baseline run')+' · '+Math.max(0,Math.round((Date.now()-mu.startedAt)/1000))+' s'+(/HTTP 429[^\n]*\n?$/.test(mu.log||'')?'<div>The app limits how often it can be called (HTTP 429), so the check is waiting.</div>':'')+'</div>';
  if(mu&&mu.state==='error')h+='<div class="chk bad">'+esc(mu.error||'The check failed.')+(mu.tail?'<details><summary>output</summary><pre>'+esc(mu.tail)+'</pre></details>':'')+'</div>';
  if(mu&&mu.state==='done'){
    const own=mu.main&&(mu.main.killed||mu.main.survived); // faults that every test of this scenario must notice
    const v=own&&mu.verdict==='strong'?['Strong: the tests notice when the scenario itself is broken','ok']:MU_VERDICT[mu.verdict]||[mu.verdict,''];
    const surv=Object.entries(mu.survivors||{});
    h+='<div class="chk '+v[1]+'"><b>'+esc(v[0])+'</b>'+(mu.score!=null?' · score '+mu.score+'% ('+mu.killed+' caught, '+mu.survived+' not caught'+(mu.notReached?', '+mu.notReached+' not reached':'')+(mu.refused?', '+mu.refused+' not decided: the app refused the calls for their pace':'')+')':'')
      +(mu.error?'<div>'+esc(mu.error)+'</div>':'')
      +(surv.length?'<div style="margin-top:.4rem">Not checked by any test'+(own?' (a number or a flag may not be visible on the page)':'')+':</div><ul class="files">'+surv.map(([ep,list])=>'<li><span class="mono">'+esc(ep)+'</span><span>'+list.map(esc).join('; ')+'</span></li>').join('')+'</ul>':'')+'</div>';
  }
  return h+'<div class="stg-act"><button class="btn'+(mu?' sm':'')+'" id="muGo">'+ico('spark',13)+' '+(mu&&mu.state!=='error'?'Check again':'Check the test against a broken app')+'</button></div>';
}
/* A failing run: the agent says per test whether the test is outdated or the app changed; a patch is only proposed for the first kind. */
const FIX_CLASS={SELECTOR:['Outdated locator','p-done'],APP_BUG:['Possible defect in the app','p-failed'],UNCLEAR:['Not enough evidence','p-cancelled']};
const diffHtml=d=>String(d||'').split('\n').map(l=>'<span class="'+(l[0]==='+'?'df-add':l[0]==='-'?'df-del':l[0]==='@'?'df-hunk':'')+'">'+esc(l)+'</span>').join('');
function fixBlock(m){
  const tr=m.testRun,tf=m.testFix;
  if(!tr||tr.state!=='failed')return '';
  let h='<div class="sec-head" style="margin-top:20px"><h4>Why did it fail?</h4><span class="sec-meta">the agent reads the error and the page at the moment of failure and compares it with what was verified</span></div>';
  if(!tf||tf.state==='error'||tf.state==='rejected'){
    h+=(tf&&tf.state==='error'?'<div class="chk bad">'+esc(tf.error||'The analysis failed.')+'</div>':tf&&tf.state==='rejected'?'<div class="chk">You rejected the last patch. Nothing was changed.</div>':'')
      +'<div class="hint">Enter the login above again if the page has one: it is used to run the patched test and prove the patch works. It is never sent to the agent.</div>'
      +'<div class="stg-act"><button class="btn" id="tfGo">'+ico('spark',13)+' Analyse the failures</button></div>';
    return h;
  }
  if(tf.state==='analyzing'||tf.state==='verifying')
    return h+'<div class="chk warn"><b>'+(tf.state==='analyzing'?'The agent is analysing the failures':'Running the patched test to prove the patch works')+'</b> · '+Math.max(0,Math.round((Date.now()-tf.startedAt)/1000))+' s</div>';
  h+=(tf.verdicts||[]).map(v=>{const c=FIX_CLASS[v.class]||[v.class,'p-cancelled'];
    return '<div class="fc"><div class="fc-h"><span class="fc-t">'+esc(v.test)+'</span><span class="pill '+c[1]+'"><span class="d"></span>'+esc(c[0])+'</span></div>'
      +(v.why?'<div class="fc-chk">'+esc(v.why)+'</div>':'')+(v.evidence?'<div class="fc-cause"><span>Evidence</span>'+esc(v.evidence)+'</div>':'')+'</div>'}).join('');
  const files=tf.files||[],good=files.filter(f=>!f.problem);
  if(files.length)h+='<div class="sec-head" style="margin-top:12px"><h4>Proposed change</h4><span class="sec-meta">made by the agent on a copy; nothing in the project changed yet</span></div>'
    +files.map(f=>'<div class="chk '+(f.problem?'bad':'')+'"><b class="mono">'+esc(f.path)+'</b>'+(f.problem?'<div>Not allowed: '+esc(f.problem)+'</div>':'')+(f.diff?'<pre class="diff">'+diffHtml(f.diff)+'</pre>':'')+'</div>').join('');
  else h+='<div class="chk">No change to the tests is proposed.'+((tf.verdicts||[]).some(v=>v.class==='APP_BUG')?' A test that fails because the app changed must not be edited to pass: check the app.':'')+'</div>';
  if(tf.verify)h+='<div class="chk '+(tf.verify.fixed?'ok':'bad')+'"><b>'+(tf.verify.fixed?'The patch works':'The patch does not fix it')+'</b> · '+(tf.verify.error?esc(tf.verify.error):'with the patch: '+tf.verify.passed+' passed, '+tf.verify.failed+' failed')+'</div>';
  else if(good.length)h+='<div class="chk warn">The patch was not run, because no login was given or the project was not installed. Apply it, then run the test.</div>';
  if(tf.state==='applied')h+='<div class="chk ok"><b>Patch applied</b> to the project. Run the test again to see it pass.</div>';
  else if(tf.state==='ready')h+='<div class="stg-act">'+(good.length?'<button class="btn" id="tfApply">'+ico('check',13)+' Apply the patch</button>':'')+'<button class="btn sm" id="tfReject">Reject</button></div>';
  return h;
}
let trTimer=null;
let trPage={id:'',v:''}; // what is typed stays when the run is drawn again
const trLogin=()=>{const u=$('#trUser');return u?loginTyped(u.closest('[data-logins]').parentElement):{}};
function bindTsRun(m){
  const busy=(!!m.testRun&&TR_BUSY.includes(m.testRun.state))||(!!m.testFix&&['analyzing','verifying'].includes(m.testFix.state))||(!!m.mutation&&m.mutation.state==='running');
  const fx=(url,body)=>post('/api/runs/'+m.id+url,body||{}).then(()=>reload(m.id)).catch(e=>{toast(e.message,'bad');reload(m.id)});
  if($('#tfGo'))$('#tfGo').onclick=()=>{$('#tfGo').disabled=true;fx('/test-fix',trLogin())};
  if($('#tfApply'))$('#tfApply').onclick=()=>{$('#tfApply').disabled=true;fx('/test-fix/apply').then(()=>toast('Patch applied. Run the test again.'))};
  if($('#tfReject'))$('#tfReject').onclick=()=>fx('/test-fix/reject');
  if($('#muGo'))$('#muGo').onclick=()=>{$('#muGo').disabled=true;fx('/mutation-test',trLogin())};
  // Self-heal: re-drive the UI agent from the saved intent; starts a fresh UI Tests run on the original goal+URL.
  if($('#shGo'))$('#shGo').onclick=()=>{$('#shGo').disabled=true;post('/api/runs/'+m.id+'/self-heal',{action:'redrive',...trLogin()}).then(j=>{toast('Re-driving from intent: a new UI test run started.');if(j&&j.id)location.hash='run-'+j.id;reload(m.id)}).catch(e=>{toast(e.message,'bad');$('#shGo').disabled=false})};
  if(busy&&!trTimer)trTimer=setInterval(()=>{if(!current||current.id!==m.id){clearInterval(trTimer);trTimer=null;return}reload(m.id)},2000);
  if(!busy&&trTimer){clearInterval(trTimer);trTimer=null}
  if($('#trPage'))$('#trPage').oninput=e=>{trPage={id:m.id,v:e.target.value}};
  if($('#trRun'))$('#trRun').onclick=async()=>{
    const page=$('#trPage');
    $('#trRun').disabled=true;
    try{
      await post('/api/runs/'+m.id+'/test-run',{...trLogin(),...(page?{url:page.value.trim()}:{})});
      await reload(m.id);
    }catch(e){toast(e.message,'bad');$('#trRun').disabled=false}
  };
  if($('#trCancel'))$('#trCancel').onclick=()=>api('/api/runs/'+m.id+'/test-run',{method:'DELETE'}).then(()=>reload(m.id)).catch(e=>toast(e.message,'bad'));
}
// One failing test, as the fix agent described it: what it checks, the steps on the environment, expected vs actual.
function caseCard(c){
  const vd=String(c.verdict||'');
  const vc=/DEFEKT/i.test(vd)?'p-failed':/POPRAWIONO/i.test(vd)?'p-done':'p-cancelled';
  return '<div class="fc"><div class="fc-h"><span class="mono fc-t">'+esc(c.test)+'</span>'+(vd?'<span class="pill '+vc+'"><span class="d"></span>'+esc(enS(vd))+'</span>':'')+'</div>'
    +(c.checks?'<div class="fc-chk">'+esc(c.checks)+'</div>':'')
    +(c.steps.length?'<ol class="fc-steps">'+c.steps.map(s=>'<li'+(s.bad?' class="bad"':'')+'>'+(s.bad?'<b>Here it went wrong:</b> ':'')+esc(s.text)+'</li>').join('')+'</ol>':'')
    +((c.expected||c.actual)?'<div class="fc-cmp"><div><span>Expected</span>'+esc(c.expected||'—')+'</div><div class="act"><span>Actual</span>'+esc(c.actual||'—')+'</div></div>':'')
    +(c.cause?'<div class="fc-cause"><span>Why</span>'+esc(c.cause)+'</div>':'')
    +'</div>';
}
function bindStaging(m){
  bindTsRun(m);
  const go=(url,msg)=>api(url,{method:'POST'}).then(j=>{toast(msg(j));return reload(m.id)}).catch(e=>toast(e.message,'bad'));
  if($('#stSave'))$('#stSave').onclick=()=>{$('#stSave').disabled=true;go('/api/runs/'+m.id+'/autotests/save',j=>j.files.length+' file'+(j.files.length===1?'':'s')+' saved to autotests/')};
  if($('#stSaveKnown'))$('#stSaveKnown').onclick=()=>{$('#stSaveKnown').disabled=true;post('/api/runs/'+m.id+'/autotests/save',{knownDefect:true})
    .then(j=>{toast(j.files.length+' file'+(j.files.length===1?'':'s')+' saved to autotests/, '+j.quarantined+' test'+(j.quarantined===1?'':'s')+' in quarantine');return reload(m.id)}).catch(e=>{toast(e.message,'bad');reload(m.id)})};
  if($('#stDiscard'))$('#stDiscard').onclick=()=>{if(confirm('Discard these tests? They have not been saved and will be deleted.'))go('/api/runs/'+m.id+'/autotests/discard',()=>'Discarded')};
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-open-run]');
  if(b){showTab(b.dataset.tab||'qamcp');open(b.dataset.openRun)}
});
function toast(msg,kind){
  const t=document.createElement('div');t.className='toast'+(kind?' '+kind:'');t.textContent=msg;t.setAttribute('role','status');
  let box=$('#toasts');if(!box){box=document.createElement('div');box.id='toasts';document.body.appendChild(box)}
  box.appendChild(t);setTimeout(()=>t.remove(),6000);
}
