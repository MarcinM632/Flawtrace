# Test wydajności

**Advanced › Performance** odpowiada na trzy pytania o API ze Sources, bez modelu i bez kosztu:

1. Jak szybko odpowiada?
2. Do ilu użytkowników naraz mieści się w celu?
3. Czy jest wolniejsze niż ostatnio?

## Przebieg

Podajesz ścieżki do obciążenia (jedna w wierszu, z prawdziwą wartością zamiast `{id}`), największą liczbę użytkowników i cel: 95 % odpowiedzi w X ms, najwyżej Y % błędów. Test rośnie krokami, dla 50 użytkowników: 1, 5, 10, 25, 50, na każdym tyle samo czasu. Użytkownik wysyła następne żądanie, gdy przyszła odpowiedź na poprzednie. Krótka rozgrzewka nie wchodzi do wyniku.

Wynik podaje najwyższy krok, który zmieścił się w celu, a dla każdego kroku: liczbę żądań na sekundę, czas, w którym przyszło 50, 95 i 99 % odpowiedzi, oraz błędy według rodzaju. Niżej to samo dla każdej ścieżki, od najwolniejszej.

Kolejny test z tym samym adresem, ścieżkami, liczbą użytkowników i czasem jest porównywany z ostatnim zakończonym. Krok liczy się jako wolniejszy dopiero wtedy, gdy jego czas dla 95 % odpowiedzi wzrósł o ponad 20 % i o ponad 20 ms, szybszy z dwóch testów ma w nim co najmniej 40 dobrych odpowiedzi (wolniejszy 10), a różnica jest większa niż niepewność obu pomiarów. Tak samo porównywane są pojedyncze ścieżki i kroki przy największej liczbie użytkowników. Im dłuższy test, tym mniejsze spowolnienie wykryje: gdy czasy odpowiedzi bardzo się różnią, daj 30–60 s na poziom.

## Scenariusz

Pojedyncze ścieżki mówią, jak szybki jest każdy adres osobno. **Scenario** sprawdza to, co robią ludzie: logowanie, szukanie, zamówienie. Każdy użytkownik przechodzi kroki z góry na dół i zaczyna od nowa, z przerwą między krokami.

1. Wybierz **Scenario** i dodawaj żądania ze specyfikacji, np. `POST /orders`. Flawtrace wpisze treść i dołoży to, czego krok potrzebuje (np. klienta do zamówienia).
2. Logowanie dodaj jako krok z zaznaczonym **Once per user**. W **Sign in as different users** wpisz konta, po jednym w wierszu. Hasła służą tylko temu testowi i nie są zapisywane, więc po odświeżeniu strony trzeba je podać ponownie (wyjątek: test po pushu, niżej).
3. Uruchom. Najpierw jeden użytkownik przechodzi scenariusz raz. Jeśli któryś krok nie działa, test kończy się przed obciążeniem i pokazuje odpowiedź serwera.

| Wartość | Znaczenie |
|---|---|
| `{{orders}}` | id rekordu, który utworzył krok `orders`; po kroku czytającym: pierwszy znaleziony |
| `{{login.token}}`, `{{search.items.0.price}}` | wartość z odpowiedzi kroku |
| `{{user}}`, `{{password}}` | konto użytkownika |
| `{{unique}}`, `{{today+3}}`, `{{now}}` | tekst inny w każdym przejściu, data, bieżący czas |

Wynik pokazuje dodatkowo czasy każdego kroku i całego scenariusza bez przerw.

**Sprzątanie.** Wszystko, co scenariusz utworzył, jest po teście usuwane, także po **Stop** i po błędzie. W trakcie testu rekordy widać w **Test data**. Tam też zostaje to, czego nie udało się usunąć, razem z powodem.

- Scenariusz zmienia i usuwa tylko rekordy, które sam utworzył. Wyjątkiem są adresy bez id, np. `PUT /cart`: zmieniają koszyk lub profil zalogowanego konta i tego nie cofniemy.
- Jeśli API nie potrafi czegoś usunąć, Flawtrace pyta o zgodę przed startem.
- Skutków poza API (wysłane e-maile, płatności) nie da się cofnąć.
- Żądanie tworzące, na które nie przyszła odpowiedź, mogło zostawić nieznany rekord. Wynik podaje, ile ich było.

## Po każdym pushu

Zakończony test może powtarzać się sam po pushu. W **CI/CD** otwórz repozytorium, a w **What to check › Check the speed** wybierz test.

1. Reguła zapamiętuje ustawienia testu i jego wynik jako **wynik odniesienia**. Usunięcie testu na stronie Performance niczego w niej nie zmienia.
2. Po pushu test rusza po autotestach, z tym samym opóźnieniem na wdrożenie. Wynik jest porównywany z wynikiem odniesienia, nie z poprzednim pushem, więc spowolnienie widać, dopóki ktoś go nie naprawi albo nie zaakceptuje.
3. Gdy coś wygląda na wolniejsze albo cel nie jest dotrzymany, test od razu powtarza pomiar. Liczy się tylko to, co wyszło w obu.
4. Wynik jest w **Activity** oraz na commicie i na czacie zespołu, jeśli są ustawione. Sam wybierasz, czy spowolnienie tylko ostrzega, czy oblewa push.

Jeśli zmiana szybkości jest zamierzona, kliknij **Use as reference** przy tym pushu.

- Mierzona jest aplikacja, która działa pod adresem ze Sources. Ustaw opóźnienie tak, żeby zmiana była już wdrożona, albo uruchamiaj sprawdzenie z potoku po wdrożeniu.
- Konta scenariusza podajesz w regule. Są w niej zapisane i nie wracają do przeglądarki; zaszyfrowane na dysku są tylko z ustawionym `QA_MASTER_KEY`.
- Nie da się wybrać scenariusza, po którym zostają rekordy, ani testu z innego adresu, ze zbyt małą liczbą odpowiedzi lub zmierzonego na zajętym komputerze.
- Zostaje 20 ostatnich wyników z pushy.

## Ograniczenia

- Tylko pod adres ze Sources. Pojedyncze ścieżki: tylko GET, najwyżej 20. Scenariusz: najwyżej 20 kroków i 5000 utworzonych rekordów, a zapisy tylko do żądań ze specyfikacji i nie na środowisku oznaczonym jako tylko do odczytu.
- Najwyżej 100 użytkowników i 60 s na każdą liczbę użytkowników.
- Test zatrzymuje się sam, gdy prawie każde żądanie kończy się błędem (brak połączenia albo HTTP 5xx).
- Na czas testu zajmuje środowisko: agenci i autotesty czekają, a test nie ruszy, gdy któryś z nich pracuje.
- Obciążenie wychodzi z tego komputera, z osobnego procesu. Gdy komputer był zbyt zajęty, żeby dobrze zmierzyć, wynik o tym mówi. Droga do serwera jest częścią każdego czasu, więc porównuj testy z tego samego miejsca.
- Używaj środowiska testowego, które wolno Ci obciążać. W Flawtrace Cloud tej strony nie ma.
