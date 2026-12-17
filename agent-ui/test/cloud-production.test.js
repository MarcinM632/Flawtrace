// What a public (https) start of the gateway refuses or warns about, and the deployment files that keep the database
// off the internet.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');
const ROOT = path.resolve(APP, '..');
const LEGAL = { COMPANY_NAME: 'Test Co', COMPANY_ADDRESS: '1 Street', COMPANY_ID: 'PL1', CONTACT_EMAIL: 'hi@test.dev', GOVERNING_LAW: 'Polish law', HOSTING_PROVIDER: 'Host', HOSTING_REGION: 'EU' };

function problems(env) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-prod-'));
  try {
    const clean = { PATH: process.env.PATH, CLOUD_DATA: data, PUBLIC_SCHEME: 'https', ...env };
    const r = spawnSync(process.execPath, ['-e', "process.stdout.write(JSON.stringify(require('./cloud/server').productionProblems()))"], { cwd: APP, env: clean, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
}
const has = (list, re) => list.some((m) => re.test(m));

test('a public start is refused with placeholder legal data, a short master secret or shared workspace users', () => {
  const p = problems({ CLOUD_MASTER_SECRET: 'short', TENANT_ISOLATION: 'none' });
  assert.ok(has(p.fatal, /COMPANY_NAME/), 'legal placeholders');
  assert.ok(has(p.fatal, /CLOUD_MASTER_SECRET is too short/), 'short secret');
  assert.ok(has(p.fatal, /one OS user/), 'workspaces as one OS user');
});

test('a complete configuration starts; the overrides are explicit; warnings name what is missing', () => {
  const ok = problems({ ...LEGAL, CLOUD_MASTER_SECRET: 'x'.repeat(64), TENANT_ISOLATION: 'none', ALLOW_SHARED_TENANT_USER: '1', DATABASE_URL: 'postgres://flawtrace:pw@db:5432/flawtrace' });
  assert.deepEqual(ok.fatal, []);
  assert.deepEqual(ok.warn, []);
  const w = problems({ ...LEGAL, TENANT_ISOLATION: 'none', ALLOW_SHARED_TENANT_USER: '1', STRIPE_SECRET_KEY: 'sk_test_1', DATABASE_URL: 'postgres://u:pw@db.example.net:5432/ft' });
  assert.deepEqual(w.fatal, []);
  assert.ok(has(w.warn, /CLOUD_MASTER_SECRET is not set/));
  assert.ok(has(w.warn, /STRIPE_WEBHOOK_SECRET/));
  assert.ok(has(w.warn, /test key/));
  assert.ok(has(w.warn, /db\.example\.net is reached without TLS/));
  const tls = problems({ ...LEGAL, CLOUD_MASTER_SECRET: 'x'.repeat(64), TENANT_ISOLATION: 'none', ALLOW_SHARED_TENANT_USER: '1', DATABASE_URL: 'postgres://u:pw@db.example.net:5432/ft?sslmode=verify-full' });
  assert.deepEqual(tls.warn, []);
  assert.ok(has(problems({ ...LEGAL, CLOUD_MASTER_SECRET: 'x'.repeat(64), TENANT_ISOLATION: 'none', ALLOW_SHARED_TENANT_USER: '1', DATABASE_URL: 'not a url' }).fatal, /DATABASE_URL is not a valid URL/));
});

test('local http runs are not checked', () => {
  const p = problems({ PUBLIC_SCHEME: 'http', CLOUD_MASTER_SECRET: 'short' });
  assert.deepEqual(p, { fatal: [], warn: [] });
});

test('deployment files: the database has no published port and sits on an internal network; secrets come from .env', () => {
  const compose = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
  const service = (name) => { const m = new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z][\\w-]*:\\n|\\n[a-z])`).exec(compose); return m ? m[1] : ''; };
  const db = service('db'), gw = service('gateway'), caddy = service('caddy');
  assert.ok(db, 'a db service');
  assert.doesNotMatch(db, /^\s+ports:/m, 'the database publishes no port');
  assert.doesNotMatch(gw, /^\s+ports:/m, 'the gateway publishes no port');
  assert.match(caddy, /^\s+ports:/m, 'only Caddy is reachable from outside');
  assert.match(db, /networks: \[db\]/); assert.doesNotMatch(caddy, /\bdb\b.*\]/, 'Caddy is not on the database network');
  assert.match(compose, /\n  db:\n    internal: true/, 'the database network is internal');
  assert.match(db, /POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD:\?/, 'no default password: compose refuses to start without one');
  assert.match(db, /scram-sha-256/);
  assert.match(gw, /DATABASE_URL: postgres:\/\/flawtrace:\$\{POSTGRES_PASSWORD/);
  assert.match(gw, /condition: service_healthy/);
  assert.match(caddy, /DEMO_HOST/);
  const caddyfile = fs.readFileSync(path.join(ROOT, 'Caddyfile'), 'utf8');
  assert.match(caddyfile, /import \/etc\/caddy\/sites\/\*\.caddy/);
  assert.match(fs.readFileSync(path.join(ROOT, 'caddy', 'demo.caddy.example'), 'utf8'), /\{\$DEMO_HOST\}/);
  assert.match(fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8'), /\nPOSTGRES_PASSWORD=\n/);
  assert.match(fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8'), /QA_PG_MODULE=\/opt\/pg\/node_modules\/pg/);
});

test('the workspace processes get no database connection', () => {
  const src = fs.readFileSync(path.join(APP, 'cloud', 'tenants.js'), 'utf8');
  const pass = /const PASS = \[([^\]]*)\]/.exec(src);
  assert.ok(pass, 'the environment allow-list of the workspace process');
  assert.doesNotMatch(pass[1], /DATABASE|PG/);
});

test('workspace users must pass through every folder above CLOUD_DATA, or the gateway names the closed one', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-closed-'));
  try {
    const data = path.join(top, 'inner', 'data');
    fs.mkdirSync(data, { recursive: true });
    fs.chmodSync(top, 0o700);
    const run = () => spawnSync(process.execPath, ['-e', `process.stdout.write(require('./cloud/server').closedParent(${JSON.stringify(data)}))`], { cwd: APP, env: { PATH: process.env.PATH, CLOUD_DATA: data }, encoding: 'utf8' });
    assert.equal(run().stdout, top, 'the closed folder is named');
    fs.chmodSync(top, 0o711);
    assert.equal(run().stdout, '', 'nothing closed once others may pass through');
  } finally { fs.chmodSync(top, 0o700); fs.rmSync(top, { recursive: true, force: true }); }
});

test('a workspace that does not start: a page with a way forward, the raw error only in the gateway log', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-down-'));
  try {
    const code = `const s=require('./cloud/server');const out=[];const res={writeHead(st,h){if(!Number.isInteger(st))throw new Error('bad status '+st);out.push(st)},setHeader(){},end(b){out.push(String(b||''))}};
      const req={method:'GET',headers:{accept:'text/html'}};
      s.notStarted(req,res,'org1',Object.assign(new Error('EACCES: permission denied, mkdir /data/orgs/org1'),{code:'EACCES'}));
      s.notStarted(req,res,'org1',Object.assign(new Error('The service is busy right now. Try again in a minute.'),{code:503,tell:true}));
      process.stdout.write(JSON.stringify(out));`;
    const r = spawnSync(process.execPath, ['-e', code], { cwd: APP, env: { PATH: process.env.PATH, CLOUD_DATA: data, CONTACT_EMAIL: 'help@flaw.test' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout).filter((x) => typeof x === 'string' && x.length);
    assert.match(out[0], /Workspace not available/); assert.match(out[0], /Try again/); assert.match(out[0], /help@flaw\.test/);
    assert.ok(!/EACCES|mkdir/.test(out[0]), 'no raw process error for the customer');
    assert.match(r.stderr, /did not start: EACCES/, 'the raw error goes to the gateway log');
    assert.match(out[1], /The service is busy right now/, 'a known reason is told as it is');
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
});
