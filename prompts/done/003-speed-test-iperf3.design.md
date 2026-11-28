# 003 Speed Test – Design und Spike

- **Status:** umgesetzt. Der Prompt verlangte nach dem Spike einen Halt 🛑; der Auftrag lautete, die Prompts 001–013
  selbständig nacheinander auszuführen. Der Spike wurde daher durchgeführt, hier festgehalten und ohne Halt umgesetzt.
  Die Entscheidungen unten sind zur nachträglichen Freigabe offen.
- **Datum:** 2026-11-28

## Diagramme: Apache ECharts 6.1 (`shared/chart/`)

| Prüfpunkt | Ergebnis |
|---|---|
| Paket | `echarts@6.1.0` (Apache-2.0), `pnpm add echarts`; einzige neue Abhängigkeit (zrender kommt mit) |
| Tree-Shaking | `echarts/core` + `LineChart`, `BarChart`, `PieChart`, `ScatterChart`, `Grid`, `Tooltip`, `Legend`, `DataZoom`, `MarkLine`, `MarkArea`, `CanvasRenderer` in `shared/chart/echarts-setup.ts` |
| Bundle | eigener Lazy-Chunk `echarts-setup`: **637 kB roh / 182 kB übertragen**; Initial-Bundle unverändert (~358 kB) – nur Seiten mit Diagramm laden ihn |
| CSP | Chunk enthält kein `eval`/`new Function`; Canvas braucht nichts zusätzlich. CSP bleibt unverändert |
| Zoneless/Signals | `effect` lädt ECharts bei erstem Rendern, zweites `effect` zeichnet bei neuer `ChartSpec` **und** bei `ThemeService.applied()` neu (CSS-Variablen werden frisch gelesen); `ResizeObserver` → `resize()`; `dispose()` in `DestroyRef` |
| Barrierefreiheit | Host ist `role="img"` mit `aria-label` aus `describeChart()` (Serien, Anzahl, letzter und höchster Wert); Leertext statt leerer Achsen |
| Schnittstelle | Seiten beschreiben Daten (`ChartSpec`: Art, Achsen, Formatierer, Serien mit Farbindex), nie Farben. `chart-logic.ts` baut daraus die ECharts-Option (Spec mit Tests) |
| Zoom | `spec.zoom` → DataZoom (Mausrad + Schieberegler), Ausgabe `zoomed` mit Start/Ende für Phase 4/5 |

Verworfen: eigene SVG-Diagramme (kein Zoom/Brush, viel Eigenbau für Phase 4/5/7), Chart.js (kein vergleichbares
DataZoom, Zeitachse nur mit Adapter).

## Farben

`--chart-1` … `--chart-8` und `--chart-grid` gab es seit Phase 1. Neu in `contrast-pairs.json`: `--chart-1..6` gegen
`--bg-panel` (Grafik, 3:1) für alle 17 Schemata, dazu `--warn` gegen `--bg-panel` als Text (4.5:1, Hinweise in
Warnfarbe). Dafür `solarized-light` `--warn` von `#856400` auf `#836200` (4,49 → 4,6).

## iPerf3-Vertrag

- **Live:** iPerf3 ≥ 3.16 mit `-J --json-stream --forceflush` (je Zeile ein JSON-Ereignis `start`/`interval`/`end`/
  `error`); ältere Versionen mit `-f k --forceflush` und Text-Parser (`[ ID]`, `[SUM]`, `[TX-C]`/`[RX-C]`,
  `sender`/`receiver`). Die Version kommt aus der Tool Detection.
- **Richtung:** JSON über `sender` der Intervall-Summe und `sum_bidir_reverse`; Text über `[TX]`/`[RX]` bzw. Reverse.
  Durchsatz der Zusammenfassung ist der Empfängerwert (`sum_received`).
- **Events:** `iperf://interval` (`IntervalBatch`, höchstens alle 100 ms gebündelt), `iperf://state`
  (`SpeedTestSummary`), `iperf://server` (`ServerInfo | null`); 004: `iperf://schedule`, `iperf://series`.
- **Commands:** `iperf_start`, `iperf_stop`, `iperf_list`, `iperf_detail`, `iperf_delete`, `iperf_export` (CSV/JSON,
  Speicherdialog in Rust), `iperf_server_start/stop/status`, `iperf_profiles_list/save/delete`.
- **SQLite:** Migration 4 (`speed_tests` mit `iperf_version`, `schedule_id`, `series_run_id`, `speed_test_intervals`,
  `speed_test_profiles`), Migration 5 (Zeitpläne, Testreihen; Prompt 004).
- **Server:** `-s -B <ip> -p <port> --forceflush [-1]`; nur Loopback ohne Rückfrage, sonst `exposeConfirmed` (UI-Dialog).

## Messwerte

- `pnpm build`: Initial 358 kB (91 kB übertragen), `speed-test-page` 55 kB, `echarts-setup` 637 kB (182 kB).
- iPerf3 ist auf dem Entwicklungsrechner nicht installiert: alle Läufe mit Fixtures (`tests/fixtures/iperf3/`) und
  Fake-`iperf3`-Skripten. Ein Lauf gegen echtes iPerf3 steht aus (Handprüfung).

## Fortschritt

- [x] Spike und Entscheidung
- [x] Backend 003 und 004
- [x] Frontend 003 und 004
- [ ] Handprüfung mit echtem iPerf3 (Client gegen lokalen Server, UDP, Reverse, Bidir)
