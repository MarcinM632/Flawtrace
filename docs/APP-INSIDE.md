# Baza i log testowanej aplikacji

Odpowiedź API i ekran pokazują, co aplikacja **mówi**. Baza i log pokazują, co się naprawdę **stało**: czy zamówienie zapisało się z właściwą kwotą, czy odrzucone żądanie nic po sobie nie zostawiło, jaki błąd stoi za odpowiedzią 500.

Podłączenie jest opcjonalne: **Sources › Test environment API › Database and log of the application**. Po kliknięciu **Save and check** od razu widać, czy działa.

## Baza

| Baza | Adres |
|---|---|
| PostgreSQL | `postgres://reader@host:5432/shop` |
| MySQL, MariaDB | `mysql://reader@host:3306/shop` |
| SQLite | ścieżka pliku, np. `C:\shop\app.db` (Node 22.13 lub nowszy) |

Hasło możesz wpisać w osobne pole albo w adresie; Flawtrace i tak je wydzieli i trzyma tak jak inne hasła źródeł. Szyfrowanie: `?sslmode=require` lub `?sslmode=verify-full` na końcu adresu.

**Nic nie jest zapisywane.** Przyjmowane jest jedno zapytanie czytające naraz, w transakcji tylko do odczytu, najwyżej 50 wierszy i 10 sekund. Mimo to najbezpieczniej podać użytkownika, który ma tylko prawo odczytu, np. w PostgreSQL:

```sql
CREATE USER reader PASSWORD '…';
GRANT pg_read_all_data TO reader;
```

**Czego model nie zobaczy.** Hasła, tokeny, klucze, numery kart, IBAN i PESEL są zastępowane opisem, np. `‹hidden: bcrypt hash, 60 characters›`. Po opisie widać też hasło zapisane otwartym tekstem. Pozostałe dane z wierszy, o które agent zapyta (np. imię, e-mail), trafiają do dostawcy AI, więc podłączaj bazę środowiska testowego, nie produkcyjną.

## Log

Plik, folder z logami (czytany jest najnowszy) albo kontener Dockera: `docker:shop-api`. Rozpoznawane są zwykłe logi tekstowe i JSON (m.in. Spring, Python, Node, .NET, PHP, Go). Ślad stosu jest łączony ze swoim błędem, a powtórzenia tego samego błędu są liczone.

## Co się zmienia w testach

- **QA MCP i Test Execution**: agent sprawdza zapisane wiersze po ważnych operacjach, a przy każdym wywołaniu widzi błędy, które aplikacja wtedy zalogowała. Odczyty mają numery `[cN]` jak wywołania API i są cytowane w raporcie.
- **QA MCP, UI Tests, Pentest, Full test i Quick test**: po przebiegu widać listę błędów z logu, bez udziału modelu. To wskazówka, nie wynik: błąd mógł spowodować ktoś inny pracujący na tym samym środowisku.
- **Retest** powtarza zapytanie do bazy i sprawdza, czy błąd w logu wrócił.

Przebieg na innym adresie niż środowisko ze Sources nie czyta tego logu.

## Ograniczenia

- Flawtrace Cloud: tylko bazy dostępne pod publicznym adresem; pliki, SQLite i Docker działają wyłącznie w wersji lokalnej.
- SQL Server, Oracle i MongoDB nie są obsługiwane.
- Agent UI Tests i Pentest nie zaglądają do bazy.
