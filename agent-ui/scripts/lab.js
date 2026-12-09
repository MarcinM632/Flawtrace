#!/usr/bin/env node
// Test lab: sets up a real application and connects every Flawtrace source to it, so the whole test flow can be
// tried by hand on a living system. Guide: lab/README.md.
//
//   node scripts/lab.js up          clone Toolshop, start it in Docker (lab/docker-compose.toolshop.yml), fill the database
//   node scripts/lab.js configure   connect the running Flawtrace: API + spec, code repository, test mail, documents
//   node scripts/lab.js atlassian   create the Jira project and Confluence space with stories and specs, then connect them
//   node scripts/lab.js status      check every address
//   node scripts/lab.js down        stop the lab (add --reset to also delete its database)
//
// Options: --app http://127.0.0.1:4317 (the running Flawtrace), --key TOOL (Jira project and Confluence space key).
// Atlassian: --site https://you.atlassian.net --email you@example.com, and the API token in the environment variable
// ATLASSIAN_TOKEN (never on the command line, so it does not end up in the shell history).
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const LAB = path.join(ROOT, 'lab');
const COMPOSE = path.join(LAB, 'docker-compose.toolshop.yml');
const CODE = path.join(LAB, 'toolshop');
const TOOLSHOP_GIT = 'https://github.com/testsmith-io/practice-software-testing.git';
const SEED_STATE = path.join(LAB, '.atlassian-seed.json');

const T = {
  api: 'http://localhost:8091',
  spec: 'http://localhost:8091/docs/api-docs.json',
  swagger: 'http://localhost:8091/api/documentation',
  ui: 'http://localhost:4200',
  mail: 'http://localhost:8025',
};
// Plan B without Docker: the public instance of the same version, run by the Toolshop authors. Shared with everyone,
// so Flawtrace gets it READ ONLY (GET requests only), there is no mail, and no code is changed there.
const REMOTE = {
  api: 'https://api-with-bugs.practicesoftwaretesting.com',
  spec: 'https://api-with-bugs.practicesoftwaretesting.com/docs/api-docs.json',
  swagger: 'https://api-with-bugs.practicesoftwaretesting.com/api/documentation',
  ui: 'https://with-bugs.practicesoftwaretesting.com',
  mail: '',
};
const ACCOUNTS = [
  ['admin', 'admin@practicesoftwaretesting.com', 'welcome01'],
  ['customer', 'customer@practicesoftwaretesting.com', 'welcome01'],
  ['customer2', 'customer2@practicesoftwaretesting.com', 'welcome01'],
];

const log = (s = '') => process.stdout.write(s + '\n');
const ok = (s) => log('  ok    ' + s);
const bad = (s) => log('  FAIL  ' + s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const opt = (argv, k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

function run(cmd, args, { cwd = ROOT, quiet = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, stdio: quiet ? 'pipe' : 'inherit', encoding: 'utf8', windowsHide: true });
  if (r.error) throw new Error(`${cmd} not found. ${cmd === 'docker' ? 'Install Docker Desktop and start it.' : 'Install it first.'}`);
  return r;
}
const compose = (args, o) => run('docker', ['compose', '-f', COMPOSE, ...args], o);

async function reach(url, { want = (r) => r.ok, timeout = 8000 } = {}) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(timeout) }); return want(r) ? r : null; } catch (_) { return null; }
}
async function waitFor(label, url, seconds) {
  const end = Date.now() + seconds * 1000;
  process.stdout.write(`  ...   waiting for ${label} (${url})`);
  while (Date.now() < end) {
    if (await reach(url)) { process.stdout.write('\n'); ok(label); return true; }
    process.stdout.write('.'); await sleep(3000);
  }
  process.stdout.write('\n'); bad(`${label} did not answer within ${seconds} s`); return false;
}

/* ------------------------------------------------------------ up / down ------------------------------------------------------------ */

async function up() {
  log('1/4 Toolshop code (the repository Flawtrace reads)');
  if (fs.existsSync(path.join(CODE, '.git'))) ok('already cloned: ' + CODE);
  else {
    const r = run('git', ['clone', '--depth', '50', TOOLSHOP_GIT, CODE]);
    if (r.status !== 0) throw new Error('git clone failed. Check the internet connection and try again.');
    ok('cloned to ' + CODE);
  }
  log('2/4 Docker images and containers (the first start downloads about 2 GB)');
  if (run('docker', ['info'], { quiet: true }).status !== 0) throw new Error('Docker is not running. Start Docker Desktop and run this again.');
  if (compose(['up', '-d', '--build', '--pull', 'missing']).status !== 0) throw new Error('docker compose up failed (see above). A port in use? 8091, 4200 and 8025 must be free.');
  log('3/4 Database');
  if (!(await waitFor('API', T.api + '/status', 240))) throw new Error('The API did not start. See: docker compose -f lab/docker-compose.toolshop.yml logs laravel-api');
  const products = await reach(T.api + '/products');
  const filled = products && ((await products.json().catch(() => ({}))).total || 0) > 0;
  if (filled) ok('already filled');
  else {
    let done = false;
    for (let i = 0; i < 10 && !done; i++) {
      done = compose(['exec', '-T', 'laravel-api', 'php', 'artisan', 'migrate:fresh', '--seed', '--force'], { quiet: true }).status === 0;
      if (!done) await sleep(5000); // MariaDB is still starting
    }
    if (!done) throw new Error('Could not fill the database. Try: docker compose -f lab/docker-compose.toolshop.yml exec laravel-api php artisan migrate:fresh --seed --force');
    ok('migrated and seeded (products, users, orders)');
  }
  log('4/4 UI and mail');
  await waitFor('UI (Angular compiles on the first start, up to 3 min)', T.ui, 300);
  await waitFor('Mailpit', T.mail + '/api/v1/messages', 60);
  await status();
  log('\nNext: start Flawtrace (cd agent-ui && npm start), then: node scripts/lab.js configure');
}

function down(argv) {
  compose(argv.includes('--reset') ? ['down', '-v'] : ['down']);
  log(argv.includes('--reset') ? 'Lab stopped and its database deleted.' : 'Lab stopped. The database is kept; `up` starts it again.');
}

async function status() {
  log('\nAddresses');
  const checks = [
    ['API', T.api + '/status'], ['OpenAPI spec', T.spec], ['Swagger UI', T.swagger], ['UI', T.ui], ['Mailpit', T.mail + '/api/v1/messages'],
  ];
  for (const [n, u] of checks) (await reach(u)) ? ok(`${n.padEnd(13)} ${u}`) : bad(`${n.padEnd(13)} ${u}`);
  log('\nTest accounts (all with the password shown)');
  for (const [r, e, p] of ACCOUNTS) log(`        ${r.padEnd(10)} ${e}  /  ${p}`);
}

/* ------------------------------------------------------------ configure ------------------------------------------------------------ */

function appClient(app) {
  const call = async (method, p, b) => {
    let r;
    try { r = await fetch(app + p, { method, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b), signal: AbortSignal.timeout(180000) }); }
    catch (e) { throw new Error(`Flawtrace does not answer at ${app}. Start it first: cd agent-ui && npm start`); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${method} ${p}: ${j.error || 'HTTP ' + r.status}`);
    return j;
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), put: (p, b) => call('PUT', p, b) };
}

/** The shop's own user stories (in the clone, not copied into this repository) as documents for the knowledge base. */
function storyFiles() {
  const dir = path.join(CODE, '_user-stories', 'sprint0');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^us-.*\.md$/.test(f)).sort().map((f) => ({ file: f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));
}

const LAB_DOC = () => `# Test lab: Toolshop

The application under test is Toolshop, a web shop for tools (version "sprint5-with-bugs", which contains bugs on purpose).

| What | Address |
| --- | --- |
| REST API | ${T.api} |
| OpenAPI | ${T.spec} |
| UI | ${T.ui} |
| Test mail (Mailpit) | ${T.mail} |

## Test accounts

| Role | E-mail | Password |
| --- | --- | --- |
${ACCOUNTS.map(([r, e, p]) => `| ${r} | ${e} | ${p} |`).join('\n')}

Sign in through POST /users/login with {"email", "password"}; the answer holds access_token, sent as "Authorization: Bearer <token>".

## Test data

Names of everything a test creates start with "QA-" so it can be told apart from the seeded data.
The database is reset with: docker compose -f lab/docker-compose.toolshop.yml exec laravel-api php artisan migrate:fresh --seed --force
`;

async function configure(argv) {
  const remote = argv.includes('--remote');
  if (remote) Object.assign(T, REMOTE);
  const app = opt(argv, '--app', 'http://127.0.0.1:' + (process.env.PORT || 4317)).replace(/\/+$/, '');
  const fl = appClient(app);
  log('Connecting Flawtrace at ' + app);
  const cur = await fl.get('/api/sources');
  if (remote) log('  !     plan B: the public Toolshop instance, read only. Do not run Pentest against it.');
  if (!(await reach(T.api + '/status'))) log(`  !     the Toolshop API does not answer yet (${T.api})${remote ? '' : ': run `node scripts/lab.js up` first'}; settings are saved anyway.`);

  // 1. Test environment API + specification, and the code repository (the local clone, so no token is needed).
  const specs = (cur.api && cur.api.specs || []).filter((s) => s.name !== 'toolshop').concat([{ name: 'toolshop', url: T.spec }]);
  const repos = (cur.repos || []).filter((r) => r.name !== 'toolshop');
  if (!fs.existsSync(path.join(CODE, '.git'))) run('git', ['clone', '--depth', '50', TOOLSHOP_GIT, CODE]);
  if (fs.existsSync(path.join(CODE, '.git'))) repos.push({ name: 'toolshop', url: CODE, branch: 'main' });
  await fl.post('/api/sources', { api: { ...(cur.api || {}), baseUrl: T.api, authHeader: 'Authorization', authValue: '', specs, readOnly: remote }, repos });
  ok(`API ${T.api}`);
  try {
    const tools = await fl.post('/api/tools/rescan');
    const errs = (tools.specErrors || []).map((e) => e.error || e.message || JSON.stringify(e));
    if (errs.length) bad('specification: ' + errs.join('; '));
    else if (tools.total) ok(`specification imported: ${tools.total} endpoints`);
    else bad('specification: 0 endpoints. Is the API up? Check ' + T.spec);
  } catch (e) { bad('specification: ' + e.message); }
  if (repos.some((r) => r.name === 'toolshop')) {
    try {
      const s = await fl.post('/api/sources/repos/sync');
      const me = (s.results || []).find((r) => r.name === 'toolshop');
      me && me.error ? bad('repository: ' + me.error) : ok('code repository: ' + CODE);
    } catch (e) { bad('repository: ' + e.message); }
  } else bad('code repository: no clone yet (run `node scripts/lab.js up`)');

  // 2. Test mail: the shop sends to Mailpit, Flawtrace reads Mailpit.
  if (remote) log('  -     test mail: none on the public instance');
  else try {
    await fl.put('/api/mail', { provider: 'mailpit', url: T.mail });
    const t = await fl.post('/api/mail/test');
    t.ok ? ok('test mail: Mailpit ' + T.mail) : bad('test mail: ' + t.text);
  } catch (e) { bad('test mail: ' + e.message); }

  // 3. Documents for the knowledge base: how to reach the lab, and the shop's user stories.
  const files = [{ name: 'toolshop-test-lab.md', content: LAB_DOC() }, ...storyFiles().map((s) => ({ name: 'toolshop-' + s.file, content: s.text }))];
  try { await fl.post('/api/getstarted/docs', { files }); ok(`documents: ${files.length} (knowledge/docs/)`); } catch (e) { bad('documents: ' + e.message); }

  const v = await fl.get('/api/sources');
  log(`\nJira: ${v.jira && v.jira.url ? 'connected (' + v.jira.url + ')' : 'not yet: node scripts/lab.js atlassian --site https://<you>.atlassian.net --email <you>'}`);
  log(`\nDone. In Flawtrace: Get started, step 1 (connect your AI), step 2 (address ${T.ui}), step 4 (Teach the agents). Guide: lab/README.md`);
}

/* ------------------------------------------------------------ Atlassian ------------------------------------------------------------ */

/** Markdown lines to Atlassian Document Format: headings and paragraphs, bold markers dropped. */
function adf(md) {
  const content = [];
  for (const raw of String(md).split('\n')) {
    const line = raw.replace(/\*\*/g, '').replace(/\s+$/, '');
    if (!line.trim()) continue;
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) content.push({ type: 'heading', attrs: { level: Math.min(h[1].length + 1, 6) }, content: [{ type: 'text', text: h[2] }] });
    else content.push({ type: 'paragraph', content: [{ type: 'text', text: line.trim() }] });
  }
  return { type: 'doc', version: 1, content };
}

// Specification pages written for this lab. One rule contradicts the Jira story on purpose (the cart limit:
// 20 here, 10 in Jira), so the static review has something real to find.
const PAGES = [
  {
    title: 'Toolshop: account and sign-in rules',
    html: `<p>Rules for customer accounts in the Toolshop web shop. Applies to the web UI and the REST API alike.</p>
<h2>Registration</h2>
<ul><li>First name, last name, date of birth, address, postal code, city, country, phone, e-mail and password are mandatory.</li>
<li>The e-mail address must be unique: registering an address that already has an account is refused with a clear message.</li>
<li>A customer must be at least 18 years old on the day of registration.</li>
<li>The password has at least 8 characters, with an upper-case letter, a lower-case letter, a digit and a symbol.</li></ul>
<h2>Sign-in</h2>
<ul><li>After 3 failed sign-in attempts in a row the account is locked; an administrator can unlock it.</li>
<li>A wrong e-mail and a wrong password give the same message, so the shop does not reveal which accounts exist.</li></ul>
<h2>Password reset</h2>
<ul><li>"Forgot password" sends an e-mail to the address of the account. The shop never says whether the address exists.</li></ul>`,
  },
  {
    title: 'Toolshop: cart and checkout rules',
    html: `<p>Rules for the shopping cart and the checkout in the Toolshop web shop.</p>
<h2>Cart</h2>
<ul><li>A product can be added to the cart with a quantity of 1 to 20.</li>
<li>Changing the quantity to 0 removes the product from the cart.</li>
<li>Products that are out of stock cannot be added to the cart.</li></ul>
<h2>Checkout</h2>
<ul><li>Checkout has four steps: cart, sign-in, billing address, payment.</li>
<li>Payment methods: bank transfer, cash on delivery, credit card, buy now pay later and gift card.</li>
<li>The order total equals the sum of (price × quantity) of all lines; the invoice repeats the same lines and total.</li></ul>`,
  },
];
const OWN_STORY = {
  summary: 'Cart: limit the quantity per product',
  text: `# Title: Cart quantity limit

## User Story:

As the shop owner,
I want to limit how many items of one product a customer can order at once
so that stock is not blocked by a single order.

## Acceptance Criteria:

### Scenario: Quantity within the limit
Given I am on a product page
When I add the product with a quantity of 10
Then the cart holds 10 items of that product

### Scenario: Quantity over the limit
Given I am on a product page
When I try to add the product with a quantity of 11
Then the shop refuses it and says that at most 10 items of one product can be ordered`,
};

function atlassianClient(site, email, token) {
  const auth = 'Basic ' + Buffer.from(email + ':' + token).toString('base64');
  return async (method, p, b) => {
    const r = await fetch(site + p, { method, headers: { authorization: auth, accept: 'application/json', 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b), signal: AbortSignal.timeout(30000) });
    const text = await r.text();
    let j = {}; try { j = text ? JSON.parse(text) : {}; } catch (_) { j = { raw: text.slice(0, 200) }; }
    if (r.status === 401) throw new Error('Atlassian refused the e-mail and token (401). Create a new token at id.atlassian.com > Security > API tokens.');
    return { status: r.status, ok: r.ok, body: j };
  };
}
const errText = (r) => (r.body.errorMessages || []).concat(Object.values(r.body.errors || {})).join('; ') || r.body.message || ('HTTP ' + r.status);

async function atlassian(argv) {
  const siteIn = opt(argv, '--site', process.env.ATLASSIAN_SITE || '');
  const email = opt(argv, '--email', process.env.ATLASSIAN_EMAIL || '');
  const token = process.env.ATLASSIAN_TOKEN || '';
  const KEY = opt(argv, '--key', 'TOOL').toUpperCase();
  const m = String(siteIn).match(/^https?:\/\/[^/\s]+/);
  if (!m || !email || !token) {
    log('Needs: --site https://<you>.atlassian.net --email <your Atlassian e-mail>, and the token in ATLASSIAN_TOKEN.');
    log('  Windows PowerShell:  $env:ATLASSIAN_TOKEN = "<token>"      macOS/Linux/Git Bash:  export ATLASSIAN_TOKEN=<token>');
    return 2;
  }
  const site = m[0];
  if (!/^[A-Z][A-Z0-9]{1,9}$/.test(KEY)) throw new Error('The key is 2 to 10 capital letters or digits, starting with a letter, e.g. TOOL.');
  const at = atlassianClient(site, email, token);
  const seed = fs.existsSync(SEED_STATE) ? JSON.parse(fs.readFileSync(SEED_STATE, 'utf8')) : {};
  const st = (seed[site + '|' + KEY] = seed[site + '|' + KEY] || { issues: {}, pages: {} });
  const save = () => fs.writeFileSync(SEED_STATE, JSON.stringify(seed, null, 2));

  log(`Jira ${site}, project ${KEY}`);
  const me = await at('GET', '/rest/api/3/myself');
  if (!me.ok) throw new Error('Cannot read your Jira account: ' + errText(me));
  let project = await at('GET', `/rest/api/3/project/${KEY}`);
  if (project.status === 404) {
    const c = await at('POST', '/rest/api/3/project', { key: KEY, name: 'Toolshop', projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-scrum-classic', leadAccountId: me.body.accountId, assigneeType: 'UNASSIGNED' });
    if (!c.ok) throw new Error(`Could not create the project (${errText(c)}). Create a Scrum project with the key ${KEY} in Jira by hand, then run this again.`);
    project = await at('GET', `/rest/api/3/project/${KEY}`);
    ok('project created: Toolshop (' + KEY + ')');
  } else if (project.ok) ok('project exists: ' + project.body.name);
  else throw new Error('Cannot read the project: ' + errText(project));
  const types = (project.body.issueTypes || []).filter((t) => !t.subtask);
  const typeOf = (...names) => (types.find((t) => names.includes(t.name)) || types.find((t) => !/epic/i.test(t.name)) || {}).id;
  const storyType = typeOf('Story', 'Historyjka', 'Task', 'Zadanie');
  const bugType = typeOf('Bug', 'Błąd');
  if (!storyType) throw new Error('The project has no issue type to create stories with.');

  let version = (project.body.versions || []).find((v) => v.name === '1.0');
  if (!version) {
    const v = await at('POST', '/rest/api/3/version', { name: '1.0', projectId: Number(project.body.id), description: 'First release of the test lab' });
    if (v.ok) { version = v.body; ok('release 1.0 created'); } else log('  !     release 1.0 not created: ' + errText(v));
  }
  const create = async (id, fields) => {
    if (st.issues[id]) { ok(`${st.issues[id]} already there: ${fields.summary}`); return st.issues[id]; }
    const body = { fields: { project: { key: KEY }, labels: ['flawtrace-lab'], ...fields } };
    if (version) body.fields.fixVersions = [{ id: version.id }];
    let r = await at('POST', '/rest/api/3/issue', body);
    if (!r.ok && version) { delete body.fields.fixVersions; r = await at('POST', '/rest/api/3/issue', body); } // the screen may lack Fix versions
    if (!r.ok) { bad(`${fields.summary}: ${errText(r)}`); return null; }
    st.issues[id] = r.body.key; save(); ok(`${r.body.key} ${fields.summary}`); return r.body.key;
  };
  const stories = storyFiles();
  if (!stories.length) log('  !     no Toolshop clone yet: run `node scripts/lab.js up` first for the shop\'s own stories.');
  for (const s of stories) {
    const title = (s.text.match(/^#\s*Title:\s*(.+)$/m) || [])[1] || s.file;
    await create(s.file, { summary: title.trim(), issuetype: { id: storyType }, description: adf(s.text) });
  }
  await create('own-cart-limit', { summary: OWN_STORY.summary, issuetype: { id: storyType }, description: adf(OWN_STORY.text) });
  if (bugType) await create('own-bug', { summary: 'Invoice total differs from the cart total for some orders', issuetype: { id: bugType }, description: adf('Found during exploratory testing.\nSteps: sign in as customer@practicesoftwaretesting.com, add two different products, check out, open the invoice.\nExpected: the invoice total equals the cart total.\nActual: needs confirming; reported by a tester, not yet reproduced.') });

  log(`\nConfluence ${site}/wiki, space ${KEY}`);
  let space = await at('GET', `/wiki/rest/api/space/${KEY}`);
  if (space.status === 404) {
    const c = await at('POST', '/wiki/rest/api/space', { key: KEY, name: 'Toolshop specifications', description: { plain: { value: 'Specifications of the Toolshop test lab', representation: 'plain' } } });
    if (!c.ok) bad(`could not create the space (${errText(c)}). Create a space with the key ${KEY} by hand, then run this again.`);
    else { space = c; ok('space created: Toolshop specifications (' + KEY + ')'); }
  } else if (space.ok) ok('space exists: ' + space.body.name);
  if (space.ok) {
    for (const pg of PAGES) {
      const found = await at('GET', `/wiki/rest/api/content?spaceKey=${KEY}&title=${encodeURIComponent(pg.title)}&limit=1`);
      if (found.ok && (found.body.results || []).length) { ok('page already there: ' + pg.title); continue; }
      const r = await at('POST', '/wiki/rest/api/content', { type: 'page', title: pg.title, space: { key: KEY }, body: { storage: { value: pg.html, representation: 'storage' } } });
      r.ok ? ok('page: ' + pg.title) : bad(`${pg.title}: ${errText(r)}`);
    }
  }

  const app = opt(argv, '--app', 'http://127.0.0.1:' + (process.env.PORT || 4317)).replace(/\/+$/, '');
  try {
    const fl = appClient(app);
    await fl.post('/api/sources', {
      jira: { url: site, email, token, projects: KEY },
      confluence: { url: site + '/wiki', email, token, spaces: KEY, publishSpace: KEY, publishParent: '' },
    });
    ok(`Flawtrace connected to Jira and Confluence (${app})`);
    try {
      const c = await fl.post('/api/sources/jira/check', {});
      for (const pr of (c.jira && c.jira.projects) || []) pr.error ? bad(`Flawtrace reads ${pr.key}: ${pr.error}`) : ok(`Flawtrace reads ${pr.key}`);
    } catch (e) { bad('Jira check in Flawtrace: ' + e.message); }
  } catch (e) { bad(`Flawtrace: ${e.message}. Run this again once it is running, or fill Sources > Jira by hand.`); }
  log('\nIn Jira, open the board of ' + KEY + ': the stories are in the backlog. The Confluence page on the cart contradicts the Jira story on purpose (20 vs 10).');
  return 0;
}

/* ------------------------------------------------------------ main ------------------------------------------------------------ */

async function main(argv) {
  const cmd = argv[0];
  if (cmd === 'up') return up().then(() => 0);
  if (cmd === 'down') return down(argv), 0;
  if (cmd === 'status') return status().then(() => 0);
  if (cmd === 'configure') return configure(argv).then(() => 0);
  if (cmd === 'atlassian') return atlassian(argv);
  log('Usage: node scripts/lab.js up | configure | atlassian | status | down [--reset]   (guide: lab/README.md)');
  return 2;
}

if (require.main === module) main(process.argv.slice(2)).then((c) => process.exit(c || 0), (e) => { log('\nError: ' + (e.message || e)); process.exit(1); });
module.exports = { main, adf, PAGES, T };
