// QA Agents UI: notifications. Settings > Notifications, and the page's own feed (lib/notify.js): a Full test that
// needs you or is done shows as a browser notification when the tab is in the background, and as a toast when it is not.
const NT={view:null,msg:null,last:null,timer:0};
const NT_KINDS=[['needs-you','A Full test needs you','results to confirm, or a phase paused'],['done','A Full test is done',''],['failed','A Full test failed','']];
const ntBrowserOn=()=>{try{return localStorage.getItem('qa.notifyBrowser')!=='0'}catch(_){return true}};
const ntPerm=()=>typeof Notification==='undefined'?'unsupported':Notification.permission;

async function ntLoad(){try{NT.view=await api('/api/notify')}catch(e){NT.view={error:e.message}}}
function stNotify(){
  const v=NT.view;
  if(!v)return '<p class="st-lead">Loading…</p>';
  if(v.error)return `<p class="st-lead">${esc(v.error)}</p>`;
  const perm=ntPerm();
  const browser=perm==='unsupported'?'<div class="chk warn">This browser does not support notifications.</div>'
    :perm==='denied'?'<div class="chk warn">Notifications are blocked for this site in the browser settings. Allow them there to get them here.</div>'
    :`<label class="st-check"><input type="checkbox" id="ntBrowser" ${ntBrowserOn()&&perm==='granted'?'checked':''}> In this browser, when the Flawtrace tab is in the background</label>`;
  const m=NT.msg;
  return `<p class="st-lead">Hear when a Full test needs you or is done, without keeping the page open.</p>
  <h3 class="st-h">When</h3>
  <div class="st-checks">${NT_KINDS.map(([k,t,d])=>`<label class="st-check"><input type="checkbox" data-ntkind="${k}" ${v.on[k]?'checked':''}> ${t}${d?` <small>${d}</small>`:''}</label>`).join('')}</div>
  <h3 class="st-h">Where</h3>
  ${browser}
  <div class="st-form">
    <label>Team chat <small>an incoming webhook address of Slack, Microsoft Teams, Discord or Google Chat</small><input id="ntChat" type="password" autocomplete="off" placeholder="https://hooks.slack.com/services/…" value="${esc(v.chatUrl||'')}"></label>
    ${v.emailAvailable?`<label>E-mail <small>members of this workspace, separated by commas</small><input id="ntMail" autocomplete="off" placeholder="you@company.com" value="${esc((v.emails||[]).join(', '))}"></label>`:''}
  </div>
  <div class="st-acts"><button type="button" class="btn sm primary" id="ntSave">Save</button><button type="button" class="btn sm" id="ntTest">Send a test</button>${m?`<span class="${m.ok?'ok-t':'bad-t'}">${esc(m.text)}</span>`:''}</div>
  ${v.lastNote?`<p class="st-foot">Last delivery problem: ${esc(v.lastNote)}</p>`:''}`;
}
async function ntSave(){
  const on={};document.querySelectorAll('[data-ntkind]').forEach(i=>{on[i.dataset.ntkind]=i.checked});
  const body={on,chatUrl:$('#ntChat').value};
  if($('#ntMail'))body.emails=$('#ntMail').value.split(/[,\s;]+/).filter(Boolean);
  NT.view=await post('/api/notify',body);
}
$('#stBody').addEventListener('click',async e=>{
  if(e.target.id==='ntSave'){try{await ntSave();NT.msg={ok:true,text:'Saved.'}}catch(x){NT.msg={ok:false,text:x.message}}stRender()}
  if(e.target.id==='ntTest'){
    try{await ntSave();const r=await post('/api/notify/test',{});NT.msg={ok:Object.values(r).every(x=>x==='sent'),text:Object.entries(r).map(([k,x])=>(k==='chat'?'Chat: ':'E-mail: ')+x).join(' · ')}}
    catch(x){NT.msg={ok:false,text:x.message}}
    stRender();
  }
});
$('#stBody').addEventListener('change',async e=>{
  if(e.target.id!=='ntBrowser')return;
  if(e.target.checked&&ntPerm()==='default'){const p=await Notification.requestPermission();if(p!=='granted'){e.target.checked=false;stRender();return}}
  try{localStorage.setItem('qa.notifyBrowser',e.target.checked?'1':'0')}catch(_){}
});

/* The feed: every 20 s, and when the tab comes back. A new page starts at the latest event, so nothing old pops up. */
async function ntPoll(){
  clearTimeout(NT.timer);
  try{
    const r=await api('/api/notify/feed'+(NT.last==null?'':'?since='+NT.last));
    if(NT.last!=null)for(const ev of r.events)ntShow(ev);
    NT.last=r.last;
  }catch(_){/* the next poll */}
  NT.timer=setTimeout(ntPoll,20000);
}
function ntShow(ev){
  const go=()=>{window.focus();if(ev.tab)showTab(ev.tab)};
  if(document.hidden&&ntBrowserOn()&&ntPerm()==='granted'){
    try{const n=new Notification(ev.title,{body:ev.text,tag:'flawtrace-'+ev.id});n.onclick=()=>{go();n.close()};return}catch(_){/* falls back to the toast */}
  }
  toast(ev.title+(ev.text?': '+ev.text:''),ev.kind==='failed'?'err':undefined);
  if(ev.tab==='fulltest'&&typeof ftRefresh==='function'&&!$('#view-fulltest').hidden)ftRefresh(true);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)ntPoll()});
ntPoll();
