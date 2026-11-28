# 014 – Tool-Installer (Backend): Design & Sicherheits-Abgrenzung

- **Status:** freigegeben am 2026-11-28 (Option A), umgesetzt
- **Datum:** 2026-11-28
- **Branch:** `feat/tool-installer` (abgezweigt von `feat/network-scanner-bis-polish`, weil `main` die Module 001–013
  noch nicht enthält – `main` steht auf dem Phase-1-Commit `2c604b1`)
- **Ausgangslage:** `pnpm check` vor dem Start grün (173 Rust-Tests, Frontend-Tests, Build, Kontrast).

## 1. Befunde im Bestand, die das Design beeinflussen

| # | Befund | Folge |
|---|---|---|
| B1 | `ProcessManager::restart(id)` startet jeden Prozess mit denselben Argumenten neu; das Prozess-Panel bietet das an. | Ein Installer-Prozess könnte ohne neue Bestätigung und am Service vorbei wiederholt werden. **Neu:** `ProcessSpec.no_restart: bool` (Default `false`); `restart` liefert für solche Prozesse `InvalidInput`. Der Installer setzt es immer. |
| B2 | `pkexec` startet das Zielprogramm nach der Anmeldung per `execve` als root mit derselben PID. Ein Prozess des Nutzers darf ihm kein Signal mehr schicken (`EPERM`); `kill_on_drop` wirkt dann nicht. Unter Windows läuft ein per UAC erhöhter Installer als eigener Prozess weiter, auch wenn `winget.exe` beendet wird. | Abbruch ist **nicht** in jedem Moment möglich. Ehrlich so dokumentiert und im Status gemeldet (siehe §5). |
| B3 | `ToolService::usual_dirs` kennt unter Windows nur `Program Files\{Wireshark,Nmap,iperf3}`. winget legt portable Pakete (iPerf3) als Link in `%LOCALAPPDATA%\Microsoft\WinGet\Links` ab und ergänzt den `PATH` nur für neue Prozesse. | Ordner in `usual_dirs` (Windows) aufnehmen, sonst findet das Re-Detect iPerf3 erst nach App-Neustart. |
| B4 | `ToolService::detect_all()` liest den echten `PATH`. | Für Tests neue Methode `detect_all_in(&[PathBuf])`; `detect_all` ruft sie mit `search_dirs(PATH)` auf. |
| B5 | Homebrew: die Formel `wireshark` installiert nur die Kommandozeilenwerkzeuge (TShark, dumpcap). Die GUI heißt als Cask inzwischen `wireshark-app` (früher `wireshark`). | macOS-Tabelle unten; `brew install --cask wireshark` aus dem Prompt wird zu `--cask wireshark-app`. |
| B6 | `brew` ist selbst ein Bash-Skript (`/opt/homebrew/bin/brew`). | Wird wie jedes Programm mit absolutem Pfad und Argumentliste gestartet (Shebang), es gibt kein `sh -c` von uns. |
| B7 | `winget.exe` in `%LOCALAPPDATA%\Microsoft\WindowsApps` ist ein App-Execution-Alias (Reparse-Point, 0 Byte); `metadata()` kann daran scheitern. | Für winget reicht `symlink_metadata().is_ok()`; Start über den vollen Pfad funktioniert mit `CreateProcess`. Nur von Hand prüfbar. |

## 2. Plattform-Matrix

Gemeinsam: Paketnamen, Flags, Umgebungsvariablen und Suchordner stehen als Konstanten in
`services/tool_installer.rs`. Das Frontend schickt nur `ToolId`s und `confirmed`. Ein Lauf = ein Prozess je **eindeutigem**
Paket (`package_id`), sequenziell.

### 2.1 macOS – Homebrew

Suche: `search_dirs(PATH)` + `/opt/homebrew/bin/brew`, `/usr/local/bin/brew`.

| Tool | Befehl | `package_id` | eligibility | admin |
|---|---|---|---|---|
| tshark | `brew install wireshark` | `wireshark` | `direct` | nein |
| nmap | `brew install nmap` | `nmap` | `direct` | nein |
| iperf3 | `brew install iperf3` | `iperf3` | `direct` | nein |
| wireshark (GUI) | `brew install --cask wireshark-app` | `wireshark-app` | `manual_terminal` | ja |

- Umgebung: `NONINTERACTIVE=1` (keine Rückfragen, bricht statt zu warten), `HOMEBREW_NO_AUTO_UPDATE=1` (sonst kann
  vor dem ersten Paket minutenlang `brew update` laufen, ohne Ausgabe-Bezug zum Paket), `HOMEBREW_NO_ENV_HINTS=1`,
  `HOMEBREW_NO_COLOR=1` (keine ANSI-Codes im Prozess-Panel).
- Cask als `manual_terminal`, `reason`: „Der Wireshark-Installer fragt nach dem Administrator-Passwort; das geht nur im
  Terminal.“ (`stdin` ist `null`, `sudo` würde scheitern oder hängen).
- `post_install_note` (tshark, wireshark): „Für Live-Mitschnitte ohne root: `brew install --cask wireshark-chmodbpf`
  (fragt nach dem Administrator-Passwort) und neu anmelden.“ Wird nicht ausgeführt.
- Ohne `brew`: alle Schritte `manual_terminal`, `display_command` = Download-Seite des Werkzeugs,
  `fallback_hint`: „Homebrew nicht gefunden. Installation über https://brew.sh oder die Download-Seiten von
  Wireshark, Nmap und iPerf3.“

### 2.2 Windows – winget

Suche: `search_dirs(PATH)` + `%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe` (Finder-/Startmenü-Start hat oft
keinen passenden `PATH`).

Argumente (fest): `install --id <id> --exact --source winget --accept-package-agreements --accept-source-agreements
--disable-interactivity`.

| Tool | `package_id` | eligibility | admin |
|---|---|---|---|
| tshark, wireshark | `WiresharkFoundation.Wireshark` (gemeinsam, **ein** Prozess) | `elevated_prompt` | ja |
| nmap | `Insecure.Nmap` | `elevated_prompt` | ja |
| iperf3 | `ar51an.iPerf3` (portables Paket im Nutzerprofil) | `direct` | nein |

- `--disable-interactivity` schaltet nur die Rückfragen von **winget** ab (Agreements, Quellen); der UAC-Dialog kommt
  vom Betriebssystem und erscheint weiterhin. Kein `--silent`/`--interactive`: winget nimmt die Standard-Schalter des
  Manifests; zeigt ein Installer trotzdem ein eigenes Fenster, ist das in Ordnung (eigenes Fenster, nicht `stdin`).
  `--source winget` vermeidet die Mehrdeutigkeit mit dem msstore-Katalog. **Handprüfung** unter Windows nötig.
- Exit-Codes (aus `winget-cli/doc/.../returnCodes.md`, Rust liest sie als negatives `i32`):

  | Code | Symbol | Wertung |
  |---|---|---|
  | `0` | – | Erfolg |
  | `0x8A15002B` (−1978335189) | `UPDATE_NOT_APPLICABLE` | Erfolg, „bereits aktuell“ |
  | `0x8A150061` (−1978335135) | `PACKAGE_ALREADY_INSTALLED` | Erfolg, „bereits installiert“ |
  | `0x8A15010D` (−1978334963) | `INSTALL_ALREADY_INSTALLED` | Erfolg, „andere Version bereits installiert“ |
  | `0x8A150109` (−1978334967) | `INSTALL_REBOOT_REQUIRED_TO_FINISH` | Erfolg, Hinweis „Neustart nötig“ |
  | `0x8A15010B` (−1978334965) | `INSTALL_REBOOT_INITIATED` | Erfolg, Hinweis „Windows startet neu“ |
  | `0x8A15010C` (−1978334964) | `INSTALL_CANCELLED_BY_USER` | Fehler „Installation abgebrochen (UAC oder Installer)“ |
  | `0x8A150102` (−1978334974) | `INSTALL_INSTALL_IN_PROGRESS` | Fehler „Eine andere Installation läuft“ |
  | `0x8A150101` (−1978334975) | `INSTALL_PACKAGE_IN_USE` | Fehler „Programm läuft noch, bitte schließen“ |
  | `0x8A15010A` (−1978334966) | `INSTALL_REBOOT_REQUIRED_FOR_INSTALL` | Fehler „Erst neu starten“ |
  | `0x8A150014` (−1978335212) | `NO_APPLICATIONS_FOUND` | Fehler „Paket nicht gefunden“ |
  | `0x8A150010` (−1978335216) | `NO_APPLICABLE_INSTALLER` | Fehler „Kein passender Installer für dieses System“ |
  | sonst | – | Fehler mit `0x…`-Code und Verweis auf `winget error <code>` |

- `post_install_note` (tshark, wireshark, nmap): „Für Live-Mitschnitte wird Npcap gebraucht (https://npcap.com); der
  Wireshark-/Nmap-Installer installiert es nicht still.“ Re-Detect findet `Program Files\…` und (neu)
  `WinGet\Links` ohne App-Neustart.
- Ohne winget: `fallback_hint` „winget nicht gefunden (App-Installer aus dem Microsoft Store) – oder Installer von den
  Download-Seiten“.

### 2.3 Linux – `pkexec` + Paketmanager

Erkennung in fester Reihenfolge `apt-get`, `dnf`, `pacman`, `zypper`; Suche in `search_dirs(PATH)` + `/usr/bin`, `/bin`,
`/usr/sbin`, `/sbin`. Dazu `pkexec` und `env` (nur `/usr/bin/env` oder `/bin/env`, absolut geprüft).

| Tool | apt-get | dnf | pacman | zypper |
|---|---|---|---|---|
| tshark | `tshark` | `wireshark-cli` | `wireshark-cli` | `wireshark` (enthält tshark) |
| wireshark | `wireshark` | `wireshark` | `wireshark-qt` | `wireshark-ui-qt` |
| nmap | `nmap` | `nmap` | `nmap` | `nmap` |
| iperf3 | `iperf3` | `iperf3` | `iperf3` | `iperf` (Paket heißt so, liefert iperf3) |

Argumente mit `pkexec` (`program = pkexec`, `eligibility: elevated_prompt`, `requires_admin: true`):

- **apt-get:** `pkexec /usr/bin/env DEBIAN_FRONTEND=noninteractive /usr/bin/apt-get install -y -q
  -o DPkg::Lock::Timeout=120 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold <pkg>`.
  Warum `env`: `pkexec` setzt die Umgebung zurück, `ProcessSpec.env` käme bei apt nicht an; `env` ist ein absolutes
  Programm mit fester Argumentliste, keine Shell. Ohne `DEBIAN_FRONTEND` stellt `wireshark-common` eine debconf-Frage
  (Capture für Nicht-root?) und hängt bzw. scheitert ohne Terminal; mit `noninteractive` gilt die sichere Vorgabe „nein“.
  `DPkg::Lock::Timeout=120`: wartet auf `unattended-upgrades`, statt sofort mit „Could not get lock“ zu scheitern.
- **dnf:** `pkexec /usr/bin/dnf install -y <pkg>`
- **pacman:** `pkexec /usr/bin/pacman -S --needed --noconfirm <pkg>` – bewusst **kein** `-Sy` (Teil-Upgrade ist auf Arch
  gefährlich). Veraltete Datenbank → 404 → Fehlertext empfiehlt `sudo pacman -Syu`.
- **zypper:** `pkexec /usr/bin/zypper --non-interactive install <pkg>`

Kein automatisches `apt-get update`/`dnf makecache`: das wäre ein weiterer root-Lauf mit eigener Passwortabfrage.
Erkennt der Service in der Ausgabe „Unable to locate package“ / „has no installation candidate“ (apt), „target not
found“ / „404“ (pacman), schlägt die Fehlermeldung `sudo apt-get update` bzw. `sudo pacman -Syu` vor.

`pkexec`-Exit-Codes: `126` → „Anmeldung abgebrochen oder nicht berechtigt“, `127` → „Anmeldung fehlgeschlagen oder kein
Polkit-Agent aktiv“ (auch ohne grafische Sitzung). Paketmanager-Codes sonst als „… endete mit Code n“ plus letzte
Fehlerzeile (`E: …` / `error: …`).

Ohne `pkexec`: alle Schritte `manual_terminal`, `reason` „pkexec fehlt“, `display_command`/`combined_command` mit
`sudo` (z. B. `sudo apt-get install -y tshark nmap`). Ohne bekannten Paketmanager: `fallback_hint` mit den Download-
Seiten.

`post_install_note` (tshark, wireshark): „Für Live-Mitschnitte ohne root: `sudo usermod -aG wireshark $USER` und neu
anmelden (Debian/Ubuntu vorher `sudo dpkg-reconfigure wireshark-common` → Ja).“ Wird nicht ausgeführt.

**Nur Debian/Ubuntu ist realistisch zu prüfen; dnf/pacman/zypper-Paketnamen sind aus den Paketquellen recherchiert und
im Bericht als ungeprüft markiert.**

### 2.4 Offene Frage: Anzahl der Passwortabfragen unter Linux

Mit einem Prozess je Paket (wie der Prompt festlegt) erscheint unter Linux **je Paket ein Polkit-Dialog** (bis zu vier),
weil die Standard-Regel für `pkexec` `auth_admin` ohne Merken ist.

| Option | Vorteil | Nachteil |
|---|---|---|
| **A (Empfehlung, wie Prompt)** ein Prozess je Paket | klare Zuordnung Exit-Code ↔ Tool, Teilerfolg, gleicher Ablauf auf allen Plattformen | bis zu 4 Passwortabfragen |
| B unter Linux ein Prozess für alle Pakete | eine Abfrage | apt/dnf/zypper sind atomar: ein unbekanntes Paket verhindert alle; Ergebnis je Tool nur über Re-Detect |

Empfehlung A, weil der Prompt es so festlegt und typischerweise nur 1–2 Werkzeuge fehlen. B wäre später als Linux-
Sonderweg nachrüstbar.

## 3. Verträge

### 3.1 DTOs (`src-tauri/src/models/installer.rs`, gespiegelt in `src/app/core/models/` erst in 015)

JSON `camelCase`, Enums `snake_case`. `Serialize + Deserialize`, `ToolStatus` bekommt dafür zusätzlich `Deserialize`.

```rust
enum PackageManagerId { Homebrew, Winget, Apt, Dnf, Pacman, Zypper }
struct PackageManagerInfo { id, name: String, executable_path: String, elevation_tool: Option<String> }
enum InstallEligibility { Direct, ElevatedPrompt, ManualTerminal }
struct ToolInstallStep {
    tool: ToolId, tool_name: String, package_id: String,
    display_command: String,            // nur Anzeige/Kopie, wird nie ausgeführt
    eligibility: InstallEligibility, requires_admin: bool, already_installed: bool,
    reason: Option<String>, post_install_note: Option<String>,
}
struct InstallPlan {
    os: String,                          // "macos" | "windows" | "linux" | anderes → nur fallback_hint
    manager: Option<PackageManagerInfo>,
    steps: Vec<ToolInstallStep>,
    combined_command: Option<String>,    // alle fehlenden Tools; Windows: eine Zeile je Paket (\n)
    manual_command: Option<String>,      // nur die manual_terminal-Schritte
    fallback_hint: Option<String>,
}
enum InstallRunState { Idle, Running, Completed, PartialFailure, Failed, Cancelled }
enum InstallStepState { Pending, Running, Succeeded, Failed, Skipped }
struct InstallToolResult {
    tool: ToolId, package_id: String, state: InstallStepState,
    process_id: Option<u64>, exit_code: Option<i32>, message: Option<String>,
}
struct InstallStatus {
    run_id: u64,                          // 0 = noch nie gelaufen
    state: InstallRunState,
    current_tool: Option<ToolId>,
    results: Vec<InstallToolResult>,      // je angefordertem Tool, Planreihenfolge
    started_at: Option<i64>, ended_at: Option<i64>,
    cancel_pending: bool,                 // Abbruch angefordert, laufender Schritt nicht unterbrechbar (§5)
    tools: Vec<ToolStatus>,               // Ergebnis des Re-Detect, nur im Endzustand gefüllt
}
```

Zwei Ergänzungen zum Prompt: `cancel_pending` und `tools` (der Prompt verlangt „finaler Status inkl. aktualisierter
Tool-Erkennung“; so braucht 015 keinen zweiten Aufruf). `results` enthält auch nicht ausführbare oder schon
installierte Tools als `skipped` mit `message` = `reason`, damit die Oberfläche jedes angeforderte Tool zeigen kann.

Endzustand: alle ausführbaren `succeeded` → `completed`; mindestens einer `succeeded` und einer `failed` →
`partial_failure`; keiner `succeeded` → `failed`; Abbruch → `cancelled` (auch wenn vorher etwas gelang; die Einzel-
ergebnisse zeigen es). Exit 0, aber Re-Detect findet das Tool nicht → bleibt `succeeded` mit `message` „installiert,
aber nicht gefunden – Pfad unter Tools & Integrations setzen oder App neu starten“.

### 3.2 Reine Planung

```rust
pub struct Platform { os: &'static str, search_dirs: Vec<PathBuf> }      // Tests: beliebiges os + tempdir
pub struct FoundPrograms { brew, winget, apt_get, dnf, pacman, zypper, pkexec, env: Option<PathBuf> }
pub fn locate_programs(platform: &Platform) -> FoundPrograms;             // Dateisystem, mit tempdir getestet
pub fn build_plan(os: &str, found: &FoundPrograms, statuses: &[ToolStatus], requested: &[ToolId]) -> InstallPlan;
pub fn process_spec(plan_step: &ToolInstallStep, found: &FoundPrograms, os: &str) -> Option<ProcessSpec>; // nur direct/elevated
```

Abweichung vom Prompt: `build_plan` bekommt statt `search_dirs` die gefundenen Programme. Dadurch ist die Planung für
alle drei Plattformen ohne Dateisystem testbar; die Suche selbst testet `locate_programs` mit einem `tempdir`.
`ProcessSpec` entsteht nur aus den Konstanten und den gefundenen absoluten Pfaden – nie aus `display_command`.

### 3.3 Commands und Event

| Command | Parameter | Rückgabe | Fehler |
|---|---|---|---|
| `tools_install_plan` | `tools: Option<Vec<ToolId>>` | `InstallPlan` | `Storage`, `ProcessFailed` (aus Detect) |
| `tools_install_start` | `tools: Vec<ToolId>, confirmed: bool` | `InstallStatus` (Zustand `running`) | `InvalidInput` (nicht bestätigt, leer, Lauf aktiv), `Unsupported` (kein ausführbarer Schritt, mit Grund) |
| `tools_install_stop` | – | `InstallStatus` | – (ohne Lauf: aktueller Status) |
| `tools_install_status` | – | `InstallStatus` | – |

Event `tools://install` (Payload `InstallStatus`) bei jedem Zustandswechsel: Start, Schritt beginnt, Schritt endet,
Abbruch angefordert, Endzustand. Ausgabe der Prozesse läuft wie immer über `process://output` (Prozess-Panel), `tool`
= `"installer"`, Label „Installation: Nmap (brew install nmap)“.

`EventLog`: genau ein Ereignis je Lauf, `kind = "tool_install_finished"`, `source = "installer"`, Severity `success`
(completed) / `warning` (partial_failure, cancelled) / `error` (failed), Titel z. B. „Installation abgeschlossen: Nmap,
iPerf3“, Detail mit den Fehlern. Zusätzlich meldet `ToolService` wie bisher „Nmap 7.98 erkannt“.

### 3.4 Fehlercodes

Bestehende Codes reichen (`InvalidInput`, `Unsupported`, `ProcessFailed`). Kein neuer `ErrorCode`, daher keine Änderung
an `app-error.ts`. Fehler einzelner Pakete sind keine `AppError`, sondern `InstallToolResult.message`.

## 4. Ablauf, Zeitlimit, Abbruch, Shutdown

- `start`: `confirmed` prüfen → Lauf aktiv? → `detect_all` → Plan → ausführbare Schritte (`direct`/`elevated_prompt`,
  nicht installiert) → nach `package_id` gruppieren → Status `running` setzen und senden → `tokio::spawn`. Die Prüfung
  „Lauf aktiv“ und das Setzen von `running` geschehen unter einem Mutex, damit zwei schnelle Aufrufe nicht beide starten.
- Je Paket: `ProcessManager::spawn` (mit `no_restart: true`), dann `tokio::time::timeout(15 min, wait)`. Zeitlimit →
  `stop`, Ergebnis `failed` „Zeitlimit von 15 Minuten überschritten“. 15 statt 10 Minuten, weil `brew install wireshark`
  mit Abhängigkeiten und der Wireshark-Download unter Windows auf langsamen Leitungen länger brauchen können.
- Ein Fehler bricht den Lauf nicht ab; die übrigen Pakete laufen weiter.
- Wird der Prozess von außen gestoppt (Prozess-Panel „Stopp“), zählt das als Abbruch des ganzen Laufs.
- `stop()`: setzt `cancel_pending`, ruft `ProcessManager::stop` für den laufenden Prozess, übrige `pending` → `skipped`.
  Endet der Prozess, wird der Lauf `cancelled`. Kann der Prozess nicht beendet werden (B2: root nach `pkexec`, UAC-
  Installer), bleibt `cancel_pending = true` und der Lauf wartet sein Ende ab – es startet kein weiteres Paket.
- `shutdown()` (synchron, in `lib.rs` vor `processes.shutdown()`): Abbruch anfordern, Task abbrechen; kein Re-Detect und
  kein Ereignis mehr (die App endet).
- Nach jedem Lauf (auch Teilerfolg/Abbruch): `detect_all`, Endstatus mit `tools` senden, ein `EventLog`-Eintrag.

## 5. Sicherheits-Abgrenzung

Neue Fassung für `docs/roadmap.md` („Bewusste Abgrenzungen“):

> Nichts wird von selbst heruntergeladen oder installiert. Einzige Ausnahme ist der Tool-Installer: Auf ausdrücklichen,
> bestätigten Befehl startet er den vorhandenen System-Paketmanager (Homebrew, winget, apt-get, dnf, pacman, zypper)
> für fest im Code hinterlegte Pakete. Die App erhöht keine Rechte selbst und sieht keine Passwörter: Wo Rechte nötig
> sind, fragt das Betriebssystem (Polkit unter Linux, UAC unter Windows); was ein Terminal braucht (Homebrew-Cask mit
> `sudo`, Linux ohne `pkexec`), wird nur als kopierbarer Befehl angezeigt. Homebrew selbst, Npcap, ChmodBPF und
> Gruppenrechte werden nie automatisch eingerichtet.

Zusammengefasst die Regeln:

1. **Keine Shell.** Programm = absoluter Pfad aus `locate_programs` (`brew`, `winget`, `pkexec`, `env`, Paketmanager);
   Argumente aus Konstanten; `display_command` wird nie ausgeführt.
2. **Whitelist.** Frontend liefert nur `ToolId` (serde-Enum, Unbekanntes scheitert schon beim Deserialisieren).
   Test: jedes erzeugte Argument ist eine Konstante oder ein gefundener Pfad, enthält kein NUL, keine Shell
   (`sh`, `bash`, `cmd`, `powershell`, `-c`, `/C`) und beginnt – außer bei Flags aus der Tabelle – nicht mit `-`.
3. **Bestätigung** `confirmed: true` Pflicht, nie beim App-Start, kein Zeitplan.
4. **Kein Neustart am Service vorbei** (`no_restart`, B1).
5. **Ressourcen:** ein Lauf gleichzeitig, höchstens 4 Pakete, 15 min je Paket, Ausgabe über die bestehenden Grenzen
   des `ProcessManager` (5000 Zeilen / 2 MiB).
6. **Umgebung:** nur feste Variablen (`NONINTERACTIVE`, `HOMEBREW_*`, `DEBIAN_FRONTEND` über `env`).
7. **Keine Passwörter** im Prozess, im Log oder im Frontend; `stdin` bleibt `null`.

## 6. Tests (geplant)

- **Rein:** Plan je OS (macOS mit/ohne brew; Windows mit/ohne winget inkl. Dedup tshark+wireshark; Linux je Manager
  mit/ohne pkexec, ohne Manager); `combined_command`, `manual_command`, `fallback_hint`; `process_spec` für jeden
  Manager (exakte Argumentliste); Sicherheitsprüfung aller erzeugten Specs; Exit-Code-Texte (winget, pkexec).
- **Integration (Unix, Fake-`brew` im tempdir, `Platform { os: "macos", … }`):** Mehrfach-Install mit Events,
  Re-Detect und EventLog; Teilerfolg; zweiter Start → `InvalidInput`; `confirmed: false` → `InvalidInput`; nur manuelle
  Schritte → `Unsupported`; `stop()` während eines blockierenden Fake-Installers → `cancelled`, Rest `skipped`, Prozess
  beendet; `restart` eines Installer-Prozesses → `InvalidInput`. Warten nur über Event-Channel/`ProcessManager::wait`.
  Der blockierende Fake-Installer wartet auf eine Datei bzw. `read` auf einer FIFO statt `sleep`.

## 7. Nur von Hand prüfbar

Echter Homebrew-Lauf (macOS, hier möglich), winget + UAC + App-Execution-Alias (Windows), `pkexec`/Polkit-Dialog und
apt/dnf/pacman/zypper (Linux), Abbruch eines erhöhten Installers.

## Fortschritt

- [x] Bestand gelesen, Befunde B1–B7
- [x] Freigabe 🛑 (Option A: ein Prozess je Paket)
- [x] Rust-Umsetzung und Tests (`services/tool_installer.rs`, `models/installer.rs`, `ProcessSpec.no_restart`,
      `ToolService::detect_all_in`, WinGet-`Links`-Ordner, 4 Commands, Shutdown in `lib.rs`)
- [x] Doku (`CLAUDE.md`, `docs/architecture.md`, `docs/roadmap.md`), Prompt nach `prompts/done/`
- [x] `pnpm check`

Nachträge bei der Umsetzung:

- `stop()` und `shutdown()` wirken auch, während `start` noch den Plan erstellt (Tool Detection mit `--version` kann
  Sekunden dauern): der Lauf endet dann vor dem ersten Paket als `cancelled`.
- Der laufende Schritt bekommt beim Abbruch `failed` mit „abgebrochen“ (er hatte begonnen), noch nicht begonnene
  `skipped`.
- Für 015: Das Prozess-Panel bietet „Neu starten“ auch für Installer-Prozesse an; das Backend lehnt es mit
  `InvalidInput` ab. Die Oberfläche sollte den Knopf für `tool == "installer"` ausblenden.
