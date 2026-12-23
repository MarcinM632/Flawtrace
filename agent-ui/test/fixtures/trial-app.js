// A small application with a rule about time: a trial lasts 30 days. The defect: it stays active two days longer.
// Its clock can be moved by a header (X-Test-Time) or by a request (POST and DELETE /test/clock).
const http = require('node:http');

const DAY = 864e5;
const op = (operationId, extra = {}) => ({ operationId, responses: { 200: { description: 'ok' } }, ...extra });
const SPEC = { openapi: '3.0.0', info: { title: 'Trials' }, paths: {
  '/trials': { post: op('startTrial', { requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' }, trial_ends_at: { type: 'string' } } } } } } }) },
  '/trials/{id}': { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], get: op('getTrial') },
} };

async function start() {
  const app = { fixed: false, offset: 0, stuck: false, deaf: false, trials: [], seen: [], base: '', stop: () => new Promise((k) => { srv.close(() => k(0)); srv.closeAllConnections(); }) };
  const stateOf = (from, now) => (now >= from + (app.fixed ? 30 : 32) * DAY ? 'expired' : 'active');
  const page = (now, from) => `<!doctype html><title>Trials</title><h1>Trials</h1><p>Server ${new Date(now).toISOString().slice(0, 10)}</p><p>${from ? `Trial is ${stateOf(from, now)}` : 'No trial'}</p>
    <form method="post" action="/start"><button>Start trial</button></form><script>document.body.insertAdjacentHTML('afterbegin','<p>Browser '+new Date().toISOString().slice(0,10)+'</p>')</script>`;
  const srv = http.createServer(async (q, r) => {
    let raw = ''; for await (const c of q) raw += c;
    const head = q.headers['x-test-time'], now = head && !app.deaf ? Date.parse(String(head)) : Date.now() + app.offset;
    app.seen.push({ method: q.method, url: q.url, time: head || '', now });
    const say = (s, b) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify(b)); };
    if (q.url === '/') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(page(now, app.trials[Number((/trial=(\d+)/.exec(q.headers.cookie || '') || [])[1]) - 1])); }
    if (q.url === '/start') { r.writeHead(303, { location: '/', 'set-cookie': `trial=${app.trials.push(now)}` }); return r.end(); }
    if (q.url === '/status') return say(200, { up: true, now: new Date(now).toISOString() });
    if (q.url === '/test/clock') {
      if (app.stuck && (q.method === 'DELETE' || Math.abs(Date.parse(JSON.parse(raw).now) - Date.now()) < 6e4)) return say(500, { error: 'clock is stuck' });
      if (!app.deaf) app.offset = q.method === 'DELETE' ? 0 : Date.parse(JSON.parse(raw).now) - Date.now();
      return say(200, {});
    }
    if (q.url === '/trials') { app.trials.push(now); return say(201, { id: app.trials.length, trial_ends_at: new Date(now + 30 * DAY).toISOString() }); }
    const m = /^\/trials\/(\d+)$/.exec(q.url || ''), from = m && app.trials[Number(m[1]) - 1];
    return from ? say(200, { id: Number(m[1]), status: stateOf(from, now) }) : say(404, { error: 'none' });
  });
  await new Promise((k) => srv.listen(0, '127.0.0.1', () => k(0)));
  app.base = `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}`;
  return app;
}
module.exports = { DAY, SPEC, start };
