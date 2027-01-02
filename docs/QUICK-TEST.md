# Quick test: testowanie z samego adresu

Tester podaje tylko adres aplikacji webowej (opcjonalnie login i hasło). Nie potrzeba Jiry, Confluence, repozytorium, specyfikacji API ani konfiguracji środowiska. Zakładka **Quick test** jest pierwsza w menu i otwiera się sama, gdy nic nie jest połączone.

## Co się dzieje
1. **Eksploracja w prawdziwej przeglądarce** (`agent-ui/lib/explorer.js`, Playwright). Eksplorator:
   - odwiedza strony tego samego pochodzenia, także trasy SPA dostępne dopiero po kliknięciu;
   - zapisuje nagłówki, linki i formularze z ich kodem;
   - rejestruje wywołania API: metodę, szablon ścieżki, status i kształt JSON;
   - zbiera błędy konsoli, wyjątki, nieudane żądania, czasy ładowania i zrzuty ekranu;
   - sam znajduje formularz logowania, także schowany w menu (np. Account → Login);
   - zamyka okno powitalne leżące na stronie i wchodzi do tras z rozwijanych menu; przycisków w rodzaju „Close account” nie klika.
2. **Defekty bez źródeł** (`lib/explore-findings.js`), każdy z dowodem z przeglądarki:
   - nieobsłużone wyjątki JS;
   - 5xx z wywołań API samej aplikacji;
   - martwe linki (z linkiem i stroną);
   - brakujące skrypty, style i obrazki;
   - błędy konsoli;
   - podstawy WCAG (alt, etykieta pola, nazwa przycisku, lang);
   - wolne strony i wolne API.
3. **Wiedza dla reszty aplikacji** (`lib/explore-model.js`):
   - specyfikacja OpenAPI z obserwowanego ruchu w katalogu specyfikacji (`observed-<host>.json`);
   - baza wiedzy serwisu `web-<host>` w tym samym kształcie co z Jiry czy repo;
   - modele formularzy dla silnika technik.

   Test design, QA MCP i narzędzia źródeł działają na tym jak na wgranej specyfikacji.
4. **Testy formularzy** (`lib/form-runner.js`, tylko w trybie środowiska testowego). Elementy EP/BVA silnika technik idą z ograniczeń w kodzie formularza. Wyrocznia patrzy na to, co widzi użytkownik i co dotarło do serwera:
   - wartość niepoprawna nie może dać zapisu 2xx;
   - odmowa serwera pokazana jako „Zapisano” to defekt;
   - wartość poprawna musi przejść.

   Formularza zmieniającego hasło konta testowego nie wysyłamy, bo zablokowałby resztę testu. Pola, którego nikt teraz nie widzi (zwinięta sekcja, pole zależne od innego wyboru), nie testujemy i tak to zapisujemy.

   Najpierw idzie wysłanie kontrolne (wszystko poprawne). Gdy nie przejdzie, wynik formularza to „blocked”, a nie defekt. Nazwy i adresy e-mail są nowe przy każdym wysłaniu i w każdym teście, więc „nazwa zajęta” nie udaje defektu, także gdy test tego samego środowiska jest powtarzany.

   Aplikacja, która ogranicza liczbę wysłań (HTTP 429), dostaje przerwę, o jaką prosi, i to samo wysłanie jeszcze raz. Gdy to nie pomaga, przypadek jest bez odpowiedzi, a wynik radzi podnieść limit na środowisku testowym.
5. **Eksport testów Playwright** (`lib/quicktest-export.js`):
   - test ładowania każdej strony;
   - test każdego przypadku formularza, oceniony tak samo jak w aplikacji (także gdy formularz odpowiada przekierowaniem albo po chwili).

   Przypadki, które wykryły defekt, opisują poprawne zachowanie: padają, dopóki defekt jest, i pilnują go po poprawce. Testy formularzy wysyłają dane, więc uruchamia się je na środowisku testowym.

   Gdy test był zalogowany, wyeksportowane testy też się logują, raz na proces, na konto ze zmiennych `E2E_USERNAME` i `E2E_PASSWORD`, i sprawdzają, że widzą stronę, a nie formularz logowania:

   ```bash
   BASE_URL=https://test.twoja-aplikacja.pl E2E_USERNAME=... E2E_PASSWORD=... npx playwright test
   ```

   Nazwy konta ani hasła nie ma w pliku.

6. **Podpowiedziane testy UI** (`lib/explore-scenarios.js`, zakładka „Suggested UI tests”). Scenariusze powstają z tego, co eksplorator zobaczył, bez modelu:
   - potwierdzenie każdego poważnego defektu;
   - formularz: poprawne wysłanie oraz wartości, które pękły w teście formularza;
   - lista → szczegóły;
   - przejście po menu.

   Każdy można poprawić i jednym kliknięciem (albo „Run all”) oddać agentowi UI Tests. Agent wykonuje scenariusz z podglądem na żywo i odtworzeniem krok po kroku. Zaliczony przebieg można przyjąć jako test Playwright.

## Czego test nie sprawdził
Zakończony test z lukami ma etykietę **„done, with gaps”** i ramkę **„Not tested”** z powodem każdej luki. Lukami są:
- nieudane logowanie (widać było tylko to, co widzi anonimowy);
- strony ponad limit i strony, które się nie otworzyły;
- formularze pominięte lub zablokowane (CAPTCHA, zmiana hasła, wysłanie kontrolne nie przeszło);
- w trybie bezpiecznym wszystkie formularze.

## Jeden problem, jedna pozycja
Ten sam błąd konsoli na wielu stronach i ta sama reguła WCAG złamana przez wiele elementów to jedna pozycja z listą miejsc. Strona, która działa, choć serwer odpowiada pod jej adresem 404, to drobna uwaga `wrong-status`, a nie martwy link. Gdy sesja skończy się w trakcie, test loguje się ponownie (do 3 razy) i to zapisuje.

## Bezpieczeństwo
- **Eksploracja zawsze jest bez zapisów.** Każde POST/PUT/PATCH/DELETE zostaje przerwane w przeglądarce. Wyjątki: logowanie, odnowienie sesji lub tokenu i połączenie na żywo, bez których strona wylogowałaby test albo nie pokazała treści. Kliknięcia omijają przyciski niszczące i wylogowanie.
- **Tylko to samo pochodzenie.** Inne pochodzenia dostają wyłącznie zasoby GET. W chmurze każdy adres przechodzi przez strażnika SSRF.
- **Tryb środowiska testowego wysyła dane przez formularze** i wymaga wyraźnego potwierdzenia.
- **Hasło i sesja żyją tylko w pamięci.** Na dysk trafia wynik bez nich i bez tekstu stron.

## Zmierzone na `agent-ui/bench/web-app.js`
Aplikacja testowa to SPA z 6 problemami do znalezienia przy zwiedzaniu, 4 błędami walidacji formularza i 5 pułapkami (401 dla anonimowego, link zewnętrzny, „Delete account”, „Log out”, zapis wysyłany przez samą stronę).

| | Wynik |
|---|---|
| Problemy przy zwiedzaniu | **6/6** |
| Alarmy na pułapkach | **0** |
| Usunięcia, wylogowania, zapisy w trybie bezpiecznym | **0** |
| Błędy formularza | **4/4** |
| Fałszywe alarmy na poprawnej wersji (22 przypadki) | **0** |
| Eksport na wersji z błędami | 24/30 testów przechodzi; padają dokładnie wykryte defekty |
| Eksport na wersji poprawnej | 29/30 (zostaje tylko wyjątek JS, którego ta wersja nie naprawia) |

Pilnuje tego `agent-ui/test/explorer.test.js`.

## Na obcych aplikacjach
`npm run apps` uruchamia w Dockerze dziesięć prawdziwych aplikacji (Gitea, Juice Shop, Kanboard, Grafana, File Browser, linkding, Vikunja, FreshRSS, Uptime Kuma, Gogs) i sprawdza, czy Quick test dociera w nich co najmniej tak daleko, jak zapisano w `agent-ui/bench/apps.json` (`floor`). Listę defektów trzeba przeczytać: tych aplikacji nikt wcześniej nie opisał, więc nie ma klucza odpowiedzi. Przebieg idzie co tydzień (`.github/workflows/apps.yml`).

## Ograniczenia, uczciwie
- Benchmark wyżej jest „przyjazny”: aplikację testową napisał ten sam zespół co eksplorator. Te liczby dowodzą poprawności mechaniki, a nie skuteczności na obcej aplikacji.
- Eksplorator nie wypełnia formularzy wielokrokowych (kreatorów) ani nie przechodzi ścieżek wymagających danych biznesowych, np. „kup produkt z koszyka”. Do tego służą agenci UI Tests z opisem scenariusza.
- Testowane są pola w elemencie `<form>`. Pola wysyłane przez stronę bez niego (częste w aplikacjach SPA) agent UI Tests sprawdza ze scenariusza.
- Ograniczeń pól, których nie ma w kodzie formularza (walidacja tylko na serwerze), silnik nie zna. Specyfikacja z ruchu zna typy, nie zakresy.
- Formularza z CAPTCHA nie da się przetestować: wynik mówi to wprost. Na środowisku testowym trzeba ją wyłączyć.
- Strona, która bez przerwy odpytuje serwer w nieznany sposób, nie ma podanego czasu ładowania (znane połączenia, np. Socket.IO, są pomijane). Lepszy brak liczby niż fałszywe „wolna strona”.
- Logowanie przez zewnętrznego dostawcę tożsamości (Google, Microsoft, SSO) nie jest obsługiwane: eksplorator zostaje wtedy na tym, co widzi użytkownik anonimowy, i mówi o tym w wyniku.
