# Prompt 001: Network Scanner – Nmap-Kern, Konfigurator, Ergebnisse & Historie

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/001-network-scanner-kern.md` aus.“
> Phase 2a aus `prompts/000-network-commander-prompt.md` (Abschnitt 5, 12, 13, 14, 15).
> Voraussetzung: Phase 1 (Grundgerüst) ist umgesetzt.
> Nach Abschluss: Prompt nach `prompts/done/` verschieben.

## Ziel

Das Modul **Network Scanner** integriert **Nmap** als vollwertigen, sicheren Netzwerk-Scanner: Geräte im Netz erkennen
(Host Discovery), Ports und Dienste scannen, Betriebssysteme klassifizieren, den Scan grafisch konfigurieren, Ergebnisse
in einer interaktiven Tabelle mit Detailpanel prüfen und alle Scans in SQLite historisieren. Gleichzeitig werden die
gemeinsamen Tabellenfunktionen (`DataTable`) und die Fortschrittsanzeige in `ProcessManager` für alle weiteren Module
ausgebaut.

## Entscheidungen

| Thema | Entscheidung | Warum |
|---|---|---|
| Ausgabeformat | Nmap immer mit `-oX -` (XML auf stdout) und `--stats-every 2s` (Fortschritt auf stdout/stderr) | XML ist maschinenlesbar, vollständig (MAC, Vendor, Ports, CPE, OS-Matches, Skripte, Traceroute) und stabil über Nmap-Versionen. |
| XML-Parser | Leichtgewichtiger Streaming-Parser (`quick-xml`) in Rust, ohne Tauri | Kein Regex-Gebastel auf Konsolentext, sicher gegen fehlerhaftes oder übergroßes XML (Größenlimit). |
| Prozessfortschritt | Optionales Feld `progress: Option<ProcessProgress>` (`percent`, `stage`, `eta_secs`) an `ProcessInfo` + Event `process://state` | Abschnitt 13 verlangt Fortschritt im Prozessmanagement; Nmap, iPerf3 und TShark nutzen denselben Weg. |
| Privilegien | Scan-Typen, die Root-/Raw-Socket-Rechte brauchen (SYN, UDP, ACK, FIN, NULL, Xmas, OS-Detection), klar kennzeichnen und nicht heimlich eskalieren | Abschnitt 15: Least Privilege, nie OS-Sicherheitsmaßnahmen umgehen. Bei `PermissionDenied`/Root-Hinweis von Nmap klaren Hinweis + Wechsel zu TCP Connect (`-sT`) anbieten. |
| Tabellen-Ausbau | `shared/data-table.ts` um Spalten-Sichtbarkeit, Filterung, Multi-Selection, Kontextmenü-Hook und CSV/JSON-Export erweitern (auf GuiExpert Table) | Abschnitt 12 verlangt diese Tabellenfunktionen für alle Module; einmal sauber in `shared/` statt je Feature neu. |

## Backend

1. **Prozessfortschritt (`models.rs`, `services/process_manager.rs`):**
   - `ProcessInfo` um `progress: Option<ProcessProgress>` ergänzen (`percent: Option<f32>`, `message: Option<String>`).
   - Methode `ProcessManager::set_progress(id, progress)` aktualisiert den Eintrag und meldet `process://state`.
   - Ausgabe-Hook (optionaler `mpsc::Sender<OutputLine>` oder Observer an `ProcessSpec`) oder strukturierter Reader, damit
     `nmap_service` (und später `iperf_service`, `tshark_service`) stdout/stderr direkt in Rust mitlesen und parsen kann,
     während die Ausgabe gleichzeitig normal im Prozess-Panel sichtbar bleibt.
2. **Validierung & Argumentbau (`services/nmap_service.rs`, frei von Tauri):**
   - Typisierte `ScanRequest`:
     - `targets: Vec<String>` (IPv4, IPv6, CIDR, Hostname; strenge Zeichen- und Längenprüfung, kein führendes `-`, keine
       Leerzeichen/Steuerzeichen; bei IPv6 automatisch `-6` setzen)
     - `scanType`: `Discovery` (`-sn`), `TcpSyn` (`-sS`), `TcpConnect` (`-sT`), `Udp` (`-sU`), `Ack` (`-sA`), `Fin` (`-sF`),
       `Null` (`-sN`), `Xmas` (`-sX`)
     - `portRange: Option<String>` (z. B. `80,443,8000-8100`, `1-1024`, `T:80,U:53`; streng validiert)
     - `serviceDetection: bool` (`-sV`), `osDetection: bool` (`-O --osscan-limit`)
     - `timing: TimingTemplate` (`T0`..`T5`, Standard `T3`)
     - `maxParallelism: Option<u32>`, `hostTimeoutSecs: Option<u32>`
     - `excludedHosts: Vec<String>` (`--exclude`), `excludedPorts: Option<String>` (`--exclude-ports`)
     - `authorizedConfirmed: bool`, `intrusiveConfirmed: bool`
   - **Pflichtprüfungen:** `authorizedConfirmed` muss `true` sein. Potenziell störende Optionen (`T4`/`T5`, `Udp`, `Fin`,
     `Null`, `Xmas`, `Ack`, `osDetection`, Netze größer als `/22`) verlangen `intrusiveConfirmed == true`, sonst
     `ErrorCode::InvalidInput`.
   - **Nmap-Pfad** ausschließlich über `ToolService` auflösen; fehlt Nmap → `ErrorCode::NotFound` mit klarem Hinweis.
3. **XML-Parser (`services/nmap_xml.rs`, frei von Tauri):**
   - Parst `<nmaprun>` vollständig: Start-/Endzeit, Nmap-Version, Argumente, `<taskprogress>` (für Live-Fortschritt),
     `<host>` (Status `up`/`down`, Grund, IPv4/IPv6, MAC-Adresse, Hersteller/`vendor`, Hostnamen, Netzwerksegment aus
     Ziel-CIDR/Subnetz), `<ports>` (Port, Protokoll, Zustand `open`/`closed`/`filtered`/`open|filtered`, Dienstname,
     Produkt, Version, Extrainfo, Tunnel `ssl`, Service-Kategorie: Web, SSH, Datenbank, FTP/Mail, SSL/TLS, Sonstige),
     `<os>` (OS-Name, Version/Gen, Genauigkeit, Geräteklassifizierung `osclass.type`: Router, Switch, Firewall, WAP,
     Server, Workstation usw.).
   - Fehlermeldungen von Nmap (z. B. fehlende Root-Rechte für `-sS`/`-O`) sauber erkennen und mit verständlichem Text
     durchreichen.
4. **SQLite-Migration (`services/storage_service.rs`):**
   - Neue Migration (`user_version = 2`):
     - `scans` (`id`, `label`, `targets_json`, `options_json`, `status`, `started_at`, `finished_at`, `host_count`,
       `online_count`, `open_port_count`, `nmap_version`, `command_line`, `error`, `raw_xml_path` oder komprimiert/begrenzt)
     - `scan_hosts` (`id`, `scan_id`, `ip`, `ipv6`, `hostname`, `status`, `mac`, `vendor`, `os_name`, `os_version`,
       `device_type`, `segment`, `open_port_count`, `last_seen`)
     - `scan_ports` (`id`, `host_id`, `port`, `protocol`, `state`, `service_name`, `product`, `version`, `extra_info`,
       `tunnel`, `category`)
   - Indizes auf `scans(started_at DESC)`, `scan_hosts(scan_id, ip)`, `scan_ports(host_id, port)`.
   - Roh-XML eines Scans bei Größe > 256 KiB im App-Datenordner (`<app-data>/scans/<id>.xml`) ablegen und in SQLite nur
     den relativen Pfad speichern; beim Löschen eines Scans die Datei mit entfernen.
5. **Commands (`commands/scanner.rs`) und Events:**
   - `scanner_start(request) -> ScanSummary` (startet Nmap über `ProcessManager`, legt Scan-Eintrag an, liefert sofort die
     laufende Scan-ID + `processId`)
   - `scanner_stop(scan_id) -> ()`
   - `scanner_list(limit, offset) -> Vec<ScanSummary>`
   - `scanner_detail(scan_id) -> ScanDetail` (Hosts + Ports)
   - `scanner_raw_xml(scan_id) -> String` (begrenzt, für den `TextViewer`)
   - `scanner_delete(scan_id) -> ()`
   - Event `scanner://updated` bei Fortschritt und Abschluss.
   - `EventLog`: `scan_finished`, `device_discovered` (wenn IP erstmals gesehen), `scan_failed`.

## Sicherheit und Berechtigungen

- **Autorisierte Netze:** Vor dem ersten Scan (und immer bei neuen Zielnetzen) ausdrückliche Bestätigung im UI und im
  Backend-Vertrag (`authorizedConfirmed`).
- **Intrusive / privilegierte Optionen:** Klare Kennzeichnung, welche Scan-Typen Administrator-/Root-Rechte benötigen
  (macOS/Linux: Raw Sockets; Windows: Npcap). Keine `sudo`-/`pkexec`-Tricks. Bestätigungsdialog vor störenden Scans.
- **Keine Argument-Injection:** Ziele, Portbereiche und Ausschlüsse werden einzeln per Whitelist geprüft; jedes Argument
  wird als eigener `Vec<String>`-Eintrag an `Command::args` übergeben. Ein Ziel darf nie mit `-` beginnen.

## Frontend

1. **Tabellen-Ausbau (`src/app/shared/data-table.ts` + `data-table-logic.ts`):**
   - Spalten-Sichtbarkeit (Popover zum Ein-/Ausblenden von Spalten), Schnellfilter-Eingabe, Multi-Row-Selection,
     Kontextmenü (Rechtsklick + Tastatur `Shift+F10` / Menü-Button) und Export der sichtbaren/ausgewählten Zeilen als CSV
     oder JSON (Download bzw. über Rust-Speicherdialog).
   - Bestehende Tabellen (Tools & Integrations, Prozessliste) funktionieren unverändert weiter.
2. **Store & API (`core/api/backend-api.ts`, `core/models/scanner.models.ts`, `features/network-scanner/scanner.store.ts`):**
   - Alle Commands und Events in `BackendApi` und `FakeBackendApi` spiegeln.
   - `NetworkScannerStore` mit Signals (`scans`, `activeScanId`, `activeScan`, `hosts`, `selectedHost`, `scanning`,
     `filter`, `error`) und `computed`-Werten (`onlineHosts`, `filteredHosts`, `openPortCount`).
3. **Seite `features/network-scanner/network-scanner.page.ts` + Teilkomponenten:**
   - **Fehlt Nmap:** Klare Statuskarte mit Link zu `Tools & Integrations` (kein kaputter Startknopf).
   - **Scan-Konfigurator:** Ziel-IP/Hostname/CIDR, Scan-Typ (mit Hinweis auf Rechte bei Raw-Socket-Typen), Portbereich,
     Schalter Service Detection / OS Detection, Timing Template (`T0`–`T5`), Parallelisierung, Timeout, Excluded Hosts &
     Ports, Bestätigungs-Checkbox „Nur autorisierte Netzwerke“, Vorschau der erzeugten Argumente (nur Anzeige),
     Start-/Stop-Button mit Live-Fortschritt.
   - **Ergebnis-Tabelle:** Alle Spalten aus Abschnitt 5: `IP Address`, `Hostname`, `Status`, `MAC Address`, `Vendor`,
     `Operating System`, `Open Ports`, `Detected Services`, `Last Scan`. Sortierung, Filter (Status, Dienstkategorie,
     Freitext), Spaltenkonfiguration, Multi-Selection, Export.
   - **Rechtes Detailpanel** beim Klick auf einen Host: Basisdaten, klassifizierter Gerätetyp, Port-/Dienst-Tabelle
     (offen/geschlossen/gefiltert, Produkt/Version, SSL/TLS-Badge), OS-Matches, Tab „Roh-XML“ mit `app-text-viewer`.
   - **Scan-Historie** (Seitenleiste oder Auswahlliste): frühere Scans öffnen und löschen.
4. **Aktivierung & Dashboard-Anbindung:**
   - `app.routes.ts` auf `NetworkScannerPage` umstellen, `nav-items.ts` → `ready: true`.
   - `DashboardPage`: Zeigt ab jetzt echte Zahlen aus dem letzten Scan (Geräte gesamt/online/offline, offene Ports, letzter
     Scan), sofern mindestens ein Scan vorliegt; sonst ehrlich `–`.
   - Kürzel in `action-catalog.ts` / `keymap.ts` falls sinnvoll (z. B. `SCANNER_START` im Modul).

## Fallen

- **Nmap-Ausgabe bei IPv6:** IPv6-Ziele brauchen `-6`; Mischungen aus IPv4 und IPv6 in einem einzigen Nmap-Aufruf
  unterstützt Nmap nicht → in `nmap_service.rs` sauber ablehnen und klar erklären.
- **Große Subnetze (`/16`):** Nie alle 65.536 „down“-Hosts speichern, wenn nur aktive Hosts interessant sind; Standard
  nur `up`-Hosts in `scan_hosts` speichern (Gesamtzahl gescannter Adressen im `scans`-Header merken).
- **Roh-XML-Größe:** Bei großen Scans XML auf Platte streamen oder auf sicheres Limit begrenzen, niemals ungebremst in
  den IPC-Kanal schieben.
- **Unter Windows:** Nmap ohne Npcap kann kein `-sS` oder MAC-Discovery; Fehlermeldung aus stderr verständlich im UI
  darstellen.

## Tests

- **Rust, rein:** `nmap_service` Validierung (gültige/ungültige IPs, CIDR, IPv6, Hostnamen, Portbereiche, abgelehnte
  Flags wie `-oN` oder `; id` im Ziel, Pflichtbestätigungen); `nmap_xml` Parser-Tests mit echten Nmap-XML-Fixtures
  (Host Discovery, TCP/UDP-Ports, Service/Version, SSL-Tunnel, OS-Detection, MAC/Vendor, unvollständiges/kaputtes XML,
  `<taskprogress>`).
- **Rust, Integration:** Scan-Lauf über `ProcessManager` mit Fake-`nmap`-Skript (liefert XML + Fortschritt), Speicherung
  in SQLite, Abbruch per `scanner_stop`, EventLog-Einträge, Löschen entfernt auch XML-Datei.
- **Vitest:** `scanner-logic.spec.ts` (Formular-Validierung, Rechte-Erkennung, Ziel-Parser, Host-Filterung,
  Service-Kategorien), `data-table-logic.spec.ts` (Spaltenauswahl, Filter, CSV/JSON-Serialisierung),
  `scanner.store.spec.ts` mit `FakeBackendApi`.

## Nicht in diesem Prompt

Scan-Profile (Quick/Full/Security Audit, Zenmap-Import), NSE-Skript-Browser & Schwachstellen-Skripte, Traceroute-Ansicht,
Scan-A-vs-Scan-B-Diff-Ansicht (alles in Prompt `002`).

## Fertig, wenn

- [ ] Tests oben grün, `pnpm check` grün
- [ ] Keine Shell-Aufrufe, alle Eingaben gegen Argument-Injection getestet
- [ ] Bestätigung für autorisierte Netze und intrusive Optionen im Backend **und** Frontend erzwungen
- [ ] `Network Scanner` in Navigation aktiv, Daten überleben Neustart (SQLite)
- [ ] Sichttest mit echtem Nmap gegen `127.0.0.1` (hell und dunkel, 1280 × 800 px), sonst im Bericht als offen genannt
- [ ] `README.md`, `CLAUDE.md` (Layout `commands/scanner.rs`, `services/nmap_service.rs`, Migration 2) ergänzt

Kein Commit ohne Rückfrage.
