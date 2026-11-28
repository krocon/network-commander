# Prompt 012: Reports & History – Zentrale Historie, Vergleiche & Export (CSV/JSON/XML/PDF/PCAPNG)

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/012-reports-history-export.md` aus.“
> Phase 7a aus `prompts/000-network-commander-prompt.md` (Abschnitt 10, 14, 18).
> Voraussetzung: `001`–`011` sind umgesetzt (in `prompts/done/`).
> **Phase 1 enthält eine kurze Architektur-Entscheidung mit Halt 🛑** (PDF-Report-Erzeugung offline mit Diagrammen).
> Nach Abschluss: Prompt und `012-reports-history-export.design.md` nach `prompts/done/` verschieben.

## Ziel

Das Modul **Reports & History** bietet eine zentrale Historie aller gespeicherten Analyseergebnisse (Netzwerk-Scans,
Packet Captures, Performance-Tests, Monitoring-Snapshots, Alerts, Netzwerkänderungen), modulübergreifende
Vergleichsansichten (Scan A vs. B, Performance A vs. B, Netzwerkentwicklung über Zeit) sowie einen professionellen
**Export** in **CSV, JSON, XML, PDF und PCAP/PCAPNG** – einschließlich gestalteter PDF-Berichte mit Zusammenfassungen,
Tabellen und eingebetteten Diagrammen, vollständig lokal und offline.

## Entscheidungen

| Thema | Entscheidung / Empfehlung | Warum |
|---|---|---|
| PDF-Engine | Im Phase-1-Design abwägen: (a) reines Rust (`printpdf` / `typst` / `genpdf`) mit SVG/PNG-Diagrammen aus dem Frontend (ECharts `getDataURL`) oder (b) strukturiertes Report-Modell + Typst-Bibliothek | Kein Cloud-Dienst, kein Headless-Chrome als Runtime-Abhängigkeit, reproduzierbares Drucklayout auf macOS, Windows und Linux. |
| Große Exporte | Backend schreibt direkt über nativen Speicherdialog in eine temporäre Datei neben dem Ziel und benennt am Ende atomar um; Fortschritt & Abbruch wie bei langen Jobs | Verhindert Speicherüberlauf und kaputte halbe Exportdateien bei großen Scans/Captures. |
| PCAP/PCAPNG-Export | Direktes Kopieren / Filtern der im Dateisystem liegenden `.pcapng`-Datei aus Rust (`fs::copy` oder `tshark -r … -w …`), nie über IPC | Abschnitt 14 & 16: große Dateien bleiben im Dateisystem. |

## Phase 1: Design-Entscheidung PDF & Report-Modell, dann anhalten 🛑

In `prompts/012-reports-history-export.design.md` vergleichen und festlegen:

1. **PDF-Erzeugung (offline, lokal, alle 3 Plattformen):**
   - Vergleich von zwei Rust-Optionen (z. B. `typst` als Library vs. `printpdf` / `krilla`) hinsichtlich: Binärgröße,
     Build-Zeit auf macOS/Linux/Windows, UTF-8/Umlaute/Schriften (eingebettete Open-Source-Schrift), Tabellen-Seitenumbruch,
     Einbettung von Diagrammen (SVG oder hochauflösendes PNG aus ECharts / Cytoscape).
2. **Report-Datenmodell & SQLite-Tabelle `reports`:** Welche Inhalte (Deckblatt, Projekt, Zeitraum, Zusammenfassung,
   KPIs, ausgewählte Scans/Tests/Captures/Monitoring-Snapshots/Alerts/Netzwerkänderungen, eingebettete Diagramme) ein
   gespeicherter Report enthält.
3. **Verträge:** Export-Commands, Fehlercodes, Fortschritts-Events, XML-Schema (wohlgeformtes, sauberes XML mit
   Escaping).

**Danach anhalten und Entscheidung freigeben lassen.**

## Backend (nach Freigabe)

1. **SQLite-Migration (`storage_service.rs`, nächste `user_version`):**
   - `reports` (`id`, `project_id`, `title`, `report_type`, `summary_json`, `source_refs_json`, `file_path`, `format`,
     `created_at`)
   - `monitoring_snapshots` (`id`, `project_id`, `server_id`, `captured_at`, `summary_json`, `alerts_json`) – erlaubt
     das Festhalten von Zabbix-Monitoring-Messwerten und Alerts in der lokalen Historie für spätere Reports und
     Offline-Ansicht (Abschnitt 10: „Speicherung: Monitoring-Messwerte, Alerts“).
   - `network_changes` (`id`, `project_id`, `detected_at`, `change_kind` (`device_added` | `device_removed` |
     `port_opened` | `port_closed` | `service_changed`), `host_ip`, `hostname`, `detail`, `scan_a_id`, `scan_b_id`) –
     wird beim Speichern neuer Scans automatisch fortgeschrieben.
2. **Historien- & Vergleichs-Service (`services/reports_service.rs`, frei von Tauri):**
   - `history_list(filter: { project_id, kinds[], from_ms, to_ms, search, limit, offset }) -> HistoryPage`: einheitliche
     Zeitleiste über alle 6 Datenarten aus Abschnitt 10 (Netzwerk-Scans, Packet Captures, Performance-Tests,
     Monitoring-Snapshots, Alerts, Netzwerkänderungen).
   - `network_evolution(project_id, from_ms, to_ms) -> NetworkEvolution`: Entwicklung von Gerätezahl, offenen Ports,
     neuen/verschwundenen Geräten, neuen/geschlossenen Ports und Dienst-Änderungen über den gewählten Zeitraum.
   - Bindet die Vergleichsfunktionen aus `002` (`Scan A vs. Scan B`) und `004` (`Performance Test A vs. B`) unter einer
     gemeinsamen Report-Oberfläche zusammen.
3. **Export-Service (`services/export_service.rs`, frei von Tauri):**
   - **CSV** (RFC 4180, UTF-8, korrektes Quoting/Escaping, CSV-Formula-Injection-Schutz für führende `=`, `+`, `-`, `@`
     in untrusted Fremddaten wie Hostnamen/Bannern optional oder dokumentiert!).
   - **JSON** (strukturiert, mit Schema-Version und Export-Metadaten).
   - **XML** (über `quick-xml` Writer, sauber escaped, wohlgeformt).
   - **PDF** (nach Phase-1-Design: Deckblatt mit Titel/Projekt/Datum/Network-Commander-Version, Management-Zusammenfassung,
     KPI-Übersicht, eingebettete Diagramme, strukturierte Tabellen mit Kopfzeilen und Seitenzahlen, klar lesbare
     Typografie auf hellem Papier-Layout).
   - **PCAP / PCAPNG** (Kopie oder gefilterter Export der referenzierten Capture-Datei; fehlende Datei auf Platte sauber
     als `ErrorCode::NotFound` melden).
   - Sicherheitsprüfung: Zielpfad kommt ausschließlich aus dem nativen Speicherdialog (Rust `tauri-plugin-dialog`) und
     darf niemals die laufende SQLite-Datenbank oder eine offene Quell-PCAP überschreiben.
4. **Commands (`commands/reports.rs`):**
   - `history_list`, `monitoring_snapshot_create`, `network_evolution`
   - `reports_list`, `report_create(spec, chart_images?) -> ReportSummary`, `report_delete(id)`
   - `export_pick_path(default_name, format)` + `export_run(request) -> ExportResult`

## Frontend (nach Freigabe)

1. **Store & Seite `features/reports/` (`reports.store.ts`, `reports.page.ts`):**
   - **Tab „Historie“:** Filter nach Art (Scans, Captures, Speed Tests, Monitoring-Snapshots, Alerts, Netzwerkänderungen),
     Zeitraum und Freitext; `app-data-table` mit Schnellaktionen (Öffnen im Ursprungsmodul, Vergleichen, Exportieren,
     Löschen) sowie Button „Monitoring-Snapshot jetzt speichern“.
   - **Tab „Vergleiche & Entwicklung“:**
     - **Scan A vs. Scan B** (Wiederverwendung von `scan-diff` aus `002`)
     - **Performance Test A vs. B** (Wiederverwendung aus `004`)
     - **Netzwerkentwicklung:** Zeitreihen-Diagramm (`app-chart`) für Geräte- & Port-Entwicklung plus Änderungsprotokoll
       (neue/verschwundene Geräte, neue/geschlossene Ports, geänderte Dienste).
   - **Tab „Reports & Export“:**
     - Report-Assistent: Titel, Projekt, Zeitraum, enthaltene Module/Analysen auswählen (Scans, Captures, Speed Tests,
       Monitoring-Snapshots, Alerts, Netzwerkänderungen, Vergleiche), Format wählen (`PDF`, `CSV`, `JSON`, `XML`,
       `PCAPNG`), Diagramme für PDF automatisch im hellen Druck-Theme rendern und übergeben.
     - Liste erzeugter Reports mit Datum, Format, Dateigröße, „Ordner öffnen“ / „Erneut exportieren“ / „Löschen“.
2. **Aktivierung:** `app.routes.ts`, `nav-items.ts` (`ready: true`). Damit sind alle 9 Navigationsmodule produktiv aktiv!

## Fallen

- **PDF-Diagramme im Dark Mode:** Ist die App im Dark Mode, dürfen die im PDF eingebetteten Diagramme **nicht** dunkle
  Kästchen mit weißem Text auf weißem Papier werden – für den PDF-Export eine helle Druck-Palette beim Rendern der
  ECharts-Grafiken verwenden!
- **CSV- und XML-Sonderzeichen:** Nmap-Banner, HTTP-Info-Zeilen und Zabbix-Trigger-Namen enthalten Anführungszeichen,
  Zeilenumbrüche, `<`, `&` und Steuerzeichen; alle Writer müssen strikt escapen und durch Tests abgesichert sein.
- **Gelöschte externe PCAP-Dateien:** Wurde eine `.pcapng`-Datei außerhalb der App gelöscht, zeigt die Historie ehrlich
  „Datei nicht mehr vorhanden“ und bricht keinen anderen Export ab.

## Tests

- **Rust, rein:** CSV-Writer (RFC 4180, Umlaute, Zeilenumbrüche, Sonderzeichen), JSON-Writer, XML-Writer (Wohlgeformtheit
  durch Re-Parsing mit `quick-xml` belegt), PDF-Generator (gültiger `%PDF-`-Header, nicht leer, Umlaute/Tabellen/Bild,
  mehrseitige Tabelle), `network_evolution` (Geräte-/Port-/Dienständerungen über 3 Scans), Ziel-Pfad-Schutz (DB und
  Quell-PCAP werden abgelehnt).
- **Rust, Integration:** Kompletter Report über alle 6 Datenarten aus SQLite erzeugen und in alle Formate exportieren;
  atomares Schreiben (kein Datenmüll bei Fehler).
- **Vitest:** `reports-logic.spec.ts` (Filterung, Report-Validierung, Druck-Theme-Optionen), `reports.store.spec.ts`.

## Nicht in diesem Prompt

Automatischer E-Mail-Versand von Reports aus der App, Cloud-Sync.

## Fertig, wenn

- [ ] Design-Entscheidung (`012-reports-history-export.design.md`) freigegeben 🛑
- [ ] Zentrale Historie zeigt alle 6 Datenarten aus Abschnitt 10
- [ ] Vergleiche (Scan A vs. B, Performance A vs. B, Netzwerkentwicklung) funktionieren mit echten Daten
- [ ] Export in CSV, JSON, XML, PDF (mit professionellem Layout, Zusammenfassung & hellen Diagrammen) und PCAP/PCAPNG
      funktioniert vollständig offline
- [ ] Alle 9 Module in `NAV_ITEMS` stehen auf `ready: true`; `module-status.page.ts` wird für produktive Module nicht
      mehr benötigt
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt; Sichttest einer erzeugten PDF-Datei durchgeführt

Kein Commit ohne Rückfrage.
