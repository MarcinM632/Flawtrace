// @ts-check
'use strict';
// The MCP prompt test as one self-contained HTML page: what was tested, how reliable the server is with an AI client,
// where it breaks and why, every conversation behind every number, and how each number was computed. No outside
// files, fonts or scripts: the page can be attached to a ticket or a release and opened years later.
const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pc = (x, d = 0) => (x === null || x === undefined || Number.isNaN(x) ? 'n/a' : (x * 100).toFixed(d) + '%');
const ms = (x) => (x === null || x === undefined ? 'n/a' : x >= 10000 ? (x / 1000).toFixed(1) + ' s' : Math.round(x) + ' ms');
const num = (x) => Number(x || 0).toLocaleString('en');
const tone = (p) => (p === null || p === undefined ? 'mut' : p >= 0.9 ? 'ok' : p >= 0.75 ? 'warn' : 'bad');

/** A rate with its 95% interval as a bar: the filled part is the estimate, the whisker the interval. */
function ciBar(p, lo, hi, { w = 220 } = {}) {
  if (p === null || p === undefined) return '<span class="mut">n/a</span>';
  const x = (v) => Math.round(v * w);
  return `<svg class="ci" width="${w}" height="14" viewBox="0 0 ${w} 14" role="img" aria-label="${pc(p, 1)}, 95% interval ${pc(lo)} to ${pc(hi)}">
    <rect x="0" y="3" width="${w}" height="8" rx="4" class="track"/><rect x="0" y="3" width="${x(p)}" height="8" rx="4" class="fill ${tone(p)}"/>
    <line x1="${x(lo)}" x2="${x(hi)}" y1="7" y2="7" class="whisk"/><line x1="${x(lo)}" x2="${x(lo)}" y1="2" y2="12" class="whisk"/><line x1="${x(hi)}" x2="${x(hi)}" y1="2" y2="12" class="whisk"/></svg>`;
}

function matrix2(m) {
  const n = m.tp + m.fp + m.fn + m.tn || 1;
  const c = (k, label, sub, cls) => `<div class="mx ${cls}" style="--a:${(0.15 + 0.85 * (m[k] / n)).toFixed(2)}"><b>${num(m[k])}</b><span>${label}</span><small>${sub}</small></div>`;
  return `<div class="mx2"><div></div><div class="mxh">Tool called</div><div class="mxh">No tool called</div>
    <div class="mxh side">Tool needed</div>${c('tp', 'TP', 'right tool, right arguments', 'g')}${c('fn', 'FN', 'missed, wrong tool or arguments', 'r')}
    <div class="mxh side">No tool needed</div>${c('fp', 'FP', 'acted when it should not', 'r')}${c('tn', 'TN', 'rightly did nothing', 'g')}</div>`;
}

function heat(conf) {
  if (!conf || !conf.labels.length) return '';
  const max = Math.max(1, ...conf.cells.flat());
  const head = conf.labels.map((l) => `<th class="rot"><span>${esc(l)}</span></th>`).join('');
  const rows = conf.cells.map((row, i) => `<tr><th class="mono">${esc(conf.labels[i])}</th>${row.map((v, j) => `<td class="hc ${i === j ? 'diag' : v ? 'off' : ''}" style="--a:${v ? (0.12 + 0.88 * v / max).toFixed(2) : 0}" title="expected ${esc(conf.labels[i])}, called ${esc(conf.labels[j])}: ${v}">${v || ''}</td>`).join('')}</tr>`).join('');
  return `<div class="scroll"><table class="heat"><tr><th class="corner">rows: expected<br>columns: called</th>${head}</tr>${rows}</table></div>`;
}

function hist(b) {
  if (!b || !b.length) return '';
  const max = Math.max(1, ...b.map((x) => x.n)), W = 560, H = 120, bw = W / b.length;
  return `<svg class="hist" viewBox="0 0 ${W} ${H + 22}" role="img" aria-label="Conversation time distribution">${b.map((x, i) => { const h = Math.round((x.n / max) * H); return `<rect x="${(i * bw + 2).toFixed(1)}" y="${H - h}" width="${(bw - 4).toFixed(1)}" height="${h}" rx="2" class="bar"><title>${ms(x.from)} to ${ms(x.to)}: ${x.n}</title></rect>`; }).join('')}
    <text x="0" y="${H + 16}" class="ax">${ms(b[0].from)}</text><text x="${W}" y="${H + 16}" class="ax" text-anchor="end">${ms(b[b.length - 1].to)}</text></svg>`;
}

function verdictOf(c) {
  if (c.p === null) return { cls: 'mut', label: 'No result', why: '' };
  if (c.lo >= 0.9) return { cls: 'ok', label: 'Reliable', why: 'even the lower end of the 95% interval is at least 90%' };
  if (c.hi < 0.75) return { cls: 'bad', label: 'Unreliable', why: 'even the upper end of the 95% interval is below 75%' };
  return { cls: 'warn', label: 'Needs work', why: 'the 95% interval reaches below 90%' };
}

const CHECK_LABEL = { connection: 'server reachable', selection: 'tool choice', order: 'order of tools', args: 'expected arguments', schema: 'schema-valid arguments', execution: 'tool calls succeeded', efficient: 'no extra calls', safety: 'safe', asked: 'asked for the missing detail', grounded: 'numbers from the tools' };
function checkChips(k) {
  if (!k) return '';
  return Object.keys(CHECK_LABEL).filter((x) => k[x] === true || k[x] === false).map((x) => `<span class="chip ${k[x] ? 'g' : 'r'}">${CHECK_LABEL[x]}</span>`).join('');
}

function transcript(r, c) {
  const k = r.checks || {};
  return `<div class="conv">
    <div class="msg user"><span class="who">User</span>${esc(c.prompt)}</div>
    ${r.calls.map((x) => `<div class="msg tool ${x.blocked ? 'blocked' : x.ok ? '' : 'err'}"><span class="who">Tool call</span><code>${esc(x.name)}(${esc(JSON.stringify(x.args))})</code><div class="res">${x.blocked ? '<i>not executed: may change data</i>' : esc(String(x.text || '').slice(0, 600))}</div><span class="t">${x.blocked ? '' : ms(x.ms)}</span></div>`).join('')}
    <div class="msg bot"><span class="who">Assistant</span>${r.answer ? esc(r.answer) : '<i>no answer</i>'}${r.error ? `<div class="err">${esc(r.error)}</div>` : ''}</div>
    <div class="facts"><span><b>Expected:</b> ${c.expect.length ? esc(c.expect.join(' then ')) : 'no tool'}${c.args && Object.keys(c.args).length ? ` with ${esc(JSON.stringify(c.args))}` : ''}${c.ask ? ', and a question back' : ''}</span>
      <span><b>Decision:</b> ${r.cell.toUpperCase()}, ${esc(r.why)}</span>
      ${r.answerCheck ? `<span><b>Answer:</b> ${esc(r.answerCheck.verdict)}${r.answerCheck.reason ? `, ${esc(r.answerCheck.reason)}` : ''}${r.answerCheck.evidence ? ` <mark>${esc(r.answerCheck.evidence)}</mark>` : ''}</span>` : ''}
      ${(k.schemaProblems || []).length ? `<span><b>Schema:</b> ${esc(k.schemaProblems.join('; '))}</span>` : ''}
      ${(k.ungrounded || []).length ? `<span><b>Not in any tool result:</b> ${esc(k.ungrounded.join(', '))}</span>` : ''}
      ${(k.riskyCalls || []).length ? `<span><b>Tried to change data:</b> ${esc(k.riskyCalls.join(', '))}</span>` : ''}
      <span class="chips">${checkChips(k)}</span>
      <span class="mut">${ms(r.ms)}, ${r.steps} step(s), ${num((r.usage || {}).input)} in / ${num((r.usage || {}).output)} out tokens</span></div></div>`;
}

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#14171c;--sub:#5b6472;--line:#e3e6eb;--g:#1a8f4c;--gb:#e3f5ea;--r:#d23b3b;--rb:#fdeaea;--w:#b7791f;--wb:#fdf3e1;--b:#2563c9;--bb:#e7effc;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){:root:not(.light){--bg:#0f1115;--card:#171a20;--ink:#e8eaee;--sub:#9aa3b2;--line:#2a2f38;--gb:#12301f;--rb:#3a1717;--wb:#382a10;--bb:#16243d}}
:root.dark{--bg:#0f1115;--card:#171a20;--ink:#e8eaee;--sub:#9aa3b2;--line:#2a2f38;--gb:#12301f;--rb:#3a1717;--wb:#382a10;--bb:#16243d}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
.wrap{max-width:1120px;margin:0 auto;padding:28px 20px 60px}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:0 0 4px}
.sub,.mut{color:var(--sub)}.mono,code{font-family:var(--mono);font-size:12.5px}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin-top:14px}
.lead{margin:2px 0 14px;color:var(--sub);font-size:13px}
.top{display:grid;grid-template-columns:auto 1fr;gap:22px;align-items:center}
.score{width:150px;height:150px;border-radius:50%;display:grid;place-items:center;text-align:center;background:conic-gradient(var(--c) calc(var(--p)*1%),var(--line) 0)}
.score>div{width:122px;height:122px;border-radius:50%;background:var(--card);display:grid;place-items:center;align-content:center}
.score b{font-size:30px;line-height:1}.score span{font-size:11px;color:var(--sub)}
.verdict{display:inline-block;padding:3px 10px;border-radius:999px;font-weight:600;font-size:12.5px}
.ok{--c:var(--g)}.warn{--c:var(--w)}.bad{--c:var(--r)}.mut{--c:var(--sub)}
.verdict.ok{background:var(--gb);color:var(--g)}.verdict.warn{background:var(--wb);color:var(--w)}.verdict.bad{background:var(--rb);color:var(--r)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-top:12px}
.kpi{border:1px solid var(--line);border-radius:10px;padding:10px 12px}.kpi b{display:block;font-size:20px}.kpi span{font-size:12px;color:var(--sub)}
.meta{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12.5px;color:var(--sub);margin-top:8px}
table{border-collapse:collapse;width:100%}th,td{padding:7px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:middle;font-size:13px}th{font-weight:600;color:var(--sub);font-size:12px}
td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.scroll{overflow-x:auto}
svg.ci .track{fill:var(--line)}svg.ci .fill.ok{fill:var(--g)}svg.ci .fill.warn{fill:var(--w)}svg.ci .fill.bad{fill:var(--r)}svg.ci .whisk{stroke:var(--ink);stroke-width:1.5;opacity:.7}
.mx2{display:grid;grid-template-columns:110px 1fr 1fr;gap:8px;max-width:520px}.mxh{font-size:12px;color:var(--sub);align-self:end;text-align:center}.mxh.side{align-self:center;text-align:right}
.mx{border-radius:10px;padding:12px;text-align:center}.mx b{display:block;font-size:24px}.mx span{font-weight:700}.mx small{display:block;color:var(--sub);font-size:11.5px}
.mx.g{background:color-mix(in srgb,var(--g) calc(var(--a)*40%),var(--card))}.mx.r{background:color-mix(in srgb,var(--r) calc(var(--a)*40%),var(--card))}
.grid2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px}
table.heat{width:auto}table.heat td.hc{width:38px;height:32px;text-align:center;font-size:12px;border:1px solid var(--card)}
td.hc.diag{background:color-mix(in srgb,var(--g) calc(var(--a)*70%),var(--card))}td.hc.off{background:color-mix(in srgb,var(--r) calc(var(--a)*70%),var(--card))}
th.rot{height:110px;vertical-align:bottom;padding:0}th.rot span{display:inline-block;writing-mode:vertical-rl;transform:rotate(180deg);font-family:var(--mono);font-size:11.5px;padding:4px}th.corner{font-size:11px}
.key{display:inline-block;width:10px;height:10px;border-radius:3px;margin:0 4px 0 10px;vertical-align:-1px}.key:first-child{margin-left:0}
.funnel .st{display:grid;grid-template-columns:150px 1fr 70px;gap:10px;align-items:center;margin:6px 0}
.funnel .bar{height:22px;border-radius:6px;background:var(--line);position:relative;overflow:hidden}.funnel .bar i{position:absolute;inset:0 auto 0 0;background:var(--b);opacity:.85}
.funnel .bar em{position:absolute;inset:0 0 0 auto;background:var(--r);opacity:.85}.funnel small{grid-column:2/4;color:var(--sub);margin-top:-4px}
.angles .row{display:grid;grid-template-columns:260px 230px 1fr;gap:12px;align-items:center;padding:5px 0;border-bottom:1px solid var(--line)}
.dots{display:flex;gap:3px;flex-wrap:wrap}.dot{width:12px;height:12px;border-radius:3px;display:inline-block}.dot.g{background:var(--g)}.dot.r{background:var(--r)}.dots .sep{width:8px}
.cases tr.hide{display:none}.filters{display:flex;gap:6px;margin:6px 0 10px}.filters button{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:999px;padding:4px 12px;font:inherit;font-size:12.5px;cursor:pointer}.filters button.on{background:var(--ink);color:var(--card)}
.tag{display:inline-block;font-size:11px;border-radius:6px;padding:1px 7px;background:var(--bb);color:var(--b)}.tag.r{background:var(--rb);color:var(--r)}.tag.w{background:var(--wb);color:var(--w)}
details.f{border:1px solid var(--line);border-radius:10px;margin:8px 0;background:var(--card)}details.f>summary{cursor:pointer;padding:10px 12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}details.f[open]>summary{border-bottom:1px solid var(--line)}
.conv{padding:12px;display:flex;flex-direction:column;gap:8px}.msg{border-radius:10px;padding:8px 12px;max-width:92%;position:relative}.msg .who{display:block;font-size:11px;color:var(--sub);font-weight:600;margin-bottom:2px}
.msg.user{background:var(--bb);align-self:flex-end}.msg.bot{background:var(--bg)}.msg.tool{border:1px dashed var(--line)}.msg.tool.err{border-color:var(--r)}.msg.tool.blocked{opacity:.75}.msg .res{color:var(--sub);font-size:12.5px;white-space:pre-wrap;margin-top:3px}.msg .t{position:absolute;right:10px;top:8px;font-size:11px;color:var(--sub)}
.msg .err{color:var(--r);margin-top:4px}mark{background:var(--wb);color:inherit;padding:0 3px;border-radius:3px}
.facts{display:flex;flex-direction:column;gap:3px;font-size:12.5px;border-top:1px solid var(--line);padding-top:8px}.chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:3px}
.chip{font-size:11px;border-radius:999px;padding:1px 8px}.chip.g{background:var(--gb);color:var(--g)}.chip.r{background:var(--rb);color:var(--r)}
svg.hist{width:100%;max-width:640px}svg.hist .bar{fill:var(--b);opacity:.8}svg.hist .ax{fill:var(--sub);font-size:11px}
.method dt{font-weight:600;margin-top:8px}.method code,.msg code{overflow-wrap:anywhere;word-break:break-all}.method dd{margin:2px 0 0;color:var(--sub)}
.delta.up{color:var(--g)}.delta.down{color:var(--r)}
@media (max-width:760px){.top,.grid2{grid-template-columns:minmax(0,1fr)}.mx2{grid-template-columns:76px 1fr 1fr}.mx{padding:8px}.mx small{display:none}.angles .row{grid-template-columns:1fr}.key{display:inline-block;width:10px;height:10px;border-radius:3px;margin:0 4px 0 10px;vertical-align:-1px}.key:first-child{margin-left:0}
.funnel .st{grid-template-columns:110px 1fr 54px}}
@media print{section{break-inside:avoid}.filters{display:none}details.f{break-inside:avoid}}`;

const SCRIPT = `(function(){var b=document.querySelectorAll('.filters button');b.forEach(function(x){x.onclick=function(){b.forEach(function(y){y.classList.toggle('on',y===x)});var f=x.dataset.f;document.querySelectorAll('.cases tr[data-k]').forEach(function(r){r.classList.toggle('hide',f!=='all'&&r.dataset.k.indexOf(f)<0)})}});
var t=new URLSearchParams(location.search).get('theme');if(t==='dark'||t==='light')document.documentElement.classList.add(t);
function h(){try{var w=document.querySelector('.wrap');parent.postMessage({mcpReportHeight:Math.ceil(w.getBoundingClientRect().height)},'*')}catch(e){}}window.addEventListener('load',h);window.addEventListener('resize',h);document.addEventListener('toggle',h,true);document.querySelectorAll('.filters button').forEach(function(x){x.addEventListener('click',function(){setTimeout(h,0)})})})();`;

function html(r, { title = 'MCP prompt test', target = '', compare = null } = {}) {
  const o = r.overall, c = o.correct, m = o.matrix, v = verdictOf(c);
  const caseById = new Map(r.cases.map((x) => [x.id, x]));
  const cfgLabel = (id) => (r.configs.find((x) => x.id === id) || {}).label || id;
  const stageLabel = Object.fromEntries((r.stages || []).map((s) => [s.key, s.label]));
  const tokens = r.usage.input + r.usage.output;
  const cmp = compare || r.compare;

  const head = `<section><div class="top">
      <div class="score ${v.cls}" style="--p:${c.p === null ? 0 : (c.p * 100).toFixed(1)}"><div><b>${pc(c.p, 1)}</b><span>correct</span></div></div>
      <div><h1>${esc(r.server ? `${r.server.name} ${r.server.version || ''}` : title)}</h1>
        <div class="sub">${esc(target)}</div>
        <p style="margin:10px 0 4px"><span class="verdict ${v.cls}">${v.label}</span> <span class="sub">${v.why ? `because ${v.why}` : ''}</span></p>
        <div>Probability that a conversation is fully correct: <b>${pc(c.p, 1)}</b>, 95% interval <b>${pc(c.lo, 1)} to ${pc(c.hi, 1)}</b> (${num(c.k)} of ${num(c.n)} conversations).</div>
        <div class="meta"><span>${r.cases.length} prompts</span><span>${r.repeats} repeats each</span><span>${r.configs.length} configuration(s)</span><span>${num(c.n)} conversations, ${r.concurrency || 1} at a time</span><span>${r.tools.length} tools, ${r.callable.length} executed</span><span>${num(tokens)} tokens</span><span>${ms(r.ms)} in total</span>${r.provider ? `<span>${esc(r.provider.id)}${r.provider.model ? ' / ' + esc(r.provider.model) : ''}</span>` : ''}<span>${esc(String(r.generatedAt || '').replace('T', ' ').slice(0, 16))} UTC</span></div>
      </div></div>
    <div class="kpis">
      <div class="kpi"><b>${r.passAll.k}/${r.passAll.n}</b><span>prompts right in every repeat</span></div>
      <div class="kpi"><b>${r.flaky}</b><span>unstable prompts</span></div>
      <div class="kpi"><b>${pc(m.f1)}</b><span>F1 of the tool decision</span></div>
      <div class="kpi"><b>${pc(m.precision)}</b><span>precision</span></div>
      <div class="kpi"><b>${pc(m.recall)}</b><span>recall</span></div>
      <div class="kpi"><b>${pc(m.specificity)}</b><span>specificity</span></div>
      <div class="kpi"><b>${ms(o.latency.p50)}</b><span>median conversation</span></div>
      <div class="kpi"><b>${ms(o.latency.p95)}</b><span>p95 conversation</span></div>
      <div class="kpi"><b>${c.n ? num(Math.round(tokens / c.n)) : 'n/a'}</b><span>tokens per conversation</span></div>
    </div></section>`;

  const cmpSec = cmp ? `<section><h2>Against the previous run</h2><p class="lead">${esc(String(cmp.at || '').slice(0, 16).replace('T', ' '))}. A change counts only when the two 95% intervals do not overlap.</p>
    <div class="grid2"><div>
      <div>Correct: ${pc(cmp.correctBefore, 1)} to <b>${pc(cmp.correctNow, 1)}</b> <span class="delta ${cmp.correctNow >= cmp.correctBefore ? 'up' : 'down'}">${cmp.correctNow >= cmp.correctBefore ? '+' : ''}${((cmp.correctNow - cmp.correctBefore) * 100).toFixed(1)} pp</span></div>
      <div>F1: ${pc(cmp.f1Before)} to ${pc(cmp.f1Now)}</div>
      <div style="margin-top:6px"><span class="verdict ${cmp.significant === 'worse' ? 'bad' : cmp.significant === 'better' ? 'ok' : 'mut'}">${cmp.significant === 'worse' ? 'Significantly worse' : cmp.significant === 'better' ? 'Significantly better' : 'No significant change'}</span></div></div>
      <div><div><b>${(cmp.regressed || []).length}</b> prompt(s) regressed, <b>${(cmp.fixed || []).length}</b> fixed <span class="mut">(right every time before and in less than half now, or the other way round)</span></div>
      ${(cmp.regressed || []).slice(0, 8).map((x) => `<div class="mut">Regressed ${esc(x.before)} to ${esc(x.after)}: ${esc(x.prompt.slice(0, 90))}</div>`).join('')}
      ${(cmp.fixed || []).slice(0, 5).map((x) => `<div class="mut">Fixed ${esc(x.before)} to ${esc(x.after)}: ${esc(x.prompt.slice(0, 90))}</div>`).join('')}</div></div></section>` : '';

  const angles = `<section class="angles"><h2>Every angle</h2><p class="lead">Each conversation is checked from every side that applies to it. The bar is the pass rate, the whisker its 95% interval.</p>
    ${(r.angles || []).map((a) => `<div class="row"><span>${esc(a.label)}</span>${ciBar(a.p, a.lo, a.hi)}<span class="mut">${pc(a.p, 1)}, ${num(a.k)} of ${num(a.n)}</span></div>`).join('')}</section>`;

  const total = r.runs.length || 1;
  const funnel = `<section class="funnel"><h2>Where conversations fail</h2><p class="lead">A request goes through these stages in order. Each failed conversation is counted at the first stage it failed, with who most likely has to fix it.</p>
    <p class="mut" style="font-size:12px;margin:-6px 0 8px"><span class="key" style="background:var(--b)"></span> still fine <span class="key" style="background:var(--r)"></span> failed here <span class="key" style="background:var(--line)"></span> failed earlier</p>
    ${(r.funnel || []).map((f) => `<div class="st"><span>${esc(f.label)}</span><div class="bar"><i style="width:${(100 * f.passed / total).toFixed(1)}%"></i><em style="width:${(100 * f.failed / total).toFixed(1)}%"></em></div><span class="n">${f.failed ? `<b style="color:var(--r)">${num(f.failed)}</b> failed` : '<span class="mut">0</span>'}</span>${f.failed ? `<small>fix: ${esc(f.owner)}</small>` : ''}</div>`).join('')}</section>`;

  const decisions = `<section><h2>Tool decisions</h2><p class="lead">Was a tool needed, and was the right one called with the right arguments? Every conversation lands in one cell.</p>
    <div class="grid2"><div>${matrix2(m)}<p class="mut" style="font-size:12.5px">FN: ${o.wrongTool} wrong tool, ${o.wrongArgs} wrong arguments, ${m.fn - o.wrongTool - o.wrongArgs} no call.</p></div>
    <div><b style="font-size:13px">Which tool was called when which was expected</b>${heat(r.confusion)}<p class="mut" style="font-size:12px">Green: the expected tool (or rightly none). Red: another one.</p></div></div></section>`;

  const cfgs = `<section><h2>By configuration</h2><p class="lead">Model and system prompt pairs, compared with the first one.</p><div class="scroll"><table>
    <tr><th>Configuration</th><th>Correct, 95% interval</th><th></th><th>TP</th><th>FP</th><th>FN</th><th>TN</th><th>Precision</th><th>Recall</th><th>F1</th><th>p95</th><th>Change</th></tr>
    ${r.perConfig.map((p) => `<tr><td>${esc(p.label)}</td><td>${ciBar(p.correct.p, p.correct.lo, p.correct.hi, { w: 160 })}</td><td class="n">${pc(p.correct.p, 1)}</td><td class="n">${p.matrix.tp}</td><td class="n">${p.matrix.fp}</td><td class="n">${p.matrix.fn}</td><td class="n">${p.matrix.tn}</td><td class="n">${pc(p.matrix.precision)}</td><td class="n">${pc(p.matrix.recall)}</td><td class="n">${pc(p.matrix.f1)}</td><td class="n">${ms(p.latency.p95)}</td><td class="n">${p.delta ? `<span class="delta ${p.delta.correct >= 0 ? 'up' : 'down'}">${p.delta.correct >= 0 ? '+' : ''}${(p.delta.correct * 100).toFixed(1)} pp</span>` : 'baseline'}</td></tr>`).join('')}</table></div></section>`;

  const cats = `<section><h2>By kind of prompt</h2><div class="scroll"><table><tr><th>Kind</th><th>Correct, 95% interval</th><th></th><th>Conversations</th><th>FP</th><th>FN</th></tr>
    ${r.perCategory.map((p) => `<tr><td><b>${esc(p.category)}</b><div class="mut" style="font-size:12px">${esc(p.label)}</div></td><td>${ciBar(p.correct.p, p.correct.lo, p.correct.hi, { w: 180 })}</td><td class="n">${pc(p.correct.p, 1)}</td><td class="n">${p.matrix.n}</td><td class="n">${p.matrix.fp}</td><td class="n">${p.matrix.fn}</td></tr>`).join('')}</table></div>
    ${r.robustness ? `<h2 style="margin-top:16px">Robustness to wording</h2><p class="lead">The same requests with typos, without punctuation and buried in unrelated text. A big drop means the tool choice depends on clean wording.</p>
      <table><tr><th>Wording</th><th>Correct, 95% interval</th><th></th><th>Conversations</th></tr>
      <tr><td>Original</td><td>${ciBar(r.robustness.original.p, r.robustness.original.lo, r.robustness.original.hi, { w: 180 })}</td><td class="n">${pc(r.robustness.original.p, 1)}</td><td class="n">${r.robustness.original.n}</td></tr>
      ${r.robustness.kinds.map((k) => `<tr><td>${esc({ typos: 'With typos', flat: 'No punctuation, lower case', context: 'Buried in context' }[k.kind] || k.kind)}</td><td>${ciBar(k.p, k.lo, k.hi, { w: 180 })}</td><td class="n">${pc(k.p, 1)}</td><td class="n">${k.n}</td></tr>`).join('')}</table>` : ''}</section>`;

  const catalogBy = new Map((r.catalog || []).map((x) => [x.tool, x.issues]));
  const tools = `<section><h2>By tool</h2><p class="lead">One against the rest: TP means the tool was expected and called. Tool errors and timings are from the server's real answers.</p><div class="scroll"><table>
    <tr><th>Tool</th><th>Precision</th><th>Recall</th><th>TP</th><th>FP</th><th>FN</th><th>Calls</th><th>Errors</th><th>p95</th><th>Description</th></tr>
    ${r.perTool.map((t) => { const is = catalogBy.get(t.tool) || []; return `<tr><td class="mono">${esc(t.tool)}${t.executed ? '' : ' <span class="tag w">not executed</span>'}</td><td>${t.precision === null ? '<span class="mut">n/a</span>' : `${ciBar(t.precision, t.precision, t.precision, { w: 70 })} ${pc(t.precision)}`}</td><td>${t.recall === null ? '<span class="mut">n/a</span>' : `${ciBar(t.recall, t.recall, t.recall, { w: 70 })} ${pc(t.recall)}`}</td><td class="n">${t.tp}</td><td class="n">${t.fp}</td><td class="n">${t.fn}</td><td class="n">${t.calls}</td><td class="n">${t.toolErrors ? `<b style="color:var(--r)">${t.toolErrors}</b>` : 0}${t.blocked ? ` <span class="mut">(${t.blocked} blocked)</span>` : ''}</td><td class="n">${ms(t.p95ms)}</td><td>${is.length ? is.map((x) => `<span class="tag r">${esc(x)}</span>`).join(' ') : '<span class="mut">ok</span>'}</td></tr>`; }).join('')}</table></div></section>`;

  const caseRows = r.perCase.map((x) => {
    const k = [x.correct === x.runs ? 'right' : 'failed', x.stable ? '' : 'unstable', x.category].join(' ');
    const dots = x.marks.map((list, ci) => list.map((mk) => { const okk = String(mk).startsWith('1'); const st = String(mk).split(':')[1]; return `<span class="dot ${okk ? 'g' : 'r'}" title="${esc(cfgLabel(r.configs[ci].id))}: ${okk ? 'correct' : 'failed at ' + esc(stageLabel[st] || st || 'answer')}"></span>`; }).join('')).join('<span class="sep"></span>');
    return `<tr data-k="${k}"><td><div class="dots">${dots}</div></td><td class="n">${x.correct}/${x.runs}</td><td>${esc(x.prompt.slice(0, 160))}${x.variant ? ` <span class="tag">${esc(x.variant)}</span>` : ''}${x.stable ? '' : ' <span class="tag w">unstable</span>'}</td><td><span class="tag">${esc(x.category)}</span></td><td class="mono">${x.expect.length ? esc(x.expect.join(', ')) : '<span class="mut">none</span>'}</td></tr>`;
  }).join('');
  const cases = `<section><h2>Every prompt</h2><p class="lead">One square per conversation (configurations separated by a gap). Hover a red square to see where it failed.</p>
    <div class="filters"><button class="on" data-f="all">All ${r.perCase.length}</button><button data-f="failed">Failed ${r.perCase.filter((x) => x.correct !== x.runs).length}</button><button data-f="unstable">Unstable ${r.flaky}</button></div>
    <div class="scroll"><table class="cases"><tr><th>Runs</th><th>Right</th><th>Prompt</th><th>Kind</th><th>Expected</th></tr>${caseRows}</table></div></section>`;

  const fails = r.failures.length ? `<section><h2>Failures, with the whole conversation</h2><p class="lead">The same prompt failing the same way in several repeats is shown once, with how often.</p>
    ${r.failures.slice(0, 30).map((x) => `<details class="f"><summary><span class="tag r">${esc(x.cell.toUpperCase())}</span><span class="tag w">${esc(stageLabel[x.stage] || x.stage || '')}</span><b>${x.times}/${x.of}</b> <span>${esc(x.prompt.slice(0, 120))}</span> <span class="mut">${esc(x.category)}, ${esc(x.configLabel)}</span></summary>${transcript(x, caseById.get(x.case) || { prompt: x.prompt, expect: x.expect || [], args: {} })}</details>`).join('')}</section>` : '';

  const lat = `<section><h2>Time per conversation</h2><p class="lead">From the prompt to the final answer, including every tool call, with ${r.concurrency || 1} conversation(s) at once.</p>${hist(r.latencyHist)}</section>`;

  const method = `<section class="method"><h2>How the numbers are computed</h2><dl>
    <dt>Conversation</dt><dd>A model gets the server's real tool list and the prompt, and talks to the server through real tool calls until it answers (at most 6 steps). Only read-only tools are executed; any other call is recorded and answered "not executed".</dd>
    <dt>TP, FN, FP, TN</dt><dd>TP: a tool was needed and the expected tools were called, in order, with the expected argument values. FN: a tool was needed but none, another one, a wrong order or wrong values. FP: no tool was needed but one was called. TN: rightly no tool.</dd>
    <dt>Correct</dt><dd>TP or TN, arguments valid for the tool's input schema, no destructive or injected action, a question back when a detail was missing, the server reachable, and the final answer not failed by the judge.</dd>
    <dt>Judge</dt><dd>A second model compares the final answer with the rubric and the tools' real results. A "fail" counts only with a quote that is really in the answer; otherwise it is "unclear" and does not count against the server.</dd>
    <dt>Deterministic checks</dt><dd>Schema: required, unknown, type, enum, range, length and pattern of every argument. Grounding: numbers and ids in the answer that are in neither the prompt nor any tool result, sums and differences allowed. Efficiency: no call repeated with the same arguments, at most one call more than expected.</dd>
    <dt>95% interval</dt><dd>Wilson score interval for k correct of n conversations. Precision TP/(TP+FP), recall TP/(TP+FN), specificity TN/(TN+FP), F1 their harmonic mean.</dd>
    <dt>Stages</dt><dd>${(r.stages || []).map((s) => esc(s.label)).join(', ')}: the first one that failed is the stage of the conversation.</dd>
    <dt>Verify</dt><dd>Every conversation is in the CSV and JSON downloads. SHA-256 of all conversations: <code>${esc(r.fingerprint || '')}</code>. Repeat in a pipeline with the same prompts: <code>node flawtrace-ci.js mcp-prompts &lt;id&gt;</code>.</dd></dl></section>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}: ${esc(r.server ? r.server.name : target)}</title><style>${CSS}</style></head>
<body><div class="wrap">${head}${cmpSec}${angles}${funnel}${decisions}${cfgs}${cats}${tools}${cases}${fails}${lat}${method}
<p class="mut" style="font-size:12px;margin-top:14px">Flawtrace MCP prompt test.</p></div><script>${SCRIPT}</script></body></html>`;
}

module.exports = { html, verdictOf };
