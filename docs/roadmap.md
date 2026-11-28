# Roadmap

## Stand

Network Commander ist ein LAN-Scanner (Geräteliste, Details, eigene Namen, CSV-Export). Die frühere Analyse-Suite
(Packet Analyzer, Nmap-Scanner, Speed Test, Zabbix-Monitoring, Topologie, Reports, Tool-Installer) wurde entfernt; sie
liegt in der Git-Historie bis Commit `91531af` und die Aufträge in `prompts/done/`.

## Als Nächstes möglich

- **Linux**: `/proc/net/arp` wird schon gelesen; offen sind die IPv6-Nachbarn (`ip -6 neigh`), die Standard-Route und
  ein Hinweis, wenn `net.ipv4.ping_group_range` kein Ping erlaubt.
- **Windows**: ARP über `SendARP`/`GetIpNetTable2`, Ping über `IcmpSendEcho` (Raw-Sockets brauchen dort Admin-Rechte).
- **Geräte-Erkennung** (Spalte „Typ“): aus mDNS-Diensten (`_airplay`, `_printer`, `_hap` …) und Hersteller.
- **Dienste zu Ports**: Namen der offenen Ports (z. B. aus der IANA-Liste) in Details und Spalte.
- **Verlauf**: neue und verschwundene Geräte gegenüber dem letzten Scan markieren.
