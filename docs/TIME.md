# Przesuwanie czasu w teście

Niektórych reguł nie da się sprawdzić od ręki, bo zależą od daty: okres próbny kończy się po 30 dniach, kod wygasa po godzinie, faktura staje się przeterminowana. Flawtrace może przesunąć czas, zamiast czekać.

## Co się przesuwa

| | Kiedy |
|---|---|
| Przeglądarka (UI Tests) | zawsze, bez ustawień |
| Aplikacja (serwer) | tylko gdy sama na to pozwala i wpiszesz sposób w Sources |

Bez sposobu dla aplikacji przesuwa się tylko przeglądarka. Strona pokaże wtedy inną datę, ale serwer nadal liczy czas po swojemu, więc reguł z serwera tak nie sprawdzisz. Przebieg mówi o tym wprost.

## Podłączenie aplikacji

**Sources › Test environment API › Time of the application.** Są dwa sposoby, zapytaj programistów, który mają (albo poproś o dodanie jednego z nich na środowisku testowym):

| Sposób | Przykład | Kogo dotyczy |
|---|---|---|
| Nagłówek przy każdym żądaniu | `X-Test-Time: {{time}}` | tylko tego przebiegu |
| Żądanie ustawiające zegar | `POST /test/clock {"now":"{{time}}"}` | wszystkich na tym środowisku |

W miejsce `{{time}}` trafia czas, np. `2027-01-31T23:59:00Z`. Inne formaty: `{{date}}` (sama data), `{{seconds}}` i `{{ms}}` (liczba sekund lub milisekund od 1970).

- **How to set it back**: żądanie cofające zegar, np. `DELETE /test/clock`. Puste pole oznacza to samo żądanie z prawdziwym czasem.
- **Where the time is shown**: adres, którego odpowiedź zawiera bieżący czas aplikacji. Tylko z nim **Save and check** potrafi potwierdzić, że aplikacja naprawdę słucha.

## Użycie

**Od początku testu.** Pole **Date and time** w UI Tests, QA MCP i w opcjach Full test:

- `+31d`, `+2h`, `-1d`: względem teraz,
- `2027-01-31 23:59`: konkretna chwila, w UTC.

**W trakcie testu.** Gdy aplikacja ma ustawiony sposób, agent przesuwa czas sam: zakłada konto próbne, przechodzi do dnia 30 i 31, sprawdza, co się zmieniło. Wystarczy opisać regułę w zadaniu.

Przesunięcia są zapisane w przebiegu, więc powtórka błędu i **Retest** robią je tak samo.

## Bezpieczeństwo

- Czas wraca do prawdziwego po każdym przebiegu, także nieudanym. Jeśli Flawtrace zostanie w tym czasie wyłączony, cofnie go przy następnym uruchomieniu.
- Gdy zegar jest wspólny dla wszystkich, pozostałe testy czekają na koniec takiego przebiegu. Inne osoby pracujące na tym środowisku zobaczą jednak przesunięty czas.

## Ograniczenia

- Pentest, Quick test i autotesty nie przesuwają czasu same.
- Zadania w tle (np. nocna wysyłka przypomnień) ruszą tylko wtedy, gdy korzystają z tego samego zegara aplikacji.
- Ważność ciasteczek w przeglądarce liczy się według prawdziwego czasu.
