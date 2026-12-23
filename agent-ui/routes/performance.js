// Performance test (lib/load.js). Not in Flawtrace Cloud: a shared server must not send load to an address someone typed.
const { body, json } = require('../lib/http');

/** A scenario with long bodies is larger than the usual limit. */
const large = async (req) => { const b = await body(req, 1.5e6); if (b && b.__tooLarge) throw Object.assign(new Error('The scenario is too large.'), { status: 413 }); return b || {}; };

function register(router, { load, sources, testData }) {
  const view = () => {
    const c = sources.read(), cat = sources.catalogue();
    return { base: c.api.baseUrl || '', readOnly: !!c.api.readOnly, suggestions: [...(testData ? testData.readPaths() : []), ...load.suggestions(cat.endpoints, cat.specs.map((s) => ({ source: s.source, servers: s.servers, url: (c.api.specs.find((x) => x.name === s.source) || {}).url })), c.api.baseUrl)], runs: load.list() };
  };
  router.area('/api/performance', { hosted: false })
    .get('/api/performance', async (req, res) => json(res, 200, view()))
    .post('/api/performance', async (req, res) => {
      try { load.start(await large(req)); } catch (e) { if (e.code !== 'STAY') throw e; return json(res, 409, { error: e.message, code: e.code }); } // the page asks and sends it again
      return json(res, 202, view());
    })
    // Everything the specification has, for the scenario editor: asked once, not with every refresh of the page.
    .get('/api/performance/requests', async (req, res) => json(res, 200, { requests: sources.catalogue().endpoints.filter((e) => /^(GET|POST|PUT|PATCH|DELETE)$/.test(e.method)).map((e) => ({ endpoint: `${e.method} ${e.path}`, summary: e.summary || '' })) }))
    .post('/api/performance/draft', async (req, res) => { const b = await large(req); return json(res, 200, require('../lib/load-scenario').draft(sources.specDocs(), sources.catalogue().endpoints, b.want, (Array.isArray(b.have) ? b.have : []).filter((s) => s && s.name && s.path && s.method))); })
    .post('/api/performance/stop', async (req, res) => { load.stop(); return json(res, 200, view()); })
    .delete('/api/performance/:id(hex12)', async (req, res, { params }) => { load.remove(params.id); return json(res, 200, view()); });
}

module.exports = { register };
