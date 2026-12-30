/* ---------- help as tooltips ----------
   Help text is written in the markup right next to what it explains, as <p class="help">…</p> (any tag works).
   It is never shown as a paragraph: the app moves it into a small "?" button on the label or heading just before it
   (or on the element named by data-for="id"), and shows it in a popover on hover, keyboard focus or click.
   Links inside the help stay clickable: the popover stays open while the pointer is over it.
   Help added later by the scripts is picked up the same way, so the convention holds everywhere. */
(function(){
  const HEAD='label,h1,h2,h3,h4,h5,legend,summary,.lbl,.tip-anchor';
  let pop=null, owner=null, hideT=0;

  /* The label or heading the help belongs to: the nearest one before it, looking first among its siblings, then
     among the siblings of each parent, up to the panel or dialog it sits in. */
  function targetOf(h){
    if(h.dataset.for)return document.getElementById(h.dataset.for);
    for(let n=h;n&&n!==document.body;n=n.parentElement){
      for(let p=n.previousElementSibling;p;p=p.previousElementSibling){
        if(p.matches(HEAD))return p;
        const all=p.querySelectorAll?p.querySelectorAll(HEAD):[];
        if(all.length)return all[all.length-1];
      }
      if(n!==h&&n.matches('section,.panel,.modal-box,dialog,details'))break;
    }
    return null;
  }

  function makeTip(html,label){
    const b=document.createElement('button');
    b.type='button';b.className='tip';b.setAttribute('aria-label',label||'More information');
    b.dataset.tip=html;
    b.innerHTML='<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6.3 6.2a1.8 1.8 0 1 1 2.5 1.7c-.5.2-.8.6-.8 1.1v.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="11.4" r=".8" fill="currentColor"/></svg>';
    return b;
  }

  function tipify(root){
    const list=[];
    if(root.nodeType===1&&root.classList.contains('help'))list.push(root);
    if(root.querySelectorAll)list.push(...root.querySelectorAll('.help'));
    for(const h of list){
      if(!h.isConnected)continue;
      const html=h.innerHTML.trim();
      const t=targetOf(h);
      if(!t||!html){if(html)(window.__tipOrphans=window.__tipOrphans||[]).push(html.slice(0,80));h.remove();continue}
      /* A label with its field inside: the button goes next to the words, not under the field. */
      const at=(t.matches('label')&&t.querySelector('input:not([type=checkbox]):not([type=radio]),select,textarea')&&t.querySelector(':scope > span'))||t;
      const old=at.querySelector(':scope > .tip');
      if(old)old.dataset.tip+= '<br><br>'+html; else at.appendChild(makeTip(html));
      h.remove();
    }
  }

  /** Sets (or removes, with empty html) the tooltip of an element: for help text the scripts compute. */
  window.setTip=function(el,html){
    if(!el)return;
    let b=el.querySelector(':scope > .tip');
    if(!html){if(b)b.remove();return}
    if(!b){b=makeTip(html);el.appendChild(b)}else b.dataset.tip=html;
  };
  window.tipify=tipify;

  function place(){
    if(!pop||!owner)return;
    const r=owner.getBoundingClientRect(), w=pop.offsetWidth, h=pop.offsetHeight, m=8;
    let x=Math.min(Math.max(m,r.left+r.width/2-w/2),innerWidth-w-m);
    let y=r.bottom+6;
    if(y+h>innerHeight-m&&r.top-h-6>m)y=r.top-h-6;
    pop.style.left=x+'px';pop.style.top=y+'px';
  }
  function show(b){
    clearTimeout(hideT);
    if(!pop){
      pop=document.createElement('div');pop.className='tip-pop';pop.id='tipPop';pop.setAttribute('role','tooltip');
      pop.addEventListener('mouseenter',()=>clearTimeout(hideT));
      pop.addEventListener('mouseleave',()=>hide(120));
      document.body.appendChild(pop);
    }
    if(owner&&owner!==b)owner.removeAttribute('aria-describedby');
    owner=b;pop.innerHTML=b.dataset.tip;pop.hidden=false;b.setAttribute('aria-describedby','tipPop');place();
  }
  function hide(ms){
    clearTimeout(hideT);
    hideT=setTimeout(()=>{if(pop)pop.hidden=true;if(owner)owner.removeAttribute('aria-describedby');owner=null},ms||0);
  }

  document.addEventListener('mouseover',e=>{const b=e.target.closest&&e.target.closest('.tip');if(b)show(b)});
  document.addEventListener('mouseout',e=>{const b=e.target.closest&&e.target.closest('.tip');if(b&&!b.contains(e.relatedTarget))hide(150)});
  document.addEventListener('focusin',e=>{const b=e.target.closest&&e.target.closest('.tip');if(b)show(b);else if(pop&&!pop.contains(e.target))hide()});
  document.addEventListener('click',e=>{
    const b=e.target.closest&&e.target.closest('.tip');
    if(b){e.preventDefault();e.stopPropagation();owner===b&&pop&&!pop.hidden?hide():show(b);return}
    if(pop&&!pop.contains(e.target))hide();
  },true);
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&pop&&!pop.hidden){hide();if(owner)owner.focus()}});
  addEventListener('scroll',()=>{if(pop&&!pop.hidden)place()},true);
  addEventListener('resize',()=>{if(pop&&!pop.hidden)place()});

  const run=()=>{
    tipify(document.body);
    new MutationObserver(ms=>{for(const m of ms)for(const n of m.addedNodes)if(n.nodeType===1)tipify(n)}).observe(document.body,{childList:true,subtree:true});
  };
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run);else run();
})();
