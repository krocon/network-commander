# Drittanbieter-Software

Network Commander steht unter der MIT-Lizenz. Er nutzt die folgenden Bibliotheken; die vollständigen Lizenztexte
liegen bei den jeweiligen Paketen.

## Frontend (`pnpm licenses list --prod`)

| Paket | Lizenz |
|---|---|
| @angular/* | MIT |
| @guiexpert/table, @guiexpert/angular-table | MIT |
| @tauri-apps/api | Apache-2.0 OR MIT |
| lucide | ISC |
| rxjs | Apache-2.0 |
| tslib | 0BSD |

## Backend (Rust, direkte Abhängigkeiten)

| Crate | Lizenz |
|---|---|
| tauri und Plugins | Apache-2.0 OR MIT |
| tokio, serde, serde_json, thiserror, log | MIT OR Apache-2.0 / MIT |
| socket2 | MIT OR Apache-2.0 |
| if-addrs | MIT OR BSD-3-Clause |
| oui-data (Daten: IEEE-Register MA-L, MA-M, MA-S, CID, IAB) | MIT |

## Daten

| Daten | Herkunft | Lizenz |
|---|---|---|
| Rangliste der TCP-Ports (`src-tauri/src/services/lan/nmap_ports.rs`) für „die N häufigsten Ports“ | `nmap-services` von [Nmap](https://nmap.org), Nmap Software LLC | [Nmap Public Source License](https://nmap.org/npsl/) |

Die Rangliste enthält nur die Portnummern aller TCP-Einträge mit einer Häufigkeit über 0, sortiert nach dieser
Häufigkeit. Die NPSL verlangt, dass Werke, die Nmap-Daten einbetten, unter einer dazu passenden Open-Source-Lizenz
stehen; vor einer Weitergabe der App ist das zu prüfen (oder eine Lizenz bei Nmap Software LLC zu erwerben).

## Werkzeuge des Systems

Unter macOS liest die App die Ausgabe von `arp`, `ndp`, `route` und `ifconfig` (Teil des Betriebssystems); es wird
nichts mitgeliefert oder installiert.
