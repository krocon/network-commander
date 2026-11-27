# Network Commander

Desktop-App für Netzwerkanalyse: **TShark/Wireshark**, **Nmap**, **Zabbix** und **iPerf3** in einer Oberfläche.
Tauri 2 + Angular 22 + Rust, läuft lokal, ohne Cloud.

## Stand

Phase 1 von 7 (Grundgerüst) ist fertig:

- Layout mit Sidebar, Toolbar, rechtem Panel, Prozess-Panel und Statusleiste; neun Module als Lazy-Routes
- 17 Farbschemata mit Picker und Live-Vorschau, dem System folgend oder fest
- Tool Detection für TShark, Wireshark, Nmap und iPerf3 (Version, Pfad, eigener Pfad)
- zentrale Prozessverwaltung in Rust (Start, Stop, Restart, Ausgabe live)
- SQLite für Einstellungen, Werkzeug-Pfade und Ereignisse
- globale Suche, Benachrichtigungen, Tastenkürzel

Packet Analyzer, Network Scanner, Monitoring, Speed Test, Topology und Reports folgen in den Phasen 2–7 und zeigen
bis dahin eine Statusseite.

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

Mehr in [CLAUDE.md](CLAUDE.md) und [docs/themes.md](docs/themes.md).

## Lizenz

MIT
