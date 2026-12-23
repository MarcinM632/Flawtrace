// Defekty widoczne bez żadnych źródeł, wyliczone z mapy aplikacji (lib/explorer.js) — bez modelu.
// Każdy ma dowód z przeglądarki (komunikat i stos błędu, status odpowiedzi, strona i link, element DOM) i ważność.
// Celowo NIE są defektami: 401/403 dla niezalogowanego (tak ma być), 4xx z API (bywa sprawdzeniem istnienia),
// zablokowane w trybie bezpiecznym zapisy, linki zewnętrzne. Lepiej przemilczeć wątpliwe niż podnieść fałszywy alarm.
const SLOW_PAGE_MS = 3000;
const SLOW_API_MS = 2000;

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
  const told = new Set(); // one address can fail more than once: it is one finding
  for (const f of map.failed || []) {
    const key = `${f.kind} ${f.url} ${f.status || f.error}`; if (told.has(key)) continue; told.add(key);
    const path = (() => { try { return new URL(f.url).pathname; } catch (_) { return f.url; } })();
    if (f.kind === 'document' && (f.status === 404 || f.status === 410)) {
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
  for (const c of map.console || []) { if (!byPage.has(c.page)) byPage.set(c.page, []); byPage.get(c.page).push(c.text); }
  for (const [pg, list] of byPage) add({ kind: 'console-error', severity: 'Minor', title: `Console error${list.length > 1 ? 's' : ''} on ${pg}`, where: pg, detail: list.slice(0, 5).join(' | '), evidence: list.slice(0, 5).join('\n'), screenshot: pageOf(pg) && pageOf(pg).screenshot });
  // 5. Dostępność: jedna pozycja na regułę i element (ten sam element w menu na każdej stronie to jeden problem).
  const a11y = new Map();
  for (const p of map.pages || []) for (const a of p.a11y || []) {
    const k = a.rule + '|' + a.detail;
    if (!a11y.has(k)) a11y.set(k, { ...a, pages: [] });
    if (!a11y.get(k).pages.includes(p.route)) a11y.get(k).pages.push(p.route);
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

module.exports = { findings, SLOW_PAGE_MS, SLOW_API_MS };
