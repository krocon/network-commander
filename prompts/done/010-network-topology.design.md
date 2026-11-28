# 010 – Network Topology – Design & Spike

> Halt 🛑 aus Phase 1 wurde im selbständigen Durchlauf (Auftrag 001–013 ohne Unterbrechung) **nicht** eingehalten.
> Das Design ist umgesetzt und **zur nachträglichen Freigabe offen**.

## 1. Cytoscape.js Spike

- `cytoscape` 3.35 (bringt eigene Typen mit), per `import('cytoscape')` in `topology-graph.ts` geladen: eigener
  Lazy-Chunk **450 kB roh / 121 kB übertragen**; die Seite selbst 43 kB / 12 kB. Kein `eval`/`new Function` im Paket,
  Canvas-Renderer, Styles nur über CSSOM → **CSP unverändert**.
- Farben kommen aus `--status-online/offline/warning/unknown`, `--border`, `--text`, `--text-dim`, `--bg-raised`,
  `--bg-panel`, `--accent` (`readColors` → `buildStyle`). Ein Farbschema-Wechsel setzt nur das Stylesheet neu
  (`cy.style(...)`), Positionen und Zoom bleiben.
- Status nie nur über Farbe: Symbol im Knotenlabel (● ✕ ▲ ?), Offline zusätzlich doppelter Rand, Statustext in Liste
  und Detailpanel. Gerätetyp über Knotenform (Router Raute, Switch abgerundetes Rechteck, Firewall Achteck, Server
  Rechteck, Client Kreis, WLAN AP Dreieck, Unbekannt Sechseck). Kanten: Zabbix durchgezogen, Traceroute gestrichelt,
  manuell gepunktet; Legende unter dem Graph.
- **Layout:** Die Kraft-Layouts (`cose`) explodieren mit Compound Nodes und vielen gruppenübergreifenden Kanten
  (gemessen: Bounding Box 430 000 px). Deshalb eigenes deterministisches `blockLayout` (Logik-Datei, getestet): ein
  Block je Gruppe, Netzwerkgeräte zuerst, Nachbarn per Breitensuche nebeneinander, Blöcke in Zeilen. Neue Knoten
  ohne gespeicherte Position kommen rechts neben die vorhandenen; verschobene Knoten behalten ihren Platz.
- **Messung (Browser, 500 Knoten, 800 Kanten, 8 Segment-Gruppen):** erster Aufbau inkl. Laden des Chunks 0,7 s,
  Umgruppieren 176 ms, Filter 17 ms.

## 2. Korrelation & Belege (`services/topology_service.rs`, rein: `build(&TopologyInput)`)

- **Knoten-Schlüssel** (stabil für Positionen): `mac:<MAC>` (normalisiert, wenn im Scan eindeutig), sonst
  `ip:<Adresse>`, Zabbix-Hosts ohne beides `zbx:<server>:<hostid>`, Ausgangspunkt der Traceroutes `local`.
- **Nmap:** Hosts des gewählten (sonst neuesten beendeten/gestoppten) Scans. Gleiche MAC mehrfach im Scan (Proxy-ARP)
  → nicht zusammengelegt, Hinweis. Traceroute-Hops ohne eigenen Scan-Host werden Knoten (Typ Router, Status online,
  weil sie geantwortet haben).
- **Zabbix ↔ Nmap:** zuerst MAC (Inventar `macaddress_a`, nur eindeutige Treffer), dann exakte IP über **alle**
  Interface-Adressen, dann Hostname (voller Name/DNS; Kurzname nur, wenn auf beiden Seiten eindeutig). Lieber getrennt
  lassen: MAC passt zu A, IP zu B → getrennt; gleiche IP, andere MAC (DHCP-Wechsel) → getrennt; IP passt zu mehreren
  → getrennt; ein Nmap-Gerät nimmt höchstens einen Zabbix-Host auf. Jeder Fall steht als Hinweis am Knoten.
- **Status:** Nmap „up“ → online; Zabbix verfügbar → online, nicht verfügbar → offline, ausgeschaltet/unbekannt →
  unknown, offenes Problem ab „Warnung“ → warning. Zusammengeführt gilt offline > warning > online > unknown.
- **Gerätetyp:** Korrektur von Hand > Zabbix (Inventar, Gruppen, Templates; „Netzwerkgerät“ bleibt offen) > Nmap
  `osclass type` > Traceroute-Zwischenstation (Router) > offene Server-Ports (Server, sonst Client). Die Quelle wird
  im Detailpanel genannt („geschätzt aus offenen Ports“).
- **Kanten nur mit Beleg:**
  1. Traceroute: Hop `ttl` → `ttl + 1` derselben Trace, beide mit Adresse; TTL 1 bekommt die Kante `local` → Hop 1.
     Fehlt TTL 2, entsteht **keine** Kante 1 → 3. Mehrere Traces über dieselbe Strecke ergeben eine Kante mit allen
     Beobachtungen („Nmap-Traceroute Scan #12, TTL 1 → 2 (Ziel …)“, höchstens fünf plus „… und N weitere“).
  2. Zabbix: `map.get` mit `selectSelements`/`selectLinks`; nur Links zwischen zwei Elementen vom Typ Host (0) mit
     genau einem Host. Links zu Bildern, Maps, Gruppen, Triggern belegen keine Geräteverbindung. Die Links werden je
     Server in `zabbix_map_links` gespeichert, damit die Topologie auch ohne Verbindung zum Server funktioniert.
  3. Manuell: vom Nutzer angelegt (Bezeichnung, Notiz). Liegt ein Ende außerhalb der aktuellen Ansicht, wird die Kante
     nicht gezeichnet, aber gezählt (`hiddenManual`).
  Gleiches Subnetz erzeugt **null** Kanten (Test `hosts_in_one_subnet_get_no_edge`).
- **LLDP/CDP-Items:** nicht umgesetzt. Die Item-Keys unterscheiden sich je Template (SNMP-Tabellen mit Indizes,
  Nachbar als Text), eine verlässliche Zuordnung Nachbar → Host ohne Raten ist ohne konkrete Templates nicht möglich.
  Offen für eine spätere Runde mit echten Geräten.
- **Statistik** (`TopologyStats`): Knoten, Kanten, ohne Verbindung, zusammengelegt, je Beleg, verborgene manuelle,
  Hosts mit Traceroute. Die Seite erklärt damit, warum Kanten fehlen.

## 3. Verträge

- DTOs: `models/topology.rs` ↔ `core/models/topology.models.ts` (`TopologyQuery`, `TopologyGraph`, `TopologyNode`
  mit allen 11 Detailfeldern, `TopologyEdge` mit `evidence` und `details`, `SavedPosition`, `NodeOverride`,
  `ManualEdgeDraft`). `ZabbixHost` hat neu `mac`.
- Migration 8: `topology_positions`, `topology_manual_edges`, `topology_node_overrides`, `zabbix_map_links`;
  `zabbix_host_cache` bekommt `mac` und `ips_json`.
- Commands (`commands/topology.rs`): `topology_load(query)`, `topology_save_positions(positions)`,
  `topology_reset_positions()`, `topology_edge_add(edge)`, `topology_edge_delete(id)`,
  `topology_node_override(nodeKey, value)`. Knoten-Schlüssel werden per Whitelist geprüft, Texte auf Länge und
  Steuerzeichen, Positionen auf endliche Werte.
- `live: true` (Button „Aktualisieren“) fragt Zabbix (Hosts, offene Probleme, Maps); sonst bzw. bei Fehler der Cache
  mit Hinweis „zuletzt gespeicherter Stand“. CPU/RAM und Durchsatz lädt das Detailpanel für den gewählten Knoten über
  `zabbix_host_metrics` (keine N Abfragen beim Laden).

## Offen (Handprüfung)

- Echter Zabbix-Server mit Maps; Nmap-Scan mit `--traceroute` über mehrere Hops im echten Netz; Drag & Drop und
  Speichern der Positionen in der Tauri-App (im Browser ohne Backend nur mit eingespielten Daten geprüft).
