// Agents by address: rules, matching, the allowed agents per phase, and the Full test using them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ar = require('../lib/agent-routes');
const pl = require('../lib/pipeline');

const KEYS = ['static', 'design', 'planning', 'analysis', 'implementation', 'core', 'svc', 'mcp', 'execution', 'qamcp', 'pentest', 'uitest'];
const AGENTS = Object.fromEntries(KEYS.map((k) => [k, { key: k, label: k.toUpperCase() }]));
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ar-')), 'routes.json');

test('rules: saved, matched by host and path (most specific wins), checked, kept across a restart', () => {
  const file = tmp();
  const R = ar.create({ file, AGENTS });
  const shop = R.save({ address: 'https://Shop.example.com/', agents: { whitebox: 'svc', api: 'pentest' }, name: 'Shop' });
  assert.equal(shop.address, 'shop.example.com');
  const admin = R.save({ address: 'shop.example.com/admin', agents: { ui: 'uitest', whitebox: 'mcp' } });
  assert.equal(R.resolve('https://shop.example.com/cart?x=1').id, shop.id);
  assert.equal(R.resolve('http://shop.example.com/admin/users').id, admin.id);
  assert.equal(R.resolve('https://shop.example.com/administrator').id, shop.id); // a path part, not a text prefix
  assert.equal(R.resolve('https://other.example.com/'), null);
  assert.throws(() => R.save({ address: 'shop.example.com', agents: { design: 'uitest' } }), /Test design cannot run/);
  assert.throws(() => R.save({ address: 'shop.example.com', agents: { deploy: 'core' } }), /Unknown phase/);
  assert.throws(() => R.save({ address: 'ftp://x', agents: { api: 'qamcp' } }), /http or https/);
  assert.throws(() => R.save({ address: 'x.example.com', agents: {} }), /at least one phase/);
  const again = R.save({ address: 'shop.example.com', agents: { api: 'qamcp' } }); // same address: replaced, not doubled
  assert.equal(again.id, shop.id); assert.deepEqual(again.agents, { api: 'qamcp' });
  assert.throws(() => R.save({ id: admin.id, address: 'shop.example.com', agents: { api: 'qamcp' } }), /already has its agents/);
  const R2 = ar.create({ file, AGENTS });
  assert.equal(R2.list().length, 2);
  R2.remove(admin.id); assert.equal(R2.list().length, 1);
  assert.throws(() => R2.remove(admin.id), /No such rule/);
});

test('a Full test runs each phase with the agent chosen for it or saved for its address', () => {
  const routes = ar.create({ file: tmp(), AGENTS });
  routes.save({ address: 'shop.example.com', agents: { static: 'planning', design: 'implementation', api: 'pentest' } });
  const started = []; const runs = new Map(); let n = 0;
  const P = pl.create({
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'qa-pl-')), runs, AGENTS, agentAvailable: () => true, routes,
    startRun: (agent, ticket, notes, extra) => { const id = 'r' + (++n); started.push(agent); runs.set(id, { meta: { id, agent, ticket, status: 'running', report: null, costUsd: 0, url: (extra || {}).url }, events: [] }); return runs.get(id).meta; },
    parseAnalysis: () => ({ cases: [] }), parseDesign: () => ({}), parseReport: () => ({}), uiTest: {},
  });
  const a = P.createCase('SHOP-1 Cart', '', { stages: { static: true, design: true, api: true, ui: false, whitebox: false }, url: 'https://shop.example.com/cart' });
  assert.deepEqual(a.options.agents, { static: 'planning', design: 'implementation', api: 'pentest' });
  assert.equal(a.options.route, 'shop.example.com');
  assert.equal(started[0], 'planning'); // the static phase started with the agent saved for the address
  const b = P.createCase('SHOP-2 Pay', '', { stages: { static: true }, url: 'https://shop.example.com/', agents: { static: 'core' } });
  assert.deepEqual(b.options.agents, { static: 'core' }); assert.equal(b.options.route, undefined);
  assert.equal(started[1], 'core');
  assert.throws(() => P.createCase('SHOP-3 X', '', { stages: { static: true }, agents: { static: 'uitest' } }), /cannot run/);
  const c = P.createCase('OPS-1 Y', '', { stages: { static: true } });
  assert.equal(c.options.agents, undefined); assert.equal(started[2], 'static');
  P.stop && P.stop();
});

test('a stored rule with an agent no longer allowed for a phase still resolves, without that phase', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-ar-')), 'agent-routes.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 'a1', host: 'shop.example.com', path: '', name: '', agents: { design: 'analysis', api: 'pentest' } }]));
  const r = require('../lib/agent-routes').create({ file, AGENTS: Object.fromEntries(['design', 'analysis', 'pentest', 'execution'].map((k) => [k, { label: k }])) });
  assert.deepEqual(r.resolve('https://shop.example.com/x').agents, { api: 'pentest' });
});
