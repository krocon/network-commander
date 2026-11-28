# Prompt 014: Tool-Installer – Rust-Backend (Paketmanager-Erkennung, Plan & Ausführung für macOS, Linux, Windows)

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/014-tool-installer-backend.md` aus.“
> Erweiterung nach Abschluss von `001`–`013` (alle in `prompts/done/`).
> Voraussetzung: `013` ist umgesetzt (`prompts/done/`), `pnpm check` ist grün.
> **Phase 1 enthält eine kurze Architektur- & Sicherheits-Entscheidung mit Halt 🛑** (gezielte Öffnung der bisherigen
> Abgrenzung „nichts wird installiert“, Plattform-Paketmanager & Rechte-Handling auf macOS, Linux und Windows).
> Nach Abschluss: Prompt und `014-tool-installer-backend.design.md` nach `prompts/done/` verschieben.

## Ziel

Das Rust-Backend erhält einen sicheren, vollständig getesteten **Tool-Installer-Service** (`ToolInstallerService`), der
auf **macOS, Linux und Windows** fehlende externe Werkzeuge (`tshark`, `wireshark`, `nmap`, `iperf3`) über den lokal
vorhandenen System-Paketmanager installieren kann – **ausschließlich auf ausdrücklichen, bestätigten Nutzerbefehl**,
ohne Shell-Aufruf, mit fester Paket-Whitelist im Rust-Code, Live-Ausgabe im `ProcessManager`, sauberem Abbruch,
automatischem Re-Detect nach Abschluss und ehrlichen Fallback-Befehlen für Sonderfälle (z. B. fehlender Paketmanager,
fehlendes `pkexec` unter Linux oder interaktive GUI-Casks mit `sudo` unter macOS).

Dieser Prompt baut das komplette Rust-Backend inkl. DTOs, Commands, Events und Tests. Die Oberfläche in *Tools &
Integrations* folgt in `prompts/015-tool-installer-ui-integration.md`.

## Entscheidungen (verbindlich)

| Thema | Entscheidung | Warum |
|---|---|---|
| Kein Shell-Aufruf | Jeder Installationsschritt läuft ausschließlich über `ProcessManager::spawn(ProcessSpec)` mit absolutem Programmpfad des Paketmanagers und statisch gebauter Argumentliste – kein `sh -c`, kein `cmd /C`, kein PowerShell-String. | Hält das zentrale Sicherheitsmodell aus `docs/architecture.md` unverletzt. |
| Feste Paket-Whitelist | Das Frontend übergibt **nur** `Vec<ToolId>` und `confirmed: bool`. Paketnamen, Flags, Paketmanager-Pfade und Umgebungsvariablen stammen ausschließlich aus Konstanten in Rust. | Kein Arbitrary-Package- oder Argument-Injection aus dem Webview möglich. |
| Bestätigungspflicht | `tools_install_start` verlangt `confirmed: true`; sonst `ErrorCode::InvalidInput`. Nie still oder beim App-Start ausführen. | System-Änderungen erfolgen nur nach bewusster Nutzerfreigabe. |
| Serieller Einzellauf | Höchstens ein Installationslauf gleichzeitig (ein zweiter Start liefert `ErrorCode::InvalidInput`). Schritte innerhalb eines Laufs laufen sequenziell, ein Fehler bricht optional/konfigurierbar nicht stumm ab, sondern wird pro Tool sauber dokumentiert (andere unabhängige Tools laufen weiter, außer Nutzer bricht ab). | Klare Zuordnung von `process_id`, Fortschritt, Fehlern und Paketmanager-Locks (`apt`/`dpkg`/`brew`/`winget` mögen keine parallelen Instanzen). |
| Deduplizierung gemeinsamer Pakete | Unter Windows installieren `tshark` und `wireshark` dasselbe Paket (`WiresharkFoundation.Wireshark`). Werden beide angefordert, wird das Paket nur **einmal** ausgeführt und beiden Tools im Ergebnis zugeordnet. | Verhindert doppelte Installer-/UAC-Läufe. |
| Ehrliche Grenzen | Was ohne TTY/Elevation nicht zuverlässig funktioniert (z. B. macOS `brew install --cask wireshark` wegen `sudo`-Passwortabfrage bei `stdin: null`, Linux ohne `pkexec`, fehlender Paketmanager), wird im Plan als `manual_terminal` eingestuft und bekommt einen exakten, kopierbaren Befehl statt eines zum Scheitern verurteilten Prozesses. | Verhindert hängende oder kryptisch fehlschlagende Installationen. |
| Automatisches Re-Detect | Nach Abschluss (auch bei Teilerfolg oder Abbruch) ruft der Service `ToolService::detect_all()` auf, sendet den finalen `tools://install`-Status (inkl. aktualisierter Tool-Erkennung) und schreibt genau ein zusammenfassendes Ereignis ins `EventLog`. | Frontend und Activity Feed sind sofort auf dem neuesten Stand. |

## Phase 1: Design & Sicherheits-Abgrenzung, dann anhalten 🛑

In `prompts/014-tool-installer-backend.design.md` konkret prüfen und festlegen:

1. **Plattform-Matrix (macOS, Linux, Windows):**
   - **macOS (`brew`):**
     - Suche nach `brew` in `PATH` + `/opt/homebrew/bin/brew`, `/usr/local/bin/brew`.
     - Pakete:
       - `tshark` → `brew install wireshark` (`eligibility: direct`, CLI-Formula ohne Admin-Passwort)
       - `nmap` → `brew install nmap` (`eligibility: direct`)
       - `iperf3` → `brew install iperf3` (`eligibility: direct`)
       - `wireshark` → `brew install --cask wireshark` (`eligibility: manual_terminal`, `requires_admin: true`, weil der Cask-Installer unter macOS häufig ein Admin-Passwort verlangt und `ProcessManager` `stdin: null` setzt)
     - Umgebungsvariablen für `brew`: `NONINTERACTIVE=1`, `HOMEBREW_NO_AUTO_UPDATE=1` (dokumentieren, warum: verhindert Minuten-Hänger vor dem ersten Paket).
     - `post_install_note` für `tshark`/`wireshark`: Hinweis auf ChmodBPF (`brew install --cask wireshark-chmodbpf` bzw. Wireshark-Installationspaket) für Live-Mitschnitte ohne Root.
     - `fallback_hint` wenn `brew` fehlt: Hinweis auf `https://brew.sh` und die offiziellen Download-Seiten.
   - **Windows (`winget`):**
     - Suche nach `winget.exe` in `PATH` + `%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe`.
     - Pakete (jeweils mit `--exact --accept-package-agreements --accept-source-agreements --disable-interactivity` prüfen – im Design klären, ob `--disable-interactivity` bei UAC-Installern wie Nmap/Wireshark sauber funktioniert oder weggelassen werden muss, damit Npcap/UAC-Dialoge erscheinen):
       - `tshark` & `wireshark` → gemeinsames Paket `WiresharkFoundation.Wireshark` (`eligibility: elevated_prompt`, `requires_admin: true`)
       - `nmap` → `Insecure.Nmap` (`eligibility: elevated_prompt`, `requires_admin: true`)
       - `iperf3` → `ar51an.iPerf3` (`eligibility: direct` oder `elevated_prompt`, im Design festlegen)
     - `winget`-Sonder-Exit-Codes dokumentieren (z. B. `APPINSTALLER_CLI_ERROR_UPDATE_NOT_APPLICABLE` / bereits aktuell installiert als Erfolg werten oder sauber prüfen).
     - `post_install_note`: Hinweis auf Npcap für Live-Mitschnitte und darauf, dass `ToolService` auch `Program Files` direkt durchsucht (kein App-Neustart nötig).
   - **Linux (`pkexec` + `apt-get` / `dnf` / `pacman` / `zypper`):**
     - Erkennung in fester Priorität: `apt-get`, `dnf`, `pacman`, `zypper` (in `PATH` + `/usr/bin`, `/bin`, `/usr/sbin`, `/sbin`), plus Suche nach `pkexec`.
     - Paketnamen je Manager explizit tabellieren (`tshark`, `wireshark`, `nmap`, `iperf3`; Sonderfälle wie `wireshark-cli` / `wireshark-qt` bei `pacman` oder `wireshark` bei `dnf`/`zypper` prüfen!).
     - Mit `pkexec`: `program = <pkexec-path>`, `args = [<pkg-mgr-path>, ...]` (`eligibility: elevated_prompt`, `requires_admin: true`). Bei `apt-get`: `DEBIAN_FRONTEND=noninteractive` (über `/usr/bin/env` nur wenn absolut geprüft, oder `apt-get -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold install -y <pkg>` — im Design die sauberste Variante ohne Shell festlegen!).
     - Ohne `pkexec` (oder unbekannte Distribution ohne unterstützten Manager): alle Schritte `manual_terminal` mit passendem `sudo ...`-Befehl bzw. Download-Hinweis.
     - `post_install_note` für `tshark`/`wireshark`: Hinweis auf Gruppe `wireshark` (`sudo usermod -aG wireshark $USER` + Neuanmeldung) / `dpkg-reconfigure wireshark-common`.
2. **DTO- & Command-Verträge** (exakte Feldnamen, JSON `camelCase`, `snake_case`-Enums, Event-Name `tools://install`).
3. **Fehlercodes & Zeitlimits:** Prüfen, ob bestehende `ErrorCode`-Werte reichen (`Unsupported`, `NotFound`, `InvalidInput`, `ProcessFailed`, `PermissionDenied`) oder ein neuer Code nötig ist; Timeout je Paket (z. B. 10 Min.) und Abbruchverhalten (inkl. `AppState`-Shutdown in `lib.rs`).
4. **Sicherheits-Abgrenzung:** Dokumentieren, wie `docs/roadmap.md` („nichts wird installiert / Rechte werden nie erhöht“) präzisiert wird, ohne das Sicherheitsmodell (keine Shell, kein automatischer Download, feste Whitelist, explizite Bestätigung) aufzuweichen.

**Danach anhalten und Design freigeben lassen.**

## Backend (nach Freigabe)

### 1. DTOs (`src-tauri/src/models.rs` oder `src-tauri/src/models/installer.rs`)

Alle Typen mit `#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]` und `#[serde(rename_all = "camelCase")]` (Enums `snake_case`):

- `PackageManagerId`: `Homebrew`, `Winget`, `Apt`, `Dnf`, `Pacman`, `Zypper`
- `PackageManagerInfo`: `{ id: PackageManagerId, name: String, executable_path: String, elevation_tool: Option<String> }`
- `InstallEligibility`: `Direct`, `ElevatedPrompt`, `ManualTerminal`
- `ToolInstallStep`:
  - `tool: ToolId`
  - `tool_name: String`
  - `package_id: String` (eindeutiger Paket-Schlüssel zur Deduplizierung, z. B. `WiresharkFoundation.Wireshark`)
  - `display_command: String` (reiner Anzeige-/Kopiertext, wird nie ausgeführt)
  - `eligibility: InstallEligibility`
  - `requires_admin: bool`
  - `already_installed: bool`
  - `reason: Option<String>` (z. B. warum `manual_terminal`)
  - `post_install_note: Option<String>`
- `InstallPlan`:
  - `os: String`
  - `manager: Option<PackageManagerInfo>`
  - `steps: Vec<ToolInstallStep>`
  - `combined_command: Option<String>` (ein kompakter, kopierbarer Gesamtbefehl für alle fehlenden Tools)
  - `manual_command: Option<String>` (separater Kopierbefehl falls einzelne Tools `manual_terminal` sind, z. B. macOS `brew install --cask wireshark`)
  - `fallback_hint: Option<String>` (z. B. wenn kein Paketmanager gefunden wurde)
- `InstallRunState`: `Idle`, `Running`, `Completed`, `PartialFailure`, `Failed`, `Cancelled`
- `InstallStepState`: `Pending`, `Running`, `Succeeded`, `Failed`, `Skipped`
- `InstallToolResult`:
  - `tool: ToolId`
  - `package_id: String`
  - `state: InstallStepState`
  - `process_id: Option<u64>`
  - `exit_code: Option<i32>`
  - `message: Option<String>`
- `InstallStatus`:
  - `run_id: u64`
  - `state: InstallRunState`
  - `current_tool: Option<ToolId>`
  - `results: Vec<InstallToolResult>`
  - `started_at: Option<i64>`
  - `ended_at: Option<i64>`

### 2. Service (`src-tauri/src/services/tool_installer.rs`, frei von Tauri)

- `ToolInstallerService`:
  - Abhängigkeiten: `ToolService`, `ProcessManager`, `EventLog`, `Arc<dyn Notifier>`.
  - Reine Planungsfunktion `build_plan(os, search_dirs, current_statuses, requested_tools)` (ohne globale Seiteneffekte, direkt für alle 3 Plattformen per Unit-Test testbar!).
  - `plan(&self, requested: Option<Vec<ToolId>>) -> AppResult<InstallPlan>`:
    - Holt aktuellen Tool-Status über `ToolService::detect_all()`.
    - Wenn `requested` `None` ist: alle Tools mit `!available` (in fester Reihenfolge `ToolId::ALL`).
    - Wenn `requested` `Some(list)`: deduplizierte Auswahl; leere Liste erlaubt (liefert leeren Plan).
  - `start(&self, requested: Vec<ToolId>, confirmed: bool) -> AppResult<InstallStatus>`:
    - Prüft `confirmed == true` → sonst `ErrorCode::InvalidInput`.
    - Prüft, dass kein Lauf aktiv ist → sonst `ErrorCode::InvalidInput`.
    - Erstellt Plan; filtert auf ausführbare Schritte (`Direct` | `ElevatedPrompt`, `!already_installed`). Gibt es keinen ausführbaren Schritt → `ErrorCode::Unsupported` mit klarer Begründung (z. B. fehlender Paketmanager oder nur manuelle Schritte).
    - Dedupliziert Schritte mit identischem `package_id` für die Prozessausführung, führt aber alle zugehörigen `ToolId`s in `results` (beide bekommen dieselbe `process_id` und denselben Endzustand).
    - Startet Hintergrund-Task (`tokio::spawn`), der die eindeutigen Pakete sequenziell über `ProcessManager::spawn(ProcessSpec)` (mit `tool: "installer"`, aussagekräftigem `label`, festem Timeout z. B. 600 s) abarbeitet.
    - Sendet bei jedem Zustandswechsel das Modul-Event `"tools://install"` über `Notifier::module_event`.
    - Bei Abbruch (`stop()`): stoppt den aktuellen Prozess über `ProcessManager::stop`, markiert verbleibende `Pending`-Schritte als `Skipped` und setzt `InstallRunState::Cancelled`.
    - Am Ende jedes Laufs: ruft `ToolService::detect_all().await` auf, schreibt ein `EventLog`-Ereignis (`tool_install_finished` mit `Severity::Success` / `Warning` / `Error`) und emittiert den finalen `InstallStatus`.
  - `stop(&self) -> AppResult<InstallStatus>`
  - `status(&self) -> InstallStatus`
  - `shutdown(&self)`: bricht einen laufenden Installationslauf beim App-Ende sauber ab (in `lib.rs` vor `processes.shutdown()` aufrufen).

### 3. Commands & Verdrahtung (`src-tauri/src/commands/tools.rs`, `src-tauri/src/lib.rs`)

- Neue Commands in `commands/tools.rs`:
  - `tools_install_plan(state, tools: Option<Vec<ToolId>>) -> AppResult<InstallPlan>`
  - `tools_install_start(state, tools: Vec<ToolId>, confirmed: bool) -> AppResult<InstallStatus>`
  - `tools_install_stop(state) -> AppResult<InstallStatus>`
  - `tools_install_status(state) -> AppResult<InstallStatus>`
- `ToolInstallerService` in `AppState` (`lib.rs`) aufnehmen, die 4 Commands im `invoke_handler!` registrieren und `state.tool_installer.shutdown()` beim `RunEvent::Exit` aufrufen.
- Falls neue `ErrorCode`-Werte in `src-tauri/src/error.rs` dazukommen: sofort synchron in `src/app/core/errors/app-error.ts` (inkl. `NEXT_STEP` und `errorText`) nachziehen.

## Fallen

- **App-Start aus Finder/Startmenü (kurzer `PATH`):** `tool_service::search_dirs` kennt bereits `/opt/homebrew/bin` und `/usr/local/bin`, aber Windows-`winget.exe` liegt oft in `%LOCALAPPDATA%\Microsoft\WindowsApps` – unbedingt explizit in die Paketmanager-Suche aufnehmen!
- **macOS `brew` hängt oder fragt nach Passwort:** Ohne `NONINTERACTIVE=1` kann Homebrew auf Eingaben warten; `--cask wireshark` kann ein Admin-Passwort verlangen und darf deshalb **nicht** blind über `stdin: null` gestartet werden (`ManualTerminal`).
- **Linux `pkexec`-Abbruch:** Bricht der Nutzer den Polkit-Passwortdialog ab, liefert `pkexec` Exit-Code `126` (vom Nutzer abgebrochen) bzw. `127` (Authentifizierung fehlgeschlagen) – sauber als verständliche Fehlermeldung ausgeben, nicht als kryptischen Exit-Code.
- **Doppelte Pakete unter Windows:** `tshark` und `wireshark` nutzen beide `WiresharkFoundation.Wireshark` – niemals zwei `winget`-Prozesse hintereinander für dasselbe Paket starten.
- **Keine `sleep`-Wartezeiten in Tests:** Tests warten ausschließlich über Zustands-Channels / `ProcessManager::wait` / fertiges `InstallStatus`-Event.

## Tests

- **Rust, rein (`tool_installer::tests`):**
  - Plan-Erstellung für alle 3 Betriebssysteme (`macos` mit/ohne `brew`, `windows` mit/ohne `winget`, `linux` mit `apt-get`/`dnf`/`pacman`/`zypper` jeweils mit und ohne `pkexec`): prüft Paketnamen, `eligibility`, `requires_admin`, `combined_command`, `manual_command`, `fallback_hint`.
  - Deduplizierung von `tshark` + `wireshark` unter Windows (ein Prozess-Schritt, zwei Tool-Einträge).
  - Sicherheitsprüfungen: `confirmed == false` abgelehnt (`InvalidInput`), kein ausführbarer Schritt abgelehnt (`Unsupported`), kein Argument enthält Shell-Aufruf oder NUL.
- **Rust, Integration (Unix mit Fake-Paketmanager-Skripten im `tempdir`):**
  - Erfolgreicher Mehrfach-Install (z. B. Fake-`brew`, das Fake-`nmap` und Fake-`iperf3` im Test-`PATH`-Ordner erzeugt): verifiziert sequenzielle Ausführung, `tools://install`-Events, anschließendes `ToolService::detect_all()` (beide Tools danach `available == true`) und `EventLog`-Eintrag.
  - Teilerfolg (erstes Paket Exit 0, zweites Exit 1 → `PartialFailure`, erstes Tool erkannt, zweites mit Fehlermeldung).
  - Paralleler zweiter `start`-Aufruf während aktivem Lauf → `InvalidInput`.
  - Abbruch per `stop()` während laufendem Fake-Installer → Prozess gestoppt, restliche Schritte `Skipped`, Zustand `Cancelled`, kein verwaister Kindprozess.
- `pnpm rust:fmt`, `pnpm rust:lint`, `pnpm rust:test` und `pnpm check` grün.

## Nicht in diesem Prompt

Angular-UI, `BackendApi`-Verdrahtung, Bestätigungsdialog und Kopier-Buttons (folgt in `prompts/015-tool-installer-ui-integration.md`), automatisches Öffnen eines externen Terminal-Emulators, automatische Installation von Homebrew selbst, automatische Änderung von Capture-Rechten (`ChmodBPF`, `usermod`, `setcap`).

## Fertig, wenn

- [ ] Design- & Sicherheits-Dokument (`prompts/014-tool-installer-backend.design.md`) freigegeben 🛑
- [ ] `ToolInstallerService` in `src-tauri/src/services/tool_installer.rs` (ohne Tauri-Abhängigkeit) für macOS, Linux und Windows umgesetzt
- [ ] Alle 4 Commands (`tools_install_plan`, `tools_install_start`, `tools_install_stop`, `tools_install_status`) und das Event `tools://install` in `commands/tools.rs` und `lib.rs` verdrahtet
- [ ] Kein Shell-Aufruf, feste Paket-Whitelist in Rust, `confirmed: true` erzwungen, sauberes Shutdown beim App-Ende
- [ ] Alle Rust-Unit- und Fake-Installer-Integrationstests sowie `pnpm check` grün
- [ ] Keine offenen Befunde im Sicherheits-Check (Argumente, Whitelist, Elevation, Ressourcenlimits)

Kein Commit ohne Rückfrage.
