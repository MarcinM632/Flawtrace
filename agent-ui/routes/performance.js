// Performance test (lib/load.js). Not in Flawtrace Cloud: a shared server must not send load to an address someone typed.
const { body, json } = require('../lib/http');

function register(router, { load, sources, testData }) {
  const view = () => {
    const c = sources.read(), cat = sources.catalogue();
    return { base: c.api.baseUrl || '', suggestions: [...(testData ? testData.readPaths() : []), ...load.suggestions(cat.endpoints, cat.specs.map((s) => ({ source: s.source, servers: s.servers, url: (c.api.specs.find((x) => x.name === s.source) || {}).url })), c.api.baseUrl)], runs: load.list() };
  };
  router.area('/api/performance', { hosted: false })
    .get('/api/performance', async (req, res) => json(res, 200, view()))
    .post('/api/performance', async (req, res) => { load.start(await body(req) || {}); return json(res, 202, view()); })
    .post('/api/performance/stop', async (req, res) => { load.stop(); return json(res, 200, view()); })
    .delete('/api/performance/:id(hex12)', async (req, res, { params }) => { load.remove(params.id); return json(res, 200, view()); });
}

module.exports = { register };
