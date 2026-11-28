# Prompt 013: E2E-Tests, Performance-Audit, Sicherheits-Review, Plattformtests & Doku

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/013-e2e-performance-polish-plattform.md` aus.“
> Phase 7b aus `prompts/000-network-commander-prompt.md` (Abschnitt 11, 15, 16, 17, 18, 19).
> Voraussetzung: `001`–`012` sind umgesetzt (in `prompts/done/`).
> **Phase 1 ist ein Audit & Plan mit Halt 🛑** (Messungen, Befunde, Testmatrix).
> Nach Abschluss: Prompt und `013-e2e-performance-polish-plattform.design.md` nach `prompts/done/` verschieben.

## Ziel

Abschließende Produktionsreife der gesamten **Network Commander** Suite: reproduzierbare **End-to-End-Tests** gegen
das echte Tauri-Backend (ohne Flakiness und ohne feste `sleep`s), nachweisbare **Performance** bei großen Datenmengen,
einheitliche **Fehlerbehandlung**, vollständiger **Sicherheits- und Berechtigungs-Audit**, **Plattformtests & CI** für
macOS, Linux und Windows sowie vollständige **Dokumentation** (Architektur, Roadmap, API-Schnittstellen, README,
Screenshots, Lizenz-Notices).

## Entscheidungen

| Thema | Entscheidung | Warum |
|---|---|---|
| Deterministische E2E-Tests | Echte Tauri-App (Debug-Build) + kontrollierte Test-Werkzeuge (kleine Fake-Skripte für `nmap`, `iperf3`, `tshark` über konfigurierte Tool-Pfade + lokaler Mock-Zabbix-HTTP-Server) | Läuft verlässlich in CI auf allen Plattformen ohne Root-Rechte, ohne fremde Netze zu scannen und testet trotzdem den echten Pfad UI → IPC → Rust → ProcessManager → SQLite → UI. |
| Flaky-Schutz | Keine festen `sleep`-Pausen vor Assertions; jede Aktion wartet über Bedingungen (`actAndWait`, Zustand vor Aktion falsch, Zeitgrenzen nur gegen Hänger) – analog zu `log-commander` | Verhindert zufällig rote CI-Läufe auf langsamen Runnern. |
| Performance-Nachweis | Automatisierte `--ignored`-Mess-Tests in Rust (`measure_*`) + gemessene Werte im Bericht | Abschnitt 16: Belastbarkeit objektiv messen statt vermuten. |
| Sicherheits-Review | Separater Review-Durchgang mit expliziter Prüfliste über alle Rust-Services, Commands, SQLite-Queries, Keychain und Angular-Templates | Abschnitt 15 & 18: keine Shell-Injections, keine Secret-Leaks, kein `innerHTML` mit Fremddaten. |

## Phase 1: Audit, Messungen & Plan, dann anhalten 🛑

In `prompts/013-e2e-performance-polish-plattform.design.md` erstellen:

1. **Performance-Messungen (Ist-Zustand):**
   - Packet Analyzer: 250.000 Pakete indizieren, filtern, sortieren, 50 Seiten scrollen (Ladezeit, Paging-Latenz,
     RSS-Speicher in Rust und Webview).
   - Network Scanner: Großer Scan mit 1.000 Hosts / 10.000 Ports parsen, in SQLite speichern, laden und vergleichen.
   - Parallele Prozesse: Gleichzeitig laufendes Live-Capture + Nmap-Scan + iPerf3-Test + Zabbix-Refresh (CPU, Events,
     UI-Reaktionszeit, sauberes Shutdown ohne verwaiste Kindprozesse).
2. **Sicherheits- & Fehlerbehandlungs-Inventar:**
   - Alle `Command::new` / `ProcessManager::spawn`-Aufrufe, alle SQL-Statements, alle Keychain-Zugriffe, alle
     Dateisystem-Operationen (Path Traversal, temporäre Dateien), alle `AppError`-Codes und deren deutsche
     Fehlertexte im Frontend (`src/app/core/errors/`).
   - Suche nach vergessenen Platzhaltern, `any`-Typen, `innerHTML`, `sleep` in Tests.
3. **E2E- & Plattform-Testplan:** Welche Szenarien automatisch in CI auf macOS, Ubuntu (Xvfb) und Windows laufen und
   welche nur manuell prüfbar sind (z. B. echte Capture-Rechte mit ChmodBPF/Npcap, native OS-Dateidialoge, echter
   Zabbix-Server).

**Danach anhalten und Plan freigeben lassen.**

## Umsetzung (nach Freigabe)

1. **Performance-Optimierungen & Fehlerbehandlung:**
   - Alle im Audit gefundenen Engpässe beheben (z. B. SQLite-Transaktions-Batching, Indizes, Event-Batching,
     Speicherbegrenzungen, Signal-Updates).
   - Einheitliche, verständliche deutsche Fehlermeldungen für alle `ErrorCode`-Werte; jeder Fehlerzustand im UI bietet
     einen klaren nächsten Schritt (z. B. „Pfad prüfen“, „Erneut versuchen“, „Verbindung testen“).
   - Prüfen, dass nach dem Schließen der App und nach Prozessfehlern keine verwaisten Kindprozesse und keine
     temporären Dateien zurückbleiben.
2. **End-to-End-Testsuite (`scripts/e2e/` + `pnpm e2e`):**
   - Startet die echte Tauri-App gegen eine temporäre SQLite-Datenbank und ein Test-Verzeichnis mit deterministischen
     Fake-Tools (`nmap`, `iperf3`, `tshark`) sowie lokalem Mock-Zabbix-Server.
   - Abgedeckte Kernabläufe:
     1. App-Start, Theme-Wechsel (dark/light), Navigation durch alle 9 Module, Tastenkürzel & Globale Suche
     2. Tools & Integrations: Tool-Erkennung, eigener Pfad, Zabbix-Server anlegen & Verbindung testen
     3. Network Scanner: Scan konfigurieren, Sicherheitsbestätigung, Lauf + Ergebnis-Tabelle + Detailpanel +
        Scan-Vergleich
     4. Speed Test: iPerf3-Lauf mit Live-Diagramm, Historie, Vergleich & CSV/JSON-Export
     5. Packet Analyzer: PCAPNG öffnen, virtuelle Tabelle, Display-Filter anwenden, Paketdetails (Protokollbaum +
        Hex/ASCII-Sync), Follow TCP Stream & I/O-Graph
     6. Network Monitoring: Hosts, SNMP-Anzeige, Dashboard-Widgets, historische Charts, Alert quittieren
     7. Network Topology: Korrelierte Nodes, belegte Kante sichtbar, unverbundene IPs ohne falsche Kante, manuelle Kante
        & Position speichern
     8. Dashboard: Echte KPIs, Widget anordnen, Projekt wechseln
     9. Reports & History: Historie, Netzwerkentwicklung, PDF-/CSV-/JSON-/XML-Export
   - Alle Warteschritte bedingungsbasiert, kein `sleep` vor Prüfungen.
3. **CI & Plattformtests (`.github/workflows/ci.yml` + `scripts/flaky-hunt.mjs`):**
   - CI-Workflow für **macOS, Linux (Ubuntu) und Windows**: `pnpm check` (Frontend + Rust Clippy `-D warnings` + Rust
     Tests + Kontrastprüfung), plattformspezifische Tests (Pfade, `.exe`-Namen, CRLF, Keychain-Mock/Verhalten),
     E2E-Lauf (unter Linux mit `xvfb-run`).
   - Mehrfach-Stresstest der Rust-Tests unter Last (`flaky-hunt.mjs --runs 10`), alle Wettläufe beheben.
4. **Dokumentation & Projekt-Abschluss:**
   - `docs/architecture.md`: Schichtenmodell (Presentation / Application / Domain / Infrastructure / Native Rust),
     Datenflüsse, Tauri-Command- und Event-Referenz, SQLite-Schema, Sicherheitsmodell, Abhängigkeiten mit Begründung.
   - `docs/roadmap.md`: Alle 7 Phasen als umgesetzt dokumentiert, bewusste Abgrenzungen und mögliche künftige Ideen.
   - `README.md`: Vollständige Nutzer- und Entwicklerdokumentation (Features, Systemanforderungen, Einrichtung von
     Wireshark/TShark, Nmap, iPerf3 und Zabbix inkl. Berechtigungshinweisen je OS, Tastenkürzel, Sicherheitshinweise,
     Screenshots).
   - `CLAUDE.md`: Finaler Stand, aktuelles Dateilayout, alle Architekturentscheidungen und Prüfbefehle.
   - Lizenz-/Notice-Prüfung (`pnpm licenses:report` / `pnpm notices:check` falls Skripte vorhanden bzw. einrichten).

## Fallen

- **Plattformunterschiede bei Fake-Tools in E2E:** Unter Windows laufen `#!/bin/sh`-Skripte nicht direkt – für
  Windows entweder kleine kompilierte Test-Helper-Binaries (`cargo build --bins` / Rust-Fixtures) oder `.cmd`-Wrapper
  berücksichtigen und in `tool_service.rs` sauber kompatibel halten, ohne Sicherheitsregeln aufzuweichen!
- **WebKitGTK unter Linux (Xvfb):** Canvas-Charts (`ECharts`, `Cytoscape`) im CI-Container prüfen, ob Rendering und
  ResizeObserver stabil fertig werden.
- **Keine stummen Ausnahmen:** Was auf einer Plattform nicht live getestet werden konnte (z. B. echtes Npcap auf
  Windows ohne Runner mit Npcap), gehört klar in den Abschnitt „Offene Handprüfungen“ im Bericht.

## Tests

- `pnpm check` (inkl. `pnpm contrast`, `format:check`, `lint`, `test`, `build`, `rust:fmt`, `rust:lint`, `rust:test`)
- `pnpm e2e` (alle 9 Modul-Szenarien grün)
- Rust-Mess-Tests (`cargo test --release -- --ignored --nocapture measure_`) mit dokumentierten Kennzahlen
- `node scripts/flaky-hunt.mjs --runs 10` (0 Fehlschläge)

## Nicht in diesem Prompt

Neue fachliche Features jenseits von `000-network-commander-prompt.md`, automatische Installation externer Werkzeuge,
Signieren/Notarisieren von Release-Installern (eigenes Release-Thema).

## Fertig, wenn

- [ ] Audit- & Plan-Dokument (`013-e2e-performance-polish-plattform.design.md`) freigegeben 🛑
- [ ] Alle Performance-Messwerte (≥ 200k Pakete, großer Scan, parallele Prozesse) liegen im Zielbereich und im Bericht
- [ ] Sicherheits-Review ohne offene kritische/hohe Befunde (keine Shell-Aufrufe, keine Secret-Leaks, kein `innerHTML`
      mit Fremddaten, keine Platzhalterdaten)
- [ ] `pnpm check`, `pnpm e2e` und CI auf macOS, Linux und Windows grün
- [ ] `README.md`, `CLAUDE.md`, `docs/architecture.md`, `docs/roadmap.md`, `docs/themes.md` vollständig und aktuell
- [ ] Alle offenen Prompts aus `prompts/` abgearbeitet und nach `prompts/done/` verschoben

Kein Commit ohne Rückfrage.
