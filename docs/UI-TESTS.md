# UI Tests: co aplikacja robi wokół agenta

Agent UI Tests sprawdza scenariusz w prawdziwej przeglądarce (Playwright MCP za `mcp/ui-budget-proxy.js`).
Wszystko poniżej robi aplikacja **bez modelu**: nie zużywa tokenów ani limitu kroków agenta, a ten sam wejściowy stan daje ten sam wynik.
Każdy krok ma przełącznik w zmiennej środowiskowej, domyślnie włączony.

| Krok | Kiedy | Co daje | Moduł | Wyłączenie |
|---|---|---|---|---|
| Najpierw zaakceptowany przebieg | przed agentem | Jeśli ten scenariusz (ta sama strona, ten sam cel, to samo urządzenie) ma zaakceptowany przebieg, aplikacja odtwarza jego akcje w świeżej przeglądarce i szuka dowodu każdej linii PASS. Gdy wszystko się zgadza, run kończy się jako VERIFIED w kilka sekund i agent nie startuje. Gdy coś się zmieniło, agent dostaje informację, gdzie odtworzenie się urwało i które checki straciły dowód. | `lib/ui-baseline.js` | `QA_UI_BASELINE=0` |
| Ograniczenia formularzy | przed agentem | Klasy równoważności i wartości brzegowe (EP/BVA) z formularzy, które pre-flight znalazł na mapie strony, tak jak wyrenderowała je przeglądarka. Dotyczy to też formularzy budowanych w JS (SPA), formularzy za logowaniem i pól poza `<form>`. Gdy mapy brak, źródłem jest HTML strony startowej z serwera. | `lib/ui-preflight.js` (`formsText`) | `QA_UI_FORM_HINTS=0` |
| Dostęp do strony | przed agentem | Nagłówki dostępu i sesja zalogowana ręcznie, osobno dla każdej witryny (opis niżej). Blokada dla botów na stronie startowej kończy run jako BLOCKED za 0 $, z podpowiedzią, co zrobić. | `lib/ui-access.js`, `lib/site-browser.js`, `lib/bot-wall.js` | — |
| Pre-flight | przed agentem | Logowanie bez modelu (także dwuetapowe i przez inną domenę) i mapa strony (w pamięci podręcznej). | `lib/ui-preflight.js` | `QA_UI_PREFLIGHT=0` |
| Izolacja danych | w promptcie | Znacznik runu (`ft…`) w każdej unikalnej wartości. Odtworzenia podmieniają go na świeży. | `lib/uitest.js` (`dataTag`) | — |
| Sygnały przeglądarki | po każdej akcji | Konsola i nieudane żądania sieciowe, dopisane do odpowiedzi akcji. Kontrola raportu pyta o te, których raport nie wyjaśnia. | `lib/ui-signals.js` | `QA_UI_SIGNALS=0` |
| Ochrona cudzych danych | w każdym odtworzeniu | Przebieg zapisuje, w czyim wierszu (tabeli, listy, karcie) agent działał. Odtworzenie szuka tego samego rekordu, a nie tego samego miejsca na liście. Gdy rekordu nie ma, zatrzymuje się przed kliknięciem. Żądanie, które usunęłoby rekord nieutworzony przez odtworzenie, jest wstrzymywane. | `lib/ui-row.js`, `lib/ui-own.js` | — |
| Potwierdzenie FAIL | po agencie | Odtworzenie akcji bez modelu. Każda linia FAIL dostaje werdykt: odtworzona, nieodtworzona albo bez dowodu; „not reached” znaczy, że odtworzenie zatrzymało się przed tym sprawdzeniem i nic o nim nie mówi. Części scenariusza na wspólnym koncie są odtwarzane dopiero po ostatniej z nich. | `lib/ui-confirm.js` | `QA_UI_CONFIRM=0` |
| Dostępność | po agencie | Odwiedzone strony (najwyżej 8) w przeglądarce tylko do odczytu. Silnikiem jest axe-core, jeśli jest zainstalowany (`npm i axe-core` albo `QA_AXE_PATH`); bez niego działają wbudowane reguły WCAG: lang, title, alt, etykiety, nazwy przycisków i linków, zdublowane id, kolejność nagłówków, kontrast 1.4.3. Wynik jest osobną sekcją i nie zmienia statusu raportu. | `lib/ui-a11y.js` | `QA_UI_A11Y=0` |
| Regresja wizualna | w odtworzeniu zaakceptowanego przebiegu | Zrzut ekranu w punktach kontrolnych: stan każdej strony tuż przed jej opuszczeniem oraz stan końcowy, najwyżej 10. Porównanie piksel po pikselu ze wzorcem. Model nie ogląda żadnego zrzutu. Wynik jest osobnym wierszem w widoku runu (wzorzec, teraz, różnica) z przyciskiem „Accept new look” i nie zmienia statusu. | `lib/ui-visual.js`, `lib/png.js` | `QA_UI_VISUAL=0` |
| Stabilność | po teście Playwright | Zaliczony test idzie jeszcze `--repeat-each=n`. Jeśli choć jedno powtórzenie nie przejdzie, wynik to FLAKY. | `lib/ui-run.js` | `QA_UI_REPEAT=0` (domyślnie 2, najwyżej 10) |

## Kilku użytkowników w jednym scenariuszu

Akceptacje, role, „A wysyła, B widzi”, dwie osoby edytujące ten sam rekord. W formularzu: **Sign in first** → **Add another user** (najwyżej 4 osoby).
Każda osoba ma nazwę ze scenariusza (np. `employee`, `manager`) i własny login. Osoba bez loginu to niezalogowany gość.

Przykład: „Employee wysyła wniosek o urlop. Manager go zatwierdza. Employee widzi status „approved”, a gość nie widzi żadnego wniosku”.

- **Osobna przeglądarka na osobę.** Każda ma własną sesję, więc nikt się nie wylogowuje, żeby wpuścić drugą osobę. Przeglądarka drugiej i kolejnych osób startuje dopiero, gdy są potrzebne.
- **Logowanie przed agentem.** Aplikacja loguje wszystkich bez modelu. Wyjątkiem jest scenariusz o samym logowaniu: wtedy wszyscy zaczynają wylogowani.
- **Zmiana osoby** to narzędzie `browser_switch_user`. Nie zużywa limitu akcji, który jest wspólny dla wszystkich osób. Identyfikator elementu odczytany w jednej przeglądarce jest odrzucany w drugiej, dopóki agent nie przeczyta jej strony, bo wskazywałby inny element.
- **Raport** podaje przy każdym kroku i checku, kto go wykonał lub zobaczył. Odtworzenie bez modelu wykonuje kroki jako te same osoby, a linię o danej osobie ocenia tylko po tym, co widziała ona sama.
- **Test Playwright** dostaje loginy w `E2E_USERNAME` / `E2E_PASSWORD`, `E2E_USERNAME_2` / `E2E_PASSWORD_2` i dalej, w kolejności z formularza. Aplikacja pyta o nie przy uruchomieniu testu.
- **API** (`run_ui_test`): pola `userLabel` i `users: [{ label, username, password }]`.
- Z runem zapisują się tylko nazwy osób. Hasła są w pamięci runu, a pliki sesji znikają po jego zakończeniu.
- Sesja zalogowana ręcznie (Site access) należy do pierwszej osoby. Pozostałe logują się swoim loginem.

Tak samo w **Full test** (Options → Sign in) i w regule **Checks on push** (Login):

- Agent projektujący testy dostaje nazwy osób (bez loginów) i rozpisuje sprawdzenia na role. To kilka zdań w poleceniu, bez dodatkowej tury.
- Kontrola środowiska loguje wszystkich naraz i mówi, kto nie może się zalogować, zanim zacznie się płatna faza.
- Ponowne sprawdzenie defektu loguje tylko osoby, które biorą udział w jego krokach, a cytat z błędu szuka na stronach osoby, która go widziała.
- Loginy Full testu są tylko w pamięci. Po restarcie aplikacji test zatrzymuje się i prosi o nie ponownie, zamiast sprawdzać aplikację jako gość.
- W regule po pushu hasła są zapisane i nie wracają do przeglądarki. Na dysku są zaszyfrowane, gdy ustawiono `QA_MASTER_KEY`.

## Dostęp do strony: Cloudflare, SSO, kody jednorazowe

Sekcja **Site access** w formularzu UI Tests, ustawiana osobno dla każdej witryny (domeny rejestrowanej: `www.`, `api.` i `konto.` tej samej domeny to jedna witryna). Używaj tylko na stronach własnych albo takich, które wolno Ci testować.

Aplikacja **nie udaje człowieka** i nie rozwiązuje zabezpieczeń: nie podmienia odcisku przeglądarki, nie klika Turnstile ani CAPTCHA. Są dwie drogi.

**1. Ręcznie (tylko instalacja lokalna)**
1. Zaznacz, że wolno Ci testować stronę, i kliknij **Open browser window**. Otworzy się zwykłe okno Chrome z osobnym profilem tej witryny.
2. Przejdź zabezpieczenie i zaloguj się jak zwykle: hasło, SSO, kod jednorazowy.
3. Kliknij **I am signed in**. Kolejne przebiegi startują z tej sesji, w tej samej przeglądarce, każdy w osobnym oknie sesji.

- Gdy zabezpieczenie wróci, run czeka na Ciebie do 180 s (`QA_UI_ACCESS_WAIT_S`), a potem kończy się jako BLOCKED.
- Okno zamyka się po 5 minutach bez przebiegu (`QA_UI_WINDOW_IDLE_MIN`). Zapisana sesja zostaje.
- **Forget this session** usuwa sesję razem z profilem przeglądarki.
- Okno ma port debugowania na `127.0.0.1`. Póki jest otwarte, może się z nim połączyć inny program na tym komputerze, dlatego loguj się kontem testowym.

**2. Nagłówek dostępu (lokalnie i w chmurze)**

Dla właściciela strony: do 4 nagłówków, np. token usługi Cloudflare Access (`CF-Access-Client-Id`, `CF-Access-Client-Secret`) albo własny nagłówek, który przepuszcza reguła WAF. Wartości są zaszyfrowane na dysku, gdy ustawiono `QA_MASTER_KEY`, i nie trafiają do promptu, raportu ani z powrotem do formularza. Aplikacja wysyła je tylko do tej witryny, także przy przekierowaniach, i nigdy po `http`, gdy testowana strona jest po `https`.

**Ograniczenia**
- Telefon w oknie otwartym ręcznie to rozmiar ekranu i dotyk, bez zmiany nazwy przeglądarki.
- Działanie sprawdzono na stronie testowej (`agent-ui/test/fixtures/real-site`), nie na prawdziwym Cloudflare. To, czy przepuści ono przebiegi po ręcznym przejściu, zależy od ustawień strony; pewna droga to nagłówek.

## Test Playwright: od napisania do zapisu

1. **Napisany.** Projekt trafia do poczekalni, do folderu `ts-playwright/`. Drugi test idzie do tego samego projektu i może rozszerzyć jego page objecty. Przebieg, który nie zapisał żadnego pliku, kończy się jako nieudany, cokolwiek pisze w raporcie.
2. **Run on the page.** Aplikacja uruchamia projekt na stronie. Test napisany z opisu, a nie z przebiegu strony, potrzebuje jej adresu: podaje się go tutaj. Krok, który loguje się raz dla wszystkich testów (projekt, na który czekają inne), zostaje w przebiegu i ma na liście znacznik SETUP, ale nie liczy się jako test. Gdy padnie, wynik mówi to wprost.
3. **Analyse the failures.** Agent na kopii projektu rozstrzyga, czy test jest przestarzały, czy zmieniła się aplikacja. Poprawka page objectu jest sprawdzana przebiegiem i czeka na decyzję.
4. **Check the test against a broken app.** Test, który przeszedł, idzie jeszcze raz na aplikacji z jedną rzeczą zepsutą naraz. Zasady: [AGENT-SKILLS.md](AGENT-SKILLS.md), „Mutation testing autotestów”.
5. **Save to repo.** Zapisywane są tylko pliki, które ten przebieg dodał albo zmienił. Plik, który ktoś zmienił w `autotests/` po starcie przebiegu, nie jest nadpisywany. Do repozytorium zespołu (PR) idzie cały projekt.

## Zaakceptowany przebieg jako baseline

- Akcje przebiegu VERIFIED trafiają do `data/ui-baselines/steps/<run>.json`. To sam kod akcji Playwright, bez treści stron. Obok, w `<run>.shown.json`, jest zapisane, które teksty cytowane w raporcie były widoczne i po której akcji.
- Akceptacja przebiegu („Accept and write the Playwright test”, także z Full tests) zapisuje go jako baseline scenariusza.
- Nowsza akceptacja zastępuje poprzedni baseline.
- Linii PASS bez cytatu (np. „formularz działa”) nie da się potwierdzić maszynowo. Wtedy agent zawsze rusza, ale dostaje podpowiedź. Stan przycisku albo pola wyboru da się sprawdzić, gdy linia podaje jego nazwę w cudzysłowie.
- Baseline sprzed 30.12.2026 nie ma zapisu, kiedy co było widać. Przy liniach o stanie agent rusza jeszcze raz, a kolejna akceptacja zapisuje już wszystko.
- Przebieg zakończony samym odtworzeniem nie może być zaakceptowany: test pisze się z przebiegu, który odtworzył.
- Zaakceptowany przebieg można zaakceptować jeszcze raz („Write the test again”), gdy jego testu nie ma: pisanie się nie udało, agent nie zapisał żadnego pliku albo test został odrzucony.
- Przebiegi dzielone na części (`lib/ui-split.js`) nie mają jednego zapisu akcji, więc nie tworzą baseline.

## Odtworzenie bez modelu: co jest dowodem

Dotyczy potwierdzenia FAIL, zaakceptowanego przebiegu i ponownego sprawdzenia defektu (`lib/ui-confirm.js`, `lib/ui-shown.js`).

- **Porównanie idzie akcja po akcji.** Aplikacja zachowuje strony, które widział agent, i sprawdza, co było widać po której akcji. Strony leżą w folderze roboczym przebiegu, tylko dla 5 ostatnich.
- **Tekst w polu, do którego sam został wpisany, niczego nie dowodzi.** Liczy się to, co pokazuje aplikacja: tekst na stronie albo wartość wstawiona do pola po ponownym otwarciu strony.
- **„Zniknęło” i „nadal jest” są sprawdzane po akcji, której dotyczą.** To, że rekord był na liście przed usunięciem, nie mówi nic o usuwaniu.
- **Stan kontrolki** (wyłączony, zaznaczony, rozwinięty) jest porównywany po tych samych akcjach.
- **W razie wątpliwości nie zgaduje.** Defekt zostaje „inconclusive” z powodem, a zaakceptowany scenariusz przechodzi do agenta.
- **Powtarza** kliknięcia (także prawym przyciskiem i z klawiszem), wpisywanie, klawisze, przeciąganie, zmianę rozmiaru okna i odpowiedzi na pytania przeglądarki („Delete this task?”). Pytanie, którego w przebiegu nie było, dostaje odmowę. Wgranie pliku, kod uruchomiony na stronie i nowa karta zatrzymują odtworzenie.
- **Sesja jest odświeżana przed odtworzeniem**, bo niektóre aplikacje pozwalają jej użyć tylko raz.

## Pomiar

Benchmark z historią: `cd agent-ui && npm run eval -- --phases design,ui --repeat 2` (`eval/README.md`).

## Skrzynka testowa na maile

Dzięki niej agent przechodzi ścieżki, w których aplikacja wysyła maila: potwierdzenie konta, reset hasła, kod jednorazowy, zaproszenie, potwierdzenie zamówienia. Konfiguracja: **Settings → Test mail** (`lib/mail-inbox.js`, trasy `/api/mail`).

**Skąd biorą się maile**
- **Wbudowany odbiornik.** Flawtrace nasłuchuje SMTP (domyślnie `127.0.0.1:2525`; `0.0.0.0`, gdy środowisko testowe jest na innej maszynie albo w Dockerze). W środowisku testowym ustaw host SMTP na ten adres, bez TLS i logowania. Odbiornik tylko przyjmuje pocztę, niczego nie przekazuje dalej. Trzyma 500 ostatnich maili, nie dłużej niż 7 dni. W wersji hostowanej go nie ma.
- **Mailpit albo MailHog zespołu.** Flawtrace czyta je przez API (adres interfejsu WWW, opcjonalnie login). Hasło jest zaszyfrowane na dysku, gdy ustawiono `QA_MASTER_KEY`.

**Co dostaje agent** (narzędzia poza limitem kroków):
- `mail_address`: świeży adres ze znacznikiem runu, np. `anna.ft1a2b3c@mail.flawtrace.test`;
- `mail_wait`: czeka na kolejnego maila na dany adres i zwraca temat, tekst, linki i kody;
- `mail_list`, `mail_read`: przegląd maili z tego runu.

Run widzi tylko maile, które przyszły po jego starcie. Bez podanego adresu widzi tylko maile na adresy ze swoim znacznikiem. Treść maila liczy się jako „widziana” przy sprawdzaniu cytatów w raporcie.

**Odtworzenia bez modelu** (potwierdzenie FAIL i zaakceptowany przebieg) też przechodzą przez maila. Odtworzenie czeka na nowego maila na adres ze swoim świeżym znacznikiem, a jego n-ty link i kod podstawia tam, gdzie run użył n-tego linku i kodu ze swojego maila. Bez skonfigurowanej skrzynki odtworzenie zatrzymuje się na tym kroku i podaje powód.

Wyłączenie dla przebiegów: `QA_UI_MAIL=0`. Wyłączenie samego odbiornika SMTP: `QA_MAIL_SMTP=0`.

## Regresja wizualna

- **Wzorzec** tworzy pierwsze odtworzenie po akceptacji, w którym wszystkie sprawdzenia się zgadzają. Każdy punkt kontrolny jest wtedy fotografowany dwa razy, w odstępie 0,4 s. To, co różni się między tymi zrzutami (zegar, karuzela, reklama), jest od tej pory ignorowane.
- **Maskowane automatycznie przed zrzutem:**
  - znaczniki danych runów (`ft…`, `fr…`), daty, godziny, „5 minutes ago”;
  - numery zamówień i rekordów;
  - `video`, `canvas`, `iframe`.

  Animacje i kursor są wyłączone, a zrzut czeka na załadowanie czcionek.
- **Próg:** różnica poniżej 0,1% pikseli się nie liczy (`QA_UI_VISUAL_RATIO`). Pojedynczy piksel liczy się, gdy któryś kanał koloru zmienia się o więcej niż 32.
- **Koszt:** zrzut to ok. 30–50 ms, porównanie to ok. 30 ms na punkt. Na scenariuszu z 5 stronami odtworzenie trwa ok. 0,35 s dłużej, a tworzenie wzorca jednorazowo ok. 2,5 s dłużej. Tokenów: 0.
- **Akceptacja** nowego przebiegu (nowy scenariusz) kasuje wzorzec wyglądu; następne zgodne odtworzenie zrobi nowy.
- **Na razie** porównywany jest widoczny obszar okna, nie cała długość strony. Zmiana poniżej pierwszego ekranu nie zostanie wykryta.
- Obrazy różnic: `data/ui-baselines/visual/<scenariusz>/runs/<run>/`, trzymane dla 5 ostatnich runów.
