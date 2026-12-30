// UI Tests: the accepted run first, the agent only for what changed.
// When the user accepts a fully passed run, its recorded browser actions (the Playwright code the server ran, from the
// navigation log) and its report become the baseline of that scenario on that site. The next run of the same scenario
// first replays the baseline without a model (lib/ui-confirm.js replay: a fresh browser, literal arguments only, never
// evaluated) and looks for the evidence of every PASS line again, each text after the action where the run saw it, or
// missed it (lib/ui-shown.js): a name in the field it was typed into is no proof that it was saved.
//   - all checks show their evidence again: the run ends here, VERIFIED, in seconds and without tokens;
//   - something changed (a check's evidence is gone, or the replay broke at a step): the agent runs as usual and is
//     told where the replay broke and which checks held, so it starts there.
// The baseline is replaced when a newer run of the scenario is accepted. QA_UI_BASELINE=0 turns it off.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const normGoal = (g) => String(g || '').toLowerCase().replace(/\s+/g, ' ').trim();
const key = (url, goal) => crypto.createHash('sha1').update(new URL(url).origin + '\n' + normGoal(goal)).digest('hex').slice(0, 20);
const stepsFile = (dir, runId, kind = '') => path.join(dir, 'steps', String(runId).replace(/[^\w-]/g, '') + kind + '.json');
const SHOWN = '.shown'; // the file beside the actions of a run: what its checks rest on

/**
 * Keeps the replayable actions of a finished run (small: the code lines only), so it can become a baseline on accept.
 * facts: what its PASS lines rest on (lib/ui-shown.js facts), read from pages that are gone after the run.
 */
function saveSteps(dir, runId, navLines, facts = null) {
  const lines = (navLines || []).filter(require('./ui-shown').isStep)
    .map((l) => (l.kind === 'time' ? { kind: 'time', tool: l.tool, to: l.to } : l.kind === 'mail' ? { kind: 'mail', tool: l.tool, to: l.to, subject: l.subject, links: l.links, codes: l.codes } : { kind: 'action', tool: l.tool, ...(l.code ? { code: String(l.code) } : { answer: l.answer }), from: l.from, url: l.url, target: l.target, ...(l.rows ? { rows: l.rows } : {}), ...(l.user ? { user: l.user } : {}) }));
  if (!lines.length) return false;
  fs.mkdirSync(path.dirname(stepsFile(dir, runId)), { recursive: true });
  fs.writeFileSync(stepsFile(dir, runId), JSON.stringify(lines.slice(0, 300)));
  if (facts) fs.writeFileSync(stepsFile(dir, runId, SHOWN), JSON.stringify(facts));
  return true;
}

/** The kept actions of a run, or null. */
function readSteps(dir, runId, kind = '') { try { return JSON.parse(fs.readFileSync(stepsFile(dir, runId, kind), 'utf8')); } catch (_) { return null; } }

/** The accepted run becomes the baseline of its scenario. Returns false when its actions were not kept. */
function accept(dir, meta) {
  // Only a fully passed run is a baseline: the actions of failed runs are kept too, for the retest of defects.
  if (!/^VERIFIED\b/i.test(meta.reportStatus || '') || meta.partial) return false;
  // Its records are deleted after the test, so a replay without them would fail for no reason of the page.
  if (meta.dataBatch) return false;
  const steps = readSteps(dir, meta.id), shown = readSteps(dir, meta.id, SHOWN);
  if (!steps || !meta.url || !meta.ticket || !steps.length) return false;
  const b = { runId: meta.id, at: Date.now(), goal: meta.ticket, url: meta.url, device: meta.device || '', ...(meta.at ? { time: meta.at } : {}), report: meta.report || '', steps, ...(shown ? { shown } : {}) };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, key(meta.url, meta.ticket) + '.json'), JSON.stringify(b));
  fs.rmSync(path.join(dir, 'visual', key(meta.url, meta.ticket)), { recursive: true, force: true }); // the look is taken again from the new flow
  return true;
}

/** The baseline of this scenario on this site (same device, started at the same time), or null. */
function find(dir, { url, goal, device = '', at = '' }) {
  try {
    const b = JSON.parse(fs.readFileSync(path.join(dir, key(url, goal) + '.json'), 'utf8'));
    return (b.device || '') === (device || '') && (b.time || '') === at ? b : null;
  } catch (_) { return null; }
}

/** Per PASS line of the baseline report: held (its quoted evidence came back), changed, or no evidence to look for. now: a replay, or its texts. */
const judgePasses = (report, now, who = [], shown = null) => { const s = require('./ui-shown'); return s.hold(report, s.story(now, { who }), shown); };

/**
 * Replays the baseline and judges its checks. allHeld is true only when every action ran and every PASS line has
 * evidence that came back: a check without a quote cannot be confirmed by a machine, so the agent runs then.
 */
async function check({ baseline, url, secrets = {}, storageFile = '', device = '', launch = null, mail = null, visual = null, access = null, users = [], time = null }) {
  const t0 = Date.now();
  const { replay } = require('./ui-confirm');
  const { dataTag } = require('./uitest'), { expectFacts } = require('./ui-shown');
  // Visual check (lib/ui-visual.js): visual = { dir, key, runId }. The first replay in which every check holds makes
  // the visual baseline (each checkpoint taken twice, for the noise mask); later ones are compared with it.
  const vis = visual ? require('./ui-visual') : null;
  const making = vis && !vis.has(visual.dir, visual.key);
  const rec = vis ? vis.recorder({ twice: making }) : null;
  let r;
  try {
    r = await replay({ url, navLines: baseline.steps, secrets, storageFile, device, launch, tag: dataTag(baseline.runId, JSON.stringify(baseline.steps || [])), mail, visual: rec, access, users, time, at: baseline.time || '', expect: expectFacts(baseline.shown) });
  } catch (e) { r = { ran: 0, of: (baseline.steps || []).length, stop: String(e && e.message || e).slice(0, 200), texts: [] }; }
  const checks = judgePasses(baseline.report, r, [], baseline.shown);
  const held = checks.filter((c) => c.result === 'held').length;
  const allHeld = !r.stop && r.ran === r.of && r.of > 0 && checks.length > 0 && held === checks.length;
  let look = null;
  if (rec && !r.stop && rec.points.length) {
    try { look = making ? (allHeld ? vis.saveBaseline(visual.dir, visual.key, rec.points, { runId: visual.runId }) : null) : vis.compare(visual.dir, visual.key, rec.points, { runId: visual.runId }); } catch (e) { look = { error: String(e.message || e).slice(0, 160), points: [], changed: 0 }; }
  }
  return { ...(look ? { visual: look } : {}), runId: baseline.runId, acceptedAt: baseline.at, ran: r.ran, of: r.of, stop: r.stop || '', checks, held, allHeld, seconds: Math.round((Date.now() - t0) / 1000) };
}

/** One line for the run log. */
function text(c) {
  if (!c) return '';
  const changed = c.checks.filter((x) => x.result === 'changed').length;
  const blind = c.checks.filter((x) => x.result === 'no evidence').length;
  return `Accepted run ${c.runId} replayed without the model: ${c.ran} of ${c.of} action(s), ${c.held} of ${c.checks.length} check(s) held`
    + (changed ? `, ${changed} changed` : '') + (blind ? `, ${blind} without quoted evidence` : '') + ` (${c.seconds} s)`
    + (c.allHeld ? '. Nothing changed: the run ends without the agent.' : '. The agent verifies the scenario.') + (c.stop ? ` Stopped: ${c.stop}` : '');
}

/** The part of the agent's prompt: where the replay broke and what held, so the agent starts at what changed. */
function promptText(c) {
  if (!c || c.allHeld) return '';
  const changed = c.checks.filter((x) => x.result === 'changed');
  const held = c.checks.filter((x) => x.result === 'held').map((x) => x.ref);
  return `REGRESSION REPLAY: before you started, the app replayed the accepted run of this scenario (${new Date(c.acceptedAt).toISOString().slice(0, 10)}) without a model: ${c.ran} of ${c.of} recorded action(s) ran.\n`
    + (c.stop ? `- The replay broke at: ${c.stop}\n  The page probably changed there (another label, another step, a moved control): start your verification at that step.\n` : '')
    + (changed.length ? `- These checks of the accepted report no longer showed their evidence:\n${changed.map((x) => `  ${x.line}  (${[['not seen again', x.missing], ['still there', x.still || []]].filter(([, l]) => l.length).map(([what, l]) => `${what}: ${l.map((q) => '"' + q + '"').join(', ')}`).join('; ')})`).join('\n')}\n` : '')
    + (held.length ? `- These checks showed the same evidence again: ${held.join(', ')}. Verify them as usual, they are less likely to have changed.\n` : '')
    + 'Your report is about the page as it is now; the replay is only a hint where to look first.\n\n';
}

module.exports = { accept, check, find, judgePasses, key, normGoal, promptText, readSteps, saveSteps, text };
