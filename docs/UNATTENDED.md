# Praca bez człowieka

Domyślnie każdy wynik Full testu potwierdza człowiek. W zakładce **Full test**, panel **Who decides**, można to zmienić.

| Tryb | Co robi aplikacja |
|---|---|
| You decide | Nic sama nie rozstrzyga. |
| Compare | Decydujesz Ty, a aplikacja zapisuje, co powiedziałaby sama. Tak zbiera się dowód, zanim się jej zaufa. |
| Without you | Pewne wyniki potwierdza sama i (jeśli wybrano) zgłasza do Jira, Azure Boards albo Linear. Woła Cię tylko do wątpliwych. |

## Kiedy aplikacja potwierdza sama
Muszą zajść wszystkie warunki naraz:
- sama powtórzyła błąd, bez modelu (wywołania API od nowa albo kroki w świeżej przeglądarce);
- dowód jest w przebiegu;
- agent nazwał to defektem produktu;
- drugi agent (weryfikator) sprawdził raport i nie miał zastrzeżeń.

Brak któregokolwiek oznacza „doubtful” z podanym powodem. Aplikacja **nigdy sama nie orzeka, że coś nie jest defektem**.
Decyzję aplikacji można cofnąć: przycisk przy wyniku, a zgłoszenie w Jirze dostaje komentarz.

## Czego test nie sprawdził
Test z lukami kończy się jako **Incomplete**, nie jako „passed”, i wymienia je w ramce **Not tested**. Przy sprawdzaniu pushy
luka daje błąd, nie zaliczenie. Quick test pokazuje „done, with gaps”: nieudane logowanie, strony poza limitem, formularze
zablokowane (np. CAPTCHA) albo pominięte. Pentest pokazuje „Incomplete”, gdy moduł nie wysłał wszystkich żądań.

## Ile można jej ufać
Panel podaje, ile decyzji sprawdzono, ile było złych i ile brakuje do dowodu. 149 sprawdzonych bez pomyłki dowodzi, że
najwyżej 2% decyzji może być złych (z pewnością 95%). Dwie drogi:
- tryb Compare na własnych zadaniach;
- `npm run eval:trust` w `agent-ui`: benchmark ze znanymi defektami, na prawdziwym modelu, **płatny**. Każdy przebieg
  dopisuje linię do `eval/trust.jsonl` i podaje, ile jeszcze potrzeba i ile to w przybliżeniu kosztuje. Bez własnego
  komputera: workflow „Trust measurement” na GitHubie (sekret `ANTHROPIC_API_KEY`; z zaznaczonym `stand_in` darmowa próba).

**Dopóki dowodu nie ma, panel to mówi.** Zacznij od Compare.

## Co dzieje się samo
- **Start:** po pushu (CI/CD) i raz dziennie o godzinie z reguły (UTC). Gdy aplikacja wtedy nie działała, nadrabia po starcie.
- **Awarie:** pauza jest ponawiana po 1, 5 i 15 minutach, zerwany przebieg agenta najwyżej dwa razy. Potem woła człowieka.
  Limit kosztów i brak logowania nigdy nie są ponawiane same.
- **Restart w środku:** test idzie dalej, a powtórki zaczynają się od nowa.
- **Zgłoszenia:** jeden defekt to jedno zgłoszenie, także gdy tracker nie odpowiedział albo kilka testów znalazło to samo.
- **Dane:** rekordy z testów i powtórek są usuwane na końcu, także po przerwaniu. Czego usunąć się nie da, zostaje na liście
  w Test data. Tak samo rekord, który mógł powstać w chwili, gdy aplikację zabito: jego id nikt nie poznał.

## Jak to sprawdzamy
- `npm run soak -- --tests 300 --kill 8`: wiele Full testów, a aplikacja jest w kółko zabijana (`kill -9`), tracker odmawia
  albo gubi odpowiedź. Model jest zastąpiony, więc to dowód na mechanikę, **nie na trafność agentów**. Krótka wersja jest
  w testach.
- `npm run apps`: Quick test na prawdziwych aplikacjach open source z `bench/apps.json`, każda ma próg, poniżej którego
  przebieg pada. Potrzebny Docker. Co tydzień robi to workflow „Real applications”.
