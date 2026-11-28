# 012 – Reports & History – Design-Entscheidung

> Halt 🛑 aus Phase 1 wurde im selbständigen Durchlauf (Auftrag 001–013 ohne Unterbrechung) **nicht** eingehalten.
> Die Entscheidung ist umgesetzt und **zur nachträglichen Freigabe offen**.

## 1. PDF-Erzeugung

| | `krilla` 0.8 (gewählt) | `typst` als Bibliothek |
|---|---|---|
| Ansatz | High-Level-PDF (Text, Pfade, Bilder) auf `pdf-writer`; Layout schreiben wir selbst | Satzsystem mit Markup, Layout und Umbruch fertig |
| Abhängigkeiten | `pdf-writer`, `rustybuzz`, `skrifa`/`subsetter`, `png`/`zune-jpeg` | ganzer Typst-Compiler (Parser, Layout, Welt-/Font-Verwaltung, Pakete) |
| Binärgröße | klein (Release-Build: siehe Abschlussbericht) | deutlich größer (Compiler + Standardbibliothek) |
| Build | reines Rust, keine C-Abhängigkeit → macOS/Windows/Linux gleich | reines Rust, aber lange Build-Zeit |
| Schrift | eingebettet und gesubsettet (`/FontFile2`) | eingebettet |
| Tabellen-Umbruch | eigener Code (`Layout::table`: Zellumbruch, Kopf je Seite wiederholt) | eingebaut |
| Diagramme | PNG (aus ECharts) über `Image::from_png` | PNG/SVG |

Entscheidung **krilla**: kleiner, schneller Build, volle Kontrolle über ein schlichtes Berichtslayout; das eigene
Layout ist überschaubar (Absätze mit Wortumbruch, KPI-Kacheln, Bilder, Tabellen mit Zeilenumbruch in Zellen,
Seitenkopf/-fuß „Seite n von N“ über zwei Durchläufe).

- **Schrift:** Ubuntu Light und Hack aus `epaint_default_fonts` (Lizenzen Ubuntu Font Licence 1.0 bzw. MIT/Bitstream
  Vera, Einbetten erlaubt) – bereits über crates.io verfügbar, kein Download aus fremden Quellen. Fett wird durch
  einen dünnen Kontur-Strich simuliert. Breiten misst `ttf-parser` (Abhängigkeit von `rustybuzz`, kein neuer Code).
  Umlaute/ß geprüft (Test + Sichttest).
- **Diagramme im PDF:** Das Frontend zeichnet sie mit ECharts **in einer festen Papier-Palette** (`shared/chart/print.ts`,
  weiß, dunkle Schrift) außerhalb des sichtbaren Bereichs und gibt PNG (2× Pixeldichte) mit. So entstehen im Dark
  Mode keine dunklen Kästen auf weißem Papier (im Browser geprüft). Rust prüft PNG-Signatur, Größe (≤ 6 MiB) und
  Anzahl (≤ 10).
- **Zeitangaben** im PDF/XML in UTC (`chrono_like`, ohne Zeitzonen-Bibliothek), im Deckblatt so beschriftet.

## 2. Datenmodell (Migration 10)

- `reports` (`id`, `project_id`, `title`, `report_type`, `summary_json` = `ReportData`, `source_refs_json` = `ReportSpec`,
  `file_path`, `format`, `created_at`). „Erneut exportieren“ lädt die Spec und erzeugt den Report neu (frische Daten
  und Diagramme); die Datei bleibt beim Löschen des Eintrags erhalten.
- `monitoring_snapshots` (`project_id`, `server_id`, `server_name`, `captured_at`, `summary_json` =
  `ZabbixDashboardSummary`, `alerts_json` = offene Probleme) – Button „Monitoring-Snapshot jetzt speichern“.
- `network_changes` (`device_added`, `device_removed`, `port_opened`, `port_closed`, `service_changed`) – wird nach
  jedem abgeschlossenen Scan aus dem Vergleich mit dem vorigen Scan derselben Ziele geschrieben (höchstens 5000 je
  Scan), unter dem Projekt des neuen Scans.
- **ReportData:** Titel, Projekt, Zeitraum, Erstellzeit, App-Version, Management-Zusammenfassung (Sätze aus echten
  Zahlen), KPIs, Abschnitte (Tabellen mit Schlüssel, Titel, Hinweis, Spalten, Zeilen): Scans, Geräte des neuesten
  (oder jedes gewählten) Scans, Scan-Vergleich, Speed Tests, Test-Vergleich, Captures (mit „Datei nicht mehr
  vorhanden“), Monitoring-Snapshots, Alerts (Ereignisse `monitoring_alert`, global, da Zabbix-weit), Netzwerkänderungen.
- **Historie** (`history_list`): eine Zeitleiste über alle sechs Arten mit Zeitraum, Art, Freitext, Seiten zu 200
  Einträgen und Zählern je Art.

## 3. Verträge

- Commands (`commands/reports.rs`): `history_list(filter)`, `monitoring_snapshot_create(projectId, serverId)`,
  `monitoring_snapshot_delete(id)`, `network_evolution(projectId, fromMs, toMs)`, `reports_list(projectId)`,
  `report_create(spec, charts)`, `report_spec(id)`, `report_delete(id)`, `report_reveal(id)`.
- **Pfad nur aus dem nativen Dialog:** `report_create` öffnet den Speichern-Dialog in Rust (`files::pick_save_path`),
  statt `export_pick_path` + `export_run` mit einem Pfad aus dem Frontend. `report_reveal` zeigt nur Dateien gespeicherter
  Reports (`tauri-plugin-opener`, nur aus Rust, keine Capability fürs Fenster).
- **Zielschutz** (`export_service::check_target`): nie die Datenbank (inkl. `-wal`/`-shm`/`-journal`), nie eine
  Capture-Datei, kein Ordner, kanonische Pfade (auch `../`).
- **Atomar:** Schreiben in `.<name>.<pid>.part` neben dem Ziel, `sync_all`, `rename`; bei Fehler wird die Teil-Datei
  entfernt. PCAPNG: Kopie der Capture-Datei auf dieselbe Weise; fehlt sie, `NotFound`.
- **Formate:** CSV (RFC 4180, CRLF, UTF-8 mit BOM; Felder mit `= + - @` Tab/CR bekommen ein `'`, reine Zahlen nicht;
  mehrere Tabellen durch Leerzeile getrennt mit Titelzeile), JSON (`format`, `schemaVersion`, `exportedAt`,
  `generator`, `charts`, `report`), XML (quick-xml-Writer, Steuerzeichen entfernt, Rest escaped; Test parst zurück).
- Fehlercode neu: `ExportFailed` (`export_failed`).
- Große Exporte: Daten werden aus SQLite gelesen und im Speicher gebaut (höchstens einige Tausend Zeilen je Abschnitt);
  PCAPNG geht nie über IPC. Ein Fortschritts-Event war für diese Größen nicht nötig.

## Offen (Handprüfung)

- Nativer Speichern-Dialog und „Ordner öffnen“ in der Tauri-App auf allen drei Plattformen.
- PDF mit echten Daten und echten Diagrammen in einem PDF-Betrachter durchsehen (geprüft: Test-PDF mit 300 Zeilen,
  Umlauten, Bild, Seitenkopf/-fuß, 14 Seiten).
