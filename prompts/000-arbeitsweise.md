# Prompt 000: Gemeinsame Arbeitsweise für alle Feature-Prompts

> Gilt für alle Prompts in `prompts/` (ab `001`). Master-Spezifikation: `prompts/000-network-commander-prompt.md`.
> Jeder Feature-Prompt beschreibt nur, was für sein Feature dazukommt; Reihenfolge, Phase und Voraussetzungen stehen in
> seinem Kopf. **Zuerst diese Datei lesen, dann den Feature-Prompt.** Bei Widersprüchen gilt der Feature-Prompt, wenn er
> ausdrücklich abweicht, sonst diese Datei.

---

## 1. Vor dem Start

- `CLAUDE.md` vollständig lesen, dazu bei Farben `docs/themes.md` und – sobald vorhanden – `docs/architecture.md` und
  `docs/roadmap.md`.
- **Voraussetzungen prüfen:** Der Kopf des Prompts nennt, was vorher umgesetzt sein muss. Erledigtes liegt in
  `prompts/done/`. Fehlt etwas: anhalten und fragen, nicht nebenbei mitbauen.
- Prüfen, ob es schon einen Stand gibt (Branch, `prompts/NNN-<slug>.design.md`, abgehakte Punkte im Prompt).
- Toolchain prüfen: `node -v` ≥ 22, `pnpm -v` (12), `cargo -V` (stable ≥ 1.89). Dann `pnpm install` und einmal
  `pnpm check`. Ist etwas schon vor dem Start rot, ist das ein eigener Befund für den Bericht und wird nicht
  stillschweigend mitrepariert.
- Arbeit auf einem Branch `feat/<slug>` bzw. `fix/<slug>` von `main`. **Kein Commit, kein Push, kein Release ohne
  Rückfrage.**
- Taskliste mit einem Eintrag je Phase führen.

## 2. Phasen

| Phase | Ergebnis | Haltepunkt |
|---|---|---|
| 1 | Bestand gelesen, Verträge & Entscheidungen klar, bei Bedarf Design-Dokument oder Spike | 🛑 nur, wenn der Prompt es verlangt |
| 2 | Rust: Tests zuerst, dann Umsetzung | |
| 3 | Frontend: Specs zuerst, dann Umsetzung | |
| 4 | Integration & Ende-zu-Ende in der echten App | |
| 5 | Doku | |
| 6 | Abschlussprüfung und Bericht | Commit nur nach Rückfrage |

Kleine Features legen Phasen zusammen. Reine Frontend-Features lassen Phase 2 aus.

### Phase 1: Bestand prüfen und entscheiden

- Die im Prompt genannten Code-Stellen lesen. Stimmen Zeilen- oder Dateinamen nach früheren Prompts nicht mehr, die
  aktuelle Stelle suchen und im Bericht vermerken.
- Für jede offene Frage im Prompt: Optionen, Empfehlung, Begründung. Was der Prompt schon entschieden hat, nicht neu
  aufrollen, außer der Code widerlegt eine Annahme. Dann anhalten und fragen.
- **Verträge zuerst:** Rust-Commands (Name, Parameter, Rückgabe, Fehlercodes, Events), passende DTOs in
  `src-tauri/src/models.rs` (oder `models/`) und `src/app/core/models/`, Fehlercodes in `src-tauri/src/error.rs` und
  `src/app/core/errors/app-error.ts`, SQLite-Migrationen (`PRAGMA user_version`), Tastenkürzel, ARIA-Rollen.
- Verlangt der Prompt einen Spike oder ein Design-Dokument (`prompts/NNN-<slug>.design.md` mit Status, Datum,
  Entscheidungen, Messwerten, Abschnitt „Fortschritt“): **danach anhalten** und die Freigabe abwarten.

### Phase 2: Rust

- Logik in `src-tauri/src/services/` ohne Tauri-Abhängigkeit; nur `lib.rs` und `commands/` kennen Tauri. Commands bleiben
  dünn. Blockierende Datei-, Parser- oder Datenbankarbeit nicht auf dem Async-Runtime-Thread (`tokio::task::spawn_blocking`
  wo nötig).
- **Kein Shell-Aufruf, nirgends.** Externe Programme laufen ausschließlich über `ProcessManager::spawn(ProcessSpec)` (oder
  `run_capture`) mit absolutem Programmpfad aus `ToolService` und einer strukturierten, validierten Argumentliste – kein
  `sh -c`, kein `cmd /C`, kein zusammengesetzter Befehlsstring. Alle Nutzereingaben streng validieren.
- **Kein `unsafe`**, kein `unwrap()`/`expect()`/`panic!()` im Produktionscode (`Cargo.toml` verbietet es per Lint).
- **SQLite (`Storage`):** Neue Tabellen und Indizes nur als neue Einträge in `MIGRATIONS` (`storage_service.rs`, `STRICT`
  Tabellen, `PRAGMA foreign_keys = ON`). Bestehende Migrationen nie rückwirkend ändern. Große Rohdaten (PCAP/PCAPNG)
  liegen im Dateisystem unter `app_data_dir`, in SQLite nur Metadaten.
- **Ereignisse:** Relevante Modulereignisse über `EventLog::record` speichern und ans Frontend melden, damit Activity
  Feed und Benachrichtigungscenter automatisch mitwachsen.
- **Warten in Tests:** Keine feste Pause (`sleep`) vor einer Annahme. Auf Zustände warten (`ProcessManager::wait`,
  Channels, Bedingungen mit großzügiger Zeitgrenze nur gegen Hänger). Externe Werkzeuge in Tests durch kleine
  Fake-Skripte (Unix) bzw. reine Parser-Fixtures ersetzen, sodass `pnpm rust:test` auch ohne installiertes Nmap, TShark,
  iPerf3 oder Zabbix grün läuft.
- `pnpm rust:fmt`, `pnpm rust:lint` und `pnpm rust:test` grün.

### Phase 3: Frontend

- Backend ausschließlich über `BackendApi` (`src/app/core/api/backend-api.ts`) und `FakeBackendApi` in Tests. `invoke()`
  nur in `app/core/backend/call.ts`, `listen()` nur in `app/core/backend/events.ts`.
- **Angular 22, vollständig zoneless:** `ChangeDetectionStrategy.OnPush`, Standalone Components, Signals (`signal`,
  `computed`, `effect`, `linkedSignal`), Control Flow (`@if`, `@for`, `@switch`), Lazy Routes. Keine `NgModules`, kein
  `Zone.js`, kein unnötiges `any`.
- **Eigener Feature-Store** je Modul (`@Injectable({ providedIn: 'root' })` oder route-scoped wo sinnvoll) auf Basis von
  Signals. Große Ergebnismengen (Pakete, lange Zeitreihen) nicht komplett im Frontend-Speicher halten.
- **Reine Logik in eigene Dateien mit Spec (`*-logic.ts` + `*-logic.spec.ts`)** – Komponenten zeichnen und delegieren nur.
- **Einstellungen:** Neue Felder in `src/app/core/settings/settings.models.ts` immer mit Fallback in `mergeSettings`, damit
  ältere Datenbankstände weiter laden.
- **Tastatur:** Neue Kürzel nur über `src/app/core/actions/action-catalog.ts` (stabile Id `SCREAMING_SNAKE`), Default in
  `keymap.ts` und Handler per `ActionService.register` – nie ein eigener `keydown`-Listener am `document`.
- **Tabellen & Text:** Tabellen über `shared/data-table.ts` (GuiExpert Table; wachsende oder große Tabellen über
  `TableApi` / eigenes `AreaModel` statt neuer Modelle). Rohausgaben, Skripte und Streams über `shared/text-viewer.ts`
  (editlicious-editor). Fremddaten (Tool-Ausgaben, Paket-Payloads, Hostnamen) **nie** per `innerHTML`.
- **Ohne Platzhalterdaten:** Keine statischen Demo-Daten, keine simulierten Messwerte, keine rein dekorativen Buttons.
  Fehlt ein Werkzeug oder liegt noch keine Messung vor, zeigt die Oberfläche das ehrlich an.
- **Farben & Kontrast:** Farben nur als Tokens in `src/styles.scss` für dark **und** light (und bei neuen Tokens in
  `core/theme/tokens.ts` + `contrast-pairs.json` + `docs/themes.md`), danach `pnpm contrast`. Information nie nur über
  Farbe (immer zusätzlich Icon, Label oder Muster).
- **Barrierefreiheit:** Sichtbarer Fokus, Tastaturbedienbarkeit, `role="dialog"`/`aria-modal` mit Fokusrückgabe,
  `aria-pressed`/`aria-expanded`/`role="status"`/`role="alert"`.
- **Sprache:** UI-Texte auf Deutsch (Modulnamen wie in `nav-items.ts` englisch), Code, Typen und Kommentare auf Englisch.
- **Abhängigkeiten:** `pnpm` 12 mit `minimumReleaseAge` und ohne fremde Build-Skripte bleibt unverändert. Neue Pakete im
  Bericht mit Größe und Begründung nennen; CSP in `src-tauri/tauri.conf.json` nicht ohne Rückfrage aufweichen.
- `pnpm format:check`, `pnpm lint`, `pnpm test`, `pnpm build` und `pnpm contrast` grün.

### Phase 4: Integration & Ende-zu-Ende

- Nach Aktivierung eines Moduls: Route in `src/app/app.routes.ts` eintragen und `ready: true` in
  `src/app/core/navigation/nav-items.ts` setzen.
- Sobald die E2E-Suite existiert (Prompt `013`, oder früher angelegt): neue Akzeptanzkriterien dort ergänzen, ohne
  bestehende Prüfungen abzuschwächen.
- Sichttest in der echten App (`pnpm tauri:dev`), hell **und** dunkel, bei Mindestgröße 1280 × 800 px. Was ohne
  installiertes Werkzeug, Root-Rechte oder laufenden Server nicht geprüft werden konnte, steht ausdrücklich im Bericht.

### Phase 5: Doku

- `README.md` (Stand, Funktionen, Kürzel), `CLAUDE.md` (Stand, Layout, neue Entscheidungen und Grenzen),
  `docs/architecture.md` und `docs/roadmap.md` (sobald angelegt) sowie `docs/themes.md` bei neuen Tokens aktualisieren.
- **Fertige Prompts nach `prompts/done/` verschieben** (`git mv` für Auftrag, `*.design.md` und zugehörige Bilder). In
  `prompts/` liegen nur offene Prompts sowie `000-network-commander-prompt.md` und `000-arbeitsweise.md`.

### Phase 6: Abschlussprüfung

```bash
pnpm check
```

Bei sicherheitsrelevanten Änderungen (Prozessargumente, Netzwerkzugriff, Privilegien, Zugangsdaten/Keychain, fremde
Dateiformate/PCAP/XML/JSON, Export) zusätzlich ein separates Review-Durchgehen mit Fokus auf Eingabevalidierung,
Injections, Datenlecks und Ressourcenlimits. Die Schwerpunkte nennt der Feature-Prompt.

**Abschlussbericht** (kurz, konkret): Was wurde geändert, in welchen Dateien? Welche Befehle liefen tatsächlich, welche
Checks sind grün? Messwerte (falls relevant). Probleme, offene Handprüfungen und nicht geprüfte Plattformen.
Abweichungen vom Prompt mit Grund. Nächster Schritt.

## 3. Definition of Done (zusätzlich zu der des Feature-Prompts)

- [ ] Design oder Spike freigegeben, falls der Prompt einen verlangt 🛑
- [ ] `pnpm check` grün (inkl. `pnpm contrast`, `format:check`, `lint`, `test`, `build`, `rust:fmt`, `rust:lint`, `rust:test`)
- [ ] Tastatur und Fokus geprüft, hell und dunkel bei 1280 × 800 px angesehen
- [ ] Keine Shell-Aufrufe, keine Platzhalterdaten, keine unvalidierten Fremddaten in `innerHTML`
- [ ] Doku aktuell, Prompt nach `prompts/done/` verschoben
- [ ] Kein Commit, kein Push ohne Rückfrage
