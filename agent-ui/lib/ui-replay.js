// @ts-check
// Odtworzenie przebiegu UI Tests: kroki agenta (z dziennika nawigacji, lib/ui-nav.js) ze zrzutem ekranu po każdej
// udanej akcji (zleca go mcp/ui-budget-proxy.js poza modelem). W trakcie przebiegu czytane z katalogu roboczego
// (podgląd na żywo), po końcu przeniesione do <data>/replays/<id>/, bo katalog roboczy jest sprzątany.
// Wpisany tekst nigdy nie trafia do kroków: dziennik zapisuje tylko narzędzie, opis elementu i adres.
const fs = require('fs');
const path = require('path');
const nav = require('./ui-nav');

const KEEP = 40; // tyle ostatnich przebiegów trzyma zrzuty (ok. 5–8 MB każdy)
const FILE_RE = /^replay-\d{1,4}\.jpeg$/;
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
    out.push({ n: out.length + 1, at: Math.round(((l.t || t0) - t0) / 1000), what: `${VERB[l.tool] || l.tool.replace(/^browser_/, '')}${l.target ? ' ' + l.target : ''}`.slice(0, 220), url: l.url || l.from || '', error: !!l.error, shot });
  }
  return out;
}
const shotsDir = (workDir) => path.join(workDir, 'shots');
/** Podgląd w trakcie przebiegu (z katalogu roboczego). */
const live = (workDir) => steps(nav.read(workDir), shotsDir(workDir));

/** Po przebiegu: zrzuty do trwałego katalogu, kroki do meta. Starsze odtworzenia ponad KEEP są usuwane. */
function persist(workDir, replaysRoot, id) {
  const list = live(workDir);
  if (!list.length) return null;
  const dest = path.join(replaysRoot, id);
  fs.mkdirSync(dest, { recursive: true });
  for (const s of list) if (s.shot) { try { fs.copyFileSync(path.join(shotsDir(workDir), s.shot), path.join(dest, s.shot)); } catch (_) { s.shot = null; } }
  prune(replaysRoot);
  return list;
}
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

module.exports = { steps, live, persist, file, prune, KEEP, FILE_RE };
