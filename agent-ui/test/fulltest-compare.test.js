// Full tests of the same ticket: each result is new, still there or rejected last time; a defect not seen again may be fixed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pl = require('../lib/pipeline');
const rf = require('../lib/report-format');
const { caseRecord } = require('../lib/sample-case');

function rig() {
  const deps = { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'qa-cmp-')), runs: new Map(), AGENTS: {}, agentAvailable: () => true, startRun: () => { throw new Error('no runs'); },
    persistRun: () => {}, parseAnalysis: rf.parseAnalysis, parseDesign: rf.parseDesign, parseReport: rf.parseReport, sources: { confluencePublishTarget: () => ({ ready: false }) } };
  return pl.create(deps);
}
function caseOf(id, at, ticket, items, decided) {
  const c = caseRecord(at); delete c.sample; c.id = id; c.createdAt = at; c.ticket = ticket;
  c.confirm.items = items.map((i, n) => ({ id: i[0] + ':' + (n + 1), layer: i[0], title: i[1], detail: i[2] || '', decision: decided ? i[3] || 'defect' : '' }));
  if (decided) { c.confirm.status = 'done'; c.status = 'done'; }
  return c;
}

test('a second run of a ticket says what is new, what is still there and what was not seen again', () => {
  const P = rig();
  P.cases.set('a', caseOf('a', 1000, 'SHOP-12 Search', [
    ['api', 'pageSize above 50 is accepted instead of 400'], ['api', 'Search is case-sensitive: MUG finds nothing'],
    ['api', 'A one-character query lists all products', '', 'not-defect'], ['ui', 'Prices are not shown with two decimals']], true));
  P.cases.set('b', caseOf('b', 2000, 'SHOP-12 Search and paging', [
    ['api', 'pageSize 51 is accepted instead of 400'], ['api', 'A one-character query lists every product'],
    ['api', 'Sorting puts eco bag after Zebra notebook'], ['ui', 'Prices are not shown with two decimals in the catalogue']]));
  const v = P.view(P.get('b'));
  assert.equal(v.compare.prevId, 'a');
  assert.deepEqual(v.compare.marks, { 'api:1': 'again', 'api:2': 'rejected', 'api:3': 'new', 'ui:4': 'again' });
  assert.deepEqual(v.compare.gone, [{ layer: 'api', title: 'Search is case-sensitive: MUG finds nothing' }]);
  assert.deepEqual(v.compare.counts, { new: 1, again: 2, rejected: 1, gone: 1 });
  assert.equal(P.view(P.get('a')).compare, null, 'the first run has nothing to compare with');
});

test('another ticket, an unconfirmed run or a layer that did not run is not compared', () => {
  const P = rig();
  P.cases.set('a', caseOf('a', 1000, 'SHOP-12', [['api', 'pageSize above 50 is accepted']], true));
  P.cases.set('x', caseOf('x', 1500, 'SHOP-13', [['api', 'pageSize above 50 is accepted']], true));
  P.cases.set('u', caseOf('u', 1600, 'SHOP-12', [['api', 'pageSize above 50 is accepted']], false));
  const c = caseOf('b', 2000, 'SHOP-12', [['api', 'pageSize above 50 is accepted']]);
  c.stages.api = { ...c.stages.api, status: 'skipped' }; P.cases.set('b', c);
  assert.equal(P.view(P.get('b')).compare, null);
  c.stages.api = { ...c.stages.api, status: 'done' };
  assert.equal(P.view(P.get('b')).compare.prevId, 'a', 'the unconfirmed run u and the other ticket x are skipped');
  assert.equal(pl.ticketKey('  SHOP-12: Search'), 'SHOP-12');
  assert.equal(pl.ticketKey('Check   the Cart'), 'check the cart');
});
