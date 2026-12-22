// Sources and Tools: a specification downloaded or uploaded again (JSON or YAML) is compared with the copy it replaces.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
process.env.QA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-spec-'));
process.env.QA_SOURCES_FILE = path.join(process.env.QA_DATA_DIR, 'sources.json');
const sources = require('../lib/sources');
const tools = require('../lib/tools');

const yaml = (type) => `openapi: 3.0.3\ninfo:\n  title: Shop\n  version: "2"\npaths:\n  /orders/{id}:\n    get:\n      parameters:\n        - {name: id, in: path, required: true, schema: {type: ${type}}}\n      responses: {'200': {description: ok}}\n`;

test('Rescan and upload say what breaks for the callers; a file that is not a specification changes nothing', async (t) => {
  let text = yaml('string'), page = false;
  const srv = http.createServer((q, r) => { if (page && q.url === '/docs') { r.setHeader('content-type', 'text/html'); return r.end('<html><script>SwaggerUIBundle({url: "/spec/openapi.yaml"})</script></html>'); } r.end(q.url === '/docs' || q.url === '/spec/openapi.yaml' ? text : '{}'); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(null))); t.after(() => srv.close());
  sources.save({ api: { specs: [{ name: 'shop', url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/docs` }] } });
  let v = await tools.rescan();
  assert.equal(v.total, 1); assert.equal(v.history[0].fetched[0].contract, null);
  text = yaml('integer'); page = true; // the same document, now behind a Swagger UI page that names a YAML file
  v = await tools.rescan();
  assert.deepEqual(v.history[0].fetched[0].contract.items, ['GET /orders/{id}: "path parameter id": the type changed from string to integer']);
  text = 'openapi: 3.0.3\npaths:\n\t- x'; page = false;
  v = await tools.rescan();
  assert.equal(v.history[0].fetched[0].ok, false); assert.match(v.history[0].fetched[0].message, /YAML line 3: a tab/); assert.equal(v.total, 1);

  let up = sources.uploadSpec('pay.yaml', yaml('string')); assert.deepEqual([up.name, up.operations, up.contract], ['upload-pay', 1, null]);
  up = sources.uploadSpec('pay.yml', yaml('integer')); assert.equal(up.contract.breaking, 1);
  v = await tools.refresh(up); assert.equal(v.history[0].fetched[0].contract.breaking, 1);
  assert.throws(() => sources.uploadSpec('x.yaml', 'a: 1'), /not an OpenAPI/);
});
