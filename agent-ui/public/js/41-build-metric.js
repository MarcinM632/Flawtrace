/* ---------- Build metric: ask in plain words, the AI fills in a checked chart spec, the server computes it ---------- */
const MB={cat:null,spec:null,prompt:'',explain:'',result:null,view:'chart',timer:0,busy:false};
const MB_EXAMPLES=['Bugs this month in each app','Critical bugs per week in the last 90 days, by app','Average Full test cost per app this year','Share of runs that failed this year','Jira defects opened per month, open vs resolved','Which services have the most bugs?'];
const MB_CHARTS={bar:'Bars',stacked:'Stacked bars',line:'Line',area:'Area',pie:'Pie',number:'Single number',table:'Table'};
const MB_OPS={count:'Count',sum:'Total of',avg:'Average of',median:'Median of',min:'Lowest',max:'Highest',share:'Share where'};
const MB_PRESETS={today:'Today',this_week:'This week',last_7_days:'Last 7 days',this_month:'This month',last_month:'Last month',last_30_days:'Last 30 days',last_90_days:'Last 90 days',this_quarter:'This quarter',this_year:'This year',last_year:'Last year',all:'All time'};
const MB_FOPS={is:'is',is_not:'is not',in:'is one of',not_in:'is none of',contains:'contains',gte:'≥',lte:'≤'};

function mbFmt(v,unit){
  if(v==null||!Number.isFinite(v))return '—';
  if(unit==='count')return Math.round(v).toLocaleString('en-GB');
  if(unit==='USD')return '$'+(v>=100?Math.round(v).toLocaleString('en-GB'):v.toFixed(2));
  if(unit==='%')return (Math.abs(v)>=10?v.toFixed(0):v.toFixed(1))+'%';
  const n=Math.abs(v)>=100?Math.round(v).toLocaleString('en-GB'):Math.abs(v)>=10?v.toFixed(1):v.toFixed(2);
  return unit?n+' '+unit:n;
}
/* Rounds an axis maximum up to a readable step. */
function mbNice(max){
  if(!(max>0))return 1;
  const p=Math.pow(10,Math.floor(Math.log10(max))),f=max/p;
  return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p;
}
const mbCol=i=>`var(--mb-${(i%8)+1})`;
const mbTickUnit=u=>u==='count'?'count':u==='USD'?'USD':u==='%'?'%':'';
/* Axis titles: the measure on the value axis, the grouping or the time step on the other. */
const mbAx=r=>r.axis||{value:'',category:'',series:''};

/* ----- the chart, in SVG; every mark has a tooltip, the table view shows the same numbers ----- */
function mbTip(e,html){const t=$('#mbTip');t.innerHTML=html;t.hidden=false;const r=t.getBoundingClientRect();let x=e.clientX+14,y=e.clientY+14;if(x+r.width>innerWidth-8)x=e.clientX-r.width-14;if(y+r.height>innerHeight-8)y=e.clientY-r.height-14;t.style.left=x+'px';t.style.top=y+'px'}
function mbTipOff(){const t=$('#mbTip');if(t)t.hidden=true}
function mbBind(host,r){
  host.querySelectorAll('[data-tip]').forEach(el=>{
    el.addEventListener('mousemove',e=>mbTip(e,el.dataset.tip));el.addEventListener('mouseleave',mbTipOff);
  });
  const ov=host.querySelector('.mb-over');if(!ov)return;
  const xs=JSON.parse(ov.dataset.xs),cross=host.querySelector('.mb-cross');
  ov.addEventListener('mousemove',e=>{
    const svg=ov.ownerSVGElement,pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;const p=pt.matrixTransform(svg.getScreenCTM().inverse());
    let i=0;xs.forEach((x,k)=>{if(Math.abs(x-p.x)<Math.abs(xs[i]-p.x))i=k});
    cross.setAttribute('x1',xs[i]);cross.setAttribute('x2',xs[i]);cross.style.opacity=1;
    host.querySelectorAll('.mb-dot').forEach(d=>d.style.opacity=+d.dataset.i===i?1:0);
    const rows=r.series.map((s,k)=>({s,k,v:s.values[i]})).sort((a,b)=>(b.v??-1)-(a.v??-1));
    mbTip(e,`<b>${esc(r.labels[i])}</b>${rows.map(o=>`<div class="mb-tr"><i style="background:${mbCol(o.k)}"></i>${esc(o.s.name)}<b>${esc(mbFmt(o.v,r.unit))}</b></div>`).join('')}`);
  });
  ov.addEventListener('mouseleave',()=>{cross.style.opacity=0;host.querySelectorAll('.mb-dot').forEach(d=>d.style.opacity=0);mbTipOff()});
}
function mbLegend(r){
  if(r.series.length<2)return '';
  const t=mbAx(r).series;
  return `<div class="mb-legend" role="list" aria-label="Legend">${t?`<b>${esc(t)}</b>`:''}${r.series.map((s,k)=>`<span role="listitem"><i style="background:${mbCol(k)}"></i>${esc(s.name)}</span>`).join('')}</div>`;
}
function mbTable(r){
  if(r.kind==='number')return `<table class="mb-table"><tr><th>${esc(r.title)}</th><td>${esc(mbFmt(r.total,r.unit))}</td></tr></table>`;
  return `<div class="mb-tscroll"><table class="mb-table"><thead><tr><th>${esc(mbAx(r).category||(r.kind==='time'?'Period':''))}</th>${r.series.map(s=>`<th>${esc(r.series.length>1?s.name:(mbAx(r).value||s.name))}</th>`).join('')}</tr></thead>
    <tbody>${r.labels.map((l,i)=>`<tr><th>${esc(l)}</th>${r.series.map(s=>`<td>${esc(mbFmt(s.values[i],r.unit))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
/* Horizontal bars for categories: the labels stay readable however long they are. */
function mbHBars(r,W){
  W=Math.max(260,W||640);
  const ax=mbAx(r),vals=r.series[0].values,top=Math.max(0,...vals.map(v=>v||0));
  let tick=mbNice((top||1)/4);if(r.unit==='count')tick=Math.max(1,Math.ceil(tick));
  const max=Math.max(tick,Math.ceil(top/tick)*tick);
  const rowH=W<420?24:30,lw=Math.min(170,Math.round(W*.3)),pw=W-lw-64,T=ax.category?22:6,B=44;
  const H=T+vals.length*rowH+B,base=T+vals.length*rowH+2,X=v=>lw+(v/max)*pw;
  const tv=[];for(let v=0;v<=max+1e-9;v+=tick)tv.push(v);
  const grid=tv.map(v=>`<line class="mb-grid-l" x1="${X(v)}" x2="${X(v)}" y1="${T}" y2="${base}"></line><text class="mb-ax" x="${X(v)}" y="${base+16}" text-anchor="middle">${esc(mbFmt(v,mbTickUnit(r.unit)))}</text>`).join('');
  const bars=vals.map((v,i)=>{const w=Math.max(v?3:0,(v||0)/max*pw),y=T+i*rowH+6;
    return `<g data-tip="<b>${esc(esc(r.labels[i]))}</b><br>${esc(esc(ax.value))}: ${esc(mbFmt(v,r.unit))}">
      <text class="mb-lab" x="${lw-10}" y="${y+13}" text-anchor="end">${esc(r.labels[i].length>Math.floor(lw/7)?r.labels[i].slice(0,Math.floor(lw/7)-1)+'…':r.labels[i])}</text>
      <rect class="mb-hit" x="0" y="${y-3}" width="${W}" height="${rowH}"></rect>
      <path class="mb-bar mb-grow-x" style="animation-delay:${i*40}ms" fill="${mbCol(0)}" d="${w?`M${lw},${y} h${w-4} a4,4 0 0 1 4,4 v10 a4,4 0 0 1 -4,4 h-${w-4} z`:''}"></path>
      <text class="mb-val" x="${lw+w+8}" y="${y+13}">${esc(mbFmt(v,r.unit))}</text></g>`}).join('');
  const titles=`${ax.category?`<text class="mb-axt" x="${lw-10}" y="12" text-anchor="end">${esc(ax.category)}</text>`:''}<text class="mb-axt" x="${lw+pw/2}" y="${H-6}" text-anchor="middle">${esc(ax.value)}</text>`;
  return `<svg class="mb-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(r.title)}">${grid}<line class="mb-base" x1="${lw}" x2="${lw}" y1="${T}" y2="${base}"></line><line class="mb-base" x1="${lw}" x2="${lw+pw}" y1="${base}" y2="${base}"></line>${bars}${titles}</svg>`;
}
function mbPie(r){
  const vals=r.series[0].values.map(v=>Math.max(0,v||0)),sum=vals.reduce((a,b)=>a+b,0)||1,R=90,ri=56,cx=110,cy=110;
  let a0=-Math.PI/2;
  const arcs=vals.map((v,i)=>{const a1=a0+v/sum*Math.PI*2,large=a1-a0>Math.PI?1:0,p=(a,rr)=>`${cx+rr*Math.cos(a)},${cy+rr*Math.sin(a)}`;
    const d=v>=sum?`M${cx-R},${cy}a${R},${R} 0 1 0 ${2*R},0a${R},${R} 0 1 0 -${2*R},0M${cx-ri},${cy}a${ri},${ri} 0 1 1 ${2*ri},0a${ri},${ri} 0 1 1 -${2*ri},0`
      :`M${p(a0,R)}A${R},${R} 0 ${large} 1 ${p(a1,R)}L${p(a1,ri)}A${ri},${ri} 0 ${large} 0 ${p(a0,ri)}Z`;
    a0=a1;return v?`<path class="mb-slice" style="animation-delay:${i*60}ms" fill="${mbCol(i)}" d="${d}" data-tip="<b>${esc(esc(r.labels[i]))}</b><br>${esc(mbFmt(v,r.unit))} · ${(v/sum*100).toFixed(0)}%"></path>`:''}).join('');
  const ax=mbAx(r);
  const head=`<li class="mb-phead"><span></span><span>${esc(ax.category||'')}</span><b>${esc(ax.value||'')}</b><small>Share</small></li>`;
  const list=head+r.labels.map((l,i)=>`<li><i style="background:${mbCol(i)}"></i><span>${esc(l)}</span><b>${esc(mbFmt(vals[i],r.unit))}</b><small>${(vals[i]/sum*100).toFixed(0)}%</small></li>`).join('');
  return `<div class="mb-pie"><svg viewBox="0 0 220 220" role="img" aria-label="${esc(r.title)}">${arcs}<text x="110" y="106" text-anchor="middle" class="mb-pie-n">${esc(mbFmt(r.total,r.unit))}</text><text x="110" y="126" text-anchor="middle" class="mb-lab">total</text></svg><ul class="mb-plist">${list}</ul></div>`;
}
/* Time: vertical bars (stacked, grouped or single) or lines; one shared y axis starting at zero. */
function mbTime(r,chart,W){
  W=Math.max(280,W||680);const ax=mbAx(r);const H=W<480?220:320,L=62,Rr=chart==='line'||chart==='area'?(r.series.length<=4&&r.series.length>1?110:16):16,T=12,B=52,pw=W-L-Rr,ph=H-T-B,n=r.labels.length;
  const stacked=chart==='stacked';
  const tops=r.labels.map((_,i)=>stacked?r.series.reduce((a,s)=>a+(s.values[i]||0),0):Math.max(0,...r.series.map(s=>s.values[i]||0)));
  const top=Math.max(0,...tops);let tick=mbNice((top||1)/4);if(r.unit==='count')tick=Math.max(1,Math.ceil(tick));
  const max=Math.max(tick,Math.ceil(top/tick)*tick),y=v=>T+ph-(v/max)*ph,step=pw/n,xc=i=>L+step*i+step/2;
  const tv=[];for(let v=0;v<=max+1e-9;v+=tick)tv.push(v);
  const ticks=tv.map(v=>`<line class="mb-grid-l" x1="${L}" x2="${W-Rr}" y1="${y(v)}" y2="${y(v)}"></line><text class="mb-ax" x="${L-8}" y="${y(v)+4}" text-anchor="end">${esc(mbFmt(v,mbTickUnit(r.unit)))}</text>`).join('');
  const every=Math.ceil(n/Math.floor(pw/70));
  const xl=r.labels.map((l,i)=>i%every?'':`<text class="mb-ax" x="${xc(i)}" y="${H-B+18}" text-anchor="middle">${esc(l.replace('Week of ',''))}</text>`).join('');
  let marks='';
  const ends=[];
  if(chart==='line'||chart==='area'){
    marks=r.series.map((s,k)=>{
      const pts=s.values.map((v,i)=>v==null?null:[xc(i),y(v)]);
      const d=pts.reduce((acc,p,i)=>p?acc+(acc&&pts[i-1]?'L':'M')+p[0].toFixed(1)+','+p[1].toFixed(1):acc,'');
      const area=chart==='area'&&r.series.length===1&&pts.every(Boolean)?`<path class="mb-area" fill="${mbCol(k)}" d="${d}L${xc(n-1)},${y(0)}L${xc(0)},${y(0)}Z"></path>`:'';
      const last=[...pts].reverse().find(Boolean);
      if(r.series.length>1&&r.series.length<=4&&last)ends.push({x:last[0]+8,y:last[1]+4,name:s.name});const end='';
      const dots=pts.map((p,i)=>p?`<circle class="mb-dot" data-i="${i}" cx="${p[0]}" cy="${p[1]}" r="4.5" fill="${mbCol(k)}"></circle>`:'').join('');
      const single=n===1&&last?`<circle cx="${last[0]}" cy="${last[1]}" r="4.5" fill="${mbCol(k)}"></circle>`:'';
      return `${area}<path class="mb-line" pathLength="1" stroke="${mbCol(k)}" d="${d}"></path>${single}${dots}${end}`;
    }).join('');
    ends.sort((a,b)=>a.y-b.y);for(let i=1;i<ends.length;i++)if(ends[i].y-ends[i-1].y<14)ends[i].y=ends[i-1].y+14;
    const over=ends.length?ends[ends.length-1].y-(T+ph+4):0;if(over>0)ends.forEach(e=>e.y-=over);
    marks+=ends.map(e=>`<text class="mb-endl" x="${e.x}" y="${e.y}">${esc(e.name.length>14?e.name.slice(0,13)+'…':e.name)}</text>`).join('');
    marks+=`<line class="mb-cross" x1="0" x2="0" y1="${T}" y2="${T+ph}"></line><rect class="mb-over" data-xs='${JSON.stringify(r.labels.map((_,i)=>+xc(i).toFixed(1)))}' x="${L}" y="${T}" width="${pw}" height="${ph}"></rect>`;
  }else{
    const gap=Math.min(12,step*.25),bw=step-gap,k=r.series.length;
    marks=r.labels.map((lab,i)=>{
      let acc=0;
      const rows=r.series.map((s,j)=>({s,j,v:s.values[i]}));
      const tip=`<b>${esc(esc(lab))}</b>${rows.filter(o=>o.v).map(o=>`<div class=&quot;mb-tr&quot;><i style=&quot;background:${mbCol(o.j)}&quot;></i>${esc(esc(o.s.name))}<b>${esc(mbFmt(o.v,r.unit))}</b></div>`).join('')||'<br>none'}`;
      const bars=rows.map(o=>{
        const v=o.v||0;if(!v)return '';
        if(stacked){const y0=y(acc),y1=y(acc+v);acc+=v;return `<rect class="mb-bar mb-grow-y" style="animation-delay:${i*25}ms" fill="${mbCol(o.j)}" x="${xc(i)-bw/2}" y="${y1}" width="${bw}" height="${Math.max(0,y0-y1-(o.j<k-1?1.5:0))}" rx="${k===1?3:1.5}"></rect>`}
        const w=k>1?bw/k:bw,x=xc(i)-bw/2+(k>1?o.j*w:0);
        return `<rect class="mb-bar mb-grow-y" style="animation-delay:${i*25}ms" fill="${mbCol(o.j)}" x="${x+(k>1?1:0)}" y="${y(v)}" width="${Math.max(1,w-(k>1?2:0))}" height="${y(0)-y(v)}" rx="3"></rect>`;
      }).join('');
      return `<g data-tip="${tip}"><rect class="mb-hit" x="${xc(i)-step/2}" y="${T}" width="${step}" height="${ph}"></rect>${bars}</g>`;
    }).join('');
  }
  const titles=`<text class="mb-axt" transform="translate(14 ${T+ph/2}) rotate(-90)" text-anchor="middle">${esc(ax.value)}</text><text class="mb-axt" x="${L+pw/2}" y="${H-6}" text-anchor="middle">${esc(ax.category)}</text>`;
  return `<svg class="mb-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(r.title)}">${ticks}<line class="mb-base" x1="${L}" x2="${L}" y1="${T}" y2="${y(0)}"></line><line class="mb-base" x1="${L}" x2="${W-Rr}" y1="${y(0)}" y2="${y(0)}"></line>${marks}${xl}${titles}</svg>`;
}
function mbChartHtml(r,view,W){
  if(r.error)return `<p class="mb-err">${esc(r.error)}</p>`;
  if(view==='table'||r.spec.chart==='table')return mbTable(r);
  if(r.kind==='number')return `<div class="mb-hero"><b>${esc(mbFmt(r.total,r.unit))}</b><span>${r.n} record(s), ${esc(r.period.label)}</span></div>`;
  if(!r.n)return `<div class="mb-empty">No records match for ${esc(r.period.label)}. Try a longer period or fewer filters.</div>`;
  if(r.kind==='category')return r.spec.chart==='pie'?mbPie(r):mbHBars(r,W);
  return mbLegend(r)+mbTime(r,r.spec.chart,W);
}

/* ----- the spec as editable chips: what the AI understood, changeable without the AI ----- */
function mbSel(key,opts,cur,label){return `<label class="mb-chip"><span>${esc(label)}</span><select data-k="${key}">${opts.map(([v,t])=>`<option value="${esc(v)}"${String(v)===String(cur??'')?' selected':''}>${esc(t)}</option>`).join('')}</select></label>`}
function mbSpecHtml(){
  const s=MB.spec,ds=MB.cat.datasets[s.dataset];
  const nums=Object.entries(ds.nums);
  const meas=[['count','Count of records'],...(s.measure.op==='share'?[['share','Share where '+s.measure.where.map(f=>`${f.field} ${MB_FOPS[f.op]} ${[].concat(f.value).join(', ')}`).join(' and ')]]:[]),
    ...nums.flatMap(([k,l])=>['sum','avg','median','max'].map(o=>[o+':'+k,`${MB_OPS[o]} ${l.toLowerCase()}`]))];
  const curM=s.measure.op==='count'||s.measure.op==='share'?s.measure.op:s.measure.op+':'+s.measure.field;
  const per=s.period.preset?s.period.preset:'custom';
  const pers=Object.entries(MB_PRESETS);if(per==='custom')pers.unshift(['custom',`${s.period.from||'start'} – ${s.period.to||'today'}`]);
  const chips=[
    mbSel('dataset',Object.entries(MB.cat.datasets).map(([k,d])=>[k,d.label]),s.dataset,'Data'),
    mbSel('measure',meas,curM,'Measure'),
    mbSel('groupBy',[['','Nothing'],...Object.entries(ds.dims)],s.groupBy,'Split by'),
    mbSel('interval',[['','No'],['day','Per day'],['week','Per week'],['month','Per month']],s.interval,'Over time'),
    mbSel('period',pers,per,'Period'),
    mbSel('chart',Object.entries(MB_CHARTS),s.chart,'Chart'),
  ];
  const filters=s.filters.map((f,i)=>`<span class="mb-chip mb-f"><span>Filter</span><b>${esc(ds.dims[f.field]||ds.nums[f.field]||f.field)} ${esc(MB_FOPS[f.op])} ${esc([].concat(f.value).join(', '))}</b><button type="button" data-rmf="${i}" aria-label="Remove filter">×</button></span>`).join('');
  const dimOpts=Object.entries(ds.dims).map(([k,l])=>`<option value="${esc(k)}">${esc(l)}</option>`).join('');
  return `${chips.join('')}${filters}<details class="mb-addf"><summary>+ Filter</summary><div class="mb-addf-b"><select id="mbFField">${dimOpts}</select><select id="mbFVal" multiple size="5"></select><button type="button" class="btn sm" id="mbFAdd">Add</button></div></details>`;
}
function mbFillVals(){
  const f=$('#mbFField');if(!f)return;
  const vals=(MB.cat.datasets[MB.spec.dataset].values[f.value]||[]);
  $('#mbFVal').innerHTML=vals.map(v=>`<option>${esc(v)}</option>`).join('');
}
async function mbRun(spec){
  try{const r=await api('/api/metric-builder/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({spec})});MB.spec=r.spec;MB.result=r;MB.explain='';mbShow()}
  catch(e){toast(e.message,'err')}
}
function mbSpecChange(el){
  const s=JSON.parse(JSON.stringify(MB.spec)),k=el.dataset.k,v=el.value;
  if(k==='dataset')Object.assign(s,{dataset:v,measure:{op:'count'},filters:[],groupBy:null});
  else if(k==='measure'){const [op,field]=v.split(':');s.measure=op==='share'?MB.spec.measure:field?{op,field}:{op};}
  else if(k==='period'){if(v!=='custom')s.period={preset:v}}
  else if(k==='groupBy'||k==='interval')s[k]=v||null;
  else s[k]=v;
  if(k!=='chart'){s.title='';if(k==='interval'&&v&&!['line','area','stacked'].includes(s.chart))s.chart=s.groupBy&&['count','sum'].includes(s.measure.op)?'stacked':'line';if(k==='interval'&&!v&&['line','area','stacked'].includes(s.chart))s.chart='bar';if(k==='groupBy'&&v&&s.chart==='number')s.chart='bar'}
  mbRun(s);
}
function mbShow(){
  const r=MB.result;
  $('#mbResult').hidden=false;
  $('#mbTitle').textContent=r.title;
  setTip($('#mbTitle'),[MB.prompt?'<b>Asked:</b> '+esc(MB.prompt):'',esc(MB.explain||'')].filter(Boolean).join('<br>'));
  $('#mbSpec').innerHTML=mbSpecHtml();mbFillVals();
  const host=$('#mbChart');host.innerHTML=mbChartHtml(r,MB.view,host.clientWidth);mbBind(host,r);
  $('#mbFoot').innerHTML=`<span class="tip-anchor">${r.n} record(s) · ${esc(r.period.label)}${r.kind!=='number'&&r.total!=null&&['count','sum'].includes(r.spec.measure.op)?` · total ${esc(mbFmt(r.total,r.unit))}`:''}</span>`;
  setTip($('#mbFoot .tip-anchor'),(r.notes||[]).map(esc).join('<br>'));
}

/* ----- asking the AI, with the steps shown as they happen ----- */
let MB_STEP=0;
function mbSteps(k){
  MB_STEP=k;$('#mbProgress').hidden=k===0;
  document.querySelectorAll('#mbProgress li').forEach(li=>{const n=+li.dataset.k;li.className=n<k?'done':n===k?'on':''});
}
async function mbAsk(prompt,previous){
  if(MB.busy)return;
  MB.busy=true;$('#mbErr').hidden=true;$('#mbGo').disabled=true;
  mbSteps(1);const t1=setTimeout(()=>MB.busy&&mbSteps(2),500);
  try{
    const r=await api('/api/metric-builder/ask',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prompt,previous})});
    clearTimeout(t1);mbSteps(3);await new Promise(f=>setTimeout(f,250));mbSteps(4);
    MB.spec=r.result.spec;MB.result=r.result;MB.prompt=prompt;MB.explain=r.explain;
    if(!MB.cat)await mbCatalog();
    mbShow();await new Promise(f=>setTimeout(f,350));mbSteps(0);
    $('#mbResult').scrollIntoView({behavior:'smooth',block:'nearest'});
  }catch(e){
    clearTimeout(t1);mbSteps(0);
    $('#mbErr').innerHTML=esc(e.message)+(/provider|API key|model|Settings/i.test(e.message)?' <a href="#" data-mbsettings>Open AI settings</a>':'')+'';$('#mbErr').hidden=false;
    if(!MB.result){if(!MB.cat)await mbCatalog();mbRun({dataset:'bugs',groupBy:'app',period:{preset:'this_month'},chart:'bar'})}
  }finally{MB.busy=false;$('#mbGo').disabled=false}
}
async function mbCatalog(){const r=await api('/api/metric-builder');MB.cat=r.catalog;mbMine(r.saved);return r}

/* ----- saved charts: recomputed from the current data, refreshed every minute while the tab is open ----- */
function mbMine(list){
  $('#mbMineN').textContent=list.length?String(list.length):'';
  $('#mbMine').innerHTML=list.length?list.map(s=>{const r=s.result;return `<article class="mb-card" data-id="${s.id}">
      <header><h4>${esc(s.title||(r&&r.title)||'Chart')}</h4><button type="button" class="mb-x" data-rm="${s.id}" aria-label="Remove" title="Remove">×</button></header>
      <div class="mb-mini"></div>
      <footer><span>${r&&!r.error?`${r.n} record(s) · ${esc(r.period.label)}`:''}</span><button type="button" class="btn sm" data-open="${s.id}">Open</button></footer>
    </article>`}).join('')
    :`<div class="mb-none">No saved charts yet.</div>`;
  MB.saved=list;
  document.querySelectorAll('#mbMine .mb-mini').forEach((h,i)=>{const r=list[i].result;if(!r)return;h.innerHTML=mbChartHtml(r,'chart',h.clientWidth);mbBind(h,r)});
}
async function mbRefresh(){
  if($('#view-process').hidden||PM_TAB!=='build'||document.hidden||MB.busy)return;
  try{const r=await api('/api/metric-builder');MB.cat=r.catalog;mbMine(r.saved);if(MB.spec&&!MB.busy){const x=await api('/api/metric-builder/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({spec:MB.spec})});MB.result=x;const host=$('#mbChart');host.innerHTML=mbChartHtml(x,MB.view,host.clientWidth);mbBind(host,x)}}catch(_){}
}
async function mbOpen(){
  if(!$('#mbTip')){const t=document.createElement('div');t.id='mbTip';t.className='mb-tip';t.hidden=true;document.body.appendChild(t)}
  $('#mbEx').innerHTML=MB_EXAMPLES.map(x=>`<button type="button" class="mb-exb">${esc(x)}</button>`).join('');
  try{await mbCatalog()}catch(e){toast(e.message,'err')}
  clearInterval(MB.timer);MB.timer=setInterval(mbRefresh,60000);
}

$('#mbForm').addEventListener('submit',e=>{e.preventDefault();const q=$('#mbPrompt').value.trim();if(q)mbAsk(q,null)});
$('#mbPrompt').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();$('#mbForm').requestSubmit()}});
$('#mbRefine').addEventListener('submit',e=>{e.preventDefault();const q=$('#mbRefineIn').value.trim();if(q&&MB.spec){mbAsk(q,MB.spec);$('#mbRefineIn').value=''}});
$('#view-process').addEventListener('click',async e=>{
  const ex=e.target.closest('.mb-exb');if(ex){$('#mbPrompt').value=ex.textContent;mbAsk(ex.textContent,null);return}
  if(e.target.closest('[data-mbsettings]')){e.preventDefault();showTab('settings');return}
  const v=e.target.closest('#mbView [data-v]');if(v){MB.view=v.dataset.v;document.querySelectorAll('#mbView button').forEach(b=>b.classList.toggle('on',b===v));mbShow();return}
  const rf=e.target.closest('[data-rmf]');if(rf){const s=JSON.parse(JSON.stringify(MB.spec));s.filters.splice(+rf.dataset.rmf,1);s.title='';mbRun(s);return}
  if(e.target.closest('#mbFAdd')){const vals=[...$('#mbFVal').selectedOptions].map(o=>o.value);if(!vals.length)return toast('Pick at least one value.','err');const s=JSON.parse(JSON.stringify(MB.spec));s.filters.push({field:$('#mbFField').value,op:vals.length>1?'in':'is',value:vals.length>1?vals:vals[0]});s.title='';mbRun(s);return}
  if(e.target.closest('#mbSave')){
    try{await api('/api/metric-builder/saved',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:MB.result.title,prompt:MB.prompt,explain:MB.explain,spec:MB.spec})});toast('Saved to My metrics.');const r=await api('/api/metric-builder');mbMine(r.saved)}catch(x){toast(x.message,'err')}
    return;
  }
  const rm=e.target.closest('[data-rm]');if(rm){if(!confirm('Remove this chart from My metrics?'))return;try{await api('/api/metric-builder/saved/'+rm.dataset.rm,{method:'DELETE'});const r=await api('/api/metric-builder');mbMine(r.saved)}catch(x){toast(x.message,'err')}return}
  const op=e.target.closest('[data-open]');if(op){const s=(MB.saved||[]).find(x=>x.id===op.dataset.open);if(s){MB.prompt=s.prompt;MB.explain=s.explain;MB.spec=s.spec;MB.result=s.result;MB.view='chart';mbShow();$('#mbResult').scrollIntoView({behavior:'smooth',block:'start'})}}
});
$('#view-process').addEventListener('change',e=>{
  if(e.target.id==='mbFField')return mbFillVals();
  const s=e.target.closest('#mbSpec select[data-k]');if(s)mbSpecChange(s);
});
/* The charts are drawn at the width they have, so text stays at its real size: redraw when the window changes. */
let MB_RS=0;
addEventListener('resize',()=>{clearTimeout(MB_RS);MB_RS=setTimeout(()=>{if($('#view-process').hidden||PM_TAB!=='build')return;if(MB.result&&!$('#mbResult').hidden)mbShow();if(MB.saved)mbMine(MB.saved)},200)});
