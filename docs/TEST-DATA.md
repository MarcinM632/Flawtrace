# Dane testowe

**Advanced › Test data** przygotowuje rekordy potrzebne do testów przez API ze Sources i usuwa je po testach. Bez modelu i bez kosztu.

## Zestaw danych

1. Kliknij **New data set** i wybierz, co ma powstać, np. `/orders`. Flawtrace dopisze to, czego zamówienie potrzebuje wcześniej (klienta, produkt), i wypełni wymagane pola wartościami zgodnymi ze specyfikacją.
2. Popraw, co trzeba: liczbę, ścieżkę, treść żądania. Możesz dodać żądanie, które ustawia stan, np. `POST /orders/{id}/submit`.
3. Zapisz i kliknij **Create data**.

W ścieżce i w treści można używać:

| Zapis | Co wstawia |
|---|---|
| `{{customers}}` | id rekordu z wcześniejszego kroku o tej nazwie; gdy jest ich kilka, każdy po kolei |
| `{{unique}}` | tekst inny w każdym rekordzie i przy każdym tworzeniu |
| `{{n}}` | 1, 2, 3… w obrębie kroku |
| `{{today+3}}` | data za 3 dni; działa też `{{today}}` i `{{today-1}}` |
| `{{now}}` | data i godzina żądania |

Jeśli któryś krok się nie uda, zobaczysz odpowiedź serwera, a to, co już powstało, zostanie od razu usunięte.

## Sprzątanie

Lista **On the environment** pokazuje wszystko, co powstało i nie zostało usunięte. **Delete data** usuwa rekordy od ostatniego do pierwszego i sprawdza odczytem, czy zniknęły. Przy tym, co zostało, widać powód.

Po każdym przebiegu QA MCP trafiają tu także rekordy, które agent utworzył i zostawił. Dotyczy to również przebiegu i retestu przerwanego zamknięciem aplikacji: ich rekordy pojawią się po ponownym uruchomieniu.

Zdarza się, że na żądanie utworzenia nie przyjdzie odpowiedź, bo przebieg, retest albo przygotowanie zestawu zostało przerwane lub minął czas. Rekord mógł wtedy powstać, ale nikt nie zna jego id. Taki wpis też jest na liście, razem z wysłanymi danymi: znajdź go w aplikacji, usuń i kliknij **Take off the list**.

## Dane w Full teście

W opcjach Full testu wybierz zestaw w polu **Test data**. Pole pojawia się, gdy masz zapisany zestaw i wybrany test API albo UI.

1. Dane powstają tuż przed wykonaniem testów, po sprawdzeniu środowiska.
2. Zostają do końca testu, żeby przy potwierdzaniu wyników można było obejrzeć te same rekordy.
3. Znikają, gdy potwierdzisz wyniki albo zatrzymasz test. Jeśli coś zostanie, test to pokaże.

Gdy danych nie da się utworzyć, test staje i podaje odpowiedź serwera. Możesz spróbować ponownie, iść dalej bez danych albo przerwać.

Retest potwierdzonego błędu tworzy te same dane od nowa, podstawia nowe id w nagranych krokach i na końcu usuwa rekordy.

## Kto korzysta z danych

- QA MCP i testy UI dostają listę gotowych rekordów (testy UI, gdy strona jest w tej samej domenie co API). Dane przygotowane dla jednego Full testu widzi tylko ten test.
- Test wydajności podpowiada ścieżki z ich prawdziwymi id.

## Zasady bezpieczeństwa

- Usuwane są tylko rekordy z listy i tylko pod adresem, pod którym powstały.
- Zestaw może zmieniać wyłącznie rekordy, które sam utworzył.
- Najwyżej 20 kroków, 100 żądań w kroku i 300 w zestawie. Środowisko oznaczone w Sources jako tylko do odczytu jest pomijane.

## Ograniczenia

- Tylko żądania JSON i formularze opisane w specyfikacji i tylko z autoryzacją ze Sources, więc jako jeden użytkownik.
- Gdy API nie ma żądania DELETE dla jakiegoś rekordu, Flawtrace go nie usunie i napisze o tym na liście.
- Skutki uboczne, np. zmniejszony stan magazynu albo wysłany e-mail, nie są cofane.
- Tego, co zostawiły testy UI i autotesty, lista nie obejmuje.
