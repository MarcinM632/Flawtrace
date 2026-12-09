# System kolorów

Kolory aplikacji pochodzą z jednego miejsca: `agent-ui/public/tokens.css`, generowanego przez `agent-ui/scripts/build-tokens.js`. Pliku nie edytuj ręcznie: zmień generator i uruchom go ponownie. Cały wygląd komponentów jest w jednym arkuszu `agent-ui/public/app.css`: na górze fundamenty (powłoka, nagłówek strony, panele, formularze, przyciski, przełączniki, listy, okna), niżej bloki poszczególnych zakładek. Nie ma warstw nadpisań: każdą zmianę robi się w miejscu, gdzie reguła jest zdefiniowana.

## Zasady

- **Motyw czarno-biały.** Neutralne skale są achromatyczne (chroma 0). Akcent to czerń w jasnym motywie i biel w ciemnym (z ciemnym tekstem na pełnym akcencie). Kolor pojawia się tylko tam, gdzie niesie znaczenie: statusy i wykresy.
- **Role zamiast surowych kolorów.** Komponenty używają tokenów ról (`--bg-surface`, `--text-secondary`, `--accent`, `--danger`…), nigdy wartości hex, rgb ani hsl.
- **Skale 12-stopniowe** (model Radix i palety tonalne Material 3): neutralna, akcent, statusy success, warning, danger (info = neutralne).
- **Stopnie pod kontrast.** Stopnie z wymaganiem kontrastu (obramowanie interaktywne, fokus, tło pełne pod tekstem, tekst) nie są zgadywane. Generator szuka w OKLCH najbliższej wartości spełniającej WCAG 2.2 wobec teł, na których dany stopień leży.
- **Statusy tylko do statusu.** Wykresy, diagramy, metody HTTP i fazy mają osobne, stonowane kolory kategoryczne (`--cat-*`).
- **Stany interakcji** (zdefiniowane raz w fundamentach `app.css`, wspólne dla obu motywów):
  - zaznaczenie w nawigacji: szare tło najechania i pełny tekst, bez kolorowych pasków;
  - przełączniki segmentowe: szara szyna, wybrany kafelek uniesiony na tle powierzchni;
  - przycisk główny: pełny akcent (czarny / biały); przycisk zwykły: biały z obramowaniem;
  - pola formularzy: wysokość 36 px, obramowanie interaktywne co najmniej 3:1;
  - fokus: obrys w kolorze pierścienia fokusu, z klawiatury 2 px.
- **Promienie zaokrągleń:** `--r-2xs` 3px · `--r-xs` 5px · `--r-sm` 7px · `--r` 10px · `--r-pill`.
- **Cienie:** `--elev-1` (karty), `--elev-2` (uniesione), `--elev-3` (okna modalne).

## Kontrola

```
node agent-ui/scripts/build-tokens.js      # generuje public/tokens.css
node agent-ui/scripts/contrast-check.js    # kod 1 przy naruszeniu; --md wypisuje tabelę
```

## Tokeny

| Krok | Jasny | Ciemny | Rola |
|---|---|---|---|
| neutral-0 | `#ffffff` | `#0a0a0a` | powierzchnia (biel) — tylko jasny |
| neutral-1 | `#fcfcfc` | `#0a0a0a` | tło subtelne / pas boczny |
| neutral-2 | `#f9f9f9` | `#111111` | tło aplikacji |
| neutral-3 | `#f4f4f4` | `#171717` | tło komponentu |
| neutral-4 | `#efefef` | `#1e1e1e` | najechanie |
| neutral-5 | `#e9e9e9` | `#252525` | aktywny |
| neutral-6 | `#e6e6e6` | `#2b2b2b` | obramowanie subtelne (nieinteraktywne) |
| neutral-7 | `#d9d9d9` | `#3c3c3c` | obramowanie domyślne |
| neutral-8 | `#8d8d8d` | `#696969` | obramowanie interaktywne (≥3:1) |
| neutral-9 | `#747474` | `#808080` | neutralne tło pełne |
| neutral-10 | `#696969` | `#8c8c8c` | tekst trzeciorzędny (≥4.5:1) |
| neutral-11 | `#515151` | `#b0b0b0` | tekst drugorzędny (≥6:1 jasny / ≥7:1 ciemny) |
| neutral-12 | `#171717` | `#eeeeee` | tekst główny |
| accent-3 | `#efefef` | `#252525` | tło akcentu (zaznaczenie) |
| accent-4 | `#e9e9e9` | `#2b2b2b` | tło akcentu mocne |
| accent-7 | `#bebebe` | `#555555` | obramowanie akcentu |
| accent-8 | `#7a7a7a` | `#808080` | pierścień fokusu, obramowanie akcentu (≥3:1) |
| accent-9 | `#171717` | `#eeeeee` | akcent — działania główne |
| accent-10 | `#333333` | `#d1d1d1` | akcent pod kursorem |
| accent-11 | `#171717` | `#eeeeee` | tekst w kolorze akcentu (≥4.5:1) |
| success-3 | `#e1f7e8` | `#122d1f` | tło |
| success-6 | `#b4e3c5` | `#1b5136` | obramowanie |
| success-11 | `#1c784c` | `#5cca93` | tekst/ikona/tło pełne |
| warning-3 | `#ffeddc` | `#312410` | tło |
| warning-6 | `#f4ceaa` | `#5a3f16` | obramowanie |
| warning-11 | `#935a11` | `#dda552` | tekst/ikona/tło pełne |
| danger-3 | `#feebe9` | `#3b1d1a` | tło |
| danger-6 | `#fec6bf` | `#6b312d` | obramowanie |
| danger-11 | `#af3d36` | `#ff8b81` | tekst/ikona/tło pełne |
| cat-cyan-strong | `#0c8fa7` | `#0a96af` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-blue | `#5277a6` | `#6388b9` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-teal | `#3f7e82` | `#539296` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-purple | `#806aa7` | `#8f79b7` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-green | `#4e7f59` | `#62946c` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-crimson | `#a66167` | `#b66f75` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-orange | `#9e6945` | `#ae7853` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-indigo | `#6671ae` | `#7581bf` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-cyan | `#acdae6` | `#acdae6` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-magenta | `#9e6285` | `#ad7093` | kategoria (wykresy, diagramy, metody HTTP, fazy) |
| cat-wine | `#703b44` | `#d597a0` | kategoria (wykresy, diagramy, metody HTTP, fazy) |

## Raport kontrastu (wszystkie pary, oba motywy)

Progi: tekst co najmniej 4,5:1 (SC 1.4.3); obramowania kontrolek, fokus, wskaźniki zaznaczenia i grafika co najmniej 3:1 (SC 1.4.11).

| motyw | pierwszy plan | tło | rodzaj | próg | kontrast | wynik |
|---|---|---|---|---|---|---|
| light | text-primary #171717 | bg-app #f9f9f9 | text | 4.5:1 | 17.03:1 | OK |
| light | text-primary #171717 | bg-surface #ffffff | text | 4.5:1 | 17.93:1 | OK |
| light | text-primary #171717 | bg-subtle #fcfcfc | text | 4.5:1 | 17.47:1 | OK |
| light | text-primary #171717 | bg-component #f4f4f4 | text | 4.5:1 | 16.30:1 | OK |
| light | text-primary #171717 | bg-hover #efefef | text | 4.5:1 | 15.59:1 | OK |
| light | text-primary #171717 | bg-active #e9e9e9 | text | 4.5:1 | 14.77:1 | OK |
| light | text-primary #171717 | bg-field #ffffff | text | 4.5:1 | 17.93:1 | OK |
| light | text-primary #171717 | accent-bg #efefef | text | 4.5:1 | 15.59:1 | OK |
| light | text-secondary #515151 | bg-app #f9f9f9 | text | 4.5:1 | 7.54:1 | OK |
| light | text-secondary #515151 | bg-surface #ffffff | text | 4.5:1 | 7.94:1 | OK |
| light | text-secondary #515151 | bg-subtle #fcfcfc | text | 4.5:1 | 7.74:1 | OK |
| light | text-secondary #515151 | bg-component #f4f4f4 | text | 4.5:1 | 7.22:1 | OK |
| light | text-secondary #515151 | bg-hover #efefef | text | 4.5:1 | 6.90:1 | OK |
| light | text-secondary #515151 | bg-active #e9e9e9 | text | 4.5:1 | 6.54:1 | OK |
| light | text-secondary #515151 | bg-field #ffffff | text | 4.5:1 | 7.94:1 | OK |
| light | text-secondary #515151 | accent-bg #efefef | text | 4.5:1 | 6.90:1 | OK |
| light | text-tertiary #696969 | bg-app #f9f9f9 | text | 4.5:1 | 5.21:1 | OK |
| light | text-tertiary #696969 | bg-surface #ffffff | text | 4.5:1 | 5.49:1 | OK |
| light | text-tertiary #696969 | bg-subtle #fcfcfc | text | 4.5:1 | 5.35:1 | OK |
| light | text-tertiary #696969 | bg-component #f4f4f4 | text | 4.5:1 | 4.99:1 | OK |
| light | text-tertiary #696969 | bg-hover #efefef | text | 4.5:1 | 4.77:1 | OK |
| light | text-tertiary #696969 | bg-active #e9e9e9 | text | 4.5:1 | 4.52:1 | OK |
| light | text-tertiary #696969 | bg-field #ffffff | text | 4.5:1 | 5.49:1 | OK |
| light | text-tertiary #696969 | accent-bg #efefef | text | 4.5:1 | 4.77:1 | OK |
| light | accent-text #171717 | bg-surface #ffffff | text | 4.5:1 | 17.93:1 | OK |
| light | accent-text #171717 | bg-app #f9f9f9 | text | 4.5:1 | 17.03:1 | OK |
| light | accent-text #171717 | bg-subtle #fcfcfc | text | 4.5:1 | 17.47:1 | OK |
| light | accent-text #171717 | bg-component #f4f4f4 | text | 4.5:1 | 16.30:1 | OK |
| light | accent-text #171717 | accent-bg #efefef | text | 4.5:1 | 15.59:1 | OK |
| light | accent-text #171717 | accent-bg-strong #e9e9e9 | text | 4.5:1 | 14.77:1 | OK |
| light | text-on-accent #ffffff | accent #171717 | text | 4.5:1 | 17.93:1 | OK |
| light | text-on-accent #ffffff | accent-hover #333333 | text | 4.5:1 | 12.63:1 | OK |
| light | text-on-inverse #ffffff | bg-inverse #171717 | text | 4.5:1 | 17.93:1 | OK |
| light | success #1c784c | success-bg #e1f7e8 | text | 4.5:1 | 4.86:1 | OK |
| light | success #1c784c | bg-surface #ffffff | text | 4.5:1 | 5.47:1 | OK |
| light | success #1c784c | bg-app #f9f9f9 | text | 4.5:1 | 5.19:1 | OK |
| light | success #1c784c | bg-subtle #fcfcfc | text | 4.5:1 | 5.33:1 | OK |
| light | text-on-status #ffffff | success #1c784c | text | 4.5:1 | 5.47:1 | OK |
| light | warning #935a11 | warning-bg #ffeddc | text | 4.5:1 | 4.96:1 | OK |
| light | warning #935a11 | bg-surface #ffffff | text | 4.5:1 | 5.66:1 | OK |
| light | warning #935a11 | bg-app #f9f9f9 | text | 4.5:1 | 5.37:1 | OK |
| light | warning #935a11 | bg-subtle #fcfcfc | text | 4.5:1 | 5.52:1 | OK |
| light | text-on-status #ffffff | warning #935a11 | text | 4.5:1 | 5.66:1 | OK |
| light | danger #af3d36 | danger-bg #feebe9 | text | 4.5:1 | 5.16:1 | OK |
| light | danger #af3d36 | bg-surface #ffffff | text | 4.5:1 | 5.93:1 | OK |
| light | danger #af3d36 | bg-app #f9f9f9 | text | 4.5:1 | 5.63:1 | OK |
| light | danger #af3d36 | bg-subtle #fcfcfc | text | 4.5:1 | 5.78:1 | OK |
| light | text-on-status #ffffff | danger #af3d36 | text | 4.5:1 | 5.93:1 | OK |
| light | info #171717 | info-bg #f4f4f4 | text | 4.5:1 | 16.30:1 | OK |
| light | info #171717 | bg-surface #ffffff | text | 4.5:1 | 17.93:1 | OK |
| light | info #171717 | bg-app #f9f9f9 | text | 4.5:1 | 17.03:1 | OK |
| light | info #171717 | bg-subtle #fcfcfc | text | 4.5:1 | 17.47:1 | OK |
| light | text-on-cat #ffffff | cat-blue #5277a6 | text | 4.5:1 | 4.62:1 | OK |
| light | cat-blue #5277a6 | bg-surface #ffffff | graphic | 3:1 | 4.62:1 | OK |
| light | cat-blue #5277a6 | bg-app #f9f9f9 | graphic | 3:1 | 4.39:1 | OK |
| light | text-on-cat #ffffff | cat-teal #3f7e82 | text | 4.5:1 | 4.65:1 | OK |
| light | cat-teal #3f7e82 | bg-surface #ffffff | graphic | 3:1 | 4.65:1 | OK |
| light | cat-teal #3f7e82 | bg-app #f9f9f9 | graphic | 3:1 | 4.41:1 | OK |
| light | text-on-cat #ffffff | cat-purple #806aa7 | text | 4.5:1 | 4.63:1 | OK |
| light | cat-purple #806aa7 | bg-surface #ffffff | graphic | 3:1 | 4.63:1 | OK |
| light | cat-purple #806aa7 | bg-app #f9f9f9 | graphic | 3:1 | 4.40:1 | OK |
| light | text-on-cat #ffffff | cat-green #4e7f59 | text | 4.5:1 | 4.66:1 | OK |
| light | cat-green #4e7f59 | bg-surface #ffffff | graphic | 3:1 | 4.66:1 | OK |
| light | cat-green #4e7f59 | bg-app #f9f9f9 | graphic | 3:1 | 4.43:1 | OK |
| light | text-on-cat #ffffff | cat-crimson #a66167 | text | 4.5:1 | 4.64:1 | OK |
| light | cat-crimson #a66167 | bg-surface #ffffff | graphic | 3:1 | 4.64:1 | OK |
| light | cat-crimson #a66167 | bg-app #f9f9f9 | graphic | 3:1 | 4.41:1 | OK |
| light | text-on-cat #ffffff | cat-orange #9e6945 | text | 4.5:1 | 4.60:1 | OK |
| light | cat-orange #9e6945 | bg-surface #ffffff | graphic | 3:1 | 4.60:1 | OK |
| light | cat-orange #9e6945 | bg-app #f9f9f9 | graphic | 3:1 | 4.37:1 | OK |
| light | text-on-cat #ffffff | cat-indigo #6671ae | text | 4.5:1 | 4.63:1 | OK |
| light | cat-indigo #6671ae | bg-surface #ffffff | graphic | 3:1 | 4.63:1 | OK |
| light | cat-indigo #6671ae | bg-app #f9f9f9 | graphic | 3:1 | 4.40:1 | OK |
| light | text-on-cat #ffffff | cat-magenta #9e6285 | text | 4.5:1 | 4.63:1 | OK |
| light | cat-magenta #9e6285 | bg-surface #ffffff | graphic | 3:1 | 4.63:1 | OK |
| light | cat-magenta #9e6285 | bg-app #f9f9f9 | graphic | 3:1 | 4.39:1 | OK |
| light | text-on-cat #ffffff | cat-wine #703b44 | text | 4.5:1 | 8.76:1 | OK |
| light | cat-wine #703b44 | bg-surface #ffffff | graphic | 3:1 | 8.76:1 | OK |
| light | cat-wine #703b44 | bg-app #f9f9f9 | graphic | 3:1 | 8.32:1 | OK |
| light | m-get #5277a6 | bg-surface #ffffff | graphic | 3:1 | 4.62:1 | OK |
| light | m-post #4e7f59 | bg-surface #ffffff | graphic | 3:1 | 4.66:1 | OK |
| light | m-put #9e6945 | bg-surface #ffffff | graphic | 3:1 | 4.60:1 | OK |
| light | m-del #a66167 | bg-surface #ffffff | graphic | 3:1 | 4.64:1 | OK |
| light | cat-whitebox-text #141a21 | cat-whitebox #f6f8fb | text | 4.5:1 | 16.46:1 | OK |
| light | cat-blackbox-text #ffffff | cat-blackbox #131a22 | text | 4.5:1 | 17.52:1 | OK |
| light | cat-greybox-text #10161d | cat-greybox #98a4b1 | text | 4.5:1 | 7.17:1 | OK |
| light | cat-root-text #ffffff | cat-root #171717 | text | 4.5:1 | 17.93:1 | OK |
| light | cat-cyan-text #171717 | cat-cyan #acdae6 | text | 4.5:1 | 11.89:1 | OK |
| light | cat-cyan-border #0c8fa7 | bg-surface #ffffff | graphic | 3:1 | 3.82:1 | OK |
| light | text-on-rail #ffffff | bg-rail #171717 | text | 4.5:1 | 17.93:1 | OK |
| light | text-on-rail-on #171717 | bg-rail-on #ffffff | text | 4.5:1 | 17.93:1 | OK |
| light | border-interactive #8d8d8d | bg-app #f9f9f9 | ui | 3:1 | 3.15:1 | OK |
| light | focus-ring #7a7a7a | bg-app #f9f9f9 | ui | 3:1 | 4.08:1 | OK |
| light | accent #171717 | bg-app #f9f9f9 | ui | 3:1 | 17.03:1 | OK |
| light | border-interactive #8d8d8d | bg-surface #ffffff | ui | 3:1 | 3.32:1 | OK |
| light | focus-ring #7a7a7a | bg-surface #ffffff | ui | 3:1 | 4.29:1 | OK |
| light | accent #171717 | bg-surface #ffffff | ui | 3:1 | 17.93:1 | OK |
| light | border-interactive #8d8d8d | bg-subtle #fcfcfc | ui | 3:1 | 3.24:1 | OK |
| light | focus-ring #7a7a7a | bg-subtle #fcfcfc | ui | 3:1 | 4.18:1 | OK |
| light | accent #171717 | bg-subtle #fcfcfc | ui | 3:1 | 17.47:1 | OK |
| light | border-interactive #8d8d8d | bg-component #f4f4f4 | ui | 3:1 | 3.02:1 | OK |
| light | focus-ring #7a7a7a | bg-component #f4f4f4 | ui | 3:1 | 3.90:1 | OK |
| light | accent #171717 | bg-component #f4f4f4 | ui | 3:1 | 16.30:1 | OK |
| light | border-interactive #8d8d8d | bg-field #ffffff | ui | 3:1 | 3.32:1 | OK |
| light | focus-ring #7a7a7a | bg-field #ffffff | ui | 3:1 | 4.29:1 | OK |
| light | accent #171717 | bg-field #ffffff | ui | 3:1 | 17.93:1 | OK |
| light | success #1c784c | bg-app #f9f9f9 | ui | 3:1 | 5.19:1 | OK |
| light | success #1c784c | bg-surface #ffffff | ui | 3:1 | 5.47:1 | OK |
| light | success #1c784c | bg-subtle #fcfcfc | ui | 3:1 | 5.33:1 | OK |
| light | success #1c784c | bg-component #f4f4f4 | ui | 3:1 | 4.97:1 | OK |
| light | success #1c784c | bg-field #ffffff | ui | 3:1 | 5.47:1 | OK |
| light | warning #935a11 | bg-app #f9f9f9 | ui | 3:1 | 5.37:1 | OK |
| light | warning #935a11 | bg-surface #ffffff | ui | 3:1 | 5.66:1 | OK |
| light | warning #935a11 | bg-subtle #fcfcfc | ui | 3:1 | 5.52:1 | OK |
| light | warning #935a11 | bg-component #f4f4f4 | ui | 3:1 | 5.14:1 | OK |
| light | warning #935a11 | bg-field #ffffff | ui | 3:1 | 5.66:1 | OK |
| light | danger #af3d36 | bg-app #f9f9f9 | ui | 3:1 | 5.63:1 | OK |
| light | danger #af3d36 | bg-surface #ffffff | ui | 3:1 | 5.93:1 | OK |
| light | danger #af3d36 | bg-subtle #fcfcfc | ui | 3:1 | 5.78:1 | OK |
| light | danger #af3d36 | bg-component #f4f4f4 | ui | 3:1 | 5.39:1 | OK |
| light | danger #af3d36 | bg-field #ffffff | ui | 3:1 | 5.93:1 | OK |
| dark | text-primary #eeeeee | bg-app #0a0a0a | text | 4.5:1 | 17.06:1 | OK |
| dark | text-primary #eeeeee | bg-surface #111111 | text | 4.5:1 | 16.28:1 | OK |
| dark | text-primary #eeeeee | bg-subtle #171717 | text | 4.5:1 | 15.45:1 | OK |
| dark | text-primary #eeeeee | bg-component #1e1e1e | text | 4.5:1 | 14.37:1 | OK |
| dark | text-primary #eeeeee | bg-hover #1e1e1e | text | 4.5:1 | 14.37:1 | OK |
| dark | text-primary #eeeeee | bg-active #252525 | text | 4.5:1 | 13.21:1 | OK |
| dark | text-primary #eeeeee | bg-field #0a0a0a | text | 4.5:1 | 17.06:1 | OK |
| dark | text-primary #eeeeee | accent-bg #252525 | text | 4.5:1 | 13.21:1 | OK |
| dark | text-secondary #b0b0b0 | bg-app #0a0a0a | text | 4.5:1 | 9.13:1 | OK |
| dark | text-secondary #b0b0b0 | bg-surface #111111 | text | 4.5:1 | 8.71:1 | OK |
| dark | text-secondary #b0b0b0 | bg-subtle #171717 | text | 4.5:1 | 8.27:1 | OK |
| dark | text-secondary #b0b0b0 | bg-component #1e1e1e | text | 4.5:1 | 7.69:1 | OK |
| dark | text-secondary #b0b0b0 | bg-hover #1e1e1e | text | 4.5:1 | 7.69:1 | OK |
| dark | text-secondary #b0b0b0 | bg-active #252525 | text | 4.5:1 | 7.07:1 | OK |
| dark | text-secondary #b0b0b0 | bg-field #0a0a0a | text | 4.5:1 | 9.13:1 | OK |
| dark | text-secondary #b0b0b0 | accent-bg #252525 | text | 4.5:1 | 7.07:1 | OK |
| dark | text-tertiary #8c8c8c | bg-app #0a0a0a | text | 4.5:1 | 5.89:1 | OK |
| dark | text-tertiary #8c8c8c | bg-surface #111111 | text | 4.5:1 | 5.62:1 | OK |
| dark | text-tertiary #8c8c8c | bg-subtle #171717 | text | 4.5:1 | 5.33:1 | OK |
| dark | text-tertiary #8c8c8c | bg-component #1e1e1e | text | 4.5:1 | 4.96:1 | OK |
| dark | text-tertiary #8c8c8c | bg-hover #1e1e1e | text | 4.5:1 | 4.96:1 | OK |
| dark | text-tertiary #8c8c8c | bg-active #252525 | text | 4.5:1 | 4.56:1 | OK |
| dark | text-tertiary #8c8c8c | bg-field #0a0a0a | text | 4.5:1 | 5.89:1 | OK |
| dark | text-tertiary #8c8c8c | accent-bg #252525 | text | 4.5:1 | 4.56:1 | OK |
| dark | accent-text #eeeeee | bg-surface #111111 | text | 4.5:1 | 16.28:1 | OK |
| dark | accent-text #eeeeee | bg-app #0a0a0a | text | 4.5:1 | 17.06:1 | OK |
| dark | accent-text #eeeeee | bg-subtle #171717 | text | 4.5:1 | 15.45:1 | OK |
| dark | accent-text #eeeeee | bg-component #1e1e1e | text | 4.5:1 | 14.37:1 | OK |
| dark | accent-text #eeeeee | accent-bg #252525 | text | 4.5:1 | 13.21:1 | OK |
| dark | accent-text #eeeeee | accent-bg-strong #2b2b2b | text | 4.5:1 | 12.20:1 | OK |
| dark | text-on-accent #0a0a0a | accent #eeeeee | text | 4.5:1 | 17.06:1 | OK |
| dark | text-on-accent #0a0a0a | accent-hover #d1d1d1 | text | 4.5:1 | 12.96:1 | OK |
| dark | text-on-inverse #0a0a0a | bg-inverse #eeeeee | text | 4.5:1 | 17.06:1 | OK |
| dark | success #5cca93 | success-bg #122d1f | text | 4.5:1 | 7.27:1 | OK |
| dark | success #5cca93 | bg-surface #111111 | text | 4.5:1 | 9.28:1 | OK |
| dark | success #5cca93 | bg-app #0a0a0a | text | 4.5:1 | 9.73:1 | OK |
| dark | success #5cca93 | bg-subtle #171717 | text | 4.5:1 | 8.81:1 | OK |
| dark | text-on-status #0a0a0a | success #5cca93 | text | 4.5:1 | 9.73:1 | OK |
| dark | warning #dda552 | warning-bg #312410 | text | 4.5:1 | 6.89:1 | OK |
| dark | warning #dda552 | bg-surface #111111 | text | 4.5:1 | 8.61:1 | OK |
| dark | warning #dda552 | bg-app #0a0a0a | text | 4.5:1 | 9.03:1 | OK |
| dark | warning #dda552 | bg-subtle #171717 | text | 4.5:1 | 8.18:1 | OK |
| dark | text-on-status #0a0a0a | warning #dda552 | text | 4.5:1 | 9.03:1 | OK |
| dark | danger #ff8b81 | danger-bg #3b1d1a | text | 4.5:1 | 6.73:1 | OK |
| dark | danger #ff8b81 | bg-surface #111111 | text | 4.5:1 | 8.33:1 | OK |
| dark | danger #ff8b81 | bg-app #0a0a0a | text | 4.5:1 | 8.73:1 | OK |
| dark | danger #ff8b81 | bg-subtle #171717 | text | 4.5:1 | 7.91:1 | OK |
| dark | text-on-status #0a0a0a | danger #ff8b81 | text | 4.5:1 | 8.73:1 | OK |
| dark | info #eeeeee | info-bg #1e1e1e | text | 4.5:1 | 14.37:1 | OK |
| dark | info #eeeeee | bg-surface #111111 | text | 4.5:1 | 16.28:1 | OK |
| dark | info #eeeeee | bg-app #0a0a0a | text | 4.5:1 | 17.06:1 | OK |
| dark | info #eeeeee | bg-subtle #171717 | text | 4.5:1 | 15.45:1 | OK |
| dark | text-on-cat #0a0a0a | cat-blue #6388b9 | text | 4.5:1 | 5.42:1 | OK |
| dark | cat-blue #6388b9 | bg-surface #111111 | graphic | 3:1 | 5.17:1 | OK |
| dark | cat-blue #6388b9 | bg-app #0a0a0a | graphic | 3:1 | 5.42:1 | OK |
| dark | text-on-cat #0a0a0a | cat-teal #539296 | text | 4.5:1 | 5.58:1 | OK |
| dark | cat-teal #539296 | bg-surface #111111 | graphic | 3:1 | 5.32:1 | OK |
| dark | cat-teal #539296 | bg-app #0a0a0a | graphic | 3:1 | 5.58:1 | OK |
| dark | text-on-cat #0a0a0a | cat-purple #8f79b7 | text | 4.5:1 | 5.27:1 | OK |
| dark | cat-purple #8f79b7 | bg-surface #111111 | graphic | 3:1 | 5.02:1 | OK |
| dark | cat-purple #8f79b7 | bg-app #0a0a0a | graphic | 3:1 | 5.27:1 | OK |
| dark | text-on-cat #0a0a0a | cat-green #62946c | text | 4.5:1 | 5.63:1 | OK |
| dark | cat-green #62946c | bg-surface #111111 | graphic | 3:1 | 5.37:1 | OK |
| dark | cat-green #62946c | bg-app #0a0a0a | graphic | 3:1 | 5.63:1 | OK |
| dark | text-on-cat #0a0a0a | cat-crimson #b66f75 | text | 4.5:1 | 5.20:1 | OK |
| dark | cat-crimson #b66f75 | bg-surface #111111 | graphic | 3:1 | 4.96:1 | OK |
| dark | cat-crimson #b66f75 | bg-app #0a0a0a | graphic | 3:1 | 5.20:1 | OK |
| dark | text-on-cat #0a0a0a | cat-orange #ae7853 | text | 4.5:1 | 5.29:1 | OK |
| dark | cat-orange #ae7853 | bg-surface #111111 | graphic | 3:1 | 5.05:1 | OK |
| dark | cat-orange #ae7853 | bg-app #0a0a0a | graphic | 3:1 | 5.29:1 | OK |
| dark | text-on-cat #0a0a0a | cat-indigo #7581bf | text | 4.5:1 | 5.33:1 | OK |
| dark | cat-indigo #7581bf | bg-surface #111111 | graphic | 3:1 | 5.08:1 | OK |
| dark | cat-indigo #7581bf | bg-app #0a0a0a | graphic | 3:1 | 5.33:1 | OK |
| dark | text-on-cat #0a0a0a | cat-magenta #ad7093 | text | 4.5:1 | 5.20:1 | OK |
| dark | cat-magenta #ad7093 | bg-surface #111111 | graphic | 3:1 | 4.96:1 | OK |
| dark | cat-magenta #ad7093 | bg-app #0a0a0a | graphic | 3:1 | 5.20:1 | OK |
| dark | text-on-cat #0a0a0a | cat-wine #d597a0 | text | 4.5:1 | 8.26:1 | OK |
| dark | cat-wine #d597a0 | bg-surface #111111 | graphic | 3:1 | 7.88:1 | OK |
| dark | cat-wine #d597a0 | bg-app #0a0a0a | graphic | 3:1 | 8.26:1 | OK |
| dark | m-get #6388b9 | bg-surface #111111 | graphic | 3:1 | 5.17:1 | OK |
| dark | m-post #62946c | bg-surface #111111 | graphic | 3:1 | 5.37:1 | OK |
| dark | m-put #ae7853 | bg-surface #111111 | graphic | 3:1 | 5.05:1 | OK |
| dark | m-del #b66f75 | bg-surface #111111 | graphic | 3:1 | 4.96:1 | OK |
| dark | cat-whitebox-text #141a21 | cat-whitebox #f6f8fb | text | 4.5:1 | 16.46:1 | OK |
| dark | cat-blackbox-text #ffffff | cat-blackbox #131a22 | text | 4.5:1 | 17.52:1 | OK |
| dark | cat-greybox-text #10161d | cat-greybox #98a4b1 | text | 4.5:1 | 7.17:1 | OK |
| dark | cat-root-text #0a0a0a | cat-root #eeeeee | text | 4.5:1 | 17.06:1 | OK |
| dark | cat-cyan-text #0a0a0a | cat-cyan #acdae6 | text | 4.5:1 | 13.13:1 | OK |
| dark | cat-cyan-border #0a96af | bg-surface #111111 | graphic | 3:1 | 5.39:1 | OK |
| dark | text-on-rail #ffffff | bg-rail #0a0a0a | text | 4.5:1 | 19.80:1 | OK |
| dark | text-on-rail-on #eeeeee | bg-rail-on #252525 | text | 4.5:1 | 13.21:1 | OK |
| dark | border-interactive #696969 | bg-app #0a0a0a | ui | 3:1 | 3.61:1 | OK |
| dark | focus-ring #808080 | bg-app #0a0a0a | ui | 3:1 | 5.01:1 | OK |
| dark | accent #eeeeee | bg-app #0a0a0a | ui | 3:1 | 17.06:1 | OK |
| dark | border-interactive #696969 | bg-surface #111111 | ui | 3:1 | 3.44:1 | OK |
| dark | focus-ring #808080 | bg-surface #111111 | ui | 3:1 | 4.78:1 | OK |
| dark | accent #eeeeee | bg-surface #111111 | ui | 3:1 | 16.28:1 | OK |
| dark | border-interactive #696969 | bg-subtle #171717 | ui | 3:1 | 3.27:1 | OK |
| dark | focus-ring #808080 | bg-subtle #171717 | ui | 3:1 | 4.54:1 | OK |
| dark | accent #eeeeee | bg-subtle #171717 | ui | 3:1 | 15.45:1 | OK |
| dark | border-interactive #696969 | bg-component #1e1e1e | ui | 3:1 | 3.04:1 | OK |
| dark | focus-ring #808080 | bg-component #1e1e1e | ui | 3:1 | 4.22:1 | OK |
| dark | accent #eeeeee | bg-component #1e1e1e | ui | 3:1 | 14.37:1 | OK |
| dark | border-interactive #696969 | bg-field #0a0a0a | ui | 3:1 | 3.61:1 | OK |
| dark | focus-ring #808080 | bg-field #0a0a0a | ui | 3:1 | 5.01:1 | OK |
| dark | accent #eeeeee | bg-field #0a0a0a | ui | 3:1 | 17.06:1 | OK |
| dark | success #5cca93 | bg-app #0a0a0a | ui | 3:1 | 9.73:1 | OK |
| dark | success #5cca93 | bg-surface #111111 | ui | 3:1 | 9.28:1 | OK |
| dark | success #5cca93 | bg-subtle #171717 | ui | 3:1 | 8.81:1 | OK |
| dark | success #5cca93 | bg-component #1e1e1e | ui | 3:1 | 8.20:1 | OK |
| dark | success #5cca93 | bg-field #0a0a0a | ui | 3:1 | 9.73:1 | OK |
| dark | warning #dda552 | bg-app #0a0a0a | ui | 3:1 | 9.03:1 | OK |
| dark | warning #dda552 | bg-surface #111111 | ui | 3:1 | 8.61:1 | OK |
| dark | warning #dda552 | bg-subtle #171717 | ui | 3:1 | 8.18:1 | OK |
| dark | warning #dda552 | bg-component #1e1e1e | ui | 3:1 | 7.60:1 | OK |
| dark | warning #dda552 | bg-field #0a0a0a | ui | 3:1 | 9.03:1 | OK |
| dark | danger #ff8b81 | bg-app #0a0a0a | ui | 3:1 | 8.73:1 | OK |
| dark | danger #ff8b81 | bg-surface #111111 | ui | 3:1 | 8.33:1 | OK |
| dark | danger #ff8b81 | bg-subtle #171717 | ui | 3:1 | 7.91:1 | OK |
| dark | danger #ff8b81 | bg-component #1e1e1e | ui | 3:1 | 7.35:1 | OK |
| dark | danger #ff8b81 | bg-field #0a0a0a | ui | 3:1 | 8.73:1 | OK |
242 par; 0 błędów. Minimum — light: tekst 4.52, UI 3.02; dark: tekst 4.56, UI 3.04.
