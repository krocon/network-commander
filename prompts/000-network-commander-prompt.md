# Projekt-Prompt: Network Commander – Professional Network Analysis Suite

## 1. Projektziel

Entwickle eine moderne, professionelle Desktop-Anwendung namens **Network Commander** auf Basis von Tauri 2 und Angular 22.

Die Anwendung vereint vier leistungsfähige Open-Source-Netzwerkwerkzeuge in einer zentralen Benutzeroberfläche:

1. **Wireshark / TShark** – Netzwerk-Paket- und Protokollanalyse
2. **Nmap** – Netzwerk-Scanning und Geräteerkennung
3. **Zabbix** – Netzwerk- und Infrastruktur-Monitoring
4. **iPerf3** – Netzwerk-Performance- und Durchsatzmessung

Ziel ist eine integrierte Netzwerk-Toolchain für Administratoren, Netzwerkingenieure, IT-Spezialisten und technisch versierte Anwender.

Die Anwendung soll die Funktionen der vier Werkzeuge nicht neu implementieren, sondern deren vorhandene Kommandozeilenwerkzeuge, APIs und Schnittstellen intelligent integrieren.

Alle Werkzeuge sollen über eine einheitliche Benutzeroberfläche bedienbar sein. Die Anwendung soll lokal ausführbar sein und auch ohne Cloud-Dienste funktionieren. Für Zabbix wird eine Verbindung zu einem vorhandenen Zabbix-Server oder einer lokalen Installation unterstützt.

---

## 2. Technologiestack

### Frontend

- Angular 22
- TypeScript
- Angular Standalone Components
- Angular Signals für sämtliche reaktiven Zustände
- Zoneless Change Detection
- Angular Control Flow (`@if`, `@for`, `@switch`)
- Angular Dependency Injection
- Lazy Loading für sämtliche Feature-Module
- RxJS ausschließlich dort, wo Streams und asynchrone Ereignisse sinnvoll sind
- Keine Verwendung von NgModules
- Keine Verwendung von Zone.js
- SCSS für das Styling

### Desktop Runtime

- Tauri 2
- Rust für native Systemintegration
- Tauri Commands für die Kommunikation zwischen Angular und Rust
- Tauri Events für Echtzeitereignisse
- Native Prozessverwaltung für externe Programme
- Native Dateisystemintegration
- Sichere Verwaltung von Prozessrechten und Berechtigungen

### Architektur

Strikte Trennung zwischen:

- Presentation Layer
- Application Layer
- Domain Layer
- Infrastructure Layer
- Native Rust Layer

Die Frontend-Komponenten dürfen externe Prozesse nicht direkt starten. Sämtliche nativen Operationen laufen über definierte Rust-Services.

---

## 3. Hauptnavigation und Anwendungsstruktur

Die Anwendung besitzt eine moderne linke Sidebar und einen zentralen Arbeitsbereich.

### Hauptnavigation

1. Dashboard
2. Packet Analyzer
3. Network Scanner
4. Network Monitoring
5. Speed Test
6. Network Topology
7. Reports & History
8. Tools & Integrations
9. Settings

### Globale Funktionen

- Globale Suche
- Benachrichtigungscenter
- Laufende Prozesse
- Prozessstatus
- Dark Mode / Light Mode
- Statusanzeige der integrierten Tools
- Schnellzugriff auf zuletzt verwendete Analysen
- Projekt- und Profilverwaltung

---

## 4. Modul: Packet Analyzer – Wireshark

Integration von Wireshark und insbesondere TShark.

### Live Capture

- Verfügbare Netzwerkinterfaces erkennen
- Netzwerkinterface auswählen
- Live-Paketmitschnitt starten und stoppen
- Capture-Filter konfigurieren
- Mitschnitt in PCAP / PCAPNG speichern
- Gespeicherte Mitschnitte öffnen
- Offline-Analyse
- Capture-Statistiken in Echtzeit

### Protokollanalyse

Unterstützung für:

- Ethernet
- IPv4 / IPv6
- TCP / UDP
- HTTP / HTTPS
- HTTP/2 / HTTP/3
- DNS
- DHCP
- ARP
- ICMP / ICMPv6
- TLS / SSL
- WebSocket
- SIP / RTP
- Multicast
- VLAN
- WLAN / IEEE 802.11
- Bluetooth, sofern Capture-Quelle und Plattform dies unterstützen

### Paketübersicht

Erstelle eine professionelle Paket-Tabelle mit folgenden Spalten:

- No.
- Time
- Source
- Destination
- Protocol
- Length
- Info
- TCP Flags
- Source Port
- Destination Port

Funktionen:

- Sortierung
- Filterung
- Spaltenkonfiguration
- Farbliche Protokollkennzeichnung
- Paketdetails
- Hexadecimal View
- ASCII View
- Paketkommentare
- Paketmarkierungen
- Paketexport

### Display Filters

Unterstützung der vollständigen TShark-Display-Filter-Syntax.

Beispiele:

- `tcp`
- `udp`
- `dns`
- `http`
- `ip.addr == 192.168.1.1`
- `tcp.port == 443`
- `dns.qry.name contains "example"`
- `tcp.analysis.retransmission`

Filtervorschläge und Autovervollständigung integrieren.

### TCP-Analyse

- TCP Stream Reconstruction
- Follow TCP Stream
- Verbindungsaufbau und Verbindungsabbau
- Retransmissions
- Duplicate ACKs
- Lost Segments
- Round-Trip-Time
- TCP Window Analysis
- TCP Conversation Statistics

### Statistiken und Visualisierung

- Protocol Hierarchy
- Endpoints
- Conversations
- I/O Graphs
- Packet Length Distribution
- TCP Stream Graphs
- Expert Information
- Traffic Statistics

Diagramme müssen interaktiv sein und Zeitbereiche auswählen können.

---

## 5. Modul: Network Scanner – Nmap

Integration von Nmap und optional Zenmap-kompatiblen Scan-Profilen.

### Host Discovery

- Automatische Erkennung aktiver Geräte
- IP-Adressenermittlung
- Subnetz-Scanning
- IPv4 und IPv6
- MAC-Adresse ermitteln
- Herstellererkennung
- Netzwerksegmenterkennung

### Port Scanning

Unterstützung der folgenden Scan-Typen:

- TCP SYN Scan
- TCP Connect Scan
- UDP Scan
- ACK Scan
- FIN Scan
- NULL Scan
- Xmas Scan

### Service Detection

- Offene Ports erkennen
- Geschlossene Ports erkennen
- Gefilterte Ports erkennen
- Dienst- und Versionserkennung
- Webserver erkennen
- SSH erkennen
- Datenbankdienste erkennen
- FTP- und Mailserver erkennen
- SSL/TLS-Dienste erkennen

### Operating System Detection

- Betriebssystemerkennung
- Betriebssystemversion
- Geräteklassifizierung
- Erkennung von Netzwerkkomponenten

### Erweiterte Funktionen

- Traceroute
- DNS Enumeration
- HTTP Enumeration
- SMB Detection
- SNMP Detection
- NSE Scripting Engine
- Schwachstellenprüfungen mit passenden NSE-Skripten
- Erkennung bekannter Fehlkonfigurationen

### Scan-Konfiguration

Erstelle einen grafischen Scan-Konfigurator.

Einstellungen:

- Target IP / Hostname
- Subnet / CIDR
- Scan Type
- Port Range
- Service Detection
- OS Detection
- Timing Template
- Parallelization
- Timeout
- Excluded Hosts
- Excluded Ports
- NSE Scripts

### Scan-Profile

Vordefinierte Profile:

- Quick Scan
- Full TCP Scan
- UDP Scan
- Service Discovery
- OS Detection
- Network Discovery
- Security Audit

Benutzerdefinierte Profile können gespeichert, dupliziert und exportiert werden.

### Scan-Ergebnisse

Darstellung in einer interaktiven Tabelle:

- IP Address
- Hostname
- Status
- MAC Address
- Vendor
- Operating System
- Open Ports
- Detected Services
- Last Scan

Ergebnisse historisieren und mit früheren Scans vergleichen.

Wichtig: Scans standardmäßig nur in autorisierten Netzwerken ausführen. Potenziell störende oder intrusive Scan-Optionen müssen explizit bestätigt werden.

---

## 6. Modul: Network Monitoring – Zabbix

Integration der Zabbix JSON-RPC API.

Die Anwendung soll sich mit einem vorhandenen Zabbix-Server verbinden können.

### Verbindung

- Zabbix Server URL
- API Endpoint
- Authentication
- API Token
- Verbindungstest
- Verbindungsstatus
- Mehrere Zabbix-Server verwalten

Zugangsdaten sicher im Betriebssystem-Schlüsselbund speichern.

### Monitoring

Unterstützung für:

- Netzwerkgeräte
- Router
- Switches
- Firewalls
- WLAN Access Points
- Server
- Netzwerkinterfaces

### Monitoring-Daten

- CPU Usage
- RAM Usage
- Disk Usage
- Network In
- Network Out
- Interface Utilization
- Packet Errors
- Packet Loss
- Latency
- Uptime
- Availability
- Temperature, sofern verfügbar

### SNMP

Unterstützung der SNMP-Versionen:

- SNMP v1
- SNMP v2c
- SNMP v3

### Dashboard

Erstelle ein Echtzeit-Monitoring-Dashboard.

Widgets:

- Total Hosts
- Available Hosts
- Unavailable Hosts
- Active Problems
- Network Throughput
- CPU Usage
- Memory Usage
- Interface Traffic
- Network Latency
- System Availability

### Charts

- Netzwerkdurchsatz über Zeit
- CPU-Auslastung
- RAM-Auslastung
- Paketfehler
- Latenz
- Verfügbarkeit

Zeitbereiche:

- Last 15 Minutes
- Last Hour
- Last 24 Hours
- Last 7 Days
- Last 30 Days
- Custom Range

### Alerts

- Trigger anzeigen
- Kritische Ereignisse hervorheben
- Problemhistorie
- Event Details
- Severity
- Acknowledgement
- Eskalationsstatus

Benachrichtigungen über E-Mail und Webhooks sollen über Zabbix beziehungsweise konfigurierte Integrationen verwaltet werden.

### Network Discovery

- Geräteübersicht
- Hostgruppen
- Netzwerksegmente
- Monitoring Templates
- Automatische Discovery
- Netzwerkübersicht

---

## 7. Modul: Speed Test – iPerf3

Integration von iPerf3.

### Testmodi

- TCP Client
- TCP Server
- UDP Client
- UDP Server
- Reverse Mode
- Bidirectional Test

### Testkonfiguration

- Server Address
- Server Port
- Protocol
- Duration
- Interval
- Parallel Streams
- Target Bandwidth
- UDP Bandwidth Limit
- TCP MSS
- TCP Window Size
- DSCP / QoS
- IPv4 / IPv6

### Performance-Messungen

Erfassen und darstellen:

- Download Throughput
- Upload Throughput
- Average Throughput
- Maximum Throughput
- Minimum Throughput
- UDP Jitter
- UDP Packet Loss
- TCP Retransmissions
- Transfer Size
- Test Duration

### Live Visualization

Während des Tests ein Live-Diagramm anzeigen.

Darstellung:

- Bandwidth in Mbit/s oder Gbit/s
- Upload / Download
- Zeitverlauf
- Jitter
- Packet Loss
- TCP Retransmissions

### Testhistorie

- Ergebnisse speichern
- Tests vergleichen
- Testprofile erstellen
- CSV Export
- JSON Export
- Testberichte generieren

### Automatisierung

- Wiederkehrende Tests
- Zeitgesteuerte Messungen
- Testreihen
- Standortvergleiche
- Historische Performance-Entwicklung

---

## 8. Modul: Network Topology

Erstelle eine zentrale Netzwerk-Topologievisualisierung.

Dieses Modul soll Informationen aus Nmap und Zabbix zusammenführen.

### Visualisierung

- Netzwerkgeräte als Nodes
- Netzwerkverbindungen als Edges
- Router
- Switches
- Firewalls
- Server
- Clients
- WLAN Access Points
- Netzwerksegmente

### Node-Informationen

Beim Anklicken eines Gerätes öffnet sich ein Detailpanel mit:

- IP Address
- Hostname
- MAC Address
- Vendor
- Operating System
- Open Ports
- Detected Services
- Monitoring Status
- CPU / RAM
- Network Throughput
- Last Scan

### Interaktionen

- Zoom
- Pan
- Drag & Drop
- Nodes verschieben
- Gruppierung
- Filter
- Suche
- Detailansicht
- Statusfarben

Farben:

- Grün: Online
- Rot: Offline
- Gelb: Warning
- Grau: Unknown

Wichtig: Verbindungen dürfen nur dargestellt werden, wenn sie tatsächlich durch Scan-Daten, Monitoring-Daten oder manuelle Zuordnung belegt sind. Eine erkannte IP-Adresse allein beweist keine direkte physische Verbindung.

---

## 9. Modul: Dashboard

Das Dashboard ist die zentrale Startseite.

### KPI-Karten

- Total Devices
- Online Devices
- Offline Devices
- Open Ports
- Active Alerts
- Current Bandwidth
- Average Latency
- Last Scan

### Diagramme

- Network Traffic
- Bandwidth History
- Device Availability
- Protocol Distribution
- Open Ports Distribution
- Network Health
- Performance History

### Activity Feed

Zeige aktuelle Ereignisse:

- Neues Gerät erkannt
- Gerät offline
- Port geöffnet
- Port geschlossen
- Monitoring Alert
- Performance Test abgeschlossen
- Packet Capture gestartet
- Scan abgeschlossen

### Quick Actions

- Start Packet Capture
- Scan Network
- Run Speed Test
- Open Network Topology
- View Alerts

Das Dashboard soll individuell konfigurierbar sein.

Widgets können hinzugefügt, entfernt und angeordnet werden.

---

## 10. Modul: Reports & History

Zentrale Historisierung aller Analyseergebnisse.

### Speicherung

- Netzwerk-Scans
- Packet Captures
- Performance Tests
- Monitoring-Messwerte
- Alerts
- Netzwerkänderungen

### Vergleich

- Scan A vs. Scan B
- Performance Test A vs. B
- Netzwerkentwicklung
- Neue und verschwundene Geräte
- Neue und geschlossene Ports
- Änderungen bei erkannten Diensten

### Export

- CSV
- JSON
- XML
- PDF
- PCAP / PCAPNG

Reports sollen ein professionelles Layout besitzen und Diagramme sowie Zusammenfassungen enthalten.

---

## 11. Modul: Tools & Integrations

Zentrale Verwaltung der externen Programme.

### Tool Detection

Automatische Erkennung installierter Programme:

- Wireshark
- TShark
- Nmap
- Zabbix API
- iPerf3

### Tool Configuration

Für jedes Programm:

- Installation Path
- Executable Path
- Version
- Availability
- Connection Status
- Configuration
- Test Connection

### Installation

Unterstützung für die Einrichtung der externen Tools.

Keine ungeprüften Downloads oder automatischen Installationen. Installationsquellen und Versionen müssen nachvollziehbar sein.

### Plattformunterstützung

- Windows 10 / 11
- macOS
- Linux

Plattformspezifische Unterschiede, Berechtigungen und verfügbare Funktionen berücksichtigen.

---

## 12. Design und User Experience

Die Anwendung soll optisch und funktional einer professionellen Netzwerk-Analyse-Software entsprechen.

### Designrichtung

Inspiration:

- Wireshark
- Grafana
- PRTG
- Zabbix
- Proxmox
- Modernes macOS / Windows Desktop UI

### Designmerkmale

- Modernes Dark Theme als Standard
- Optional Light Theme
- Dunkelgraue Oberflächen
- Dezente Akzentfarben
- Klare Typografie
- Professionelle Tabellen
- Interaktive Diagramme
- Konsistente Icons
- Dezente Animationen
- Keine überladenen Oberflächen
- Hohe Informationsdichte ohne visuelle Unruhe

### Layout

- Linke Sidebar: Hauptnavigation
- Obere Toolbar: Suche, Status, Aktionen
- Hauptbereich: Dashboard und Analyseansichten
- Rechte Detailpanel: Kontextinformationen
- Unterer Statusbereich: Laufende Prozesse und Systemstatus

### Tabellen

Tabellen müssen unterstützen:

- Virtual Scrolling
- Sorting
- Filtering
- Column Resizing
- Column Visibility
- Context Menus
- Row Selection
- Multi Selection
- Export

### Responsive Verhalten

Primär Desktop-Anwendung.

Optimiert für Fenstergrößen ab 1280 × 800 Pixel.

---

## 13. Technische Architektur

### Angular Feature-Struktur

```text
src/app/
├── core/
│   ├── services/
│   ├── models/
│   ├── state/
│   ├── native/
│   └── guards/
│
├── shared/
│   ├── components/
│   ├── directives/
│   ├── pipes/
│   └── utilities/
│
├── features/
│   ├── dashboard/
│   ├── packet-analyzer/
│   ├── network-scanner/
│   ├── monitoring/
│   ├── speed-test/
│   ├── network-topology/
│   ├── reports/
│   ├── integrations/
│   └── settings/
│
└── app.routes.ts
```

### Rust Backend

```text
src-tauri/
├── src/
│   ├── main.rs
│   ├── lib.rs
│   │
│   ├── commands/
│   │   ├── capture.rs
│   │   ├── scanner.rs
│   │   ├── monitoring.rs
│   │   ├── iperf.rs
│   │   ├── system.rs
│   │   └── files.rs
│   │
│   ├── services/
│   │   ├── process_manager.rs
│   │   ├── tshark_service.rs
│   │   ├── nmap_service.rs
│   │   ├── zabbix_service.rs
│   │   ├── iperf_service.rs
│   │   └── storage_service.rs
│   │
│   ├── models/
│   └── utils/
│
└── Cargo.toml
```

### State Management

Angular Signals als primärer State-Management-Mechanismus.

Verwende:

- `signal()`
- `computed()`
- `effect()`
- `linkedSignal()`, wo sinnvoll
- `toSignal()` für Observable-Integration
- Injectable Store Services

Jedes Feature erhält einen eigenen Store.

Beispiel:

```typescript
@Injectable({ providedIn: 'root' })
export class NetworkScannerStore {
  readonly hosts = signal<NetworkHost[]>([]);
  readonly scanning = signal(false);
  readonly selectedHost = signal<NetworkHost | null>(null);

  readonly onlineHosts = computed(() =>
    this.hosts().filter(host => host.status === 'online')
  );

  readonly hostCount = computed(() => this.hosts().length);
}
```

### Zoneless

Die Anwendung muss vollständig zoneless betrieben werden.

- Keine Zone.js-Abhängigkeit
- Keine zonenbasierte Change Detection
- Signals als primäre Quelle für UI-Updates
- Explizite Integration nativer Events
- Korrekte Nutzung von Change-Notification-Mechanismen

### Tauri Communication

Kommunikation zwischen Angular und Rust ausschließlich über definierte Tauri-Schnittstellen.

Verwende:

- `invoke()` für Commands
- `listen()` für Events
- `emit()` für Ereignisse, sofern benötigt

Lang laufende Prozesse müssen über eine stabile Prozessverwaltung gesteuert werden.

Anforderungen:

- Start
- Stop
- Restart
- Status
- Progress
- Standard Output
- Standard Error
- Exit Code
- Fehlerbehandlung

Keine Shell-Kommandos aus unkontrollierten Benutzereingaben zusammensetzen. Argumente grundsätzlich strukturiert übergeben und validieren.

---

## 14. Datenspeicherung

Verwende SQLite als lokale Datenbank.

Speichere:

- Scan-Ergebnisse
- Geräteinformationen
- Scan-Profile
- Performance-Messungen
- Monitoring-Konfigurationen
- Reports
- Benutzerpräferenzen
- Ereignisse

PCAP-Dateien sollen separat im Dateisystem gespeichert und über Metadaten in SQLite referenziert werden.

Große Messdatenmengen dürfen nicht vollständig im Angular-Frontend gehalten werden.

---

## 15. Sicherheit und Berechtigungen

Die Anwendung muss sicherheitsorientiert entwickelt werden.

- Least-Privilege-Prinzip
- Keine unnötigen Administratorrechte
- Sichere Prozessausführung
- Validierung sämtlicher Eingaben
- Keine Shell Injection
- Sichere Speicherung von API-Tokens
- Kontrollierter Zugriff auf Netzwerkinterfaces
- Transparente Anzeige erforderlicher Berechtigungen
- Autorisierte Netzwerk-Scans
- Sichere Verwaltung temporärer Dateien

Für Packet Capture können abhängig von Betriebssystem und Capture-Treiber zusätzliche Berechtigungen erforderlich sein.

Die Anwendung soll niemals eigenständig Sicherheitsmaßnahmen des Betriebssystems umgehen.

---

## 16. Performance-Anforderungen

Die Anwendung muss auch bei großen Datenmengen performant bleiben.

Insbesondere:

- Mehrere hunderttausend Pakete
- Große Nmap-Scan-Ergebnisse
- Lang laufende Monitoring-Sessions
- Kontinuierliche Netzwerkdiagramme
- Mehrere gleichzeitig laufende Prozesse

Technische Anforderungen:

- Virtual Scrolling
- Pagination
- Incremental Rendering
- Event Batching
- Asynchrone Datenverarbeitung
- Begrenzte Speicherpuffer
- Hintergrundverarbeitung in Rust
- Kein unnötiges Polling
- Effiziente Signal-Updates

---

## 17. Entwicklungsstrategie

Die Implementierung soll in klar definierten Phasen erfolgen.

### Phase 1 – Grundgerüst

- Tauri 2 und Angular 22 aufsetzen
- Zoneless konfigurieren
- Grundlayout erstellen
- Sidebar und Navigation
- Dark / Light Theme
- SQLite integrieren
- Native Prozessverwaltung implementieren
- Tool Detection

### Phase 2 – Network Scanner

- Nmap Integration
- Host Discovery
- Port Scanning
- Service Detection
- Scan-Profile
- Ergebnisdarstellung
- Historisierung

### Phase 3 – Speed Test

- iPerf3 Integration
- TCP / UDP Tests
- Live-Diagramme
- Testhistorie
- Export

### Phase 4 – Packet Analyzer

- TShark Integration
- Live Capture
- PCAP / PCAPNG
- Paketübersicht
- Display Filter
- Paketdetails
- Statistiken

### Phase 5 – Monitoring

- Zabbix API
- Serververbindungen
- Hostübersicht
- Monitoring-Dashboards
- Alerts
- Historische Daten

### Phase 6 – Network Topology

- Daten aus Nmap und Zabbix zusammenführen
- Gerätevisualisierung
- Verbindungen
- Netzwerkgruppen
- Detailansichten

### Phase 7 – Reports & Polish

- Reports
- Export
- Vergleichsfunktionen
- Performance-Optimierung
- Fehlerbehandlung
- Plattformtests
- Dokumentation

---

## 18. Qualitätsanforderungen

- Vollständig typisierte TypeScript- und Rust-Implementierung
- Keine unnötigen `any`-Typen
- Klare Trennung der Verantwortlichkeiten
- Wiederverwendbare Komponenten
- Einheitliche Fehlerbehandlung
- Strukturierte Logs
- Automatisierte Tests
- Unit Tests
- Integration Tests
- End-to-End Tests
- Dokumentierte API-Schnittstellen
- Keine Platzhalterimplementierungen in fertiggestellten Features

Alle Features müssen tatsächlich funktionieren. Keine rein dekorativen Buttons, simulierten Messwerte oder statischen Demo-Daten in der produktiven Anwendung.

Für noch nicht implementierte Integrationen muss ein eindeutiger Status angezeigt werden.

---

## 19. Erwartetes Ergebnis

Erstelle eine hochwertige, native Desktop-Anwendung mit einer einheitlichen Benutzeroberfläche für professionelle Netzwerkanalyse.

Die Anwendung soll die vier Werkzeuge sinnvoll miteinander verbinden:

| Werkzeug | Aufgabe |
|---|---|
| Wireshark / TShark | Pakete und Protokolle analysieren |
| Nmap | Geräte, Ports und Dienste erkennen |
| Zabbix | Netzwerk und Infrastruktur überwachen |
| iPerf3 | Netzwerkleistung messen |

Das Ergebnis soll sich wie ein zusammenhängendes professionelles Produkt anfühlen und nicht wie vier separat gestartete Programme.

**Priorität:** Eine hervorragende Benutzeroberfläche, zuverlässige native Integration, Echtzeitdaten, hohe Performance und eine saubere modulare Architektur.

Beginne mit Phase 1 und entwickle anschließend die Module schrittweise. Stelle sicher, dass jede Phase buildbar, testbar und funktionsfähig abgeschlossen wird, bevor du mit der nächsten Phase beginnst.

---

## 20. Zusätzliche Architektur-Empfehlungen

| Bereich | Empfehlung |
|---|---|
| Packet Capture | TShark als Backend, PCAPNG als Speicherformat |
| Netzwerk-Scanning | Nmap direkt über Rust-Prozessverwaltung |
| Monitoring | Zabbix JSON-RPC API |
| Performance | iPerf3 als nativer Prozess |
| Datenbank | SQLite |
| Visualisierung | Apache ECharts |
| Netzwerk-Topologie | Cytoscape.js |
| Tabellen | AG Grid oder Angular CDK |
| Icons | Lucide |
| Secrets | OS Keychain / Credential Manager |

### Wichtige technische Besonderheiten

1. **Wireshark:** Für die Paketdekodierung TShark verwenden. Damit steht ein großer Teil der Wireshark-Funktionalität zur Verfügung, ohne einen eigenen Protokollparser entwickeln zu müssen. Für die Live-Erfassung sind plattformspezifische Capture-Berechtigungen zu berücksichtigen.

2. **Zabbix:** Zabbix ist architektonisch anders als die drei anderen Tools. Es handelt sich um ein Client-Server-Monitoring-System. Deshalb soll die Anwendung primär als Zabbix-Client arbeiten und nicht versuchen, Zabbix vollständig nachzubauen.

3. **Prozessmanagement:** TShark, Nmap und iPerf3 sollen über einen zentralen Rust Process Manager laufen. Dieser verwaltet parallele Prozesse, Abbruch, Ausgaben, Fehler und Statusmeldungen.

### Empfohlene Implementierungsreihenfolge

Entwickle zuerst ein gutes Dashboard, Nmap und iPerf3. Danach TShark und schließlich Zabbix. Damit entsteht früh eine praktisch nutzbare Anwendung.
