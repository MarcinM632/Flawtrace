// A button of a table row often has no name of its own, so the browser records it by its place: "tr:nth-child(11) > button".
// When the run is repeated without a model, another record stands in that place, and the click would change or delete
// somebody else's data. So the run writes down which record its element belonged to (what its row says, read from the
// page snapshot the agent had), and the replay acts on the row that says the same, wherever it is now, or not at all.
// A row is { in: 'row' | 'listitem' | 'article' | 'treeitem' | 'box', says: [texts], fields: [what its fields hold] }; a
// box is a card, which is no row for the browser: it is taken for one when a box beside it has the same control.
// A part of a page with a list in it is such a box too ("Share links": a form and the links made so far). What the
// records inside it say comes and goes with them, so it is kept apart, as holds: [texts], and does not tell which box it is.
const HTML = { row: 'tr:not([role]), [role=row]', listitem: 'li:not([role]), [role=listitem]', article: 'article:not([role]), [role=article]', treeitem: '[role=treeitem]' };
const BOXES = new Set(['generic', 'group', 'region', 'figure']);
const SKIP = new Set(['option', '/url']);
const FIELDS = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);
const MOST = 12, MOST_ELS = 800, CUT = 160;
/** A number or a time says little about which record it is, and it changes. */
const WEAK = /^[\d\s.,:;/%+#()-]+$|\b(ago|temu|just now|now|today|yesterday|dzi[sś]|dzisiaj|wczoraj)\b|przed chwil/i;
/** The characters of an icon font and the ones that take no place: the snapshot has them, the texts in the page do not. */
const GLYPHS = '[\\uE000-\\uF8FF\\u200B-\\u200D\\u2060\\uFEFF\\u00AD]';
const clip = (t) => t.replace(new RegExp(GLYPHS, 'g'), ' ').replace(/\s+/g, ' ').trim().slice(0, CUT);

const plain = (t) => { if (/^".*"$/.test(t)) { try { return JSON.parse(t); } catch (_) { return t.slice(1, -1); } } return /^'.*'$/.test(t) ? t.slice(1, -1).replace(/''/g, "'") : t; };
/** One line of a page snapshot: { depth, role, name, ref, state: 'disabled checked', text }, or null. */
function node(line) {
  const at = line.match(/^(\s*)- (.*)$/);
  if (!at) return null;
  let s = at[2], text = '';
  const q = s[0] === "'" && s.match(/^'((?:[^']|'')*)'(?::\s*(.*))?$/); // a line with special characters is quoted whole
  if (q) { s = q[1].replace(/''/g, "'"); text = q[2] || ''; }
  const m = s.match(/^([\w/-]+)(?:\s+"((?:[^"\\]|\\.)*)")?((?:\s+\[[^\]]*\])*)\s*(?::\s*(.*))?$/);
  if (!m) return null;
  return { depth: at[1].length, role: m[1], name: (m[2] || '').replace(/\\(.)/g, '$1'), ref: ((m[3] || '').match(/\[ref=(\w+)\]/) || [])[1] || '', state: ((m[3] || '').match(/\b(checked|disabled|expanded|pressed|selected)(=mixed)?(?=\])/g) || []).join(' '), text: plain((m[4] || text).trim()) };
}

/** The nodes of a snapshot. A field with a placeholder shows its value as a text inside it: that is what the field holds. */
function nodes(snapshot) {
  const all = String(snapshot || '').split('\n').map(node).filter(Boolean), above = [];
  return all.filter((n) => {
    while (above.length && above[above.length - 1].depth >= n.depth) above.pop();
    const p = above[above.length - 1]; above.push(n);
    if (!p || n.role !== 'text' || !FIELDS.has(p.role)) return true;
    p.text = `${p.text} ${n.text}`.trim(); return false;
  });
}

/** The row that holds an element of a page snapshot; its texts: first those that the rows beside it do not have. */
function rowOf(snapshot, ref) {
  const none = { in: '', says: [] };
  const all = nodes(snapshot), i = all.findIndex((n) => n.ref === ref);
  if (i < 0) return none;
  const me = all[i], end = (j) => { let k = j + 1; while (k < all.length && all[k].depth > all[j].depth) k++; return k; };
  const alike = (j) => { for (let k = j; k < end(j); k++) if (all[k].role === me.role && all[k].name === me.name) return true; return false; };
  /** The nodes of the same kind beside j, under the same parent. */
  const beside = (j) => {
    const d = all[j].depth, out = [], add = (k) => { if (all[k].depth === d && all[k].role === all[j].role) out.push(k); };
    for (let k = j - 1; k >= 0 && all[k].depth >= d; k--) add(k);
    for (let k = end(j); k < all.length && all[k].depth >= d; k++) add(k);
    return out;
  };
  /** The numbers of a node and of all nodes in it. */
  const span = (j) => Array.from({ length: end(j) - j }, (_, n) => j + n);
  /** The nodes of the records inside j. */
  const inner = (j) => new Set(span(j).slice(1).filter((k) => HTML[all[k].role]).flatMap(span));
  /** What a node says, without the nodes `but`. The name of a node with texts inside is only these texts once more. */
  const texts = (j, but = new Set()) => {
    const out = [], mute = (k) => SKIP.has(all[k].role) || but.has(k), text = (k) => (FIELDS.has(all[k].role) ? '' : clip(all[k].text)), name = (k) => clip(all[k].name);
    for (let k = j; k < end(j); k++) {
      if (mute(k)) continue;
      let inside = false; for (let c = k + 1; c < end(k) && !inside; c++) inside = !mute(c) && !!(clip(all[c].text) || name(c));
      for (const t of [inside ? '' : name(k), text(k)]) if (t && !out.includes(t)) out.push(t);
    }
    return out;
  };
  for (let j = i, d = Infinity; j >= 0; j--) {
    if (all[j].depth >= d) continue;
    d = all[j].depth;
    const kind = HTML[all[j].role] ? all[j].role : j < i && BOXES.has(all[j].role) ? 'box' : '';
    if (!kind) continue;
    const near = kind === 'box' ? beside(j).filter(alike) : beside(j);
    if (kind === 'box' && (!near.length || !texts(j, new Set(span(i))).length)) continue;
    const others = new Set(near.slice(0, 200).flatMap((k) => texts(k))), rank = (t) => (others.has(t) ? 2 : WEAK.test(t) ? 1 : 0), full = texts(j);
    // Without the records inside it, as long as that leaves a text that tells it from the others.
    const but = inner(j), bare = but.size ? texts(j, but) : full, apart = bare.some((t) => !rank(t)), mine = apart ? bare : full, holds = full.filter((t) => !mine.includes(t)).slice(0, MOST);
    const fields = [...new Set(span(j).filter((k) => FIELDS.has(all[k].role) && !(apart && but.has(k))).map((k) => clip(all[k].text)).filter(Boolean))].slice(0, MOST);
    return { in: kind, says: [0, 1, 2].flatMap((r) => mine.filter((t) => rank(t) === r)).slice(0, MOST), ...(fields.length ? { fields } : {}), ...(holds.length ? { holds } : {}) };
  }
  return none;
}

/** The element refs of a browser call, in the order of the lines of code it runs. */
const refsOf = (a) => (Array.isArray(a.fields) ? a.fields : [a]).map((x) => String((x && (x.target || x.ref)) || ''));
/** The rows a call acts in, one per element, for the log. undefined: the snapshot does not show an element, so nothing is known. */
function rowsOf(snapshot, a) {
  if (!snapshot) return undefined;
  const refs = refsOf(a || {});
  return refs.length && refs.every((r) => r && snapshot.includes(`[ref=${r}]`)) ? refs.map((r) => rowOf(snapshot, r)) : undefined;
}

const NTH = /:nth-(?:child|of-type)\(\d+\)/g;
const PLACE = new Set(['first', 'last', 'nth']);
/** Does a recorded locator name its element by its place? chain: the calls of lib/ui-confirm.js. */
const byPlace = (chain) => chain.some((c) => PLACE.has(c.name) || (c.name === 'locator' && /:nth-(?:child|of-type)\(\d+\)/.test(String(c.args[0]))));

/** The same locator without its place: one place left out at a time, the last one first, then all of them. */
function wider(chain) {
  const out = [], bare = [];
  chain.forEach((c, i) => {
    if (PLACE.has(c.name)) out.unshift([...chain.slice(0, i), ...chain.slice(i + 1)]);
    else if (c.name === 'locator') {
      const css = String(c.args[0]);
      for (const m of css.matchAll(NTH)) out.unshift(chain.map((x) => (x === c ? { ...c, args: [css.slice(0, m.index) + css.slice(m.index + m[0].length), ...c.args.slice(1)] } : x)));
    }
  });
  for (const c of chain) if (!PLACE.has(c.name)) bare.push(c.name === 'locator' ? { ...c, args: [String(c.args[0]).replace(NTH, ''), ...c.args.slice(1)] } : c);
  return [...out, ...(out.length > 1 ? [bare] : [])];
}

/**
 * In the page: the row of each element of the last set (the widest): { row: its number, at: which of the set in that
 * row, set: which sets the element is in, link, text / value: per wanted text, is it in the row (2: as a text of its
 * own there) or in a field of it }.
 * A card ends where the next one with the same control begins ("Share" is not "Remove a share", which a locator by a
 * part of the name finds too). When there is no other card, it ends where a text begins that the row did not
 * have in the run: a page with one card of somebody else also shows the name in the form that was just filled in.
 */
const TELL = (_, { sets, says, texts, values, kind, html, cut, weak, glyphs }) => {
  const glyph = new RegExp(glyphs, 'g'), norm = (s) => String(s || '').replace(glyph, ' ').replace(/\s+/g, ' ').trim().toLowerCase(), word = /[\p{L}\p{N}_]/u, all = sets[sets.length - 1], old = says.map(norm), light = new RegExp(weak, 'i');
  const has = (where, raw) => { const t = norm(raw); for (let i = where.indexOf(t); i >= 0; i = where.indexOf(t, i + 1)) if (!word.test(where[i - 1] || ' ') && (raw.length >= cut || !word.test(where[i + t.length] || ' '))) return true; return false; };
  /** The texts of a box; free: only those outside the elements of the set. */
  const pieces = (box, free) => {
    const out = [], skip = free ? all : [], walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n && out.length < 5000; n = walk.nextNode()) if (n.nodeValue.trim() && !/^(script|style|option)$/i.test(n.parentElement.tagName) && !skip.some((e) => e.contains(n))) out.push(n.nodeValue);
    for (const x of [box, ...box.querySelectorAll('*')]) if (!skip.some((e) => e.contains(x))) for (const a of ['aria-label', 'title', 'alt', 'placeholder', ...(/^(submit|button|reset)$/.test(x.type) ? ['value'] : [])]) if (x.getAttribute(a)) out.push(x.getAttribute(a));
    return out.map(norm).filter(Boolean);
  };
  const names = new Map(all.map((e) => [e, norm(e.getAttribute('aria-label') || e.innerText || e.getAttribute('title') || e.value)]));
  const strange = (t) => !light.test(t) && !old.some((o) => o.includes(t) || t.includes(o));
  const boxOf = (el) => {
    const sem = html ? el.closest(html) : null;
    if (sem && kind === 'row') return sem;
    const same = all.filter((o) => names.get(o) === names.get(el));
    let box = el;
    for (; box !== sem && box.parentElement && box.parentElement !== document.documentElement; box = box.parentElement) if (same.some((o) => !box.contains(o) && box.parentElement.contains(o)) && pieces(box, true).length) return box;
    if (box === sem) return sem;
    for (box = el; box.parentElement && box.parentElement !== document.documentElement && !pieces(box.parentElement, true).some(strange);) box = box.parentElement;
    return box;
  };
  const known = new Map(), count = new Map(), fields = 'input:not([type=password]), textarea, [role=textbox], [role=searchbox], [role=combobox], [contenteditable=true]';
  return all.map((el) => {
    const box = boxOf(el);
    if (!known.has(box)) { const p = pieces(box, false); known.set(box, { n: known.size, set: new Set(p), text: norm(box.innerText) + ' \n ' + p.join(' \n '), values: [box, ...box.querySelectorAll('*')].filter((x) => x.matches(fields)).map((x) => norm(x.value === undefined ? x.innerText : x.value)).join(' \n ') }); }
    const k = known.get(box), at = count.get(box) || 0; count.set(box, at + 1);
    return { row: k.n, at, set: sets.map((s) => s.includes(el)), link: !!el.closest('a[href]'), text: texts.map((t) => (k.set.has(norm(t)) ? 2 : has(k.text, t) ? 1 : 0)), value: values.map((t) => (has(k.values, t) ? 1 : 0)) };
  });
};

const stop = (text, look) => Object.assign(new Error(text), { look });
const sum = (a) => a.reduce((s, x) => s + x, 0);
/**
 * The element a recorded step acts on now: { el, mine: it is in a row with a name of the replay's own }, or null to act
 * as recorded. Throws when that would be another record; look: 'none' = no such element yet, 'row' = not in this row.
 * build(chain): its locator; row: its row in the run, with the names of this replay in the texts (undefined: an older
 * run did not write it down); tag: how the names of this replay's records begin; acts: false for a look (hover, focus).
 */
async function aim(chain, build, { row = undefined, tag = '', acts = true }) {
  const place = byPlace(chain), els = async (c) => { const x = await build(c).elementHandles(); return x.length <= MOST_ELS ? x : []; }, own = (t) => !!tag && t.toLowerCase().includes(tag.toLowerCase());
  const { says = [], fields = [], holds = [] } = row || {}, texts = says.filter(own), values = fields.filter(own), mine = texts.length + values.length > 0;
  if (row && !says.length && !mine) return null;
  const first = await els(chain);
  if (!row) {
    // By its place alone, only a record of the replay's own is touched; a link only leads somewhere.
    if (!place || !acts || !tag || !first.length) return null;
    const now = await first[0].evaluate((el, html) => { const r = el.closest(html); return r && !el.closest('a[href]') ? r.innerText : null; }, Object.values(HTML).join(', '));
    if (now === null) return null;
    if (own(now)) return { el: first[0], mine: true };
    throw stop('the run chose this row by its place in the list, and another record is there now', 'row');
  }
  // A record that was there before the run, named by the locator itself.
  if (!mine && !place && first.length === 1) return null;
  const sets = [first]; for (const c of wider(chain)) sets.push(await els(c));
  const all = sets[sets.length - 1];
  if (!all.length) { if (acts) throw stop('there is no such element on the page', 'none'); return null; }
  const of = (await all[0].evaluate(TELL, { sets, says: [...says, ...holds], texts: mine ? texts : says, values, kind: row.in, html: HTML[row.in] || '', cut: CUT, weak: WEAK.source, glyphs: GLYPHS })).map((x, i) => ({ ...x, el: all[i], n: sum(x.text) + sum(x.value) }));
  const was = of.find((x) => x.set[0]); // the one in the recorded place
  if (!mine && first.length === 1 && was && was.link) return null;
  // Its own record: one of its names is there. A record that was there before: its first text, and half of the others.
  const fit = of.filter((x) => (mine ? x.n > 0 : x.text[0] > 0 && x.text.filter(Boolean).length >= Math.ceil(says.length / 2))), most = Math.max(...fit.map((x) => x.n));
  let best = fit.filter((x) => x.n === most);
  if (was && best.includes(was)) best = [was];
  // Several controls of the row: the one the locator still names when only the place of the row is left out, or the one
  // that stands in its row where the recorded one stands in its own.
  for (let k = 1; k < sets.length - 1 && best.length > 1; k++) { const x = best.filter((b) => b.set[k]); if (x.length === 1) best = x; }
  if (best.length > 1 && was) { const x = best.filter((b) => b.at === was.at); if (x.length) best = x; }
  if (best.length === 1 || (best.length && mine && new Set(best.map((b) => b.row)).size === best.length)) return { el: best[0].el, mine };
  if (!acts) return null;
  throw stop(`the record this step acted on ("${(texts[0] || values[0] || says[0]).slice(0, 60)}") is ${best.length ? 'on the page more than once' : 'not on the page'} now`, 'row');
}

module.exports = { FIELDS, aim, byPlace, node, rowOf, rowsOf, wider };
