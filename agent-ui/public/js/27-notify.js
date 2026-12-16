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
    ${v.emailAvailable||v.smtpOffered?`<label>E-mail <small>${v.smtpOffered?'addresses, separated by commas; sent through the e-mail server below':'members of this workspace, separated by commas'}</small><input id="ntMail" autocomplete="off" placeholder="you@company.com" value="${esc((v.emails||[]).join(', '))}"></label>`:''}
  </div>
  ${v.smtpOffered?ntSmtpForm(v.smtp||{}):''}
  <div class="st-acts"><button type="button" class="btn sm primary" id="ntSave">Save</button><button type="button" class="btn sm" id="ntTest">Send a test</button>${m?`<span class="${m.ok?'ok-t':'bad-t'}">${esc(m.text)}</span>`:''}</div>
  ${v.lastNote?`<p class="st-foot">Last delivery problem: ${esc(v.lastNote)}</p>`:''}`;
}
/* Self-hosted: the team's own e-mail server. The password is kept sealed and shown masked. */
function ntSmtpForm(m){
  const sec=m.security||'starttls';
  return `<h3 class="st-h">E-mail server</h3>
  <p class="st-hint">Your company's SMTP server sends the e-mails. Leave the host empty to send none. The certificate is always checked; without TLS only a server on this machine is allowed.</p>
  <div class="st-form">
    <label>Host<input id="ntSmtpHost" autocomplete="off" placeholder="smtp.company.com" value="${esc(m.host||'')}"></label>
    <label>Security<select id="ntSmtpSec">${[['starttls','STARTTLS (port 587)'],['tls','TLS (port 465)'],['none','None, this machine only']].map(([k,l])=>`<option value="${k}" ${k===sec?'selected':''}>${l}</option>`).join('')}</select></label>
    <label>Port<input id="ntSmtpPort" type="number" min="1" max="65535" placeholder="${sec==='tls'?465:sec==='none'?25:587}" value="${esc(m.port?String(m.port):'')}"></label>
    <label>Sender<input id="ntSmtpFrom" autocomplete="off" placeholder="flawtrace@company.com" value="${esc(m.from||'')}"></label>
    <label>User name <small>if the server asks for a sign-in</small><input id="ntSmtpUser" autocomplete="off" value="${esc(m.user||'')}"></label>
    <label>Password<input id="ntSmtpPass" type="password" autocomplete="new-password" value="${esc(m.pass||'')}"></label>
  </div>`;
}
async function ntSave(){
  const on={};document.querySelectorAll('[data-ntkind]').forEach(i=>{on[i.dataset.ntkind]=i.checked});
  const body={on,chatUrl:$('#ntChat').value};
  if($('#ntMail'))body.emails=$('#ntMail').value.split(/[,\s;]+/).filter(Boolean);
  if($('#ntSmtpHost'))body.smtp={host:$('#ntSmtpHost').value,security:$('#ntSmtpSec').value,port:$('#ntSmtpPort').value,from:$('#ntSmtpFrom').value,user:$('#ntSmtpUser').value,pass:$('#ntSmtpPass').value};
  NT.view=await post('/api/notify',body);
}
/* A message next to the buttons. A refused save keeps what was typed: only the message changes, the form is not drawn again. */
function ntMsgOnly(m){NT.msg=m;const a=$('#stBody .st-acts');if(!a)return;let el=a.querySelector('span');if(!el){el=document.createElement('span');a.appendChild(el)}el.className=m.ok?'ok-t':'bad-t';el.textContent=m.text}
$('#stBody').addEventListener('click',async e=>{
  if(e.target.id==='ntSave'){try{await ntSave();NT.msg={ok:true,text:'Saved.'}}catch(x){ntMsgOnly({ok:false,text:x.message});return}stRender()}
  if(e.target.id==='ntTest'){
    try{await ntSave()}catch(x){ntMsgOnly({ok:false,text:x.message});return}
    try{const r=await post('/api/notify/test',{});NT.msg={ok:Object.values(r).every(x=>x==='sent'),text:Object.entries(r).map(([k,x])=>(k==='chat'?'Chat: ':'E-mail: ')+x).join(' · ')}}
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
