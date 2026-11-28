# Prompt 009: Network Monitoring – Monitoring-Dashboard, historische Charts & Alerts

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/009-monitoring-dashboard-charts-alerts.md` aus.“
> Phase 5b aus `prompts/000-network-commander-prompt.md` (Abschnitt 6, 16).
> Voraussetzung: `003-speed-test-iperf3.md` (`shared/chart/`) und `008-monitoring-zabbix-verbindung-hosts.md` sind
> umgesetzt (in `prompts/done/`).
> Nach Abschluss: Prompt nach `prompts/done/` verschieben.

## Ziel

Das Modul **Network Monitoring** wird um das **Echtzeit-Monitoring-Dashboard** mit allen zehn Widgets, interaktive
**historische Charts** über sechs wählbare Zeitbereiche sowie ein vollwertiges **Alert- und Problem-Management**
(Trigger, Severity, Problemhistorie, Event Details, Eskalationsstatus, Acknowledgement an Zabbix, Übersicht der
E-Mail-/Webhook-Integrationen) erweitert.

## Entscheidungen

| Thema | Entscheidung | Warum |
|---|---|---|
| Historische Daten | Kurze Bereiche (15m, 1h, 24h) über Zabbix `history.get`; längere Bereiche (7d, 30d, Custom > 48h) automatisch über `trend.get` (Min/Avg/Max) | Verhindert Millionen Rohpunkte aus Zabbix und bleibt auch bei 30 Tagen schnell (Abschnitt 16). |
| Refresh ohne unnötiges Polling | Konfigurierbares Auto-Refresh (z. B. 30 s / 60 s / Aus), pausiert sofort wenn Ansicht nicht aktiv oder Fenster minimiert; laufende Abfragen werden nie überholt | Abschnitt 16: „Kein unnötiges Polling“; schont Zabbix-Server und CPU. |
| Benachrichtigungen | E-Mail- und Webhook-Medientypen/Aktionen werden in Zabbix ausgelesen (und optional deren Status/Aktivierung verwaltet); neue kritische Probleme erzeugen zusätzlich Einträge im lokalen `EventLog` | Abschnitt 6 & 20: Zabbix bleibt führendes Monitoring-System, kein paralleler Mailserver in der Desktop-App. |

## Backend

1. **Dashboard- & History-Abfragen (`services/zabbix_service.rs`):**
   - `zabbix_dashboard_summary(server_id) -> ZabbixDashboardSummary`: aggregiert alle 10 Dashboard-Kennzahlen aus
     Abschnitt 6 (`totalHosts`, `availableHosts`, `unavailableHosts`, `activeProblems` je Severity, aggregierter
     `networkThroughputBps`, durchschnittliche `cpuUsagePct`, `memoryUsagePct`, `interfaceTraffic`, `networkLatencyMs`,
     `systemAvailabilityPct`).
   - `zabbix_metric_history(server_id, query: MetricHistoryQuery) -> Vec<MetricSeries>`:
     - Zeitbereiche: `Last15m`, `Last1h`, `Last24h`, `Last7d`, `Last30d`, `Custom { fromTs, toTs }`.
     - Metriken: Netzwerkdurchsatz (`net.if.in`/`out`), CPU-Auslastung, RAM-Auslastung, Paketfehler, Latenz,
       Verfügbarkeit (für einzelnen Host oder Top-N-Hosts).
     - Automatischer Wechsel `history.get` ↔ `trend.get` ab > 48 h, Punktanzahl je Serie sauber begrenzt (Downsampling
       nur falls nötig mit transparentem Hinweis).
2. **Alerts & Probleme (`services/zabbix_alerts.rs`, frei von Tauri):**
   - `zabbix_problems(server_id, filter)`: aktive Probleme über `problem.get` + `trigger.get` + `event.get` (`eventId`,
     `triggerId`, `hostId`, `hostName`, `name`, `severity` 0..5, `clock`, `rClock`, `acknowledged`, `acknowledges`,
     `escalationStatus` / `alerts` aus `alert.get` inkl. Schritt, Empfänger, Zustand gesendet/fehlgeschlagen).
   - `zabbix_problem_history(server_id, range, host_id?, severity?)`: vergangene und gelöste Probleme (`event.get`).
   - `zabbix_acknowledge(server_id, event_ids, message, close_problem, change_severity?)`: ruft `event.acknowledge` auf
     und liefert das aktualisierte Ereignis zurück.
   - `zabbix_integrations(server_id)`: liest konfigurierte Medientypen (`mediatype.get`: E-Mail, Webhook, Skript) und
     zugehörige Trigger-Aktionen (`action.get`) aus Zabbix, damit E-Mail- und Webhook-Benachrichtigungen transparent
     sichtbar und prüfbar sind.
   - **EventLog-Brücke:** Neu aufgetretene Probleme ab konfigurierbarer Severity (Standard: `High` / `Disaster`) einmalig
     per `eventId` dedupliziert ins `EventLog` (`monitoring_alert`) einspeisen.
3. **Commands (`commands/monitoring.rs`):**
   - `zabbix_dashboard_summary`, `zabbix_metric_history`, `zabbix_problems`, `zabbix_problem_history`,
     `zabbix_acknowledge`, `zabbix_integrations`.

## Frontend

1. **Tab „Dashboard“ im Monitoring-Modul (`features/monitoring/monitoring-dashboard.ts`):**
   - **Alle 10 Widgets aus Abschnitt 6:** Total Hosts, Available Hosts, Unavailable Hosts, Active Problems (nach Severity
     aufgeschlüsselt), Network Throughput, CPU Usage, Memory Usage, Interface Traffic, Network Latency, System
     Availability.
   - Auto-Refresh-Schalter (Aus / 30 s / 60 s) + manueller „Aktualisieren“-Button + Zeitstempel der letzten Abfrage;
     pausiert automatisch bei `visibilitychange` oder Routenwechsel.
2. **Tab „Charts“ (`features/monitoring/monitoring-charts.ts`):**
   - Zeitbereich-Umschalter: `Last 15 Minutes`, `Last Hour`, `Last 24 Hours`, `Last 7 Days`, `Last 30 Days`, `Custom Range`
     (Datum/Zeit-Auswahl mit Validierung `from < to`).
   - Host- / Interface-Auswahl + alle 6 Diagramme über `app-chart`: Netzwerkdurchsatz über Zeit, CPU-Auslastung,
     RAM-Auslastung, Paketfehler, Latenz, Verfügbarkeit.
3. **Tab „Alerts & Probleme“ (`features/monitoring/monitoring-alerts.ts`):**
   - Aktive Trigger & Probleme in `app-data-table`, kritische Ereignisse (`High` / `Disaster`) klar hervorgehoben
     (Severity-Badge mit Farbe **und** Stufe/Icon).
   - Umschalter „Aktive Probleme“ ↔ „Problemhistorie“.
   - **Event-Detailpanel:** Trigger-Ausdruck, Zeitpunkte, Dauer, Eskalationsstatus & ausgelöste Zabbix-Benachrichtigungen
     (E-Mail / Webhook), bisherige Acknowledgements.
   - **Acknowledge-Dialog (`role="dialog"`):** Kommentar schreiben, Problem quittieren (optional schließen, sofern der
     Trigger manuelles Schließen erlaubt) – sendet direkt an Zabbix und aktualisiert sofort die Tabelle.
   - **Abschnitt „Benachrichtigungen (E-Mail & Webhooks)“:** Übersicht der am Zabbix-Server konfigurierten Medientypen
     und Aktionen.
4. **Dashboard-Anbindung (`DashboardPage`):**
   - Zeigt aktive Zabbix-Alerts und durchschnittliche Latenz aus echten Daten, sobald ein Zabbix-Server verbunden ist.

## Fallen

- **Zabbix-API-Rechte:** Ein Read-Only-Zabbix-Token darf lesen, aber nicht `event.acknowledge` ausführen. Den
  Zabbix-Fehler (`No permissions to referred object`) sauber erkennen und im Dialog verständlich erklären.
- **Zabbix-Zeiten:** Zabbix liefert Unix-Sekunden als Strings (`"1710000000"`); in Rust strikt parsen, Zeitzone erst
  bei der Anzeige im Frontend lokal formatieren.
- **Fehlende Berechtigung für `mediatype.get` / `action.get`:** Normale Zabbix-User ohne Super-Admin-Rolle sehen diese
  Endpunkte ggf. nicht → sauber abfangen und im Bereich „E-Mail & Webhooks“ als „Zabbix-Admin-Rechte erforderlich“
  anzeigen, statt das gesamte Monitoring zu blockieren.

## Tests

- **Rust, rein:** `history.get` vs. `trend.get` Bereichswahl, Parsing von Zabbix-String-Timestamps & -Floats,
  Severity-Mapping (0..5), Alert-Deduplizierung für `EventLog`, Eskalationsstatus-Aufbereitung.
- **Rust, Integration:** Mock-Zabbix-Server bedient `problem.get`, `event.get`, `event.acknowledge`, `history.get`,
  `trend.get`, `mediatype.get` (inkl. Permission-Denied-Fall); doppelte Poll-Läufe erzeugen das `EventLog`-Ereignis
  nur einmal.
- **Vitest:** `monitoring-charts-logic.spec.ts` (Zeitbereichs-Berechnung, Custom Range Validation, ECharts-Serien),
  `monitoring-alerts-logic.spec.ts` (Severity-Sortierung, Filter, Acknowledge-Validierung).

## Nicht in diesem Prompt

Anlegen/Ändern von Zabbix-Hosts, Templates oder Triggers aus der App heraus; Netzwerk-Topologie aus Zabbix-Daten
(Prompt `010`).

## Fertig, wenn

- [ ] Alle 10 Monitoring-Dashboard-Widgets zeigen echte Zabbix-Daten (oder `–` ohne Server/Daten)
- [ ] Alle 6 historischen Charts funktionieren über alle 6 Zeitbereiche inkl. Custom Range
- [ ] Aktive Alerts, Problemhistorie, Event Details, Eskalationsstatus, Acknowledgement und E-Mail-/Webhook-Übersicht
      funktionieren
- [ ] Auto-Refresh pausiert bei Inaktivität und überholt keine laufende Anfrage
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt

Kein Commit ohne Rückfrage.
