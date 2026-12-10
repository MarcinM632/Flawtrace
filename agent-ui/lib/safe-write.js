// @ts-check
// Writes a data file so that a crash or a full disk in the middle never leaves half a file: the content goes to a
// temporary file next to it, which then replaces the old one in one step.
const fs = require('fs');

const LOCKED = ['EPERM', 'EACCES', 'EBUSY'];
let seq = 0;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function safeWrite(file, text, opts = {}) {
  const tmp = `${file}.${process.pid}.${++seq}.tmp`;
  try {
    fs.writeFileSync(tmp, text, opts);
    for (let i = 0; ; i++) {
      // Windows: a virus scanner or OneDrive may hold the file for a moment.
      try { fs.renameSync(tmp, file); return; } catch (e) {
        if (!LOCKED.includes(e.code) || i >= 5) throw e;
        pause(10 * (i + 1));
      }
    }
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) { /* nothing to clean */ }
    // Still locked for replacing: an in-place write is better than losing the data.
    if (LOCKED.includes(e.code)) { fs.writeFileSync(file, text, opts); return; }
    throw e;
  }
}

/** Keeps a copy of a file that cannot be read, so that the next save does not erase it. Returns the copy's path or ''. */
function keepDamaged(file) {
  const copy = `${file}.damaged-${Date.now()}`;
  try { fs.copyFileSync(file, copy); console.error(`Damaged data file kept as ${copy}`); return copy; } catch (_) { return ''; }
}

module.exports = { safeWrite, keepDamaged };
