// Renders the UI of an MCP tool (MCP Apps: a ui:// resource with text/html;profile=mcp-app, talking to the host
// over postMessage JSON-RPC; OpenAI Apps SDK: text/html+skybridge with window.openai) in a real browser, the way a
// chat client shows it: in a sandboxed frame, under the CSP the resource declares, with the tool's input and result.
// Then it checks what a user would notice: script errors, the handshake, overflow on a phone, an empty widget, and
// requests the declared CSP blocks (they break in ChatGPT/Claude too). Host behaviour follows the MCP Apps spec and
// MCPJam Inspector's widget emulator (github.com/MCPJam/inspector, Apache-2.0); this is an independent, small host.
const { loadPlaywright } = require('./pentest-browser');
const guard = require('./net-guard');

const SIZES = [{ id: 'desktop', width: 760, height: 900, device: 'desktop', touch: false }, { id: 'phone', width: 375, height: 760, device: 'mobile', touch: true }];

/** CSP for the frame from what the resource declares (MCP Apps _meta.ui.csp or OpenAI openai/widgetCSP). */
function cspFor(meta = {}) {
  const ui = (meta.ui && meta.ui.csp) || {};
  const oa = meta['openai/widgetCSP'] || {};
  const clean = (list) => (Array.isArray(list) ? list : []).map(String).filter((d) => /^https:\/\/[a-z0-9.-]+(:\d+)?(\/.*)?$/i.test(d)).slice(0, 30);
  const connect = clean([...(ui.connectDomains || []), ...(oa.connect_domains || [])]);
  const resource = clean([...(ui.resourceDomains || []), ...(oa.resource_domains || [])]);
  const r = resource.join(' ');
  return { connect, resource, header: `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${r}; style-src 'unsafe-inline' ${r}; img-src data: blob: ${r}; font-src data: ${r}; media-src ${r}; connect-src ${connect.join(' ')}; frame-src 'none'; base-uri 'none'` };
}

/** What goes first in the widget's <head>: the CSP, an error and CSP reporter, and for OpenAI widgets window.openai. */
function preamble({ kind, csp, toolInput, toolOutput, size, theme }) {
  const openai = kind === 'openai' ? `
window.openai = {
  toolInput: ${JSON.stringify(toolInput || {})}, toolOutput: ${JSON.stringify(toolOutput === undefined ? null : toolOutput)}, toolResponseMetadata: null, widgetState: null,
  theme: ${JSON.stringify(theme)}, locale: 'en-US', displayMode: 'inline', maxHeight: ${size.height},
  userAgent: { device: { type: ${JSON.stringify(size.device)} }, capabilities: { hover: ${!size.touch}, touch: ${size.touch} } }, safeArea: { insets: { top: 0, bottom: 0, left: 0, right: 0 } },
  callTool: (name, args) => __ftCall('openai/callTool', { name, args }), setWidgetState: (s) => { window.openai.widgetState = s; __ftNote('setWidgetState'); return Promise.resolve(); },
  sendFollowUpMessage: (m) => { __ftNote('sendFollowUpMessage'); return Promise.resolve(); }, requestDisplayMode: (m) => { __ftNote('requestDisplayMode'); return Promise.resolve({ mode: 'inline' }); },
  openExternal: (o) => { __ftNote('openExternal'); }, notifyIntrinsicHeight: (h) => { __ftNote('notifyIntrinsicHeight'); }, requestClose: () => __ftNote('requestClose'),
};
window.dispatchEvent(new CustomEvent('openai:set_globals', { detail: { globals: window.openai } }));` : '';
  return `<meta http-equiv="Content-Security-Policy" content="${csp.header.replace(/"/g, '&quot;')}">
<script>(function(){
  var n = 9000, waiting = {};
  window.__ftNote = function (what) { parent.postMessage({ __ft: 'note', what: what }, '*'); };
  window.__ftCall = function (method, params) { var id = 'ft' + (n++); parent.postMessage({ __ft: 'call', id: id, method: method, params: params }, '*'); return new Promise(function (ok, no) { waiting[id] = { ok: ok, no: no }; }); };
  window.addEventListener('message', function (e) { var m = e.data || {}; if (m.__ftReply && waiting[m.__ftReply]) { var w = waiting[m.__ftReply]; delete waiting[m.__ftReply]; m.error ? w.no(new Error(m.error)) : w.ok(m.result); } });
  window.addEventListener('error', function (e) { parent.postMessage({ __ft: 'error', message: String(e.message || e.error || 'error'), source: e.filename ? e.filename + ':' + e.lineno : '' }, '*'); });
  window.addEventListener('unhandledrejection', function (e) { parent.postMessage({ __ft: 'error', message: 'Unhandled promise rejection: ' + String(e.reason && e.reason.message || e.reason) }, '*'); });
  document.addEventListener('securitypolicyviolation', function (e) { parent.postMessage({ __ft: 'csp', directive: e.effectiveDirective, blocked: String(e.blockedURI || '').slice(0, 200) }, '*'); });
${openai}
})();</script>`;
}

/** The host page: frames the widget and answers it as an MCP Apps host would. */
const HOST = (frameHtml, { kind, theme, size, input, result }) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html,body{margin:0;background:${theme === 'dark' ? '#1e1e1e' : '#fff'}}iframe{border:0;width:100%;height:${size.height - 20}px;display:block}</style></head>
<body><iframe id="w" sandbox="allow-scripts allow-forms" srcdoc="${frameHtml.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>
<script>
window.__ft = { kind: ${JSON.stringify(kind)}, messages: [], errors: [], csp: [], notes: [], calls: [], initialized: false, sentResult: false };
window.__ftInput = ${JSON.stringify(input || {}).replace(/</g, '\\u003c')}; window.__ftResult = ${JSON.stringify(result || null).replace(/</g, '\\u003c')};
const w = document.getElementById('w');
const send = (m) => w.contentWindow.postMessage(m, '*');
window.__ftSend = send;
window.addEventListener('message', async (e) => {
  if (e.source !== w.contentWindow) return;
  const m = e.data || {};
  if (m.__ft === 'error') { window.__ft.errors.push(m.message + (m.source ? ' (' + m.source + ')' : '')); return; }
  if (m.__ft === 'csp') { window.__ft.csp.push(m.directive + ' ' + m.blocked); return; }
  if (m.__ft === 'note') { window.__ft.notes.push(m.what); return; }
  if (m.__ft === 'call') { window.__ft.calls.push(m.params && m.params.name); const r = await window.__ftTool(m.params.name, m.params.args || {}); send(r.error ? { __ftReply: m.id, error: r.error } : { __ftReply: m.id, result: r.result }); return; }
  if (m.jsonrpc !== '2.0') return;
  window.__ft.messages.push(m.method || ('response ' + m.id));
  if (m.method === 'ui/initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: (m.params && m.params.protocolVersion) || '2026-01-26', hostInfo: { name: 'Flawtrace', version: '1.0' }, hostCapabilities: { serverTools: {}, openLinks: {}, logging: {} },
      hostContext: { theme: ${JSON.stringify(theme)}, displayMode: 'inline', availableDisplayModes: ['inline'], containerDimensions: { maxHeight: ${size.height}, width: ${size.width} }, locale: 'en-US', platform: ${JSON.stringify(size.device === 'mobile' ? 'mobile' : 'web')}, deviceCapabilities: { hover: ${!size.touch}, touch: ${size.touch} } } } });
    window.__ft.initialized = true;
    setTimeout(() => { if (!window.__ft.sentResult) window.__ftDeliver(); }, 400);
  } else if (m.method === 'ui/notifications/initialized') { if (!window.__ft.sentResult) window.__ftDeliver(); }
  else if (m.method === 'tools/call') { window.__ft.calls.push(m.params && m.params.name); const r = await window.__ftTool(m.params.name, m.params.arguments || {}); send(r.error ? { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: r.error } } : { jsonrpc: '2.0', id: m.id, result: r.result }); }
  else if (m.id !== undefined && m.method) send({ jsonrpc: '2.0', id: m.id, result: {} }); // ui/message, ui/open-link, ui/request-display-mode …
});
window.__ftDeliver = () => { window.__ft.sentResult = true; send({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: window.__ftInput || {} } }); if (window.__ftResult) send({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: window.__ftResult }); };
</script></body></html>`;

/**
 * render({ html, kind: 'mcp-apps'|'openai', meta, toolInput, toolResult, callTool(name,args) → {result}|{error}, shots(size) → file })
 * → { sizes: [{ id, errors, csp, overflow: px, empty, handshake, height, shot }], kind }
 */
/** @param {any} o */
async function render({ html, kind, meta = {}, toolInput = {}, toolResult = null, callTool = async () => ({ error: 'not allowed in this test' }), shot = null, launch = null, theme = 'light' }) {
  const pw = launch ? null : loadPlaywright();
  if (!launch && !pw) throw new Error('The browser library (Playwright) is not installed on this server.');
  const browser = launch ? await launch() : await pw.chromium.launch({ headless: true, executablePath: process.env.QA_CHROME_PATH || undefined,
    args: [...(process.env.QA_PLAYWRIGHT_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), ...String(process.env.QA_BROWSER_ARGS || '').split(' ').filter(Boolean)] });
  const csp = cspFor(meta);
  const out = { kind, csp: { connect: csp.connect, resource: csp.resource }, sizes: [] };
  try {
    for (const size of SIZES) {
      const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });
      // The widget may load from its declared domains only; navigation away is never allowed. Cloud: public addresses only.
      await ctx.route('**/*', async (route) => {
        const r = route.request(), u = r.url();
        if (/^(data|blob|about):/.test(u)) return route.continue();
        if (r.isNavigationRequest() && r.frame() === r.frame().page().mainFrame()) return route.abort('blockedbyclient');
        if (guard.hosted()) { try { await guard.assertPublicUrl(u); } catch (_) { return route.abort('blockedbyclient'); } }
        return route.continue();
      });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)));
      await page.exposeFunction('__ftTool', async (name, args) => { try { return await callTool(name, args); } catch (e) { return { error: String(e.message || e) }; } });
      const frameHtml = injectHead(String(html), preamble({ kind, csp, toolInput, toolOutput: toolResult && (toolResult.structuredContent !== undefined ? toolResult.structuredContent : toolResult), size, theme }));
      await page.setContent(HOST(frameHtml, { kind, theme, size, input: toolInput, result: toolResult }), { waitUntil: 'load' });
      if (kind === 'openai') await page.evaluate(() => { /** @type {any} */ (window).__ft.sentResult = true; });
      await page.waitForTimeout(1500);
      const st = await page.evaluate(() => /** @type {any} */ (window).__ft);
      const frame = page.frames().find((f) => f !== page.mainFrame());
      const dom = frame ? await frame.evaluate(() => ({
        overflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        text: (document.body && document.body.innerText || '').trim().slice(0, 300),
        height: Math.ceil(Math.max(0, ...[...document.body.children].map((e) => e.getBoundingClientRect().bottom)) + 8),
        images: document.images.length,
      })).catch(() => null) : null;
      let file = null;
      // The picture is as tall as the widget's content (a chat shows it that way), not the whole empty frame.
      if (shot) { file = shot(size.id); try { await page.screenshot({ path: file.path, type: 'jpeg', quality: 75, clip: { x: 0, y: 0, width: size.width, height: Math.max(160, Math.min(size.height - 20, (dom && dom.height || size.height) + 16)) } }); } catch (_) { file = null; } }
      out.sizes.push({ id: size.id, width: size.width, errors: dedupeErrors([...st.errors, ...pageErrors]), csp: [...new Set(st.csp)].slice(0, 10), notes: st.notes.slice(0, 20),
        handshake: kind === 'mcp-apps' ? st.initialized : null, messages: st.messages.slice(0, 30), calls: st.calls.slice(0, 10),
        overflow: dom ? dom.overflow : null, empty: dom ? !dom.text && !dom.images : null, height: dom ? dom.height : null, text: dom ? dom.text : '', shot: file ? file.name : null });
      await ctx.close();
    }
  } finally { await browser.close().catch(() => {}); }
  return out;
}

/** The same error reported by the frame and by the page, with and without "Uncaught TypeError:", counts once. */
function dedupeErrors(list) {
  const seen = new Set(), out = [];
  for (const raw of list) { const x = String(raw).replace(/^Uncaught /, '').replace(/ \(about:srcdoc:\d+\)$/, ''); const k = x.replace(/^\w*Error: /, ''); if (seen.has(k)) continue; seen.add(k); out.push(x); }
  return out.slice(0, 10);
}

function injectHead(html, add) {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + add);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${add}</head>`);
  return `<!doctype html><html><head>${add}</head><body>${html}</body></html>`;
}

module.exports = { render, cspFor, SIZES };
