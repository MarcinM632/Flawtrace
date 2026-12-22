// UI Tests: the form (page, optional login, what to verify) starts a run of the "uitest" agent.
// The password lives only in the request body of this one run: it is not stored in the browser (no localStorage)
// and the server keeps it out of the history, the log and the report.
/* ---------- UI Tests ---------- */
/* Several users of one scenario (lib/ui-users.js): each acts in a browser of its own. One user has no name field. */
const U_MORE=3;
const uRows=()=>[...document.querySelectorAll('#uUsers .u-user')];
function uUsersShow(){
  const n=uRows().length;
  $('#uLabel').hidden=!n;$('#uFirst').classList.toggle('u-cred3',!!n);
  $('#uUserNote').hidden=!n;$('#uUserAdd').hidden=n>=U_MORE;
}
$('#uUserAdd').onclick=()=>{
  const d=document.createElement('div');d.className='u-cred u-cred3 u-user';
  d.innerHTML='<input type="text" class="u-user-name" aria-label="Name in the scenario" placeholder="'+(uRows().length?'Name in the scenario':'Name, e.g. manager')+'" autocomplete="off" maxlength="30"><input type="text" class="u-user-login" aria-label="User name" placeholder="User name" autocomplete="off" spellcheck="false"><input type="password" class="u-user-pass" aria-label="Password" placeholder="Password" autocomplete="new-password"><button type="button" class="icon-btn sm" aria-label="Remove this user" data-tip="Remove">'+ico('x',13)+'</button>';
  d.querySelector('button').onclick=()=>{d.remove();uUsersShow();$('#uUserAdd').focus()};
  $('#uUsers').appendChild(d);uUsersShow();
  ($('#uLabel').value?d.querySelector('.u-user-name'):$('#uLabel')).focus();
};
function uUsersBody(){
  const rows=uRows();
  return rows.length?{userLabel:$('#uLabel').value,users:rows.map(d=>({label:d.querySelector('.u-user-name').value,username:d.querySelector('.u-user-login').value,password:d.querySelector('.u-user-pass').value}))}:{};
}
$('#uGo').onclick=async()=>{
  const err=$('#uErr');err.textContent='';
  const url=$('#uPage').value.trim(),goal=$('#uGoal').value.trim();
  if(!url){err.textContent='Enter the address of the page to test.';$('#uPage').focus();return}
  if(goal.length<10){err.textContent='Describe what to verify in a few words (at least 10 characters).';$('#uGoal').focus();return}
  $('#uGo').disabled=true;
  try{
    const m=await post('/api/runs',{agent:'uitest',url,ticket:goal,username:$('#uUser').value,password:$('#uPass').value,...uUsersBody(),device:$('#uDevice').value});
    document.querySelectorAll('#view-uitest .u-login input[type=password]').forEach(i=>{if(!i.closest('#uAccess'))i.value=''});   /* no password is kept in the form after the run starts */
    await open(m.id);
  }catch(e){err.textContent=e.message}
  $('#uGo').disabled=false;
};
$('#uGoal').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();$('#uGo').click()}
});
/* Accept a fully passed run: the server checks it again and starts the TypeScript Playwright test writer. */
async function uiAccept(m){
  const b=$('#uiAccept');if(b)b.disabled=true;
  try{
    const run=await post('/api/runs/'+m.id+'/uitest-accept',{});
    toast('Accepted. The Playwright test is being written.');
    if(typeof setALayer==='function')setALayer('ui');
    showTab('autotest');await open(run.id);refreshAll();
  }catch(e){toast(e.message,'bad');if(b)b.disabled=false}
}

/* ---------- Site access: how the test browser gets into the site of the address above ----------
   Two ways per site (lib/ui-access.js): a browser window the tester signs in to by hand, and access headers of the owner.
   The values of the headers are written and never read back: the server answers only with their names. */
const ACC={v:null,url:'',busy:false};
const accUrl=()=>{const t=$('#uPage').value.trim();try{const u=new URL(t);return /^https?:$/.test(u.protocol)?u.href:''}catch(_){return ''}};
function accRender(){
  const v=ACC.v,b=$('#uAccBody'),tag=$('#uAccTag');
  tag.textContent=!v?'':[v.byHand?(v.byHand.signIn?'signed in by hand':'opened by hand'):'',v.headers.length?`${v.headers.length} access header${v.headers.length>1?'s':''}`:''].filter(Boolean).join(', ');
  if(!v){b.innerHTML='<p class="u-acc-empty">Enter the address of the page first.</p>';return}
  const site=esc(v.site),rows=v.headers.length?v.headers:[{name:'',set:false}];
  const hand=v.hosted?'':`<div><h4>By hand</h4>${v.window&&v.window.open&&!v.window.runs
    ?`<p>Pass the check and sign in to ${site} in the browser window, then come back here.</p><div class="u-acc-act"><button class="btn" id="uAccSave">I am signed in</button></div>`
    :`<p>${v.byHand?`Session of ${site} saved ${esc(new Date(v.byHand.at).toLocaleString())}. Runs start from it in the same browser. When the check comes back, the run waits for you.`:`A browser window opens on this computer. You pass the check and sign in there; runs then start from that session, in the same browser.`}</p>
      ${v.byHand?'':`<label class="u-acc-ok"><input type="checkbox" id="uAccOk"> I own ${site} or am allowed to test it.</label>`}
      <div class="u-acc-act"><button class="btn" id="uAccOpen">${v.byHand?'Sign in again':'Open browser window'}</button>${v.byHand?'<button class="btn" id="uAccForget">Forget this session</button>':''}</div>`}
    <div class="err" id="uAccErr"></div></div>`;
  b.innerHTML=`<div class="u-acc">${hand}<div><h4>Access headers</h4><p>For a site you run: a Cloudflare Access service token, or a header that your firewall rule lets through. Sent only to ${site}.</p>
    ${rows.map(h=>`<div class="u-acc-row"><input type="text" data-acc="name" aria-label="Header name" placeholder="CF-Access-Client-Id" value="${esc(h.name)}" autocomplete="off" spellcheck="false"><input type="password" data-acc="value" aria-label="Header value" placeholder="${h.set?'Saved. Type to replace':'Value'}" autocomplete="new-password"></div>`).join('')}
    <div class="u-acc-act"><button class="btn" id="uAccHeaders">Save headers</button>${rows.length<4?'<button class="btn" id="uAccMore">Add another</button>':''}</div><div class="err" id="uAccErr2"></div></div></div>`;
  const act=(id,fn,errId)=>{const el=$(id);if(el)el.onclick=async()=>{const e=$(errId);e.textContent='';el.disabled=true;try{await fn()}catch(x){
    // The window may have been closed by hand: show the site as it is now, with the reason.
    if(id==='#uAccSave')try{ACC.v=await api('/api/ui-access?url='+encodeURIComponent(ACC.url));accRender()}catch(_){/* the reason below is enough */}
    const e2=$(errId);if(e2)e2.textContent=x.message}const n=$(id);if(n)n.disabled=false}};
  const send=async(path,extra,method)=>{ACC.v=await api('/api/ui-access/'+path,{method:method||'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:ACC.url,...extra})});accRender();return ACC.v};
  act('#uAccOpen',async()=>{const ok=$('#uAccOk');if(ok&&!ok.checked)throw new Error('Confirm that you may test this site.');await send('open',{confirmed:true})},'#uAccErr');
  act('#uAccSave',async()=>{const r=await send('save');toast(r.signInPage?'Saved, but the window still showed a sign-in form.':'Session saved. The next runs start from it.',r.signInPage?'bad':undefined)},'#uAccErr');
  act('#uAccForget',async()=>{await send('forget');toast('The session of this site is deleted.')},'#uAccErr');
  act('#uAccHeaders',async()=>{await send('headers',{headers:[...b.querySelectorAll('.u-acc-row')].map(r=>({name:r.querySelector('[data-acc=name]').value,value:r.querySelector('[data-acc=value]').value}))},'PUT');toast('Access headers saved.')},'#uAccErr2');
  if($('#uAccMore'))$('#uAccMore').onclick=()=>{const all=b.querySelectorAll('.u-acc-row'),n=all[all.length-1].cloneNode(true);n.querySelectorAll('input').forEach(i=>{i.value='';if(i.dataset.acc==='value')i.placeholder='Value'});all[all.length-1].after(n);if(all.length>=3)$('#uAccMore').remove();n.querySelector('input').focus()};
}
async function accLoad(){
  const url=accUrl();
  if(!url){ACC.v=null;ACC.url='';return accRender()}
  if(ACC.v&&new URL(url).hostname===new URL(ACC.url).hostname){ACC.url=url;return}
  ACC.url=url;
  try{const v=await api('/api/ui-access?url='+encodeURIComponent(url));if(ACC.url===url){ACC.v=v;accRender()}}catch(_){ACC.v=null;accRender()}
}
$('#uPage').addEventListener('change',accLoad);
$('#uAccess').addEventListener('toggle',()=>{if($('#uAccess').open){ACC.v=null;accLoad()}});
accRender();
