# Laboratorium testowe: cały Flawtrace na żywej aplikacji

Ten folder stawia u Ciebie na komputerze prawdziwą aplikację do testowania. Jednym poleceniem podpina do niej Flawtrace: API ze specyfikacją OpenAPI, kod, maile testowe i dokumenty. Drugim poleceniem podpina też Jirę i Confluence z historyjkami i specyfikacjami.

| Element | Co to jest |
| --- | --- |
| Toolshop, wersja `sprint5-with-bugs` | Sklep z narzędziami: REST API (57 endpointów), Swagger, UI w Angularze. **Ma celowo wstawione błędy**, więc agenci mają co znaleźć. Kod: [testsmith-io/practice-software-testing](https://github.com/testsmith-io/practice-software-testing). |
| Mailpit | Łapie maile wysyłane przez sklep (rejestracja, reset hasła); Flawtrace je czyta. |
| Atlassian Cloud Free | Twoja własna Jira (projekt `TOOL`) i Confluence (przestrzeń `TOOL`). |

Licencja Toolshopu pozwala tylko na prywatną naukę. Uruchamiaj go wyłącznie lokalnie (porty są przypięte do 127.0.0.1) i nigdy nie wystawiaj na serwer.

## Czego potrzebujesz

- Node.js 18+, Git oraz Claude Code zalogowany (`claude`) albo inny dostawca AI, tak jak w `GETTING_STARTED.md`.
- **Docker Desktop**, uruchomiony. Pierwszy start pobiera około 2 GB obrazów.
- Wolne porty: 8091 (API), 4200 (UI), 8025 (Mailpit), 4317 (Flawtrace).

## Krok po kroku (około 15 minut, z czego większość to pobieranie)

Wszystkie polecenia wpisujesz w folderze `agent-ui`.

**1. Zaktualizuj repo i postaw aplikację** (klonuje kod Toolshopu do `lab/toolshop`, startuje kontenery, wypełnia bazę i sprawdza adresy):

```bash
git pull origin main
```

```bash
cd agent-ui
```

```bash
node scripts/lab.js up
```

Na końcu zobaczysz listę adresów z `ok` i konta testowe.

**2. Uruchom Flawtrace** w drugim terminalu (otwiera przeglądarkę):

```bash
npm start
```

**3. Podepnij źródła** z powrotem w pierwszym terminalu:

```bash
node scripts/lab.js configure
```

To podłącza:
- API `http://localhost:8091` i importuje specyfikację (57 endpointów);
- repo kodu: lokalny klon `lab/toolshop`, bez tokenu;
- mail testowy: Mailpit;
- 6 dokumentów do `knowledge/docs/`: opis labu z kontami oraz historyjki sklepu.

**4. Jira i Confluence** (opcjonalne, ale bez nich nie sprawdzisz testów z ticketu ani zgłaszania błędów):

1. Załóż darmowe konto na https://www.atlassian.com/software/free i wybierz Jira oraz Confluence. Powstanie strona `https://<nazwa>.atlassian.net`.
2. Utwórz token API: https://id.atlassian.com/manage-profile/security/api-tokens, potem **Create API token**.
3. Przekaż token przez zmienną środowiskową (nie w poleceniu, żeby nie trafił do historii) i uruchom skrypt:

   Windows PowerShell:
   ```powershell
   $env:ATLASSIAN_TOKEN = "<token>"
   ```
   macOS, Linux albo Git Bash:
   ```bash
   export ATLASSIAN_TOKEN=<token>
   ```
   ```bash
   node scripts/lab.js atlassian --site https://<nazwa>.atlassian.net --email <twój e-mail z Atlassiana>
   ```

Skrypt zakłada:
- projekt Scrum `TOOL` z wydaniem `1.0`;
- 6 historyjek: 5 ze sklepu i jedną o limicie koszyka;
- jeden zgłoszony błąd;
- przestrzeń Confluence `TOOL` z dwiema stronami specyfikacji;
- połączenie Flawtrace z Jirą i Confluence.

Można go uruchamiać wielokrotnie: niczego nie dubluje, bo zapisuje w `lab/.atlassian-seed.json`, co już utworzył. Jeśli Atlassian nie pozwoli założyć projektu albo przestrzeni przez API, skrypt powie, co założyć ręcznie (z kluczem `TOOL`), i przy ponownym uruchomieniu dokończy resztę.

**Celowa sprzeczność do znalezienia:** historyjka w Jirze mówi, że limit to 10 sztuk jednego produktu w koszyku, a strona w Confluence mówi, że 20. Przegląd statyczny powinien to wychwycić.

**5. We Flawtrace: Get started**
- Krok 1: połącz AI.
- Krok 2: wpisz adres `http://localhost:4200` i konto `customer@practicesoftwaretesting.com` / `welcome01`.
- Krok 4: **Teach the agents**.

Kroki 2 i 4 zużywają tokeny Twojego AI.

## Plan B: bez Dockera

Jeśli Docker nie chce ruszyć, podepnij publiczną instancję tej samej wersji sklepu, prowadzoną przez autorów Toolshopu:

```bash
node scripts/lab.js configure --remote
```

API `https://api-with-bugs.practicesoftwaretesting.com` jest wtedy podpięte **tylko do odczytu** (agenci wysyłają same GET), bo to serwer współdzielony z innymi ludźmi. UI to `https://with-bugs.practicesoftwaretesting.com`. Nie ma maili testowych. **Nie uruchamiaj na nim Pentestu.** Kod i Jira działają tak samo jak w wersji lokalnej. Żeby wrócić do lokalnego labu, uruchom `node scripts/lab.js configure` bez `--remote`.

## Konta testowe

| Rola | E-mail | Hasło |
| --- | --- | --- |
| admin | admin@practicesoftwaretesting.com | welcome01 |
| customer | customer@practicesoftwaretesting.com | welcome01 |
| customer2 | customer2@practicesoftwaretesting.com | welcome01 |

## Pełny przebieg do sprawdzenia ręcznie

Od najtańszego do najdroższego (każdy krok uruchamia agentów na Twoich tokenach):

1. **Tools**: 57 endpointów Toolshopu pogrupowanych po zasobach (nie kosztuje tokenów).
2. **Quick test**: jeden endpoint, np. `GET /products`.
3. **QA MCP**: przetestuj API logowania (`POST /users/login`) i koszyka.
4. **UI Tests**: adres `http://localhost:4200`, np. „rejestracja nowego klienta i logowanie”. Maile z rejestracji zobaczysz w Mailpicie (http://localhost:8025) i w zakładce maili Flawtrace.
5. **Full tests**: wpisz klucz ticketu, np. `TOOL-6` (limit koszyka). Przejdzie przez przegląd statyczny, whitebox (kod z `lab/toolshop`), projekt testów i testy, a potem poprosi o potwierdzenie wyników.
6. **Potwierdzony defekt → File in Jira**: błąd trafi do projektu `TOOL`. **Retest** sprawdzi go ponownie.
7. **Autotests**: napisz test do API (pytest) i uruchom pakiety Smoke i System.
8. **CI/CD**: reguła dla repo `toolshop`, potem **Run now** na najnowszym commicie. Możesz najpierw sam zrobić commit w `lab/toolshop`, np. poprawkę jednego z błędów.
9. **Bug registry**, **Risk**, **Release monitoring**: dane zebrane w poprzednich krokach i w Jirze.
10. **Pentest**: na Toolshopie nie. Do tego jest osobne laboratorium z celowo podatną aplikacją: `docker compose -f lab/docker-compose.pentest-lab.yml up -d`, a potem `node scripts/pentest-lab.js`.

## Obsługa

| Polecenie | Co robi |
| --- | --- |
| `node scripts/lab.js status` | Sprawdza wszystkie adresy i wypisuje konta. |
| `node scripts/lab.js down` | Zatrzymuje lab. Baza zostaje. |
| `node scripts/lab.js down --reset` | Zatrzymuje lab i kasuje jego bazę. Następne `up` wypełni ją od nowa. |
| `docker compose -f lab/docker-compose.toolshop.yml exec laravel-api php artisan migrate:fresh --seed --force` | Przywraca dane sklepu do stanu początkowego bez zatrzymywania labu. |
| `docker compose -f lab/docker-compose.toolshop.yml logs -f laravel-api` | Pokazuje logi API, gdy coś nie działa. |

## Gdy coś nie działa

- **`Docker is not running`**: uruchom Docker Desktop i poczekaj, aż ikona przestanie się kręcić.
- **Port zajęty** (`port is already allocated`): zamknij program na porcie 8091, 4200 albo 8025, albo zatrzymaj stary kontener (`docker ps`).
- **UI nie odpowiada po `up`**: Angular kompiluje się przy pierwszym starcie do 3 minut. Sprawdź `node scripts/lab.js status` po chwili.
- **`specification: 0 endpoints`**: API jeszcze nie wstało. Uruchom `status`, a gdy API ma `ok`, uruchom `configure` ponownie.
- **Mac z procesorem Apple (M1–M4)**: obrazy sklepu są tylko dla amd64, więc Docker uruchamia je w emulacji. Działa, ale wolniej. Włącz w Docker Desktop: Settings → General → „Use Rosetta for x86_64/amd64 emulation”.
