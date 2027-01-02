// Test data (lib/test-data.js): data sets, the editor of one set, and the records that are on the environment now.
/** @type {{ d: any, edit: any, timer: any, open: Set<string> }} */
const TD={d:null,edit:null,timer:null,open:new Set()};
async function loadTestData(){
  try{TD.d=await api('/api/test-data')}catch(e){$('#tdMsg').innerHTML=`<div class="chk bad">${esc(e.message)}</div>`;return}
  tdRender();
}
const tdN=(n,w)=>`${n} ${w}${n===1?'':'s'}`;
const tdCount=list=>{const m=new Map();for(const x of list)m.set(x.step,(m.get(x.step)||0)+1);return [...m].map(([k,n])=>`${k}: ${n}`).join(', ')};
function tdRender(){
  const d=TD.d;if(!d)return;
  const why=!d.base?'Add the address of the test environment API in <a href="#sources" data-tab-link="sources">Sources</a> first.':d.readOnly?'The environment is read only in <a href="#sources" data-tab-link="sources">Sources</a>, so nothing can be created or deleted on it.':!d.requests.length?'The specification in <a href="#sources" data-tab-link="sources">Sources</a> has no request that creates data.':'';
  $('#tdMsg').innerHTML=why?`<div class="chk warn">${why}</div>`:d.last&&!d.live?`<div class="chk ${d.last.ok?'ok':'bad'}">${esc(d.last.text)}</div>`:'';
  $('#nb-testdata').hidden=!d.live;
  $('#tdNew').hidden=!d.requests.length||!!TD.edit;
  $('#tdSets').innerHTML=d.sets.length?d.sets.map(s=>`<div class="td-item"><div><h3>${esc(s.name)}</h3><p>${esc(s.steps.map(x=>`${x.name}: ${x.count}`).join(', '))}</p></div>
    <div class="td-acts"><button type="button" class="btn sm" data-td-make="${s.id}"${why||d.live?' disabled':''}>Create data</button><button type="button" class="btn sm" data-td-edit="${s.id}">Edit</button><button type="button" class="btn sm" data-td-del="${s.id}">Remove</button></div></div>`).join('')
    :'<div class="muted-note">No data set yet. Choose what a test needs, and Flawtrace writes the requests from your specification.</div>';
  $('#tdOn').innerHTML=d.batches.length?d.batches.map(tdBatch).join(''):'<div class="muted-note">Nothing here. Records created from a data set, and records a QA MCP run left behind, are listed until they are deleted.</div>';
  clearTimeout(TD.timer);
  if(d.live)TD.timer=setTimeout(()=>{if(!$('#view-testdata').hidden)loadTestData()},700);
}
function tdBatch(b){
  const d=TD.d,busy=b.status==='preparing'||b.status==='cleaning',other=b.base!==d.base;
  const chip=busy?['',b.status==='cleaning'?'deleting':b.load?'performance test running':`creating ${b.done} of ${b.total}`]:b.status==='ready'?['ok',b.owner?'in use by a test':'ready']:['warn',b.run?'left by a run':b.load?'left by a test':'not deleted'];
  const why=b.records.some(r=>r.why),all=b.records.every(r=>r.why);
  return `<div class="td-item"><div><h3>${esc(b.name)} <span class="qt-chip ${chip[0]}">${chip[1]}</span></h3><p>${esc(fmt(b.at))}${b.records.length?' · '+esc(tdCount(b.records)):''}${other?` · at ${esc(b.base)}`:''}</p>${b.error&&!busy?`<p>${esc(b.error)}</p>`:''}</div>
    <div class="td-acts">${busy?(b.status==='preparing'&&!b.load?'<button type="button" class="btn sm" data-td-stop>Stop</button>':''):`<button type="button" class="btn sm" data-td-clean="${b.id}"${d.live||other||d.readOnly?' disabled':''}${other?` title="Set ${esc(b.base)} in Sources to delete this data"`:''}>Delete data</button><button type="button" class="btn sm" data-td-forget="${b.id}">Take off the list</button>`}</div>
    ${b.records.length&&!busy?`<details class="td-recs" data-td-open="${b.id}"${TD.open.has(b.id)||(why&&!TD.open.has('-'+b.id))?' open':''}><summary>${tdN(b.records.length,'record')}</summary><div class="tr-wrap"><table class="dtbl"><thead><tr><th>Record</th><th>Id</th><th>${!why?'Data':all?'Why it is still there':'Data, or why it is still there'}</th></tr></thead><tbody>${b.records.slice(0,100).map(r=>`<tr><td>${esc(r.step)}</td><td class="mono">${r.id===null?'–':esc(r.id)}</td><td>${esc(r.why||r.about||'')}</td></tr>`).join('')}</tbody></table></div>${b.records.length>100?`<p class="muted-note">The first 100 are shown.</p>`:''}</details>`:''}</div>`;
}
/* ---------- editor ---------- */
function tdEdit(set){
  TD.edit={id:set?set.id:'',steps:set?set.steps.map(s=>({...s,text:s.body===null?'':JSON.stringify(s.body,null,2)})):[],notes:[]};
  $('#tdName').value=set?set.name:'';$('#tdEditT').textContent=set?'Edit data set':'New data set';$('#tdErr').textContent='';
  $('#tdEditBox').hidden=false;tdEditor();tdRender();
  $('#tdEditBox').scrollIntoView({block:'start'});$('#tdName').focus({preventScroll:true});
}
function tdClose(){TD.edit=null;$('#tdEditBox').hidden=true;tdRender()}
function tdEditor(){
  const e=TD.edit,d=TD.d;
  $('#tdRes').innerHTML=d.resources.map(r=>`<button type="button" class="btn sm mono" data-td-want="${esc(r.path)}" title="${r.removable?'Adds it, and what it needs first':'The API can create it but has no way to delete it'}">${esc(r.path)}${r.removable?'':' (cannot be deleted)'}</button>`).join('');
  $('#tdNotes').innerHTML=e.notes.length?`<div class="chk warn">Check before you save:<ul>${e.notes.map(n=>`<li>${esc(n)}</li>`).join('')}</ul></div>`:'';
  $('#tdSteps').innerHTML=e.steps.map((s,i)=>`<div class="td-step" data-td-step="${i}"><div class="td-row">
    <label>Name<input data-f="name" value="${esc(s.name)}" maxlength="40" spellcheck="false" autocomplete="off"></label>
    <label>Request<select data-f="method">${['POST','PUT','PATCH'].map(m=>`<option${m===s.method?' selected':''}>${m}</option>`).join('')}</select></label>
    <label class="td-path">Path<input data-f="path" class="mono" value="${esc(s.path)}" spellcheck="false" autocomplete="off"></label>
    <label>How many<input data-f="count" type="number" min="1" max="100" value="${esc(s.count)}"></label>
    <button type="button" class="btn sm" data-td-rm="${i}" aria-label="Remove step ${esc(s.name)}">Remove</button></div>
    <textarea class="mono" data-f="text" rows="${Math.min(24,Math.max(1,s.text.split('\n').length))}" spellcheck="false" aria-label="Body of ${esc(s.name)}, JSON" placeholder="No body">${esc(s.text)}</textarea></div>`).join('');
  $('#tdAdd').innerHTML='<option value="">Choose a request</option>'+d.requests.map(r=>`<option value="${esc(r.endpoint)}">${esc(r.endpoint)}${r.summary?' – '+esc(r.summary.slice(0,60)):''}</option>`).join('');
  $('#tdAddRow').hidden=!e.steps.length;$('#tdHelp').hidden=!e.steps.length;$('#tdSave').disabled=!e.steps.length;
  const first=e.steps[0]?e.steps[0].name:'customers';
  $('#tdHelpB').innerHTML=`<dl><dt class="mono">{{${esc(first)}}}</dt><dd>the id of a record made by that step; with several, each in turn</dd><dt class="mono">{{unique}}</dt><dd>text that is different in every record and every time</dd><dt class="mono">{{n}}</dt><dd>1, 2, 3… within the step</dd><dt class="mono">{{today+3}}</dt><dd>the date in 3 days; {{today}} and {{today-1}} work too</dd><dt class="mono">{{now}}</dt><dd>the date and time of the request</dd></dl>`;
}
(function(){
  const root=$('#view-testdata');if(!root)return;
  const act=async f=>{try{TD.d=await f();tdRender()}catch(e){$('#tdMsg').innerHTML=`<div class="chk bad">${esc(e.message)}</div>`;$('#tdMsg').scrollIntoView({block:'nearest'})}};
  const bodies=()=>TD.edit.steps.map(s=>{let body=null;if(s.text.trim())try{body=JSON.parse(s.text)}catch(e){throw new Error(`${s.name}: the body is not valid JSON. ${e.message}`)}return {name:s.name,method:s.method,path:s.path,count:s.count,body}});
  const add=async want=>{
    $('#tdErr').textContent='';
    try{const r=await post('/api/test-data/draft',{want,have:TD.edit.steps.map(s=>({name:s.name,method:s.method,path:s.path}))});
      if(!r.steps.length){const s=TD.edit.steps.find(x=>x.path===want[0].path);if(s){s.count=Math.min(100,Number(s.count)+1);tdEditor()}return}
      TD.edit.steps.push(...r.steps.map(s=>({...s,text:s.body===null?'':JSON.stringify(s.body,null,2)})));TD.edit.notes=[...new Set([...TD.edit.notes,...r.notes])];
      if(!$('#tdName').value.trim())$('#tdName').value=TD.edit.steps.map(s=>s.name).join(', ').slice(0,80);
      tdEditor();
    }catch(e){$('#tdErr').textContent=e.message}
  };
  $('#tdNew').onclick=()=>tdEdit(null);
  $('#tdCancel').onclick=tdClose;
  $('#tdSave').onclick=async()=>{$('#tdErr').textContent='';try{TD.d=await post('/api/test-data/sets',{id:TD.edit.id,name:$('#tdName').value,steps:bodies()});tdClose()}catch(e){$('#tdErr').textContent=e.message}};
  $('#tdAdd').onchange=()=>{const v=$('#tdAdd').value;if(v)add([{endpoint:v}])};
  $('#tdSteps').addEventListener('input',e=>{const t=e.target,box=t.closest('[data-td-step]');if(box&&t.dataset.f)TD.edit.steps[+box.dataset.tdStep][t.dataset.f]=t.value});
  root.addEventListener('toggle',e=>{const k=e.target.dataset&&e.target.dataset.tdOpen;if(!k)return;TD.open.delete(e.target.open?'-'+k:k);TD.open.add(e.target.open?k:'-'+k)},true);
  root.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;const k=b.dataset;
    if(k.tdWant)add([{path:k.tdWant,count:1}]);
    else if(k.tdRm){TD.edit.steps.splice(+k.tdRm,1);if(!TD.edit.steps.length)TD.edit.notes=[];tdEditor()}
    else if(k.tdEdit)tdEdit(TD.d.sets.find(s=>s.id===k.tdEdit));
    else if(k.tdDel){if(confirm('Remove this data set? Records already created stay on the list below.'))act(()=>api('/api/test-data/sets/'+k.tdDel,{method:'DELETE'}))}
    else if(k.tdMake){const s=TD.d.sets.find(x=>x.id===k.tdMake);if(confirm(`Create the data of "${s.name}" at ${TD.d.base}?`))act(()=>post(`/api/test-data/sets/${s.id}/prepare`,{}))}
    else if(k.tdStop!==undefined)act(()=>post('/api/test-data/stop',{}));
    else if(k.tdClean){const x=TD.d.batches.find(y=>y.id===k.tdClean);if(confirm(`Delete ${tdN(x.records.length,'record')} (${tdCount(x.records)}) at ${x.base}? This cannot be undone.${x.owner&&x.status==='ready'?'\n\nA Full test is using this data and deletes it by itself when it ends.':''}`))act(()=>post(`/api/test-data/batches/${x.id}/clean`,{}))}
    else if(k.tdForget){if(confirm('Take this off the list? The records stay on the environment, and Flawtrace will no longer be able to delete them.'))act(()=>api('/api/test-data/batches/'+k.tdForget,{method:'DELETE'}))}
  });
})();
