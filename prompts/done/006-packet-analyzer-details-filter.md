# Prompt 006: Packet Analyzer – Paketdetails (Protokollbaum, Hex/ASCII) & Display Filters

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/006-packet-analyzer-details-filter.md` aus.“
> Phase 4b aus `prompts/000-network-commander-prompt.md` (Abschnitt 4).
> Voraussetzung: `005-packet-analyzer-capture-pcap.md` ist umgesetzt (in `prompts/done/`).
> Nach Abschluss: Prompt nach `prompts/done/` verschieben.

## Ziel

Ein Klick auf ein Paket in der Paket-Tabelle öffnet die vollständige Wireshark-/TShark-Protokolldekodierung als
interaktiven Protokollbaum mit synchronisierter **Hexadecimal-** und **ASCII-Ansicht** – für alle in Abschnitt 4
genannten Protokolle. Gleichzeitig erhält die Paket-Tabelle eine vollwertige **TShark-Display-Filter-Leiste** mit
Live-Syntaxprüfung, Filtervorschlägen, Historie und Autovervollständigung.

## Entscheidungen

| Thema | Entscheidung | Warum |
|---|---|---|
| Paket-Dekodierung | On-demand pro gewähltem Paket via `tshark -r <pcapng> -Y "frame.number == N" -T pdml` (oder `-T ek`/`-T json` + `-x` für Rohbytes) in Rust geparst | Kein eigener Protokollparser nötig (Abschnitt 20); liefert Byte-Offsets (`pos`, `size`) je Feld für die Hex-/ASCII-Synchronisation und deckt automatisch Ethernet, IPv4/IPv6, TCP/UDP, HTTP/HTTPS/2/3, DNS, DHCP, ARP, ICMP/v6, TLS/SSL, WebSocket, SIP/RTP, Multicast, VLAN, 802.11 und Bluetooth ab. |
| Display Filter | Server-seitige Anwendung über TShark (`-Y <filter>`) auf die PCAPNG-Datei + Live-Syntaxvalidierung über `dftest` (oder `tshark -Y <filter> -r <leer>`) | 100 % kompatibel mit der vollständigen TShark-Display-Filter-Syntax (Abschnitt 4). |
| Autovervollständigung | Feld-Katalog aus `tshark -G fields` einmalig je TShark-Version im Cache-Ordner / Speicher indiziert + kuratierte Standard-Beispiele | Bietet echte, zur installierten TShark-Version passende Feldnamen (`ip.addr`, `tcp.analysis.retransmission`, `dns.qry.name`, …) ohne feste Monster-Liste im Bundle. |

## Backend

1. **Paket-Dekodierung (`services/tshark_detail.rs`, frei von Tauri):**
   - `packet_detail(capture_id, frame_number) -> PacketDetail`:
     - Liest genau ein Paket über TShark (`-Y "frame.number == <u64>"`, `frame_number` typisiert als `u64`, keine
       String-Interpolation aus Nutzereingaben).
     - Liefert:
       - `layers: Vec<ProtocolNode>` (rekursiver Baum: `name`, `showname`, `value`, `pos: usize`, `size: usize`,
         `children: Vec<ProtocolNode>`)
       - `rawBytes: Vec<u8>` (bzw. Base64/Hex-Block, begrenzt auf z. B. 1 MiB für Jumbo/Reassembled Frames mit Hinweis)
       - `annotation: Option<PacketAnnotation>` (Markierung & Kommentar)
   - Dekodierte Pakete in kleinem LRU-Cache (z. B. 32 Pakete) in Rust zwischenspeichern, damit Hin- und Herklicken
     sofort reagiert.
2. **Display-Filter-Validierung & -Ausführung (`services/tshark_filter.rs`):**
   - `capture_validate_filter(expression) -> FilterValidation { valid: bool, error: Option<String> }` (über `dftest` im
     selben Ordner wie TShark oder Fallback via `tshark`, mit Zeitlimit 2 s, abgebrochen bei neuer Eingabe).
   - `capture_filter_fields(prefix, limit) -> Vec<FilterFieldSuggestion>` (`name`, `label`, `fieldType`): lädt den
     Feld-Katalog einmalig asynchron aus `tshark -G fields` (nur bei Bedarf beim ersten Öffnen des Moduls) und filtert
     schnell im Speicher.
   - Anwenden eines Display-Filters baut im Hintergrund einen gefilterten Frame-Index für die aktive Capture-Session
     (abbrechbar bei neuem Filter, Fortschritt gemeldet), sodass `capture_packets` sofort gefilterte Seiten liefert.
3. **Commands (`commands/capture.rs`):**
   - `capture_packet_detail(capture_id, frame_number) -> PacketDetail`
   - `capture_validate_filter(expression) -> FilterValidation`
   - `capture_filter_fields(prefix, limit) -> Vec<FilterFieldSuggestion>`
   - `capture_apply_filter(capture_id, expression) -> FilterResult { matchedCount, totalCount }`

## Frontend

1. **Display-Filter-Leiste (`features/packet-analyzer/display-filter-bar.ts` + `display-filter-logic.ts`):**
   - Eingabefeld mit Live-Validierungsanzeige (gültig / ungültig mit konkreter TShark-Fehlermeldung – Farbe **plus** Icon
     & Text, `aria-invalid`, `aria-describedby`).
   - Autovervollständigung für Feldnamen (abgefragt über `capture_filter_fields`), Operatoren (`==`, `!=`, `contains`,
     `matches`, `&&`, `||`, `!`) und Filtervorschläge inkl. der Beispiele aus Abschnitt 4 (`tcp`, `udp`, `dns`, `http`,
     `ip.addr == ...`, `tcp.port == 443`, `dns.qry.name contains "..."`, `tcp.analysis.retransmission`).
   - Gespeicherte Filter-Historie (letzte 20 Filter) und Schnell-Chips für häufige Protokolle; „Als Filter anwenden“ aus
     dem Kontextmenü der Tabelle und des Protokollbaums (`field == value`).
2. **Paketdetails (`features/packet-analyzer/packet-detail.ts` + `hex-view.ts` + `hex-view-logic.ts`):**
   - Zweigeteilter Detailbereich (per `app-splitter` unter oder rechts neben der Paket-Tabelle, per Tastatur bedienbar):
     - **Protokollbaum:** Auf-/zuklappbare Layer & Felder (`role="tree"`, Pfeiltasten, `Enter`/`Space`), Kontextmenü
       „Als Display-Filter übernehmen“ (`==`, `!=`, `&&`), „Wert kopieren“.
     - **Hexadecimal & ASCII View:** Klassische 16-Byte-Zeilen (`Offset | 00 01 … 0f | ASCII`), Monospace.
   - **Bidirektionale Synchronisation:**
     - Klick/Fokus auf einen Knoten im Protokollbaum markiert den exakten Bytebereich `[pos, pos + size)` in Hex **und**
       ASCII und scrollt ihn ins Sichtfeld.
     - Klick auf ein Byte in Hex oder ASCII markiert das tiefste zugehörige Feld im Protokollbaum und klappt dessen Pfad
       auf.
   - Alle Fremddaten (Feldwerte, ASCII-Darstellung nicht druckbarer Bytes als `.`) strikt als Text, nie `innerHTML`.

## Fallen

- **PDML vs. große Pakete:** Reassembled HTTP/TLS-Frames können groß sein; XML-Parser (`quick-xml` aus `001`) mit
  Größen- und Tiefenlimit nutzen, damit ein bösartiges/defektes Paket keinen Stack-Overflow oder OOM verursacht.
- **Race Conditions beim schnellen Durchklicken (Pfeil runter in der Tabelle):** Veraltete `capture_packet_detail`-Antworten
  verwerfen (Sequenznummer im Store) und Eingaben für `capture_validate_filter` debouncen (200 ms).
- **Filter auf Live-Capture:** Während ein Live-Capture noch läuft, klar dokumentieren/anzeigen, ob der Display-Filter
  auf den aktuellen Stand angewendet wird und wie neue Pakete nachgezogen werden.

## Tests

- **Rust, rein:** PDML-Parser mit echten TShark-PDML-Fixtures (Ethernet + IPv4 + TCP + HTTP, DNS, TLS, IPv6 + ICMPv6,
  VLAN/802.11, verschachtelte Felder, fehlerhaftes/abgeschnittenes XML); `tshark -G fields`-Parser; Filter-Validierung.
- **Rust, Integration:** Fake-`tshark` liefert PDML + Feldliste, LRU-Cache greift bei zweitem Abruf, Display-Filter
  reduziert `capture_packets`.
- **Vitest:** `hex-view-logic.spec.ts` (16-Byte-Zeilen, nicht-druckbare Zeichen als `.`, Byte-Range-Highlighting,
  tiefstes Feld zu Byte-Offset finden), `display-filter-logic.spec.ts` (Token am Cursor erkennen, Vorschlags-Ersetzung,
  Historie).

## Nicht in diesem Prompt

Follow TCP Stream, TCP-Analyse-Metriken und Statistik-Diagramme (Prompt `007`).

## Fertig, wenn

- [ ] Protokollbaum zeigt alle von TShark dekodierten Layer inkl. Byte-Offsets
- [ ] Hex- und ASCII-Ansicht sind bidirektional mit dem Protokollbaum synchronisiert
- [ ] Vollständige TShark-Display-Filter-Syntax funktioniert inkl. Live-Validierung, Vorschlägen und Autovervollständigung
- [ ] Schnelles Blättern durch Pakete erzeugt keine veralteten Ansichten und keine UI-Hänger
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt

Kein Commit ohne Rückfrage.
