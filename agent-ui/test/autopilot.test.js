// Working without a person (lib/autopilot.js): what the app settles alone, what it calls "not tested", how far it is trusted.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AP = require('../lib/autopilot');
const pl = require('../lib/pipeline');
const rf = require('../lib/report-format');
const { fresh } = require('../lib/retest-data');

const API = '**WYNIK:** one failed\n**ZLECENIE:**\n- [ZROBIONO] the limit\n**KROKI:**\n1. Order at the limit [c1]\n**BŁĘDY:**\n### High: an order above the limit is accepted\nKROK: 1\nENDPOINT: `addOrder`\nOCZEKIWANO: 409 above the limit\nOTRZYMANO: 201 [c1]\nRODZAJ: PRODUKT\n**STAN KOŃCOWY:** nothing left';
const API_OK = '**WYNIK:** all passed\n**ZLECENIE:**\n- [ZROBIONO] the limit\n**KROKI:**\n1. Order at the limit [c1]\n**BŁĘDY:**\nbrak\n**STAN KOŃCOWY:** nothing left';
const UI = '## Steps\n[s1] PASS — open the page\n## Checks\n[a1] FAIL — the page shows "Order saved" (after s1)\n## Findings\n1. The page says saved although the server refused (a1)';
const UI_OK = '## Steps\n[s1] PASS — open\n## Checks\n[a1] PASS — the title is visible (after s1)\n## Findings\nNone';
const CALLS = { c1: { ref: 'c1', endpoint: 'addOrder', args: {}, response: { status: 201, body: { id: 1 } } } };

function rig({ mode = 'on', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-ap-')), runs = new Map(), repeat = async () => ({ result: 'reproduces', why: '' }), at = { t: Date.now() }, ...over } = {}) {
  const started = [], said = [], confirmed = [], overruled = [], tidied = [];
  let n = runs.size;
  const P = pl.create({
    dir, runs, AGENTS: Object.fromEntries(['static', 'design', 'core', 'execution', 'uitest'].map((k) => [k, { key: k }])), agentAvailable: () => true,
    startRun: (agent, ticket, notes, extra) => { const id = 'r' + (++n); started.push({ id, agent, extra }); runs.set(id, { meta: { id, agent, ticket, status: 'running', costUsd: 0 }, events: [] }); return runs.get(id).meta; },
    parseAnalysis: rf.parseAnalysis, parseDesign: rf.parseDesign, parseReport: rf.parseReport, callsOf: () => CALLS,
    autopilot: () => ({ mode, fileTo: '' }), repeat, now: () => at.t, retryMs: [1000, 2000], onStatus: (c) => { said.push(c.status); },
    onConfirmed: (c) => confirmed.push(...c.confirm.items.filter((i) => i.decision === 'defect').map((i) => i.id)), onOverruled: (c, i) => overruled.push(i.id), tidy: (c) => { tidied.push(c.id); }, ...over,
  });
  const finish = (agent, report, extra = {}) => { const s = started.filter((x) => x.agent === agent).pop(); Object.assign(runs.get(s.id).meta, { status: 'done', report, reportStatus: 'x', audit: { verifier: { ran: true, problems: 0 } }, finishedAt: Date.now() }, extra); };
  const settle = async () => { for (let i = 0; i < 6; i++) { P.tick(); await new Promise((r) => setImmediate(r)); } };
  return { P, started, finish, settle, said, confirmed, overruled, tidied, dir, runs, at };
}
const TRACKS = { static: false, whitebox: false, design: false, api: true, ui: true };
const seen = { confirm: { fails: [{ ref: 'a1', result: 'reproduced', evidence: ['Order saved'] }] }, verify: { doubted: 0, duplicates: 0, verdicts: [] } };

test('a result is confirmed only when it was repeated, has evidence, is called a defect and was reviewed without a doubt', () => {
  const item = { id: 'api:1', layer: 'api', confidence: 'likely', evidence: [{ ref: 'c1' }] }, meta = { audit: { verifier: { ran: true, problems: 0 } } }, repeat = { result: 'reproduces' };
  assert.equal(AP.judge(item, { meta, repeat }).auto, 'confirmed');
  for (const [i, c] of [[{ ...item, evidence: [] }, { meta, repeat }], [{ ...item, noEvidence: true }, { meta, repeat }], [{ ...item, confidence: 'check' }, { meta, repeat }], [item, { meta }], [item, { meta, repeat: { result: 'not reproduced' } }],
    [item, { meta, repeat: { result: 'inconclusive', why: 'x' } }], [item, { meta: {}, repeat }], [item, { meta: { audit: { verifier: { ran: false } } }, repeat }], [item, { meta: { audit: { verifier: { ran: true, problems: 1 } } }, repeat }]]) assert.equal(AP.judge(i, c).auto, 'doubtful');
  const ui = { id: 'ui:a1', layer: 'ui', members: [{ ref: 'a1' }], text: 'x' };
  assert.equal(AP.judge(ui, { meta: seen }).auto, 'confirmed');
  for (const [i, m] of [[ui, {}], [ui, { ...seen, verify: null }], [{ ...ui, text: 'x\nVerifier: not in the scenario' }, seen], [{ ...ui, members: [] }, seen], [ui, { ...seen, confirm: { fails: [{ ref: 'a1', result: 'not reproduced' }] } }], [ui, { ...seen, confirm: { fails: [{ ref: 'a1', result: 'no evidence' }] } }]]) assert.equal(AP.judge(i, { meta: m }).auto, 'doubtful');
  const open = (refs) => AP.judge(ui, { meta: { ...seen, verify: { ...seen.verify, verdicts: [{ n: 1, verdict: 'DEFECT', open: true, refs }] } } });
  assert.deepEqual([open(['a1']).auto, open(['a2']).auto], ['doubtful', 'confirmed'], 'a review that says nothing about this finding is no agreement'); assert.match(open(['a1']).because, /gave no verdict/);
  assert.equal(AP.judge({ id: 'step:1', layer: 'step' }).auto, 'doubtful');
});

test('trust: only what a person looked at counts, and 149 without a mistake prove two percent', () => {
  assert.equal(AP.rate(0, 148).proven, false); assert.equal(AP.rate(0, 149).proven, true); assert.equal(AP.rate(1, 149).proven, false); assert.equal(AP.missing(1, 149), 87);
  const c = (items) => ({ confirm: { items } });
  const t = AP.trust([c([{ auto: 'confirmed', decision: 'defect', judged: true }, { auto: 'confirmed', decision: 'defect' }, { auto: 'confirmed', decision: 'not-defect', judged: true }, { auto: 'doubtful', decision: 'defect', judged: true }]), { sample: true, ...c([{ auto: 'confirmed', judged: true, decision: 'not-defect' }]) }]);
  assert.deepEqual([t.judged, t.wrong, t.results, t.confirmed, t.alone], [2, 1, 4, 3, 0.75]);
});

test('without a person: sure results are settled, the test ends and cleans up; a doubtful one waits, the sure one does not', async () => {
  let t = rig(); let v = t.P.createCase('SHOP-1', '', { stages: TRACKS, url: 'https://a.example/x' });
  t.finish('execution', API); t.finish('uitest', UI, seen); await t.settle();
  v = t.P.view(t.P.get(v.id));
  assert.equal(v.status, 'done'); assert.equal(v.outcome, 'defects'); assert.deepEqual(v.confirm.items.map((i) => [i.decision, i.auto]), [['defect', 'confirmed'], ['defect', 'confirmed']]);
  assert.deepEqual([...new Set(t.confirmed)].sort(), ['api:1', 'ui:a1']); assert.deepEqual(t.tidied, [v.id]); assert.ok(!t.said.includes('waiting'));
  assert.match(t.P.docsDraft(v.id).markdown, /Results confirmed without a person/);
  // taken back by a person
  v = t.P.act(v.id, 'judge', { item: 'api:1', decision: 'not-defect' }); assert.deepEqual(t.overruled, ['api:1']); assert.equal(AP.trust(t.P.cases.values()).wrong, 1);

  t = rig({ repeat: async () => ({ result: 'not reproduced', why: '' }) }); v = t.P.createCase('SHOP-1', '', { stages: TRACKS, url: 'https://a.example/x' });
  t.finish('execution', API); t.finish('uitest', UI, seen); await t.settle();
  v = t.P.view(t.P.get(v.id)); assert.equal(v.status, 'waiting'); assert.deepEqual(v.confirm.items.map((i) => [i.id, i.decision]).sort(), [['api:1', ''], ['ui:a1', 'defect']]); assert.deepEqual(t.confirmed, ['ui:a1']);
  assert.match(v.confirm.items.find((i) => i.id === 'api:1').because, /did not happen again/);
  v = t.P.act(v.id, 'confirm', { decisions: { 'api:1': 'not-defect' } }); assert.equal(v.status, 'done'); assert.deepEqual(v.confirm.items.map((i) => [i.id, i.decision, !!i.judged]).sort(), [['api:1', 'not-defect', true], ['ui:a1', 'defect', false]]); assert.deepEqual(t.overruled, []);
});

test('compare: the person decides on everything, and the app keeps what it would have said', async () => {
  const t = rig({ mode: 'compare' }); let v = t.P.createCase('SHOP-1', '', { stages: TRACKS, url: 'https://a.example/x' });
  t.finish('execution', API); t.finish('uitest', UI, seen); await t.settle();
  v = t.P.view(t.P.get(v.id)); assert.equal(v.status, 'waiting'); assert.ok(v.confirm.items.every((i) => i.decision === '' && i.auto === 'confirmed')); assert.deepEqual(t.confirmed, []);
  t.P.act(v.id, 'confirm', { decisions: { 'ui:a1': 'not-defect' } }); const r = AP.trust(t.P.cases.values()); assert.deepEqual([r.judged, r.wrong], [2, 1]);
  const off = rig({ mode: 'off' }); const o = off.P.createCase('SHOP-1', '', { stages: TRACKS, url: 'https://a.example/x' }); off.finish('execution', API); off.finish('uitest', UI, seen); await off.settle();
  assert.ok(off.P.get(o.id).confirm.items.every((i) => !('auto' in i)), 'switched off: as before');
  assert.deepEqual(off.P.get(o.id).confirm.items.filter((i) => i.layer === 'ui').map((i) => [i.confidence, i.why]), [['confirmed', 'The app repeated the steps and the page showed the same.']], 'the person sees that the page finding was repeated');
});

test('what was not tested is said, and such a test is never "passed"', async () => {
  const run = async (apiReport, uiReport, extra = {}, over = {}) => { const t = rig(over); const v = t.P.createCase('SHOP-1', '', { stages: TRACKS, url: 'https://a.example/x' }); t.finish('execution', apiReport); t.finish('uitest', uiReport, extra); await t.settle(); return t.P.view(t.P.get(v.id)); };
  assert.equal((await run(API_OK, UI_OK)).outcome, 'passed');
  let v = await run(API_OK.replace('[ZROBIONO] the limit', '[ZROBIONO] the limit\n- [POMINIĘTO] the limit per day'), UI_OK); assert.equal(v.outcome, 'incomplete'); assert.match(v.gaps[0].why, /left out: the limit per day/);
  v = await run(API_OK, UI_OK + '\n## Not checked\n- [skipped] the e-mail after the order', { partial: 'The report lists 1 planned check that was not performed.' }); assert.deepEqual(v.gaps.map((g) => g.what), ['UI']); assert.equal(v.status, 'done');
  v = await run(API_OK, UI_OK, {}, { callsOf: () => ({}) }); assert.match(v.gaps[0].why, /made no call/); assert.equal(v.outcome, 'incomplete');
  v = await run(API_OK, UI_OK, { endedEarly: 'the time limit of 20 min (QA_RUN_LIMIT_MIN)' }); assert.match(v.gaps[0].why, /ended early, near a limit: the time limit of 20 min/); assert.equal(v.outcome, 'incomplete');
  // what one track cannot do is the other one's work, unless neither can
  const api = API_OK.replace('- [ZROBIONO] the limit', '- [ZROBIONO] the limit\n- [NIE DA SIĘ PRZEZ MCP] the invoice e-mail arrives after midnight');
  assert.deepEqual((await run(api, UI_OK)).gaps, []);
  v = await run(api, UI_OK + '\n## Not checked\n- [UI cannot] the invoice e-mail arrives after midnight'); assert.equal(v.gaps[0].what, 'API and UI');
  // no page address: the UI was asked for and never ran
  const t = rig(); const c = t.P.createCase('SHOP-1', '', { stages: TRACKS }); t.finish('execution', API_OK); await t.settle(); assert.match(t.P.view(t.P.get(c.id)).gaps[0].why, /no page address/);
  // only a review: nothing was executed, and it says so
  const r = rig(); const s = r.P.createCase('SHOP-1', '', { stages: { static: false, whitebox: false, design: true, api: false, ui: false } }); r.finish('design', '## 1. x\n- y'); await r.settle(); assert.equal(r.P.view(r.P.get(s.id)).outcome, 'reviewed');
});

test('a lost run is repeated once; a pause is tried again later each time and then waits for a person', async () => {
  const t = rig(); const v = t.P.createCase('SHOP-1', '', { stages: TRACKS, url: 'https://a.example/x' });
  t.finish('uitest', UI_OK); Object.assign(t.runs.get(t.started.find((s) => s.agent === 'execution').id).meta, { status: 'failed', error: 'overloaded' }); await t.settle();
  assert.equal(t.started.filter((s) => s.agent === 'execution').length, 2); t.finish('execution', API_OK); await t.settle(); assert.equal(t.P.view(t.P.get(v.id)).outcome, 'passed');

  const p = rig({ envCheck: async () => ({ status: 'failed', reason: 'down' }) }); const c = p.P.createCase('SHOP-1', '', { stages: TRACKS, url: 'https://a.example/x' }); await p.settle();
  const at = () => p.P.get(c.id); assert.equal(at().status, 'paused'); assert.equal(at().pause.retry, '1 of 2');
  p.at.t += 500; await p.settle(); assert.equal(at().pause.retry, '1 of 2', 'not before its time');
  p.at.t += 600; await p.settle(); assert.equal(at().pause.retry, '2 of 2'); p.at.t += 2100; await p.settle(); assert.equal(at().status, 'paused'); assert.equal(at().pause.retryAt, undefined, 'now it needs a person');
});

test('the app stops in the middle of repeating the calls: after the restart it repeats them again and ends once', async () => {
  let hang = true; const first = rig({ repeat: () => (hang ? new Promise(() => {}) : null) });
  const v = first.P.createCase('SHOP-1', '', { stages: TRACKS, url: 'https://a.example/x' }); first.finish('execution', API); first.finish('uitest', UI, seen); await first.settle(); assert.equal(first.P.get(v.id).status, 'running'); hang = false;
  const next = rig({ dir: first.dir, runs: first.runs }); next.P.load(); await next.settle();
  assert.equal(next.P.get(v.id).status, 'done'); assert.equal(next.confirmed.filter((x) => x === 'api:1').length, 1);
});

test('names of created records are new when calls are repeated: same length and kind, the same everywhere, prefixes kept', () => {
  const s = [{ body: { email: 'autotest-x-api01@shop.test', q: 'autotest-x-a' } }, { body: { email: 'Autotest-X-API01@shop.test', n: 5, other: 'anna@shop.test' } }], f = fresh(s, 'salt');
  assert.notEqual(f[0].body.email, s[0].body.email); assert.equal(f[0].body.email.length, s[0].body.email.length); assert.match(f[0].body.email, /^autotest-[a-z]-[a-z]{3}\d\d@shop\.test$/);
  assert.equal(f[1].body.email.toLowerCase(), f[0].body.email.toLowerCase()); assert.match(f[1].body.email, /^Autotest-[A-Z]-[A-Z]{3}/); assert.ok(f[0].body.email.startsWith(f[0].body.q)); assert.equal(f[1].body.other, 'anna@shop.test'); assert.equal(f[1].body.n, 5);
  // Two records of the run never get one name: the second would be refused as "already exists", and nobody would know why.
  const names = Array.from({ length: 12 }, (_, i) => `AUTOTEST-share-api${String(i + 1).padStart(2, '0')}`);
  for (let k = 0; k < 50; k++) { const now = fresh(names, 'salt' + k); assert.equal(new Set(now).size, 12, now.join()); assert.ok(!now.some((n) => names.includes(n))); }
});
