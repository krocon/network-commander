> **[English](README.md)** · [Deutsch](README-de.md) · [Français](README-fr.md) · [Español](README-es.md) · [Polski](README-pl.md) · [Русский](README-ru.md)

# Network Commander

A fast, straightforward LAN scanner for the desktop: one click, and within a few seconds every device on the local
network appears in a clean table — with IPv4 and IPv6 addresses, MAC address, vendor, hostnames, and ping status.
Built with Tauri 2 + Angular 22 + Rust, requiring no root privileges, no external tools, and no cloud.

## Features

- **Scan in seconds**: sends ICMP Echo requests to every address on the subnet (three rounds to catch quiet devices)
  while reading the system ARP table in parallel, so hosts whose firewall drops ping still show up. A `/24` completes
  in roughly 4 s.
- **Names from three sources**: reverse DNS against the router (which knows its DHCP leases), reverse mDNS directly
  against the device (Bonjour: iPhones, Macs, Shellys, Sonos …), and NetBIOS (Windows, NAS, Samba) including workgroup.
- **Vendor lookup** built in from the IEEE registries (MA-L, MA-M, MA-S); private (randomized) MAC addresses are
  flagged accordingly.
- **IPv6**: sends ICMPv6 Echo to the all-nodes link-local multicast address (`ff02::1`) and maps addresses to devices
  via the NDP table; link-local and global addresses appear in separate columns. IPv6-only devices are shown too.
- **Open TCP ports** (22 common ports: SSH, HTTP(S), SMB, printers, AirPlay, Proxmox …), toggleable.
- **Per-device Port Scan** in the details pane (`⌘T`, configure with `⌘G`): the N most common TCP ports (ranked from
  Nmap), all 65,535 ports (about 3.5 minutes), or a custom list such as `80, 443, 1000-1100`, with live progress and
  stop control. Discovered open ports are remembered (“learned ports”): every regular scan checks them alongside the
  common ports, and “the N most common” includes them automatically; you can forget them in Settings.
- **One Time Scan or Live Scan** (menu on the start button): Live Scan repeats continuously while keeping the list
  intact — only changed cells are updated and briefly flash, and the “Changed” column shows when.
- **Scan dialog** (“Range”): shows each interface with name, MAC, IP/mask, and gateway; supports From/To subranges as
  well as saving and reusing ranges.
- LanScan-style columns: IPv4, IPv6 Local/Global, MAC, Hostname, Ping, Vendor, DNS Name, mDNS Name, SMB Name, SMB
  Domain, TCP Ports, Comments.
- **Details** pane on the right: all addresses and names of the selected device, role (Router, This computer), and the
  scanned network.
- **Custom names and comments** per device (stored by MAC address so they survive DHCP renewals).
- Columns that are empty across all devices are automatically hidden (toggleable).
- **Six languages** (English, German, French, Spanish, Polish, Russian): automatic system locale detection (`system`)
  or fixed selection in Settings (`de`, `en`, `fr`, `es`, `pl`, `ru`).
- Instant search across all names and addresses, CSV export, column picker, 17 colour schemes, keyboard shortcuts.
- Automatic scan on startup (toggleable).

Without a selected subrange, the interface's network is scanned in full up to `/22`, and larger networks scan the `/24`
around this computer's address; a custom subrange holds at most 1,024 addresses.
All queries stay strictly inside the local network.

## Platforms

Scanning currently runs on **macOS**. On the first scan, macOS asks for “Local Network” permission; without it the
system withholds the ARP table (meaning MAC addresses and vendors are missing — the app alerts you). You can grant it
later under System Settings → Privacy & Security → Local Network. Without this permission, only the router and your
own Mac respond. Self-built bundles are ad-hoc signed, so macOS prompts again after each new build.

## Development

Prerequisites: Node ≥ 22, pnpm 12, Rust stable.

| Purpose | Command |
|---|---|
| Run the desktop app | `pnpm tauri:dev` |
| Run UI only in browser (no scanning) | `pnpm start` |
| Run all checks | `pnpm check` |
| Run a real scan as a test | `cargo test --manifest-path src-tauri/Cargo.toml --lib real_scan -- --ignored --nocapture` |
| Build for macOS | `pnpm tauri:build:mac` |

Architecture and design decisions: [docs/architecture.md](docs/architecture.md), colour schemes: [docs/themes.md](docs/themes.md), workflow conventions: [CLAUDE.md](CLAUDE.md).

## License

MIT — for third-party software notices see [NOTICE.md](NOTICE.md).
