// Ładowany przed testami (npm test: node --test --import ./test/hermetic.js). Testy mają dawać ten sam wynik na
// czystym runnerze CI i na komputerze dewelopera. Różnica, która wywracała je lokalnie: zainstalowane Claude Code.
// Domyślny dostawca AI to `claude` z PATH, więc testy zakładające „brak modelu” dostawały prawdziwe odpowiedzi
// (inne findings, P(correct) 100% zamiast 0%) albo czekały na nie bez końca.
// Tu `claude` znika z PATH tego procesu i wszystkich, które uruchomi (serwery testowe, skrypt CI): katalog z nim
// zastępuje kopia z dowiązaniami do wszystkiego poza nim (node, npm… zostają). FLAWTRACE_TEST_REAL_AI=1 to wyłącza.
const fs = require('fs');
const os = require('os');
const path = require('path');

const HIDE = ['claude'];

function shadowPath() {
  if (process.env.FLAWTRACE_TEST_REAL_AI === '1' || process.platform === 'win32' || process.env.FLAWTRACE_TEST_HERMETIC_DONE) return;
  const parts = String(process.env.PATH || '').split(path.delimiter);
  let root = null;
  const out = parts.map((dir, i) => {
    let names;
    try { names = fs.readdirSync(dir); } catch (_) { return dir; }
    if (!names.some((n) => HIDE.includes(n))) return dir;
    root = root || fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hermetic-'));
    const shadow = path.join(root, String(i) + '-' + Buffer.from(dir).toString('hex').slice(-16));
    fs.mkdirSync(shadow, { recursive: true });
    for (const n of names) if (!HIDE.includes(n)) { try { fs.symlinkSync(path.join(dir, n), path.join(shadow, n)); } catch (_) { /* skip */ } }
    return shadow;
  });
  process.env.PATH = out.join(path.delimiter);
  process.env.FLAWTRACE_TEST_HERMETIC_DONE = '1';
  if (root) process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* best effort */ } });
}

shadowPath();
