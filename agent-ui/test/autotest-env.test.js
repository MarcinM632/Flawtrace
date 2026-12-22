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

test('the authorization of the API goes to the tests of that API only, and never into what they print', () => {
  const { scrubAuth } = require('../lib/autotest-repo');
  const saved = { u: process.env.API_BASE_URL, v: process.env.API_AUTH_VALUE };
  process.env.API_BASE_URL = 'http://127.0.0.1:9/api'; process.env.API_AUTH_VALUE = 'Bearer s3cr3t-token-1';
  try {
    const env = pytestEnv({ meta: { layer: 'api' } }, {});
    assert.deepEqual([env.API_AUTH_HEADER, env.API_AUTH_VALUE], ['Authorization', 'Bearer s3cr3t-token-1']);
    // Another address set for the app, or a UI run: not the API the value was saved for.
    assert.equal(pytestEnv(null, { BASE_URL: 'http://other:1' }).API_AUTH_VALUE, undefined);
    assert.equal(pytestEnv({ meta: { layer: 'ui' } }, {}).API_AUTH_VALUE, undefined);
    const shown = scrubAuth(`E headers={'Authorization': 'Bearer s3cr3t-token-1'} token s3cr3t-token-1 ${Buffer.from('s3cr3t-token-1').toString('base64')}`, env);
    assert.ok(!/s3cr3t|czNjcjN0/.test(shown), shown); assert.match(shown, /'Authorization': '\*\*\*'/);
    assert.equal(scrubAuth('plain', {}), 'plain');
    const basic = 'Basic ' + Buffer.from('qa:pass-word-9').toString('base64');
    assert.equal(scrubAuth('login failed for pass-word-9', { API_AUTH_VALUE: basic }), 'login failed for ***');
  } finally {
    for (const [k, v] of [['API_BASE_URL', saved.u], ['API_AUTH_VALUE', saved.v]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
