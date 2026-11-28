# Network Commander

Desktop-App für Netzwerkanalyse: **TShark/Wireshark**, **Nmap**, **Zabbix** und **iPerf3** in einer Oberfläche.
Tauri 2 + Angular 22 + Rust, läuft lokal, ohne Cloud.

## Funktionen

Alle neun Module sind umgesetzt (Phasen 1–7 des Auftrags):

- Layout mit Sidebar, Toolbar, rechtem Panel, Prozess-Panel und Statusleiste; 17 Farbschemata (dark/light und mehr)
- Tool Detection für TShark, Wireshark, Nmap und iPerf3 (Version, Pfad, eigener Pfad) und Tool-Installer über den
  System-Paketmanager (nur nach Bestätigung); zentrale Prozessverwaltung
- SQLite für Einstellungen, Ergebnisse und Ereignisse; globale Suche, Benachrichtigungen, Tastenkürzel
- **Network Scanner** (Nmap): Host Discovery, TCP Connect/SYN, UDP, ACK/FIN/NULL/Xmas, Service- und OS-Erkennung,
  Timing T0–T5, Parallelisierung, Host-Timeout, Ausschlüsse; Live-Fortschritt; Ergebnis-Tabelle mit Filter
  (Status, Dienstkategorie, Freitext), Spaltenwahl, Mehrfachauswahl, Kontextmenü und CSV/JSON-Export;
  Detailpanel je Host (Ports, TLS, OS-Matches, Skripte, Roh-XML); Scan-Historie in SQLite.
  Ziele müssen als autorisiert bestätigt werden, störende Optionen ein zweites Mal. Rechte werden nie erhöht.
- **Scan-Profile** (Quick, Full TCP, UDP, Service Discovery, OS Detection, Network Discovery, Security Audit) und
  eigene Profile: speichern, duplizieren, ändern, löschen, als JSON exportieren/importieren, Zenmap-Profile importieren.
- **NSE-Skripte** des installierten Nmap: Suche, Kategorien, Schnellgruppen (DNS, HTTP, SMB, SNMP,
  Fehlkonfigurationen, Schwachstellen), Quelltext-Ansicht, Skript-Argumente; Traceroute mit Hop-Liste.
- **Scan-Vergleich** A gegen B (neue, verschwundene, geänderte Geräte, Ports, Dienste, Betriebssysteme, IP-Wechsel);
  Änderungen gegenüber dem letzten Scan derselben Ziele erscheinen als Benachrichtigung.

- **Speed Test** (iPerf3): TCP/UDP-Client, Reverse, Bidirektional, lokaler Server (standardmäßig nur 127.0.0.1);
  Dauer, Intervall, parallele Streams, Zielbandbreite, MSS, Fenster, DSCP, IPv4/IPv6; Live-Diagramm mit Jitter bzw.
  Retransmissions; Historie mit CSV/JSON-Export; Testprofile; Zeitpläne und Testreihen (solange die App läuft);
  Test A gegen B, Standortvergleich, Entwicklung über die Zeit. Beim ersten Server-Start auf einer
  Netzwerkadresse fragt die Firewall von macOS/Windows nach einer Freigabe.

- **Packet Analyzer** (TShark): Live-Mitschnitt in PCAPNG mit Capture-Filter und Limits, PCAP/PCAPNG öffnen (auch ohne
  Capture-Rechte), virtuelle Paket-Tabelle für Hunderttausende Pakete mit Protokollfarben, Sortierung, Spaltenwahl,
  Markierungen und Kommentaren; Display-Filter mit Live-Prüfung, Feld-Vervollständigung und Historie; Protokollbaum mit
  synchroner Hex/ASCII-Ansicht; Follow TCP Stream; TCP-Analyse (Handshake, Retransmissions, Dup ACKs, RTT, Window) mit
  Diagrammen; Statistiken (Traffic, Protocol Hierarchy, Endpoints, Conversations, I/O Graph mit Zeitbereich als
  Filter, Paketlängen, Expert Info); Export als PCAPNG, CSV, JSON. Rechte-Diagnose je Betriebssystem
  (ChmodBPF / Gruppe wireshark / Npcap) – die App ändert keine Rechte.

- **Network Monitoring** (Zabbix-JSON-RPC-API, ab Zabbix 6.0): Server in Tools & Integrations einrichten (API-Token
  oder Benutzer/Passwort – nur im Schlüsselbund des Betriebssystems), Verbindungstest; Hosts mit Gruppen, Templates,
  Schnittstellen und Verfügbarkeit; je Host zwölf Kennzahlen (CPU, Speicher, Datenträger, Netz, Fehler, Latenz,
  Verlust, Uptime, Temperatur …) mit Quell-Item; Discovery-Regeln und gefundene Geräte; Dashboard mit Problemen nach
  Schweregrad, Verfügbarkeit und Top-Hosts; Verlaufsdiagramme (1 h bis 30 Tage, Trends ab 48 h); Probleme mit
  Bestätigen/Kommentar/Schließen, Problemverlauf und Benachrichtigung bei neuen hohen/katastrophalen Problemen.

- **Network Topology**: Geräte aus Nmap und Zabbix zusammengeführt (MAC, IP, eindeutiger Hostname) als Graph mit
  Gerätetyp-Formen und Statusfarben plus Symbol; Verbindungen **nur mit Beleg** (aufeinanderfolgende Traceroute-Hops,
  Links in Zabbix-Maps, manuell angelegt); Zoom, Pan, Drag & Drop (Positionen bleiben gespeichert), Gruppierung nach
  Segment oder Hostgruppe, Filter, Suche mit Sprung zum Treffer, tastaturbedienbare Geräteliste, Detailpanel mit allen
  Scan- und Monitoring-Daten, Gerätetyp und Name korrigierbar.

- **Dashboard & Projekte**: acht KPI-Karten, sieben Diagramme (Network Traffic, Bandwidth History, Device
  Availability, Protocol Distribution, Open Ports Distribution, Network Health mit offengelegter Berechnung,
  Performance History), Activity Feed mit Filter, Quick Actions und „Zuletzt verwendete Analysen“ – alles aus echten
  Daten des aktiven Projekts, ohne Daten mit Hinweis und Link. Widgets hinzufügen, entfernen, per Drag & Drop oder
  Knöpfen anordnen, Breite umschalten. Projekte trennen Scans, Speed Tests, Mitschnitte und manuelle
  Topologie-Verbindungen; Zabbix-Server lassen sich Projekten zuordnen. Die globale Suche (⌘/Ctrl+K) findet auch
  gespeicherte Geräte, Dienste, Scans, Mitschnitte, Speed Tests und Zabbix-Hosts.

- **Reports & History**: eine Zeitleiste über Scans, Mitschnitte, Speed Tests, Monitoring-Snapshots, Alerts und
  Netzwerkänderungen (Filter, Suche, „Datei nicht mehr vorhanden“ bei gelöschten PCAPs); Scan A gegen B,
  Speed Test A gegen B, Netzwerkentwicklung mit Änderungsprotokoll; Reports als PDF (Deckblatt, Zusammenfassung,
  Kennzahlen, helle Diagramme, Tabellen mit Seitenzahlen), CSV, JSON, XML oder PCAPNG – offline, Ziel nur über den
  Speichern-Dialog, atomar geschrieben.

## Tastenkürzel

| Kürzel | Aktion |
|---|---|
| ⌘/Ctrl+1 … 9 | Module |
| ⌘/Ctrl+K | Suche |
| ⌘/Ctrl+J | Prozesse ein/aus |
| ⌘/Ctrl+B | Seitenleiste |
| ⌘/Ctrl+⇧+N | Benachrichtigungen |
| ⌘/Ctrl+⇧+R | Werkzeuge neu erkennen |
| ⌘/Ctrl+⌥+T | Farbschema |
| ⌘/Ctrl+, | Einstellungen |
| ⌘/Ctrl+⇧+S | Network Scanner: Scan starten |
| ⇧+F10 / Menütaste | Kontextmenü einer Tabelle |

## Werkzeuge einrichten

**Tools & Integrations** zeigt, was fehlt, und installiert es auf Wunsch über den System-Paketmanager: macOS
`brew`, Windows `winget`, Linux `pkexec` + `apt-get`/`dnf`/`pacman`/`zypper`. „Alle fehlenden installieren (n)“ in
der Kopfzeile bzw. „… installieren“ in der Detailkarte öffnen einen Bestätigungsdialog mit Paketmanager, Paketen und
Befehlen; erst „Installieren“ startet. Wo das System Administratorrechte verlangt (UAC, Polkit), fragt es selbst –
die App sieht keine Passwörter. Fortschritt je Werkzeug, Abbrechen und „Ausgabe im Prozess-Panel“ stehen in der Karte
„Installation“; danach aktualisiert sich die Tabelle von selbst. Was nur im Terminal geht (Wireshark-App unter macOS,
Linux ohne `pkexec`, kein Paketmanager), steht unter „Im Terminal installieren“ mit „Befehl kopieren“. Ohne Backend
(`pnpm start`) bleibt es beim üblichen Befehl als Text. Ein eigener Pfad muss absolut, ausführbar und wie das Werkzeug
benannt sein.

| Werkzeug | macOS | Linux | Windows |
|---|---|---|---|
| Nmap | `brew install nmap` | `sudo apt install nmap` | `winget install Insecure.Nmap` oder Installer von nmap.org |
| TShark/Wireshark | `brew install wireshark` (TShark), `brew install --cask wireshark-app` (App) | `sudo apt install tshark` | `winget install WiresharkFoundation.Wireshark` |
| iPerf3 | `brew install iperf3` | `sudo apt install iperf3` | `winget install ar51an.iPerf3` |
| Zabbix | Server ab 6.0, Zugang über API-Token (empfohlen) oder Benutzer/Passwort | | |

**Rechte:** Die App erhöht nie Rechte. Mitschnitte brauchen Lesezugriff auf die Capture-Geräte: macOS
„Install ChmodBPF“ aus dem Wireshark-Paket, Linux Gruppe `wireshark` (`sudo usermod -aG wireshark $USER`, neu
anmelden), Windows Npcap. SYN-, UDP- und OS-Scans brauchen Root bzw. Administrator; ohne Rechte bietet der Scanner
TCP Connect an.

## Sicherheit

- Externe Programme laufen nur mit absolutem Pfad und Argumentliste, nie über eine Shell; jedes Ziel, jeder Port,
  jeder Filter wird einzeln geprüft. Das Frontend kann kein beliebiges Programm starten.
- Scans verlangen die Bestätigung, dass die Ziele autorisiert sind; störende Optionen eine zweite.
- Zabbix-Token und Passwörter liegen nur im Schlüsselbund des Betriebssystems, nie in SQLite, Logs oder Fehlertexten.
- Exporte gehen nur an Ziele aus dem nativen Speichern-Dialog, nie über die Datenbank oder einen Mitschnitt; CSV
  entschärft Formeln, XML entfernt Steuerzeichen. Fremddaten werden nie als HTML eingefügt.

## Entwickeln

Voraussetzungen: Node ≥ 22, pnpm 12, Rust stable. Die Netzwerk-Werkzeuge selbst sind optional; die App zeigt, was fehlt.

```bash
pnpm install
```

```bash
pnpm tauri:dev
```

```bash
pnpm check
```

```bash
pnpm measure
```

```bash
pnpm flaky-hunt --runs 10
```

Mehr in [docs/architecture.md](docs/architecture.md), [docs/roadmap.md](docs/roadmap.md),
[docs/themes.md](docs/themes.md) und [CLAUDE.md](CLAUDE.md). Drittanbieter-Lizenzen: [NOTICE.md](NOTICE.md).

## Lizenz

MIT
