// Odtworzenie przebiegu UI Tests: kroki agenta (z dziennika nawigacji, lib/ui-nav.js) ze zrzutem ekranu po każdej
// udanej akcji (zleca go mcp/ui-budget-proxy.js poza modelem). W trakcie przebiegu czytane z katalogu roboczego
// (podgląd na żywo), po końcu przeniesione do <data>/replays/<id>/, bo katalog roboczy jest sprzątany.
// Wpisany tekst nigdy nie trafia do kroków: dziennik zapisuje tylko narzędzie, opis elementu i adres.
const fs = require('fs');
const path = require('path');
const nav = require('./ui-nav');

const KEEP = 40; // tyle ostatnich przebiegów trzyma zrzuty (ok. 5–8 MB każdy)
const FILE_RE = /^(replay|fail)-\d{1,4}\.jpeg$/;
const FAIL_RE = /^fail-\d{1,4}\.jpeg$/;
const VERB = {
  browser_navigate: 'Open', browser_navigate_back: 'Go back', browser_click: 'Click', browser_type: 'Type into',
  browser_fill_form: 'Fill', browser_select_option: 'Choose in', browser_press_key: 'Press', browser_hover: 'Hover',
  browser_drag: 'Drag', browser_file_upload: 'Upload to', browser_handle_dialog: 'Answer dialog', browser_evaluate: 'Run script on',
};

/** Kroki odtworzenia: akcje (z ewentualnym zrzutem) w kolejności. shotsDir — gdzie szukać plików. */
function steps(lines, shotsDir) {
  const out = [];
  const t0 = lines.length ? lines[0].t : 0;
  for (const l of lines) {
    if (l.kind !== 'action' || l.refused) continue;
    const shot = l.shot && shotsDir && fs.existsSync(path.join(shotsDir, l.shot)) ? l.shot : null;
    out.push({ n: out.length + 1, at: Math.round(((l.t || t0) - t0) / 1000), what: `${l.user ? l.user + ': ' : ''}${VERB[l.tool] || l.tool.replace(/^browser_/, '')}${l.target ? ' ' + l.target : ''}`.slice(0, 220), url: l.url || l.from || '', error: !!l.error, shot });
  }
  return out;
}
const shotsDir = (workDir) => path.join(workDir, 'shots');
/** Podgląd w trakcie przebiegu (z katalogu roboczego). */
const live = (workDir) => steps(nav.read(workDir), shotsDir(workDir));

/**
 * Which replay pictures stay after the run (the steps themselves always stay, as text). A passed run keeps none; any
 * other keeps the picture before each action that failed and the last one, where the run ended. QA_UI_REPLAY_KEEP=all
 * keeps every picture, as before.
 */
function keepShots(list, passed) {
  if (process.env.QA_UI_REPLAY_KEEP === 'all') return new Set(list.filter((s) => s.shot).map((s) => s.shot));
  const keep = new Set();
  if (passed) return keep;
  let before = null;
  for (const s of list) { if (s.error && before) keep.add(before); if (s.shot) before = s.shot; }
  if (before) keep.add(before);
  return keep;
}
/** Failure screenshots the agent saved (fail-<n>.jpeg, lib/ui-budget.js), each with the report line that names it. */
function failShots(dir, report) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => FAIL_RE.test(f)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])); } catch (_) { return []; }
  const lines = String(report || '').split('\n');
  return files.map((file) => {
    const re = new RegExp('\\bfail-0*' + Number(file.match(/\d+/)[0]) + '\\.(?:jpe?g|png)\\b', 'i'); // the name as the agent wrote it (lib/ui-budget.js failShot)
    const line = lines.find((l) => /\bFAIL\b/.test(l) && re.test(l)) || lines.find((l) => re.test(l)) || '';
    return { file, line: line.replace(/\s*\(?Screenshot:\s*fail-\d+\.(?:jpe?g|png)\)?\.?/gi, '').trim().slice(0, 300) };
  });
}
/**
 * Po przebiegu: zrzuty do trwałego katalogu, kroki do meta. Starsze odtworzenia ponad KEEP są usuwane, a zrzuty
 * z katalogu roboczego znikają (ich kopia już jest). opts.passed: the run passed in full, so no replay picture is kept.
 * Returns { steps, fails } or null when there is nothing to keep.
 */
function persist(workDir, replaysRoot, id, { passed = false, report = '' } = {}) {
  const list = live(workDir);
  const src = shotsDir(workDir);
  const fails = failShots(src, report);
  if (!list.length && !fails.length) { removeShots(workDir); return null; }
  const dest = path.join(replaysRoot, id);
  fs.mkdirSync(dest, { recursive: true });
  const keep = keepShots(list, passed);
  for (const s of list) {
    if (!s.shot) continue;
    if (!keep.has(s.shot)) { s.shot = null; continue; }
    try { fs.copyFileSync(path.join(src, s.shot), path.join(dest, s.shot)); } catch (_) { s.shot = null; }
  }
  const kept = fails.filter((f) => { try { fs.copyFileSync(path.join(src, f.file), path.join(dest, f.file)); return true; } catch (_) { return false; } });
  removeShots(workDir);
  prune(replaysRoot);
  return { steps: list, fails: kept };
}
/** The working copies of the screenshots: kept elsewhere (or not needed) once the run is over. */
function removeShots(workDir) { try { fs.rmSync(shotsDir(workDir), { recursive: true, force: true }); } catch (_) { /* the next sweep */ } }
function prune(root) {
  let dirs = [];
  try { dirs = fs.readdirSync(root).map((d) => ({ d, t: fs.statSync(path.join(root, d)).mtimeMs })).sort((a, b) => b.t - a.t); } catch (_) { return; }
  for (const x of dirs.slice(KEEP)) { try { fs.rmSync(path.join(root, x.d), { recursive: true, force: true }); } catch (_) { /* następnym razem */ } }
}
/** Plik zrzutu: najpierw trwały katalog, w trakcie przebiegu katalog roboczy. Nazwa sprawdzona (bez ścieżek). */
function file(replaysRoot, workDir, id, name) {
  if (!FILE_RE.test(String(name))) return null;
  for (const p of [path.join(replaysRoot, id, name), workDir ? path.join(shotsDir(workDir), name) : '']) if (p && fs.existsSync(p)) return p;
  return null;
}

module.exports = { steps, live, persist, file, prune, keepShots, failShots, removeShots, KEEP, FILE_RE, FAIL_RE };
