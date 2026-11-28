# 005 Packet Analyzer – Design und Spike

- **Status:** umgesetzt (005–007). Der Prompt verlangte nach dem Spike einen Halt 🛑; der Auftrag lautete, die Prompts
  selbständig nacheinander auszuführen. Das Design ist hier festgehalten und zur nachträglichen Freigabe offen.
- **Datum:** 2026-11-28
- **Wichtig:** Auf dem Entwicklungsrechner ist **kein TShark/Wireshark installiert**. Alle TShark-Ausgaben in den Tests
  sind Fixtures im Format von TShark 4.x (`src-tauri/tests/fixtures/tshark/`), Live-Mitschnitt und Analyse laufen in
  den Integrationstests gegen ein Fake-`tshark`-Skript. Ein Lauf gegen echtes TShark steht aus (Handprüfung unten).

## Datenfluss

| Fall | Ablauf |
|---|---|
| Live | Ein Prozess: `tshark -i <iface> -w <app-data>/captures/capture-<ms>.pcapng -P -l -n [-f bpf] [-c N] [-a duration:S] [-a filesize:KB] -T fields -E separator=/t -E quote=n -E occurrence=f -e …`. TShark schreibt die Datei **und** druckt je Paket eine Feldzeile; Rust liest die Zeilen (`spawn_observed`, `observe_only`: nicht ins Prozess-Panel) in die Sitzung. |
| Stopp | `ProcessManager::stop_gracefully`: SIGINT (über `nix`, ohne `unsafe`), nach 3 s Kill. So schließt TShark den letzten PCAPNG-Block ab. Unter Windows sofortiger Stopp (TShark kennt dort kein SIGINT) – Datei kann am Ende unvollständig sein. |
| Datei | `capture_open_file` (nativer Dialog in Rust), Magie-Bytes (PCAP beide Byte-Reihenfolgen, µs/ns, PCAPNG) und Größe ≤ 4 GB geprüft; die Datei bleibt, wo sie ist. Beim ersten Blick in die Tabelle `tshark -r <datei> -T fields …` im Hintergrund in die Sitzung lesen. |
| Tabelle | Rust hält je Sitzung eine Zeile je Paket (`PacketRow`, höchstens 2 000 000; die Datei hat alle). Sortierung und Display-Filter sind Indexlisten (`Vec<u32>`), zwischengespeichert je (Sortierung, Richtung, Filter). `capture_packets(offset, limit≤2000)` liefert nur das Fenster. |
| Frontend | Eigenes GuiExpert-`AreaModel` (`PacketAreaModel`): `getRowCount` = Zeilen der Ansicht, `getValueAt` liest aus `PacketWindow` (Blöcke à 500, höchstens 4 = 2000 Zeilen, LRU) und fordert fehlende Blöcke an; `doSort` sortiert im Backend. |
| Spaltennamen | `_ws.col.protocol`/`_ws.col.info` (TShark ≥ 4.2) oder `_ws.col.Protocol`/`_ws.col.Info` – gewählt aus dem Feldkatalog `tshark -G fields`; fehlen beide, kommen Protokoll aus `frame.protocols` und Info aus den Ports. So bricht TShark nie an einem unbekannten `-e`-Feld ab. |
| Locale | Jeder TShark-Lauf mit `LC_ALL=C` (`ProcessSpec.env`, kein Shell). |

## Messwerte (Rust, `--release`, Apple Silicon)

| Schritt | 200 000 Pakete |
|---|---|
| Zeilen in die Sitzung | 46 ms |
| Sortieren nach Länge / Quelle | 27 ms |
| Sortieren nach Nummer (schon sortiert) | 0,2 ms |
| Seite à 500 Zeilen aus der Mitte | < 0,3 ms, 120 kB JSON |

Speicher: ~200 B je Zeile in Rust (≈ 40 MB für 200 000), im Frontend höchstens 2000 Zeilen. Das flüssige Scrollen im
WebView selbst ist ohne TShark nicht gemessen (GuiExpert rendert nur sichtbare Zeilen; die Blöcke kommen in < 1 ms aus
Rust). → Handprüfung.

## Berechtigungen (Vorab-Diagnose, nichts wird geändert)

| OS | Prüfung | Hinweis |
|---|---|---|
| macOS | `/dev/bpf0…7` zum Lesen öffnen | „Install ChmodBPF.pkg“ aus dem Wireshark-Installer, Gruppe `access_bpf` |
| Linux | root? sonst Mitglied der Gruppe `wireshark` (`/etc/group` + `getgroups`) | `dpkg-reconfigure wireshark-common`, `usermod -aG wireshark` |
| Windows | `%SystemRoot%\System32\Npcap` vorhanden | Npcap installieren |

Meldet TShark beim Start „permission“, übersetzt `capture_error_hint` das. Offline-Analyse geht immer.

## Sicherheit

- `-i` nur mit einem Namen aus der letzten `-D`-Liste (Whitelist); Capture- und Display-Filter sind je **ein**
  Argument, höchstens 2048 Zeichen, ohne Steuerzeichen, nicht mit `-` beginnend; Frame-Nummern sind `u32`.
- Fremdtext (Info, Adressen, PDML-Werte, Stream-Inhalt): Steuerzeichen werden ersetzt, Längen gekappt, Darstellung nur
  als Text. CSV-Export ohne Formeln (`'` vor `= + - @`).
- PDML mit Tiefe ≤ 64 und ≤ 20 000 Knoten; Frame-Bytes ≤ 1 MiB; Follow-Stream ≤ 4 MiB; Löschen entfernt nur Dateien im
  Capture-Ordner der App.

## Fortschritt

- [x] Design und Messung
- [x] Backend und Frontend 005 (Live, Datei, Tabelle, Markierungen, Kommentare, Export, Diagnose)
- [x] 006 Protokollbaum, Hex/ASCII, Display-Filter mit `dftest`, Feldkatalog, Historie
- [x] 007 TCP-Analyse, Follow TCP Stream, Statistiken (Traffic, Hierarchy, Endpoints, Conversations, I/O, Längen, Expert)
- [ ] Handprüfung mit echtem TShark (macOS/Linux/Windows): Live-Mitschnitt, Stopp, Scrollen mit 200 000 Paketen,
      Formate der Taps
