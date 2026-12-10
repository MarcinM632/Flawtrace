// @ts-check
// UI Tests memory of controls: the stable locators of actions that worked in earlier runs, per site and page.
// The Playwright MCP server answers every action with the code it ran ("await page.getByRole('button', { name: 'Apply' })
// .click();"), and its tools take such a locator as a target instead of a snapshot ref. So a later run on the same site
// can fill and click a known control without reading the whole page first, the way Stagehand and Skyvern replay cached
// actions. A locator that stops matching is forgotten. Only locators and actions are kept, never typed values.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pageKey } = require('./ui-nav');

const KEEP_DAYS = 30;
const PER_PAGE = 12;
const MAX_PAGES = 30;
const MAX_LINES = 25;

const ACTIONS = 'click|dblclick|fill|check|uncheck|selectOption|press|pressSequentially|hover|setInputFiles';
const CODE_LINE = new RegExp(`^await page\\.(.+)\\.(${ACTIONS})\\(.*\\);?$`);

const fileOf = (dir, origin) => path.join(dir, crypto.createHash('sha256').update(origin).digest('hex').slice(0, 24) + '.json');

/** The locator and action of one line of code the server ran, or null (navigation, key press on the page, evaluate). */
function parseCode(line) {
  const m = String(line || '').trim().match(CODE_LINE);
  if (!m || !/^(getBy\w+|locator)\(/.test(m[1])) return null;
  return { locator: m[1], action: m[2] };
}

function load(dir, origin) {
  try { return JSON.parse(fs.readFileSync(fileOf(dir, origin), 'utf8')); } catch (_) { return { origin, pages: {} }; }
}

/**
 * Learns from the navigation log of one run (lib/ui-nav.js lines with `code`, `from` and `sel`).
 * A worked action adds or refreshes its locator; a failed call whose target was a known locator counts against it.
 */
function learn(dir, origin, lines, { now = Date.now() } = {}) {
  const mem = load(dir, origin);
  let changed = false;
  for (const l of lines || []) {
    if (l.kind !== 'action' || l.refused || !l.from) continue;
    const page = pageKey(l.from);
    if (!page.startsWith(origin)) continue;
    if (l.error) {
      for (const list of Object.values(mem.pages)) for (const c of list) if (l.sel && c.locator === l.sel) { c.fails = (c.fails || 0) + 1; changed = true; }
      continue;
    }
    for (const code of String(l.code || '').split('\n')) {
      const p = parseCode(code);
      if (!p) continue;
      const list = mem.pages[page] || (mem.pages[page] = []);
      const had = list.find((c) => c.locator === p.locator);
      if (had) { had.count++; had.seen = now; had.action = p.action; had.fails = 0; } else list.push({ ...p, count: 1, seen: now });
      changed = true;
    }
  }
  if (!changed) return mem;
  const old = now - KEEP_DAYS * 86400000;
  for (const [k, list] of Object.entries(mem.pages)) {
    mem.pages[k] = list.filter((c) => c.seen >= old && !((c.fails || 0) >= 2 && c.fails >= c.count)).sort((a, b) => b.count - a.count || b.seen - a.seen).slice(0, PER_PAGE);
    if (!mem.pages[k].length) delete mem.pages[k];
  }
  const keep = Object.entries(mem.pages).sort((a, b) => Math.max(...b[1].map((c) => c.seen)) - Math.max(...a[1].map((c) => c.seen))).slice(0, MAX_PAGES);
  mem.pages = Object.fromEntries(keep);
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(fileOf(dir, origin), JSON.stringify(mem)); } catch (_) { /* next run learns again */ }
  return mem;
}

/** The locators remembered for a site, as a Set (to count how many actions of a run used them). */
const locators = (dir, origin) => new Set(Object.values(load(dir, origin).pages).flat().map((c) => c.locator));

/** The known controls as lines for the prompt, or ''. */
function text(dir, origin) {
  const mem = load(dir, origin);
  const lines = [];
  for (const [page, list] of Object.entries(mem.pages)) {
    if (lines.length >= MAX_LINES) break;
    lines.push(`- ${page}: ` + list.map((c) => `${c.locator} (${c.action})`).join('; '));
  }
  return lines.join('\n');
}

module.exports = { learn, load, locators, parseCode, text };
