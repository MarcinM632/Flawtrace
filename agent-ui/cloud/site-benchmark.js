// The benchmark on the public site: the latest live run of all three benchmark tickets (eval/history.jsonl), shown as
// it was measured. Only a full run counts (a single ticket would pick the easy part); with none, the section is left out.
const path = require('path');
const fs = require('fs');

const EVAL_DIR = path.join(__dirname, '..', 'eval');
const ALL = ['BENCH-1', 'BENCH-2', 'BENCH-3'];
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// What ran the agents: Claude Code on a developer machine, or an API key on Flawtrace's own agent loop (the cloud).
const engineNote = (e) => {
  const m = /^api:([\w-]+)\/(.+)$/.exec(String(e || ''));
  return m ? `The agents ran as in Flawtrace Cloud: on an API key (${m[1] === 'anthropic' ? 'Anthropic' : m[1]}, model ${m[2]}), through Flawtrace's own agent loop.` : 'The agents ran on Claude through Claude Code, on a developer machine.';
};
const PHASES = ['static', 'whitebox', 'api', 'ui']; // the phases with a score line of their own
/** The latest full run in which every phase ran (a run whose API or UI phase never started measures the setup), or null. */
function latestFull(evalDir = EVAL_DIR) {
  let runs = [];
  try { runs = fs.readFileSync(path.join(evalDir, 'history.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }); } catch (_) { return null; }
  const full = runs.filter((r) => r && r.kind !== 'stability' && !r.phases && typeof r.recall === 'number' && r.total > 0
    && (!r.tickets || ALL.every((t) => r.tickets.includes(t))) && r.phase && PHASES.every((k) => r.phase[k] != null));
  return full.length ? full[full.length - 1] : null;
}

/** When the history changed, so a cached page is built again. */
function stamp(evalDir = EVAL_DIR) { try { return fs.statSync(path.join(evalDir, 'history.jsonl')).mtimeMs; } catch (_) { return 0; } }

/** The section for the landing page ('' without a full run). */
function section(evalDir = EVAL_DIR) {
  const r = latestFull(evalDir);
  if (!r) return '';
  const pct = (x) => Math.round(x * 100) + '%';
  const date = new Date(r.at).toISOString().slice(0, 10);
  const rows = [
    ['Seeded defects found', `${r.found} of ${r.total} (${pct(r.recall)})`],
    ['False alarms (traps reported as defects)', String(r.falseAlarms)],
    ...(r.precision != null ? [['Findings that point at a planted defect', pct(r.precision)]] : []),
    ...(r.costUsd != null ? [['AI cost of the whole run', '$' + Number(r.costUsd).toFixed(2)]] : []),
    ...(r.minutes != null ? [['Time', `${r.minutes} min`]] : []),
    ['Measured', `${date}${r.commit ? ', version ' + String(r.commit).slice(0, 7) : ''}`],
  ];
  return `<section id="measured">
  <div class="wrap two">
    <div>
      <h2>Measured, not claimed</h2>
      <p class="sub">We run Flawtrace against a small web shop in which we planted defects on purpose, so we know every one of them, and correct behaviour that only looks wrong, as traps. Three tickets go through the whole flow: review, code analysis, test design, API and UI runs. The table shows the latest full run as it came out, not the best one.</p>
      <p class="fine">Your results depend on your product, your tickets and the model you choose. ${esc(engineNote(r.engine))}</p>
    </div>
    <table class="facts"><tbody>${rows.map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</tbody></table>
  </div>
</section>`;
}

module.exports = { section, latestFull, stamp };
