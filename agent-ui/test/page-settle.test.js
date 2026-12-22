// Pages of a single-page app are read after the server answered, not before (lib/page-settle.js): the map of the
// explorer after a change of the hash route, and the result of a form the page sends by itself.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { loadPlaywright } = require('../lib/pentest-browser');
const pw = loadPlaywright();
const skip = !pw ? 'no Playwright' : false;

const HTML = `<!doctype html><html lang="en"><head><title>Slow</title></head><body><nav><a href="#/">Home</a> <a href="#/orders">Orders</a> <a href="#/report">Report</a></nav><main></main><script>
const show = (h, more) => { document.querySelector('main').innerHTML = '<h1>' + h + '</h1>' + (more || ''); };
async function route() {
  const h = location.hash;
  if (h === '#/orders' || h === '#/report') { const d = await (await fetch('/api' + h.slice(1))).json(); return show(d.title); }
  show('Join', '<form id="f"><label>Nick <input name="nick" required maxlength="10"></label><button>Join</button></form><p id="m" role="alert"></p>');
  document.querySelector('#f').onsubmit = async (e) => {
    e.preventDefault();
    const r = await fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nick: e.target.nick.value }) });
    if (r.ok) document.querySelector('main').innerHTML = '<p role="status">Welcome</p>'; else document.querySelector('#m').textContent = 'Nick is not valid';
  };
}
addEventListener('hashchange', route); route();
</script></body></html>`;

async function start(delay) {
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const json = (code, b) => setTimeout(() => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); }, delay);
    if (req.url === '/api/orders') return json(200, { title: 'Your orders' });
    if (req.url === '/api/report') return json(200, { title: 'Monthly report' });
    if (req.url === '/api/join') { const n = JSON.parse(raw).nick.trim(); return json(n && n.length <= 10 ? 201 : 400, {}); }
    if (req.url === '/hang') return undefined; // never answers
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(HTML);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/`, stop: () => { server.closeAllConnections(); server.close(); } };
}

test('the map has the headings of the route itself, also when its data come late', { skip, timeout: 60000 }, async () => {
  const app = await start(700);
  try {
    const m = await require('../lib/explorer').explore({ url: app.url, maxPages: 5 });
    const by = Object.fromEntries(m.pages.map((p) => [p.route, p.headings]));
    assert.deepEqual([by['/#/orders'], by['/#/report']].map((h) => h && h.map((x) => x.text || x)), [['Your orders'], ['Monthly report']]);
  } finally { app.stop(); }
});

test('a form of a slow page is judged by the answer of the server', { skip, timeout: 60000 }, async () => {
  const app = await start(900);
  try {
    const m = await require('../lib/explorer').explore({ url: app.url, maxPages: 1 });
    const r = await require('../lib/form-runner').run({ forms: m.forms, origin: m.origin, maxItemsPerForm: 3 });
    assert.equal(r.forms[0].control.verdict, 'pass', JSON.stringify(r.forms[0].control));
    assert.ok(r.forms[0].items.length && r.forms[0].items.every((i) => i.verdict === 'pass'), JSON.stringify(r.forms[0].items));
  } finally { app.stop(); }
});

test('a request that never ends costs the time limit once, not at every step', { skip, timeout: 60000 }, async () => {
  const { settled, watch } = require('../lib/page-settle');
  const app = await start(10);
  const browser = await pw.chromium.launch();
  try {
    const page = await browser.newPage(); watch(page);
    await page.goto(app.url);
    assert.equal(await settled(page, 3000), true);
    await page.evaluate(() => { fetch('/hang').catch(() => {}); });
    assert.equal(await settled(page, 800), false);
    const t = Date.now();
    assert.equal(await settled(page, 3000), true);
    assert.ok(Date.now() - t < 1000, 'the open request is not waited for again');
  } finally { await browser.close(); app.stop(); }
});
