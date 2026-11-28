# Prompt 005: Packet Analyzer – TShark Live Capture, PCAPNG & virtuelle Paket-Tabelle

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/005-packet-analyzer-capture-pcap.md` aus.“
> Phase 4a aus `prompts/000-network-commander-prompt.md` (Abschnitt 4, 12, 14, 15, 16, 20).
> Voraussetzung: Phase 1 (Grundgerüst) ist umgesetzt; idealerweise `001` wegen `DataTable`-Erweiterungen.
> **Phase 1 ist ein Design-/Performance-Spike mit Halt 🛑** (Architektur für ≥ 200.000 Pakete + OS-Berechtigungen).
> Nach Abschluss: Prompt und `005-packet-analyzer-capture-pcap.design.md` nach `prompts/done/` verschieben.

## Ziel

Das Modul **Packet Analyzer** integriert **TShark / Wireshark**: Netzwerkinterfaces erkennen, Live-Paketmitschnitte mit
Capture-Filter starten und stoppen, Echtzeit-Statistiken anzeigen, Mitschnitte als **PCAP / PCAPNG** im Dateisystem
speichern und für Offline-Analyse wieder öffnen sowie hunderttausende Pakete flüssig in einer virtuellen Paket-Tabelle
mit Protokollfarben, Markierungen, Kommentaren und Export darstellen.

## Entscheidungen

| Thema | Entscheidung / Empfehlung | Warum |
|---|---|---|
| Speicherformat | TShark schreibt Live-Captures direkt als `.pcapng` in `<app-data>/captures/` (oder gewählten Pfad); in SQLite nur Metadaten | Abschnitt 14 & 20: PCAP-Dateien nie in SQLite und nie vollständig im Angular-Speicher halten. |
| Große Paketmengen | Rust verwaltet die Paket-Zusammenfassungen (gefensterter Abruf per `capture_packets(id, offset, limit, sort, filter)`); das Frontend hält nur das sichtbare Fenster + kleinen Cache über ein eigenes GuiExpert `AreaModel` | Abschnitt 16: Mehrere hunderttausend Pakete müssen ohne Freeze und ohne Browser-OOM scroll- und filterbar sein. |
| Capture-Berechtigungen | Transparente Diagnose je OS (macOS: `/dev/bpf*`/ChmodBPF; Linux: `dumpcap` Capabilities/`wireshark`-Gruppe; Windows: Npcap-Dienst) mit klarer Anleitung – **niemals** `sudo` oder OS-Schutz umgehen | Abschnitt 15: Least Privilege; klare Fehlermeldung statt kryptischem TShark-Exit. |
| Protokollfarben | Eigene semantische Protokoll-Tokens (`--proto-tcp`, `--proto-udp`, `--proto-dns`, `--proto-http`, `--proto-tls`, `--proto-arp`, `--proto-icmp`, `--proto-err`) in `styles.scss` (dark + light) mit WCAG-AA-Prüfung | Abschnitt 4 & `docs/themes.md`: erkennbare Protokollfarben ohne Kontrastverlust. |

## Phase 1: Design & Performance-Spike, dann anhalten 🛑

In `prompts/005-packet-analyzer-capture-pcap.design.md` ausarbeiten und messen:

1. **Datenfluss Live Capture & Offline PCAP:**
   - Wie schreibt TShark gleichzeitig PCAPNG (`-w`) und liefert Paket-Zusammenfassungen für die Tabelle (z. B. `dumpcap`
     → `.pcapng` + inkrementelles Auslesen via `tshark -r` / `-T fields`, oder `tshark -w <file> -P -T fields` prüfen –
     Verhalten auf dem installierten TShark messen!).
   - Speicherverbrauch und Lade-/Scrollzeit bei 200.000 synthetischen Paketen (in Rust + GuiExpert `AreaModel`).
   - Felder für die 10 Spalten: `frame.number`, `frame.time_relative` / `frame.time_epoch`, `_ws.col.Source` /
     `ip.src`/`ipv6.src`/`eth.src`, `_ws.col.Destination` / `ip.dst`/`ipv6.dst`/`eth.dst`, `_ws.col.Protocol`,
     `frame.len`, `_ws.col.Info`, `tcp.flags.str`, `tcp.srcport`/`udp.srcport`, `tcp.dstport`/`udp.dstport`.
2. **Sortierung & Paging:** Wie wird bei 200.000 Paketen sortiert (Indizes im Rust-Capture-Session-Cache, nie das ganze
   Array durch IPC senden)?
3. **Berechtigungen:** Konkreter Pre-Flight-Check je OS (`macos`, `linux`, `windows`).

**Danach anhalten und Design freigeben lassen.**

## Backend (nach Freigabe)

1. **`services/tshark_service.rs` (frei von Tauri):**
   - **Interface-Erkennung (`tshark -D`):** Liste verfügbarer Interfaces (`index`, `name`, `description`, `kind` inkl.
     Ethernet, WLAN/802.11, Loopback, Bluetooth sofern von TShark gemeldet).
   - **Capture-Filter-Validierung:** Prüfung gegen zulässige Länge/Zeichen (BPF-Filter wird als einzelnes Argument `-f <expr>`
     übergeben, optional vorab mit `tshark`/`dumpcap` prüfbar; kein Shell-Aufruf).
   - **Live Capture:** Startet über `ProcessManager` mit `-i <iface>`, optional `-f <capture_filter>`, `-w <pcapng_path>`
     und sauberem Stopp (SIGTERM/SIGINT wo möglich, damit TShark den PCAPNG-Block sauber abschließt, bevor `kill` greift!).
   - **Echtzeit-Statistiken:** Emittiert gebündelt (max. 2 Hz) `capture://stats` (`packetCount`, `packetsPerSec`,
     `bytesPerSec`, `droppedPackets`, `durationSecs`, `fileSizeBytes`).
   - **Offline-Analyse:** Bestehende `.pcap` / `.pcapng`-Dateien öffnen (Dateigröße & Magie-Bytes prüfen), indizieren
     und über denselben Paging-Endpunkt ausliefern.
   - **Paket-Export:** Auswahl oder gefilterte Pakete über `tshark -r <src> -Y <filter> -w <dst>` (PCAPNG) oder als
     CSV/JSON direkt in die Zieldatei schreiben.
2. **SQLite-Migration (`storage_service.rs`, nächste `user_version`):**
   - `captures` (`id`, `name`, `file_path`, `interface_name`, `capture_filter`, `started_at`, `finished_at`,
     `packet_count`, `byte_count`, `file_size_bytes`, `is_live`, `notes`)
   - `packet_annotations` (`capture_id`, `frame_number`, `marked` INTEGER, `comment` TEXT, `updated_at`,
     PRIMARY KEY `(capture_id, frame_number)`)
3. **Commands (`commands/capture.rs`) und Events:**
   - `capture_interfaces() -> CaptureInterfacesResult` (inkl. Berechtigungsdiagnose)
   - `capture_start(request) -> CaptureSummary`, `capture_stop(capture_id)`
   - `capture_open_file()` (nativer Dateidialog für `.pcap`/`.pcapng`) und `capture_save_as(capture_id)`
   - `capture_list()`, `capture_delete(capture_id, delete_file)`
   - `capture_packets(capture_id, offset, limit, sort_by, sort_dir, display_filter) -> PacketPage`
   - `capture_annotate(capture_id, frame_number, marked, comment)`
   - `capture_export(capture_id, format, scope, frame_numbers, display_filter)`
   - Events: `capture://stats`, `capture://packets-added` (nur neue Gesamtanzahl + letzte Pakete, kein Voll-Dump),
     `capture://state`.
   - `EventLog`: `capture_started`, `capture_stopped`, `capture_failed`.

## Sicherheit und Berechtigungen

- **Sauberes Stoppen:** TShark/dumpcap schreibt PCAPNG gepuffert; beim Stoppen zuerst regulär beenden, damit die Datei
  nicht abgeschnitten bleibt.
- **Speicher- und Festplattenlimits:** Begrenzte Ring-/Fensterpuffer in Rust, Warnung bei großem Capture (konfigurierbare
  Maximalgröße oder Paketanzahl optional im Dialog), temporäre Dateien beim Abbruch aufräumen.
- **Keine Fremddaten im DOM:** Paket-Infos (`Info`-Spalte aus dem Netz!) enthalten beliebige Zeichen und werden strikt
  als Text gerendert.

## Frontend (nach Freigabe)

1. **Store & API (`core/models/capture.models.ts`, `core/api/backend-api.ts`, `features/packet-analyzer/capture.store.ts`):**
   - Signals für Interfaces, aktive Capture-Session, laufenden Zustand, Live-Statistiken, Gesamtanzahl Pakete,
     Sortierung, Spaltenkonfiguration, gewählte/markierte Pakete, Capture-Historie.
2. **Virtuelle Paket-Tabelle (`features/packet-analyzer/packet-table.ts`):**
   - Eigenes GuiExpert `AreaModel` mit Fenster-Cache (lädt Seiten über `capture_packets` nach, hält z. B. max. 2000 Zeilen
     im Frontend-RAM).
   - Alle 10 Spalten aus Abschnitt 4: `No.`, `Time`, `Source`, `Destination`, `Protocol`, `Length`, `Info`, `TCP Flags`,
     `Source Port`, `Destination Port`.
   - Sortierung, Spaltenkonfiguration (ein-/ausblenden, Breite merken), farbliche Protokollkennzeichnung (über Tokens +
     Protokoll-Text), Markierungen (Stern/Flagge) und Paketkommentare (Inline-Dialog/Popover), Kontextmenü (Markieren,
     Kommentieren, Exportieren, vorbereiteter Platz für „Follow TCP Stream“ aus `007`).
   - Optionales Auto-Scroll bei Live Capture mit Pause, sobald der Nutzer hochscrollt.
3. **Seite `features/packet-analyzer/packet-analyzer.page.ts`:**
   - **Fehlt TShark / fehlen Rechte:** Klare Diagnosekarte mit Plattform-Anleitung (z. B. ChmodBPF / `wireshark`-Gruppe /
     Npcap) und trotzdem nutzbarer **Offline-Analyse** (PCAP/PCAPNG öffnen funktioniert ohne Capture-Rechte!).
   - **Toolbar:** Interface-Auswahl, Capture-Filter-Eingabe, Start/Stop-Button, PCAP öffnen, Speichern unter, Export,
     Live-Statistikleiste (Pakete, Pakete/s, Bandbreite, Dauer, Verworfen).
   - **Capture-Historie:** Frühere Mitschnitte wieder öffnen oder löschen.
   - **Aktivierung:** `app.routes.ts`, `nav-items.ts` (`ready: true`).

## Fallen

- **Offline-Modus ohne Capture-Rechte:** Ein Nutzer ohne `/dev/bpf`-Rechte kann zwar kein Live-Capture starten, aber
  jederzeit eine `.pcapng`-Datei offline öffnen und analysieren. Beides streng trennen!
- **macOS / Windows Signal-Handling:** `start_kill()` schickt `SIGKILL` / `TerminateProcess` – damit könnte TShark den
  letzten PCAPNG-Puffer verlieren. In `ProcessManager` optionales sanftes Stoppen (`SIGINT`/`SIGTERM` mit Fallback-Kill
  nach 3 s) ergänzen und testen.
- **Tab-Wechsel während Live Capture:** Capture läuft im Hintergrund weiter (sichtbar in Statusleiste & Prozess-Panel),
  UI-Updates pausieren wenn die Ansicht nicht gemountet ist.

## Tests

- **Rust, rein:** `tshark -D`-Parser (macOS/Linux/Windows-Ausgaben inkl. Leerzeichen/Klammern), Felder-Zeilenparser
  (IPv4, IPv6, ARP, fehlende Ports, UTF-8/Steuerzeichen in `Info`), PCAP/PCAPNG-Magie-Bytes-Prüfung, Paging & Sortierung
  auf 50.000 synthetischen Einträgen.
- **Rust, Integration:** Fake-`tshark`-Skript simuliert Interface-Liste, Live-Capture + sanftes Stoppen, Offline-Laden,
  Annotationen in SQLite speichern und nach Neustart wiederfinden.
- **Vitest:** `packet-table-logic.spec.ts` (Fenster-Cache, Protokoll-Farbzuordnung, Spaltenkonfiguration),
  `capture.store.spec.ts` mit `FakeBackendApi`.

## Nicht in diesem Prompt

Tiefendekodierung einzelner Pakete (Protokollbaum, Hex & ASCII View) und Display-Filter-Autovervollständigung (Prompt
`006`); TCP-Stream-Rekonstruktion und Statistik-Diagramme (Prompt `007`).

## Fertig, wenn

- [ ] Design & Spike (`005-packet-analyzer-capture-pcap.design.md`) freigegeben 🛑
- [ ] Live Capture + Offline PCAP/PCAPNG funktionieren; PCAP-Dateien liegen im Dateisystem, nur Metadaten in SQLite
- [ ] 200.000 Pakete scrollen flüssig ohne UI-Freeze (Messwerte im Bericht)
- [ ] Alle 10 Spalten, Sortierung, Spaltenkonfiguration, Protokollfarben (`pnpm contrast` grün), Markierungen, Kommentare
      und Export funktionieren
- [ ] Berechtigungsdiagnose je OS getestet bzw. Plattformgrenzen im Bericht dokumentiert
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt

Kein Commit ohne Rückfrage.
