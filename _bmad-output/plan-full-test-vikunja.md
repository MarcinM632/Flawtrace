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

Testy graniczne na 5 operacjach Vikunji po poprawce: 121 przypadków, 2 defekty, oba sprawdzone ręcznie (etykieta bez nazwy, `repeat_mode` spoza listy), 0 fałszywych.
