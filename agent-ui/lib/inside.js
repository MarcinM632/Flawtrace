// The inside of the tested application: its database (lib/db-read.js) and its log (lib/app-logs.js), as set under
// Sources. One place for the tools of the agents, the check on the page, the retest and the errors listed after a run.
const db = require('./db-read');
const logs = require('./app-logs');

const usable = (cfg) => ({ database: !!(cfg && cfg.database && cfg.database.url), logs: !!(cfg && cfg.logs && cfg.logs.target) });

/** Does the settings page point somewhere real? { database?: { ok, message }, logs?: { ok, message } } */
async function check(cfg) {
  const on = usable(cfg), out = {};
  const run = async (k, fn) => { try { out[k] = { ok: true, message: await fn() }; } catch (e) { out[k] = { ok: false, message: String((e && e.message) || e).slice(0, 300) }; } };
  if (on.database) await run('database', async () => {
    const d = db.open(cfg.database);
    try { const v = await d.version(), t = await d.tables(); if (!t.length) throw new Error(`${v} answers, but this user sees no table.`); return `${v}, ${t.length} table${t.length > 1 ? 's' : ''}.`; } finally { d.close(); }
  });
  if (on.logs) await run('logs', async () => {
    const r = logs.reader(cfg.logs.target), all = logs.entries(await r.tail());
    if (!all.length) return `Found, still empty: ${r.where}.`;
    const bad = all.filter((e) => e.level === 'error').length;
    const last = all.length > 1 ? `its last ${all.length} entries` : 'its only entry';
    return `Found: ${r.where}. ${bad ? `${bad} error${bad > 1 ? 's' : ''}` : 'No error'} in ${last}.`;
  });
  return out;
}

/** The tables as short lines; with a filter only those that match, and only names when there are too many. */
async function tables(d, filter = '') {
  const words = String(filter || '').toLowerCase().split(/\s+/).filter(Boolean), all = await d.tables();
  const list = all.filter((t) => words.every((w) => t.name.toLowerCase().includes(w) || t.columns.some((c) => c.name.toLowerCase().includes(w))));
  const text = list.map((t) => `${t.name}(${t.columns.map((c) => `${c.name} ${c.type}`.trim()).join(', ')})`).join('\n');
  if (text.length <= 30000) return `${d.label}, ${list.length} of ${all.length} tables\n${text}`;
  const names = list.map((t) => t.name).join(', ');
  return `${d.label}, ${list.length} of ${all.length} tables. Ask again with a filter for the columns.\n${names.length > 30000 ? names.slice(0, 30000) + '…' : names}`;
}

/** Does an address belong to the environment the log and the database are set for? The same host, on any port, or the same site. */
function sameEnvironment(url, baseUrl) {
  try { const a = new URL(url), b = new URL(baseUrl); const local = (h) => (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(h) ? 'local' : h); return local(a.hostname) === local(b.hostname) || require('./ui-site').sameSite(url, baseUrl); } catch (_) { return false; }
}

/**
 * Watches the log during a run: watch(cfg, url) -> null when there is no log or the run tests something else, or
 * { errors() } with what was logged since, each error once: [{ text, times, sig }].
 */
function watch(cfg, url = '') {
  if (!usable(cfg).logs || (url && !sameEnvironment(url, (cfg.api || {}).baseUrl))) return null;
  try { const r = logs.reader(cfg.logs.target).mark(); return { where: r.where, errors: async () => logs.errors(await r.read()) }; } catch (_) { return null; }
}

module.exports = { check, open: db.open, reader: logs.reader, sameEnvironment, tables, usable, watch };
