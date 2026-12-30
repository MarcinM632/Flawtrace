/* Report language: the agents' layout markers and statuses shown in English.
   The agents write a fixed layout that the application parses (lib/report-format.js). Some markers and statuses of
   that layout are Polish words (STATUS: SUKCES, WYNIK:, KROKI:, RODZAJ: PRODUKT ...). They stay as they are in the
   stored report, because the parsers read them, and are turned into English wherever a person reads the report:
   the run views, the Markdown shared to a PR, Jira or Slack, and the Full test documentation.
   One file for both sides: the page loads it as a classic script (window.ReportLang), lib/report-lang.js requires it. */
(function (root) {
  /** Statuses and verdicts, longest first so that "RAPORT ODRZUCONY" wins over a shorter match. */
  const STATUS = [
    ['NIE DA SIĘ PRZEZ MCP', 'NOT POSSIBLE VIA MCP'],
    ['OGRANICZENIE ŚRODOWISKA', 'ENVIRONMENT LIMIT'],
    ['KONFIGURACJA TESTU', 'TEST SETUP'],
    ['GOTOWY DO FAZY 2', 'READY FOR PHASE 2'],
    ['WYMAGA POPRAWY', 'NEEDS REWORK'],
    ['RAPORT ODRZUCONY', 'REPORT REJECTED'],
    ['PROJEKT ODRZUCONY', 'DESIGN REJECTED'],
    ['STATIC ODRZUCONY', 'STATIC REJECTED'],
    ['PLAN ODRZUCONY', 'PLAN REJECTED'],
    ['AUTOTEST GOTOWY', 'AUTOTEST READY'],
    ['DEFEKT ŚRODOWISKA', 'ENVIRONMENT DEFECT'],
    ['POPRAWIONO TEST', 'TEST CORRECTED'],
    ['NIE UDAŁO SIĘ', 'NOT CORRECTED'],
    ['NIEWERYFIKOWALNE', 'UNVERIFIABLE'],
    ['NAPRAWIONO', 'CORRECTED'],
    ['RAPORT OK', 'REPORT OK'],
    ['PROJEKT OK', 'DESIGN OK'],
    ['PRZERWANO', 'ABORTED'],
    ['POMINIĘTO', 'SKIPPED'],
    ['ZROBIONO', 'DONE'],
    ['SUKCES', 'PASSED'],
    ['NIE WIEM', 'NOT CLEAR'],
    ['PRODUKT', 'PRODUCT'],
    ['BŁĄD', 'FAILED'],
  ];
  /** Labels at the start of a line ("WYNIK: ..."), and the whitebox finding fields of reports written before they
      became English. The values inside the impact line are translated too (Dotkliwość: wysoka → Severity: high). */
  const LABELS = [
    ['Dlaczego to groźne', 'Why it matters'], ['Ścieżka do replikacji', 'Steps to reproduce'], ['Co się dzieje', 'Actual'],
    ['Powinno być', 'Expected'], ['Dowód', 'Evidence'], ['Do sprawdzenia ręcznie', 'Check by hand'],
    ['Sprawdzone i czyste', 'Checked and clean'], ['Poza zmianą', 'Outside the change'], ['Integracje', 'Integrations'],
    ['STAN KOŃCOWY', 'END STATE'], ['OCZEKIWANO', 'EXPECTED'], ['OTRZYMANO', 'ACTUAL'], ['ZLECENIE', 'REQUEST'],
    ['ROZSTRZYGNIĘCIE', 'RESULT'], ['SPRAWDZA', 'CHECKS'], ['PRZYCZYNA', 'CAUSE'], ['WERDYKT', 'VERDICT'],
    ['Wzorowane na', 'Modelled on'], ['Nowe helpery', 'New helpers'], ['Markery', 'Markers'], ['Pliki', 'Files'], ['Testy', 'Tests'],
    ['PYTANIA', 'QUESTIONS'], ['BRAMKA', 'DEFECT CHECK'], ['RODZAJ', 'KIND'], ['BŁĘDY', 'ERRORS'], ['KROKI', 'STEPS'],
    ['KROK', 'STEP'], ['WYNIK', 'RESULT'],
  ];
  const IMPACT = [
    ['Wyzwalacz', 'Trigger'], ['Skutek', 'Effect'], ['Dotyczy', 'Affects'], ['Wykrywalność', 'Detectability'],
    ['Dotkliwość', 'Severity'], ['Pewność', 'Confidence'],
  ];
  const VALUES = [
    ['krytyczna', 'critical'], ['wysoka', 'high'], ['średnia', 'medium'], ['niska', 'low'], ['cicha', 'silent'],
    ['głośna', 'loud'], ['potwierdzone', 'confirmed'], ['założenie', 'assumption'],
  ];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // \b does not see Polish letters as word characters, so word edges are written out.
  const EDGE_L = '(^|[^A-Za-zÀ-ž])', EDGE_R = '(?=$|[^A-Za-zÀ-ž])';
  const STATUS_RE = new RegExp(EDGE_L + '(' + STATUS.map((p) => esc(p[0])).join('|') + ')' + EDGE_R, 'g');
  const STATUS_MAP = Object.fromEntries(STATUS);
  const LABEL_RE = new RegExp('^(\\s*(?:[-*]\\s+)?\\**)(' + LABELS.map((p) => esc(p[0])).join('|') + ')(\\**\\s*:)', 'gm');
  const LABEL_MAP = Object.fromEntries(LABELS);
  const IMPACT_RE = new RegExp(EDGE_L + '(' + IMPACT.map((p) => esc(p[0])).join('|') + ')(\\s*:\\s*)(' + VALUES.map((p) => esc(p[0])).join('|') + ')?' + EDGE_R, 'g');
  const IMPACT_MAP = Object.fromEntries(IMPACT), VALUE_MAP = Object.fromEntries(VALUES);

  /** A status or verdict in English: "STATUS: SUKCES" → "STATUS: PASSED", "BŁĄD" → "FAILED". Other text unchanged. */
  function status(s) {
    return String(s == null ? '' : s).replace(STATUS_RE, (m, pre, w) => pre + STATUS_MAP[w]);
  }
  /** A whole report in English: line-start labels, statuses and tags, the content markers and the impact fields.
      Quotes of the sources keep their own language: only the fixed words of the layout change. */
  function english(text) {
    if (!text) return text == null ? '' : String(text);
    return status(String(text)
      .replace(/\[BŁĄD\]/g, '[ERROR]')
      .replace(/---\s*KONIEC TREŚCI\s*---/g, '--- END OF CONTENT ---')
      .replace(/---\s*TREŚĆ\s*---/g, '--- CONTENT ---')
      .replace(LABEL_RE, (m, pre, l, post) => pre + LABEL_MAP[l] + post)
      .replace(IMPACT_RE, (m, pre, k, sep, v) => pre + IMPACT_MAP[k] + sep + (v ? VALUE_MAP[v] : ''))
      .replace(/Brak krytycznych przypadków/g, 'No critical cases'));
  }
  /** A message of the activity log in English. It is shown as one line, so the labels stand in the middle of it: it is cut there first. */
  const LINE_RE = new RegExp('\\s+(?=(?:JEST|' + LABELS.map((p) => p[0]).filter((w) => w === w.toUpperCase()).map(esc).join('|') + ')\\s*:|\\*\\*(?:' + LABELS.map((p) => esc(p[0])).join('|') + ')\\s*:)', 'g');
  const line = (s) => english(String(s == null ? '' : s).replace(LINE_RE, '\n')).replace(/^JEST:/gm, 'ACTUAL:').replace(/\n/g, ' ');
  const api = { status, english, line, STATUS, LABELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ReportLang = api;
})(this);
