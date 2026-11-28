# CLAUDE.md – Network Commander

> Leitfaden für Claude (und Menschen). Netzwerk-Analyse-Suite: Tauri 2 + Angular 22 (zoneless, Signals, OnPush) + Rust.
> Vereint TShark/Wireshark, Nmap, Zabbix und iPerf3 in einer Oberfläche. Architektur und Arbeitsweise analog zu
> **log-commander** (gleicher Autor). Auftrag: `prompts/000-network-commander-prompt.md` (7 Phasen).

## Stand

**Phase 1 (Grundgerüst)**, **Network Scanner (001–002)**, **Speed Test (003–004)**, **Packet Analyzer (005–007)**,
**Network Monitoring (008–009)**, **Network Topology (010)**,
**Dashboard/Projekte/Suche (011)** und **Reports & History (012)** – alle neun Module
sind umgesetzt, dazu der **Tool-Installer (014 Backend, 015 Oberfläche in Tools & Integrations)**. `module-status` bleibt als
Rückfall für Module ohne Seite (derzeit keins). Erledigte Prompts liegen in
`prompts/done/`.

## Befehle (Root, pnpm 12, Node ≥ 22, Rust stable)

| Zweck | Befehl |
|---|---|
| App starten (Dev) | `pnpm tauri:dev` (Dev-Server Port 1470 + Fenster) |
| Nur Frontend im Browser | `pnpm start` (ohne Backend: Statusleiste meldet es, Befehle liefern `backend_unavailable`) |
| Frontend-Tests | `pnpm test` (Vitest + jsdom über `ng test`) |
| Lint / Format | `pnpm lint`, `pnpm format`, `pnpm format:check` |
| Rust | `pnpm rust:fmt`, `pnpm rust:lint` (clippy `-D warnings`), `pnpm rust:test` |
| Kontrast WCAG AA | `pnpm contrast` (dark/light aus `src/styles.scss` und alle Schemata in `core/theme/themes/`) |
| Alles | `pnpm check` |
| Messungen (Release) | `pnpm measure` (`measure_*`-Tests: 250k Pakete, großer Scan, parallele Prozesse) |
| Wettläufe suchen | `pnpm flaky-hunt --runs 10` (`--rust` / `--web`) |
| Lizenzen Frontend | `pnpm licenses:report` (Übersicht in `NOTICE.md`) |
| Icons neu | `pnpm tauri icon src-tauri/icons/source/app-icon.svg -o src-tauri/icons` (danach `android/`, `ios/` löschen) |

## Layout

```
src/                           Angular 22 (zoneless, Signals, OnPush, Standalone, Lazy Routes)
  styles.scss                  Design-Tokens dark/light (einzige Stelle für Farben), Blöcke @theme … @end prüft
                               check-contrast; Zuordnung der GuiExpert-Table-Variablen auf die Tokens
  app/app.ts                   Shell: Sidebar, Toolbar, Seite, rechtes Panel, Prozess-Panel, Statusleiste; startet die
                               Stores und registriert die Handler aller Aktionen
  app/app.routes.ts            eine Lazy-Route je Modul aus NAV_ITEMS; Module ohne Seite → module-status
  app/core/backend/            call.ts (einzige Stelle mit invoke()), events.ts (einzige Stelle mit listen())
  app/core/api/backend-api.ts  BackendApi: alle Commands und Events, typisiert; Tests: src/testing/fake-backend-api.ts
  app/core/errors/             AppError (Codes = Rust error.rs), Texte
  app/core/models/             DTOs (= Rust models.rs)
  app/core/settings/           SettingsService (ein JSON-Dokument in SQLite), reine Merge-Logik
  app/core/state/              Stores je Thema: tools, process, events, system, ui (Signals)
  app/core/actions/            action-catalog, keymap, shortcut-logic, ActionService (der eine keydown-Listener)
  app/core/navigation/         NAV_ITEMS: Module mit Phase, Werkzeugen, Aktion
  app/core/theme/              ThemeService, Katalog tokens.ts, theme-logic, color, contrast-pairs.json,
                               themes/*.json (Lazy-Chunk)
  app/features/themes/         Picker mit Vorschaubildern
  app/features/dashboard|integrations|settings|module-status/   Seiten
  app/features/integrations/   Seite (Tabelle, Detailkarte, Installer: Kopfzeilen-Button, Bestätigungsdialog, Karte
                               „Installation“, „Im Terminal installieren“), copy-button; integrations-logic
                               (TOOL_FACTS nur Fallback ohne Backend, Installer-Ableitungen, copyText)
  app/layout/                  sidebar, toolbar (+ search-logic), statusbar, process-panel (+ process-logic),
                               notification-panel
  app/features/network-scanner/  Seite, Konfigurator (scan-config, Profil-Leiste), nse-picker, Host-Detail
                               (Ports, OS, Skripte, Traceroute, Roh-XML), scan-diff, NetworkScannerStore;
                               *-logic: scanner (Formular, Prüfungen wie in Rust, Vorschau, Filter), profile,
                               nse (Schnellgruppen, Gefahren-Kategorien), scan-diff
  app/features/speed-test/     Seite (Tabs Messung, Automatisierung, Vergleich & Trends), test-config (inkl. lokaler
                               Server), automation-tab, compare-tab, SpeedTestStore; *-logic: speed-test,
                               speed-test-compare, automation
  app/features/packet-analyzer/ Seite, packet-table (eigenes AreaModel, Fenster-Cache), display-filter-bar,
                               packet-detail (Protokollbaum + Hex/ASCII), capture-stats, tcp-analysis,
                               tcp-stream-dialog; CaptureStore, AnalysisStore; *-logic: packet-table,
                               display-filter, hex-view, capture-stats, tcp-analysis
  app/features/monitoring/     Seite (Dashboard, Hosts, Discovery, Diagramme, Probleme), zabbix-servers (Karte in
                               Tools & Integrations), MonitoringStore; *-logic: monitoring, monitoring-charts,
                               monitoring-alerts
  app/features/dashboard/      Seite (Widgets, Anpassen-Modus), DashboardStore; dashboard-layout-logic (Katalog,
                               Reihenfolge, Größe), dashboard-logic (KPI-Texte, ChartSpecs, Feed-Arten)
  app/core/state/projects.store.ts  Projekte, aktives Projekt (Settings), onChange für die Listen der Module
  app/layout/projects-dialog.ts     Projekte anlegen, bearbeiten, wechseln, löschen
  app/features/reports/        Seite (Historie, Vergleiche & Entwicklung, Reports & Export), ReportsStore,
                               reports-logic; Diagramme fürs PDF über shared/chart/print.ts (Papier-Palette)
  app/features/network-topology/ Seite (Quellen, Filter, Geräteliste, Legende), topology-graph (Cytoscape lazy,
                               Sync nach id), topology-detail, TopologyStore; topology-logic (Filter, Gruppen,
                               Elemente, Stylesheet aus Tokens, blockLayout)
  app/shared/chart/            app-chart (Apache ECharts, lazy über echarts-setup.ts), chart-logic (ChartSpec → Option)
  app/shared/                  data-table (+ data-table-logic: Filter, Spaltenwahl, CSV/JSON), confirm-dialog,
                               export (Speichern-Dialog/Download), text-viewer (editlicious), icon (Lucide),
                               status-badge, splitter, format
src-tauri/src/                 Rust; nur lib.rs und commands/ kennen Tauri
  commands/                    system, tools, processes, settings, events, files (Datei-Dialoge), scanner, iperf,
                               capture (dünn)
  services/process_manager.rs  zentrale Prozessverwaltung (Start, Stop, Restart, Ausgabe, Zeitlimit)
  services/tool_service.rs     Tool Detection (PATH + übliche Ordner, eigener Pfad, Version)
  services/tool_installer.rs   Tool-Installer: Paketmanager finden, Plan (rein: `build_plan`), Whitelist, Lauf über
                               ProcessManager, Abbruch, Re-Detect; DTOs in models/installer.rs
  services/storage_service.rs  SQLite: Migrationen, settings, tool_config, events
  services/nmap_service.rs     Scanner: ScanRequest prüfen, Argumente bauen, Nmap über ProcessManager, XML mitlesen
  services/nmap_xml.rs         quick-xml-Parser für -oX (Hosts, Ports, OS, Skripte, Traceroute), Fortschritt, Rechte
  services/scan_store.rs       Migration 2: scans, scan_hosts, scan_ports; großes Roh-XML unter <app-data>/scans/
  services/nse.rs              NSE-Kategorien, die als störend gelten
  services/nmap_scripts.rs     NSE-Katalog aus dem lokalen Nmap (script.db bzw. .nse-Köpfe), Quelltext nur im Ordner
  services/nmap_profiles.rs    7 eingebaute Profile, eigene in SQLite (Migration 3), JSON- und Zenmap-.usp-Import
  services/nmap_diff.rs        Scan A gegen B: neue/weg/geänderte Hosts, Ports, Dienste, OS, MAC-Umzug
  services/neighbors.rs        ARP-Tabelle des Systems (rein: `parse_table`, `enrich`), Hersteller aus
                               `nmap-mac-prefixes`
  services/iperf_service.rs    Speed Test: Config prüfen, Argumente, iPerf3 über ProcessManager, lokaler Server, Export
  services/iperf_parser.rs     --json-stream (≥ 3.16) und Text-Fallback; Zusammenfassung (Avg/Max/Min, Jitter, Verlust)
  services/iperf_store.rs      Migration 4: speed_tests, speed_test_intervals, speed_test_profiles
  services/iperf_scheduler.rs  Migration 5: Zeitpläne und Testreihen (Automation, solange die App läuft)
  services/iperf_analytics.rs  Test A gegen B, Standort-Statistik (Median/Min/Max), Verlauf
  services/tshark_service.rs   Packet Analyzer: Interfaces, Live-Mitschnitt, Sitzungen (Tabellenzeilen, Sortier- und
                               Filter-Indizes), Paketdetail (LRU), Display-Filter, Taps, TCP-Analyse, Export
  services/tshark_parse.rs     Parser: -D, -T fields, PDML, -x, -G fields, io,phs/endpoints/conv/io,stat/plen/follow
  services/capture_store.rs    Migration 6: captures, packet_annotations
  services/secrets.rs          Secret (maskiert, wird beim Drop überschrieben), SecretStore: OS-Schlüsselbund/Speicher
  services/zabbix_client.rs    JSON-RPC-Client (reqwest rustls), Versionen, Fehler-Mapping, Host-/Kennzahlen-Mapping
  services/zabbix_service.rs   Migration 7: Server (ohne Secret), Host-Cache, gesehene Probleme; Dashboard, Verlauf,
                               Probleme, Bestätigen, Benachrichtigungs-Brücke
  services/topology_service.rs Migration 8: Positionen, manuelle Kanten, Korrekturen, Map-Links; Korrelation
                               Nmap↔Zabbix und Kanten nur aus Belegen (rein: `build`)
  services/project_service.rs  Migration 9: Projekte (Standard = 1), project_id an Scans/Tests/Captures/Kanten,
                               Zuordnung Zabbix-Server; aktives Projekt in `Storage` (filtert Listen, neue Datensätze)
  services/dashboard_service.rs KPIs, 7 Diagramme, Health Score, zuletzt verwendet (rein: `build`)
  services/search_service.rs   globale Suche (LIKE mit Escape, Projekt-Filter, 25 je Gruppe)
  services/reports_service.rs  Migration 10: reports, monitoring_snapshots, network_changes; Historie, Entwicklung,
                               ReportData (Abschnitte als Tabellen)
  services/export_service.rs   CSV/JSON/XML/PDF (krilla, Ubuntu-Schrift eingebettet), PCAPNG-Kopie, atomar, Zielschutz
  services/event_log.rs        Ereignis speichern und melden in einem Schritt
  services/mod.rs              Trait Notifier (Events ans Frontend), Recorder für Tests
  models.rs, models/*.rs       DTOs (scanner, iperf, capture, zabbix, topology, project, reports, installer),
                               AppError (error.rs)
scripts/                       check-contrast.mjs, theme-lib.mjs, flaky-hunt.mjs
docs/                          architecture.md (Schichten, Commands, Events, Schema, Sicherheit), roadmap.md, themes.md
.github/workflows/ci.yml       pnpm check auf macOS, Ubuntu, Windows (+ flaky-hunt)
```

## Entscheidungen

- **Kein Shell-Aufruf, nirgends.** Externe Programme laufen nur über `ProcessManager::spawn(ProcessSpec)`: absoluter
  Programmpfad plus Argumentliste (`tokio::process::Command`), kein `sh -c`, kein zusammengesetzter String. Das Frontend
  hat kein Command, das ein beliebiges Programm startet; `commandLine` ist nur Anzeige. Spätere Module bauen ihre
  Argumente in Rust aus geprüften, typisierten Optionen.
- **Prozessausgabe begrenzt und gebündelt:** je Prozess höchstens 5000 Zeilen / 2 MiB (ältere werden gezählt und
  verworfen), Zeile bei 16 KiB gekappt, Events `process://output` in Stapeln (256 Zeilen oder 50 ms). Das Frontend hält
  Ausgabe nur für den gewählten Prozess. Beim Beenden der App werden alle Prozesse gestoppt (`kill_on_drop` dazu).
- **Network Scanner:** Jedes Ziel (IPv4/CIDR ab /16, Bereich im letzten Oktett, IPv6 ab /112, Hostname), jede
  Portliste und jeder Ausschluss wird in `nmap_service.rs` einzeln per Whitelist geprüft und als eigenes Argument
  übergeben; ein Ziel beginnt nie mit `-`. IPv4 und IPv6 nicht gemischt (Nmap kann es nicht), IPv6 bekommt `-6`.
  `authorizedConfirmed` ist Pflicht; T4/T5, UDP/ACK/FIN/NULL/Xmas, OS-Erkennung, Netze > /22 und störende
  NSE-Kategorien verlangen `intrusiveConfirmed` (UI: Dialog). Rechte werden nie erhöht; fehlen sie, erklärt
  `nmap_xml::privilege_hint` es und die Seite bietet TCP Connect an. Nmap läuft immer mit `-v --stats-every 2s
  --noninteractive -oX -`: `--stats-every` meldet ohne Terminal nichts, daher kommt der Fortschritt aus `<taskbegin>`
  (Phase) und den fertig gemeldeten Hosts (`-v` gibt auch Hosts ohne Antwort aus) im Verhältnis zur Adresszahl.
  `ProcessManager::spawn_observed` reicht jede Zeile ungekürzt (bis 1 MiB) an den Dienst; das XML geht auf Platte
  (höchstens 64 MiB), gespeichert werden nur Hosts mit Status `up`. Roh-XML bis 256 KiB in der Zeile, sonst
  `<app-data>/scans/<id>.xml`. Beim Start werden „laufende“ Scans eines früheren App-Laufs als fehlgeschlagen markiert.
  Während des Laufs liest `follow` jeden `<hosthint>`- (nach der Host-Erkennung) und `<host>`-Block (nach dem
  Portscan des Hosts) mit (`live_host`) und hält die Online-Hosts im Speicher (`Running.hosts`, negative ids);
  `detail` und die Zahlen der Zusammenfassung zeigen sie, gespeichert wird erst am Ende. Ein gestoppter Scan behält
  die gezeigten Hosts. Das Frontend lädt nach `scanner://updated` mit geänderter Online-/Portzahl die Hosts neu
  (`LIVE_RELOAD_MS`, einmal je Schwall) und behält den gewählten Host über seine Adresse.
- **ARP-Tabelle (MAC ohne Root):** Ohne Rechte macht Nmap kein ARP, also fehlen MAC und Hersteller. Nach jedem
  IPv4-Scan liest `neighbors::read_system` die Tabelle des Systems (macOS/BSD `/usr/sbin/arp -an`, Windows
  `System32\ARP.EXE -a`, Linux `/proc/net/arp`) und `enrich` ergänzt fehlende MACs; Hersteller aus Nmaps
  `nmap-mac-prefixes` (längster Block, zufällige MACs ohne). Ein Host, den Nmap ohne Antwort meldete, wird nur dann
  `up` mit `reason = "arp-cache"`, wenn Nmap selbst kein ARP gemacht hat (kein Host mit MAC); nie Adressen außerhalb
  der von Nmap gemeldeten. macOS gibt Apps ohne Freigabe „Lokales Netzwerk“ eine leere Tabelle (auch keine MACs in
  `netstat`): dann `hidden` und der Scan trägt einen Hinweis. `src-tauri/Info.plist` setzt
  `NSLocalNetworkUsageDescription`. Tests fixieren die Tabelle (`ScannerService::set_neighbors`).
- **Profile, NSE, Vergleich (Prompt 002):** Eingebaute Profile stehen im Code (`builtin:<slug>`, schreibgeschützt),
  eigene in `scan_profiles` (`user:<id>`). Import liest unser JSON (`format: network-commander-scan-profiles`) oder
  Zenmap-`.usp`; eine Kommandozeile wird nie gespeichert, sondern Flag für Flag übersetzt, Unbekanntes (`-oN`, `-iL`,
  `--datadir`, Skriptpfade, Ziele) wird weggelassen und gemeldet. NSE-Skripte nur als Name oder Kategorie des lokalen
  Katalogs, `all` ist verboten; Skripte der Kategorien intrusive/vuln/exploit/dos/brute verlangen
  `intrusiveConfirmed`. `--script-args`: Schlüssel `[A-Za-z0-9._-]`, Werte ohne `, = " { }` und Leerzeichen.
  Hops und Skriptausgaben liegen seit Migration 3 in `scan_hops`/`scan_scripts` (die JSON-Spalten aus Migration 2
  bleiben für ältere Scans). Nach jedem Scan wird mit dem letzten abgeschlossenen Scan derselben Ziele verglichen:
  Ereignisse `port_opened`, `port_closed`, `device_offline` (mehr als fünf je Art zusammengefasst). Dateidialoge
  (Speichern/Öffnen) nur in `commands/files.rs`.
- **Speed Test (003/004):** Live-Werte über `--json-stream` ab iPerf3 3.16, sonst Textzeilen (`-f k`); beide Parser
  liefern dieselben Ereignisse. Intervalle gehen gebündelt (≤ 100 ms) als `iperf://interval` ans Frontend, das nur die
  Punkte der gezeigten Messung hält. Upload/Download werden nie vermischt (JSON: `sender`, `sum_bidir_reverse`; Text:
  `[TX-C]`/`[RX-C]`). Durchsatz der Zusammenfassung = Empfängerseite; Avg/Max/Min über die Intervalle (Richtungen je
  Intervall addiert). UDP ohne `-b` sendet nur 1 Mbit/s – der Konfigurator sagt das. Der lokale Server lauscht ohne
  Rückfrage nur auf 127.0.0.1/::1, sonst `exposeConfirmed`. Automation (`Automation` in `iperf_scheduler.rs`) prüft
  alle 15 s, nie zwei Messungen gleichzeitig (fälliger Plan wird übersprungen, Ereignis `speed_test_skipped`), nach
  Ruhezustand genau ein Lauf (`advance`), Testreihen sequenziell mit Pause und abbrechbar; beim Beenden der App stoppt
  `Automation::shutdown` alles. Leere Standorte zählen als „Ohne Standort“.
- **Packet Analyzer (005–007):** siehe `prompts/done/005-packet-analyzer-capture-pcap.design.md`. Kurz: PCAPNG im
  Dateisystem (`<app-data>/captures/`), in SQLite nur Metadaten und Markierungen/Kommentare. Rust hält je offenem
  Mitschnitt die Tabellenzeilen (höchstens 2 000 000, vier Sitzungen), das Frontend nur ein Fenster von 2000 Zeilen.
  TShark immer mit `LC_ALL=C` und `observe_only` (Ausgabe nicht ins Prozess-Panel); Stopp per SIGINT
  (`ProcessManager::stop_gracefully`, `nix`), beim Beenden der App zuerst `CaptureService::shutdown`. `-i` nur aus der
  `-D`-Liste, Filter je ein Argument. Display-Filter prüft `dftest` neben TShark, sonst `tshark -Y` auf einer leeren
  PCAP; Anwenden baut eine Frame-Liste über `-Y … -T fields -e frame.number`. Statistiken über Taps mit Tap-Filter
  (`-z io,phs,<filter>`), Expert Info und TCP-Analyse über Feldläufe (`-Y _ws.expert`, `-Y tcp`, je ein Lauf für
  Retransmission/Dup ACK/Lost/Zero Window), Ergebnisse je Filter in der Sitzung zwischengespeichert. Zeitbereich im
  I/O Graph → `frame.time_relative >= a && <= b`.
- **Network Monitoring (008/009):** siehe `prompts/done/008-monitoring-zabbix-verbindung-hosts.design.md`. Secrets
  (API-Token, Passwort) nur im OS-Schlüsselbund (`keyring`, Service `io.github.krocon.networkcommander`), nie in
  SQLite, Settings, Logs, Fehlertexten oder im Frontend-Zustand; ohne Schlüsselbund `KeychainError`, kein
  Klartext-Fallback. `Secret` zeigt sich nie in `Debug`. TLS-Prüfung an, Abschalten nur ausdrücklich je Server.
  Ab Zabbix 6.4 Bearer-Header, sonst `auth` im Body. Kennzahlen kommen aus bekannten Item-Keys mit Quelle; fehlt ein
  Item, bleibt die Kennzahl leer. Verlauf: `history.get`, ab 48 h `trend.get`, höchstens 2000 Punkte je Reihe.
  Neue Probleme ab Schweregrad „Hoch“ werden einmal als Ereignis gemeldet (`zabbix_seen_events`).
- **Network Topology (010):** siehe `prompts/done/010-network-topology.design.md`. Kanten **nur** aus Belegen:
  Traceroute `ttl` → `ttl + 1` (Lücke = keine Kante), Zabbix-Map-Links zwischen zwei Hosts, manuell. Nie aus
  Subnetz-Zugehörigkeit. Korrelation MAC > IP > eindeutiger Hostname, im Zweifel getrennt mit Hinweis. Status
  offline > warning > online > unknown. Cytoscape nur in `topology-graph.ts` (Lazy-Chunk), Farben aus Tokens; Layout
  eigenes `blockLayout` (`cose` explodiert mit Compound Nodes). Positionen je Knoten-Schlüssel (`mac:`/`ip:`/`zbx:`)
  in SQLite.
- **Projekte, Dashboard, Suche (011):** Das aktive Projekt steht in den Settings (`activeProjectId`) und wird beim
  Start per `project_activate` ans Backend gegeben; `Storage` filtert damit Scan-, Test- und Capture-Listen und
  stempelt neue Datensätze. Projekt löschen verschiebt alles nach „Standard“ (nichts geht verloren), „Standard“ ist
  nicht löschbar. Zabbix-Server ohne Zuordnung gelten in allen Projekten. Stores laden per `ProjectsStore.onChange`
  neu. Dashboard-Layout in `dashboardLayout` (`null` = Standard, unbekannte Widget-IDs fallen weg). Health Score =
  Mittel der vorhandenen Teilwerte (Verfügbarkeit, Alarme, Paketverlust), Formel im Tooltip. Die Protokollverteilung
  eines Mitschnitts wird beim Indizieren/Ende in `captures.protocols_json` gespeichert. Suche: 150 ms Debounce,
  Sequenznummer gegen veraltete Antworten. Seiten öffnen Datensätze über Query-Parameter (`?scan=&host=`,
  `?test=`, `?capture=`, `?server=&host=`, `?tab=`).
- **Reports (012):** siehe `prompts/done/012-reports-history-export.design.md`. PDF mit `krilla` (eigenes kleines
  Layout, Seite n von N), Schrift aus `epaint_default_fonts`. Zielpfad nur aus dem Rust-Dialog, nie Datenbank oder
  Capture-Datei, Schreiben über `.part` + `rename`. CSV mit Formel-Schutz, XML ohne Steuerzeichen. Diagramme fürs PDF
  zeichnet das Frontend in fester Papier-Palette (`PRINT_THEME`, bewusst keine Tokens). Netzwerkänderungen werden nach
  jedem Scan aus dem Diff geschrieben.
- **Diagramme:** nur über `app-chart` mit einer `ChartSpec` (Daten, Achsen, Formatierer, Farbindex), nie Farben auf
  Seiten. ECharts ist ein Lazy-Chunk (`shared/chart/echarts-setup.ts`), Theme-Wechsel zeichnet neu.
- **Tabellen-Werkzeuge:** `app-data-table` mit `[toolbar]` bietet Schnellfilter, Spaltenwahl, Mehrfachauswahl
  (`selection="multi"`), Kontextmenü (Rechtsklick, Shift+F10, Menütaste, Button „Aktionen“) mit eigenen Einträgen
  (`menuItems`) und Export der Auswahl bzw. der sichtbaren Zeilen. CSV-Felder, die mit `= + - @` beginnen, bekommen
  ein `'` (Fremddaten werden keine Formeln). Gespeichert wird über `file_save_text` (Rust, nativer Dialog; der Pfad
  kommt nie aus dem Frontend), im Browser als Download.
- **Tool Detection:** `PATH`, dann übliche Ordner je Plattform (eine aus dem Finder gestartete App hat einen kurzen
  `PATH`). Version über `--version` mit 10 s Zeitlimit. **Wireshark wird nie gestartet** (GUI): Version vom TShark im
  selben Ordner. Ein eigener Pfad muss absolut, ausführbar und wie das Werkzeug benannt sein, damit die Einstellung
  kein Weg ist, ein anderes Programm zu starten. Von selbst wird nichts heruntergeladen oder installiert; installiert
  wird nur über den Tool-Installer nach Bestätigung. Windows: auch `%LOCALAPPDATA%\Microsoft\WinGet\Links`.
- **Tool-Installer (014):** siehe `prompts/done/014-tool-installer-backend.design.md`. Nur mit `confirmed: true`, das
  Frontend schickt nur `ToolId`s; Pakete, Flags und Umgebung sind Konstanten (`package()`), das Programm ist der
  gefundene Paketmanager bzw. `pkexec` + absoluter Pfad. macOS `brew` (`NONINTERACTIVE=1`, `HOMEBREW_NO_AUTO_UPDATE=1`;
  Cask `wireshark-app` nur als Terminal-Befehl), Windows `winget` (tshark+wireshark = ein Paket, ein Prozess;
  Sonder-Exit-Codes in `interpret_exit`), Linux `pkexec` + apt-get/dnf/pacman/zypper (apt über `/usr/bin/env
  DEBIAN_FRONTEND=noninteractive`, weil `pkexec` die Umgebung leert; ohne `pkexec` nur `sudo`-Befehl). Ein Lauf
  gleichzeitig, Pakete nacheinander, ein Prozess je Paket (unter Linux je Paket eine Polkit-Abfrage), 15 min je Paket,
  danach immer `detect_all` und ein Ereignis `tool_install_finished`; Event `tools://install`. Installer-Prozesse
  haben `ProcessSpec.no_restart` (kein Neustart aus dem Prozess-Panel ohne Bestätigung). Ein erhöhter Prozess (root
  nach `pkexec`, UAC) lässt sich nicht beenden: `cancelPending`, es startet kein weiteres Paket.
- **Tool-Installer-Oberfläche (015):** Plan, Paketmanager, Befehle und Hinweise kommen nur aus `tools_install_plan`;
  `TOOL_FACTS` ist Fallback ohne Backend. Der Plan wird nur geladen, wenn ein Werkzeug fehlt (er erkennt im Backend
  erneut), nach `detect`, `setPath` und dem Ende eines Laufs. Start nur über `app-confirm-dialog`. Der Zustand liegt
  im root-`ToolsStore` (`installStatus`, `shownRun`, `installing`); `newerInstallStatus` verhindert, dass eine
  verspätete Antwort einen schon beendeten Lauf zurücksetzt. Am Ende übernimmt er `InstallStatus.tools` (kein
  zweites `detect`). Live-Ausgabe nur im Prozess-Panel (`processPanelOpen` + `ProcessStore.select`). Kopieren über
  `copyText` (wirft nie, ehrliche Meldung in `role="status"`).
- **SQLite (`rusqlite` bundled)** in `<app-data>/network-commander.sqlite`, Migrationen über `PRAGMA user_version`
  (eine neuere Datenbank wird abgelehnt, nicht „repariert“). Extension-Loading ist per `src-tauri/.cargo/config.toml`
  nicht gebaut. Einstellungen des Frontends sind ein JSON-Dokument (`settings`), höchstens 256 KiB; `mergeSettings`
  ergänzt Fehlendes, damit alte Stände weiter laden. PCAP-Dateien kommen später ins Dateisystem, nur Metadaten in SQLite.
- **Ereignisse** (`events`, höchstens 2000) speisen Activity Feed und Benachrichtigungen. Tool Detection meldet nur
  Änderungen (erkannt, verloren, andere Version), nicht jeden Lauf.
- **Farbschemata wie log-commander:** `styles.scss` ist Quelle für dark und light, andere Schemata sind JSON mit nur
  den Abweichungen und ein Lazy-Chunk; nur Katalog-Tokens mit geprüftem Wert kommen auf `<html>`. Fenster startet
  unsichtbar, `set_window_chrome` zeigt es (Rust-Fallback 1 s). Zustandsfarben (`--status-*`) sind Aliase auf
  `--ok`/`--danger`/`--warn`/`--text-dim`. Details: `docs/themes.md`.
- **GuiExpert Table** für alle Tabellen (`shared/data-table.ts`, `TableSignalComponent`): virtuelles Scrollen,
  Sortieren, Spaltenbreiten, Zeilenauswahl. Ein neues `rows`-Array baut ein neues Modell; das ist für die kurzen Listen
  dieser Phase in Ordnung. Listen, die wachsen (Pakete, Scan-Ergebnisse), gehen später über die `TableApi`
  (`appendRows`, `setRows`) oder ein eigenes Area-Model, nicht über neue Modelle.
- **editlicious-editor** als Read-only-Textansicht (`shared/text-viewer.ts`): Prozessausgabe, später Rohausgaben und
  NSE-Skripte. Die Dateien des Pakets werden unverändert nach `/editlicious/` kopiert (`angular.json`) und zur Laufzeit
  per `import(url)` geladen, weil Element, Worker und WASM einander relativ finden. Dafür erlaubt die CSP
  `script-src 'wasm-unsafe-eval'` und `worker-src 'self'`. `scheme="none"`: die Farben kommen aus den App-Tokens.
- **Tastenkürzel nur über Katalog und Keymap:** Aktion in `action-catalog.ts`, Default in `keymap.ts`, Handler per
  `ActionService.register`; nie ein eigener `keydown`-Handler am `document`. Ziffern und Buchstaben aus `code`
  (layoutfest), Satzzeichen aus `key`.
- **Ohne Platzhalter-Daten:** Was noch nicht gemessen wird, wird nicht angezeigt. Das Dashboard zeigt in Phase 1
  Werkzeuge, Prozesse, Ereignisse und den Stand der Module; KPI-Karten und Diagramme kommen mit den Modulen.
- **CSP:** `dangerousDisableAssetCspModification: ["style-src"]` ist nötig, sonst ergänzt Tauri Nonces und Angulars
  Komponenten-Styles fehlen. Capabilities des Fensters: nur Events hören; Dialog, Dateien, Prozesse nur aus Rust.
- **Abhängigkeiten:** pnpm 12 lehnt Pakete ab, die jünger als einen Tag sind (`minimumReleaseAge`), und führt keine
  Build-Skripte von Abhängigkeiten aus (Build und Tests laufen ohne sie). Beides bleibt so. Die bekannten Pakete mit
  Build-Skript stehen in `pnpm-workspace.yaml` unter `allowBuilds: false`, sonst endet `pnpm install` mit
  `ERR_PNPM_IGNORED_BUILDS` (Exit 1, bricht die CI ab). Ein neues Paket mit Build-Skript lässt die Installation wieder
  scheitern: prüfen und bewusst eintragen, nicht pauschal erlauben.

## Arbeitsweise

- UI-Texte Deutsch (Modulnamen wie im Auftrag englisch), Code und Kommentare Englisch.
- Reine Logik in eigene Dateien mit Spec (`*-logic.ts`), Komponenten zeichnen nur. Backend nur über `BackendApi`.
- Rust: Logik ohne Tauri, Commands dünn. Tests warten auf den Zustand (`ProcessManager::wait`), nie eine feste Pause.
- Farben nur als Tokens in `src/styles.scss`, für dark **und** light, danach `pnpm contrast`.
- Fremddaten (Ausgabe externer Programme) nie per `innerHTML`.
- Kein Commit, kein Push ohne Rückfrage. Vor Abschluss `pnpm check`.
- Nur von Hand prüfbar: nativer Dateidialog, Fensterrahmen-Farbe, Start aus dem Finder (kurzer `PATH`), echte
  Capture-Rechte, echter Zabbix-Server, macOS-Freigabe „Lokales Netzwerk“ (ARP-Tabelle). E2E gegen die echte App (tauri-driver, nur Linux/Windows) ist geplant,
  nicht umgesetzt: `prompts/done/013-e2e-performance-polish-plattform.design.md`.
- Fehlertexte: jeder `ErrorCode` braucht Text und nächsten Schritt in `core/errors/app-error.ts` (`NEXT_STEP`).
