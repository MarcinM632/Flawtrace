// UI Tests: what the browser itself reports after each action, collected by the app, not by the model.
// The agent used to read the console and the network only when it chose to (each read cost a step), so a screen that
// looked right over a failed call (a save answered 400, the page still says "Saved!") passed. Now the browser proxy
// (mcp/ui-budget-proxy.js) asks the Playwright MCP server for both after every successful action, outside the budget,
// keeps only what is new and failed, adds it to the answer of that action and writes it on its line of the navigation
// log. The report check then asks the agent to account for the signals it left unexplained.
//
// Formats of the Playwright MCP server (0.0.85):
//   console:  "[ERROR] Deprecated price format used @ http://host/products:33"
//   network:  "4. [GET] http://host/api/stats => [500] Internal Server Error"   (the number grows over the run)

/** Console errors of one answer of browser_console_messages. "Failed to load resource" is left to the network list. */
function parseConsole(text) {
  return String(text || '').split('\n').map((l) => l.match(/^\[(ERROR|error)\]\s*(.+?)(?:\s+@\s+(\S+))?\s*$/)).filter(Boolean)
    .map((m) => ({ text: m[2].slice(0, 300), at: m[3] || '' }))
    .filter((c) => !/^Failed to load resource\b/i.test(c.text));
}

/** Failed requests of one answer of browser_network_requests: status 400 and above, or no answer at all. */
function parseNetwork(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    const m = l.match(/^\s*(\d+)\.\s*\[([A-Z]+)\]\s+(\S+)\s+=>\s+\[([^\]]+)\]\s*(.*)$/);
    if (!m) continue;
    // Refused by the app itself (another site, lib/ui-net.js) or given up by the page: not a failure of the page.
    if (/ERR_BLOCKED_BY_CLIENT|ERR_ABORTED/.test(m[4])) continue;
    const status = Number(m[4]);
    if (Number.isFinite(status) && status < 400) continue;
    out.push({ n: Number(m[1]), method: m[2], url: m[3].slice(0, 300), status: Number.isFinite(status) ? status : m[4], statusText: m[5].trim().slice(0, 80) });
  }
  return out;
}

/**
 * Keeps track of what was already reported, so each signal is reported once, after the action that caused it.
 * Network entries carry a growing number; the console list starts again on each page, so it is compared per page.
 */
function tracker(base = '') {
  // Reads from other sites (analytics, advertising, fonts) fail for many reasons that are not the page's; a refused
  // write to another site, or a failed one, is kept: an application often has its API there.
  const { sameSite } = require('./ui-site');
  const noise = (r) => !!base && !sameSite(r.url, base) && (r.method === 'GET' || r.method === 'HEAD' || TRACKERS.test(r.url));
  const seenNet = new Set();
  let page = '', consoleSeen = [];
  return {
    fresh(url, consoleText, networkText) {
      const net = parseNetwork(networkText).filter((r) => !seenNet.has(r.n) && !noise(r));
      net.forEach((r) => seenNet.add(r.n));
      const all = parseConsole(consoleText).map((c) => c.text);
      if (url !== page) { page = url; consoleSeen = []; }
      // The list of a page only grows: what is past the part already seen is new.
      const prefix = consoleSeen.every((t, i) => all[i] === t);
      const con = prefix ? all.slice(consoleSeen.length) : all.filter((t) => !consoleSeen.includes(t));
      consoleSeen = all;
      return [
        ...net.map((r) => ({ type: 'http', method: r.method, url: r.url, status: r.status, text: r.statusText, ...(base && !sameSite(r.url, base) ? { host: hostOf(r.url) } : {}) })),
        ...con.map((t) => ({ type: 'console', text: t })),
      ];
    },
  };
}

const TRACKERS = /google-analytics|googletagmanager|analytics\.google|doubleclick|facebook\.com\/tr|connect\.facebook|hotjar|clarity\.ms|segment\.(io|com)|mixpanel|amplitude\.com|sentry\.io|datadoghq|newrelic|nr-data|fullstory|cloudflareinsights|matomo|plausible\.io|bat\.bing|linkedin\.com\/li|tiktok\.com/i;
const hostOf = (u) => { try { return new URL(u).host; } catch (_) { return ''; } };
const pathOf = (u) => { try { const x = new URL(u); return x.pathname + x.search; } catch (_) { return String(u); } };
const line = (s) => (s.type === 'http' ? `HTTP ${s.status} ${s.method} ${s.host || ''}${pathOf(s.url)}${s.text ? ' (' + s.text + ')' : ''}` : `console error: ${s.text}`);

/** The text added to the answer of the action, for the agent. */
function note(signals) {
  if (!signals.length) return '';
  const minor = (s) => s.type === 'http' && Number(s.status) < 500 && (s.method === 'GET' || s.method === 'HEAD');
  return `### Browser signals after this action (recorded by the app, no step used)\n${signals.map((s) => '- ' + line(s) + (minor(s) ? ' — a refused read, often expected (not signed in, not found)' : '')).join('\n')}\n`
    + 'If the scenario touches what failed here, check that the page tells the user; a screen that reports success over a failed call is a defect.';
}

/**
 * The signals of a run that the report should account for. Expected answers to probing reads (401 on /me, 404 on a
 * missing page) are left out: only server errors (5xx), refused writes (4xx on POST/PUT/PATCH/DELETE) and console
 * errors count. A signal counts as accounted for when the report names its path, its status with the method, or quotes
 * a part of the console text.
 */
function unexplained(report, signals) {
  const text = String(report || '').toLowerCase();
  const out = [];
  const seen = new Set();
  for (const s of signals) {
    const k = line(s);
    if (seen.has(k)) continue;
    seen.add(k);
    if (s.type === 'http') {
      const serious = Number(s.status) >= 500 || !Number.isFinite(Number(s.status)) || (Number(s.status) >= 400 && s.method !== 'GET' && s.method !== 'HEAD');
      if (!serious) continue;
      const p = pathOf(s.url).split('?')[0].toLowerCase();
      if ((p.length > 1 && text.includes(p)) || text.includes(String(s.status))) continue;
    } else {
      const words = s.text.toLowerCase().slice(0, 60);
      if (text.includes(words.slice(0, 30)) || /console/.test(text) && text.includes(words.split(/\s+/).slice(0, 3).join(' '))) continue;
    }
    out.push(k);
  }
  return out;
}

/** The signals written on the lines of the navigation log (lib/ui-nav.js). */
const fromNav = (lines) => (lines || []).flatMap((l) => (Array.isArray(l.signals) ? l.signals.map((s) => ({ ...s, ...(l.user ? { user: l.user } : {}), after: l.target || l.tool, page: l.url || l.from || '' })) : []));

/** The report check: one issue when signals are left unexplained. */
function auditIssues(report, signals) {
  const left = unexplained(report, signals);
  if (!left.length) return [];
  return [{ code: 'ui-signal-unexplained', items: left.slice(0, 10), text: `The browser reported ${left.length} failure(s) during the run that the report does not mention:\n  ${left.slice(0, 10).join('\n  ')}\nFor each: if it belongs to the scenario, it is a finding (with what the page showed meanwhile); if it is expected or unrelated, say so under ## Browser signals (before ## Findings)` }];
}

module.exports = { auditIssues, fromNav, line, note, parseConsole, parseNetwork, tracker, unexplained };
