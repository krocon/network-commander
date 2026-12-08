> [English](../themes.md) · [Deutsch](../de/themes.md) · [Français](../fr/themes.md) · [Español](../es/themes.md) · **[Polski](themes.md)** · [Русский](../ru/themes.md)

# Schematy kolorów

Przejęte z log-commander (tam Prompt 020), dostosowane do zestawu tokenów tej aplikacji.

## Budowa

- `src/styles.scss` jest jedynym miejscem definicji kolorów. Bloki `/* @theme dark */ … /* @end */` oraz
  `/* @theme light */ … /* @end */` definiują każdy token w formacie `#rrggbb`.
- `src/app/core/theme/tokens.ts` stanowi katalog tokenów: schemat może ustawiać wyłącznie tokeny z tej listy.
- `src/app/core/theme/themes/*.json` zawiera definicje schematów. `dark.json` i `light.json` odpowiadają blokom z
  `styles.scss` (generowanym przez `pnpm contrast -- --write-base`), a wszystkie pozostałe przechowują jedynie różnice
  względem swojej jasnej lub ciemnej bazy.
- `ThemeService` wpisuje te nadpisania inline na elemencie `<html>`, a także ustawia `data-theme`, `color-scheme` i
  ramę okna. Schematy trafiają do leniwie ładowanego pakietu (lazy chunk); `dark` i `light` nie wymagają dodatkowego
  ładowania.

## Tokeny

| Grupa | Tokeny |
|---|---|
| Powierzchnie | `--bg-app`, `--bg-panel`, `--bg-raised`, `--bg-hover`, `--border` |
| Tekst | `--text`, `--text-dim` |
| Akcent i status | `--accent`, `--accent-text`, `--danger`, `--ok`, `--warn`, `--info` |
| Zaznaczenie | `--row-selected` |
| Separator | `--splitter-bg`, `--splitter-grip`, `--splitter-hover-bg` |
| Czcionki | `--font-ui`, `--font-mono` |

Stany urządzeń i narzędzi korzystają z aliasów poza blokami motywów: `--status-online` (`--ok`), `--status-offline`
(`--danger`), `--status-warning` (`--warn`), `--status-unknown` (`--text-dim`). Stan nigdy nie jest przekazywany
wyłącznie kolorem — zawsze towarzyszy mu tekst.

Kropka statusu ping na liście urządzeń używa `--ok` i `--danger`; oba kolory są sprawdzane względem `--bg-app` jako
grafika (3:1), a `--warn` dodatkowo jako tekst (4,5:1), ponieważ ostrzeżenia są wyświetlane w tym kolorze.

## Nowy token

1. Dodać go jako `#rrggbb` w obu blokach `@theme` w `styles.scss`.
2. Dodać go do katalogu w `tokens.ts`.
3. Jeśli dotyczy tekstu lub elementu interfejsu: dopisać parę w `contrast-pairs.json` (tekst 4,5, grafika 3).
4. Uruchomić `pnpm contrast -- --write-base`, a następnie `pnpm contrast`.

## Pochodzenie schematów

15 schematów poza Ciemnym i Jasnym pochodzi z log-commander (wywodzą się tam z files-and-folders oraz editlicious,
licencja MIT) i zostało zredukowanych do powyższego zestawu tokenów; `--warn` i `--info` pochodzą z tamtejszych
`--lv-warn-fg` oraz `--lv-debug-fg`.
