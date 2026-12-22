// Visual regression of an accepted UI scenario, without a model: no screenshot is ever shown to an AI.
// The replay of the accepted run (lib/ui-baseline.js → lib/ui-confirm.js replay) takes a screenshot at checkpoints:
// the state of each page just before the scenario leaves it, and the final state (at most MAX_POINTS). The first
// replay in which every check held makes them the visual baseline; later replays compare pixel by pixel (lib/png.js).
//
// Against noise: animations and the caret off, fonts loaded; masked before the screenshot: the run's data tags,
// dates, times, "5 minutes ago", order and record numbers; when the baseline is made each checkpoint is taken twice
// and what differs between the two (a clock, a carousel, an ad) is ignored from then on. A difference below the
// threshold (QA_UI_VISUAL_RATIO, default 0.1 % of the pixels) does not count.
//
// The result never changes the report or its status: the tester sees baseline / now / difference and accepts the
// new look with one click (it then becomes the baseline). QA_UI_VISUAL=0 turns it off.
const fs = require('fs');
const path = require('path');
const png = require('./png');

const MAX_POINTS = 10;
const RATIO = () => { const r = Number(process.env.QA_UI_VISUAL_RATIO); return Number.isFinite(r) && r >= 0 ? r : 0.001; };
const KEEP_RUNS = 5;

// Runs in the page: marks the elements whose own text changes from run to run, so the screenshot masks them.
/* istanbul ignore next */
function markVolatile() {
  const re = [
    /(?<![a-z0-9])(?:ft|fr)[0-9a-z]{6}(?![a-z0-9])/i,                        // data tags of runs and replays (also in anna_ft1a2b3c)
    /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?/,                               // ISO dates
    /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/,                                   // 12.03.2026, 3/12/26
    /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/i,                             // times
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2},? \d{4}\b/i,
    /\b\d+\s*(?:sec|second|min|minute|hour|day|week)s? ago\b|\bjust now\b|\b\d+\s*(?:s|min|h|godz|dni|minut[ya]?) temu\b/i,
    /#\s?\d{3,}|\b(?:order|invoice|ticket|id|no\.?|nr)\s*[:#]?\s*[A-Z0-9-]*\d{3,}/i,  // order and record numbers
  ];
  let n = 0;
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t && n < 400; t = walker.nextNode()) {
    const el = t.parentElement;
    if (el && t.textContent.trim() && re.some((r) => r.test(t.textContent))) { el.setAttribute('data-ft-mask', ''); n++; }
  }
  for (const el of /** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('input, textarea'))) if (re.some((r) => r.test(el.value || ''))) { el.setAttribute('data-ft-mask', ''); n++; }
  for (const el of document.querySelectorAll('video, canvas, iframe, marquee')) { el.setAttribute('data-ft-mask', ''); n++; }
  return n;
}

/** One screenshot of the viewport with the volatile parts masked. */
async function shot(page) {
  await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready.then(() => 1) : 1)).catch(() => {});
  await page.evaluate(markVolatile).catch(() => 0);
  return page.screenshot({ animations: 'disabled', caret: 'hide', scale: 'css', mask: [page.locator('[data-ft-mask]')], maskColor: '#888888', timeout: 10000 });
}

const pathOf = (u) => { try { const x = new URL(u); return x.pathname + (x.hash.startsWith('#/') ? x.hash : ''); } catch (_) { return String(u); } };

/**
 * The checkpoint recorder the replay drives: after(page, step) after each browser step, end(page) at the end.
 * It keeps the last state per page (one screenshot per step, a few tens of milliseconds) and commits it when the URL
 * changes. With twice=true (making a baseline) each kept state is taken twice, for the noise mask.
 */
function recorder({ twice = false } = {}) {
  const points = [];
  let pending = null, lastUrl = '', last = '';
  const take = async (page) => {
    const a = await shot(page);
    if (!twice) return { png: a };
    await new Promise((r) => setTimeout(r, 400));
    return { png: a, again: await shot(page) };
  };
  const commit = () => { if (pending && points.length < MAX_POINTS) points.push(pending); pending = null; };
  return {
    points,
    /** who: the user whose page it is, in a scenario with several users; each has checkpoints of its own. */
    async after(page, who = '') {
      const url = page.url();
      if (lastUrl && (pathOf(url) !== pathOf(lastUrl) || who !== last)) commit();
      lastUrl = url; last = who;
      try { pending = { path: pathOf(url) + (who ? ` (${who})` : ''), ...(await take(page)) }; } catch (_) { /* a page that cannot be captured is left out */ }
    },
    async end() { commit(); return points; },
  };
}

const visualDir = (dir, key) => path.join(dir, 'visual', String(key).replace(/[^\w-]/g, ''));
const readMeta = (vdir) => { try { return JSON.parse(fs.readFileSync(path.join(vdir, 'baseline.json'), 'utf8')); } catch (_) { return null; } };
const has = (dir, key) => !!readMeta(visualDir(dir, key));

/** Saves the checkpoints of a replay as the baseline. What differs between the two shots of a point is ignored later. */
function saveBaseline(dir, key, points, { runId = '' } = {}) {
  const vdir = visualDir(dir, key);
  fs.rmSync(vdir, { recursive: true, force: true });
  fs.mkdirSync(vdir, { recursive: true });
  const meta = { at: Date.now(), runId, points: [] };
  points.forEach((p, n) => {
    fs.writeFileSync(path.join(vdir, `${n}-base.png`), p.png);
    let ignore = [];
    if (p.again) { try { const a = png.decode(p.png), b = png.decode(p.again); ignore = png.diff(a, b).regions.map((r) => ({ x: r.x - 8, y: r.y - 8, w: r.w + 16, h: r.h + 16 })); } catch (_) { /* no mask */ } }
    meta.points.push({ n, path: p.path, ignore });
  });
  fs.writeFileSync(path.join(vdir, 'baseline.json'), JSON.stringify(meta));
  return { created: true, points: meta.points.map((p) => ({ n: p.n, path: p.path, status: 'baseline', noise: p.ignore.length })) };
}

/**
 * Compares the checkpoints of a replay with the baseline. Writes the new and the difference images of the changed
 * points under runs/<runId>/ (the last KEEP_RUNS runs are kept). Returns { points: [...], changed }.
 */
function compare(dir, key, points, { runId }) {
  const vdir = visualDir(dir, key);
  const meta = readMeta(vdir);
  if (!meta) return null;
  const rdir = path.join(vdir, 'runs', String(runId).replace(/[^\w-]/g, ''));
  const out = [];
  const n = Math.max(meta.points.length, points.length);
  for (let i = 0; i < n; i++) {
    const b = meta.points[i], p = points[i];
    if (!b) { out.push({ n: i, path: p.path, status: 'new' }); continue; }
    if (!p) { out.push({ n: i, path: b.path, status: 'missing' }); continue; }
    const save = (name, buf) => { fs.mkdirSync(rdir, { recursive: true }); fs.writeFileSync(path.join(rdir, `${i}-${name}.png`), buf); };
    if (p.path !== b.path) { save('now', p.png); out.push({ n: i, path: p.path, was: b.path, status: 'other page' }); continue; }
    let base, now;
    try { base = png.decode(fs.readFileSync(path.join(vdir, `${i}-base.png`))); now = png.decode(p.png); } catch (e) { out.push({ n: i, path: p.path, status: 'error', error: String(e.message || e).slice(0, 120) }); continue; }
    if (base.width !== now.width || base.height !== now.height) { save('now', p.png); out.push({ n: i, path: p.path, status: 'size changed', size: `${base.width}×${base.height} → ${now.width}×${now.height}` }); continue; }
    const d = png.diff(base, now, { ignore: b.ignore });
    if (d.ratio <= RATIO()) { out.push({ n: i, path: p.path, status: 'same', ratio: d.ratio }); continue; }
    save('now', p.png);
    save('diff', png.encode(png.diffImage(now, d)));
    out.push({ n: i, path: p.path, status: 'changed', ratio: Math.round(d.ratio * 10000) / 10000, regions: d.regions.slice(0, 5) });
  }
  // Only the newest runs keep their images.
  try {
    const all = fs.readdirSync(path.join(vdir, 'runs')).map((f) => ({ f, t: fs.statSync(path.join(vdir, 'runs', f)).mtimeMs })).sort((a, c) => c.t - a.t);
    for (const x of all.slice(KEEP_RUNS)) fs.rmSync(path.join(vdir, 'runs', x.f), { recursive: true, force: true });
  } catch (_) { /* nothing saved */ }
  return { points: out, changed: out.filter((x) => x.status !== 'same').length };
}

/** The tester accepts the new look of a run: its images replace the baseline images of the changed points. */
function acceptRun(dir, key, runId) {
  const vdir = visualDir(dir, key);
  const meta = readMeta(vdir);
  const rdir = path.join(vdir, 'runs', String(runId).replace(/[^\w-]/g, ''));
  if (!meta || !fs.existsSync(rdir)) throw Object.assign(new Error('Nothing to accept for this run.'), { code: 404 });
  let n = 0;
  for (const f of fs.readdirSync(rdir)) {
    const m = f.match(/^(\d+)-now\.png$/);
    if (!m) continue;
    const i = Number(m[1]);
    fs.copyFileSync(path.join(rdir, f), path.join(vdir, `${i}-base.png`));
    if (meta.points[i]) meta.points[i] = { ...meta.points[i], ignore: meta.points[i].ignore || [] };
    n++;
  }
  meta.at = Date.now();
  fs.writeFileSync(path.join(vdir, 'baseline.json'), JSON.stringify(meta));
  return { accepted: n };
}

/** The file of an image: base (baseline), now or diff (of a run). Null when there is none. */
function imageFile(dir, key, { kind, n, runId = '' }) {
  const vdir = visualDir(dir, key);
  const f = kind === 'base' ? path.join(vdir, `${Number(n)}-base.png`) : path.join(vdir, 'runs', String(runId).replace(/[^\w-]/g, ''), `${Number(n)}-${kind === 'diff' ? 'diff' : 'now'}.png`);
  return /^(base|now|diff)$/.test(kind) && fs.existsSync(f) ? f : null;
}

/** One line for the run log. */
function text(v) {
  if (!v) return '';
  if (v.created) return `Visual baseline made from this replay: ${v.points.length} checkpoint(s), no model.`;
  return v.changed ? `Visual check (no model): ${v.changed} of ${v.points.length} checkpoint(s) look different: ${v.points.filter((p) => p.status !== 'same').map((p) => `${p.path} (${p.status}${p.ratio ? ', ' + (p.ratio * 100).toFixed(2) + ' %' : ''})`).join(', ')}` : `Visual check (no model): all ${v.points.length} checkpoint(s) look the same.`;
}

module.exports = { MAX_POINTS, acceptRun, compare, has, imageFile, markVolatile, recorder, saveBaseline, shot, text, visualDir };
