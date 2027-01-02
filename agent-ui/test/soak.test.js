// The long run (scripts/soak.js), short: twelve Full tests without a person while the app is killed and the tracker fails.
// Nothing may get stuck, each defect gets one issue, and no created record stays without being listed. The long one: npm run soak -- --tests 300
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFile } = require('child_process');

test('work without a person survives kill -9 of the app and a tracker that refuses or loses its answers', { timeout: 280000 }, async () => {
  const [code, out] = await new Promise((r) => execFile(process.execPath, [path.join(__dirname, '..', 'scripts', 'soak.js'), '--tests', '12', '--kill', '5'], { timeout: 270000 }, (e, so, se) => r([e ? e.code || 1 : 0, so + se])));
  assert.equal(code, 0, out);
  assert.match(out, /12 tests in .*\nOK|\nOK\n$/s);
});
