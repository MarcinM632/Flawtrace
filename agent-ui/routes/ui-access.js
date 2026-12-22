// Site access of UI Tests (lib/ui-access.js): how the test browser gets into a site with a bot check or a sign-in that
// only a person can do. Every answer is the state of one site; no value of a header or a cookie leaves the server.
const { body, json } = require('../lib/http');

function register(router, { dataDir, hosted }) {
  const lib = require('../lib/ui-access');
  const local = () => { if (hosted) throw Object.assign(new Error('The cloud has no screen for you to sign in on. Use an access header.'), { code: 409 }); };
  const read = async (req) => { const b = await body(req); if (!b) throw Object.assign(new Error('Send JSON.'), { code: 400 }); return b; };
  const view = (url) => lib.view(dataDir, url, { hosted });

  router.area('/api/ui-access', { hosted: true, status: (e) => (typeof e.code === 'number' ? e.code : 500) })
    .get('/api/ui-access', async (req, res) => json(res, 200, view(new URL(req.url, 'http://x').searchParams.get('url') || '')))
    .put('/api/ui-access/headers', async (req, res) => { const b = await read(req); lib.setHeaders(dataDir, b.url, b.headers); return json(res, 200, view(b.url)); })
    .post('/api/ui-access/open', async (req, res) => { local(); const b = await read(req); await lib.openWindow(dataDir, b.url, { confirmed: b.confirmed === true }); return json(res, 200, view(b.url)); })
    .post('/api/ui-access/save', async (req, res) => { local(); const b = await read(req); const r = await lib.saveWindow(dataDir, b.url); return json(res, 200, { ...view(b.url), ...r }); })
    .post('/api/ui-access/forget', async (req, res) => { const b = await read(req); await lib.forget(dataDir, b.url); return json(res, 200, view(b.url)); });
}

module.exports = { register };
