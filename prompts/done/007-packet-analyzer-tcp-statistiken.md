# Prompt 007: Packet Analyzer – TCP-Analyse, Follow TCP Stream & interaktive Statistiken

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/007-packet-analyzer-tcp-statistiken.md` aus.“
> Phase 4c aus `prompts/000-network-commander-prompt.md` (Abschnitt 4, 16, 20).
> Voraussetzung: `003-speed-test-iperf3.md` (`shared/chart/`), `005-packet-analyzer-capture-pcap.md` und
> `006-packet-analyzer-details-filter.md` sind umgesetzt (in `prompts/done/`).
> Nach Abschluss: Prompt nach `prompts/done/` verschieben.

## Ziel

Der Packet Analyzer wird zur vollständigen Analyse-Workbench ausgebaut: **TCP-Stream-Rekonstruktion** („Follow TCP
Stream“), tiefgehende **TCP-Analyse** (Handshake/Teardown, Retransmissions, Duplicate ACKs, Lost Segments, RTT, Window
Analysis, Conversation Statistics) sowie alle acht **Statistiken und interaktiven Visualisierungen** (Protocol Hierarchy,
Endpoints, Conversations, I/O Graphs mit Zeitbereichsauswahl, Packet Length Distribution, TCP Stream Graphs, Expert
Information, Traffic Statistics).

## Entscheidungen

| Thema | Entscheidung | Warum |
|---|---|---|
| Statistik-Quelle | TShark-Taps (`-q -z io,phs`, `-z endpoints,…`, `-z conv,…`, `-z io,stat,…`, `-z plen,tree`, `-z expert`, `-z follow,tcp,…`) und gezielte `-T fields`-Abfragen für TCP-Analyse in Rust ausführen und parsen | Nutzt Wiresharks geprüfte Dissector-Statistiken ohne Neuimplementierung; konsistente Zahlen wie in Wireshark. |
| Interaktive Zeitauswahl | ECharts `dataZoom` / `brush` in `shared/chart/` erzeugt einen Zeitbereich `[fromSec, toSec]`, der direkt als Display-Filter (`frame.time_relative >= … && frame.time_relative <= …`) auf die Paket-Tabelle angewendet werden kann | Abschnitt 4: „Diagramme müssen interaktiv sein und Zeitbereiche auswählen können.“ |
| Stream-Darstellung | Follow TCP Stream als strukturierte Chunks (`client` vs. `server` mit Byte-Länge) mit Ansichten ASCII, Hex-Dump und Raw über `app-text-viewer` / segmentierte Textansicht | Saubere Richtungstrennung, Kopieren & Export, auch für große Streams begrenzt (z. B. 4 MiB mit Hinweis + Datei-Export). |

## Backend

1. **TCP-Analyse & Stream-Rekonstruktion (`services/tshark_tcp.rs`, frei von Tauri):**
   - `capture_tcp_streams(capture_id) -> Vec<TcpConversationStats>`: Liste aller TCP-Streams (`streamId`, `src`, `dst`,
     `packets`, `bytes`, `durationSecs`, `handshakeOk`, `handshakeMs`, `teardownKind` FIN/RST/offen, `retransmissions`,
     `dupAcks`, `lostSegments`, `avgRttMs`, `minRttMs`, `maxRttMs`, `minWindow`, `maxWindow`, `zeroWindowCount`).
   - `capture_follow_tcp_stream(capture_id, stream_id, mode: Ascii | Hex | Raw) -> TcpStreamContent`: nutzt
     `tshark -q -r <pcapng> -z follow,tcp,<mode>,<stream_id>`, gibt getrennte Client-/Server-Abschnitte, Gesamtlänge
     und `truncated`-Flag zurück.
   - `capture_tcp_graph(capture_id, stream_id) -> TcpStreamGraphData`: Zeitreihen für RTT (`tcp.analysis.ack_rtt`),
     Throughput (Bytes/Intervall), TCP Window (`tcp.window_size`), Time-Sequence (`tcp.seq_raw` + Retransmission-/
     DupACK-/Lost-Segment-Markierungen).
2. **Statistiken (`services/tshark_stats.rs`, frei von Tauri):**
   - `capture_protocol_hierarchy(capture_id, display_filter)` (`-z io,phs`) → Baumstruktur mit Protokoll, Frames, Bytes,
     Anteil %.
   - `capture_endpoints(capture_id, layer: Ethernet | Ipv4 | Ipv6 | Tcp | Udp, display_filter)` (`-z endpoints,…`)
   - `capture_conversations(capture_id, layer: Ethernet | Ipv4 | Ipv6 | Tcp | Udp, display_filter)` (`-z conv,…`)
   - `capture_io_graph(capture_id, interval_secs, display_filter)` (`-z io,stat,<interval>`) → Zeitreihe Pakete/s &
     Bytes/s, optional geteilt nach Protokoll oder Zusatzfilter.
   - `capture_packet_lengths(capture_id, display_filter)` (`-z plen,tree`) → Buckets (`0-19`, `20-39`, …, `5120+`),
     Anzahl, Durchschnitt, Anteil.
   - `capture_expert_info(capture_id, display_filter)` (`-z expert`) → Einträge nach Schweregrad (`Error`, `Warning`,
     `Note`, `Chat`), Gruppe, Protokoll, Häufigkeit, Beispiel-Frame-Nummer zum Hinspringen.
   - `capture_traffic_summary(capture_id, display_filter)` → Gesamtstatistik (Pakete, Bytes, Dauer, Ø Pakete/s, Ø Bit/s,
     Ø Paketgröße, Top-Protokolle, Top-Talker).
3. **Commands (`commands/capture.rs`):**
   - Alle oben genannten Endpunkte laufen asynchron über `ProcessManager` / `spawn_blocking`, sind abbrechbar beim
     Wechsel des Captures und cachen ihr Ergebnis pro `(capture_id, display_filter)` im Speicher der Capture-Session.

## Frontend

1. **Follow TCP Stream Dialog / Drawer (`features/packet-analyzer/tcp-stream-dialog.ts`):**
   - Erreichbar über Kontextmenü in der Paket-Tabelle („Follow TCP Stream“) und aus der TCP-Analyse-Tabelle.
   - Richtungsumschalter (Alle / Client → Server / Server → Client), Modus (ASCII / Hex / Raw), Suche im Stream,
     „Als Filter anwenden“ (`tcp.stream == N`), Export als Datei.
2. **TCP-Analyse-Ansicht (`features/packet-analyzer/tcp-analysis.ts`):**
   - Tabelle aller TCP-Verbindungen (`app-data-table`) mit Handshake-/Teardown-Status, Retransmissions, Duplicate ACKs,
     Lost Segments, RTT und Window-Warnungen (Zero Window).
   - Beim Klick auf eine Verbindung: interaktive **TCP Stream Graphs** (`app-chart`): Time-Sequence, RTT über Zeit,
     Throughput, TCP Window Analysis; Klick auf Problem-Marker springt zum Paket in der Paket-Tabelle.
3. **Statistik-Ansicht (`features/packet-analyzer/capture-stats.ts` + `capture-stats-logic.ts`):**
   - Unter-Tabs innerhalb des Packet Analyzers (die Paket-Tabelle bleibt erreichbar, Filter wirken konsistent):
     - **Traffic Statistics** (Übersichts-KPIs)
     - **Protocol Hierarchy** (Baumtabelle mit Anteil-Balken + „Als Filter übernehmen“)
     - **Endpoints** & **Conversations** (Layer-Umschalter Ethernet/IPv4/IPv6/TCP/UDP, sortierbare `app-data-table`,
       Kontextmenü „Nach Endpoint/Conversation filtern“)
     - **I/O Graphs** (`app-chart` mit interaktiver Zeitbereichsauswahl → Button „Zeitbereich als Display-Filter
       anwenden“)
     - **Packet Length Distribution** (Balkendiagramm + Tabelle)
     - **Expert Information** (Filter nach Schweregrad, Klick springt zum Frame in der Paket-Tabelle)

## Fallen

- **TShark-Tap-Textformate ändern sich minimal zwischen TShark 3.x und 4.x:** Parser mit realen Fixtures aus TShark 4.x
  (und robust gegen Spaltenbreiten/Whitespace) schreiben; unbekannte Zeilen nicht zum Absturz bringen.
- **Lokalisiertes TShark:** Beim Starten von TShark `LC_ALL=C` (über `Command::env`, nicht über Shell!) setzen, damit
  Dezimaltrennzeichen (`.` vs. `,`) und Spaltenköpfe auf deutschsprachigen Systemen zuverlässig geparst werden.
- **Große Captures:** Statistiken erst beim Öffnen des jeweiligen Tabs berechnen (lazy), mit Ladezustand und Abbruch
  beim Wechseln des Captures.

## Tests

- **Rust, rein:** Parser-Tests für alle TShark-Taps (`io,phs`, `endpoints`, `conv`, `io,stat`, `plen,tree`, `expert`,
  `follow,tcp` in ASCII & Hex) und TCP-Analyse-Aggregation (Handshake/RST, Retransmissions, Dup ACKs, Lost Segments,
  Zero Window, RTT-Statistik).
- **Rust, Integration:** Fake-`tshark` liefert Tap-Ausgaben, Cache hit/miss bei geändertem Display-Filter,
  `LC_ALL=C`-Umgebung verifiziert.
- **Vitest:** `capture-stats-logic.spec.ts` (Zeitbereich → Display-Filter-Expression, Protokollbaum-Summen,
  Chart-Aufbereitung), `tcp-analysis-logic.spec.ts`.

## Nicht in diesem Prompt

TLS-Entschlüsselung mit Keylog-Dateien, VoIP-Audio-Wiedergabe von RTP-Streams, Export der Statistiken als PDF (kommt
in Prompt `012`).

## Fertig, wenn

- [ ] Follow TCP Stream + alle TCP-Analyse-Kennzahlen und TCP Stream Graphs funktionieren
- [ ] Alle 8 Statistik- und Visualisierungsansichten aus Abschnitt 4 zeigen echte TShark-Daten
- [ ] Interaktive Zeitbereichsauswahl im I/O Graph filtert die Paket-Tabelle präzise
- [ ] Klick auf Expert-Info oder TCP-Ereignis springt zum betroffenen Paket
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt

Kein Commit ohne Rückfrage.
