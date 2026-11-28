# Prompt 002: Network Scanner – Profile, NSE-Skripte, Traceroute & Scan-Vergleich

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/002-network-scanner-profile-nse-vergleich.md` aus.“
> Phase 2b aus `prompts/000-network-commander-prompt.md` (Abschnitt 5, 10, 14, 15).
> Voraussetzung: `001-network-scanner-kern.md` ist umgesetzt (in `prompts/done/`).
> Nach Abschluss: Prompt nach `prompts/done/` verschieben.

## Ziel

Der Network Scanner erhält alle fortgeschrittenen Nmap-Funktionen: die sieben vordefinierten Scan-Profile plus eigene
Profile (speichern, duplizieren, exportieren/importieren), die **NSE Scripting Engine** (lokale Skripte entdecken,
filtern, einsehen und kontrolliert ausführen inkl. DNS/HTTP/SMB/SNMP-Enumeration und Schwachstellenprüfungen),
**Traceroute** (auch als Datenbasis für Phase 6 Network Topology) sowie den **Scan-Vergleich** (Scan A vs. Scan B).

## Entscheidungen

| Thema | Entscheidung | Warum |
|---|---|---|
| Profile | 7 eingebaute Profile im Code (schreibgeschützt, duplizierbar) + eigene Profile in SQLite (`scan_profiles`) | Eingebaute Profile bleiben bei Updates konsistent; eigene Profile lassen sich frei anpassen, duplizieren und als JSON (optional Zenmap-`.usp`-Import) exportieren/importieren. |
| NSE-Katalog | Skriptliste aus dem lokalen Nmap-`scripts/`-Ordner (`script.db` + `.nse`-Header) in Rust auslesen, keine fest verdrahtete Liste | Zeigt genau die Skripte, die das installierte Nmap wirklich hat; funktioniert offline. |
| NSE-Sicherheit | Skriptnamen nur gegen den lokal gefundenen Katalog (oder strenges Muster `[a-z0-9_-]+`) zulassen; Kategorien `intrusive`, `vuln`, `exploit`, `dos`, `brute` verlangen explizite Bestätigung | Verhindert willkürliche Pfadangaben (`--script /tmp/evil.nse`) und versehentliche störende Scans. |
| Traceroute | Hops aus `<trace><hop .../></trace>` in eigener SQLite-Tabelle `scan_hops` speichern | Liefert nicht nur die Hop-Tabelle im Scanner, sondern direkt belegte Kanten für Phase 6 (Network Topology). |

## Backend

1. **SQLite-Migration (`storage_service.rs`, `user_version = 3`):**
   - `scan_profiles` (`id`, `name`, `description`, `options_json`, `builtin`, `created_at`, `updated_at`)
   - `scan_hops` (`id`, `host_id`, `ttl`, `ip`, `hostname`, `rtt_ms`)
   - `scan_scripts` (`id`, `host_id`, `port_id` NULL für Host-Skripte, `script_id`, `output`, `elements_json`)
2. **NSE-Katalog (`services/nmap_scripts.rs`, frei von Tauri):**
   - Lokalen Nmap-Datenordner ermitteln (relativ zum Nmap-Pfad + übliche Plattformpfade wie `/opt/homebrew/share/nmap`,
     `/usr/share/nmap`, `Program Files/Nmap`).
   - `script.db` parsen: Skriptname, Kategorien (`safe`, `default`, `discovery`, `version`, `vuln`, `intrusive`, …),
     Kurzbeschreibung aus dem `.nse`-Kopfkommentar (lazy bei Bedarf) und vollständigen Quelltext für den `TextViewer`
     (Pfad strikt innerhalb des Nmap-`scripts/`-Ordners, kein Path Traversal).
   - Hilfs-Presets für DNS Enumeration (`dns-*`), HTTP Enumeration (`http-enum`, `http-headers`, `http-title`, `http-methods`),
     SMB Detection (`smb-os-discovery`, `smb2-security-mode`, `smb-protocols`), SNMP Detection (`snmp-info`, `snmp-sysdescr`),
     Fehlkonfigurationen und Schwachstellenprüfungen (`vuln` mit Pflichtbestätigung).
3. **`ScanRequest` & XML-Parser erweitern (`nmap_service.rs`, `nmap_xml.rs`):**
   - `traceroute: bool` (`--traceroute`), `nseScripts: Vec<String>` (`--script <liste>`), `nseArgs: BTreeMap<String, String>`
     (`--script-args`, Schlüssel und Werte streng validiert, keine Kommas/Steuerzeichen ungeschützt).
   - `<trace>`-Hops und `<hostscript>`/`<script>`-Elemente aus Nmap-XML parsen und in `scan_hops` / `scan_scripts`
     speichern.
4. **Scan-Profile (`services/nmap_profiles.rs`):**
   - Die 7 vordefinierten Profile aus Abschnitt 5: `Quick Scan`, `Full TCP Scan`, `UDP Scan`, `Service Discovery`,
     `OS Detection`, `Network Discovery`, `Security Audit`.
   - CRUD für eigene Profile, Duplizieren, Export/Import als JSON (und optional Import von Zenmap-`scan_profile.usp`
     INI-Format, dabei nur geprüfte, bekannte Flags übernehmen – unbekannte Flags als Warnung melden, nie blind durchreichen).
5. **Scan-Vergleich (`services/nmap_diff.rs`, frei von Tauri):**
   - `compare_scans(scan_a_id, scan_b_id) -> ScanDiff`:
     - Neue Geräte, verschwundene Geräte, Statusänderungen (`online` ↔ `offline`)
     - Je bestehendem Gerät: neu geöffnete Ports, geschlossene Ports, geänderte Zustände, geänderte Dienste/Versionen,
       geänderte Betriebssystemerkennung
   - Nach jedem neuen Scan gegen das gleiche Zielnetz optional automatische Änderungserkennung für `EventLog`
     (`port_opened`, `port_closed`, `device_offline`).
6. **Commands (`commands/scanner.rs`):**
   - `scanner_profiles_list`, `scanner_profile_save`, `scanner_profile_delete`, `scanner_profile_export`,
     `scanner_profile_import`
   - `scanner_nse_list`, `scanner_nse_source(script_id)`
   - `scanner_compare(scan_a_id, scan_b_id) -> ScanDiff`

## Sicherheit und Berechtigungen

- **Kein Path Traversal bei NSE-Skripten:** `scanner_nse_source` akzeptiert nur Namen aus dem eingelesenen Katalog;
  `--script` erhält niemals Dateipfade, nur validierte Skriptnamen oder Kategorien.
- **Intrusive Skripte:** Sobald ein gewähltes Skript zur Kategorie `vuln`, `intrusive`, `exploit`, `dos` oder `brute`
  gehört (oder `Security Audit` gewählt wird), erzwingt das Backend `intrusiveConfirmed == true` und das Frontend zeigt
  eine klare Warnung.
- **Zenmap-Import:** Importierte Kommandozeilen-Strings werden niemals direkt gespeichert oder ausgeführt, sondern in eine
  typisierte `ScanRequest` übersetzt; nicht unterstützte Flags werden abgewiesen und dem Nutzer gemeldet.

## Frontend

1. **Profil-Auswahl & -Verwaltung:**
   - Profil-Leiste oben im Scan-Konfigurator (alle 7 Standardprofile + eigene Profile).
   - Aktionen: Als Profil speichern, Duplizieren, Bearbeiten, Löschen, Exportieren, Importieren (nativer Dateidialog über
     Rust).
2. **NSE-Skript-Auswahl & -Ansicht:**
   - Durchsuchbarer Skript-Picker nach Kategorie (`safe`, `discovery`, `vuln`, …) und Schnellgruppen (DNS, HTTP, SMB, SNMP,
     Fehlkonfigurationen).
   - Vorschau des Skript-Quelltexts im `app-text-viewer` (Read-only).
   - Im Host-Detailpanel: neuer Tab „Skripte“ (Host- und Port-Skriptausgaben, als Text, nie `innerHTML`) und Tab
     „Traceroute“ (Hop-Liste mit TTL, IP, Hostname, RTT).
3. **Scan-Vergleich (`features/network-scanner/scan-diff.ts` + `scan-diff-logic.ts`):**
   - Zwei Scans aus der Historie wählen (Standard: aktueller Scan vs. vorheriger Scan desselben Ziels).
   - Übersichtliche Zusammenfassung (neu / entfernt / geändert) mit farbigen Status-Badges **und** eindeutigen Symbolen
     (`+`, `−`, `~`), Filter auf „nur Änderungen“, Detail-Aufklappung je Host.

## Fallen

- **Nmap-`script.db`-Format:** Enthält Lua-artige Zeilen (`Entry { filename = "http-title.nse", categories = { "default", "discovery", "safe", } }`).
  Robust parsen (Windows CRLF, Leerzeichen, fehlende `script.db` → Fallback auf Verzeichnis-Scan der `.nse`-Dateien).
- **Host-Zuordnung im Vergleich:** Primär über IP-Adresse; wenn MAC-Adresse bekannt ist und IP gewechselt hat, als Hinweis
  erkennen statt still als „neues Gerät + altes weg“.
- **Traceroute-Rechte:** `--traceroute` erfordert auf den meisten Systemen Raw Sockets; denselben Rechte-Hinweis wie bei
  `-sS`/`-O` anzeigen.

## Tests

- **Rust, rein:** `script.db`-Parser (inkl. CRLF, fehlende Datei, Path-Traversal-Abwehr), `nmap_xml` mit `<trace>` und
  `<script>`/`<hostscript>`, `nmap_diff` (identische Scans, neuer Host, entfernter Host, neuer/geschlossener Port,
  geänderte Service-Version, MAC-Umzug), Zenmap-`.usp`-Parser (bekannte Flags OK, unbekannte/gefährliche Flags abgelehnt).
- **Rust, Integration:** Profil CRUD in SQLite, Scan mit Traceroute + Skriptausgaben speichern und vergleichen.
- **Vitest:** `scan-diff-logic.spec.ts`, `nse-logic.spec.ts` (Filter, Gefahren-Kategorien), `profile-logic.spec.ts`.

## Nicht in diesem Prompt

Graphische Topologie-Darstellung der Traceroute-Hops (Phase 6, Prompt `010`), PDF-Export des Scan-Vergleichs (Phase 7,
Prompt `012`).

## Fertig, wenn

- [ ] Alle 7 vordefinierten Profile + eigene Profile (speichern, duplizieren, exportieren, importieren) funktionieren
- [ ] NSE-Katalog liest echte lokale Nmap-Skripte (oder zeigt klaren Hinweis wenn Nmap fehlt), Path Traversal ausgeschlossen
- [ ] Traceroute-Hops werden in SQLite gespeichert (`scan_hops`) und im Detailpanel gezeigt
- [ ] Scan A vs. Scan B zeigt Änderungen an Hosts, Ports und Diensten präzise an
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt

Kein Commit ohne Rückfrage.
