// @ts-check
// Visual check of accepted UI scenarios (lib/ui-visual.js): the images of a run and accepting its new look.
const fs = require('fs');
const { body, json } = require('../lib/http');

function register(router, d) {
  const { dir, runs, persist } = d;
  const vis = require('../lib/ui-visual');
  router.area('/api/ui-visual', { hosted: true, status: (e) => e.code || 500 })
    // An image: base (the baseline), now or diff (of a run).
    .get(/^\/api\/ui-visual\/([0-9a-f]{20})\/(base|now|diff)\/(\d{1,2})$/, async (req, res, { m, url }) => {
      const f = vis.imageFile(dir, m[1], { kind: m[2], n: m[3], runId: url.searchParams.get('run') || '' });
      if (!f) return json(res, 404, { error: 'No such image.' });
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': m[2] === 'base' ? 'no-store' : 'private, max-age=86400' });
      return fs.createReadStream(f).pipe(res);
    })
    // The tester accepts the new look of a run: its images become the baseline.
    .post(/^\/api\/ui-visual\/([0-9a-f]{20})\/accept$/, async (req, res, { m }) => {
      const b = await body(req);
      const runId = String((b && b.run) || '');
      const out = vis.acceptRun(dir, m[1], runId);
      const r = runs && runs.get(runId);
      if (r && r.meta.baseline && r.meta.baseline.visual) { r.meta.baseline.visual.accepted = Date.now(); if (persist) persist(r); }
      return json(res, 200, out);
    });
}

module.exports = { register };
