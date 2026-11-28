# Drittanbieter-Software

Network Commander steht unter der MIT-Lizenz. Er nutzt die folgenden Bibliotheken und Schriften; die vollständigen
Lizenztexte liegen bei den jeweiligen Paketen.

## Frontend (`pnpm licenses list --prod`)

| Paket | Lizenz |
|---|---|
| @angular/* | MIT |
| @guiexpert/table, @guiexpert/angular-table | MIT |
| @tauri-apps/api | Apache-2.0 OR MIT |
| cytoscape | MIT |
| echarts, zrender | Apache-2.0, BSD-3-Clause |
| editlicious-editor | MIT |
| lucide | ISC |
| rxjs | Apache-2.0 |
| tslib | 0BSD |

## Backend (Rust, Auswahl der direkten Abhängigkeiten)

| Crate | Lizenz |
|---|---|
| tauri und Plugins | Apache-2.0 OR MIT |
| tokio, serde, serde_json, thiserror, log, base64 | MIT OR Apache-2.0 / MIT |
| rusqlite (mit SQLite, Public Domain) | MIT |
| quick-xml | MIT |
| reqwest, rustls | MIT OR Apache-2.0 (rustls: Apache-2.0 OR ISC OR MIT) |
| keyring | MIT OR Apache-2.0 |
| nix | MIT |
| krilla, pdf-writer | MIT OR Apache-2.0 |
| ttf-parser | MIT OR Apache-2.0 |

## Eingebettete Schriften (PDF-Reports)

Aus `epaint_default_fonts`:

- **Ubuntu Light** – Ubuntu Font Licence 1.0 (Einbetten und Weitergeben erlaubt)
- **Hack** – MIT und Bitstream-Vera-Lizenz

## Externe Werkzeuge

Nmap, Wireshark/TShark, iPerf3 und Zabbix werden nicht mitgeliefert; sie werden auf dem System gesucht und nur
gestartet bzw. (Zabbix) über das Netz abgefragt. Ihre Lizenzen gelten für die jeweilige Installation.
