// The API suite against an API that wants a token: the tests get the header from Sources, what they print does not show it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-auth-'));
process.env.QA_DATA_DIR = path.join(dir, 'data'); process.env.QA_SOURCES_FILE = path.join(dir, 'data', 'sources.json');
process.env.QA_AUTOTEST_REPO = path.join(dir, 'repo');
fs.mkdirSync(process.env.QA_DATA_DIR, { recursive: true }); fs.mkdirSync(path.join(dir, 'repo', 'tests'), { recursive: true });
const HAS_PYTEST = spawnSync('python', ['-c', 'import pytest']).status === 0;

test('the suite passes with the authorization from Sources and never shows it', { skip: !HAS_PYTEST && 'needs python with pytest' }, async (t) => {
  const srv = http.createServer((q, r) => { r.statusCode = q.headers['x-key'] === 'very-secret-key' ? 200 : 401; r.end('{}'); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(null))); t.after(() => srv.close());
  require('../lib/sources').save({ api: { baseUrl: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}`, authHeader: 'X-Key', authValue: 'very-secret-key' } });
  fs.writeFileSync(path.join(dir, 'repo', 'tests', 'test_a.py'), `import os, urllib.request
H = {os.environ["API_AUTH_HEADER"]: os.environ["API_AUTH_VALUE"]}
def test_ok():
    assert urllib.request.urlopen(urllib.request.Request(os.environ["BASE_URL"] + "/x", headers=H)).status == 200
def test_shows():
    print("sent", H)
    assert H == {}
`);
  const suite = require('../lib/suite');
  await suite.startSuiteRun(['tests/test_a.py']);
  for (let i = 0; i < 300 && !suite.suite.runs.length; i++) await new Promise((ok) => setTimeout(ok, 100));
  const saved = fs.readFileSync(path.join(process.env.QA_DATA_DIR, 'suite-results.json'), 'utf8');
  const run = JSON.parse(saved).runs[0];
  assert.deepEqual(run.results, { 'tests/test_a.py::test_ok': 'passed', 'tests/test_a.py::test_shows': 'failed' });
  assert.ok(!saved.includes('very-secret-key')); assert.match(run.output, /'X-Key': '\*\*\*'/);
});
