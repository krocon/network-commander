# Prompt 004: Speed Test – Automatisierung, Testreihen, Standortvergleiche & Trends

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/004-speed-test-automatisierung-vergleich.md` aus.“
> Phase 3b aus `prompts/000-network-commander-prompt.md` (Abschnitt 7, 10, 14).
> Voraussetzung: `003-speed-test-iperf3.md` ist umgesetzt (in `prompts/done/`).
> Nach Abschluss: Prompt nach `prompts/done/` verschieben.

## Ziel

Speed Tests lassen sich automatisieren und über Zeit und Standorte auswerten: wiederkehrende, zeitgesteuerte Messungen
(solange die App läuft), sequenzielle Testreihen über mehrere Ziele oder Profile, direkter Vergleich zweier Messungen
(Test A vs. Test B), Standortvergleiche und historische Performance-Entwicklung als Zeitreihen-Diagramm.

## Entscheidungen

| Thema | Entscheidung | Warum |
|---|---|---|
| Scheduler | In-App-Scheduler in Rust (`tokio::time`), klar als „aktiv solange Network Commander läuft“ gekennzeichnet | Kein heimlicher OS-Daemon/Cron-Eingriff, volle Kontrolle über `ProcessManager` und sauberes Beenden beim Schließen. |
| Überlappungsschutz | Höchstens ein automatischer Speed-Test gleichzeitig; ist der vorherige noch aktiv, wird der Lauf übersprungen und als Ereignis protokolliert | Parallele iPerf3-Läufe verfälschen ihre eigenen Bandbreitenmessungen. |
| Testreihen | Geordnete Liste aus Profilen/Zielen mit konfigurierbarer Pause dazwischen, abbrechbar als ein Auftrag | Ermöglicht vergleichbare Messungen (z. B. TCP + UDP + Reverse nacheinander oder mehrere Standorte). |

## Backend

1. **SQLite-Migration (`storage_service.rs`, nächste `user_version`):**
   - `speed_test_schedules` (`id`, `name`, `profile_id`, `location`, `interval_mins`, `enabled`, `next_run_at`,
     `last_run_at`, `last_test_id`, `created_at`)
   - `speed_test_series` (`id`, `name`, `pause_secs`, `items_json`, `created_at`)
   - Spalte `series_run_id` / `schedule_id` an `speed_tests`, damit zusammengehörige Messungen gruppiert werden können.
2. **Scheduler & Testreihen (`services/iperf_scheduler.rs`, frei von Tauri):**
   - Hintergrund-Task in Rust prüft fällige Zeitpläne (mindestens 1 Minute Abstand), startet Messungen über `IperfService`,
     verhindert Überlappungen, meldet Zustand per Event `iperf://schedule`.
   - Testreihen-Runner führt Einträge sequenziell mit konfigurierter Pause aus, meldet Fortschritt (`Schritt k von n`) und
     lässt sich jederzeit abbrechen.
   - Beim App-Shutdown sauber abbrechen (`CancellationToken` / `watch`-Kanal).
3. **Auswertung & Vergleich (`services/iperf_analytics.rs`, frei von Tauri):**
   - `compare_speed_tests(test_a_id, test_b_id) -> SpeedTestComparison`: absolute und prozentuale Deltas für Download,
     Upload, Avg/Max/Min, Jitter, Packet Loss, Retransmissions + überlagerte Intervallreihen.
   - `location_comparison(filter) -> Vec<LocationStats>`: Aggregation je Standort (`location`): Anzahl Läufe, Mittelwert,
     Median, Min, Max für Download/Upload, Jitter, Packet Loss.
   - `performance_history(filter: location, server, protocol, from_ms, to_ms) -> Vec<PerformancePoint>` für Zeitreihen.
4. **Commands (`commands/iperf.rs`):**
   - `iperf_schedules_list`, `iperf_schedule_save`, `iperf_schedule_toggle`, `iperf_schedule_delete`
   - `iperf_series_list`, `iperf_series_save`, `iperf_series_delete`, `iperf_series_run`, `iperf_series_stop`
   - `iperf_compare(test_a_id, test_b_id)`, `iperf_location_stats(filter)`, `iperf_history_series(filter)`

## Frontend

1. **Tab „Automatisierung“ im Speed-Test-Modul:**
   - **Zeitgesteuerte Messungen:** Zeitplan anlegen (Name, Profil, Standort-Tag, Intervall in Minuten/Stunden), aktivieren /
     pausieren, Anzeige nächster & letzter Lauf, deutlicher Hinweis dass Zeitpläne bei geschlossener App pausieren.
   - **Testreihen:** Mehrere Profile/Ziele zusammenstellen, Reihenfolge ändern (auch per Tastatur), Pause festlegen,
     Starten & Stoppen mit Fortschrittsanzeige.
2. **Tab „Vergleich & Trends“:**
   - **Test A vs. Test B:** Zwei gespeicherte Messungen gegenüberstellen (KPI-Delta-Karten + überlagertes Intervall-Diagramm
     über `app-chart`).
   - **Standortvergleiche:** Gruppiertes Balken-/Übersichtsdiagramm + Tabelle je Standort (Download, Upload, Jitter, Verlust).
   - **Historische Performance-Entwicklung:** Zeitreihen-Diagramm über gewählten Zeitraum und Filter (Standort, Server,
     Protokoll) mit Zoom.

## Fallen

- **Zeitverschiebung / Ruhezustand:** Nach dem Aufwachen des Rechners darf der Scheduler nicht 50 verpasste Läufe
  nachholen – sondern genau einmal laufen (oder auf das nächste Intervall neu ansetzen) und dies sauber testen.
- **Standortnamen:** Leere oder nur aus Leerzeichen bestehende Standorte einheitlich als „Ohne Standort“ behandeln.

## Tests

- **Rust, rein:** `iperf_analytics` (Deltas inkl. Division-durch-Null bei 0-Werten, Median/Min/Max je Standort, Filter nach
  Zeitraum/Protokoll); `iperf_scheduler` (Fälligkeitsberechnung, kein Nachholen nach Ruhezustand, Überlappungsschutz).
- **Rust, Integration:** Testreihe mit 2 Schritten gegen Fake-`iperf3` läuft sequenziell durch, Abbruch nach Schritt 1
  stoppt sauber, Scheduler-Lauf speichert `schedule_id` in SQLite.
- **Vitest:** `speed-test-compare-logic.spec.ts` (Delta-Formatierung, Trend-Aufbereitung, Standort-Aggregation).

## Nicht in diesem Prompt

Systemweite OS-Hintergrunddienste (`launchd`/`systemd`/Windows Service) außerhalb der laufenden App, PDF-Berichte
(Prompt `012`).

## Fertig, wenn

- [ ] Zeitgesteuerte Messungen und Testreihen laufen, überlappen nicht und stoppen sauber bei Abbruch/Shutdown
- [ ] Test A vs. B, Standortvergleiche und historische Performance-Entwicklung zeigen echte gespeicherte Daten
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt

Kein Commit ohne Rückfrage.
