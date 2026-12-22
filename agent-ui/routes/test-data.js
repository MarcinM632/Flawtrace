// Test data (lib/test-data.js). In Flawtrace Cloud too: its requests go through the guard of outbound addresses.
const { body, json } = require('../lib/http');

/** A set of long bodies is larger than the usual limit. */
const large = async (req) => { const b = await body(req, 1.5e6); if (b && b.__tooLarge) throw Object.assign(new Error('The data set is too large.'), { status: 413 }); return b || {}; };

function register(router, { testData }) {
  const ok = (res, status = 200) => json(res, status, testData.view());
  router.area('/api/test-data', { hosted: true })
    .get('/api/test-data', async (req, res) => ok(res))
    .post('/api/test-data/draft', async (req, res) => json(res, 200, testData.draft(await large(req))))
    .post('/api/test-data/sets', async (req, res) => { testData.saveSet(await large(req)); return ok(res); })
    .delete('/api/test-data/sets/:id(hex12)', async (req, res, { params }) => { testData.removeSet(params.id); return ok(res); })
    .post('/api/test-data/sets/:id(hex12)/prepare', async (req, res, { params }) => { testData.prepare(params.id); return ok(res, 202); })
    .post('/api/test-data/stop', async (req, res) => { testData.stop(); return ok(res); })
    .post('/api/test-data/batches/:id(hex12)/clean', async (req, res, { params }) => { testData.clean(params.id); return ok(res, 202); })
    .delete('/api/test-data/batches/:id(hex12)', async (req, res, { params }) => { testData.forget(params.id); return ok(res); });
}

module.exports = { register };
