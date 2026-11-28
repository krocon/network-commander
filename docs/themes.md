# Farbschemata

Übernommen aus log-commander (dort Prompt 020), mit dem Token-Satz dieser App.

## Aufbau

- `src/styles.scss` ist die einzige Stelle für Farben. Die Blöcke `/* @theme dark */ … /* @end */` und
  `/* @theme light */ … /* @end */` definieren jedes Token als `#rrggbb`.
- `src/app/core/theme/tokens.ts` ist der Katalog: nur diese Tokens darf ein Schema setzen.
- `src/app/core/theme/themes/*.json` sind die Schemata. `dark.json` und `light.json` sind die Blöcke aus `styles.scss`
  (erzeugt mit `pnpm contrast -- --write-base`), alle anderen enthalten nur die Abweichungen von der Basis ihrer
  Helligkeit.
- `ThemeService` setzt die Abweichungen inline auf `<html>`, dazu `data-theme`, `color-scheme` und den Fensterrahmen.
  Die Schemata sind ein Lazy-Chunk; dark und light brauchen nichts nachzuladen.

## Tokens

| Gruppe | Tokens |
|---|---|
| Flächen | `--bg-app`, `--bg-panel`, `--bg-raised`, `--bg-hover`, `--border` |
| Text | `--text`, `--text-dim` |
| Akzent und Status | `--accent`, `--accent-text`, `--danger`, `--ok`, `--warn`, `--info` |
| Auswahl | `--row-selected` |
| Splitter | `--splitter-bg`, `--splitter-grip`, `--splitter-hover-bg` |
| Diagramme | `--chart-1` … `--chart-8`, `--chart-grid` (gelesen von `shared/chart/` bei jedem Schemawechsel) |
| Protokolle | `--proto-tcp`, `--proto-udp`, `--proto-dns`, `--proto-http`, `--proto-tls`, `--proto-arp`, `--proto-icmp`, `--proto-err` (Text auf `--bg-app`, 4,5:1) |
| Schrift | `--font-ui`, `--font-mono` |

Zustände von Geräten und Werkzeugen nutzen Aliase außerhalb der Blöcke: `--status-online` (`--ok`),
`--status-offline` (`--danger`), `--status-warning` (`--warn`), `--status-unknown` (`--text-dim`). Zustand wird nie
nur über Farbe gezeigt, immer auch als Text.

Diagramme (`app-chart`, Apache ECharts) bekommen keine Farben von den Seiten: `chart-logic.ts` liest die Tokens oben
aus den berechneten Styles. `--chart-1` … `--chart-6` sind gegen `--bg-panel` als Grafik (3:1) geprüft, `--warn`
zusätzlich als Text (4,5:1), weil Hinweise in Warnfarbe geschrieben werden.

## Neues Token

1. In beiden `@theme`-Blöcken von `styles.scss` als `#rrggbb` eintragen.
2. In `tokens.ts` in den Katalog aufnehmen.
3. Wo es Text oder ein Bedienelement trägt: Paar in `contrast-pairs.json` (Text 4.5, Grafik 3).
4. `pnpm contrast -- --write-base`, dann `pnpm contrast`.

## Herkunft der Schemata

Die 15 Schemata neben Dunkel und Hell stammen aus log-commander (dort aus files-and-folders und editlicious
abgeleitet, MIT) und wurden auf den Token-Satz oben reduziert; `--warn` und `--info` kommen aus deren
`--lv-warn-fg` und `--lv-debug-fg`.
