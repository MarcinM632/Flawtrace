// One run at a time on the test environment. Autotests verification, the Test suite tab, QA MCP and the mutation check
// write test data to the same environment: two at once would change each other's data and fail each other's checks.
let holder = null;
const waiters = [];

function release() {
  holder = null;
  const next = waiters.shift();
  if (next) next();
}

/** Zajmuje środowisko od razu albo zwraca null, gdy ktoś już na nim pracuje (patrz: current()). */
function tryAcquire(label) {
  if (holder) return null;
  holder = { label, since: Date.now() };
  return release;
}

/** Czeka na wolne środowisko; onWait dostaje opis tego, kto je trzyma. */
async function acquire(label, onWait) {
  while (holder) {
    if (onWait) onWait(holder);
    await new Promise((resolve) => waiters.push(resolve));
  }
  holder = { label, since: Date.now() };
  return release;
}

const current = () => holder;

module.exports = { acquire, current, tryAcquire };
