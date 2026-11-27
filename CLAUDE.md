# CLAUDE.md – Network Commander

> Leitfaden für Claude (und Menschen). Netzwerk-Analyse-Suite: Tauri 2 + Angular 22 (zoneless, Signals, OnPush) + Rust.
> Vereint TShark/Wireshark, Nmap, Zabbix und iPerf3 in einer Oberfläche. Architektur und Arbeitsweise analog zu
> **log-commander** (gleicher Autor). Auftrag: `prompts/000-network-commander-prompt.md` (7 Phasen).

## Stand

**Phase 1 (Grundgerüst) ist umgesetzt**: Layout und Navigation, Farbschemata, SQLite, Prozessverwaltung, Tool Detection.
Die Module Packet Analyzer, Network Scanner, Monitoring, Speed Test, Topology und Reports zeigen eine Statusseite
(„Noch nicht umgesetzt – geplant für Phase N“), keine Beispieldaten.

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
  app/layout/                  sidebar, toolbar (+ search-logic), statusbar, process-panel (+ process-logic),
                               notification-panel
  app/shared/                  data-table (GuiExpert Table), text-viewer (editlicious), icon (Lucide), status-badge,
                               splitter, format
src-tauri/src/                 Rust; nur lib.rs und commands/ kennen Tauri
  commands/                    system, tools, processes, settings, events (dünn)
  services/process_manager.rs  zentrale Prozessverwaltung (Start, Stop, Restart, Ausgabe, Zeitlimit)
  services/tool_service.rs     Tool Detection (PATH + übliche Ordner, eigener Pfad, Version)
  services/storage_service.rs  SQLite: Migrationen, settings, tool_config, events
  services/event_log.rs        Ereignis speichern und melden in einem Schritt
  services/mod.rs              Trait Notifier (Events ans Frontend), Recorder für Tests
  models.rs, error.rs          DTOs, AppError
scripts/                       check-contrast.mjs, theme-lib.mjs
```

## Entscheidungen

- **Kein Shell-Aufruf, nirgends.** Externe Programme laufen nur über `ProcessManager::spawn(ProcessSpec)`: absoluter
  Programmpfad plus Argumentliste (`tokio::process::Command`), kein `sh -c`, kein zusammengesetzter String. Das Frontend
  hat kein Command, das ein beliebiges Programm startet; `commandLine` ist nur Anzeige. Spätere Module bauen ihre
  Argumente in Rust aus geprüften, typisierten Optionen.
- **Prozessausgabe begrenzt und gebündelt:** je Prozess höchstens 5000 Zeilen / 2 MiB (ältere werden gezählt und
  verworfen), Zeile bei 16 KiB gekappt, Events `process://output` in Stapeln (256 Zeilen oder 50 ms). Das Frontend hält
  Ausgabe nur für den gewählten Prozess. Beim Beenden der App werden alle Prozesse gestoppt (`kill_on_drop` dazu).
- **Tool Detection:** `PATH`, dann übliche Ordner je Plattform (eine aus dem Finder gestartete App hat einen kurzen
  `PATH`). Version über `--version` mit 10 s Zeitlimit. **Wireshark wird nie gestartet** (GUI): Version vom TShark im
  selben Ordner. Ein eigener Pfad muss absolut, ausführbar und wie das Werkzeug benannt sein, damit die Einstellung
  kein Weg ist, ein anderes Programm zu starten. Nichts wird heruntergeladen oder installiert; die Seite nennt Quelle
  und üblichen Paketmanager-Befehl als Text.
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
  Build-Skripte von Abhängigkeiten aus (`ERR_PNPM_IGNORED_BUILDS` am Ende von `pnpm install` ist erwartet; Build und
  Tests laufen ohne sie). Beides bleibt so.

## Arbeitsweise

- UI-Texte Deutsch (Modulnamen wie im Auftrag englisch), Code und Kommentare Englisch.
- Reine Logik in eigene Dateien mit Spec (`*-logic.ts`), Komponenten zeichnen nur. Backend nur über `BackendApi`.
- Rust: Logik ohne Tauri, Commands dünn. Tests warten auf den Zustand (`ProcessManager::wait`), nie eine feste Pause.
- Farben nur als Tokens in `src/styles.scss`, für dark **und** light, danach `pnpm contrast`.
- Fremddaten (Ausgabe externer Programme) nie per `innerHTML`.
- Kein Commit, kein Push ohne Rückfrage. Vor Abschluss `pnpm check`.
- Nur von Hand prüfbar: nativer Dateidialog, Fensterrahmen-Farbe, Start aus dem Finder (kurzer `PATH`).
