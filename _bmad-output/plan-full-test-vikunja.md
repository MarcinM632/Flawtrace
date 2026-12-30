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

Testy graniczne na 5 operacjach Vikunji po poprawce: 121 przypadków, 2 defekty, oba sprawdzone ręcznie (etykieta bez nazwy, `repeat_mode` spoza listy), 0 fałszywych.
