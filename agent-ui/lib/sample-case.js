// Sample results: a finished Full test of the demo shop, to look at before anything is connected and before any
// token is spent. It is written by hand from the shop's known defects (eval/expected.js, ticket BENCH-2), not
// recorded from a live run, and says so wherever it is shown. The tester can still decide on its results, but a
// sample never feeds the lessons, the defect records or the accuracy figures.
const fs = require('fs');
const path = require('path');

const ID = 'sample-demo-shop';
const NOTE = 'Sample: written from the demo shop\'s known defects, not from a live run. No AI was called.';

function ticketText() {
  try { return fs.readFileSync(path.join(__dirname, '..', 'eval', 'tickets', 'BENCH-2.md'), 'utf8'); } catch (_) { return ''; }
}

const ev = (ref, url, status, response, request = '') => ({ ref, endpoint: 'GET /api/products', status, url, request, response });

/** The results waiting for a decision: real defects of the shop, plus one item that is not a defect, as a live run would have. */
function items() {
  return [
    { id: 'api:1', layer: 'api', severity: 'major', confidence: 'confirmed', why: 'The call was repeated and returned the same status.',
      title: 'pageSize above 50 is accepted instead of 400',
      detail: 'GET /api/products?pageSize=51 | expected: 400 (at most 50) | got: 200 with 23 products',
      evidence: [ev('c4', 'http://127.0.0.1/api/products?pageSize=51', 200, '{"items":[… 23 products …],"page":1,"pageSize":51,"total":23}'),
        ev('c9', 'http://127.0.0.1/api/products?pageSize=51', 200, '{"items":[… 23 products …],"page":1,"pageSize":51,"total":23}')] },
    { id: 'api:2', layer: 'api', severity: 'major', confidence: 'likely', why: 'No matching repeat of the call in the log.',
      title: 'total is the size of the whole catalogue, not the number of matches',
      detail: 'GET /api/products?q=mug | expected: total 2 (two mugs match) | got: total 23',
      evidence: [ev('c6', 'http://127.0.0.1/api/products?q=mug', 200, '{"items":[{"name":"Ceramic mug white","price":24.9},{"name":"Travel mug","price":59}],"page":1,"pageSize":10,"total":23}')] },
    { id: 'api:3', layer: 'api', severity: 'major', confidence: 'likely', why: 'No matching repeat of the call in the log.',
      title: 'Search is case-sensitive: "MUG" finds nothing',
      detail: 'GET /api/products?q=MUG | expected: the two mugs | got: no items',
      evidence: [ev('c7', 'http://127.0.0.1/api/products?q=MUG', 200, '{"items":[],"page":1,"pageSize":10,"total":23}')] },
    { id: 'api:4', layer: 'api', severity: 'minor', confidence: 'check', why: 'The ticket says a query shorter than 2 characters is ignored, so this may be the expected behaviour.',
      title: 'A one-character query lists all products',
      detail: 'GET /api/products?q=a | expected: only names with "a" | got: all 23 products',
      evidence: [ev('c8', 'http://127.0.0.1/api/products?q=a', 200, '{"items":[… 10 of 23 …],"page":1,"pageSize":10,"total":23}')] },
    { id: 'ui:1', layer: 'ui', severity: 'minor', confidence: 'likely', why: '',
      title: 'Prices are not shown with two decimals',
      detail: 'Catalogue page | expected: "12.50 PLN" | seen: "12.5 PLN" and "59 PLN"' },
    { id: 'ui:2', layer: 'ui', severity: 'minor', confidence: 'likely', why: '',
      title: '"Next" is enabled on the last page and opens an empty page',
      detail: 'Catalogue page, page 3 of 3 | expected: "Next" disabled | seen: "Next" enabled, page 4 is empty' },
  ].map((i) => ({ ...i, decision: '' }));
}

function caseRecord(now) {
  const t = now - 6 * 60 * 1000;
  const stage = (status, note, min) => ({ status, note, runId: '', startedAt: status === 'done' ? t + min * 60000 : 0, finishedAt: status === 'done' ? t + (min + 1) * 60000 : 0, costUsd: 0 });
  return {
    id: ID, sample: true, ticket: 'BENCH-2: Product search and pagination (sample)', taskText: ticketText(),
    createdAt: t, updatedAt: now, status: 'waiting', pause: null,
    options: { whitebox: 'skip', family: 'core', api: true, ui: true, static: true, design: true, url: '', budgetUsd: 0 },
    stages: {
      static: stage('done', 'CHANGES NEEDED, 2 finding(s): the default sort contradicts itself (popularity vs. A to Z); "should feel instant" has no measurable limit', 0),
      whitebox: stage('skipped', 'switched off', 0),
      analysis: stage('skipped', 'not selected', 0),
      design: stage('done', '14 test cases: search, letter case, page size limits, total, sorting, prices, empty result, pager', 1),
      api: stage('done', '22 calls, 4 failed', 2),
      ui: stage('done', '9 steps in the browser, 2 failed', 3),
    },
    static: { verdict: 'CHANGES NEEDED', findings: 2, codeChange: false },
    ack: { static: false, budget: 0, env: false }, costUsd: 0, env: null,
    confirm: { status: 'waiting', items: items(), note: '', auto: false }, autotests: {}, docs: null,
  };
}

/** dir: the Full tests folder (the pipeline's own), so the sample loads again after a restart like any case. */
function create({ fullTests, dir }) {
  const file = path.join(dir, ID + '.json');
  const has = () => fullTests.cases.has(ID);
  function add(now = Date.now()) {
    const c = caseRecord(now);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    require('./safe-write').safeWrite(file, JSON.stringify(c));
    fullTests.cases.set(ID, c);
    return { id: ID, sample: true };
  }
  function remove() {
    fullTests.cases.delete(ID);
    try { fs.unlinkSync(file); } catch (_) { /* already gone */ }
    return { id: ID, sample: false };
  }
  return { add, remove, has, ID };
}

module.exports = { create, caseRecord, items, ID, NOTE };
