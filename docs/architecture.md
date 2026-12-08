> **[English](architecture.md)** · [Deutsch](de/architecture.md) · [Français](fr/architecture.md) · [Español](es/architecture.md) · [Polski](pl/architecture.md) · [Русский](ru/architecture.md)

# Architecture

Network Commander is a desktop LAN scanner: a single main view with a device list, details pane, and status bar, plus
the scan dialog (interface, subrange) and Settings.

## Layers

```
Angular (src/app)                      Rust (src-tauri/src)
  features/lan/lan.page  ─┐              commands/  (thin, Tauri-aware)
  features/lan/lan.store ─┼─ BackendApi ─► lan.rs, settings.rs, system.rs, files.rs
  core/settings          ─┘   (invoke)       │
                    ◄── lan://state ──────── services/  (no Tauri)
                         (listen)              lan/ (scan), neighbors, exec, settings_store
```

- Only `core/backend/call.ts` calls `invoke()` and only `core/backend/events.ts` calls `listen()`; everything else
  goes through `BackendApi` (tests: `src/testing/fake-backend-api.ts`).
- Only `lib.rs` and `commands/` know about Tauri; services report updates through the `Notifier` trait (tests:
  `Recorder`).

## Commands

| Command | Purpose |
|---|---|
| `system_info` | Version, OS, settings path, `scanSupported`, `locale` (system language) |
| `set_language` | Language for backend messages (errors, hints, labels): `de`, `en`, `fr`, `es`, `pl`, `ru` |
| `set_window_chrome` | Applies the colour scheme to the window frame and shows the window |
| `settings_load`, `settings_save` | Settings as a single JSON object (`<app-data>/settings.json`, ≤ 1 MiB, atomic) |
| `file_save_text` | CSV export: native save dialog — the file path never comes from the frontend |
| `lan_interfaces` | Interfaces with IPv4: system name (`networksetup`), MAC, mask, gateway, default range |
| `lan_scan_start` | `LanScanOptions`: interface, subrange (validated), TCP ports, `extraPorts` (learned), `keep` (live round) |
| `lan_scan_stop`, `lan_scan_clear`, `lan_scan_state` | Stop scan, clear results, read current state |
| `lan_port_scan_start` | Port scan for a device in the list: `PortScanSpec` (`common` with `top` and `extra`, `all`, `list`) |
| `lan_port_scan_stop`, `lan_port_scan_state` | Stop port scan, read current state |

Event: `lan://state` — the full `LanScanState`, throttled to at most once every 120 ms (always emitted during
discovery so progress stays smooth). `scanId` increments monotonically; the frontend discards states from older scans.

Event: `lan://ports` — the full `PortScanState` (device, label, done/total, open ports), throttled to at most once
every 150 ms; also carries its own `scanId`.

## Scan Lifecycle (`services/lan/mod.rs`)

1. **Network**: interface from Settings, falling back to the default route (`route -n get default`), then the first
   available interface. Range: the chosen subrange (within the interface's subnet, ≤ 1,024 addresses,
   `network::check_range`), otherwise the full subnet up to `/22` or the `/24` around this computer's address
   (`network::scan_range`). With `keep` (Live Scan), devices on the same network remain and are updated in place.
2. **Discovery (2.6 s)**: a task sends ICMP Echo to every address (rounds at 0, 800, and 1,600 ms; later rounds only
   target silent hosts) plus a UDP datagram to port 9 so the OS still resolves ARP even without an ICMP socket. The
   main task reads replies and polls the ARP table every 400 ms (macOS: in-process routing sysctl, `route_dump.rs`).
   Each newly discovered device immediately triggers its name lookups.
3. **Names** per device (at most 48 concurrent, 1.5 s timeout each): PTR via the resolver (first IPv4 `nameserver` in
   `/etc/resolv.conf`, otherwise the gateway), PTR via unicast mDNS to `<ip>:5353`, and NetBIOS Node Status to
   `<ip>:137`. Priority: DNS > mDNS > NetBIOS. When `ports` is enabled: TCP connect to 22 common ports (`ports.rs`,
   ≤ 96 concurrent, 800 ms), once per device.
4. **IPv6**: ICMPv6 Echo to `ff02::1` from each local address, followed by reading the NDP table (same sysctl) and
   matching entries by MAC address.
5. Finish: phase `done`; `stop` aborts the task — `JoinSet`s cleanly tear down all subtasks and sockets.

## Per-Device Port Scan (`services/lan/portscan.rs`)

TCP connect to each port in the list with 128 concurrent workers (a worker pool sharing an atomic index), 700 ms per
port, without root. “The N most common ports” takes the top N entries from `nmap_ports.rs` (derived from Nmap's
`nmap-services`, all TCP entries with frequency > 0 ordered by frequency; license see [NOTICE.md](../NOTICE.md)).
Scanning all 65,535 ports on a single device takes about 3.5 minutes. Starting a new port scan cancels any running
one; on completion, discovered ports are merged into the device's `openPorts`.

ICMP uses datagram sockets (`socket2`, wrapped as a Tokio `UdpSocket`), which require no root privileges on macOS.
macOS returns IPv4 replies with the IP header attached whereas Linux omits it; `icmp::parse_echo_reply` handles both
and identifies its own replies via the payload.

## Security

- No shell invocation: `exec::run` launches only absolute paths with an explicit argument list, `LC_ALL=C`,
  `kill_on_drop`, a timeout, and a 4 MiB output cap. Only the system binaries `route`, `ifconfig`, and `networksetup`
  are executed.
- Untrusted network data (hostnames, NetBIOS names) is rendered strictly as text (`textContent`, Angular
  interpolation); the DNS and NetBIOS parsers are tested against truncated packets and pointer compression loops.
- CSV export neutralizes spreadsheet formulas (prefixes `'` before `= + - @`).
- Strict CSP without `unsafe-eval`; the window capability only permits listening for events (`capabilities/default.json`).
- Zero outbound internet requests.

## Frontend

- `features/lan/lan-logic.ts`: rows (`DeviceRow`), stable key (MAC > IPv4 > IPv6), search, sorting, formatting, CSV.
- `features/lan/device-table.ts`: GuiExpert Table; the model is built once per column set. When the set of devices is
  unchanged, `TableApi.updateCells` updates only modified cells (CSS class `cell-updated`, briefly flashing) and the
  “Changed” timestamp cell; when devices arrive or leave, it runs `setRows` + `reSort` + restores selection and focus
  by key, calling `repaintHard` when the row count changes.
- `core/i18n`: `I18n.t()` holds all UI strings in six languages (`messages.de.ts`, `messages.en.ts`, `messages.fr.ts`,
  `messages.es.ts`, `messages.pl.ts`, `messages.ru.ts`); the active language comes from Settings (`de`, `en`, `fr`,
  `es`, `pl`, `ru`) or automatic system locale detection (`system`), keeping `<html lang>` and the backend
  (`set_language`) in sync.
- `features/lan/lan.store.ts`: reactive state, interfaces, options derived from Settings, start/stop/clear, live loop
  (next round starts 5 s after the previous one finishes), error messages.
- `features/lan/port-scan-dialog.ts` + `port-scan-logic.ts`: N most common ports, all ports, or a custom list
  (matching Rust's validation rules); the “Port Scan ▾” menu with progress and results lives in `device-detail.ts`.
- `features/lan/scan-setup-dialog.ts` + `scan-setup-logic.ts`: interface with name, MAC, IP/mask, gateway; From/To
  subrange with the same validation rules as Rust; saved ranges (save, delete, reset).
- Settings (`core/settings`): colour scheme, details pane (open, width), scan on start, interface, subrange, saved
  ranges, check ports, scan mode (one-time/live), port scan (mode, count, list), learned ports, language, hidden and
  empty columns, custom names/comments. `mergeSettings` sanitizes any unknown or malformed values.
