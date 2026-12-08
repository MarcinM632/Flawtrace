// Dostępność w UI Tests (lib/ui-a11y.js): strony odwiedzone przez agenta sprawdza aplikacja, bez modelu i poza limitem.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const a11y = require('../lib/ui-a11y');

test('the pages to check: the start page and the pages the agent was on, on the site under test only', () => {
  const nav = [
    { tool: 'browser_navigate', url: 'http://h/login', from: undefined },
    { tool: 'browser_click', from: 'http://h/login' },
    { tool: 'browser_click', from: 'http://h/cart?x=1' },
    { tool: 'browser_navigate', url: 'https://other.example/', from: 'http://h/cart?x=1' },
    { tool: 'browser_navigate', url: 'http://h/broken', error: true },
    { tool: 'browser_click', from: 'http://h/#/orders' },
  ];
  assert.deepEqual(a11y.pagesOf(nav, 'http://h/'), ['http://h/', 'http://h/login', 'http://h/cart?x=1', 'http://h/#/orders']);
  assert.equal(a11y.pagesOf(Array.from({ length: 20 }, (_, i) => ({ from: 'http://h/p' + i })), 'http://h/').length, a11y.MAX_PAGES);
});

test('issues of several pages are merged per rule, the most serious first', () => {
  const m = a11y.merge([
    { path: '/a', issues: [{ rule: 'heading-order', wcag: '1.3.1', impact: 'moderate', target: 'h3', detail: 'x' }, { rule: 'label', wcag: '4.1.2', impact: 'critical', target: '#q', detail: 'field "q"' }] },
    { path: '/b', issues: [{ rule: 'label', wcag: '4.1.2', impact: 'critical', target: '#q', detail: 'field "q"' }] },
  ]);
  assert.deepEqual(m.map((i) => [i.rule, i.pages]), [['label', ['/a', '/b']], ['heading-order', ['/a']]]);
  assert.match(a11y.text({ engine: 'built-in WCAG rules', pages: [{ path: '/a', issues: [] }], issues: m }), /1 page\(s\) checked, 2 issue\(s\), 1 critical or serious/);
});

let pw = null;
try { pw = require('../lib/pentest-browser').loadPlaywright(); } catch (_) { /* none */ }

test('a real browser: the built-in rules find each planted defect; the check sends no writes and stays on the site', { skip: pw ? false : 'Playwright is not installed', timeout: 120000 }, async () => {
  const writes = [];
  const pages = {
    '/': '<!doctype html><html><head><title>Shop</title></head><body><h1>Shop</h1><h3>Skipped level</h3><img src="/logo.png"><a href="/x" style="display:inline-block;width:20px;height:20px"></a>'
      + '<p style="color:#aaa;background:#fff">Pale text</p><p style="color:#111">Readable</p>'
      + '<input name="q" placeholder="Search"><button></button><label for="d">A</label><input id="d"><span id="d">dup</span>'
      + '<script>fetch("/api/track", { method: "POST", body: "{}" }); fetch("https://other.example/x");</script></body></html>',
    '/ok': '<!doctype html><html lang="en"><head><title>Fine</title></head><body><h1>Fine</h1><h2>Sub</h2><label>Name <input name="n"></label><button>Save</button><a href="/">Home</a></body></html>',
  };
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET') { writes.push(req.method + ' ' + req.url); res.end(); return; }
    const p = pages[req.url.split('?')[0]];
    if (!p) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'text/html'); res.end(p);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const a = await a11y.check({ url: base + '/', navLines: [{ tool: 'browser_click', from: base + '/ok' }] });
    assert.equal(a.engine, a11y.axeSource() ? 'axe-core' : 'built-in WCAG rules');
    assert.deepEqual(a.pages.map((p) => p.path), ['/', '/ok']);
    if (a.engine === 'built-in WCAG rules') {
      const rules = (p) => [...new Set(a.pages.find((x) => x.path === p).issues.map((i) => i.rule))].sort();
      assert.deepEqual(rules('/'), ['button-name', 'color-contrast', 'duplicate-id-aria', 'heading-order', 'html-lang', 'image-alt', 'label', 'link-name']);
      assert.deepEqual(rules('/ok'), [], 'a page without defects has no issues');
      const c = a.issues.find((i) => i.rule === 'color-contrast');
      assert.match(c.detail, /Pale text.*2\.\d+:1 \(needs 4\.5:1\)/);
      assert.equal(a.issues.filter((i) => i.rule === 'color-contrast').length, 1, 'the readable text passes');
    }
    assert.deepEqual(writes, [], 'the check sends no writes');
  } finally { server.close(); }
});
