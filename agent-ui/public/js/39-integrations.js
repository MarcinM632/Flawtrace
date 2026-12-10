/* ---------- Sources > Test management and trackers: Xray, TestRail, Zephyr Scale, Azure Boards, Linear ---------- */
const TM_FIELDS={
  xray:{mode:'tmXrayMode',projectKey:'tmXrayProject',clientId:'tmXrayId',clientSecret:'tmXraySecret',token:'tmXrayToken',baseUrl:'tmXrayBase',testPlanKey:'tmXrayPlan'},
  testrail:{url:'tmTrUrl',user:'tmTrUser',apiKey:'tmTrKey',projectId:'tmTrProject',suiteId:'tmTrSuite'},
  azure:{org:'tmAzOrg',project:'tmAzProject',pat:'tmAzPat',areaPath:'tmAzArea'},
  zephyr:{projectKey:'tmZeProject',token:'tmZeToken',baseUrl:'tmZeBase'},
  linear:{teamKey:'tmLnTeam',apiKey:'tmLnKey',labels:'tmLnLabels'},
};
const TM_SECRET={clientSecret:1,token:1,apiKey:1,pat:1};
const TM_BOX={xray:'Xray',testrail:'Testrail',azure:'Azure',zephyr:'Zephyr',linear:'Linear'};
let TM={};
function tmXrayMode(){const srv=$('#tmXrayMode').value==='server';document.querySelectorAll('#tmXray .tm-cloud').forEach(e=>e.hidden=srv);document.querySelectorAll('#tmXray .tm-server').forEach(e=>e.hidden=!srv)}
function tmRender(){
  for(const [kind,f] of Object.entries(TM_FIELDS)){
    const c=TM[kind]||{};
    for(const [k,id] of Object.entries(f)){const el=document.getElementById(id);if(!el)continue;
      if(TM_SECRET[k]){el.value='';el.placeholder=c[k+'Set']?'Saved (leave empty to keep)':''}else el.value=c[k]||(k==='mode'?'cloud':'')}
    const st=document.getElementById('tm'+TM_BOX[kind]+'St');if(st){st.textContent=c.ready?'set up':'';st.className='tm-st'+(c.ready?' ok':'')}
  }
  tmXrayMode();
}
async function tmLoad(){try{TM=await api('/api/integrations');tmRender()}catch(_){/* not offered here (cloud) */const p=$('#tmPanel');if(p)p.hidden=true}}
$('#tmXrayMode')&&($('#tmXrayMode').onchange=tmXrayMode);
$('#tmPanel')&&($('#tmPanel').onclick=async e=>{
  const b=e.target.closest('[data-tm-save],[data-tm-check],[data-tm-clear]');if(!b)return;
  const kind=b.dataset.tmSave||b.dataset.tmCheck||b.dataset.tmClear,out=document.getElementById('tm'+TM_BOX[kind]+'Out');
  out.textContent='';out.className='tm-out';b.disabled=true;
  try{
    if(b.dataset.tmClear){if(!confirm('Remove these settings? Saved secrets are deleted.'))return;TM=await post('/api/integrations/'+kind,{clear:true});tmRender();out.textContent='Removed.';return}
    if(b.dataset.tmSave){const body={};for(const [k,id] of Object.entries(TM_FIELDS[kind])){const v=document.getElementById(id).value;if(TM_SECRET[k]&&!v)continue;body[k]=v}TM=await post('/api/integrations/'+kind,body);tmRender();out.textContent=TM[kind].ready?'Saved. Use Check to try it.':'Saved. Some fields are still empty.';out.classList.add('ok');return}
    const r=await post('/api/integrations/'+kind+'/check',{});out.textContent=r.note||'Works.';out.classList.add('ok');
  }catch(err){out.textContent=err.message;out.classList.add('bad')}
  finally{b.disabled=false}
});
document.addEventListener('DOMContentLoaded',tmLoad);if(document.readyState!=='loading')tmLoad();
