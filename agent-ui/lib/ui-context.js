// One way to open the test browser for the parts of UI Tests that run without the model (the replay of FAIL lines, the
// accepted run, the accessibility check). access = how this site is entered (lib/ui-access.js forRun):
//   endpoint  the browser window of a site the tester signed in to by hand; the run gets a new session in it
//   headers   the access headers of the site
//   hosted    only public addresses
// time: the clock of the run (lib/clock.js), for a run that worked at another time
// own: a replay deletes nothing but its own records (lib/ui-own.js)
const fs = require('fs');
const net = require('./ui-net');

const chromiumArgs = () => [...(process.env.QA_PLAYWRIGHT_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), ...String(process.env.QA_BROWSER_ARGS || '').split(' ').filter(Boolean)];

/** The context options of a device. In a window opened by hand the user agent stays its own: another one voids the check the person passed. */
function deviceOptions(pw, device, endpoint) {
  const d = device && pw && pw.devices && pw.devices[device];
  if (!d) return { viewport: { width: 1280, height: 720 } };
  if (!endpoint) return d;
  return { viewport: d.viewport, isMobile: d.isMobile, hasTouch: d.hasTouch, deviceScaleFactor: d.deviceScaleFactor };
}

/** A browser: the given one (tests), the window opened by hand, or a new headless one. close() of an attached one only detaches. */
async function browserFor({ launch = null, access = null, pw }) {
  if (launch) return launch();
  if (access && access.endpoint) return pw.chromium.connectOverCDP(access.endpoint);
  return pw.chromium.launch({ headless: true, executablePath: process.env.QA_CHROME_PATH || undefined, args: chromiumArgs() });
}

/** @param {{ url: string, access?: any, launch?: any, pw: any, device?: string, storageFile?: string, time?: any, own?: any }} o */
async function open({ url, access = null, launch = null, pw, device = '', storageFile = '', time = null, own = null }) {
  const browser = await browserFor({ launch, access, pw });
  try { return { browser, ...(await session({ browser, url, access, pw, device, storageFile, time, own })) }; } catch (e) { await browser.close().catch(() => {}); throw e; }
}

/** One more session in a browser: a context with its own cookies, and a page under the site's rules. */
async function session({ browser, url, access = null, pw, device = '', storageFile = '', time = null, own = null }) {
  const ctx = await browser.newContext({ ...deviceOptions(pw, device, access && access.endpoint), serviceWorkers: 'block', ...(storageFile && fs.existsSync(storageFile) ? { storageState: storageFile } : {}) });
  const page = await net.newPage(ctx, { url, headers: (access && access.headers) || {}, hosted: require('./hosted').HOSTED, state: require('./ui-session').load(storageFile), time, own });
  return { ctx, page };
}

module.exports = { browserFor, chromiumArgs, deviceOptions, open, session };
