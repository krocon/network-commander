# Roadmap

## Umgesetzt (Phasen 1–7 des Auftrags)

| Phase | Inhalt | Prompts |
|---|---|---|
| 1 | Grundgerüst: Layout, Farbschemata, SQLite, Prozessverwaltung, Tool Detection, Suche, Tastenkürzel | – |
| 2 | Network Scanner: Scans, Profile, NSE, Traceroute, Scan-Vergleich | 001, 002 |
| 3 | Speed Test: iPerf3-Client/-Server, Live-Diagramm, Automatisierung, Vergleiche | 003, 004 |
| 4 | Packet Analyzer: Live-Mitschnitt, PCAP öffnen, virtuelle Tabelle, Display-Filter, Details, TCP-Analyse, Statistiken | 005, 006, 007 |
| 5 | Network Monitoring: Zabbix-Server, Hosts, Kennzahlen, Dashboard, Diagramme, Probleme/Alerts | 008, 009 |
| 6 | Network Topology: Korrelation Nmap + Zabbix, belegte Verbindungen, Graph | 010 |
| 7 | Dashboard, Projekte, globale Suche; Reports & History mit Export; Audit, Messungen, CI, Doku | 011, 012, 013 |

Die Design-Dokumente der Halte-Punkte liegen in `prompts/done/*.design.md` und sind zur nachträglichen Freigabe offen
(der Auftrag wurde ohne Unterbrechung abgearbeitet).

## Bewusste Abgrenzungen

- Nichts wird heruntergeladen oder installiert; Rechte werden nie erhöht.
- Wireshark (GUI) wird nie gestartet; nur TShark.
- Zabbix wird gelesen und Probleme bestätigt; keine Konfiguration von Zabbix aus der App.
- Topologie-Kanten nur mit Beleg; keine geratene Verkabelung, kein eigener SNMP/LLDP-Crawler.
- Kein E-Mail-Versand, kein Cloud-Sync, kein Signieren/Notarisieren von Installern.

## Offen

- **E2E-Tests gegen die echte Tauri-App** (WebDriver über `tauri-driver`, nur Linux/Windows; unter macOS gibt es
  keinen WebDriver für WKWebView). Plan in `prompts/done/013-e2e-performance-polish-plattform.design.md`.
- LLDP/CDP-Nachbarn aus Zabbix-Items als weitere Kantenquelle (braucht echte Templates zum Prüfen).
- Handprüfungen: echte TShark-Rechte (ChmodBPF/Gruppe/Npcap), echter Zabbix-Server, native Dialoge, Fensterrahmen,
  Start aus dem Finder (kurzer `PATH`), Schlüsselbund unter Windows/Linux.

## Ideen

- Geplante Reports (z. B. monatlich) über die vorhandene Automation.
- Topologie-Bild als Diagramm im PDF-Report.
- Export der Paket-Ansicht mit Display-Filter direkt als gefilterte PCAPNG (`tshark -r … -Y … -w …`).
- Alarmregeln auf eigenen Messwerten (Speed-Test-Schwellen) neben Zabbix.
