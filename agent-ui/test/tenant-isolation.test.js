// Izolacja klientów w systemie: dwa prawdziwe procesy workspace jako dwa różne uid; jeden nie czyta plików drugiego.
// Wymaga roota (tak działa bramka w kontenerze); poza nim test jest pomijany.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = typeof process.getuid === 'function' && process.getuid() === 0;
let data, tenants;

before(() => {
  if (!root) return;
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-iso-'));
  process.env.CLOUD_DATA = data;
  process.env.TENANT_ISOLATION = 'uid';
  delete process.env.CLOUD_MASTER_SECRET;
  for (const m of ['../cloud/config', '../cloud/tenants']) delete require.cache[require.resolve(m)];
  tenants = require('../cloud/tenants');
  tenants.init(); // sekret zapisany do pliku, jak przy pierwszym uruchomieniu
  fs.writeFileSync(path.join(data, 'gateway.db'), 'x', { mode: 0o644 }); // jak gdyby bramka zapisała z luźnymi prawami
});
after(() => { if (!root) return; tenants.stopAll(); setTimeout(() => fs.rmSync(data, { recursive: true, force: true }), 1500).unref(); });

// Uruchamia node jako dany uid (tak jak agent w procesie klienta) i zwraca kod błędu odczytu albo 'ok'.
const readAs = (uid, file) => execFileSync(process.execPath, ['-e', `try{require('fs').readFileSync(${JSON.stringify(file)});console.log('ok')}catch(e){console.log(e.code)}`], { uid, gid: uid }).toString().trim();
const listAs = (uid, dir) => execFileSync(process.execPath, ['-e', `try{require('fs').readdirSync(${JSON.stringify(dir)});console.log('ok')}catch(e){console.log(e.code)}`], { uid, gid: uid }).toString().trim();

test('two workspaces run as different users and cannot read each other\'s files', { skip: !root && 'needs root (the gateway runs as root in its container)', timeout: 120000 }, async () => {
  await tenants.ensure('orgA');
  await tenants.ensure('orgB');
  const a = tenants.tenants.get('orgA'), b = tenants.tenants.get('orgB');
  const uidA = tenants.uidFor('orgA'), uidB = tenants.uidFor('orgB');
  assert.notEqual(uidA, uidB);
  assert.ok(uidA !== 0 && uidB !== 0);
  // Procesy naprawdę działają jako te uid.
  const procUid = (pid) => Number(/^Uid:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]);
  assert.equal(procUid(a.proc.pid), uidA);
  assert.equal(procUid(b.proc.pid), uidB);
  // uid zostaje ten sam po restarcie bramki (zapisany).
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'tenant-uids.json'), 'utf8')).orgA, uidA);

  const dirA = tenants.orgDir('orgA'), dirB = tenants.orgDir('orgB');
  const st = fs.statSync(dirB);
  assert.equal(st.uid, uidB);
  assert.equal(st.mode & 0o777, 0o700);
  const secretB = path.join(dirB, 'home', 'secret.txt');
  fs.writeFileSync(secretB, 'b-only'); fs.chownSync(secretB, uidB, uidB);

  assert.equal(readAs(uidB, secretB), 'ok', 'the owner reads its own file');
  assert.equal(readAs(uidA, secretB), 'EACCES', 'another workspace cannot read it');
  assert.equal(listAs(uidA, dirB), 'EACCES');
  assert.equal(listAs(uidA, path.join(data, 'orgs')), 'EACCES', 'nor list which workspaces exist');
  // Dane bramki: baza z kontami i sekret główny są tylko dla roota.
  assert.equal(readAs(uidA, path.join(data, 'gateway.db')), 'EACCES');
  assert.equal(readAs(uidA, path.join(data, '.master-secret')), 'EACCES');
  assert.equal(readAs(uidA, path.join(data, 'tenant-uids.json')), 'EACCES');
  // Plik, który proces klienta tworzy sam (umask 077), nie jest czytelny dla innych.
  const r = await fetch(`http://127.0.0.1:${a.port}/api/gateway/busy`, { headers: { 'x-flawtrace-gateway': a.token } });
  assert.equal(r.status, 200);
  const made = fs.readdirSync(dirA).map((f) => path.join(dirA, f)).filter((f) => fs.statSync(f).isFile() && fs.statSync(f).uid === uidA);
  assert.ok(made.length > 0, 'the workspace process wrote files of its own');
  for (const f of made) assert.equal(fs.statSync(f).mode & 0o077, 0, `${path.basename(f)} is private`);
});
