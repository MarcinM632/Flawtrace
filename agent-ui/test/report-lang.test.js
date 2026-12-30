// One language in what a person reads: the agents' layout words in English (public/js/00-lang.js, lib/report-lang.js),
// and the whitebox and planning reports, now written with English labels, read by the same parsers as the older Polish ones.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../lib/report-lang');
const rf = require('../lib/report-format');
const pipeline = require('../lib/pipeline');

const FIX = path.join(__dirname, 'fixtures', 'agent-reports');

test('report language: statuses, layout markers and impact fields in English, quotes untouched', () => {
  assert.equal(L.status('STATUS: SUKCES'), 'STATUS: PASSED');
  assert.equal(L.status('BŁĄD'), 'FAILED');
  assert.equal(L.status('RAPORT ODRZUCONY'), 'REPORT REJECTED');
  assert.equal(L.status('NIEWERYFIKOWALNE'), 'UNVERIFIABLE');
  assert.equal(L.status('GOTOWY DO FAZY 2 — no high risk'), 'READY FOR PHASE 2 — no high risk');
  assert.equal(L.status('TASK OK'), 'TASK OK');
  const raw = [
    'STATUS: PRZERWANO', '--- TREŚĆ ---', 'WYNIK: nothing could run', 'ZLECENIE:', '- [ZROBIONO] read', '- [POMINIĘTO] write — step 2',
    'KROKI:', '1. [BŁĄD] read 0 [c1]', 'BŁĘDY:', 'KROK: 1', 'OCZEKIWANO: 3', 'OTRZYMANO: 0', 'RODZAJ: OGRANICZENIE ŚRODOWISKA',
    'Dlaczego to groźne: Wyzwalacz: x; Wykrywalność: głośna; Dotkliwość: średnia; Pewność: potwierdzone (src: a.kt:1)',
    'Powinno być: "Blokada karty po 3 błędach" (src: PRJ-1)', '--- KONIEC TREŚCI ---',
  ].join('\n');
  const en = L.english(raw);
  for (const w of ['STATUS: ABORTED', '--- CONTENT ---', 'RESULT:', 'REQUEST:', '[DONE]', '[SKIPPED]', 'STEPS:', '[ERROR]', 'ERRORS:', 'STEP: 1', 'EXPECTED: 3', 'ACTUAL: 0', 'KIND: ENVIRONMENT LIMIT', 'Why it matters: Trigger: x; Detectability: loud; Severity: medium; Confidence: confirmed', '--- END OF CONTENT ---']) assert.ok(en.includes(w), w + '\n' + en);
  assert.ok(en.includes('Expected: "Blokada karty po 3 błędach"'), 'a quote of the source keeps its language');
  assert.equal(L.english(''), '');
  assert.equal(L.english(null), '');
});

test('whitebox: English labels parse and pass the audit like the older Polish ones', () => {
  for (const dir of ['whitebox', 'whitebox-pl']) {
    const text = fs.readFileSync(path.join(FIX, dir, 'report.txt'), 'utf8');
    const v = rf.parseAnalysis(text, 'RAPORT OK');
    assert.ok(v.cases.length > 0, dir);
    for (const c of v.cases) { assert.ok(c.actual && c.expected && c.impact && c.proof, dir + ' ' + c.title); assert.ok(c.steps.length, dir); }
    assert.ok(v.integration && v.outside && v.clean, dir);
    const issues = rf.auditWhitebox(text, path.join(FIX, dir)).map((i) => i.code);
    for (const code of ['whitebox-no-proof', 'whitebox-no-impact', 'whitebox-missing-lines', 'whitebox-no-findings']) assert.ok(!issues.includes(code), dir + ': ' + code);
  }
  const none = rf.parseAnalysis('PRJ-1\nNo critical cases: the change only renames a helper.\nIntegrations: none external\n', 'RAPORT OK');
  assert.match(none.none, /No critical cases/);
  const bad = rf.auditWhitebox('PRJ-1\n1. Wrong limit\nActual: 4\nWhy it matters: Trigger: x; Severity: huge\nIntegrations: a long enough line about contacts\n', '');
  assert.ok(bad.some((i) => i.code === 'whitebox-no-proof' && /"Evidence:"/.test(i.text)));
  assert.ok(bad.some((i) => i.code === 'whitebox-no-impact' && /"Why it matters:"/.test(i.text)));
  assert.ok(bad.some((i) => i.code === 'whitebox-missing-lines' && i.items.includes('Outside the change')));
});

test('planning: the English verdict maps to the shared scale like the Polish one', () => {
  assert.equal(pipeline.staticVerdict('STATUS: READY FOR PHASE 2 — no high risk'), 'TASK OK');
  assert.equal(pipeline.staticVerdict('STATUS: GOTOWY DO FAZY 2'), 'TASK OK');
  assert.equal(pipeline.staticVerdict('STATUS: NEEDS REWORK — P1'), 'NEEDS REWORK');
  assert.equal(pipeline.staticVerdict('STATUS: WYMAGA POPRAWY — P1'), 'NEEDS REWORK');
});

test('every agent is told to answer in English, also the one that writes and corrects the autotests', () => {
  const P = require('../lib/prompts'), english = /PO ANGIELSKU|po angielsku/, repo = require('../lib/autotest-repo');
  const own = Object.keys(P).filter((k) => /^OVERRIDE/.test(k) && k !== 'OVERRIDE'); // OVERRIDE is the code review: its CLAUDE.md says it
  assert.ok(own.length >= 9);
  for (const k of own) assert.match(P[k], english, k);
  for (const d of ['claudeAgent', 'claudeAgentB', 'claudeAgentMcp']) assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'agents', d, 'CLAUDE.md'), 'utf8'), /English|angielsku/, d);
  const fix = repo.fixPrompt({ output: 'FAILED tests/a.py::t - assert 1 == 2', failed: 1, passed: 0 }, ['tests/a.py'], '', []);
  assert.match(fix, /ODPOWIEDŹ KOŃCOWA[^\n]*PO ANGIELSKU/); assert.doesNotMatch(fix, /po polsku/);
  for (const k of Object.keys(require('../lib/stacks').STACKS)) if (require('../lib/stacks').isProject(k)) assert.match(require('../lib/stacks').stackPrompt(k), /RAPORT\n[^\n]*PO ANGIELSKU/, k);
});

test('the words of the Autotests agent are shown in English, also in reports written before', () => {
  const old = ['STATUS: AUTOTEST GOTOWY', '**Pliki:** `tests/a.py` (utworzony)', '**Markery:** SMOKE', '**Nowe helpery:** brak', 'Testy:', 'Wzorowane na: `tests/b.py`'].join('\n');
  assert.deepEqual(L.english(old).split('\n').map((l) => l.split(':')[0].replace(/\*/g, '')), ['STATUS', 'Files', 'Markers', 'New helpers', 'Tests', 'Modelled on']);
  assert.match(L.english('ROZSTRZYGNIĘCIE: DEFEKT ŚRODOWISKA'), /^RESULT: ENVIRONMENT DEFECT$/);
  assert.equal(L.line('ROZSTRZYGNIĘCIE: DEFEKT ŚRODOWISKA --- TREŚĆ --- ### TEST: test_x[1] WERDYKT: DEFEKT ŚRODOWISKA KROKI: 1. A call 2. [BŁĄD] The server says "Nowa lista: brak" OCZEKIWANO: 412 JEST: 201 PRZYCZYNA: no check --- KONIEC TREŚCI ---'),
    'RESULT: ENVIRONMENT DEFECT --- CONTENT --- ### TEST: test_x[1] VERDICT: ENVIRONMENT DEFECT STEPS: 1. A call 2. [ERROR] The server says "Nowa lista: brak" EXPECTED: 412 ACTUAL: 201 CAUSE: no check --- END OF CONTENT ---', 'in the log a message is one line');
  assert.equal(L.line(undefined), '');
  for (const [pl, en] of [['DEFEKT ŚRODOWISKA', 'ENVIRONMENT DEFECT'], ['POPRAWIONO TEST', 'TEST CORRECTED'], ['NAPRAWIONO', 'CORRECTED'], ['NIE UDAŁO SIĘ', 'NOT CORRECTED'], ['NIE WIEM', 'NOT CLEAR']]) assert.equal(L.status(pl), en);
});
