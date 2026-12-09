# UI Tests: co aplikacja robi wokół agenta

Agent UI Tests sprawdza scenariusz w prawdziwej przeglądarce (Playwright MCP za `mcp/ui-budget-proxy.js`).
Wszystko poniżej robi aplikacja **bez modelu**: nie zużywa tokenów ani limitu kroków agenta, a ten sam wejściowy stan daje ten sam wynik.
Każdy krok ma przełącznik w zmiennej środowiskowej, domyślnie włączony.

| Krok | Kiedy | Co daje | Moduł | Wyłączenie |
|---|---|---|---|---|
| Najpierw zaakceptowany przebieg | przed agentem | Jeśli ten scenariusz (ta sama strona, ten sam cel, to samo urządzenie) ma zaakceptowany przebieg, aplikacja odtwarza jego akcje w świeżej przeglądarce i szuka dowodu każdej linii PASS. Gdy wszystko się zgadza, run kończy się jako VERIFIED w kilka sekund i agent nie startuje. Gdy coś się zmieniło, agent dostaje informację, gdzie odtworzenie się urwało i które checki straciły dowód. | `lib/ui-baseline.js` | `QA_UI_BASELINE=0` |
| Ograniczenia formularzy | przed agentem | Klasy równoważności i wartości brzegowe (EP/BVA) z formularzy, które pre-flight znalazł na mapie strony, tak jak wyrenderowała je przeglądarka. Dotyczy to też formularzy budowanych w JS (SPA), formularzy za logowaniem i pól poza `<form>`. Gdy mapy brak, źródłem jest HTML strony startowej z serwera. | `lib/ui-preflight.js` (`formsText`) | `QA_UI_FORM_HINTS=0` |
| Pre-flight | przed agentem | Logowanie bez modelu i mapa strony (w pamięci podręcznej). | `lib/ui-preflight.js` | `QA_UI_PREFLIGHT=0` |
| Izolacja danych | w promptcie | Znacznik runu (`ft…`) w każdej unikalnej wartości. Odtworzenia podmieniają go na świeży. | `lib/uitest.js` (`dataTag`) | — |
| Sygnały przeglądarki | po każdej akcji | Konsola i nieudane żądania sieciowe, dopisane do odpowiedzi akcji. Kontrola raportu pyta o te, których raport nie wyjaśnia. | `lib/ui-signals.js` | `QA_UI_SIGNALS=0` |
| Potwierdzenie FAIL | po agencie | Odtworzenie akcji bez modelu. Każda linia FAIL dostaje werdykt: odtworzona, nieodtworzona albo bez dowodu. | `lib/ui-confirm.js` | `QA_UI_CONFIRM=0` |
| Dostępność | po agencie | Odwiedzone strony (najwyżej 8) w przeglądarce tylko do odczytu. Silnikiem jest axe-core, jeśli jest zainstalowany (`npm i axe-core` albo `QA_AXE_PATH`); bez niego działają wbudowane reguły WCAG: lang, title, alt, etykiety, nazwy przycisków i linków, zdublowane id, kolejność nagłówków, kontrast 1.4.3. Wynik jest osobną sekcją i nie zmienia statusu raportu. | `lib/ui-a11y.js` | `QA_UI_A11Y=0` |
| Stabilność | po teście Playwright | Zaliczony test idzie jeszcze `--repeat-each=n`. Jeśli choć jedno powtórzenie nie przejdzie, wynik to FLAKY. | `lib/ui-run.js` | `QA_UI_REPEAT=0` (domyślnie 2, najwyżej 10) |

## Zaakceptowany przebieg jako baseline

- Akcje przebiegu VERIFIED trafiają do `data/ui-baselines/steps/<run>.json`. To sam kod akcji Playwright, bez treści stron.
- Akceptacja przebiegu („Accept and write the Playwright test”, także z Full tests) zapisuje go jako baseline scenariusza.
- Nowsza akceptacja zastępuje poprzedni baseline.
- Linii PASS bez cytatu (np. „przycisk jest wyłączony”) nie da się potwierdzić maszynowo. Wtedy agent zawsze rusza, ale dostaje podpowiedź.
- Przebieg zakończony samym odtworzeniem nie może być ponownie zaakceptowany, bo jego test już istnieje.
- Przebiegi dzielone na części (`lib/ui-split.js`) nie mają jednego zapisu akcji, więc nie tworzą baseline.

## Pomiar

Benchmark z historią: `cd agent-ui && npm run eval -- --phases design,ui --repeat 2` (`eval/README.md`).

## Skrzynka testowa na maile

Dzięki niej agent przechodzi ścieżki, w których aplikacja wysyła maila: potwierdzenie konta, reset hasła, kod jednorazowy, zaproszenie, potwierdzenie zamówienia. Konfiguracja: **Settings → Test mail** (`lib/mail-inbox.js`, trasy `/api/mail`).

**Skąd biorą się maile**
- **Wbudowany odbiornik.** Flawtrace nasłuchuje SMTP (domyślnie `127.0.0.1:2525`; `0.0.0.0`, gdy środowisko testowe jest na innej maszynie albo w Dockerze). W środowisku testowym ustaw host SMTP na ten adres, bez TLS i logowania. Odbiornik tylko przyjmuje pocztę, niczego nie przekazuje dalej. Trzyma 500 ostatnich maili, nie dłużej niż 7 dni. W wersji hostowanej go nie ma.
- **Mailpit albo MailHog zespołu.** Flawtrace czyta je przez API (adres interfejsu WWW, opcjonalnie login). Hasło jest zaszyfrowane na dysku.

**Co dostaje agent** (narzędzia poza limitem kroków):
- `mail_address`: świeży adres ze znacznikiem runu, np. `anna.ft1a2b3c@mail.flawtrace.test`;
- `mail_wait`: czeka na kolejnego maila na dany adres i zwraca temat, tekst, linki i kody;
- `mail_list`, `mail_read`: przegląd maili z tego runu.

Run widzi tylko maile, które przyszły po jego starcie. Bez podanego adresu widzi tylko maile na adresy ze swoim znacznikiem. Treść maila liczy się jako „widziana” przy sprawdzaniu cytatów w raporcie.

**Odtworzenia bez modelu** (potwierdzenie FAIL i zaakceptowany przebieg) też przechodzą przez maila. Odtworzenie czeka na nowego maila na adres ze swoim świeżym znacznikiem, a jego n-ty link i kod podstawia tam, gdzie run użył n-tego linku i kodu ze swojego maila. Bez skonfigurowanej skrzynki odtworzenie zatrzymuje się na tym kroku i podaje powód.

Wyłączenie dla przebiegów: `QA_UI_MAIL=0`. Wyłączenie samego odbiornika SMTP: `QA_MAIL_SMTP=0`.
