// Defekty widoczne bez żadnych źródeł, wyliczone z mapy aplikacji (lib/explorer.js) — bez modelu.
// Każdy ma dowód z przeglądarki (komunikat i stos błędu, status odpowiedzi, strona i link, element DOM) i ważność.
// Celowo NIE są defektami: 401/403 dla niezalogowanego (tak ma być), 4xx z API (bywa sprawdzeniem istnienia),
// zablokowane w trybie bezpiecznym zapisy, linki zewnętrzne. Lepiej przemilczeć wątpliwe niż podnieść fałszywy alarm.
const SLOW_PAGE_MS = 3000;
const SLOW_API_MS = 2000;

/** The application limits how many requests it takes in a time, and the pace of the test reached that: no defect (see limited). */
const TOO_MANY = /\b429\b|too many requests/i;

const NOT_FOUND = /\b404\b|\bnot found\b|no such page|does ?n[o'’]t exist|nie znaleziono|nie istnieje|\boops\b|can.?t (seem to )?find/i;
/** The server says 404 for this address, and still a real page is drawn there (map.notFound: what a wrong address shows). */
function worksAnyway(p, nf) {
  if (!p || !nf || !String(p.text || '').trim()) return false;
  const plain = (x) => [x.title, ...(x.headings || []).map((h) => h.text), x.text].join(' ').replace(/\/\S*/g, '').replace(/\s+/g, ' ').trim();
  return plain(p) !== plain(nf) && (p.title !== nf.title || JSON.stringify(p.headings) !== JSON.stringify(nf.headings)) && !NOT_FOUND.test(`${p.title} ${p.text}`);
}

function findings(map) {
  const out = [];
  const add = (f) => out.push({ id: `X${out.length + 1}`, ...f });
  const pageOf = (route) => (map.pages || []).find((p) => p.route === route) || null;
  // 1. Nieobsłużone wyjątki JS — strona się wysypała dla użytkownika.
  for (const e of map.pageErrors || []) {
    const pg = pageOf(e.page);
    add({ kind: 'js-error', severity: 'Major', title: `Uncaught JavaScript error on ${e.page}`, where: e.page, detail: e.text, evidence: e.stack || e.text, screenshot: pg && pg.screenshot });
  }
  // 2. 5xx z API — serwer się wysypał na wywołaniu, które robi sama aplikacja.
  for (const a of map.api || []) {
    const bad = Object.keys(a.statuses || {}).filter((s) => +s >= 500);
    if (!bad.length) continue;
    const pg = a.pages && a.pages[0];
    add({ kind: 'server-error', severity: 'Critical', title: `${a.method} ${a.origin || ''}${a.path} answers ${bad.join('/')}`, where: `${a.method} ${a.origin || ''}${a.path}`, detail: `Called by ${a.pages.join(', ') || 'the application'}; statuses seen: ${JSON.stringify(a.statuses)}`, evidence: a.response ? JSON.stringify(a.response.schema).slice(0, 300) : '', screenshot: pg && pageOf(pg) && pageOf(pg).screenshot });
  }
  // 3. Martwe linki (dokument 404/410) i brakujące zasoby strony.
  const bare = (u) => String(u || '').replace(/#.*$/, ''), wrongStatus = [];
  const told = new Set(); // one address can fail more than once: it is one finding
  for (const f of map.failed || []) {
    const key = `${f.kind} ${f.url} ${f.status || f.error}`; if (told.has(key)) continue; told.add(key);
    const path = (() => { try { return new URL(f.url).pathname; } catch (_) { return f.url; } })();
    if (f.kind === 'document' && (f.status === 404 || f.status === 410) && worksAnyway((map.pages || []).find((p) => bare(p.url) === bare(f.url)), map.notFound)) wrongStatus.push(path);
    else if (f.kind === 'document' && (f.status === 404 || f.status === 410)) {
      add({ kind: 'broken-link', severity: 'Major', title: f.from ? `Link${f.from.text ? ` "${f.from.text}"` : ''} on ${f.from.page} leads to ${f.status} (${path})` : `The address ${path} answers ${f.status}`, where: path, detail: `GET ${path} → ${f.status}`, evidence: `${f.method} ${f.url} → ${f.status}` });
    } else if (f.kind === 'document' && f.status >= 500) {
      add({ kind: 'server-error', severity: 'Critical', title: `Page ${path} answers ${f.status}`, where: path, detail: `GET ${path} → ${f.status}`, evidence: `${f.method} ${f.url} → ${f.status}` });
    } else if (f.status >= 400 && /image|script|stylesheet|font/.test(f.kind || '')) {
      add({ kind: 'missing-resource', severity: f.kind === 'script' || f.kind === 'stylesheet' ? 'Major' : 'Minor', title: `Missing ${f.kind} on ${f.page}: ${path} (${f.status})`, where: f.page, detail: `${f.url} → ${f.status}`, evidence: `${f.method} ${f.url} → ${f.status}` });
    } else if (!f.status && f.error) {
      add({ kind: 'request-failed', severity: 'Minor', title: `Request failed on ${f.page}: ${path}`, where: f.page, detail: f.error, evidence: `${f.method} ${f.url}: ${f.error}` });
    }
  }
  // A page that opens and shows nothing at all.
  for (const p of map.pages || []) if (p.blank && p.status < 400) add({ kind: 'blank-page', severity: 'Major', title: `Page ${p.route} is blank`, where: p.route, detail: 'It opened without an error and shows no text, picture or field', evidence: p.url, screenshot: p.screenshot });
  // 4. console.error — sygnał, nie zawsze defekt: Minor, jeden wpis na stronę.
  const byPage = new Map();
  // The same message on many pages is one problem of the application, not one per page.
  // The exploration stops writes. An error on such a page may be the answer to that, so the finding says it.
  const ours = (pages) => { const w = [...new Set((map.blockedWrites || []).filter((b) => pages.includes(b.page)).map((b) => `${b.method} ${b.path}`))]; return w.length ? ` (The test blocked ${w.slice(0, 3).join(', ')} here, which may be the cause.)` : ''; };
  const byText = new Map(), plain = (t) => String(t).replace(/https?:\/\/\S+/g, '').replace(/\d+/g, '#').slice(0, 160);
  const heard = (map.console || []).filter((c) => !TOO_MANY.test(c.text));
  for (const c of heard) { const k = plain(c.text); if (!byText.has(k)) byText.set(k, { text: c.text, pages: [] }); if (!byText.get(k).pages.includes(c.page)) byText.get(k).pages.push(c.page); }
  const wide = new Set();
  for (const [k, m] of byText) if (m.pages.length > 2) { wide.add(k); add({ kind: 'console-error', severity: 'Minor', title: `The same console error on ${m.pages.length} pages`, where: m.pages.slice(0, 12).join(', ') + (m.pages.length > 12 ? ', …' : ''), detail: m.text + ours(m.pages), evidence: m.text, screenshot: (pageOf(m.pages[0]) || {}).screenshot }); }
  for (const c of heard) { if (wide.has(plain(c.text))) continue; if (!byPage.has(c.page)) byPage.set(c.page, []); byPage.get(c.page).push(c.text); }
  for (const [pg, list] of byPage) add({ kind: 'console-error', severity: 'Minor', title: `Console error${list.length > 1 ? 's' : ''} on ${pg}`, where: pg, detail: list.slice(0, 5).join(' | ') + ours([pg]), evidence: list.slice(0, 5).join('\n'), screenshot: pageOf(pg) && pageOf(pg).screenshot });
  if (wrongStatus.length) { const w = [...new Set(wrongStatus)]; add({ kind: 'wrong-status', severity: 'Minor', title: `${w.length} page(s) work, but the server answers 404 for their address`, where: w.join(', '), detail: 'A search engine, a monitor or a preview of the link takes such a page for a missing one.', evidence: w.map((x) => `GET ${x} → 404`).join('\n') }); }
  // 5. Dostępność: jedna pozycja na regułę i element (ten sam element w menu na każdej stronie to jeden problem).
  const a11y = new Map();
  for (const p of map.pages || []) for (const a of p.a11y || []) {
    const k = a.rule + '|' + a.detail;
    if (!a11y.has(k)) a11y.set(k, { ...a, pages: [] });
    if (!a11y.get(k).pages.includes(p.route)) a11y.get(k).pages.push(p.route);
  }
  // The same rule broken by many elements is one thing to fix, usually one component: one finding that lists them.
  const byRule = new Map(); for (const a of a11y.values()) byRule.set(a.rule, [...(byRule.get(a.rule) || []), a]);
  for (const [rule, l] of byRule) if (l.length > 3) {
    for (const a of l) a11y.delete(a.rule + '|' + a.detail);
    const pages = [...new Set(l.flatMap((a) => a.pages))];
    add({ kind: 'a11y', severity: rule === 'html-lang' ? 'Minor' : 'Major', title: `Accessibility (WCAG ${l[0].wcag}): ${l.length} elements with the same problem, e.g. ${l[0].detail}`, where: pages.slice(0, 12).join(', ') + (pages.length > 12 ? ', …' : ''), detail: l.map((a) => `${a.detail} [${a.pages[0]}]`).join('\n').slice(0, 4000), evidence: `${rule}: ${l.map((a) => a.target).join(', ').slice(0, 600)}` });
  }
  for (const a of a11y.values()) add({ kind: 'a11y', severity: a.rule === 'html-lang' ? 'Minor' : 'Major', title: `Accessibility (WCAG ${a.wcag}): ${a.detail}`, where: a.pages.join(', '), detail: `element ${a.target}`, evidence: `${a.rule} on ${a.pages.join(', ')}` });
  // 6. Wydajność: wolna strona, wolne API (mediana).
  for (const p of map.pages || []) if (p.loadMs > SLOW_PAGE_MS) add({ kind: 'slow', severity: 'Minor', title: `Page ${p.route} takes ${(p.loadMs / 1000).toFixed(1)} s to load`, where: p.route, detail: `load + network idle: ${p.loadMs} ms (limit ${SLOW_PAGE_MS} ms)`, evidence: '' });
  for (const a of map.api || []) {
    if (!a.ms || !a.ms.length) continue;
    const med = [...a.ms].sort((x, y) => x - y)[Math.floor(a.ms.length / 2)];
    if (med > SLOW_API_MS) add({ kind: 'slow', severity: 'Minor', title: `${a.method} ${a.origin || ''}${a.path} answers in ${(med / 1000).toFixed(1)} s (median)`, where: `${a.method} ${a.origin || ''}${a.path}`, detail: `${a.ms.length} calls, median ${med} ms (limit ${SLOW_API_MS} ms)`, evidence: '' });
  }
  const order = { Critical: 0, Major: 1, Minor: 2 };
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}

/**
 * The pages on which the application answered "too many requests" to the test: what they show may be incomplete.
 * A refused live connection (WebSocket) is not counted: it brings later changes, and the page itself came whole.
 */
function limited(map) {
  const pages = new Set([...(map.console || []).filter((c) => TOO_MANY.test(c.text) && !/^WebSocket connection to /.test(c.text)), ...(map.failed || []).filter((f) => f.status === 429)].map((x) => x.page).filter(Boolean));
  for (const a of map.api || []) if ((a.statuses || {})[429]) for (const p of a.pages || []) pages.add(p);
  return [...pages];
}

module.exports = { findings, limited, worksAnyway, SLOW_PAGE_MS, SLOW_API_MS };
