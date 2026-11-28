# Prompt 010: Network Topology – Korrelation (Nmap + Zabbix) & Cytoscape-Graph

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/010-network-topology.md` aus.“
> Phase 6 aus `prompts/000-network-commander-prompt.md` (Abschnitt 8, 14, 20).
> Voraussetzung: `001` + `002` (Nmap Scans & Traceroute-Hops) und `008` (Zabbix Hosts/Metriken) sind umgesetzt (in
> `prompts/done/`). Das Modul funktioniert auch, wenn nur Nmap **oder** nur Zabbix Daten liefert.
> **Phase 1 ist ein Design-/Spike-Halt 🛑** (Korrelationsregeln, Belegmodell für Verbindungen, Cytoscape.js-Integration).
> Nach Abschluss: Prompt und `010-network-topology.design.md` nach `prompts/done/` verschieben.

## Ziel

Das Modul **Network Topology** führt Geräte- und Verbindungsdaten aus **Nmap** und **Zabbix** (sowie optionale manuelle
Zuordnungen) zu einer interaktiven Netzwerk-Topologie zusammen. Knoten zeigen Gerätetyp und Status, Klick öffnet alle
kombinierten Scan- und Monitoring-Details. **Verbindungen werden strikt nur dargestellt, wenn sie belegt sind** – eine
erkannte IP-Adresse allein erzeugt niemals eine erfundene Leitung.

## Entscheidungen

| Thema | Entscheidung / Empfehlung | Warum |
|---|---|---|
| Graph-Engine | **Cytoscape.js** (Empfehlung Abschnitt 20), per `import()` lazy geladen, Canvas-Renderer | Bewährt für Netzwerkgraphen mit Zoom, Pan, Drag & Drop, Compound Nodes (Netzwerksegmente/Gruppen) und Layouts, ohne CSP-Konflikt. |
| Belegte Verbindungen | Jede Kante trägt verpflichtend `evidence`: `traceroute` (aufeinanderfolgende Nmap-Traceroute-Hops aus `scan_hops`), `zabbix_map` / `zabbix_link` (aus Zabbix-Maps/LLDP/CDP-Items sofern vorhanden) oder `manual` (vom Nutzer angelegt, mit optionaler Notiz) | Abschnitt 8 (hartes Kriterium): Keine geratenen physischen Verbindungen allein aus derselben Subnetz-IP! |
| Geräte-Korrelation | Zusammenführung Nmap ↔ Zabbix in Rust (`topology_service.rs`): primär über normalisierte MAC-Adresse, dann exakte IP-Adresse, dann FQDN/Hostname (nur eindeutig); bei Konflikten lieber getrennt lassen und Hinweis setzen | Vermeidet fehlerhafte Zusammenlegungen bei DHCP-Wechseln oder mehreren Interfaces. |
| Gruppierung | Netzwerksegmente (CIDR) und Zabbix-Hostgruppen als Cytoscape-Compound-Nodes (Container), ohne falsche Punkt-zu-Punkt-Kanten zu zeichnen | Zeigt Segmentzugehörigkeit ehrlich, ohne physische Verkabelung vorzutäuschen. |

## Phase 1: Design & Spike, dann anhalten 🛑

In `prompts/010-network-topology.design.md` festhalten:

1. **Cytoscape.js Spike:** Lazy-Bundle-Größe, CSP-Kompatibilität, Theme-Synchronisation (Node-/Edge-Farben aus
   `--status-online`, `--status-offline`, `--status-warning`, `--status-unknown`, `--border`, `--text`), Performance mit
   500 Nodes und 800 Edges.
2. **Korrelations- & Beleg-Algorithmus:** Exakte Regeln für Nmap + Zabbix-Merge, Extraktion von Zabbix-Verbindungen
   (`map.get` `selements`/`links` und LLDP/CDP-Nachbar-Items sofern vorhanden) sowie Extraktion aufeinanderfolgender
   Traceroute-Hops (`ttl` ↔ `ttl + 1` innerhalb desselben Scans).
3. **Verträge:** DTOs, SQLite-Schema für manuelle Kanten & gespeicherte Node-Positionen, Commands.

**Danach anhalten und Design freigeben lassen.**

## Backend (nach Freigabe)

1. **SQLite-Migration (`storage_service.rs`, nächste `user_version`):**
   - `topology_positions` (`node_key` PRIMARY KEY, `x` REAL, `y` REAL, `locked` INTEGER, `updated_at`)
   - `topology_manual_edges` (`id`, `source_key`, `target_key`, `label`, `link_type`, `notes`, `created_at`)
   - `topology_node_overrides` (`node_key` PRIMARY KEY, `custom_label`, `device_type`, `group_name`, `updated_at`)
2. **Topologie-Service (`services/topology_service.rs`, frei von Tauri):**
   - `build_topology(source_selection: { scan_id?, zabbix_server_id?, include_manual }) -> TopologyGraph`:
     - Lädt Hosts + Ports + Hops aus gewähltem (oder letztem) Nmap-Scan.
     - Lädt Hosts + Status + aktuelle Metriken + belegte Links aus gewähltem Zabbix-Server (falls verbunden/gecacht).
     - Korreliert Geräte zu `TopologyNode`s mit Typ (`router`, `switch`, `firewall`, `server`, `client`, `wlan_ap`,
       `unknown`), `status` (`online` | `offline` | `warning` | `unknown`), `segment`, `hostGroups`, gespeicherter
       Position und vollständigen Detaildaten (IP, Hostname, MAC, Vendor, OS, Open Ports, Detected Services, Monitoring
       Status, CPU/RAM, Network Throughput, Last Scan, Datenquellen `nmap`/`zabbix`).
     - Baut `TopologyEdge`s **ausschließlich** aus:
       1. aufeinanderfolgenden Traceroute-Hops (`evidence: "traceroute"`),
       2. Zabbix-Map-Links / LLDP-Nachbarn (`evidence: "zabbix"`),
       3. manuell angelegten Verbindungen (`evidence: "manual"`).
     - Gibt explizit eine Statistik zurück (`nodeCount`, `edgeCount`, `unconnectedCount`, Beleg-Aufschlüsselung), damit
       das UI erklären kann, warum Knoten ohne Traceroute/Zabbix-Link keine Kante haben.
3. **Commands (`commands/topology.rs`):**
   - `topology_load(query) -> TopologyGraph`
   - `topology_save_positions(positions: Vec<NodePosition>)`
   - `topology_reset_positions()`
   - `topology_edge_add(source_key, target_key, label, notes) -> TopologyEdge`
   - `topology_edge_delete(edge_id)`
   - `topology_node_override(node_key, override)`

## Frontend (nach Freigabe)

1. **Store & API (`core/models/topology.models.ts`, `core/api/backend-api.ts`, `features/network-topology/topology.store.ts`):**
   - Signals für Graph-Daten, Filter (Gerätetyp, Status, Segment, Datenquelle, Suchbegriff), Gruppierungsmodus
     (`none` | `segment` | `hostgroup`), gewählten Node/Edge, Verbindungs-Modus („Manuelle Verbindung anlegen“).
2. **Graph-Komponente (`features/network-topology/topology-graph.ts` + `topology-logic.ts`):**
   - Lazy-geladenes Cytoscape.js mit:
     - Unterschiedlichen Node-Icons/-Formen je Gerätetyp (Router, Switch, Firewall, Server, Client, WLAN AP)
     - **Statusfarben** aus Abschnitt 8 über Theme-Tokens (`--status-online` Grün, `--status-offline` Rot,
       `--status-warning` Gelb, `--status-unknown` Grau) **plus** Status-Badge/Symbol im Detailpanel und Label
     - Kantenstil je Belegquelle (durchgezogen für Zabbix/LLDP, gestrichelt für Traceroute, gepunktet für Manuell) mit
       Legende
     - **Interaktionen:** Zoom (`+`/`-`/Mausrad/Fit-to-View), Pan, Drag & Drop zum Verschieben einzelner Nodes (Position
       wird nach Loslassen in SQLite gespeichert), Gruppierung nach Netzwerksegment oder Hostgruppe, Filter, Suche mit
       Fokus-Sprung auf Treffer
     - **Barrierefreiheit:** Parallel zur Canvas-Ansicht eine tastaturbedienbare Geräteliste/Such-Auswahl, sodass jeder
       Node und dessen Detailpanel auch vollständig per Tastatur erreichbar ist.
3. **Rechtes Node-Detailpanel (`features/network-topology/topology-detail.ts`):**
   - Zeigt beim Klick auf einen Node alle 11 Felder aus Abschnitt 8: `IP Address`, `Hostname`, `MAC Address`, `Vendor`,
     `Operating System`, `Open Ports`, `Detected Services`, `Monitoring Status`, `CPU / RAM`, `Network Throughput`,
     `Last Scan`, dazu Herkunft (`Nmap` / `Zabbix` / `Kombiniert`) und Liste aller belegten Verbindungen.
   - Direkt-Aktionen: „Im Network Scanner öffnen“, „Im Monitoring öffnen“, „Manuelle Verbindung hinzufügen“, Gerätetyp
     korrigieren.
   - Klick auf eine Kante zeigt deren Belegquelle (z. B. „Nmap Traceroute Scan #12, TTL 1 → 2“ oder „Manuell angelegt“)
     und erlaubt Löschen manueller Kanten.
4. **Aktivierung:** `app.routes.ts`, `nav-items.ts` (`ready: true`).

## Fallen

- **Fehlende Kanten bei reinem Host-Discovery-Scan:** Ohne `--traceroute` oder Zabbix-Links gibt es keine belegten
  Kanten – dann zeigt das Modul die Geräte sauber in Segment-Containern plus einen sachlichen Hinweis („Verbindungen
  werden nur angezeigt, wenn sie durch Traceroute, Zabbix oder manuelle Zuordnung belegt sind“), niemals erfundene
  Stern-Topologien.
- **Unbekannte Traceroute-Hops (`*` / fehlendes TTL):** Wenn TTL 2 fehlt (Timeout) und TTL 1 sowie TTL 3 vorhanden sind,
  **keine** direkte Kante TTL 1 → TTL 3 ziehen! Nur direkt aufeinanderfolgende TTLs (`ttl + 1`) belegen eine direkte
  Hop-Folge.
- **Theme-Wechsel:** Cytoscape-Stylesheet bei Wechsel des Farbschemas neu anwenden, ohne Node-Positionen oder Zoom zu
  verlieren.

## Tests

- **Rust, rein:** `topology_service` Korrelation (MAC-Match, IP-Match, Hostname-Match, kein falscher Merge bei
  uneindeutigen Namen); Kanten-Beweis-Regeln (nur `ttl + 1` erzeugt Kante, Lücke bei fehlendem Hop erzeugt keine Kante,
  IPs im selben Subnetz erzeugen **null** Kanten, manuelle Kanten bleiben erhalten, Status-Priorisierung
  `offline` > `warning` > `online` > `unknown`).
- **Rust, Integration:** Nmap-Scan mit Traceroute + gecachte Zabbix-Hosts + manuelle Kante in SQLite zusammenführen,
  Positionen speichern und erneut laden.
- **Vitest:** `topology-logic.spec.ts` (Filterung, Suche, Gruppierung nach Segment/Hostgruppe, Kanten-Beleg-Texte),
  `topology.store.spec.ts` mit `FakeBackendApi`.

## Nicht in diesem Prompt

Automatischer Export des Topologie-Bilds in PDF-Reports (kommt in Prompt `012`), eigenständiger SNMP-Crawler neben
Zabbix.

## Fertig, wenn

- [ ] Design & Spike (`010-network-topology.design.md`) freigegeben 🛑
- [ ] Nmap- und Zabbix-Daten werden sauber korreliert; Kanten entstehen ausschließlich aus belegten Quellen
      (durch Tests für unverbundene IPs und Traceroute-Lücken bewiesen!)
- [ ] Alle 7 Node-Typen, alle 11 Detailfelder, alle 4 Statusfarben (mit Barrierefreiheit) und alle Interaktionen
      (Zoom, Pan, Drag & Drop, Gruppierung, Filter, Suche) funktionieren
- [ ] Node-Positionen und manuelle Kanten überleben Neustart (SQLite)
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt

Kein Commit ohne Rückfrage.
