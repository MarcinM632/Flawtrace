# Test wydajności

**Advanced › Performance** odpowiada na trzy pytania o API ze Sources, bez modelu i bez kosztu:

1. Jak szybko odpowiada?
2. Do ilu użytkowników naraz mieści się w celu?
3. Czy jest wolniejsze niż ostatnio?

## Przebieg

Podajesz ścieżki do obciążenia (jedna w wierszu, z prawdziwą wartością zamiast `{id}`), największą liczbę użytkowników i cel: 95 % odpowiedzi w X ms, najwyżej Y % błędów. Test rośnie krokami, dla 50 użytkowników: 1, 5, 10, 25, 50, na każdym tyle samo czasu. Użytkownik wysyła następne żądanie, gdy przyszła odpowiedź na poprzednie. Krótka rozgrzewka nie wchodzi do wyniku.

Wynik podaje najwyższy krok, który zmieścił się w celu, a dla każdego kroku: liczbę żądań na sekundę, czas, w którym przyszło 50, 95 i 99 % odpowiedzi, oraz błędy według rodzaju. Niżej to samo dla każdej ścieżki, od najwolniejszej.

Kolejny test z tym samym adresem, ścieżkami, liczbą użytkowników i czasem jest porównywany z ostatnim zakończonym. Krok liczy się jako wolniejszy dopiero wtedy, gdy jego czas dla 95 % odpowiedzi wzrósł o ponad 20 % i o ponad 20 ms, a w obu testach było w nim co najmniej 40 dobrych odpowiedzi.

## Ograniczenia

- Tylko żądania GET, tylko pod adres ze Sources, z jego nagłówkiem autoryzacji. Najwyżej 100 użytkowników, 60 s na krok, 20 ścieżek.
- Test zatrzymuje się sam, gdy prawie każde żądanie kończy się błędem (brak połączenia albo HTTP 5xx).
- Na czas testu zajmuje środowisko: agenci i autotesty czekają, a test nie ruszy, gdy któryś z nich pracuje.
- Obciążenie wychodzi z tego komputera, z osobnego procesu. Gdy komputer był zbyt zajęty, żeby dobrze zmierzyć, wynik o tym mówi. Droga do serwera jest częścią każdego czasu, więc porównuj testy z tego samego miejsca.
- Używaj środowiska testowego, które wolno Ci obciążać. W Flawtrace Cloud tej strony nie ma.
