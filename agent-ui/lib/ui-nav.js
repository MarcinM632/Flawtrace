// How well a UI Tests run moved through the page: the browser proxy (mcp/ui-budget-proxy.js) writes one line per
// browser call to <workDir>/ui-nav.jsonl, and this file turns that log into a few numbers. They answer "was the agent
// fast and did it move sensibly", next to the eval's "did it find the defects".
// A line: { t, ms, tool, kind: 'action'|'read'|'other', url?, error?, refused?: 'budget'|'offsite'|'repeat', target?,
// rows?, page?, answer? }. rows: the row of the list an action worked in, one per element (lib/ui-row.js). page: the file with the
// whole page as this call showed it, in the output folder of the browser server; it is gone when the run ends (lib/ui-shown.js).
// answer: { accept, text? } to a question of the browser itself (confirm, alert, prompt), which runs no code.
// user: who acted, in a scenario with several users (lib/ui-users.js).
// Typed values are never written: only the tool, the element description and the address.
const fs = require('fs');
const path = require('path');
const { READ } = require('./ui-budget');
const { SWITCH } = require('./ui-users');

const FILE = 'ui-nav.jsonl';
const navFile = (workDir) => path.join(workDir, FILE);

const kindOf = (tool) => (READ.test(tool) || tool === 'browser_tabs' ? 'read' : tool === 'browser_close' || tool === SWITCH ? 'other' : 'action');

/** What the log keeps of a call's arguments: where it went and on what, never the text typed. */
function describe(tool, input) {
  const i = input || {};
  if (i.url) return String(i.url).slice(0, 300);
  if (Array.isArray(i.fields)) return 'form: ' + i.fields.map((f) => f && (f.name || f.element)).filter(Boolean).join(', ').slice(0, 300);
  if (tool === 'browser_press_key') return 'key ' + String(i.key || '').slice(0, 40);
  return String(i.element || i.target || i.ref || '').slice(0, 200);
}

/** The page address an answer of the Playwright MCP server shows ("- Page URL: ..."), or ''. */
function pageUrl(text) {
  const m = String(text || '').match(/^- Page URL: (\S+)/m);
  return m ? m[1] : '';
}

/** The file a whole page was written to ("- [Snapshot](/tmp/x/page-2026….yml)"), without its folder, or ''. */
function snapshotFile(text) {
  const m = String(text || '').match(/^### Snapshot\s*\n- \[[^\]\n]*\]\(([^)\n]+\.ya?ml)\)/m);
  return m ? path.basename(m[1].replace(/\\/g, '/')) : '';
}
/** The whole page an answer holds itself ("### Snapshot" and a yaml block), or ''. */
function snapshotIn(text) {
  const m = String(text || '').match(/^(?:### Snapshot|- Page Snapshot:?)[^\n]*\n+```yaml\n([\s\S]*?)\n?```/m);
  return m && m[1].includes('[ref=') ? m[1] : '';
}

const MOST_CODE = 250000; // characters: a text for a limit of a field can be long (lib/exact-text.js)
/**
 * The Playwright code an action ran ("### Ran Playwright code" section of the answer), or ''. Secrets are already names
 * there. It is what a replay without the model runs, so it is whole or missing, never cut (one line per field of a form).
 */
function ranCode(text) {
  const m = String(text || '').match(/### Ran Playwright code\s*\n```\w*\n([\s\S]*?)```/);
  return m && m[1].length <= MOST_CODE ? m[1].trim() : '';
}

/** A page as the agent moves between them: address without the query string (a search for "a" and "b" is one page). */
const pageKey = (url) => { try { const u = new URL(url); return u.origin + u.pathname + (u.hash || '').split('?')[0]; } catch (_) { return url; } };

function read(workDir) {
  try { return fs.readFileSync(navFile(workDir), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean); }
  catch (_) { return []; }
}

/**
 * The numbers of one run. checks: the number of [aN] lines in the report.
 * wasted = refused calls + failed calls (element not found, timeout) + "back" navigations: actions that moved nothing forward.
 */
function metrics(lines, { checks = 0, known = null } = {}) {
  if (!lines.length) return null;
  const actions = lines.filter((l) => l.kind === 'action');
  const reads = lines.filter((l) => l.kind === 'read');
  const refused = { budget: 0, offsite: 0, repeat: 0, shots: 0 };
  for (const l of lines) if (l.refused) refused[l.refused] = (refused[l.refused] || 0) + 1;
  const errors = lines.filter((l) => l.error && !l.refused).length;
  const back = lines.filter((l) => l.tool === 'browser_navigate_back').length;
  const nRefused = Object.values(refused).reduce((s, n) => s + n, 0);
  const shots = lines.filter((l) => l.tool === 'browser_take_screenshot' && !l.refused).length;
  // Pages: every distinct address seen; returns: arriving again at a page already left (some are needed, many mean wandering).
  const seen = new Set();
  let returns = 0;
  const cur = new Map(); // user -> the page that user's browser is on
  for (const l of lines) {
    if (!l.url) continue;
    const who = l.user || '', k = pageKey(l.url), mine = who + '\n' + k;
    if (k === cur.get(who)) continue;
    if (seen.has(mine)) returns++;
    seen.add(mine); cur.set(who, k);
  }
  const pages = new Set([...seen].map((x) => x.slice(x.indexOf('\n') + 1))).size;
  const switches = lines.filter((l) => l.tool === SWITCH).length;
  const first = lines[0].t, last = lines[lines.length - 1];
  const seconds = Math.round(((last.t + (last.ms || 0)) - first) / 1000);
  const browserSeconds = Math.round(lines.reduce((s, l) => s + (l.ms || 0), 0) / 1000);
  const r1 = (x) => Math.round(x * 10) / 10;
  // Memory of controls (lib/ui-memory.js): actions aimed straight at a remembered locator, and how many of them failed.
  const mem = known && known.size ? actions.filter((l) => l.sel && known.has(l.sel) && !l.refused) : [];
  const memory = known && known.size ? { used: mem.filter((l) => !l.error).length, failed: mem.filter((l) => l.error).length, known: known.size } : null;
  return {
    ...(memory ? { memory } : {}),
    ...(switches ? { users: new Set(lines.map((l) => l.user).filter(Boolean)).size, switches } : {}),
    actions: actions.length, reads: reads.length, checks,
    actionsPerCheck: checks ? r1(actions.length / checks) : null,
    readsPerAction: actions.length ? r1(reads.length / actions.length) : null,
    wasted: nRefused + errors + back, refused, errors, back, shots,
    pages, returns, seconds, browserSeconds,
    signals: lines.reduce((n, l) => n + (Array.isArray(l.signals) ? l.signals.length : 0), 0),
  };
}

/** One line for the run log and the UI. */
function text(m) {
  if (!m) return '';
  const parts = [`${m.actions} actions, ${m.reads} page reads`];
  if (m.checks) parts.push(`${m.checks} checks (${m.actionsPerCheck} actions per check)`);
  const ref = Object.values(m.refused).reduce((s, n) => s + n, 0);
  parts.push(`${m.wasted} wasted (${ref} refused, ${m.errors} failed, ${m.back} back)`);
  parts.push(`${m.pages} page${m.pages === 1 ? '' : 's'}, ${m.returns} return${m.returns === 1 ? '' : 's'}`);
  if (m.switches) parts.push(`${m.users} users, changed ${m.switches} time${m.switches === 1 ? '' : 's'}`);
  if (m.memory && (m.memory.used || m.memory.failed)) parts.push(`${m.memory.used} from remembered controls${m.memory.failed ? ` (${m.memory.failed} no longer matched)` : ''}`);
  if (m.signals) parts.push(`${m.signals} browser signal${m.signals === 1 ? '' : 's'} (failed calls, console errors)`);
  if (m.shots) parts.push(`${m.shots} screenshot${m.shots === 1 ? '' : 's'}`);
  parts.push(`${m.seconds} s (${m.browserSeconds} s in the browser)`);
  return 'Navigation: ' + parts.join(', ');
}

module.exports = { FILE, describe, kindOf, metrics, navFile, pageKey, pageUrl, ranCode, read, snapshotFile, snapshotIn, text };
