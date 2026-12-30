// lib/browsers.js: browser selection for the generated Playwright run, and its effect on the config/install.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const b = require('../lib/browsers');
const uiRun = require('../lib/ui-run');

test('parse: defaults to chromium, drops unknowns, dedupes', () => {
  assert.deepEqual(b.parse(''), ['chromium']);
  assert.deepEqual(b.parse(undefined), ['chromium']);
  assert.deepEqual(b.parse('firefox'), ['firefox']);
  assert.deepEqual(b.parse('chromium, firefox webkit'), ['chromium', 'firefox', 'webkit']);
  assert.deepEqual(b.parse('safari,ie,opera'), ['chromium'], 'all unknown -> chromium');
  assert.deepEqual(b.parse('firefox,firefox'), ['firefox'], 'deduped');
});

test('installArgs and projectsSnippet reflect the chosen browsers', () => {
  assert.deepEqual(b.installArgs(['chromium', 'webkit']), ['playwright', 'install', 'chromium', 'webkit']);
  const snip = b.projectsSnippet(['chromium', 'firefox']);
  assert.match(snip, /name: 'chromium'/);
  assert.match(snip, /name: 'firefox'/);
  assert.match(snip, /devices\['Desktop Firefox'\]/);
});

test('parseDevices: known presets only, no default', () => {
  assert.deepEqual(b.parseDevices(''), []);
  assert.deepEqual(b.parseDevices('iphone,pixel'), ['iphone', 'pixel']);
  assert.deepEqual(b.parseDevices('iphone, nokia3310'), ['iphone'], 'unknown dropped');
  assert.deepEqual(b.parseDevices('pixel pixel'), ['pixel'], 'deduped');
});

test('devicePlan: desktop default, mobile-only, and combined', () => {
  // Nothing set -> chromium desktop.
  const d0 = b.devicePlan({});
  assert.deepEqual(d0.install, ['chromium']);
  assert.match(d0.projectsSnippet, /name: 'chromium'/);
  // Mobile only (device set, browsers not explicit) -> no desktop, installs the devices' engines.
  const d1 = b.devicePlan({ devices: 'iphone,pixel' });
  assert.deepEqual(d1.mobile, ['iphone', 'pixel']);
  assert.deepEqual(d1.desktop, []);
  assert.deepEqual([...d1.install].sort(), ['chromium', 'webkit'], 'iphone->webkit, pixel->chromium');
  assert.match(d1.projectsSnippet, /name: 'iphone', use: \{ \.\.\.devices\['iPhone 13'\] \}/);
  assert.match(d1.projectsSnippet, /name: 'pixel', use: \{ \.\.\.devices\['Pixel 7'\] \}/);
  assert.ok(!/Desktop Chrome/.test(d1.projectsSnippet), 'no desktop project when only a device is requested');
  // Combined: explicit desktop browser + a device.
  const d2 = b.devicePlan({ browsers: 'firefox', devices: 'ipad', browsersSet: true });
  assert.deepEqual([...d2.install].sort(), ['firefox', 'webkit']);
  assert.match(d2.projectsSnippet, /name: 'firefox'/);
  assert.match(d2.projectsSnippet, /name: 'ipad'/);
});

test('the UI Tests device picker offers exactly the known presets, plus a desktop default', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const sel = html.match(/<select id="uDevice">([\s\S]*?)<\/select>/);
  assert.ok(sel, 'the #uDevice picker exists in the form');
  const values = [...sel[1].matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(values.includes(''), 'a desktop (empty) option is offered');
  const deviceValues = values.filter(Boolean);
  // Every non-empty picker value must be a real preset, and every preset must be offered — no drift either way.
  for (const v of deviceValues) assert.ok(b.DEVICE_PRESETS[v], `picker value ${v} is a known device preset`);
  assert.deepEqual(deviceValues.slice().sort(), Object.keys(b.DEVICE_PRESETS).slice().sort());
});

test('default generated config stays chromium-only and valid', () => {
  assert.match(uiRun.CONFIG_SOURCE, /const browsers = \[\{ name: 'chromium'/);
  assert.match(uiRun.CONFIG_SOURCE, /import \{ defineConfig, devices \}/);
  for (const s of ["screenshot: 'on'", 'retries: 0', 'timeout: 20000']) assert.ok(uiRun.CONFIG_SOURCE.includes(s), s);
  // A multi-browser config lists all three.
  const multi = uiRun.configSource(['chromium', 'firefox', 'webkit']);
  assert.match(multi, /name: 'webkit'/);
  assert.match(multi, /name: 'firefox'/);
});

/** What Playwright gets from a generated configuration, for a project with the given own configuration. */
function evaluated(source, base) {
  const js = source.replace(/^import .*$/gm, '').replace('export default', 'return');
  return new Function('defineConfig', 'devices', 'base', js)((c) => c, new Proxy({}, { get: (_, name) => ({ device: name }) }), base);
}
const signedIn = { storageState: 'playwright/.auth/user.json' };
const WRITTEN = {
  testDir: './tests', use: { baseURL: 'http://shop', locale: 'pl-PL' },
  projects: [
    { name: 'setup', testMatch: /.*\.setup\.ts/, teardown: 'cleanup' },
    { name: 'cleanup', testMatch: /.*\.teardown\.ts/ },
    { name: 'chromium', use: { ...signedIn, viewport: { width: 1 }, trace: 'off', video: 'off' }, dependencies: ['setup'], retries: 3, timeout: 1000, expect: { timeout: 1 }, outputDir: 'elsewhere' },
    { name: 'firefox', use: { ...signedIn, browserName: 'firefox' }, dependencies: ['setup'] },
    { name: 'webkit', use: { ...signedIn, defaultBrowserType: 'webkit' }, dependencies: ['setup'] },
  ],
};

test('the sign-in step of a written project stays in the runs of the app, which choose only the browser and the evidence', () => {
  for (const [what, source] of [['the run on the page', uiRun.CONFIG_SOURCE], ['the check against a broken app', require('../lib/ui-mutation').CONFIG]]) {
    const { projects, use, testDir } = evaluated(source, WRITTEN);
    assert.deepEqual(projects.map((p) => p.name), ['setup', 'cleanup', 'chromium'], what + ': three browsers of the project are one here');
    const [setup, cleanup, tests] = projects;
    assert.deepEqual([setup.metadata.flawtrace, cleanup.metadata.flawtrace, tests.metadata], ['helper', 'helper', undefined], what);
    assert.deepEqual([setup.teardown, String(setup.testMatch), setup.use.device], ['cleanup', String(/.*\.setup\.ts/), 'Desktop Chrome'], what);
    assert.deepEqual([tests.dependencies, tests.use.storageState, tests.use.device], [['setup'], signedIn.storageState, 'Desktop Chrome'], what + ': the tests use the saved session');
    assert.deepEqual([tests.retries, 'timeout' in tests, 'expect' in tests, 'outputDir' in tests, 'trace' in tests.use, 'video' in tests.use], [0, false, false, false, false, false], what + ': evidence, limits and repeats are set by the app');
    assert.deepEqual([testDir, use.baseURL, use.locale], ['./tests', 'http://shop', 'pl-PL'], what);
  }
});

test('a project without own browser projects runs in the chosen browsers, and a project with two groups of tests keeps both', () => {
  assert.deepEqual(evaluated(uiRun.CONFIG_SOURCE, { testDir: './tests' }).projects.map((p) => [p.name, p.use.device]), [['chromium', 'Desktop Chrome']]);
  assert.deepEqual(evaluated(uiRun.configSource(['chromium', 'webkit']), WRITTEN).projects.map((p) => p.name), ['setup', 'cleanup', 'chromium', 'webkit']);
  const groups = { projects: [{ name: 'guest', testMatch: /guest/ }, { name: 'member', testMatch: /member/, use: signedIn }] };
  assert.deepEqual(evaluated(uiRun.CONFIG_SOURCE, groups).projects.map((p) => [p.name, p.use.storageState]), [['chromium guest', undefined], ['chromium member', signedIn.storageState]]);
});
