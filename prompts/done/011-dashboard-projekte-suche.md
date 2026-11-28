# Prompt 011: Dashboard-Ausbau, Projekt-/Profilverwaltung & erweiterte Globale Suche

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/011-dashboard-projekte-suche.md` aus.“
> Ergänzt Abschnitt 3 (Globale Funktionen) und Abschnitt 9 (Dashboard) aus `prompts/000-network-commander-prompt.md`.
> Voraussetzung: `001` (Nmap), `003` (iPerf3 & `shared/chart/`), `005`/`007` (TShark) und `008`/`009` (Zabbix) sind
> umgesetzt (in `prompts/done/`).
> Nach Abschluss: Prompt nach `prompts/done/` verschieben.

## Ziel

Das **Dashboard** wird zur vollständig konfigurierbaren Analyse-Zentrale mit allen acht KPI-Karten, allen sieben
Diagrammen, dem vollständigen Activity Feed, allen Quick Actions und frei hinzufügbaren, entfernbaren und anordbaren
Widgets – ausschließlich gespeist aus echten Daten der Module. Dazu kommen **Projekt- und Profilverwaltung** (saubere
Trennung verschiedener Kunden-/Netzwerkumgebungen), **Schnellzugriff auf zuletzt verwendete Analysen** und eine
**erweiterte globale Suche** über alle gespeicherten Geräte, Scans, Captures, Speed Tests und Zabbix-Hosts.

## Entscheidungen

| Thema | Entscheidung | Warum |
|---|---|---|
| Projekte / Arbeitsbereiche | Leichtgewichtige `projects`-Tabelle in SQLite (`Default`-Projekt immer vorhanden) + optionale `project_id` an Scans, Speed Tests, Captures, Topologie-Kanten und Zabbix-Server-Zuordnung | Abschnitt 3: „Projekt- und Profilverwaltung“. Ermöglicht z. B. „Büro München“ vs. „Rechenzentrum B“, ohne die Datenbank zu duplizieren; bestehende Datensätze fallen sauber ins Standardprojekt. |
| Dashboard-Konfiguration | Widget-Katalog mit stabilen IDs (`kpi-devices`, `chart-traffic`, `feed`, …), Layout (Reihenfolge, Größe, Sichtbarkeit) in `settings` (über `mergeSettings` abgesichert) gespeichert | Abschnitt 9: „Widgets können hinzugefügt, entfernt und angeordnet werden.“ Keine Fremd-Drag-Library nötig: native HTML5-Drag-and-Drop **plus** Tastatur-Buttons (hoch/runter/breiter/entfernen) für volle Barrierefreiheit. |
| Ehrliche Leerzustände | Jedes KPI und jedes Diagramm zeigt echte Daten aus SQLite/Zabbix; fehlt für ein Widget die Datenquelle (z. B. kein Zabbix verbunden), zeigt es klar „Keine Daten“ + direkten Link zum passenden Modul | Abschnitt 18: niemals Platzhalter- oder Demo-Werte. |

## Backend

1. **SQLite-Migration (`storage_service.rs`, nächste `user_version`):**
   - `projects` (`id`, `name`, `description`, `color_token`, `created_at`, `updated_at`) mit initialem Eintrag `Standard`.
   - Spalte `project_id` (mit Default auf `Standard`) an `scans`, `speed_tests`, `captures`, `topology_manual_edges`
     sowie Zuordnungstabelle `project_zabbix_servers`.
2. **Dashboard-Aggregation (`services/dashboard_service.rs`, frei von Tauri):**
   - `dashboard_snapshot(project_id) -> DashboardSnapshot`:
     - **KPIs:** `totalDevices`, `onlineDevices`, `offlineDevices`, `openPorts`, `activeAlerts`, `currentBandwidthBps`,
       `averageLatencyMs`, `lastScanAt` (jeweils `Option<…>`, echt berechnet aus dem neuesten Scan, den letzten Speed
       Tests, aktiven Zabbix-Daten und Captures des Projekts).
     - **Daten für alle 7 Diagramme aus Abschnitt 9:**
       1. `networkTraffic` (aus Zabbix Interface Traffic / aktivem Capture)
       2. `bandwidthHistory` (historische iPerf3-Messungen im Projekt)
       3. `deviceAvailability` (Online/Offline/Warning-Verlauf aus Scans & Zabbix)
       4. `protocolDistribution` (aggregierte Protokollverteilung aus letzten Captures)
       5. `openPortsDistribution` (Top-Ports/Dienste aus letztem Nmap-Scan)
       6. `networkHealth` (nachvollziehbare, dokumentierte Kennzahl aus Geräteverfügbarkeit, aktiven Alerts und
          Paketverlust – nur berechnet, wenn mindestens eine Quelle aktiv ist)
       7. `performanceHistory` (Durchsatz + Jitter/Latenz über Zeit)
     - **Zuletzt verwendete Analysen (`recentAnalyses`):** Die letzten 10 Einträge gemischt aus Scans, Packet Captures,
       Speed Tests und Monitoring-Ansichten mit Direktlink-Metadaten (`kind`, `id`, `title`, `timestamp`).
3. **Globale Suche (`services/search_service.rs`, frei von Tauri):**
   - `global_search(query, project_id, limit) -> Vec<GlobalSearchHit>`: durchsucht in SQLite (parameterisierte `LIKE`/
     FTS5-Abfrage, kein dynamisches SQL!) gespeicherte Scan-Hosts (IP, Hostname, MAC, Vendor, OS), offene Dienste,
     Scans, Captures, Speed Tests und gecachte Zabbix-Hosts.
4. **Commands (`commands/dashboard.rs` oder `commands/system.rs`):**
   - `projects_list`, `project_save`, `project_delete` (Standardprojekt nicht löschbar; beim Löschen eines Projekts
     klar entscheiden: Datensätze nach Standard verschieben oder mit Bestätigung löschen)
   - `dashboard_snapshot(project_id)`
   - `global_search(query, project_id, limit)`

## Frontend

1. **Projekt-Umschalter in Sidebar / Toolbar (`core/state/projects.store.ts`):**
   - Kompakte Projekt-Auswahl im Header/Sidebar + Verwaltungsdialog („Projekte & Profile verwalten“: anlegen, umbenennen,
     wechseln, löschen).
   - Aktives Projekt wird in `Settings` gespeichert und filtert Dashboard, Scanner-Historie, Speed-Test-Historie,
     Capture-Historie und Topologie.
2. **Konfigurierbares Dashboard (`features/dashboard/`):**
   - **Alle 8 KPI-Karten aus Abschnitt 9:** `Total Devices`, `Online Devices`, `Offline Devices`, `Open Ports`,
     `Active Alerts`, `Current Bandwidth`, `Average Latency`, `Last Scan`.
   - **Alle 7 Diagramm-Widgets aus Abschnitt 9** auf `app-chart`: `Network Traffic`, `Bandwidth History`,
     `Device Availability`, `Protocol Distribution`, `Open Ports Distribution`, `Network Health`, `Performance History`.
   - **Activity Feed** mit allen 8 Ereignistypen aus Abschnitt 9 (neues Gerät, Gerät offline, Port geöffnet/geschlossen,
     Monitoring Alert, Speed Test abgeschlossen, Packet Capture gestartet, Scan abgeschlossen).
   - **Quick Actions:** `Start Packet Capture`, `Scan Network`, `Run Speed Test`, `Open Network Topology`, `View Alerts`
     (alle 5 funktionieren direkt, keine Phase-Badges mehr).
   - **Widget „Zuletzt verwendete Analysen“** + bestehende Werkzeug-Status- und Prozess-Karten.
   - **Anpassen-Modus („Dashboard anpassen“):** Widgets aus Katalog hinzufügen, entfernen, per Drag & Drop oder
     Tastatur-Buttons umsortieren, Größe (`1 Spalte` / `2 Spalten`) umschalten, „Standardlayout wiederherstellen“.
3. **Erweiterte Globale Suche (`layout/toolbar.ts` + `search-logic.ts`):**
   - Kombiniert die bestehenden statischen Treffer (Module, Aktionen, Werkzeuge) mit asynchronen Treffern aus
     `global_search` (Geräte/IPs, Scans, Captures, Speed Tests, Zabbix-Hosts), gruppiert nach Kategorie; Klick/Enter
     navigiert direkt zum jeweiligen Datensatz.

## Fallen

- **Performance der globalen Suche:** Eingaben debouncen (150 ms), veraltete Antworten über Sequenznummer verwerfen,
  Abfrage auf max. 25 Treffer je Gruppe begrenzen.
- **Settings-Kompatibilität:** Alte `settings`-Dokumente ohne `dashboardLayout` oder `activeProjectId` müssen in
  `mergeSettings` sauber das Standard-Layout und das Standard-Projekt liefern.
- **Network Health Score:** Darf keine undurchsichtige Fantasiezahl sein – Tooltip zeigt transparent, aus welchen
  echten Messwerten der Score berechnet wurde (und `–`, wenn keine Daten vorliegen).

## Tests

- **Rust, rein:** `dashboard_service` Aggregation (leeres Projekt → alles `None`, gemischte echte Daten aus Nmap +
  iPerf3 + TShark + Zabbix → exakte KPIs & Serien, Projekt-Isolation); `search_service` (SQL-Sonderzeichen `%`, `_`, `'`
  sicher escaped, Projekt-Filter, Trefferlimit); Projekt-CRUD (Standardprojekt geschützt).
- **Vitest:** `dashboard-layout-logic.spec.ts` (Widget hinzufügen/entfernen/verschieben/Größe ändern, Migration
  unbekannter Widget-IDs), `search-logic.spec.ts` (Mergen lokaler & Backend-Treffer, Tastaturnavigation),
  `settings.models.spec.ts` für neue Felder.

## Nicht in diesem Prompt

Exportierbare PDF-/CSV-/XML-Berichte und modulübergreifende historische Vergleichs-Workbench (Prompt `012`).

## Fertig, wenn

- [ ] Alle 8 KPI-Karten, alle 7 Diagramme, Activity Feed, Quick Actions und „Zuletzt verwendete Analysen“ laufen mit
      echten Daten (ohne Platzhalter)
- [ ] Widgets lassen sich per Maus **und** Tastatur hinzufügen, entfernen und anordnen; Layout überlebt Neustart
- [ ] Projekt- und Profilverwaltung trennt Analysen sauber je Projekt
- [ ] Globale Suche findet Module, Aktionen **und** gespeicherte Hosts, Scans, Captures und Tests
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt

Kein Commit ohne Rückfrage.
