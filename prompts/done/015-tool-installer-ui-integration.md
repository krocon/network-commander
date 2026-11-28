# Prompt 015: Tool-Installer – Frontend in „Tools & Integrations“ (Install All, Bestätigungsdialog, Live-Fortschritt & Fallback)

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/015-tool-installer-ui-integration.md` aus.“
> Erweiterung nach `014`.
> Voraussetzung: `014-tool-installer-backend.md` ist umgesetzt (liegt in `prompts/done/`), `pnpm check` ist grün.
> Kein separater Phase-1-Halt nötig (Backend-Verträge stehen aus `014`); Bestand prüfen, dann umsetzen.
> Nach Abschluss: Prompt nach `prompts/done/` verschieben.

## Ziel

Die Seite **Tools & Integrations** (`src/app/features/integrations/`) macht die in `014` gebaute Tool-Installation
bequem, transparent und sicher bedienbar – auf **macOS, Linux und Windows**:

- **„Alle fehlenden installieren“**-Button in der Kopfzeile (mit Anzahl der direkt/elevated installierbaren Tools)
- **Einzel-Button „Installieren“** in der Detailkarte jedes fehlenden Werkzeugs
- **Bestätigungsdialog** (`app-confirm-dialog`) vor jedem Start mit exakter Paketliste, den angezeigten Befehlen,
  Kennzeichnung von Admin-Abfragen (UAC/Polkit) und klarem Hinweis auf ggf. übersprungene manuelle Schritte (z. B.
  Wireshark-GUI-Cask unter macOS)
- **Live-Fortschrittskarte** während und nach dem Lauf (Status je Tool, Abbruch-Button, Direkt-Sprung zur Live-Ausgabe
  im Prozess-Panel, automatische Aktualisierung der Werkzeug-Tabelle)
- **Fallback- & Kopier-Hilfe:** Copy-Button neben dem kombinierten Befehl und Einzelbefehlen (mit `role="status"`-Feedback
  „Kopiert“), sowie klare plattformspezifische Hinweise bei fehlendem Paketmanager und für Capture-Rechte (ChmodBPF,
  Gruppe `wireshark`, Npcap).

## Entscheidungen (verbindlich)

| Thema | Entscheidung | Warum |
|---|---|---|
| Keine versteckte Automatik | Installation startet ausschließlich nach Klick **und** Bestätigung im `app-confirm-dialog`. | Transparenz über System-Änderungen und ggf. erscheinende Passwort-/UAC-Dialoge. |
| Backend ist Quelle der Wahrheit | Paketmanager-Erkennung, Paketnamen, `eligibility`, kombinierter Befehl und `post_install_note` kommen aus `tools_install_plan`. Die statischen Texte in `TOOL_FACTS` (`integrations-logic.ts`) bleiben nur als Fallback für den Browser-Modus ohne Backend (`backend_unavailable`) sowie für Zweck/Homepage. | Keine Drift zwischen Backend-Logik und UI-Anzeige auf macOS, Linux und Windows. |
| Live-Ausgabe wiederverwenden | Keine zweite Log-Konsole bauen: ein Klick auf „Prozess-Ausgabe öffnen“ (oder auf einen laufenden/fehlgeschlagenen Schritt) setzt `processPanelOpen: true` in `SettingsService` und wählt die `processId` in `ProcessStore.select(id)`. | Hält die Seite übersichtlich und nutzt `editlicious`/Process-Panel konsistent. |
| Reine Logik auslagern | Alle Ableitungen (Zähler, installierbare vs. manuelle Schritte, Dialog-Zusammenfassung, Schritt-Labels, `StatusKind`, Fortschrittstext) liegen in `integrations-logic.ts` mit vollständiger Vitest-Spec. | Gemäß `prompts/000-arbeitsweise.md` zeichnen Komponenten nur. |
| Bestehende Tokens nutzen | Keine neuen Farben hart codieren; nur vorhandene Design-Tokens (`--accent`, `--ok`, `--warn`, `--danger`, `--bg-raised`, `--border`, `--text-dim`). Falls neue Tokens nötig werden: dark & light + `pnpm contrast`. | WCAG-AA-Kontrast in allen 17 Themes bleibt garantiert. |

## Umsetzung

### 1. Modelle & Backend-API

- **`src/app/core/models/models.ts`:** TypeScript-Interfaces/Unions exakt passend zu den Rust-DTOs aus `014`:
  `PackageManagerId`, `PackageManagerInfo`, `InstallEligibility`, `ToolInstallStep`, `InstallPlan`, `InstallRunState`,
  `InstallStepState`, `InstallToolResult`, `InstallStatus`.
- **`src/app/core/api/backend-api.ts`:**
  - `getToolInstallPlan(tools?: ToolId[]): Promise<InstallPlan>` → `invoke('tools_install_plan', { tools: tools ?? null })`
  - `startToolInstall(tools: ToolId[], confirmed: boolean): Promise<InstallStatus>` → `invoke('tools_install_start', { tools, confirmed })`
  - `stopToolInstall(): Promise<InstallStatus>` → `invoke('tools_install_stop')`
  - `getToolInstallStatus(): Promise<InstallStatus>` → `invoke('tools_install_status')`
  - `onToolInstall(handler: (status: InstallStatus) => void): Promise<Unlisten>` → `listen('tools://install', handler)`
- **`src/testing/fake-backend-api.ts`:** Vollständige Fake-Implementierung inkl. Hilfsmethode zum Auslösen von
  `tools://install`-Events in Store-/Komponenten-Tests.

### 2. Store (`src/app/core/state/tools.store.ts`)

- Signals erweitern:
  - `installPlan = signal<InstallPlan | null>(null)`
  - `installStatus = signal<InstallStatus | null>(null)`
  - `installError = signal<AppError | null>(null)`
  - `installing = computed(() => this.installStatus()?.state === 'running')`
- Initialisierung (`init()` oder beim ersten Öffnen / in `App` parallel zu `detect()`):
  - Registriert `onToolInstall` (mit `DestroyRef`-Cleanup) und fragt einmal `getToolInstallStatus()` ab (falls beim
    Seitenwechsel bereits eine Installation läuft).
  - Wenn `tools://install` einen Endzustand (`completed`, `partial_failure`, `failed`, `cancelled`) meldet: aktualisiert
    `tools` über `detect()` und lädt `loadInstallPlan()` neu, damit Buttons/Befehle sofort aktuell sind.
- Methoden:
  - `loadInstallPlan(): Promise<void>` (wird auch am Ende von `detect()` aufgerufen, wenn Tools fehlen oder ein Plan
    angezeigt wird – Fehler im Browser-Modus ohne Backend sauber abfangen).
  - `installTools(ids: ToolId[]): Promise<boolean>` → ruft `startToolInstall(ids, true)` auf, setzt `installStatus` /
    `installError`.
  - `stopInstall(): Promise<void>` → ruft `stopToolInstall()` auf.

### 3. Reine Logik (`src/app/features/integrations/integrations-logic.ts`)

Reine, getestete Hilfsfunktionen:
- `installableSteps(plan: InstallPlan | null): ToolInstallStep[]` (nicht installiert und `direct` oder `elevated_prompt`)
- `manualSteps(plan: InstallPlan | null): ToolInstallStep[]` (nicht installiert und `manual_terminal`)
- `buildConfirmSummary(plan: InstallPlan, requestedIds: readonly ToolId[])`: liefert
  - `executable: ToolInstallStep[]` (dedupliziert nach Anzeige/Paket, mit Hinweis bei gemeinsamen Paketen)
  - `skippedManual: ToolInstallStep[]` (z. B. Wireshark-GUI unter macOS bei „Alle fehlenden installieren“)
  - `requiresAdmin: boolean`
  - `managerLabel: string`
- `installStepLabel(state: InstallStepState): string` (Deutsch: `wartet`, `wird installiert …`, `installiert`,
  `fehlgeschlagen`, `übersprungen`)
- `installStepKind(state: InstallStepState): StatusKind`
- `installRunSummary(status: InstallStatus): string` (z. B. „2 von 3 installiert“, „Installation abgebrochen“,
  „Alle 3 Werkzeuge installiert“)
- `postInstallNotes(plan: InstallPlan | null, status: InstallStatus | null): string[]` (deduplizierte Nacharbeits-Hinweise
  für erfolgreich installierte oder angeforderte Tools, z. B. ChmodBPF / Gruppe `wireshark` / Npcap)

### 4. Oberfläche (`src/app/features/integrations/integrations.page.ts`)

- **Kopfzeile (`<header>`):**
  - Rechts neben „Neu erkennen“:
    - Wenn kein Lauf aktiv und `installableSteps(plan).length > 0`: primärer Button
      **„Alle fehlenden installieren (n)“** (öffnet Bestätigungsdialog für alle `installableSteps`).
    - Wenn Lauf aktiv (`store.installing()`): Button **„Installation abbrechen“** (mit `outline`/`danger`-Stil).
- **Installations-Banner / Fortschrittskarte (unter der Tabelle bzw. oberhalb der Detailkarte):**
  - **Während oder nach einem Lauf** (`installStatus` nicht `idle`):
    - Zeigt Titel + Zusammenfassung (`installRunSummary`), Status-Badge je Tool (`<app-status-badge>`), eventuelle
      Fehlermeldung (`result.message`) und Button **„Ausgabe im Prozess-Panel“** (öffnet Prozess-Panel über
      `settings.update({ processPanelOpen: true })` und ruft `processes.select(result.processId)` auf).
    - Nach Abschluss: zeigt deduplizierte `postInstallNotes` (Capture-Rechte) und einen „Schließen“-Button zum Ausblenden
      der abgeschlossenen Meldung.
  - **Wenn Tools fehlen und kein Paketmanager verfügbar ist** (oder nur `manual_terminal`-Tools fehlen):
    - Kompakte Info-Karte mit `fallbackHint`, dem kombinierten Befehl (`plan.combinedCommand` bzw. `plan.manualCommand`)
      und **Copy-Button** („Befehl kopieren“ → kurz „Kopiert“ in `role="status"`).
- **Detailkarte des gewählten Werkzeugs (`@if (!tool.available)`):**
  - Zeigt den passenden `ToolInstallStep` aus `plan` (Fallback: bisheriger `installHint` wenn kein Backend läuft):
    - Wenn `direct` oder `elevated_prompt`: Button **„{{ tool.name }} installieren“** (öffnet Bestätigungsdialog für
      genau dieses Tool; deaktiviert während `store.installing()`). Bei `elevated_prompt` kurzer Hinweis: „Fordert
      Administratorrechte des Systems an.“
    - Wenn `manual_terminal`: erklärender Text (`step.reason`), kein kaputter Install-Button.
    - Neben dem angezeigten Befehl (`<code class="mono cmd">`): **Copy-Button** mit Tastaturbedienbarkeit und
      Screenreader-Status (`role="status"`).
    - Offizielle Quelle (`facts(tool.id).homepage`) und `postInstallNote` / `facts(tool.id).note` bleiben sichtbar.
- **Bestätigungsdialog (`<app-confirm-dialog>`):**
  - Titel: z. B. „Fehlende Werkzeuge installieren“ bzw. „{{ name }} installieren“.
  - Zeigt Paketmanager + Pfad, Liste der auszuführenden Pakete inkl. exaktem `displayCommand` (reiner Text, nie
    `innerHTML`), Warnhinweis falls `requiresAdmin` (UAC/Polkit-Dialog erscheint), sowie ggf. Liste der nicht direkt
    installierbaren Werkzeuge (`skippedManual`) mit dem Hinweis, dass deren Befehl danach kopiert werden kann.
  - Bestätigen startet `store.installTools(ids)` und schließt den Dialog; Fokus kehrt sauber zurück (`app-confirm-dialog`).
- **Kein `innerHTML`**, alle Fehlermeldungen über `describeError` und `role="alert"`.

### 5. Dokumentation aktualisieren

- `docs/architecture.md`: neue Commands (`tools_install_plan`, `tools_install_start`, `tools_install_stop`,
  `tools_install_status`), Event `tools://install` und Sicherheitsmodell (Whitelist-Paketmanager ohne Shell, explizite
  Bestätigung) ergänzen.
- `docs/roadmap.md`: Abgrenzung „Nichts wird heruntergeladen oder installiert“ präzisieren (Installation ausschließlich
  explizit auf Nutzerbefehl über den System-Paketmanager; keine automatischen Downloads, keine Capture-Rechte-Änderung).
- `CLAUDE.md` & `README.md`: neuen Funktionsumfang in *Tools & Integrations* (macOS `brew`, Windows `winget`, Linux
  `pkexec` + `apt`/`dnf`/`pacman`/`zypper`, Bestätigungsdialog, Live-Log, Fallback-Befehl) dokumentieren.

## Fallen

- **Clipboard-API im Webview / Test:** `navigator.clipboard?.writeText` kann in manchen Webview- oder jsdom-Umgebungen
  fehlen oder fehlschlagen. Fehler sauber abfangen und ehrliche Meldung zeigen („Kopieren nicht möglich – Befehl oben
  markieren“), nie unbehandelte Promise-Rejection.
- **Veralteter Plan nach `setPath` oder `detect`:** Konfiguriert der Nutzer manuell einen Pfad oder klickt „Neu
  erkennen“, muss `loadInstallPlan()` neu geladen werden, damit „Alle fehlenden installieren (n)“ immer stimmt.
- **Seitenwechsel während laufender Installation:** Da der Zustand im root-scoped `ToolsStore` liegt, geht der
  Fortschritt beim Navigieren zu einer anderen Seite und zurück nicht verloren; `IntegrationsPage` zeigt sofort den
  aktuellen `installStatus`.
- **Browser-Modus (`pnpm start` ohne Tauri):** `getToolInstallPlan()` schlägt dort mit `backend_unavailable` fehl – die
  Seite darf deshalb keine rote Dauermeldung werfen, sondern zeigt sauber den bisherigen statischen Text-Hinweis aus
  `TOOL_FACTS`.

## Tests

- **Vitest – Logik (`src/app/features/integrations/integrations-logic.spec.ts`):**
  - `installableSteps` / `manualSteps` (gemischter macOS-Plan mit `tshark`+`nmap` `direct` und `wireshark`
    `manual_terminal`; Windows-Plan mit `tshark`+`wireshark` gleichem `packageId`; Linux-Plan ohne `pkexec`).
  - `buildConfirmSummary` (Deduplizierung, `requiresAdmin`-Flag, `skippedManual`).
  - `installStepLabel`, `installStepKind`, `installRunSummary`, `postInstallNotes`.
- **Vitest – Store (`src/app/core/state/stores.spec.ts` oder `tools.store.spec.ts`):**
  - `loadInstallPlan`, `installTools` (ruft `startToolInstall` mit `confirmed: true` auf), Verarbeitung von
    `tools://install`-Events (`running` → `completed` löst `detect()` + Plan-Reload aus), `stopInstall()`, Fehlerfall.
- **Vitest – Komponente (optional/empfohlen in `integrations.page.spec.ts`):**
  - Button „Alle fehlenden installieren (n)“ erscheint nur bei fehlenden installierbaren Tools, öffnet
    `app-confirm-dialog`, erst Bestätigung ruft `startToolInstall` auf; Copy-Button schreibt in Clipboard und zeigt
    Statusmeldung; Klick auf „Ausgabe im Prozess-Panel“ öffnet das Panel und selektiert die `processId`.
- **Sichttest in der echten App (`pnpm tauri:dev`):**
  - Hell **und** dunkel bei 1280 × 800 px, Tastaturnavigation (Tab/Escape im Bestätigungsdialog, Fokus-Rückgabe).
- **Gesamtprüfung:** `pnpm check` (inkl. `pnpm contrast`, `format:check`, `lint`, `test`, `build`, `rust:fmt`,
  `rust:lint`, `rust:test`) grün.

## Nicht in diesem Prompt

Änderungen am Rust-Backend (erledigt in `014`), eigenes externes Terminal öffnen, automatische Einrichtung von
ChmodBPF/Npcap/`wireshark`-Gruppe.

## Fertig, wenn

- [ ] „Alle fehlenden installieren“-Button (Header) und Einzel-„Installieren“-Button (Detail) funktionieren mit
      Bestätigungsdialog (`app-confirm-dialog`)
- [ ] Live-Fortschritt je Tool, Abbruch-Button und Direkt-Sprung ins Prozess-Panel funktionieren zuverlässig
- [ ] Copy-Button für Einzel- und kombinierten Fallback-Befehl sowie Hinweise für fehlenden Paketmanager und
      Capture-Rechte sind vorhanden und per Tastatur bedienbar
- [ ] Nach Abschluss einer Installation aktualisiert sich die Tool-Tabelle automatisch ohne manuellen Klick
- [ ] Alle Vitest-Specs und `pnpm check` grün; Sichttest hell & dunkel bei 1280 × 800 px durchgeführt
- [ ] `README.md`, `CLAUDE.md`, `docs/architecture.md` und `docs/roadmap.md` aktualisiert; Prompts nach `prompts/done/`
      verschoben

Kein Commit ohne Rückfrage.
