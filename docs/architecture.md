# Architektur

Network Commander ist eine Tauri-2-Desktop-App: Angular 22 (zoneless, Signals, OnPush, Standalone, Lazy Routes) als
Oberfläche, Rust als Backend. Externe Werkzeuge (Nmap, TShark, iPerf3) laufen als Kindprozesse, Zabbix wird über
seine JSON-RPC-API abgefragt. Alles läuft lokal; es gibt keinen Cloud-Dienst.

## Schichten

| Schicht | Ort | Aufgabe |
|---|---|---|
| Presentation | `src/app/features/*/*.page.ts`, `src/app/layout/`, `src/app/shared/` | Komponenten zeichnen nur; Tabellen (GuiExpert), Diagramme (`app-chart`, ECharts lazy), Graph (Cytoscape lazy), Text (editlicious) |
| Application | `*.store.ts` (Signals), `core/state/`, `core/actions/` | Zustand je Modul, Laden/Verwerfen veralteter Antworten (Sequenznummern), Projektwechsel, Tastenkürzel |
| Domain | `*-logic.ts` (rein, mit Spec) | Filter, Validierung wie in Rust, ChartSpecs, Layouts, Texte |
| Infrastructure | `core/api/backend-api.ts`, `core/backend/call.ts`, `core/backend/events.ts` | einzige Stelle mit `invoke()`/`listen()`; `BackendApi` ist im Test durch `FakeBackendApi` ersetzt |
| Native Rust | `src-tauri/src/commands/` (dünn), `src-tauri/src/services/` (ohne Tauri) | Prüfen, Argumente bauen, Prozesse, Parser, SQLite, Exporte, Keychain |

Nur `lib.rs` und `commands/` kennen Tauri. Services bekommen ihre Abhängigkeiten (Storage, ProcessManager,
Notifier, SecretStore) übergeben und sind ohne Tauri testbar.

## Datenflüsse

- **Befehl:** Komponente → Store → `BackendApi` → `invoke` → `commands::*` → Service → (ProcessManager | SQLite |
  HTTP) → Ergebnis-DTO (serde, camelCase) → Store-Signal → Komponente.
- **Live-Daten:** Service → `Notifier` → Tauri-Event (gebündelt: Prozessausgabe 256 Zeilen/50 ms, iPerf-Intervalle
  ≤ 100 ms, Pakete als „n neu“) → `events.ts` → Store. Das Frontend hält nur, was es zeigt (Paket-Fenster 2000 Zeilen,
  Ausgabe des gewählten Prozesses, Punkte der gezeigten Messung).
- **Große Daten bleiben in Rust/auf Platte:** PCAPNG unter `<app-data>/captures/`, großes Nmap-XML unter
  `<app-data>/scans/`, Paketzeilen in Rust-Sitzungen (höchstens 2 000 000, vier Sitzungen); das Frontend holt Seiten.
- **Projekte:** Das aktive Projekt liegt in `Storage` (gesetzt per `project_activate`); Listen filtern danach, neue
  Datensätze bekommen es. Stores laden über `ProjectsStore.onChange` neu.

## Tauri-Commands

| Bereich | Commands |
|---|---|
| system | `system_info`, `set_window_chrome` |
| settings | `settings_load`, `settings_save` |
| tools | `tools_detect`, `tool_set_path`, `tool_pick_path`, `tools_install_plan`, `tools_install_start`, `tools_install_stop`, `tools_install_status` |
| processes | `process_list`, `process_stop`, `process_restart`, `process_output`, `process_clear_finished` |
| events | `events_list`, `events_mark_read` |
| files | `file_save_text` |
| scanner | `scanner_start`, `scanner_stop`, `scanner_list`, `scanner_detail`, `scanner_raw_xml`, `scanner_delete`, `scanner_profiles_list`, `scanner_profile_save`, `scanner_profile_delete`, `scanner_profile_export`, `scanner_profile_import`, `scanner_nse_list`, `scanner_nse_source`, `scanner_compare` |
| iperf | `iperf_start`, `iperf_stop`, `iperf_list`, `iperf_detail`, `iperf_delete`, `iperf_export`, `iperf_server_start`, `iperf_server_stop`, `iperf_server_status`, `iperf_profiles_list`, `iperf_profile_save`, `iperf_profile_delete`, `iperf_schedules_list`, `iperf_schedule_save`, `iperf_schedule_toggle`, `iperf_schedule_delete`, `iperf_series_list`, `iperf_series_save`, `iperf_series_delete`, `iperf_series_run`, `iperf_series_stop`, `iperf_series_status`, `iperf_compare`, `iperf_location_stats`, `iperf_history_series` |
| capture | `capture_interfaces`, `capture_start`, `capture_stop`, `capture_open_file`, `capture_save_as`, `capture_list`, `capture_delete`, `capture_packets`, `capture_annotate`, `capture_export`, `capture_packet_detail`, `capture_validate_filter`, `capture_filter_fields`, `capture_apply_filter`, `capture_tcp_streams`, `capture_follow_tcp_stream`, `capture_tcp_graph`, `capture_protocol_hierarchy`, `capture_endpoints`, `capture_conversations`, `capture_io_graph`, `capture_packet_lengths`, `capture_expert_info`, `capture_traffic_summary` |
| monitoring | `zabbix_servers_list`, `zabbix_server_save`, `zabbix_server_delete`, `zabbix_server_test`, `zabbix_hosts`, `zabbix_host_metrics`, `zabbix_discovery`, `zabbix_dashboard_summary`, `zabbix_metric_history`, `zabbix_problems`, `zabbix_problem_history`, `zabbix_acknowledge`, `zabbix_integrations` |
| topology | `topology_load`, `topology_save_positions`, `topology_reset_positions`, `topology_edge_add`, `topology_edge_delete`, `topology_node_override` |
| dashboard | `projects_list`, `project_save`, `project_delete`, `project_activate`, `dashboard_snapshot`, `global_search` |
| reports | `history_list`, `monitoring_snapshot_create`, `monitoring_snapshot_delete`, `network_evolution`, `reports_list`, `report_create`, `report_spec`, `report_delete`, `report_reveal` |

## Events

`process://state`, `process://output`, `events://new`, `scanner://updated`, `iperf://state`, `iperf://interval`,
`iperf://server`, `iperf://schedule`, `iperf://series`, `capture://state`, `capture://stats`,
`capture://packets-added`, `tools://install`.

## SQLite-Schema (`<app-data>/network-commander.sqlite`, `PRAGMA user_version`)

| Migration | Tabellen |
|---|---|
| 1 | `settings`, `tool_config`, `events` |
| 2 | `scans`, `scan_hosts`, `scan_ports` |
| 3 | `scan_profiles`, `scan_hops`, `scan_scripts` |
| 4 | `speed_tests`, `speed_test_intervals`, `speed_test_profiles` |
| 5 | `speed_test_schedules`, `speed_test_series` (Automation) |
| 6 | `captures`, `packet_annotations` |
| 7 | `zabbix_servers` (ohne Secret), `zabbix_host_cache`, `zabbix_seen_events` |
| 8 | `topology_positions`, `topology_manual_edges`, `topology_node_overrides`, `zabbix_map_links`; Cache + MAC/IPs |
| 9 | `projects`, `project_id` an Scans/Tests/Captures/Kanten, `project_zabbix_servers`, `captures.protocols_json` |
| 10 | `reports`, `monitoring_snapshots`, `network_changes` |

Migrationen laufen der Reihe nach und nur angehängt; eine neuere Datenbank wird abgelehnt.

## Sicherheitsmodell

- **Keine Shell:** `ProcessManager::spawn(ProcessSpec)` ist der einzige Weg zu `Command::new` (absoluter Programmpfad,
  Argumentliste). Programme kommen nur aus der Tool Detection (bekannte Namen) oder einem geprüften eigenen Pfad.
  Alle Ziele, Ports, Filter, Skriptnamen werden per Whitelist geprüft und als eigenes Argument übergeben.
  Einzige Ausnahme von der Tool Detection: `arp` des Systems (`/usr/sbin/arp`, `/sbin/arp`, `System32\ARP.EXE`)
  mit festem Argument (`-an` bzw. `-a`), nur lesend, nach einem IPv4-Scan (`services/neighbors.rs`).
- **Tool-Installer (014):** nur auf `tools_install_start` mit `confirmed: true`; das Frontend schickt nur `ToolId`s.
  Paketnamen, Flags und Umgebung sind Konstanten in `tool_installer.rs`, das Programm ist der gefundene Paketmanager
  (`brew`, `winget`) bzw. `pkexec` mit absolutem Paketmanager-Pfad (apt-get über `/usr/bin/env DEBIAN_FRONTEND=…`).
  Die App erhöht keine Rechte selbst und sieht keine Passwörter (Polkit/UAC fragen); was ein Terminal braucht
  (Homebrew-Cask, Linux ohne `pkexec`), wird nur als Befehl angezeigt. Ein Lauf gleichzeitig, 15 min je Paket,
  Installer-Prozesse sind nicht neu startbar (`ProcessSpec.no_restart`). Design:
  `prompts/done/014-tool-installer-backend.design.md`.
  Oberfläche (015, Tools & Integrations): `tools_install_plan` liefert Paketmanager, Schritte (`direct`,
  `elevated_prompt`, `manual_terminal`) und die Befehle zum Kopieren; das Frontend zeigt sie nur als Text an und
  startet erst nach Klick **und** Bestätigung im Dialog (`tools_install_start` mit `confirmed: true`, nur die
  `ToolId`s der ausführbaren Schritte). Fortschritt kommt über `tools://install` in den `ToolsStore` (root, übersteht
  Seitenwechsel); die Live-Ausgabe zeigt das Prozess-Panel. Am Ende übernimmt der Store die Erkennung aus
  `InstallStatus.tools` und lädt den Plan neu.
- **Webview-Rechte:** Capabilities nur fürs Hören von Events; Dialoge, Dateien, Prozesse, HTTP, Opener nur aus Rust.
  CSP ohne Lockerung außer `wasm-unsafe-eval` (editlicious) und `style-src`-Nonces aus (Angular-Styles).
- **Secrets:** nur OS-Schlüsselbund (`keyring`); `Secret` maskiert sich in `Debug`/`Display`, wird beim Drop
  überschrieben; in SQLite steht nur `secret_set`. Kein Klartext-Fallback.
- **SQL:** nur Parameter; formatierte Teile sind Konstanten (Spaltenlisten, feste Tabellennamen). Suche mit
  `LIKE … ESCAPE '\'`.
- **Dateien:** Speicherziele nur aus dem nativen Dialog; Exporte nie über Datenbank oder Mitschnitte, atomar über
  `.part` + `rename`. Fremddaten nie per `innerHTML`.
- **Prozesse beenden:** `kill_on_drop`, beim App-Ende Automation und Tool-Installer anhalten, dann Mitschnitte
  (SIGINT, Datei sauber schließen), Zabbix, alle Prozesse. Ein per `pkexec`/UAC erhöhter Installer lässt sich nicht
  beenden; er läuft zu Ende (Mess-Test `measure_parallel_processes`: keine Kindprozesse bleiben).

## Abhängigkeiten (Rust) und warum

| Crate | Zweck |
|---|---|
| tauri, tauri-plugin-dialog/-log/-window-state/-opener | Fenster, native Dialoge, Logs, Fensterposition, „im Ordner zeigen“ (alles nur aus Rust) |
| tokio | Prozesse, Zeitlimits, Hintergrundaufgaben |
| rusqlite (bundled) | Speicher ohne Systembibliothek; Extension-Loading nicht gebaut |
| quick-xml | Nmap-XML lesen, XML-Export schreiben |
| reqwest (rustls) | Zabbix-API ohne OpenSSL |
| keyring | Secrets im OS-Schlüsselbund |
| nix (Unix) | SIGINT ohne `unsafe` |
| krilla, epaint_default_fonts, ttf-parser, base64 | PDF-Berichte offline mit eingebetteter Schrift und PNG-Diagrammen |
| serde, serde_json, thiserror, log | DTOs, Fehler, Logs |

Frontend: Angular, GuiExpert Table, editlicious-editor, ECharts (lazy), Cytoscape (lazy), Lucide-Icons.
