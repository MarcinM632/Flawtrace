// What a page showed, and when. The app repeats a run without a model (lib/ui-confirm.js) and has to tell whether the page
// still behaves the same: is the failure there again, is it gone after the fix, does an accepted scenario still hold.
// That a quoted text stands somewhere on some page does not tell it:
//   a name stands in the field it was typed into, whether or not the application saved it;
//   a record was on the page before it was deleted, whether or not the deletion works;
//   a button has the same name when it is greyed out.
// So the run and its repeat are both read as a story: after which action a text was on the page, who put it there, and in
// which state the controls were. The pages of the run are kept by the browser proxy (mcp/ui-budget-proxy.js) until it ends.
//
// A story is { pages, typed }; a page is { act, who, when, nth, sure, text, more, url, back, typed, states }:
//   act     after which action of the run it was looked at: its number among the ones that can be repeated
//   sure    looked at when the page had come to rest (a read of the agent, a settled page of the replay)
//   text    what the application shows, from the snapshot; more: the same as the page draws it
//   back, typed    the fields that hold a typed value: put there again by the application, or left where it was typed
const fs = require('fs');
const path = require('path');
const { FIELDS, node } = require('./ui-row');

/** How a page has a text: the application shows it; it put a typed value into a field of a page opened later; it only stands where it was typed. */
const SHOWN = 3, BACK = 2, TYPED = 1;
const CONTROL = /^(button|link|checkbox|radio|switch|tab|option|menuitem\w*|treeitem|slider|textbox|searchbox|spinbutton|combobox)$/;

const norm = (s) => require('./uitest').normText(s);
const tidy = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const alike = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/* ------------------------------------------------------- the pages ------------------------------------------------------- */

/** A snapshot, taken apart. typedAs(value): BACK or TYPED for the value of a field that was typed in, else 0. */
function split(snapshot, typedAs) {
  /** @type {any[]} */
  const rows = String(snapshot || '').split('\n').map((line) => node(line) || { depth: -1, role: '', name: '', text: line, state: '' }), above = [];
  const out = { text: [], url: [], back: [], typed: [], states: new Map() };
  rows.forEach((n, i) => {
    while (above.length && above[above.length - 1].depth >= n.depth) above.pop();
    if (FIELDS.has(n.role) && !n.mute) {
      const inside = []; for (let k = i + 1; k < rows.length && rows[k].depth > n.depth; k++) if (rows[k].role[0] !== '/') inside.push(rows[k]);
      const value = tidy([n.text, ...inside.map((x) => x.text || x.name)].join(' ')), as = value && typedAs(value);
      if (as) {
        out[as === BACK ? 'back' : 'typed'].push(norm(value));
        n.text = ''; for (const x of inside) x.mute = true;
        for (const a of above) a.cut = [...(a.cut || []), value]; // a row is named after all that is in it, its fields too
      }
    }
    above.push(n);
  });
  for (const n of rows) {
    if (n.mute) continue;
    if (n.role === '/url') { out.url.push(n.text); continue; }
    out.text.push([(n.cut || []).reduce((t, v) => t.split(v).join(' '), tidy(n.name)), n.text].filter(Boolean).join(' '));
    if (n.name && CONTROL.test(n.role)) { const k = norm(n.name); out.states.set(k, (out.states.get(k) || new Set()).add(n.state)); }
  }
  return out;
}

/** What a step of the recorded code (lib/ui-confirm.js parseLine) types, and whether it opens a page anew. */
function didOf(step) {
  const types = step.kind === 'locator' ? /^(fill|type|pressSequentially)$/ : step.kind === 'keyboard' ? /^(type|insertText)$/ : null;
  return { typed: types && types.test(step.call.name) && typeof step.call.args[0] === 'string' ? [step.call.args[0]] : [], opened: step.kind === 'page' };
}

/** The pages of one browser, read one after the other. */
function reader() {
  const typed = new Map(); // a value -> on which page it was typed, by number
  let page = 0, at = '';
  const place = (url) => { try { const u = new URL(url); return u.origin + u.pathname + u.hash.split('?')[0]; } catch (_) { return ''; } };
  const as = (v) => (!typed.has(v) ? 0 : /** @type {number} */ (typed.get(v)) < page ? BACK : TYPED);
  return {
    did({ typed: values = [], opened = false }) { if (opened) page++; for (const v of values) if (tidy(v)) typed.set(tidy(v), page); },
    /** text: what the page draws; editors: the texts of the parts of it that the user writes in. */
    read({ snapshot, text = '', editors = [], url = '', title = '' }) {
      const p = place(url); if (p) { if (at && p !== at) page++; at = p; }
      const s = split(snapshot, as), drawn = editors.filter((e) => as(tidy(e))).reduce((t, e) => t.replace(e, () => ' '), String(text));
      return { text: norm([title, ...s.text].join(' ')), more: norm(drawn), url: norm([url, ...s.url].join(' ')), back: s.back, typed: s.typed, states: s.states, raw: [drawn, s.text.join('\n')] };
    },
  };
}

const blank = { act: 0, who: '', when: 0, nth: 0, sure: true, text: '', more: '', url: '', back: [], typed: [], states: new Map() };
/** The result of a replay as a story; also plain texts, all of them shown by the application. */
function story(x, { who = [], when = [], nth = [] } = {}) {
  if (Array.isArray(x)) return { typed: [], pages: x.map((t, i) => ({ ...blank, act: nth[i] || i + 1, nth: nth[i] || 0, who: who[i] || '', when: when[i] || 0, text: norm(t) })) };
  return x && x.pages ? { typed: [], ...x } : story((x && x.texts) || [], x || {});
}

/** Is a line of the navigation log an action that can be repeated? */
const isStep = (l) => (l.kind === 'action' ? !l.error && !l.refused && !!(l.code || l.answer) : l.kind === 'mail' ? !l.error && !!l.to && (l.tool === 'mail_wait' || l.tool === 'mail_read') : l.kind === 'time' && !l.error && !!l.to);

/** The story of a run: its navigation log (lib/ui-nav.js) and the folder with the pages it names. typed: all it typed. */
function ofRun(navLines, dir, secrets = {}) {
  const { codeLines, parseLine } = require('./ui-confirm');
  const readers = new Map(), acts = new Map(), pages = [], typed = [];
  let act = 0, acted = '';
  for (const l of navLines || []) {
    const who = l.user || '';
    if (!readers.has(who)) readers.set(who, reader());
    const r = readers.get(who);
    if (isStep(l)) act++;
    if (isStep(l) && l.kind === 'action') {
      for (const line of codeLines(l.code)) {
        try { const d = didOf(parseLine(line)); d.typed = d.typed.map((v) => v.replace(/<secret>(\w+)<\/secret>/g, (all, k) => secrets[k] || all)); r.did(d); typed.push(...d.typed); } catch (_) { /* not a step of the replay */ }
      }
      acts.set(who, act); acted = who;
    }
    // What a user sees after somebody else has acted is another moment than the one the replay looks at.
    if (!l.page || acted !== who || !acts.has(who)) continue;
    try { pages.push({ ...blank, act: acts.get(who), who, sure: l.kind === 'read', ...r.read({ snapshot: fs.readFileSync(path.join(dir, path.basename(l.page)), 'utf8'), url: l.url }), raw: undefined }); } catch (_) { /* judged without this page */ }
  }
  return { pages, typed };
}

/** All that the browser tools returned in a run, as one page without a time. The code they ran only echoes what was typed. */
function seenPage(texts, typed = []) {
  const own = new Set(typed.map(tidy)), parts = [];
  const rest = (texts || []).join('\n').replace(/### Ran Playwright code\s*\n```\w*\n[\s\S]*?```/g, '\n').replace(/```yaml\n([\s\S]*?)```/g, (_, y) => { parts.push(split(y, (v) => (own.has(v) ? TYPED : 0))); return '\n'; });
  return { ...blank, text: norm([rest, ...parts.flatMap((p) => p.text)].join(' ')), url: norm(parts.flatMap((p) => p.url).join(' ')), typed: parts.flatMap((p) => p.typed) };
}

/** How a page has a text. q: the text, or a list of forms of it. */
const level = (p, q) => Math.max(0, ...[].concat(q).map((x) => { const n = norm(x); return p.text.includes(n) || p.more.includes(n) || (n.includes('/') && p.url.includes(n)) ? SHOWN : p.back.some((v) => v.includes(n)) ? BACK : p.typed.some((v) => v.includes(n)) ? TYPED : 0; }));

const NEVER = { any: 0, end: 0, sure: false, states: [], nth: 0 };
/**
 * How a story has a text: level = the best of all pages; acts: action -> { any, end, sure, states, nth } = the best level
 * after it, the one at the last look and the states of the controls with that name. user: only the pages of this user;
 * from: after so many moves of the time.
 */
function track(st, q, { user = '', from = 0 } = {}) {
  const { same } = require('./ui-users');
  const acts = new Map(); let best = 0;
  for (const p of st.pages) {
    if ((user && p.who && !same(p.who, user)) || p.when < from) continue;
    const l = level(p, q), a = acts.get(p.act) || NEVER;
    best = Math.max(best, l);
    acts.set(p.act, { any: Math.max(a.any, l), end: l, sure: p.sure, states: [...new Set([].concat(q).flatMap((x) => [...(p.states.get(norm(x)) || [])]))], nth: a.nth && a.any >= l ? a.nth : p.nth });
  }
  return { level: best, acts, at: (k) => acts.get(k) || NEVER };
}
/** The first action after which a text was there, on that level. */
const firstOn = (t, min) => ([...t.acts].find(([, a]) => a.any >= min) || [0])[0];
/** The last one. A look right after an action counts only when a later one agrees: a message may close a moment later. */
const lastOn = (t, min) => { const on = [...t.acts].filter(([, a]) => a.end >= min).map(([k]) => k); return on.filter((k, i) => i < on.length - 1 || t.at(k).sure).pop() || 0; };
/** The actions after which a text was not there any more, or never was. sure: only where the page had come to rest. */
const goneOn = (t, sure) => { const on = [...t.acts].filter(([, a]) => a.end >= BACK).map(([k]) => k).pop() || 0; return [...t.acts].filter(([k, a]) => k > on && a.end < BACK && (a.sure || !sure)).map(([k]) => k); };
/** The states of a control after each action where the page had come to rest: { 3: ['disabled'] }; '' is the plain one. */
const statesOn = (t) => Object.fromEntries([...t.acts].filter(([, a]) => a.sure && a.states.length).map(([k, a]) => [k, [...a.states].sort()]));

/* ------------------------------------------------ the lines of a report ------------------------------------------------ */

const whole = (words) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'iu');
const DONE = '(?:been |yet )?(?:removed|deleted|cleared|updated|refreshed|reset|changed|gone)';
const STAYS = whole(`still|remain\\p{L}*|stay(?:s|ed|ing)?|persist\\p{L}*|unchanged|kept|keeps|not ${DONE}|after (?:an? |the )?(?:reload|refresh)\\p{L}*|nadal|wciąż|dalej|pozosta\\p{L}*`);
const STATE = whole('(?:en|dis)abled|gr[ea]yed|inactive|(?:un|pre)?(?:checked|ticked|selected)|expanded|collapsed|(?:nie)?aktywn\\p{L}*|(?:za|od)znaczon\\p{L}*');
const FIELD = whole('text ?box|search ?box|text ?area|fields?|inputs?|combobox|spinbutton|pol[aeu]');
const PARTS = /[,;:.]\s|\s(?:and|but|while|whereas|ale|oraz)\s|→|[()]/g;
const SHOWS = /(?<!\p{L})(?:shows?|showed|shown|displays?|displayed|reads?|says?|said|appears?|contains?|lists|has|have|had|is|are|was|were|pokazuje|wyświetla|zawiera|jest)(?!\p{L})/giu;
const NOT = whole("no|not|never|without|nothing|none|neither|nor|instead of|missing|removed|deleted|gone|nie|bez|brak|zamiast|\\p{L}+n['’]t");
const NOT_SHOWS = /(?:(?<!\p{L})(?:not|no longer|never|cannot|nie)|n['’]t)\s+(?:\p{L}+\s+){0,2}$/iu;
const THERE = 'shown|displayed|visible|appear\\p{L}*|shows? up|there|present|listed|in|on|among|found|exist\\p{L}*|offered|available|seen|rendered|returned|included|contained|part of';
const GONE = whole(`(?:not|no longer|never|cannot|\\p{L}+n['’]t) (?:be |been |yet |currently |even )?(?:${THERE})|nie (?:jest |został\\p{L}* )?(?:ma|na|w|widać|widoczn\\p{L}*|pojawi\\p{L}*|występuj\\p{L}*|wyświetl\\p{L}*|pokaz\\p{L}*)|missing|absent|gone|hidden|disappear\\p{L}*|vanish\\p{L}*|removed|deleted|clos(?:es|ed)|znikn\\p{L}*|usuni\\p{L}*`);
const STAYS_THERE = whole(`(?:not|never|\\p{L}+n['’]t) ${DONE}`); // "is not removed": it is there

/** The line with its quoted texts blotted out, every character still at its place. */
const bare = (line) => String(line).replace(/["“„][^"“”„\n]*["”“]/g, (m) => `"${'_'.repeat(Math.max(0, m.length - 2))}"`);
/** Where a step line begins to tell what the page showed: "pressed ... → the page ...". */
const toldAt = (line) => (/^\s*\[s/i.test(line) ? bare(line).lastIndexOf('→') + 1 : 0);
/** Does the line speak of something that is there after an action as before it, of the state of a control, of what a field holds? */
function speaks(line) {
  const from = toldAt(line);
  // The first word of a step is what was done: "selected "Admin" in combobox "Role"" tells no state.
  const t = from || !/^\s*\[s/i.test(line) ? bare(line).slice(from) : bare(line).replace(/^\s*\[s\d+\]\s*\w+[\s—–:-]*\p{L}+/iu, '');
  return { stays: STAYS.test(t), state: STATE.test(t), field: FIELD.test(t) };
}
/** Does the line say of the text quoted at this place that it is not there? Only its own part of the sentence counts. */
function denied(line, at) {
  const b = bare(line), end = b.indexOf('"', at + 1) + 1, list = (m) => b[m.index - 1] === '"' && b[m.index + m[0].length] === '"'; // "A", "B" and "C"
  let from = 0, to = b.length, all = b.length; // to: the end of its own part, all: that of the whole list it stands in
  for (const m of b.matchAll(PARTS)) if (m.index < at) { if (!list(m)) from = m.index + m[0].length; } else { to = Math.min(to, m.index); if (!list(m)) { all = m.index; break; } }
  // `"A" and "B" are gone` speaks of both, `the list shows "A" and "B" is gone` only of the last one.
  const before = b.slice(from, at), verb = [...before.matchAll(SHOWS)].pop(), after = b.slice(end, verb ? to : all);
  if (GONE.test(after) && !STAYS_THERE.test(after)) return true;
  // "After the link is deleted the page shows ..." says that it is there: only what belongs to the last verb counts.
  return verb ? NOT_SHOWS.test(before.slice(0, verb.index)) || NOT.test(before.slice(verb.index + verb[0].length)) : NOT.test(before);
}
/** The quoted texts of a line, each once: { q, no: the line says it is not there, told: a step line says it of the page }. */
function quotes(line) {
  const out = new Map(), from = toldAt(line);
  for (const { q, at } of require('./uitest').quotes(line)) { const told = at >= from, had = out.get(q); if (!had || (told && !had.told)) out.set(q, { q, no: denied(line, at), told }); }
  return [...out.values()];
}
/** The state of a control in words. */
const inWords = (states) => [].concat(states).map((s) => s || 'enabled, not selected').join(' / ');
/** The users of the pages of stories, for the lines that name one. */
const namesOf = (...stories) => [...new Set(stories.flatMap((s) => s.pages).map((p) => p.who).filter(Boolean))];
const linesOf = (report, result) => String(report || '').split('\n').map((line) => ({ line, m: line.match(/^\s*\[([sa]\d+)\]\s*(PASS|FAIL)\b/i) })).filter((x) => x.m && x.m[2].toUpperCase() === result).map((x) => ({ line: x.line, ref: x.m[1] }));

/* ------------------------------------------------ an accepted scenario ------------------------------------------------ */

/**
 * What the PASS lines of a run rest on, for the day it is the accepted one (lib/ui-baseline.js): per line and quoted text
 * its level, the last action after which the page showed it, those after which it was gone, and the states of the control.
 */
function facts(report, st, all) {
  const { lineUser } = require('./ui-users');
  const names = namesOf(st), out = {};
  for (const { line, ref } of linesOf(report, 'PASS')) {
    const { stays, state } = speaks(line);
    out[ref] = quotes(line).map(({ q, no }) => {
      const t = track(st, q, { user: lineUser(line, names) }), l = Math.max(t.level, level(all, q));
      // A name the run itself made is on no page by chance, so its absence says something also when the line does not speak of it.
      const own = q.length > 3 && st.typed.some((v) => v.length > 3 && (norm(q).includes(norm(v)) || norm(v).includes(norm(q))));
      const last = l ? lastOn(t, l) : 0, not = no || own ? goneOn(t, !no) : [], states = state ? statesOn(t) : {};
      return { q, level: l, ...(last ? { last } : {}), ...(last && stays ? { stays } : {}), ...(not.length ? { not } : {}), ...(Object.keys(states).length ? { states } : {}) };
    });
  }
  return out;
}

/**
 * Do the PASS lines of an accepted run still hold? Per line: held; changed, with missing (texts not shown again) and
 * still (texts shown although they were gone then); or no evidence: nothing the app could look up without the agent.
 * known: the facts of the accepted run; one from before they were kept is judged by the texts alone.
 */
function hold(report, st, known = null) {
  const { lineUser } = require('./ui-users');
  const names = namesOf(st), end = st.pages[st.pages.length - 1] || blank;
  return linesOf(report, 'PASS').map(({ line, ref }) => {
    const step = ref[0].toLowerCase() === 's', list = quotes(line), was = (known && known[ref]) || [], { state, field } = speaks(line), missing = [], still = [];
    let proof = step && list.length > 0, blind = !list.length, looked = false;
    for (const { q, no } of list) {
      const x = was.find((f) => f.q === q), t = track(st, q, { user: lineUser(line, names) });
      if (!x) {
        // A text that was only typed is no proof, and one that is said to be gone must be gone at the end.
        if (no) { if (level(end, q) >= BACK) still.push(q); else proof = true; } else if (t.level >= BACK) proof = true; else if (!step || !t.level) missing.push(q);
        continue;
      }
      if (x.states) { looked = true; const other = Object.entries(x.states).find(([k, s]) => !alike(s, t.at(Number(k)).states)); if (other) missing.push(`${q} (${inWords(other[1])})`); }
      if (x.not && x.not.some((k) => t.at(k).end >= BACK)) still.push(q);
      if (x.level >= BACK) {
        if ((x.last ? t.at(x.last)[x.stays ? 'end' : 'any'] : t.level) >= x.level) proof = true; else missing.push(q);
        if (no && !x.not) blind = true; // the line says it is gone, and no page of the run shows that
      } else if (no && x.not) proof = true;
      else if (x.level === TYPED && field && x.last) { if (t.at(x.last).any >= TYPED) proof = true; else missing.push(q); } else if (!step) blind = true;
    }
    const result = missing.length || still.length ? 'changed' : blind || !proof || (state && !looked) ? 'no evidence' : 'held';
    return { ref, result, ...(result === 'changed' ? { missing, ...(still.length ? { still } : {}), line: line.trim().slice(0, 200) } : {}) };
  });
}

/* ------------------------------------------------- a confirmed defect ------------------------------------------------- */

/** Was a text there when the page had come to rest, after any action? */
const rested = (t) => [...t.acts.values()].some((a) => a.end >= BACK);

/**
 * The verdict on one FAIL line from the replay right after the run (lib/ui-confirm.js judge). st: the replay, run: the
 * story of the run, all: seenPage() of the run. Next to the result it returns what a later retest needs:
 *   evidence  the quoted texts the run had seen; missing: those not seen again
 *   acts      evidence text -> [the first action after which it was shown, the last one at which the agent saw it]
 *   need      evidence that only stands in a field -> its level
 *   absent    quoted texts that neither the run nor the replay showed: { q, no: the line says that it is missing };
 *             came: those that the line says are missing and that the replay did show
 *   states    control -> action -> its states; stays: the line speaks of something that is still there
 */
function failed(line, st, run, all, { stopped = false } = {}) {
  const { lineUser } = require('./ui-users');
  const user = lineUser(line, namesOf(st, run)), { stays, state, field } = speaks(line);
  let list = quotes(line).map(({ q, no, told }) => { const a = track(run, q, { user }), l = Math.max(a.level, level(all, q)); return { q, no, told, a, b: track(st, q, { user }), need: l >= BACK || field ? l : 0, first: 0, at: 0, back: false }; });
  if (list.some((x) => x.told && (x.need || x.no))) list = list.filter((x) => x.told); // of a step, what the page showed after it
  const evidence = list.filter((x) => x.need).slice(0, 8), rest = list.filter((x) => !x.need);
  for (const x of evidence) {
    const last = lastOn(x.a, x.need), again = last > 0 && x.b.at(last)[stays ? 'end' : 'any'] >= x.need;
    x.first = firstOn(x.b, x.need); x.at = again ? last : stays && !run.pages.length ? lastOn(x.b, x.need) : 0;
    x.back = stays && last ? again : x.b.level >= x.need;
  }
  const missing = evidence.filter((x) => !x.back), came = rest.filter((x) => x.no && rested(x.b)), absent = rest.filter((x) => !rested(x.b));
  const states = {}; let other = false;
  if (state) for (const x of list) {
    const was = statesOn(x.a), now = statesOn(x.b), keep = Object.keys(now).filter((k) => was[k] || !Object.keys(was).length);
    if (!keep.length) continue;
    states[x.q] = Object.fromEntries(keep.map((k) => [k, now[k]]));
    if (keep.some((k) => was[k] && !alike(was[k], now[k]))) other = true;
  }
  if (!evidence.length && !rest.some((x) => x.no) && !Object.keys(states).length) return { result: 'no evidence' };
  const ok = !missing.length && !came.length && !other && (evidence.length > 0 || !stopped); // an absence after half of the steps says nothing
  // A text can be right before the time was moved and wrong after it: the last stretch of time that showed it all.
  const all2 = evidence.length > 0 && !missing.length;
  const since = all2 && [...new Set(st.pages.map((p) => p.when))].sort((a, b) => b - a).find((n) => { const then = { pages: st.pages.filter((p) => p.when === n) }; return evidence.every((x) => track(then, x.q, { user }).level >= x.need); });
  // After how many actions all of it had been shown: a later replay that got this far has seen what there is to see.
  const nth = all2 ? evidence.map((x) => x.b.at((stays && x.at) || x.first).nth) : [], after = nth.every(Boolean) ? Math.max(0, ...nth) : 0;
  const acts = Object.fromEntries(evidence.filter((x) => x.first).map((x) => [x.q, [x.first, x.at]])), need = Object.fromEntries(evidence.filter((x) => x.need < SHOWN).map((x) => [x.q, x.need]));
  const some = (o) => Object.keys(o).length > 0;
  return {
    ...(since ? { since } : {}), ...(after ? { after } : {}), result: ok ? 'reproduced' : stopped ? 'not reached' : 'not reproduced', evidence: evidence.map((x) => x.q), ...(user ? { user } : {}),
    ...(missing.length ? { missing: missing.slice(0, 4).map((x) => x.q) } : {}), ...(came.length ? { came: came.slice(0, 4).map((x) => x.q) } : {}), ...(other ? { otherState: true } : {}),
    ...(some(acts) ? { acts } : {}), ...(some(need) ? { need } : {}), ...(absent.length ? { absent: absent.slice(0, 6).map((x) => ({ q: x.q, ...(x.no ? { no: true } : {}) })) } : {}), ...(some(states) ? { states } : {}), ...(stays ? { stays } : {}),
  };
}

/**
 * The same line in a later replay, next to the one right after the run. Returns { result, again, gone, came, states }:
 *   same      the failure is there again
 *   changed   it is not: its text is gone, or gone from where it was; what was missing is there; the control has another state
 *   unclear   the page shows some of it: a person has to look
 *   late      the replay did not get as far
 */
function compare(line, st, { texts = (q) => [q], stopped = false, ran = 0 } = {}) {
  const find = (q) => track(st, texts(q), { user: line.user || '', from: line.since || 0 });
  const ev = (line.evidence || []).map((q) => { const t = find(q), need = (line.need || {})[q] || SHOWN, last = ((line.acts || {})[q] || [])[1] || 0; return { q, t, last, there: t.level >= need, kept: !last || t.at(last)[line.stays ? 'end' : 'any'] >= need }; });
  const gone = ev.filter((e) => !e.there), moved = ev.filter((e) => e.there && !e.kept && e.t.acts.has(e.last)), came = [], states = [];
  for (const a of line.absent || []) {
    const on = [...find(a.q).acts].filter(([, x]) => x.end >= BACK).map(([k]) => k);
    // It is what the line missed, or it stands where the wrong text stood; else the page shows the right and the wrong one.
    if (on.length) came.push({ q: a.q, sure: !!a.no || [...gone, ...moved].some((e) => !e.last || on.includes(e.last)) });
  }
  for (const [q, was] of Object.entries(line.states || {})) {
    const t = find(q), ever = Object.values(was).flat(), last = Math.max(...Object.keys(was).map(Number));
    for (const [k, s] of Object.entries(was)) { const now = t.at(Number(k)).states; if (now.length && !alike(s, now)) states.push({ q, was: s, now, sure: now.some((x) => !ever.includes(x)) || Number(k) === last }); }
  }
  const got = !stopped || (line.after > 0 && ran >= line.after);
  const result = gone.length ? (got ? 'changed' : 'late')
    : came.some((c) => c.sure) || states.some((s) => s.sure) || (moved.length && line.stays) ? 'changed'
      : moved.length || came.length || states.length ? 'unclear'
        : stopped && (!ev.length || line.states || ev.some((e) => e.last && !e.t.acts.has(e.last))) ? 'late' : 'same';
  return { result, again: ev.filter((e) => e.there && e.kept).map((e) => e.q), gone: [...gone, ...moved].map((e) => e.q), came: came.map((c) => c.q), states };
}

/* ------------------------------------------------ what a replay waits for ------------------------------------------------ */

/**
 * The texts a replay should find or miss after an action, or never find: it gives the page a moment for them, for one may
 * be slow and a message closes itself. A text that should be gone and stays is waited for once; so is one that a failure
 * says is still there: it may only be slow to go.
 */
function expectations() {
  const at = new Map(), never = [], stuck = new Set(), of = (k) => { if (!at.has(k)) at.set(k, { shown: [], gone: [] }); return at.get(k); };
  const left = (k, p) => { const w = at.get(k) || { shown: [], gone: [] }; return { shown: w.shown.filter(([q, min]) => level(p, q) < min), gone: [...w.gone, ...never].filter((q) => !stuck.has(String(q)) && level(p, q) >= BACK) }; };
  return {
    shown: (k, q, min) => { if (k) of(k).shown.push([q, min]); }, gone: (k, q) => { of(k).gone.push(q); }, never: (q) => { never.push(q); },
    /** Is the page after action k as expected? */
    met: (k, p) => { const x = left(k, p); return !x.shown.length && !x.gone.length; },
    /** The waiting is over: what is still there is there. */
    over: (k, p) => { for (const q of left(k, p).gone) stuck.add(String(q)); },
  };
}
/** From the facts of an accepted run. */
function expectFacts(known) {
  const e = expectations();
  for (const list of Object.values(known || {})) for (const f of list) { if (f.level) e.shown(f.last, f.q, f.level); for (const k of f.not || []) e.gone(k, f.q); }
  return e;
}
/** From the FAIL lines of a run: the replay right after it looks for the same failure. */
function expectFails(report, run, all) {
  const { lineUser } = require('./ui-users');
  const names = namesOf(run), e = expectations();
  for (const { line } of linesOf(report, 'FAIL')) for (const { q, no } of quotes(line)) {
    const t = track(run, q, { user: lineUser(line, names) }), last = lastOn(t, t.level);
    if (t.level < BACK) { if (no && level(all, q) < BACK) e.never(q); continue; }
    e.shown(firstOn(t, t.level), q, t.level);
    if (last && speaks(line).stays) e.gone(last, q); else e.shown(last, q, t.level);
  }
  return e;
}
/** From the failed lines of a confirmed defect. texts: the forms of a text in this replay. */
function expectLines(lines, texts = (q) => [q]) {
  const e = expectations();
  for (const l of lines || []) {
    for (const [q, [first, last]] of Object.entries(l.acts || {})) {
      const need = (l.need || {})[q] || SHOWN;
      e.shown(first, texts(q), need);
      if (last && l.stays) e.gone(last, texts(q)); else e.shown(last, texts(q), need);
    }
    for (const a of l.absent || []) if (a.no) e.never(texts(a.q));
  }
  return e;
}

module.exports = { BACK, SHOWN, TYPED, compare, denied, didOf, expectFacts, expectFails, expectLines, facts, failed, hold, inWords, isStep, level, linesOf, ofRun, quotes, reader, seenPage, speaks, story, track };
