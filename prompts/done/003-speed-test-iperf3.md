# Prompt 003: Speed Test – iPerf3-Integration, Chart-Komponente, Live-Diagramme & Historie

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/003-speed-test-iperf3.md` aus.“
> Phase 3a aus `prompts/000-network-commander-prompt.md` (Abschnitt 7, 14, 15, 20).
> Voraussetzung: Phase 1 (Grundgerüst) ist umgesetzt; idealerweise `001` wegen `ProcessInfo.progress`.
> **Phase 1 enthält einen kurzen Spike mit Halt 🛑** (Auswahl & Integration der gemeinsamen Diagramm-Bibliothek).
> Nach Abschluss: Prompt und `003-speed-test-iperf3.design.md` nach `prompts/done/` verschieben.

## Ziel

Das Modul **Speed Test** integriert **iPerf3** für TCP- und UDP-Durchsatzmessungen (Client, lokaler Server, Reverse und
Bidirectional), zeigt während des laufenden Tests Live-Diagramme für Bandbreite, Jitter, Paketverlust und TCP
Retransmissions, speichert alle Ergebnisse und Testprofile in SQLite und exportiert Messungen als CSV oder JSON.
Gleichzeitig entsteht eine wiederverwendbare, Theme-fähige Diagramm-Komponente (`shared/chart/`), die in Phase 4, 5, 7
und im Dashboard genutzt wird.

## Entscheidungen

| Thema | Entscheidung / Empfehlung | Warum |
|---|---|---|
| Diagramm-Bibliothek | Empfehlung aus Abschnitt 20: **Apache ECharts** (Tree-Shaking über `echarts/core`, nur benötigte Charts/Komponenten, per `import()` lazy geladen) | Deckt alle benötigten Typen ab (Linie, Fläche, Balken, Kreis, Scatter, Zoom/Brush für Zeitbereichsauswahl in Phase 4 & 5). Im Spike gegen Bundle-Größe, CSP und Theme-Wechsel prüfen. |
| Live-Daten von iPerf3 | iPerf3 ≥ 3.16: `--json-stream` (JSON je Intervall); ältere Versionen: Intervall-Textzeilen mit `--forceflush` und `-f b` (Bits/s) live parsen + Endzusammenfassung | Funktioniert auf jeder installierten iPerf3-Version live, nicht erst nach Testende. |
| Lokaler Server-Modus | Standard-Bind auf `127.0.0.1` (Port 5201); Lauschen auf `0.0.0.0` / `::` nur mit expliziter Wahl und Warnhinweis | Sicherheit (Abschnitt 15): kein versehentlich offener Port im LAN. Läuft über `ProcessManager`, endet sauber beim Stoppen/Schließen der App. |
| Chart-Farben | Neue semantische Chart-Tokens (`--chart-1` .. `--chart-6`) in `src/styles.scss` für dark und light, geprüft mit `pnpm contrast` | Alle Diagramme passen zu allen 17 Farbschemata und reagieren sofort auf Theme-Wechsel. |

## Phase 1: Spike für `shared/chart/`, dann anhalten 🛑

Auf einem Branch prüfen und als `prompts/003-speed-test-iperf3.design.md` festhalten:

1. **Apache ECharts (`echarts/core` mit Canvas-Renderer):**
   - Lazy-Chunk-Größe (`pnpm build`) mit `LineChart`, `BarChart`, `PieChart`, `GridComponent`, `TooltipComponent`,
     `LegendComponent`, `DataZoomComponent`.
   - CSP-Prüfung: funktioniert ECharts mit der bestehenden CSP (`script-src 'self' 'wasm-unsafe-eval'`, kein `unsafe-eval`)
     in Tauri?
   - Zoneless & Signals: `ResizeObserver`, Theme-Wechsel (CSS-Variablen neu auslesen), sauberes `dispose()` bei Destroy,
     Tastatur-/Screenreader-Zugang (z. B. Datentabelle oder `aria-label` + Werte im Tooltip).
2. **Chart-Palette:** 6 Serienfarben für dark und light definieren und Kontrast gegen `--bg` / `--bg-surface` mit
   `pnpm contrast` belegen.
3. **iPerf3-Vertrag:** Exakte DTOs, Commands, Events und Umgang mit älteren iPerf3-Versionen (< 3.16 ohne `--json-stream`).

**Danach anhalten und Entscheidung einholen.**

## Backend (nach Freigabe)

1. **`services/iperf_service.rs` (frei von Tauri):**
   - Typisierte `SpeedTestConfig`:
     - `mode`: `TcpClient`, `UdpClient`, `Reverse`, `Bidirectional` (zusätzlich Server-Start `TcpServer` / `UdpServer`, bei
       iPerf3 lauscht `-s` für TCP und UDP gemeinsam; UI stellt Modus klar dar)
     - `serverAddress: String` (Host/IP, streng validiert, kein führendes `-`), `port: u16` (1..=65535, Standard 5201)
     - `protocol`: `Tcp` | `Udp`, `ipVersion`: `Auto` | `Ipv4` | `Ipv6`
     - `durationSecs: u32` (1..=3600, Standard 10), `intervalSecs: f32` (0.1..=60.0, Standard 1.0)
     - `parallelStreams: u16` (1..=128, Standard 1)
     - `targetBandwidthMbps: Option<f64>` (`-b`, bei UDP sinnvoll begrenzt), `tcpMss: Option<u32>` (`-M`),
       `windowSizeKb: Option<u32>` (`-w`), `dscp: Option<u8>` (`--dscp`, 0..=63)
     - `label: Option<String>`, `location: Option<String>`
   - Argumente strikt aus `SpeedTestConfig` bauen; Pfad über `ToolService::resolve(ToolId::Iperf3)`.
   - **Live-Parser (`services/iperf_parser.rs`):**
     - Unterstützt `--json-stream` (ab Version 3.16 aus `ToolService` erkannt) **und** reguläre iPerf3-Zeilenausgabe
       (`--forceflush`, `-i`, `-f b`) als Fallback.
     - Extrahiert je Intervall: `second`, `direction` (`upload`/`download`), `bitsPerSec`, `bytes`, `retransmits` (TCP),
       `jitterMs` (UDP), `lostPackets` (UDP), `totalPackets` (UDP), `lostPercent` (UDP).
     - Extrahiert Zusammenfassung: Download/Upload/Average/Max/Min Throughput, UDP Jitter, UDP Packet Loss, TCP
       Retransmissions, Transfer Size, Test Duration.
   - Emittiert `iperf://interval` (Live-Punkt, gebündelt max. alle 100 ms) und `iperf://state` (Start, Ende, Fehler).
   - **Lokaler Server:** `iperf_server_start(bind_address, port, one_off)` / `iperf_server_stop(process_id)` über
     `ProcessManager`.
2. **SQLite-Migration (`storage_service.rs`, nächste `user_version`):**
   - `speed_tests` (`id`, `label`, `location`, `mode`, `protocol`, `server_address`, `port`, `config_json`, `status`,
     `started_at`, `finished_at`, `duration_secs`, `download_bps`, `upload_bps`, `avg_bps`, `max_bps`, `min_bps`,
     `jitter_ms`, `packet_loss_pct`, `retransmits`, `transfer_bytes`, `error`)
   - `speed_test_intervals` (`id`, `test_id`, `seq`, `start_sec`, `end_sec`, `direction`, `bps`, `bytes`, `retransmits`,
     `jitter_ms`, `lost_packets`, `total_packets`)
   - `speed_test_profiles` (`id`, `name`, `config_json`, `created_at`, `updated_at`)
3. **Export & Berichte:**
   - `iperf_export(test_ids, format: Csv | Json, target_path)` schreibt über nativen Speicherdialog direkt in Rust
     (RFC-4180-CSV mit Intervallen oder Zusammenfassung, strukturiertes JSON).
4. **Commands (`commands/iperf.rs`) und `EventLog`:**
   - `iperf_start`, `iperf_stop`, `iperf_server_start`, `iperf_server_stop`, `iperf_list`, `iperf_detail(test_id)`,
     `iperf_delete(test_id)`, `iperf_export`, `iperf_profiles_list`, `iperf_profile_save`, `iperf_profile_delete`.
   - `EventLog`: `speed_test_finished`, `speed_test_failed`.

## Frontend (nach Freigabe)

1. **Gemeinsame Diagramm-Komponente (`src/app/shared/chart/`):**
   - `ChartComponent` (Standalone, `OnPush`, lädt ECharts lazy per `import()`), liest Theme-Tokens (`--chart-*`,
     `--text`, `--text-dim`, `--border`, `--bg-surface`) bei Init und Theme-Wechsel neu, unterstützt Zoom/Brush-Events
     für spätere Module.
   - Einheitliche Einheiten-Formatierung (`Mbit/s` ↔ `Gbit/s`, `ms`, `%`, `MB`/`GB`) in `shared/format.ts` mit Spec.
2. **Store & API (`core/models/iperf.models.ts`, `core/api/backend-api.ts`, `features/speed-test/speed-test.store.ts`):**
   - Signals für laufenden Test, Live-Intervallpunkte, laufenden lokalen Server, Historie, Profile, Auswahl.
3. **Seite `features/speed-test/speed-test.page.ts`:**
   - **Fehlt iPerf3:** Klare Statuskarte mit Link zu `Tools & Integrations`.
   - **Testkonfigurator:** Modus-Auswahl (Client / Reverse / Bidirectional / Lokaler Server), Serveradresse, Port,
     Protokoll (TCP/UDP), Dauer, Intervall, Parallele Streams, Zielbandbreite / UDP-Limit, TCP MSS, Window Size, DSCP/QoS,
     IPv4/IPv6, Profil laden/speichern.
   - **Live-Ansicht & KPI-Karten:** Aktuelle/mittlere/max/min Bandbreite (Upload & Download getrennt bei Bidirectional),
     UDP Jitter & Packet Loss, TCP Retransmissions, Transfergröße, Dauer.
   - **Live-Diagramm (`app-chart`):** Zeitverlauf der Bandbreite (Mbit/s oder Gbit/s automatisch skaliert), umschaltbar
     bzw. zweite Achse für Jitter / Packet Loss (UDP) und Retransmissions (TCP).
   - **Testhistorie (`app-data-table`):** Alle gespeicherten Messungen, Klick öffnet gespeichertes Diagramm & Messwerte,
     Export als CSV/JSON, Löschen.
4. **Aktivierung & Dashboard-Anbindung:**
   - `app.routes.ts` und `nav-items.ts` (`ready: true`).
   - `DashboardPage` zeigt letzten gemessenen Durchsatz, sobald Messungen existieren.

## Fallen

- **iPerf3-Versionen:** `--json-stream` gibt es erst seit iPerf3 3.16; macOS/Linux-Paketquellen liefern teils 3.12–3.15.
  Beide Pfade im Parser testen!
- **UDP ohne `-b`:** iPerf3 nutzt bei UDP standardmäßig nur 1 Mbit/s. Im Konfigurator transparent anzeigen, damit Nutzer
  nicht überrascht sind.
- **Bidirectional (`--bidir`):** Liefert je Intervall getrennte TX- und RX-Werte; beide sauber als Upload- und
  Download-Serie darstellen, nicht vermischen.
- **Lokaler Server + Firewall:** macOS/Windows fragen beim ersten Lauschen nach Firewall-Freigabe; im README erwähnen.

## Tests

- **Rust, rein:** `iperf_service` Validierung (Adressen, Ports, Grenzen, DSCP, IPv6, Ablehnung von Flags), `iperf_parser`
  mit echten Fixtures für TCP, UDP, Reverse, Bidirectional, `--json-stream` **und** Text-Fallback, Fehlerausgaben
  (`unable to connect to server`).
- **Rust, Integration:** Fake-`iperf3`-Skript sendet gestaffelte Intervalle über `ProcessManager`, Events kommen an,
  Ergebnis landet in SQLite, Abbruch per `iperf_stop`, CSV/JSON-Export mit Umlauten und leeren Feldern.
- **Vitest:** `speed-test-logic.spec.ts` (Einheiten Mbit/s ↔ Gbit/s, Aggregation Min/Max/Avg, Chart-Daten-Mapping),
  `speed-test.store.spec.ts` mit `FakeBackendApi`.

## Nicht in diesem Prompt

Wiederkehrende / zeitgesteuerte Speed-Tests, Testreihen, Standortvergleiche und Langzeit-Trend-Ansicht (Prompt `004`),
PDF-Berichte (Prompt `012`).

## Fertig, wenn

- [ ] Design-Dokument (`003-speed-test-iperf3.design.md`) freigegeben 🛑
- [ ] `shared/chart/` lädt lazy, reagiert auf Theme-Wechsel, `pnpm contrast` grün
- [ ] TCP, UDP, Reverse, Bidirectional und lokaler Server funktionieren (und Server lauscht standardmäßig nur lokal)
- [ ] Live-Diagramm aktualisiert während des Tests flüssig ohne UI-Ruckler
- [ ] Historie in SQLite, Testprofile, CSV-/JSON-Export funktionieren
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt (`docs/themes.md`, `CLAUDE.md`, `README.md`)

Kein Commit ohne Rückfrage.
