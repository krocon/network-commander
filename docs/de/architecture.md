> [English](../architecture.md) · **[Deutsch](architecture.md)** · [Français](../fr/architecture.md) · [Español](../es/architecture.md) · [Polski](../pl/architecture.md) · [Русский](../ru/architecture.md)

# Architektur

Network Commander ist ein LAN-Scanner: eine Seite mit Geräteliste, Details und Statuszeile, dazu der Scan-Dialog
(Schnittstelle, Teilbereich) und die Einstellungen.

## Schichten

```
Angular (src/app)                      Rust (src-tauri/src)
  features/lan/lan.page  ─┐              commands/  (dünn, kennen Tauri)
  features/lan/lan.store ─┼─ BackendApi ─► lan.rs, settings.rs, system.rs, files.rs
  core/settings          ─┘   (invoke)       │
                    ◄── lan://state ──────── services/  (ohne Tauri)
                         (listen)              lan/ (Scan), neighbors, exec, settings_store
```

- Nur `core/backend/call.ts` ruft `invoke()`, nur `core/backend/events.ts` ruft `listen()`; alles andere geht über
  `BackendApi` (Tests: `src/testing/fake-backend-api.ts`).
- Nur `lib.rs` und `commands/` kennen Tauri; Dienste melden über den Trait `Notifier` (Tests: `Recorder`).

## Commands

| Command | Zweck |
|---|---|
| `system_info` | Version, System, Pfad der Einstellungen, `scanSupported`, `locale` (Sprache des Systems) |
| `set_language` | Sprache der Meldungen des Backends (Fehler, Hinweise, Beschriftungen): `de`, `en`, `fr`, `es`, `pl`, `ru` |
| `set_window_chrome` | Fensterrahmen in den Farben des Schemas, zeigt das Fenster |
| `settings_load`, `settings_save` | Einstellungen als ein JSON-Objekt (`<app-data>/settings.json`, ≤ 1 MiB, atomar) |
| `file_save_text` | CSV-Export: nativer Speichern-Dialog, der Pfad kommt nie aus dem Frontend |
| `lan_interfaces` | Schnittstellen mit IPv4: Name des Systems (`networksetup`), MAC, Maske, Gateway, Standardbereich |
| `lan_scan_start` | `LanScanOptions`: Schnittstelle, Teilbereich (geprüft), TCP-Ports, `extraPorts` (gelernte), `keep` (Live-Runde) |
| `lan_scan_stop`, `lan_scan_clear`, `lan_scan_state` | Scan anhalten, leeren, Zustand lesen |
| `lan_port_scan_start` | Port-Scan eines Geräts der Liste: `PortScanSpec` (`common` mit `top` und `extra`, `all`, `list`) |
| `lan_port_scan_stop`, `lan_port_scan_state` | Port-Scan anhalten, Zustand lesen |

Event: `lan://state` – der ganze `LanScanState`, höchstens alle 120 ms (während der Suche immer, wegen des
Fortschritts). `scanId` zählt hoch; das Frontend verwirft Zustände älterer Scans.

Event: `lan://ports` – der ganze `PortScanState` (Gerät, Beschreibung, erledigt/gesamt, offene Ports), höchstens
alle 150 ms; ebenfalls mit eigener `scanId`.

## Ablauf eines Scans (`services/lan/mod.rs`)

1. **Netz**: Schnittstelle aus der Einstellung, sonst die der Standard-Route (`route -n get default`), sonst die erste.
   Bereich: der gewählte Teilbereich (im Netz der Schnittstelle, ≤ 1024 Adressen, `network::check_range`), sonst ab
   /22 das ganze Netz, sonst das /24 um die eigene Adresse (`network::scan_range`). Mit `keep` (Live-Scan) bleiben die
   Geräte desselben Netzes und werden aktualisiert.
2. **Suche (2,6 s)**: ein Task sendet ICMP-Echo an jede Adresse (Runden bei 0, 800, 1600 ms; spätere nur an die
   stillen) und ein UDP-Datagramm an Port 9, damit das System auch ohne ICMP-Socket per ARP auflöst. Der Haupt-Task
   liest Antworten und alle 400 ms die ARP-Tabelle (macOS: Routing-Sysctl im eigenen Prozess, `route_dump.rs`). Jedes neue Gerät startet sofort seine Namensabfragen.
3. **Namen** je Gerät (höchstens 48 gleichzeitig, je 1,5 s): PTR beim Resolver (erste IPv4-`nameserver` aus
   `/etc/resolv.conf`, sonst Gateway), PTR per mDNS-Unicast an `<ip>:5353`, NetBIOS-Node-Status an `<ip>:137`.
   Bester Name: DNS > mDNS > NetBIOS. Mit `ports`: TCP-Connect auf 22 gängige Ports (`ports.rs`, ≤ 96 gleichzeitig,
   800 ms), je Gerät einmal.
4. **IPv6**: ICMPv6-Echo an `ff02::1` von jeder eigenen Adresse; danach die NDP-Tabelle (gleicher Sysctl), Zuordnung über die MAC.
5. Ende: Phase `done`; `stop` bricht den Task ab – `JoinSet`s räumen alle Unter-Tasks und Sockets weg.

## Port-Scan eines Geräts (`services/lan/portscan.rs`)

TCP-Connect auf jeden Port der Liste, 128 gleichzeitig (eine Worker-Gruppe über einen gemeinsamen Index), 700 ms
je Port, ohne Root. „Die N häufigsten Ports“ nimmt die ersten N der Rangliste `nmap_ports.rs` (aus Nmaps
`nmap-services`, alle TCP-Einträge mit Häufigkeit > 0, nach Häufigkeit; Lizenz siehe [NOTICE.md](../../NOTICE.md)). Alle 65535 Ports
dauern bei einem Gerät etwa 3,5 Minuten. Ein neuer Port-Scan beendet den laufenden; am Ende kommen die gefundenen
Ports zu `openPorts` des Geräts.

ICMP läuft über Datagram-Sockets (`socket2`, als tokio-`UdpSocket`): unter macOS ohne Root. macOS liefert IPv4-Antworten
mit IP-Kopf, Linux ohne; `icmp::parse_echo_reply` liest beides und erkennt eigene Antworten an der Nutzlast.

## Sicherheit

- Kein Shell-Aufruf: `exec::run` startet nur absolute Pfade mit Argumentliste, `LC_ALL=C`, `kill_on_drop`, Zeitlimit,
  höchstens 4 MiB Ausgabe. Gestartet werden nur `route`, `ifconfig`, `networksetup` des Systems.
- Fremddaten (Namen aus dem Netz) werden nur als Text gezeigt (`textContent`, Angular-Interpolation), DNS- und
  NetBIOS-Parser sind gegen abgeschnittene Pakete und Zeiger-Schleifen getestet.
- CSV-Export entschärft Formeln (`'` vor `= + - @`).
- CSP ohne `unsafe-eval`; das Fenster darf nur Events hören (`capabilities/default.json`).
- Keine Abfrage ins Internet.

## Frontend

- `features/lan/lan-logic.ts`: Zeilen (`DeviceRow`), Schlüssel (MAC > IPv4 > IPv6), Suche, Sortierung, Texte, CSV.
- `features/lan/device-table.ts`: GuiExpert Table; das Modell entsteht einmal je Spaltensatz. Sind es dieselben
  Geräte, schreibt `TableApi.updateCells` nur die geänderten Zellen (Klasse `cell-updated`, blitzt einmal) und die
  Zeitstempel-Zelle „Geändert“; kommen oder gehen Geräte, `setRows` + `reSort` + Auswahl und Fokus nach Schlüssel,
  bei anderer Zeilenzahl `repaintHard`.
- `core/i18n`: `I18n.t()` hält alle Texte in sechs Sprachen (`messages.de.ts`, `messages.en.ts`, `messages.fr.ts`,
  `messages.es.ts`, `messages.pl.ts`, `messages.ru.ts`), die Sprache kommt aus der Einstellung (`de`, `en`, `fr`, `es`,
  `pl`, `ru`) oder per automatischer Erkennung vom System (`system`); `<html lang>` und das Backend (`set_language`)
  folgen ihr.
- `features/lan/lan.store.ts`: Zustand, Schnittstellen, Optionen aus den Einstellungen, Start/Stopp/Leeren,
  Live-Schleife (nächste Runde 5 s nach dem Ende der letzten), Fehlertexte.
- `features/lan/port-scan-dialog.ts` + `port-scan-logic.ts`: die N häufigsten Ports, alle Ports oder eine Liste
  (gleiche Regeln wie Rust); das Menü „Port-Scan ▾“ mit Fortschritt und Ergebnis sitzt in `device-detail.ts`.
- `features/lan/scan-setup-dialog.ts` + `scan-setup-logic.ts`: Schnittstelle mit Name, MAC, IP/Maske, Gateway;
  Teilbereich Von/Bis mit denselben Regeln wie Rust, gespeicherte Bereiche (Speichern, Löschen, Zurücksetzen).
- Einstellungen (`core/settings`): Schema, Details (offen, Breite), Autostart, Schnittstelle, Teilbereich,
  gespeicherte Bereiche, Ports prüfen, Scan-Art (einmalig/live), Port-Scan (Art, Anzahl, Liste), gelernte Ports,
  Sprache, ausgeblendete und leere Spalten, eigene Namen/Kommentare. `mergeSettings` repariert alles Unbekannte.
