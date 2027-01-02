# Pełny test Flawtrace na jednej prawdziwej aplikacji

Aplikacja: Vikunja 2.8.0 (Go, PostgreSQL, logowanie, projekty, zadania, udostępnianie, API v1 i v2), obok wersja 2.9.1 z poprawkami.
Wersja 2.8.0 ma prawdziwy błąd, który poprawiono w 2.9.1: hasło linku udostępniania dłuższe niż 72 bajty daje HTTP 500, a krótkie jest przyjmowane.
Cel: przejść wszystkie funkcje Flawtrace jak nowy użytkownik i poprawić to, co wyjdzie.

## Co wyszło i co poprawiono

| Co było źle | Teraz |
| --- | --- |
| Adres API z częścią ścieżki (`/api/v1`): po Szybkim teście agenci dostawali operacje pod złym adresem (wszystkie 404) | ścieżki liczone od adresu z Sources, to co leży poza nim jest pominięte |
| API, które tworzy przez PUT i zmienia przez POST: brak danych testowych, brak sprzątania, zła mapa aplikacji | rodzaj operacji wynika z tego, co API odpowiada i jakie ma metody obok |
| Testy wartości granicznych: jeden schemat dla żądania i odpowiedzi blokował wszystkie przypadki (360 z 360) | pola wypełniane przez aplikację nie są wysyłane; wymyślona wartość blokuje tylko siebie; hasło, którego API nie zwraca, i pole ignorowane nie są defektem |
| „Check connections" mówiło „Reachable" także przy złym tokenie i złej ścieżce | czyta listę ze specyfikacji i mówi, co jest nie tak |
| 429 od aplikacji (limit żądań) jako defekt | nie jest defektem; raport mówi, że część strony mogła się nie pokazać |
| „App A / App B / App C", przykładowe projekty PRJ/SHOP/OPS bez Jiry | nazwa produktu to klucz projektu Jiry; bez Jiry jest jeden „Product" |
| Performance proponowało najpierw `/admin/invites` | najpierw listy z największą liczbą operacji |
| Znak „?" pod złym polem (hasło w Szybkim teście) | przy słowach swojego pola |
| Ustawienia AI mówiły, że klucz API i model lokalny działają tylko dla pojedynczych kroków | uruchamiają wszystkich agentów poza Autotests |
| Rejestr błędów bez Jiry: „Sync Jira now" nic nie robiło | mówi, że Jira nie jest podłączona, i prowadzi do Sources |
| System map pokazywała „Product 2" i „Product 3", których nie ma | tylko produkty w użyciu |
| Szkic scenariusza wydajności: wymyślony kod jednorazowy przy logowaniu, usuwanie bez utworzenia | samo konto; najpierw krok, który tworzy rekord |
| Agent skończył bez raportu w umówionej formie, a przebieg był „Completed" | apka raz prosi o raport; bez niego przebieg jest nieudany, a tekst agenta zostaje |
| Na kluczu API i modelu lokalnym agent nie dostawał tury poprawki | dostaje ją jak na Claude Code, w tej samej rozmowie, z dalszą numeracją wywołań |
| Agent podał złą metodę albo ścieżkę z wartością (`POST /projects`, `/projects/3`): „Unknown endpoint" | apka mówi, jakie operacje ma ten adres, i przyjmuje ścieżkę z wartością |
| Model na własnym komputerze: odpowiedź dłuższa niż 5 minut była zrywana i zaczynana od nowa | czeka do limitu przebiegu |
| Kontekst modelu za mały: przebieg kończył się błędem albo serwer po cichu obcinał zadanie | rozmowa jest skracana, a przebieg mówi, że kontekst jest za mały |
| Repozytorium podłączone jako folder na dysku: agenci czytali pliki, ale nie widzieli zmiany z zadania („repo is not connected") | apka robi z folderu własną kopię (folderu nie zmienia) i odświeża ją przed każdym przebiegiem; mówi, gdy folder ma niezapisane pliki albo jest w tyle za serwerem |
| Zmiana z zadania była źle rozpoznawana: gałąź już scalona dawała pusty diff, `ABC-1` dostawało zmianę z `ABC-12`, klucz małymi literami w nazwie gałęzi był pomijany, przy dwóch gałęziach jedna była wybierana po cichu | szukanie w kolejności: najnowsza gałąź z kluczem, scalenie, zwykły commit; reszta jest wymieniona w `ALSO=`, a wyjątki w `NOTE=` |
| Główna gałąź o innej nazwie niż develop, main, master: przygotowanie kodu kończyło się błędem; pole „Branch" ze Sources było pomijane | najpierw gałąź z pola „Branch", potem domyślna serwera |
| „Run now" w CI/CD na folderze bez serwera szukało gałęzi „HEAD" | bierze gałąź, na której stoi folder |
| Limit logowań aplikacji (10 na minutę) wyglądał jak błąd: fałszywy defekt w raporcie, a w testach granicznych fałszywe „odrzucone, tak jak powinno" | apka czeka tyle, ile aplikacja prosi, i ponawia; bez odpowiedzi sprawdzenie zostaje otwarte; limit można też sprawdzać celowo (`return_429`) |
| Model nie umie policzyć długiego tekstu: zamiast 73 znaków wysłał ok. 170 i napisał, że 73 | agent pisze `{repeat:a:73}`, tekst robi apka i mówi, ile znaków i bajtów naprawdę wysłała; tak samo na stronie |
| Raport „hasło 73 znaki [c7]" wracał do poprawki, bo liczby 73 nie było w wywołaniu | długość wysłanego tekstu się liczy |
| Drugi agent nie dał oceny znaleziska, a raport mówił „checked ? claims" i znalezisko przechodziło jako potwierdzone | mówi, że zostało bez oceny, i takie znalezisko nie jest uznawane za pewne |
| Serwer modelu bez licznika pamięci podręcznej: przebieg strony kończył się po budżecie z niczym | na własnym serwerze powtórnie czytana część rozmowy liczy się w jednej dziesiątej; przebieg mówi, dlaczego się skończył |
| Agent strony dostawał do każdego pola kilkanaście linijek ograniczeń, także tych bez znaczenia | tylko pola z ograniczeniem, krótko |
| Mapa strony pokazywała nagłówek pod oknem („Current Tasks"), a nie otwarte okno („Share this project") | okno jest pierwsze |
| Projekt testów z odwołaniem „VIK-4772 criterion 2" dostawał uwagę „nieznane źródło" (15 na 15 sprawdzeń) i wracał do poprawki | klucz zadania z miejscem w nim jest rozpoznawany, tak samo ustalenia wcześniejszych faz („static #3") |
| Wiersze, które format raportu sam dzieli (`BC1 … \| BC2 …`, `1) … 2) …`), były zgłaszane jako za długie zdania | liczy się każda część osobno (na 15 prawdziwych raportach: 10 uwag zamiast 19) |
| Zapis akcji na stronie ucinany po 600 znakach: formularza z ok. 8 polami nie dało się powtórzyć bez modelu | zapis jest cały |
| Otwarcie aplikacji w nowej przeglądarce samo uruchamiało płatne przebiegi: każdy skończony przebieg szedł dalej, do następnej fazy | dalej idą tylko przebiegi z łańcucha, który ktoś uruchomił w Test Flow |
| Przebieg, który doszedł do limitu czasu albo kroków, tracił wszystko, co znalazł | przed limitem agent ma skończyć i napisać raport; zatrzymany Claude Code jest o niego raz proszony; wynik mówi, który limit go skrócił |
| Skan kodu: 94 „sekrety" i ponad 100 ważnych znalezisk, prawie wszystkie fałszywe (hasła w testach, przykładowy token, zdania ze słowem „from") | 60 znalezisk, w tym 20 ważnych |
| Defekt ze strony miał pewność według słów raportu, a waga na końcu tytułu („(HIGH)") była pomijana | pewność wynika z powtórki kroków i oceny drugiego agenta; waga jest czytana z obu miejsc |
| Lista przebiegów bez wyniku raportu; z przebiegu nie było przejścia do jego Full testu | jest wynik i jest link |
| Logowanie przy limicie prób (429) wyglądało jak złe hasło: mapa strony, powtórka i test czatu szły dalej bez zalogowania | apka czeka tyle, ile aplikacja prosi, i loguje się jeszcze raz; gdy to za długo, mówi dlaczego |
| Ponowne sprawdzenie defektu mogło uznać niepoprawiony błąd za poprawiony: rekord utworzony od nowa ma inny losowy kod i numer, a brak odpowiedzi, stary token, błąd 500 i strona logowania też liczyły się jako „inna odpowiedź" | kody i numery są przenoszone na nowy rekord; odpowiedź, która nic nie mówi o poprawce, daje „nierozstrzygnięte" z powodem; liczy się to, czego defekt oczekiwał |
| Rekordy utworzone przez ponowne sprawdzenie zostawały w aplikacji | są usuwane zaraz po nim |
| Powtórka kroków na stronie klikała „jedenasty wiersz", a na liście było już co innego: usunęła trzy cudze linki | przebieg zapisuje, w czyim wierszu działał; powtórka szuka tego rekordu, a żądanie usunięcia czegoś, czego sama nie utworzyła, wstrzymuje |
| Po poprawce powtórka zatrzymywała się na kroku, który potrzebuje błędnie utworzonego rekordu, i nic nie orzekała | jeśli doszła dalej niż miejsce, w którym błąd było widać, orzeka „poprawione" |
| Znacznik danych był ten sam dla wszystkich przebiegów z jednego miesiąca („ft202612"), więc drugi trafiał na dane pierwszego | każdy przebieg ma własny |
| Dokumentacja Full testu: defekt ze strony bez opisu | jest to, co pokazały jego sprawdzenia |
| Powtórka kroków gubiła przycisk w części strony, w której jest też lista (formularz „Create" nad listą linków) | rozpoznaje tę część po tym, co jest w niej stałe |
| Aplikacja z jednorazową sesją: powtórka i test dostępności startowały z sesji zużytej już przez przeglądarkę agenta i trafiały na stronę logowania | sesja jest przed nimi odświeżana |
| Poprawiony błąd zostawał „Still reproduces": jego tekst stał w polu, do którego powtórka sama go wpisała, albo na stronie sprzed usunięcia | liczy się to, co pokazuje aplikacja, i po której akcji |
| Zapisany scenariusz przechodził bez agenta, choć zapis, usuwanie albo stan przycisku był zepsuty: wystarczał tekst gdziekolwiek na którejś stronie | porównanie akcja po akcji: co było widać, co zniknęło, który przycisk był wyłączony; w razie wątpliwości rusza agent |
| Powtórka zatrzymywała się na każdym klawiszu, na pytaniu przeglądarki („Delete this task?"), na prawym przycisku myszy, przeciąganiu i zmianie rozmiaru okna | powtarza je tak jak przebieg |
| Poprawiony błąd API był „nierozstrzygnięty", gdy inne sprawdzenie tej samej operacji też dało teraz inny wynik | to nie jest przygotowanie danych: decyduje wywołanie, którego dotyczy defekt |
| Ponowne sprawdzenie nadawało różnym rekordom tę samą nową nazwę (przy 12 nazwach prawie zawsze), więc aplikacja mogła odrzucić drugi jako powtórzony | każdy rekord ma własną nazwę, w tej samej kolejności co w przebiegu |
| Cytat krótszy niż 3 znaki („OK") przesuwał pary cudzysłowów: dowód ginął, a dobry raport wracał do płatnej poprawki | krótki cytat jest czytany jako cytat, tylko niczego nie dowodzi |
| Autotesty uruchomione kilka razy pod rząd wpadały w limit logowań aplikacji (429): „5 failed", a przy pisaniu testów płatna poprawka albo fałszywy „POSSIBLE DEFECT" | testy same czekają tyle, ile aplikacja prosi; w cudzym repozytorium czeka apka i mówi, że to limit, a nie wynik testu |
| Test, którego sprzątanie pada za każdym razem, był „niestabilny" | jest błędem |
| Przebiegi API i strony z Full testu miały na listach nazwę z instrukcji dla agenta („Execute this test design on…"), a koszty wszystkich zadań wpadały do jednego worka | mają nazwę zadania, także starsze |
| Testów, które pilnują potwierdzonego błędu, nie dało się zapisać: apka zapisywała tylko te, które przechodzą | zapis jako testy znanego błędu: padające czekają w kwarantannie i nie psują pusha, a po poprawce apka mówi, że przechodzą i można je zwolnić |
| Wynik „POSSIBLE DEFECT" nie mówił, które testy padają, i nie sprawdzał drugi raz pozostałych | wymienia testy z parametrami; wszystkie idą jeszcze raz, a inny wynik to „FLAKY" |
| Raport z pisania autotestów był po polsku, choć w ustawieniach jest angielski | jest po angielsku; w starszych raportach słowa układu są tłumaczone na ekranie |
| Full test pokazywał przy autotestach „Started" już na zawsze, a po nieudanym pisaniu nie dało się zacząć od nowa | jest wynik (napisane, padają przez błąd, zapisane, odrzucone) i „Create again", gdy nie ma czego zapisać |
| Test, który padał, a po poprawce przechodzi, był na liście niestabilnych z radą, żeby dać go do kwarantanny | niestabilny jest dopiero test, który zmienił wynik dwa razy albo przeszedł po powtórce |
| Suite runner podawał jako powód padnięcia ostatnią linię („assert 201 == 412"), bez słów testu | jest pierwsza linia błędu, czyli to, co test o nim mówi |
| Dziennik przebiegu na ekranie mieszał polski z angielskim | jest po angielsku |
| Poziom testu (Smoke, Regression) nadany całej klasie albo całemu plikowi nie był widoczny | jest |
| Test strony, który loguje się raz dla wszystkich testów, nigdy nie mógł przejść w apce: krok logowania ginął przy uruchomieniu | krok zostaje, jest na liście jako SETUP, nie liczy się jako test, a gdy padnie, wynik mówi to wprost |
| Projekty przeglądarek różniące się tylko limitem czasu albo zrzutami ekranu biegły dwa razy | biegną raz |
| Drugi test w tym samym projekcie Playwright był nie do zapisania: każdy plik pierwszego testu był konfliktem | zapisywane są tylko pliki dodane albo zmienione; konflikt jest dopiero wtedy, gdy ktoś zmienił ten sam plik. Do repozytorium zespołu idzie cały projekt |
| Naprawiony page object z wcześniejszego testu nie trafiłby do repozytorium | trafia |
| Agent nie zapisał żadnego pliku, a przebieg był „Completed" | jest nieudany i mówi dlaczego |
| Po nieudanym pisaniu testu strony nie dało się go napisać jeszcze raz: przebieg był „już zaakceptowany" | „Write the test again" |
| Testu strony napisanego z opisu nie dało się uruchomić: przycisk był, ale apka nie znała adresu strony i nie miała gdzie o niego zapytać | jest pole na adres, a adres zostaje przy przebiegu |
| Stabilny, zaliczony test strony był pokazywany jako „Interrupted" | „PASSED, stable in 3 runs" |
| Po pushu test bez loginu wyglądał jak zepsuty test | wynik mówi, że reguła nie ma loginu do strony |
| Przyciski z pustym kwadratem zamiast ikony | są ikony; test pilnuje, żeby każda nazwa istniała |
| Naprawa testów strony i dwie inne funkcje uruchamiały `claude` z pominięciem ustawienia `QA_CLAUDE_CMD` | jest jedno miejsce |
| „Does the test catch a broken app?" nie działało dla strony, która woła swoje API pełnym adresem: wywołania omijały sprawdzenie, a powodu nie było widać | adres jest zamieniany w obie strony, API na innym adresie też; widać wyjście testu |
| To samo sprawdzenie psuło pola, które nie mają nic wspólnego ze scenariuszem (link do schematu, zalogowany użytkownik, numer strony), więc każdy test wychodził „Weak" | psuje to, co scenariusz zapisuje: zapis, usunięcie, listę i wartości, które strona wysłała; ocenę daje to, co każdy test tego scenariusza musi zauważyć |
| Test zatrzymany w trakcie sprawdzenia zostawiał w aplikacji swoje rekordy, a one mogły zepsuć następne przebiegi | są usuwane tak, jak usuwa je sam test; na końcu test idzie jeszcze raz bez zepsucia, a gdy pada, nie ma oceny |
| Pola takie jak „paid", „valid" i „format" nigdy nie były psute: apka brała je za identyfikator albo datę | są |
| GraphQL: wszystkie operacje były jednym endpointem | każda jest osobno |
| Testy pobrane z Szybkiego testu zalogowanej aplikacji nie logowały się: 19 z 25 przechodziło, choć widziało tylko ekran logowania, a 6 nie mogło przejść nigdy | logują się raz na proces na konto z `E2E_USERNAME` i `E2E_PASSWORD` i sprawdzają, że widzą stronę, a nie formularz logowania |
| Testy formularzy z tego samego pliku padały na poprawnej aplikacji, która odpowiada na formularz stroną zamiast danymi, i mogły nie zauważyć błędu, gdy odpowiedź przychodziła później | oceniają tak samo jak apka; test uruchamia wyeksportowany plik naprawdę i porównuje go z wynikiem skanu |
| Drugi Szybki test tego samego środowiska wysyłał te same nazwy i adresy e-mail, więc „zajęte" wychodziło jako błąd aplikacji | nazwy i adresy są nowe w każdym teście |
| Pobrane testy stron zadań padały na zdrowej aplikacji: nagłówek ma tam opis dla czytników ekranu („Title"), a test szukał widocznego tekstu pod tym opisem | test sprawdza nagłówek po tekście, który widać |
| Aplikacja, która ogranicza, jak często można wysłać formularz (429), dostawała albo „wartość odrzucona", albo „zablokowany" | test czeka tyle, o ile prosi aplikacja, i wysyła jeszcze raz; gdy to nie pomaga, mówi to wprost, a pobrany test jest pominięty z powodem |
| Rejestracja w Vikunji była „zablokowana": konto powstawało, ale strona od razu próbowała się zalogować, a adres nie był jeszcze potwierdzony | liczy się odpowiedź na sam formularz, a nie to, co strona robi po zapisie |
| Formularze wysyłane zwykłym przyciskiem (bez `type="submit"`) były nie do wysłania, a pole o nazwie „id" psuło nazwę całego formularza | działają |
| Fałszywy defekt „strona nie pokazuje błędu przy złym adresie e-mail": tester klikał szybciej, niż strona sprawdza pole, a komunikat pokazany jeszcze przed kliknięciem się nie liczył | chwila przerwy przed wysłaniem, a każdy komunikat, którego nie było przed wypełnieniem, się liczy |
| Uwaga „części tych stron może brakować", gdy aplikacja odrzuciła tylko połączenie odświeżające stronę na żywo | strony przyszły w całości, więc uwagi nie ma |
| Kreator „Add a repository" po zapisaniu zostawał przewinięty na dół, poniżej instrukcji podłączenia | każdy krok zaczyna się od góry |
| Lista przebiegów w API mówiła przy nieudanym `error: null`, a przy gotowym `report: null` | przy nieudanym jest powód; raportu lista nie podaje i mówi, gdzie go wziąć |
| Przyciski przebiegu ściskały jego nagłówek do wąskiej kolumny | schodzą pod tytuł, gdy brakuje miejsca |
| „Download .md" po Full teście było wyłączone, dopóki nie obejrzało się podglądu | działa od razu |
| Zabita w złej chwili aplikacja gubiła ślad rekordu, który właśnie tworzyła (1 z 31 w teście wytrzymałości); tak samo, gdy odpowiedź nie przyszła na czas | każdy zapis jest odnotowany, zanim pójdzie; taki rekord jest na liście w Test data z wysłanymi danymi |
| Przebieg przerwany zamknięciem aplikacji nie pokazywał rekordów, które utworzył | pojawiają się na liście po uruchomieniu |
| Kody rabatowe w sklepie demo, na którym mierzymy też trafność agentów, wygasły 31.12.2026: od nowego roku demo i pomiar byłyby bez wartości | ważne do 2030; test ostrzega 90 dni przed końcem |
| Retest i przygotowanie danych przerwane zamknięciem aplikacji (lub bez odpowiedzi) gubiły rekord, który właśnie powstawał | rekord jest na liście Test data, jak przy przebiegach agentów |
| Wolny model, którego jedna odpowiedź trwa ok. 13% limitu czasu, mógł nie zdążyć z raportem końcowym | o raport prosimy o jedną odpowiedź wcześniej |
| Poproszony na końcu limitu o sam raport, mały model testował dalej i dostawał drugi pełny limit czasu; a gdy na limicie wywołał narzędzie bez słowa, cały przebieg przepadał | na raport są najwyżej 3 odpowiedzi i krótki czas; przebieg jest proszony o raport w obu przypadkach |
| Powiadomienie o limicie było dopisane do wyniku narzędzia, a reguła bezpieczeństwa każe modelowi nie słuchać niczego, co tam stoi: mały model pisał raport w 5 z 10 prób | powiadomienie jest osobną wiadomością i podaje pierwszą linię raportu: 18 z 20 prób; kolejność wiadomości przyjmują też szablony modeli Mistral |
| Limit czasu ucinał końcową odpowiedź w trakcie pisania i raport powstawał (i kosztował) drugi raz; poprawka raportu po limicie dostawała znów pełny czas | odpowiedź w trakcie pisania wolno dokończyć (do 1/4 limitu więcej), a poprawka po limicie ma najwyżej 3 odpowiedzi; całość trwa najwyżej mniej więcej półtora limitu |
| Podłączenie do okna ręcznego logowania czasem się nie udawało (1 na 36 prób pod obciążeniem): rozszerzenia wbudowane w Chrome startowały w tej samej chwili | okno startuje bez nich, jak okna Playwrighta: 0 na 42 |

Mały model lokalny (Qwen3.5 4B, bez karty graficznej i bez klucza) po tych poprawkach: od zgłoszenia do raportu w 28 minut przy limicie 20, w raporcie oba prawdziwe błędy. Kontrola raportu wytknęła mu, że hasło „73 znaki" miało ich naprawdę 77.

Pobrane testy na Vikunji po poprawkach: 12 z 12 testów stron po zalogowaniu i 8 z 8 testów rejestracji przechodzi.

Testy graniczne na 5 operacjach Vikunji po poprawce: 121 przypadków, 2 defekty, oba sprawdzone ręcznie (etykieta bez nazwy, `repeat_mode` spoza listy), 0 fałszywych.
