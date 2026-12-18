// QA Agents UI: raport jako karty. Klasyczny skrypt: wszystkie pliki z js/ dzielą jeden zakres globalny.
/* The server parses the report (lib/report-format.js) and sends it as `view`; null means the raw text is shown.
   Cards follow the Autotests case card: what happened, step by step, expected vs actual. */
const RV_VERDICT={SUKCES:'p-done','RAPORT OK':'p-done','PROJEKT OK':'p-done',BŁĄD:'p-failed',NIEWERYFIKOWALNE:'p-running',PRZERWANO:'p-cancelled'};
function rvPill(v){if(!v)return '';const k=Object.keys(RV_VERDICT).find(x=>String(v).toUpperCase().includes(x));return `<span class="pill ${RV_VERDICT[k]||'p-cancelled'}"><span class="d"></span>${esc(enS(v))}</span>`}
function rvSteps(steps){
  if(!steps||!steps.length)return '';
  return '<ol class="fc-steps">'+steps.map(s=>'<li'+(s.bad?' class="bad"':s.obs?' class="obs"':'')+'>'+(s.bad?'<b>Here it went wrong:</b> ':s.obs?'<b>Here you see it:</b> ':'')+esc(s.text)+'</li>').join('')+'</ol>';
}
function rvCmp(exp,act,expLabel,actLabel){
  if(!exp&&!act)return '';
  return '<div class="fc-cmp'+(exp?'':' one')+'">'+(exp?`<div><span>${expLabel||'Expected'}</span>${esc(exp)}</div>`:'')+`<div class="act"><span>${actLabel||'Actual'}</span>${esc(act||'—')}</div></div>`;
}
const RV_SCOPE={ZROBIONO:'ok',POMINIĘTO:'warn','NIE DA SIĘ PRZEZ MCP':'muted'};
function rvQamcp(v){
  let h=`<div class="rv-head">${rvPill(v.verdict)}<p>${esc(v.summary||'')}</p></div>`;
  if(v.scope.length)h+='<div class="rv-sec"><h5>What was asked</h5><ul class="rv-scope">'+v.scope.map(s=>`<li class="${RV_SCOPE[s.tag]||'muted'}"><span class="rv-tag">${esc(enS(s.tag))}</span><span>${esc(s.text)}</span></li>`).join('')+'</ul></div>';
  if(v.steps.length)h+=`<div class="rv-sec"><h5>${v.format==='legacy'?'Replication':'What was done'}</h5>${rvSteps(v.steps)}</div>`;
  if(v.errors.length)h+='<div class="rv-sec"><h5>Errors</h5>'+v.errors.map((e,i)=>'<div class="fc"><div class="fc-h"><span class="fc-t2">'+esc(e.title||('Error '+(i+1)))+'</span>'+(e.kind?`<span class="rv-kind">${esc(enS(e.kind))}</span>`:'')+'</div>'
    +'<div class="rv-chips">'+(e.step?`<span>step ${esc(e.step)}</span>`:'')+(e.endpoint?`<span class="mono">${esc(e.endpoint)}</span>`:'')+(!e.endpoint&&e.where?`<span>${esc(e.where)}</span>`:'')+'</div>'
    +rvCmp(e.expected,e.actual,'Expected','Got')+(e.gate?`<div class="rv-line"><b>Defect check:</b> ${esc(e.gate)}</div>`:'')+'</div>').join('')+'</div>';
  if(v.skipped)h+=`<div class="rv-line"><b>Skipped:</b> ${esc(v.skipped)}</div>`;
  if(v.endState)h+=`<div class="rv-line"><b>Left the environment:</b> ${esc(v.endState)}</div>`;
  return h;
}
function rvAnalysis(v){
  let h=`<div class="rv-head">${rvPill(v.verdict)}<p><span class="mono">${esc(v.ticket)}</span>${v.cases.length?` · ${v.cases.length} finding${v.cases.length>1?'s':''}`:''}</p></div>`;
  if(v.none)h+=`<div class="muted-note">${esc(enT(v.none))}</div>`;
  h+=v.cases.map(c=>'<div class="fc"><div class="fc-h"><span class="fc-t2"><span class="rv-n">'+c.n+'</span>'+esc(c.title)+'</span></div>'
    +rvCmp(c.expected,c.actual,'Should be',c.expected?'Happens':'What happens')
    +(c.impact?`<div class="rv-line"><b>Why it matters:</b> ${esc(enT(c.impact))}</div>`:'')
    +(c.steps.length?'<h6 class="rv-h6">How to reproduce</h6>'+rvSteps(c.steps):'')
    +(c.proof?`<div class="rv-proof"><span>Evidence</span><code>${esc(c.proof)}</code></div>`:'')+'</div>').join('');
  if(v.integration)h+=`<div class="rv-line"><b>Integrations checked:</b> ${esc(v.integration)}</div>`;
  if(v.outside)h+=`<div class="rv-line"><b>Outside the change:</b> ${esc(v.outside)}</div>`;
  if(v.manual)h+=`<div class="rv-line"><b>To check by hand:</b> ${esc(v.manual)}</div>`;
  if(v.clean)h+=`<div class="rv-line"><b>Checked and clean:</b> ${esc(v.clean)}</div>`;
  if(v.coverage)h+=`<div class="rv-line mono">${esc(v.coverage)}</div>`;
  return h;
}
function rvDesign(v){
  let h=`<div class="rv-head">${rvPill(v.verdict)}<p>${esc(v.title)}</p></div>`;
  if(v.head.length)h+='<dl class="rv-kv">'+v.head.map(x=>`<dt>${esc(x.k)}</dt><dd>${esc(x.v)}</dd>`).join('')+'</dl>';
  h+=v.sections.map(s=>'<div class="fc"><div class="fc-h"><span class="fc-t2"><span class="rv-n">'+s.n+'</span>'+esc(s.title)+'</span>'+(s.technique?`<span class="rv-kind">${esc(s.technique)}</span>`:'')+'</div>'
    +'<div class="rv-checks">'+s.checks.map(c=>`<div class="rv-check"><div class="a">${esc(c.action)}</div><div class="e">${c.expected?'→ '+esc(c.expected):''}</div>${c.src?`<code>${esc(c.src)}</code>`:''}</div>`).join('')+'</div>'
    +(s.notCovered&&s.notCovered!=='-'?`<div class="rv-line"><b>Not covered:</b> ${esc(s.notCovered)}</div>`:'')+'</div>').join('');
  if(v.confirm.length)h+='<div class="rv-sec"><h5>To confirm before testing</h5><ul class="rv-confirm">'+v.confirm.map(c=>`<li>${esc(c)}</li>`).join('')+'</ul></div>';
  return h;
}
function rvAudit(m){
  const a=m.audit;if(!a)return '';
  const vf=a.verifier;
  const vTxt=vf?(vf.ran?` A second agent (the verifier) checked ${vf.checked||'the'} claims against the sources.`:` The verifier did not run${vf.error?': '+esc(vf.error):''}.`):'';
  const what=m.agent==='qamcp'||m.agent==='execution'||m.agent==='pentest'?'every endpoint named in the report was really called in this run':`every file:line evidence${a.checked?` (${a.checked})`:''} exists in the downloaded code`;
  if(a.noCode&&!vf)return '';
  const was=a.corrected?' The agent corrected the report after the first check found: '+esc((a.before||[]).map(i=>i.text).join('; ')):'';
  if(!a.issues.length)return `<div class="rv-audit ok">${ico('check',13)} <span><b>Report check passed:</b> ${a.noCode?'':what+'.'}${vTxt}${was}</span></div>`;
  return `<div class="rv-audit bad"><b>Report check: ${a.issues.length} problem${a.issues.length>1?'s':''} the agent did not fix</b>${vTxt}<ul>${a.issues.map(i=>`<li>${esc(i.text)}</li>`).join('')}</ul></div>`;
}
/* Skills of the run (lib/skill-use.js): which of its own skills a folder agent loaded, or which were in the prompt. */
function rvSkills(m){
  const s=m.skills;if(!s)return '';
  if(!s.expected.length){
    const miss=s.inPromptMissing||[];
    return `<div class="rv-audit ${miss.length?'bad':'ok'}">${ico(miss.length?'shield':'check',13)} <span><b>Skills in the prompt:</b> ${esc(s.inPrompt.join(', ')||'none')}${miss.length?`. Missing SKILL.md, so not given to the agent: ${esc(miss.join(', '))}`:''}.</span></div>`;
  }
  const used=s.expected.length-s.missing.length;
  const sub=(s.loaded||[]).filter(x=>x.who==='sub').map(x=>x.name);
  const opt=(s.optional||[]).filter(n=>(s.loaded||[]).some(x=>x.name===n));
  return `<div class="rv-audit ${s.missing.length?'bad':'ok'}">${ico(s.missing.length?'shield':'check',13)} <span><b>Skills loaded: ${used} of ${s.expected.length}</b>`
    +(s.missing.length?`. Not loaded: ${esc(s.missing.join(', '))}`:'')
    +(opt.length?`. Also loaded (when needed): ${esc(opt.join(', '))}`:'')
    +(sub.length?`. Loaded by a sub-agent: ${esc(sub.join(', '))}`:'')+'.</span></div>';
}
/* Pentest only: endpoint coverage the APP measured from the call log (catalogue vs. endpoints really called),
   so "full sweep" is a fact, not the model's claim. Shown as covered/total plus the endpoints never exercised. */
function rvCoverage(m){
  const c=m.coverage;if(m.agent!=='pentest'||!c||!c.available||!c.total)return '';
  const full=c.pct>=100;
  const un=c.uncovered||[],gaps=(c.byGroup||[]).filter(g=>g.covered<g.total);
  return `<div class="rv-audit ${full?'ok':'bad'}">${ico(full?'check':'shield',13)} <span><b>Endpoint coverage (measured by the app from the call log): ${c.covered}/${c.total} exercised (${c.pct}%).</b> `
    +(un.length?'Never exercised: '+un.slice(0,30).map(esc).join(', ')+(un.length>30?`, … (+${un.length-30} more)`:'')+'.':'Every catalogue endpoint was called at least once.')
    +(gaps.length?'<ul>'+gaps.map(g=>`<li>${esc(g.group)}: ${g.covered}/${g.total}</li>`).join('')+'</ul>':'')
    +'</span></div>';
}
/* Pentest only: the app's static repo scan (secrets + SAST + SCA), measured from the repo files, so the
   code layer the MCP API cannot see is a fact, not the model's claim. Shown as counts plus the worst findings. */
const SEV_RANK={critical:0,high:1,medium:2,low:3};
function rvRepoScan(m){
  const s=m.repoScan;if(m.agent!=='pentest'||!s||!s.available)return '';
  const c=s.counts||{};const serious=(c.critical||0)+(c.high||0);
  const top=(s.findings||[]).slice().sort((a,b)=>SEV_RANK[a.severity]-SEV_RANK[b.severity]).slice(0,20);
  const head=c.total?`<b>Static repo scan (app, ${s.scannedFiles} files): ${c.total} finding${c.total>1?'s':''} — ${c.critical||0} critical, ${c.high||0} high, ${c.medium||0} medium, ${c.low||0} low</b> (secrets ${c.secret||0}, SAST ${c.sast||0}, SCA ${c.sca||0}).`
    :`<b>Static repo scan (app): ${s.scannedFiles} files scanned, no secret / SAST / SCA findings.</b>`;
  return `<div class="rv-audit ${serious?'bad':'ok'}">${ico(serious?'shield':'check',13)} <span>${head}`
    +(top.length?'<ul>'+top.map(f=>`<li><b>${esc(f.severity)}</b> · ${esc(f.scanner)} · ${esc(f.rule)}${f.cwe?' ('+esc(f.cwe)+')':''} — ${esc(f.file||'')}${f.line?':'+f.line:''}${f.snippet?' <span class="mono">'+esc(f.snippet.slice(0,90))+'</span>':''}</li>`).join('')+'</ul>':'')
    +(c.total>top.length?`<div class="rv-line">… and ${c.total-top.length} more.</div>`:'')
    +(s.limited?'<div class="rv-line">Scan hit a size/file limit — not exhaustive. For full SAST/SCA run Semgrep/osv-scanner in a dedicated runner.</div>':'')
    +'</span></div>';
}
/* Pentest only: the app's transport/HTTP scan of the target (security headers, cookie flags, TLS, CORS),
   the layer the MCP API cannot see. A few safe GETs, measured by the app. */
function rvTransport(m){
  const t=m.transport;if(m.agent!=='pentest'||!t)return '';
  if(!t.available)return t.reason?`<div class="rv-audit"><span><b>Transport/HTTP scan: not run</b> (${esc(t.reason)}).</span></div>`:'';
  const c=t.counts||{};const serious=(c.critical||0)+(c.high||0);
  const top=(t.findings||[]).slice().sort((a,b)=>SEV_RANK[a.severity]-SEV_RANK[b.severity]).slice(0,20);
  const head=c.total?`<b>Transport/HTTP scan (app): ${c.total} finding${c.total>1?'s':''} — ${c.critical||0} critical, ${c.high||0} high, ${c.medium||0} medium, ${c.low||0} low.</b>`
    :`<b>Transport/HTTP scan (app): no header / cookie / TLS / CORS issues.</b>`;
  return `<div class="rv-audit ${serious?'bad':'ok'}">${ico(serious?'shield':'check',13)} <span>${head}`
    +(top.length?'<ul>'+top.map(f=>`<li><b>${esc(f.severity)}</b> · ${esc(f.rule)}${f.cwe?' ('+esc(f.cwe)+')':''} — ${esc(f.title||'')}</li>`).join('')+'</ul>':'')
    +'</span></div>';
}
/* Test design only: technique coverage the APP computed (lib/test-techniques.js) from the specification and the rule
   models, and the traceability matrix business case → point → check → sources → coverage items, every source looked up. */
const TECH_LABEL={EP:'Equivalence partitioning',BVA:'Boundary values',DT:'Decision table',ST:'State transition',PW:'Pairwise'};
function rvTechniques(m){
  const t=m.techniques;if(m.agent!=='design'||!t||!t.targets)return '';
  const kinds=Object.entries(t.byTechnique||{});
  if(!kinds.length&&!(t.problems||[]).length&&!(t.modelCheck||[]).length&&!t.static)return '';
  const full=t.targets.every(x=>!x.missing.length)&&!(t.modelCheck||[]).some(x=>/mismatch|unresolved|no-source/.test(x.status))&&!(t.static&&(t.static.unaddressed.length||t.static.questionsMissing));
  return `<div class="rv-audit ${full?'ok':'bad'}">${ico(full?'check':'shield',13)} <span><b>Technique coverage (computed by the app from the specification and the rule models):</b> `
    +(kinds.length?kinds.map(([k,b])=>`${esc(TECH_LABEL[k]||k)} ${b.covered}/${b.required}${b.excused?` (+${b.excused} excused)`:''}`).join(' · '):'no technique items cited')
    +(t.targets.length?'<ul>'+t.targets.map(x=>`<li><code>${esc(x.target)}</code> ${x.covered}/${x.required}${x.optional?`, optional ${x.optionalCovered}/${x.optional}`:''}${x.missing.length?' — missing '+x.missing.slice(0,8).map(esc).join(', ')+(x.missing.length>8?', …':''):''}</li>`).join('')+'</ul>':'')
    +((t.problems||[]).length?'<div class="rv-line"><b>Gaps in the rules:</b><ul>'+t.problems.slice(0,10).map(p=>`<li>${esc(p)}</li>`).join('')+'</ul></div>':'')
    +((t.modelCheck||[]).length?'<div class="rv-line"><b>Rule models checked against their source:</b> '+t.modelCheck.map(x=>`<code>${esc(x.id)}</code> ${esc(x.status)}${x.missing&&x.missing.length?' ('+x.missing.slice(0,3).map(esc).join('; ')+')':''}`).join(' · ')+'</div>':'')
    +(t.static?`<div class="rv-line"><b>Static review findings:</b> ${t.static.findings-t.static.unaddressed.length}/${t.static.findings} answered${t.static.questions?`, open questions ${t.static.questions-t.static.questionsMissing}/${t.static.questions} in To confirm`:''}</div>`:'')
    +'</span></div>';
}
const TRACE_ST={traced:'ok',unresolved:'bad','no-source':'bad'};
function rvTrace(m){
  const t=m.traceability;if(m.agent!=='design'||!t||!t.rows||!t.rows.length)return '';
  const s=t.summary,ok=!s.unresolved&&!s.noSource;
  const src=r=>r.sources.map(x=>`<span class="tr-src ${x.status}" title="${esc(x.kind+': '+x.status+(x.why?' — '+x.why:''))}">${esc(x.ref)}</span>`).join(' ');
  return `<details class="rv-audit ${ok?'ok':'bad'} tr-box"><summary>${ico(ok?'check':'shield',13)} <b>Traceability (checked by the app): ${s.traced}/${s.checks} checks have a source the app found</b>${s.unresolved?` · ${s.unresolved} with a source that does not exist`:''}${s.noSource?` · ${s.noSource} without a source`:''} · ${s.withItems} tied to a technique item</summary>
    <div class="tr-wrap"><table class="tr"><tr><th>Business case</th><th>Check</th><th>Expected</th><th>Sources</th><th>Coverage items</th></tr>`
    +t.rows.map(r=>`<tr class="${TRACE_ST[r.status]||''}"><td>${esc(r.bc.join(' ')||'—')}</td><td><b>${esc(r.check)}</b> ${esc(r.action)}</td><td>${esc(r.expected)}</td><td>${src(r)||'—'}</td><td class="mono">${r.items.map(esc).join('<br>')||'—'}</td></tr>`).join('')
    +`</table></div><button class="btn sm" onclick="traceCsv(this)" data-run="${esc(m.id||'')}">Download as CSV</button></details>`;
}
function traceCsv(btn){
  const m=(window.__traceRuns||{})[btn.dataset.run];if(!m)return;
  const q=v=>'"'+String(v==null?'':v).replace(/"/g,'""')+'"';
  const rows=[['Business case','Point','Title','Technique','Check','Action','Expected','Sources','Coverage items','Status'],
    ...m.rows.map(r=>[r.bc.join(' '),r.section,r.title,r.technique,r.check,r.action,r.expected,r.sources.map(s=>s.ref+' ['+s.status+']').join('; '),r.items.join(' '),r.status])];
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([rows.map(r=>r.map(q).join(',')).join('\n')],{type:'text/csv'}));a.download='traceability-'+(btn.dataset.run||'design')+'.csv';a.click();
}
/** Full report block: audit, cards, and the raw text one click away. */
function reportBlock(m,v){
  const body=v.kind==='qamcp'?rvQamcp(v):v.kind==='analysis'?rvAnalysis(v):rvDesign(v);
  if(m.traceability&&m.traceability.rows){window.__traceRuns=window.__traceRuns||{};window.__traceRuns[m.id||'']=m.traceability;}
  return rvAudit(m)+rvCoverage(m)+rvTechniques(m)+rvTrace(m)+rvRepoScan(m)+rvTransport(m)+'<div class="rv">'+body+'</div><details class="rv-raw"><summary>Raw report text</summary><pre>'+esc(enT(m.report||''))+'</pre></details>';
}
