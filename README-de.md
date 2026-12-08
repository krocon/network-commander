> [English](README.md) · **[Deutsch](README-de.md)** · [Français](README-fr.md) · [Español](README-es.md) · [Polski](README-pl.md) · [Русский](README-ru.md)

# Network Commander

Ein schneller, einfacher LAN-Scanner für den Desktop: ein Klick, und nach wenigen Sekunden stehen alle Geräte des
lokalen Netzes in einer Liste – mit IPv4- und IPv6-Adressen, MAC-Adresse, Hersteller, Hostnamen und Ping-Status.
Tauri 2 + Angular 22 + Rust, ohne Root-Rechte, ohne externe Werkzeuge, ohne Cloud.

## Funktionen

- **Scan in Sekunden**: ICMP-Echo an jede Adresse des Netzes (drei Runden für stille Geräte), parallel dazu die
  ARP-Tabelle des Systems – so erscheinen auch Geräte, deren Firewall Ping verwirft. Ein /24 dauert etwa 4 s.
- **Namen aus drei Quellen**: Reverse-DNS beim Router (er kennt seine DHCP-Clients), Reverse-mDNS beim Gerät selbst
  (Bonjour: iPhones, Macs, Shellys, Sonos …) und NetBIOS (Windows, NAS, Samba) mit Arbeitsgruppe.
- **Hersteller** aus den IEEE-Registern (MA-L, MA-M, MA-S), eingebaut; private (zufällige) MAC-Adressen werden als
  solche gezeigt.
- **IPv6**: Echo an alle Knoten des Links (`ff02::1`), die NDP-Tabelle ordnet die Adressen den Geräten zu; lokale und
  globale Adressen in eigenen Spalten. Geräte nur mit IPv6 erscheinen ebenfalls.
- **Offene TCP-Ports** (22 gängige: SSH, HTTP(S), SMB, Drucker, AirPlay, Proxmox …), abschaltbar.
- **Port-Scan eines Geräts** im Detailbereich (⌘T, einrichten mit ⌘G): die N häufigsten TCP-Ports (Rangliste aus
  Nmap), alle 65535 Ports (etwa 3,5 Minuten) oder eine eigene Liste wie `80, 443, 1000-1100`; mit Fortschritt und
  Anhalten. Gefundene Ports merkt sich die App („gelernte Ports“): Jeder Scan prüft sie mit, „die N häufigsten“
  nimmt sie dazu; in den Einstellungen lassen sie sich vergessen.
- **Einmaliger Scan oder Live-Scan** (Menü am Start-Knopf): der Live-Scan wiederholt sich, die Liste bleibt, nur
  geänderte Zellen werden neu geschrieben und blitzen kurz auf; die Spalte „Geändert“ zeigt, wann.
- **Scan-Dialog** („Bereich“): Schnittstelle mit Name, MAC, IP/Maske und Gateway; Teilbereich Von/Bis, Bereiche
  speichern und wiederverwenden.
- Spalten wie in LanScan: IPv4, IPv6 lokal/global, MAC, Hostname, Ping, Hersteller, DNS-, mDNS-, SMB-Name,
  SMB-Domäne, TCP-Ports, Kommentar.
- **Details** rechts: alle Adressen und Namen des gewählten Geräts, Rolle (Router, dieser Rechner), das gescannte Netz.
- **Eigene Namen und Kommentare** je Gerät (gespeichert nach MAC-Adresse, überleben DHCP-Wechsel).
- Spalten, die bei allen Geräten leer sind, werden ausgeblendet (abschaltbar).
- **Sechs Sprachen** (Deutsch, Englisch, Französisch, Spanisch, Polnisch, Russisch): automatische Erkennung der
  Systemsprache (`system`) oder fest gewählt in den Einstellungen (`de`, `en`, `fr`, `es`, `pl`, `ru`).
- Suche über alle Namen und Adressen, CSV-Export, Spaltenwahl, 17 Farbschemata, Tastenkürzel.
- Automatischer Scan beim Start (abschaltbar).

Ohne gewählten Teilbereich wird das Netz der Schnittstelle gescannt: ab /22 ganz, größere Netze im /24 um die eigene
Adresse; ein Teilbereich hat höchstens 1024 Adressen.
Alle Abfragen bleiben im lokalen Netz.

## Plattformen

Der Scan läuft vorerst unter **macOS**. Beim ersten Scan fragt macOS nach der Freigabe „Lokales Netzwerk“; ohne sie
gibt das System die ARP-Tabelle nicht heraus (dann fehlen MAC-Adressen und Hersteller – die App sagt das). Die
Freigabe lässt sich unter Systemeinstellungen → Datenschutz & Sicherheit → Lokales Netzwerk nachholen. Ohne sie
antworten nur der Router und der eigene Mac. Selbst gebaute Bundles sind ad hoc signiert: Nach jedem neuen Build
fragt macOS erneut.

## Entwicklung

Voraussetzungen: Node ≥ 22, pnpm 12, Rust stable.

| Zweck | Befehl |
|---|---|
| App starten | `pnpm tauri:dev` |
| Nur Oberfläche im Browser (ohne Scan) | `pnpm start` |
| Alle Prüfungen | `pnpm check` |
| Echter Scan als Test | `cargo test --manifest-path src-tauri/Cargo.toml --lib real_scan -- --ignored --nocapture` |
| Build macOS | `pnpm tauri:build:mac` |

Aufbau und Entscheidungen: [docs/de/architecture.md](docs/de/architecture.md), Farbschemata: [docs/de/themes.md](docs/de/themes.md), Arbeitsweise: [CLAUDE.md](CLAUDE.md).

## Lizenz

MIT – Drittanbieter-Software siehe [NOTICE.md](NOTICE.md).
