# CLAUDE.md – Network Commander

> Leitfaden für Claude (und Menschen). Schneller, einfacher LAN-Scanner: Tauri 2 + Angular 22 (zoneless, Signals,
> OnPush) + Rust. Architektur und Arbeitsweise analog zu **log-commander** (gleicher Autor).

## Stand

Eine Seite im Stil von LanScan: Werkzeugleiste (Scannen mit Menü „Einmaliger Scan / Live-Scan“, Name, Leeren,
Bereich, Einstellungen, Suche, Details), Geräteliste, Detailbereich rechts mit Port-Scan des Geräts, Statuszeile;
dazu der Scan-Dialog (Schnittstelle, Teilbereich, gespeicherte Bereiche), der Dialog „Port-Scan einrichten“ und
die Einstellungsseite. Scan vorerst **nur macOS**.
Die frühere Analyse-Suite (Packet Analyzer, Nmap, Speed Test, Zabbix, Topologie, Reports, Tool-Installer) ist
entfernt; sie liegt in der Git-Historie bis `91531af`, ihre Aufträge in `prompts/done/`.

## Befehle (Root, pnpm 12, Node ≥ 22, Rust stable)

| Zweck | Befehl |
|---|---|
| App starten (Dev) | `pnpm tauri:dev` (Dev-Server Port 1470 + Fenster) |
| Nur Frontend im Browser | `pnpm start` (ohne Backend: Hinweis-Banner, kein Scan) |
| Frontend-Tests | `pnpm test` (Vitest + jsdom über `ng test`) |
| Lint / Format | `pnpm lint`, `pnpm format`, `pnpm format:check` |
| Rust | `pnpm rust:fmt`, `pnpm rust:lint` (clippy `-D warnings`), `pnpm rust:test` |
| Echter Scan | `cargo test --manifest-path src-tauri/Cargo.toml --lib real_scan -- --ignored --nocapture` |
| Echter Port-Scan (alle Ports) | `NC_PORTSCAN_IP=<ip> cargo test --manifest-path src-tauri/Cargo.toml --lib real_port_scan -- --ignored --nocapture` |
| Kontrast WCAG AA | `pnpm contrast` |
| Alles | `pnpm check` |
| Wettläufe suchen | `pnpm flaky-hunt --runs 10` (`--rust` / `--web`) |

## Layout

```
src/
  styles.scss                  Design-Tokens dark/light (einzige Stelle für Farben), Ping-Punkt, Zell-Blitz
  app/app.ts                   Shell: Router-Outlet, Farbschema-Picker, globale Aktionen, Autostart-Scan
  app/app.routes.ts            '' → LanPage, 'settings' → SettingsPage (lazy)
  app/core/backend/            call.ts (einzige Stelle mit invoke()), events.ts (einzige Stelle mit listen())
  app/core/api/backend-api.ts  BackendApi (Commands, Event lan://state); Tests: src/testing/fake-backend-api.ts
  app/core/models/models.ts    DTOs (= Rust models.rs)
  app/core/settings/           SettingsService (settings.json über Rust), mergeSettings
  app/core/i18n/               I18n (Sprache: Einstellung oder System), messages.de.ts / messages.en.ts
  app/core/actions/            action-catalog, keymap, shortcut-logic, ActionService (der eine keydown-Listener)
  app/core/theme/              ThemeService, Token-Katalog, 17 Schemata (themes/*.json, Lazy-Chunk)
  app/features/lan/            lan.page (Werkzeugleiste, Liste, Details, Statuszeile), lan.store (Zustand,
                               Optionen, Live-Schleife), device-table (GuiExpert, Live-Zellen), device-detail,
                               label-dialog (Name/Kommentar), scan-setup-dialog, port-scan-dialog;
                               *-logic: lan, scan-setup, port-scan, copy (Zeilen/Adressen für die Zwischenablage)
  app/features/settings/       Bereiche links (Scan, Spalten, Darstellung, Tastenkürzel, Installation), Suche
                               über alle Einträge (settings-logic: Wortanfang, ohne Akzente)
  app/features/themes/         Picker mit Vorschaubildern
  app/shared/                  icon (Lucide), splitter, export (Speichern/Download), data-table-logic (CSV),
                               context-menu, clipboard (über Rust, im Browser Web-Clipboard)
src-tauri/src/                 nur lib.rs und commands/ kennen Tauri
  commands/                    system, settings, files (Speichern-Dialog), lan
  services/lan/mod.rs          LanService: Scan-Ablauf, Zustand, Events (alle 120 ms), Live-Runden (keep)
  services/lan/network.rs      Schnittstellen (if-addrs), Bereich, Prüfung Teilbereich, route/ifconfig/
                               networksetup lesen (Parser rein)
  services/lan/icmp.rs         Echo-Pakete (Prüfsumme, Antwort mit/ohne IP-Kopf), Datagram-Sockets v4/v6
  services/lan/dns.rs          PTR-Anfrage und -Antwort (DNS und mDNS-Unicast), Kompression, Schleifenschutz
  services/lan/netbios.rs      Node-Status (Name, Arbeitsgruppe)
  services/lan/ports.rs        TCP-Connect auf 22 gängige Ports, gedrosselt (Spalte TCP-Ports beim Scan)
  services/lan/portscan.rs     Port-Scan eines Geräts: Liste, Fortschritt (`lan://ports`), Stopp
  services/lan/nmap_ports.rs   Rangliste der TCP-Ports aus Nmaps `nmap-services` (NPSL, siehe NOTICE.md)
  services/neighbors.rs        ARP- und NDP-Tabelle lesen, MAC normalisieren, Hersteller (oui-data)
  services/route_dump.rs       macOS: ARP/NDP per Routing-Sysctl im eigenen Prozess (einziges `unsafe`), Parser rein
  services/exec.rs             Systemprogramme starten (absoluter Pfad, Argumente, Zeitlimit, kill_on_drop)
  services/settings_store.rs   settings.json atomar (.part + rename), ≤ 1 MiB
docs/                          architecture.md, roadmap.md, themes.md, best-practices.md
```

## Entscheidungen

- **Kein Root, keine externen Werkzeuge.** ICMP über Datagram-Sockets (`socket2`, als tokio-`UdpSocket`), ARP/NDP
  über die Tabellen des Systems (Sysctl im eigenen Prozess), Namen über eigene DNS/mDNS/NetBIOS-Pakete, Hersteller aus `oui-data` (IEEE).
  Gestartet werden nur `route`, `ifconfig`, `networksetup` – über `exec::run`, nie über eine Shell.
- **Ablauf** (`services/lan/mod.rs`): Suche 2,6 s (Echo-Runden bei 0/800/1600 ms, UDP an Port 9, ARP alle 400 ms),
  jedes neue Gerät fragt sofort Namen ab (≤ 48 gleichzeitig, je 1,5 s): PTR beim Resolver, PTR per mDNS an
  `<ip>:5353`, NetBIOS an `<ip>:137`; optional TCP-Ports (≤ 96 Connects gleichzeitig, 800 ms). IPv6: Echo an
  `ff02::1`, Zuordnung über die NDP-Tabelle und die MAC. `stop` bricht den Task ab, `JoinSet`s räumen alles weg.
- **Bereich**: ohne Wahl das Netz der Schnittstelle, ab /22 ganz, sonst das /24 um die eigene Adresse. Ein gewählter
  Teilbereich muss im Netz der Schnittstelle liegen und hat höchstens 1024 Adressen (Rust `check_range`, gleiche
  Regeln im Frontend `rangeError`). Nur Hosts im Bereich zählen (die ARP-Tabelle kennt auch alte Einträge).
- **Live-Scan**: das Frontend startet `LIVE_PAUSE_MS` (5 s) nach dem Ende einer Runde die nächste mit `keep: true`;
  das Backend übernimmt dann die Geräte desselben Netzes, stille Geräte verlieren ihren Ping. Ports werden je Gerät
  nur einmal geprüft. `scanId` zählt hoch, ältere Zustände werden verworfen.
- **Geräteliste** (`device-table.ts`): Modell einmal je Spaltensatz. Dieselben Geräte → nur geänderte Zellen per
  `TableApi.updateCells` (Klasse `cell-updated` blitzt einmal) plus Zeitstempel-Zelle „Geändert“; Geräte kommen oder
  gehen → `setRows` + `reSort` + Auswahl und Fokus nach Schlüssel, bei anderer Zeilenzahl `repaintHard`.
- **Kopieren**: Mehrfachauswahl in der Liste (⇧, ⌘). ⌘C kopiert die Zeilen (Tab-getrennt, sichtbare Spalten, ohne
  Kopf), ⇧⌘C die Adressen (IPv4, sonst IPv6), auch im Kontextmenü (Rechtsklick) und im nativen Menü Bearbeiten
  (`lib.rs` `build_menu`, Event `menu://action` mit der Aktions-ID). ⌘C weicht in Textfeldern und bei markiertem Text
  (`TEXT_ACTIONS`); der Menüeintrag „Zeilen kopieren“ hat darum kein Kürzel. Rust schreibt die Zwischenablage
  (`clipboard_write_text`), weil ein Menü-Klick keine Nutzergeste für das Web-Clipboard mitbringt.
- **Port-Scan eines Geräts** (`portscan.rs`): Menü „Port-Scan ▾“ im Detailbereich (⌘T starten, ⌘G einrichten);
  die N häufigsten Ports (Rangliste aus Nmap, 4259 Ports), alle 65535 (gemessen ~3,5 min) oder eine Liste
  `80, 443, 1000-1100` (≤ 200 Einträge, gleiche Regeln in `parsePortList`). 128 Connects gleichzeitig, 700 ms je
  Port, Fortschritt alle 150 ms. Einer zur Zeit; gefundene Ports kommen in `openPorts` des Geräts.
- **Gelernte Ports** (`learnedPorts`, ≤ 200): was ein Port-Scan offen findet, merkt sich das Frontend; jeder Scan
  prüft sie mit den 22 gängigen (`extraPorts`, `ports::check_list`), „die N häufigsten“ nimmt sie dazu (`extra`).
- **Leere Spalten** (`hideEmptyColumns`, Standard an): Spalten ohne Wert bei allen Geräten fallen weg
  (`emptyColumns`); die Tabelle schreibt Zellen nur, wenn ihr Modell zur Spaltenmenge passt (`modelFits`).
- **Sprache** Deutsch/Englisch: Einstellung `language` (`system`/`de`/`en`), System über `sys-locale`
  (`system_info.locale`). Alle Texte in `core/i18n/messages.*.ts` (gleiche Form, Typ `Messages`); Logik bekommt
  `m: Messages`. Rust-Meldungen mit `tr!(de, en)`, die Sprache setzt `set_language` (vor jedem Scan).
- **Schlüssel eines Geräts**: MAC > IPv4 > IPv6. Eigene Namen und Kommentare liegen unter diesem Schlüssel in den
  Einstellungen (`deviceLabels`) und überleben DHCP-Wechsel.
- **macOS „Lokales Netzwerk“**: ohne Freigabe ist die ARP-Tabelle leer und die eigene MAC `02:00:00:00:00:00`
  (wird verworfen), Pings erreichen nur Router und eigenen Mac; der Scan meldet das als Hinweis.
  `src-tauri/Info.plist` setzt `NSLocalNetworkUsageDescription`. Das Bundle wird ad hoc signiert
  (`bundle.macOS.signingIdentity: "-"`), sonst ist nur die Binärdatei signiert, Info.plist nicht gebunden, und
  macOS fragt nicht nach der Freigabe. Ad hoc heißt: jeder neue Build ist für macOS eine neue App und fragt neu.
  Die ARP-Tabelle wird im eigenen Prozess gelesen (`route_dump.rs`): macOS 27 gibt sie `arp` nicht heraus, sobald ein
  nicht von Apple signierter Prozess in der Kette darüber liegt – auch mit Freigabe der App. Aus der Shell gestartete
  Test-Binärdateien sehen sie darum auch nicht (`real_scan` zeigt den Hinweis), nur die App.
- **Einstellungen** sind ein JSON-Dokument in `<app-data>/settings.json`; `mergeSettings` repariert alles, alte
  Schlüssel der Suite fallen weg. Scan-Ergebnisse werden nicht gespeichert.
- **Keine Abfrage ins Internet** (keine öffentliche IP, kein Provider).
- **Farbschemata wie log-commander:** `styles.scss` ist Quelle für dark und light, andere Schemata sind JSON mit nur
  den Abweichungen; Fenster startet unsichtbar, `set_window_chrome` zeigt es. Details: `docs/themes.md`.
- **Tastenkürzel nur über Katalog und Keymap:** Aktion in `action-catalog.ts`, Default in `keymap.ts`, Handler per
  `ActionService.register`; nie ein eigener `keydown`-Handler am `document`. Nur Ein-Zeichen-Tasten.
- **CSP** ohne `unsafe-eval`; `dangerousDisableAssetCspModification: ["style-src"]` ist nötig, sonst fehlen
  Angulars Komponenten-Styles. Das Fenster darf nur Events hören.
- **Abhängigkeiten:** pnpm 12 lehnt Pakete jünger als einen Tag ab und führt keine Build-Skripte aus; bekannte
  Pakete mit Build-Skript stehen in `pnpm-workspace.yaml` unter `allowBuilds: false`. Bleibt so.

## Arbeitsweise

- UI-Texte Deutsch und Englisch (beide Dateien in `core/i18n/`, Rust mit `tr!`), Code und Kommentare Englisch.
- Reine Logik in eigene Dateien mit Spec (`*-logic.ts`), Komponenten zeichnen nur. Backend nur über `BackendApi`.
- Rust: Logik ohne Tauri, Commands dünn, Parser rein und gegen kaputte Eingaben getestet. Tests warten auf den
  Zustand, nie eine feste Pause.
- Farben nur als Tokens in `src/styles.scss`, für dark **und** light, danach `pnpm contrast`.
- Fremddaten (Namen aus dem Netz) nie per `innerHTML`; Zell-Renderer setzen `textContent`.
- Kein Commit, kein Push ohne Rückfrage. Vor Abschluss `pnpm check`.
- Nur von Hand prüfbar: echter Scan in der App (Freigabe „Lokales Netzwerk“), nativer Speichern-Dialog,
  Fensterrahmen-Farbe.
- Fehlertexte: jeder `ErrorCode` braucht Text (und wo sinnvoll nächsten Schritt) in `messages.*.ts` (`errors`).

## Promo-Webseite synchronisieren

- Die Promo-Webseite für Network Commander wird auf `krocon.de` über das lokale Astro-CV-Projekt unter
  `/Users/marckronberg/dev.nosync/astro-krocon-de/public/products/network-commander/` ausgeliefert.
- **Pflicht bei jeder Änderung an einer Promo-Webseite im Repo (z. B. unter `site/`):** Den aktualisierten Inhalt als
  Kopie nach `/Users/marckronberg/dev.nosync/astro-krocon-de/public/products/network-commander/` synchronisieren (sofern
  der Zielpfad lokal vorhanden ist), z. B. mit
  `rsync -a --delete --exclude 'build.mjs' --exclude 'README.md' site/ /Users/marckronberg/dev.nosync/astro-krocon-de/public/products/network-commander/`.
