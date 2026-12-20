// A generated API test reads the address of the test environment from BASE_URL (autotests/README.md). The app must
// set it when it runs the tests, from the API address in Sources; before, the run had no address at all.
const test = require('node:test');
const assert = require('node:assert/strict');
const { pytestEnv } = require('../lib/autotest-repo');

test('an API test run gets BASE_URL and API_BASE_URL from Sources; a UI run and a value set for the app win', () => {
  const saved = process.env.API_BASE_URL;
  process.env.API_BASE_URL = 'http://127.0.0.1:9/api';
  try {
    const env = pytestEnv({ meta: { layer: 'api' } }, {});
    assert.equal(env.BASE_URL, 'http://127.0.0.1:9/api');
    assert.equal(env.API_BASE_URL, 'http://127.0.0.1:9/api');
    assert.equal(pytestEnv({ meta: { layer: 'api' } }, { BASE_URL: 'http://own' }).BASE_URL, 'http://own');
    assert.equal(pytestEnv({ meta: { layer: 'ui' } }, {}).BASE_URL, undefined);
    assert.equal(pytestEnv({ meta: { layer: 'api', url: 'https://page.example' } }, {}).BASE_URL, undefined);
    assert.equal(pytestEnv(null, {}).BASE_URL, 'http://127.0.0.1:9/api'); // the suite runner
  } finally {
    if (saved === undefined) delete process.env.API_BASE_URL; else process.env.API_BASE_URL = saved;
  }
});
