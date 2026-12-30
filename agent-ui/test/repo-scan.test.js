// lib/repo-scan.js: the app's deterministic repo security scan (secrets + SAST + SCA). Builds a small
// throwaway repo with planted issues and clean decoys, and checks what the scanner finds and ignores.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const scan = require('../lib/repo-scan');

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-reposcan-'));
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return { name: 'demo', path: dir.split(path.sep).join('/'), ready: true };
}
const run = (files) => scan.scan([repo(files)]);
const has = (res, rule, file) => res.findings.some((f) => f.rule === rule && (!file || f.file === file));

test('secret scan: real secrets found, placeholders and env refs ignored', () => {
  const res = run({
    'config.js': [
      "const awsKey = 'AKIAIOSFODNN7EXAMPLE';",            // aws-access-key
      "const password = 'Sup3rSecretP@ss';",                // generic-secret
      "const db = 'postgres://user:realpass123@db:5432/x';", // db-url-password
      "const gh = 'ghp_0123456789abcdefghijklmnopqrstuvwxyz';", // github-token
    ].join('\n'),
    '.env.example': [
      "PASSWORD=changeme",                                   // placeholder -> ignored
      "API_KEY=${API_KEY}",                                  // env ref -> ignored
      "SECRET=process.env.SECRET",                           // env ref -> ignored
      "TOKEN=your-token-here",                               // placeholder -> ignored
    ].join('\n'),
    'id_rsa': '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----\n',
  });
  assert.ok(has(res, 'aws-access-key'), 'aws key');
  assert.ok(has(res, 'generic-secret', 'config.js'), 'hardcoded password');
  assert.ok(has(res, 'db-url-password'), 'db creds in url');
  assert.ok(has(res, 'github-token'), 'github token');
  assert.ok(has(res, 'private-key', 'id_rsa'), 'private key');
  // Nothing from the placeholder/env file.
  assert.ok(!res.findings.some((f) => f.file === '.env.example'), 'placeholders ignored: ' + JSON.stringify(res.findings.filter((f) => f.file === '.env.example')));
});

test('secret scan: a password hash and a binding of a page are no secrets, a password in a test is low, a real key is not', () => {
  const res = run({
    'web/Totp.vue': '<Input v-model:password="totpPassword" />\n<Input :password="form.password1" />\n<Input v-bind:password="other.value" />\n<script>const x = { password: "Real-Pass-77" }</script>',
    'pkg/user.go': 'Password: "$2a$14$dcadBoMBL9jQoOcZK8Fju.cy0Ptx2oZECkKLnaa8ekRoTFe1w7To.",\nOther: secret = "$argon2id$v=19$m=65536$abcdefgh"',
    'pkg/user_test.go': 'password := "Trial-Pass-9"\ndsn := "postgres://u:trialpass@db/x"\nkey := "AKIAIOSFODNN7EXAMPLE"',
    'pkg/webtests/login.go': 'password := "Trial-Pass-9"', 'e2e/login.spec.ts': "const password = 'Trial-Pass-9';", 'src/latest/a.js': "const password = 'Real-Pass-77';",
  });
  const got = res.findings.map((f) => `${f.file} ${f.rule} ${f.severity}`).sort();
  assert.deepEqual(got, ['e2e/login.spec.ts generic-secret low', 'pkg/user_test.go aws-access-key critical', 'pkg/user_test.go db-url-password low', 'pkg/user_test.go generic-secret low',
    'pkg/webtests/login.go generic-secret low', 'src/latest/a.js generic-secret high', 'web/Totp.vue generic-secret high']);
  assert.match(res.findings.find((f) => f.file === 'e2e/login.spec.ts').title, /\(in a test\)$/);
});

test('SAST: dangerous patterns per language, clean code ignored', () => {
  const res = run({
    'a.js': [
      "const { exec } = require('child_process');",
      "exec(`ls ${userInput}`);",                           // js-cmd-injection
      "eval(data);",                                        // js-eval
      "db.query('SELECT * FROM users WHERE id = ' + id);",  // sql-concat
      "https.get({ rejectUnauthorized: false });",          // tls-node
      "el.innerHTML = userInput;",                          // xss-sink
    ].join('\n'),
    'b.py': [
      "import subprocess, yaml, pickle",
      "subprocess.run(cmd, shell=True)",                    // py-shell-true
      "yaml.load(data)",                                    // py-yaml-load
      "pickle.loads(blob)",                                 // py-pickle
      "requests.get(url, verify=False)",                    // tls-python
    ].join('\n'),
    'clean.js': [
      "const { execFile } = require('child_process');",
      "execFile('ls', [dir]);",                             // no string-building -> not flagged
      "db.query('SELECT * FROM users WHERE id = $1', [id]);", // parameterized -> not flagged
      "el.textContent = userInput;",                        // safe sink
    ].join('\n'),
  });
  // Found in a real repository and wrong: sentences, constants put into the page, a committed bundle; tests are low.
  const real = run({
    'api.go': 'Summary: "Migrate from " + name,\nq := "select id from users where name = " + n\nr := "SELECT * FROM " + table',
    'page.js': "document.body.innerHTML = '';\nel.innerHTML = '<b>Done</b>'\nel.innerHTML = '<b>' + name;\nel.innerHTML = `<b>${name}</b>`;\nconst t = `<p>Live update <i>${user}</i></p>`;\nconst u = `update users set name = ${name}`;",
    'public/redoc.standalone.js': 'eval(a);var password="abcdef123";' + 'x'.repeat(6000) + ";const k='AKIAIOSFODNN7EXAMPLE'", 'src/run.test.js': 'exec(`ls ${dir}`);',
    'docs.yaml': 'example: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIn0.SflKxwRJSMeKKF2QT4\nurl: https://x-access-token:${TOKEN}@github.com/a/b',
  });
  assert.deepEqual(real.findings.map((f) => `${f.file}:${f.line} ${f.rule} ${f.severity}`).sort(), ['api.go:2 sql-concat high', 'api.go:3 sql-concat high', 'page.js:3 xss-sink medium', 'page.js:4 xss-sink medium', 'page.js:6 js-sql-template high', 'public/redoc.standalone.js:1 aws-access-key critical', 'src/run.test.js:1 js-cmd-injection low']);
  for (const rule of ['js-cmd-injection', 'js-eval', 'sql-concat', 'tls-node', 'xss-sink', 'py-shell-true', 'py-yaml-load', 'py-pickle', 'tls-python'])
    assert.ok(has(res, rule), 'expected ' + rule);
  assert.ok(!res.findings.some((f) => f.file === 'clean.js'), 'clean.js should be clean: ' + JSON.stringify(res.findings.filter((f) => f.file === 'clean.js')));
});

test('SCA: known-vuln dependency, floating version, missing lockfile', () => {
  const res = run({
    'package.json': JSON.stringify({ name: 'x', dependencies: { lodash: '4.17.19', express: '^4.18.2', left: '*' } }),
    'pom.xml': '<project><dependencies><dependency><artifactId>log4j-core</artifactId><version>2.14.1</version></dependency></dependencies></project>',
    'requirements.txt': 'urllib3==1.25.0\nflask>=1.0\n',
  });
  assert.ok(res.findings.some((f) => f.rule === 'known-vuln' && f.pkg === 'lodash'), 'lodash known-vuln');
  assert.ok(res.findings.some((f) => f.rule === 'known-vuln' && f.pkg === 'log4j-core' && f.severity === 'critical'), 'log4shell');
  assert.ok(res.findings.some((f) => f.rule === 'known-vuln' && f.pkg === 'urllib3'), 'urllib3 known-vuln');
  assert.ok(res.findings.some((f) => f.rule === 'floating-version' && f.pkg === 'left'), 'floating lodash star');
  assert.ok(has(res, 'no-lockfile'), 'missing lockfile flagged');
  // A patched lodash is not flagged.
  const ok = run({ 'package.json': JSON.stringify({ dependencies: { lodash: '4.17.21' } }), 'package-lock.json': '{}' });
  assert.ok(!ok.findings.some((f) => f.rule === 'known-vuln'), 'patched lodash not flagged');
  assert.ok(!has(ok, 'no-lockfile'), 'lockfile present');
});

test('scan: counts, severity order, and correction issues', () => {
  const res = run({ 'x.js': "const password = 'Sup3rSecretP@ss';\neval(x);" });
  assert.equal(res.available, true);
  assert.ok(res.counts.total >= 2);
  assert.equal(res.findings[0].severity, res.findings[0].severity === 'critical' ? 'critical' : 'high'); // most severe first
  // Report that ignores the findings -> a correction issue; a report that names them -> none.
  assert.equal(scan.repoScanIssues(res, 'nothing relevant here').length, 1);
  assert.equal(scan.repoScanIssues(res, 'I reviewed x.js and the generic-secret and js-eval findings').length, 0);
  // No repos -> unavailable, no crash.
  const none = scan.scan([]);
  assert.equal(none.available, false);
  assert.equal(scan.repoScanIssues(none, '').length, 0);
});

test('version compare handles ranges and prefixes', () => {
  assert.equal(scan._lt('4.17.19', '4.17.21'), true);
  assert.equal(scan._lt('4.17.21', '4.17.21'), false);
  assert.equal(scan._lt('2.0.0', '1.33'), false);
  assert.equal(scan._lt('1.2', '1.2.1'), true);
});
