//! The system's ARP table (IPv4 neighbours) and the MAC vendor list of Nmap.
//!
//! Without root rights Nmap cannot send ARP requests, so a scan of the local network reports
//! neither MAC addresses nor vendors, and devices that do not answer on TCP 80/443 look offline.
//! While Nmap probes every address, the operating system resolves them by ARP anyway; its table
//! holds what the devices answered. [`enrich`] adds that to the scan result.
//!
//! Reading the table needs no rights: macOS/BSD `arp -an`, Windows `arp -a`, Linux
//! `/proc/net/arp`. The parsers are pure; [`read_system`] does the I/O.

use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::models::scanner::ScanHost;
use crate::services::process_manager::{ProcessManager, ProcessSpec};

/// `reason` of a host that only the ARP table shows.
pub const ARP_REASON: &str = "arp-cache";

const ARP_LIMIT: Duration = Duration::from_secs(5);

/// One complete entry of the ARP table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Neighbor {
    pub ip: Ipv4Addr,
    /// `AA:BB:CC:00:11:22`, as Nmap writes it.
    pub mac: String,
}

/// `0:1a:2B:3:4:5`, `00-1A-2B-03-04-05` → `00:1A:2B:03:04:05`. Broadcast, multicast and the empty
/// address of an unresolved entry are no device.
pub fn normalize_mac(raw: &str) -> Option<String> {
    let parts: Vec<&str> = raw.split([':', '-']).collect();
    if parts.len() != 6 {
        return None;
    }
    let mut bytes = [0u8; 6];
    for (byte, part) in bytes.iter_mut().zip(&parts) {
        if part.is_empty() || part.len() > 2 {
            return None;
        }
        *byte = u8::from_str_radix(part, 16).ok()?;
    }
    if bytes == [0; 6] || bytes[0] & 1 == 1 {
        return None;
    }
    Some(
        bytes
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<Vec<_>>()
            .join(":"),
    )
}

/// The entries of an ARP listing. One line is one entry; its first IPv4 address and its first MAC
/// address count, so the same parser reads macOS/BSD `arp -an`
/// (`? (192.168.1.1) at dc:39:6f:4c:f5:4c on en0 ifscope [ethernet]`), Windows `arp -a`
/// (`  192.168.1.1   dc-39-6f-4c-f5-4c   dynamic`, any language) and Linux `/proc/net/arp`
/// (`192.168.1.1  0x1  0x2  dc:39:6f:4c:f5:4c  *  eth0`). Unresolved entries are left out.
pub fn parse_table(text: &str) -> Vec<Neighbor> {
    let mut out: Vec<Neighbor> = Vec::new();
    for line in text.lines() {
        if line.contains("incomplete") {
            continue;
        }
        let mut ip = None;
        let mut mac = None;
        for token in line.split_whitespace() {
            let token = token.trim_matches(|c: char| matches!(c, '(' | ')' | '[' | ']'));
            if ip.is_none() {
                if let Ok(addr) = token.parse::<Ipv4Addr>() {
                    ip = Some(addr);
                    continue;
                }
            }
            if mac.is_none() {
                mac = normalize_mac(token);
            }
        }
        if let (Some(ip), Some(mac)) = (ip, mac) {
            if ip.is_unspecified() || ip.is_broadcast() || ip.is_multicast() {
                continue;
            }
            // an address on two interfaces (Wi-Fi and cable) counts once
            if !out.iter().any(|n| n.ip == ip) {
                out.push(Neighbor { ip, mac });
            }
        }
    }
    out
}

/// Nmap's `nmap-mac-prefixes`: OUIs (6 hex digits) and the longer MA-M (7) and MA-S (9) blocks.
#[derive(Debug, Default)]
pub struct VendorDb {
    prefixes: HashMap<String, String>,
}

impl VendorDb {
    /// `DC396F AVM Audiovisuelles Marketing und Computersysteme GmbH`; `#` starts a comment.
    pub fn parse(text: &str) -> Self {
        let mut prefixes = HashMap::new();
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let Some((prefix, vendor)) = line.split_once(char::is_whitespace) else {
                continue;
            };
            let vendor = vendor.trim();
            if (6..=9).contains(&prefix.len())
                && prefix.chars().all(|c| c.is_ascii_hexdigit())
                && !vendor.is_empty()
            {
                prefixes.insert(prefix.to_ascii_uppercase(), vendor.to_owned());
            }
        }
        Self { prefixes }
    }

    /// Reads the file next to Nmap's other data; `None` when there is none.
    pub fn find(candidates: &[PathBuf]) -> Option<Self> {
        candidates
            .iter()
            .map(|d| d.join("nmap-mac-prefixes"))
            .find(|f| f.is_file())
            .and_then(|f| std::fs::read_to_string(f).ok())
            .map(|text| Self::parse(&text))
            .filter(|db| !db.prefixes.is_empty())
    }

    /// The vendor of the longest matching block. Locally administered (random) addresses, such as
    /// the private Wi-Fi addresses of phones, have none.
    pub fn lookup(&self, mac: &str) -> Option<&str> {
        let hex: String = mac.chars().filter(char::is_ascii_hexdigit).collect();
        let hex = hex.to_ascii_uppercase();
        if hex.len() != 12 {
            return None;
        }
        let first = u8::from_str_radix(&hex[..2], 16).ok()?;
        if first & 0b10 != 0 {
            return None;
        }
        [9, 7, 6]
            .iter()
            .find_map(|&n| self.prefixes.get(&hex[..n]))
            .map(String::as_str)
    }
}

/// What the ARP table added to a scan.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Enriched {
    /// Hosts Nmap found that got their MAC address from the table.
    pub macs: usize,
    /// Hosts Nmap reported without answer that the table shows (now `up`, reason [`ARP_REASON`]).
    pub hosts: usize,
}

/// Adds MAC addresses and vendors from the ARP table to the hosts of a scan.
///
/// A host without answer only becomes `up` when Nmap did not do ARP itself (no host has a MAC of
/// Nmap's): then Nmap probed it, and the table holds the answer the device gave the system. When
/// Nmap ran with rights, its own ARP result stands and an old table entry must not overrule it.
/// Only hosts Nmap reported count, so nothing outside the scanned targets is added.
pub fn enrich(hosts: &mut [ScanHost], table: &[Neighbor], vendors: Option<&VendorDb>) -> Enriched {
    let mut out = Enriched::default();
    if table.is_empty() {
        return out;
    }
    let by_ip: HashMap<Ipv4Addr, &str> = table.iter().map(|n| (n.ip, n.mac.as_str())).collect();
    let nmap_did_arp = hosts.iter().any(|h| h.mac.is_some());
    for host in hosts.iter_mut() {
        if host.mac.is_some() {
            continue;
        }
        let Some(mac) = host
            .ip
            .as_deref()
            .and_then(|ip| ip.parse::<Ipv4Addr>().ok())
            .and_then(|ip| by_ip.get(&ip))
        else {
            continue;
        };
        let up = host.status == "up";
        if !up && nmap_did_arp {
            continue;
        }
        host.mac = Some((*mac).to_owned());
        if host.vendor.is_none() {
            host.vendor = vendors.and_then(|v| v.lookup(mac)).map(str::to_owned);
        }
        if up {
            out.macs += 1;
        } else {
            host.status = "up".into();
            host.reason = Some(ARP_REASON.into());
            out.hosts += 1;
        }
    }
    out
}

/// The ARP table as the system gave it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SystemTable {
    pub neighbors: Vec<Neighbor>,
    /// macOS answered with an empty table: it hides the link-layer addresses from apps that lack
    /// the "Local Network" permission (Privacy & Security), and does not say so.
    pub hidden: bool,
}

/// The ARP table of this computer; empty when it cannot be read (nothing then is added).
pub async fn read_system(processes: &ProcessManager) -> SystemTable {
    if cfg!(target_os = "linux") {
        let text = tokio::fs::read_to_string("/proc/net/arp")
            .await
            .unwrap_or_default();
        return SystemTable {
            neighbors: parse_table(&text),
            hidden: false,
        };
    }
    let Some(program) = arp_program() else {
        return SystemTable::default();
    };
    let args = if cfg!(windows) { "-a" } else { "-an" };
    let spec = ProcessSpec {
        tool: "arp".into(),
        label: "ARP-Tabelle lesen".into(),
        program,
        args: vec![args.to_owned()],
        env: vec![("LC_ALL".into(), "C".into())],
        observe_only: false,
        no_restart: true,
    };
    match processes.run_capture(spec, ARP_LIMIT).await {
        Ok(captured) => SystemTable {
            neighbors: parse_table(&captured.stdout),
            hidden: cfg!(target_os = "macos")
                && captured.info.exit_code == Some(0)
                && captured.stdout.trim().is_empty(),
        },
        Err(e) => {
            log::warn!("ARP table not read: {e}");
            SystemTable::default()
        }
    }
}

/// The system's `arp`, by absolute path only.
fn arp_program() -> Option<PathBuf> {
    let candidates: Vec<PathBuf> = if cfg!(windows) {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        vec![Path::new(&root).join("System32").join("ARP.EXE")]
    } else {
        vec!["/usr/sbin/arp".into(), "/sbin/arp".into()]
    };
    candidates.into_iter().find(|p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(ip: &str, status: &str) -> ScanHost {
        ScanHost {
            id: 0,
            ip: Some(ip.into()),
            ipv6: None,
            hostname: None,
            status: status.into(),
            reason: Some(
                if status == "up" {
                    "syn-ack"
                } else {
                    "no-response"
                }
                .into(),
            ),
            mac: None,
            vendor: None,
            os_name: None,
            os_version: None,
            os_accuracy: None,
            device_type: None,
            segment: None,
            open_port_count: 0,
            last_seen: 0,
            ports: Vec::new(),
            os_matches: Vec::new(),
            scripts: Vec::new(),
            trace: Vec::new(),
        }
    }

    fn vendors() -> VendorDb {
        VendorDb::parse(
            "# comment\nDC396F AVM Audiovisuelles Marketing und Computersysteme GmbH\n\
             98FA9B LCFC(Hefei) Electronics Technology\n001BC5 Short Block Owner\n\
             001BC5001 OpenRB.com, Direct SIA\n0055DA1 KoolPOS\nXYZ broken\n",
        )
    }

    #[test]
    fn normalizes_macs_and_refuses_what_is_no_device() {
        assert_eq!(
            normalize_mac("52:6:a9:3e:c7:6f").as_deref(),
            Some("52:06:A9:3E:C7:6F")
        );
        assert_eq!(
            normalize_mac("dc-39-6f-4c-f5-4c").as_deref(),
            Some("DC:39:6F:4C:F5:4C")
        );
        assert_eq!(normalize_mac("ff:ff:ff:ff:ff:ff"), None);
        assert_eq!(normalize_mac("01:00:5e:00:00:fb"), None);
        assert_eq!(normalize_mac("00:00:00:00:00:00"), None);
        assert_eq!(normalize_mac("dc:39:6f:4c:f5"), None);
        assert_eq!(normalize_mac("dc:39:6f:4c:f5:4cc"), None);
        assert_eq!(normalize_mac("192.168.1.1"), None);
    }

    #[test]
    fn reads_the_bsd_listing() {
        let text =
            "? (192.168.64.1) at f2:2f:4b:31:62:64 on bridge100 ifscope permanent [bridge]\n\
            ? (192.168.64.255) at ff:ff:ff:ff:ff:ff on bridge100 ifscope [bridge]\n\
            ? (192.168.178.1) at dc:39:6f:4c:f5:4c on en0 ifscope [ethernet]\n\
            ? (192.168.178.2) at (incomplete) on en0 ifscope [ethernet]\n\
            fritz.box (192.168.178.4) at 98:fa:9b:34:a2:b3 on en0 ifscope [ethernet]\n\
            ? (224.0.0.251) at 1:0:5e:0:0:fb on en0 ifscope permanent [ethernet]\n\
            ? (192.168.178.1) at dc:39:6f:4c:f5:4c on en1 ifscope [ethernet]\n";
        let table = parse_table(text);
        let ips: Vec<String> = table.iter().map(|n| n.ip.to_string()).collect();
        assert_eq!(ips, ["192.168.64.1", "192.168.178.1", "192.168.178.4"]);
        assert_eq!(table[1].mac, "DC:39:6F:4C:F5:4C");
    }

    #[test]
    fn reads_windows_and_linux_listings() {
        let windows = "\r\nSchnittstelle: 192.168.178.20 --- 0x7\r\n  Internetadresse      \
            Physische Adresse     Typ\r\n  192.168.178.1         dc-39-6f-4c-f5-4c     dynamisch\r\n  \
            192.168.178.255       ff-ff-ff-ff-ff-ff     statisch\r\n";
        let table = parse_table(windows);
        assert_eq!(table.len(), 1);
        assert_eq!(table[0].ip, Ipv4Addr::new(192, 168, 178, 1));

        let linux =
            "IP address       HW type     Flags       HW address            Mask     Device\n\
            192.168.1.1      0x1         0x2         dc:39:6f:4c:f5:4c     *        eth0\n\
            192.168.1.9      0x1         0x0         00:00:00:00:00:00     *        eth0\n";
        let table = parse_table(linux);
        assert_eq!(table.len(), 1);
        assert_eq!(table[0].mac, "DC:39:6F:4C:F5:4C");
    }

    #[test]
    fn finds_the_vendor_of_the_longest_block() {
        let db = vendors();
        assert_eq!(
            db.lookup("DC:39:6F:4C:F5:4C"),
            Some("AVM Audiovisuelles Marketing und Computersysteme GmbH")
        );
        assert_eq!(
            db.lookup("00:1B:C5:00:1F:00"),
            Some("OpenRB.com, Direct SIA")
        );
        assert_eq!(db.lookup("00:1B:C5:FF:00:00"), Some("Short Block Owner"));
        assert_eq!(db.lookup("00:55:DA:1F:00:00"), Some("KoolPOS"));
        // random (locally administered) address of a phone
        assert_eq!(db.lookup("DE:39:6F:4C:F5:4C"), None);
        assert_eq!(db.lookup("AA:BB:CC:00:11:22"), None);
    }

    #[test]
    fn adds_macs_and_hosts_that_only_answered_arp() {
        let table = parse_table(
            "? (192.168.178.1) at dc:39:6f:4c:f5:4c on en0\n\
             ? (192.168.178.4) at 98:fa:9b:34:a2:b3 on en0\n\
             ? (192.168.178.99) at 98:fa:9b:00:00:01 on en0\n",
        );
        let mut hosts = vec![
            host("192.168.178.1", "up"),
            host("192.168.178.4", "down"),
            host("192.168.178.5", "down"),
        ];
        let db = vendors();
        let added = enrich(&mut hosts, &table, Some(&db));
        assert_eq!(added, Enriched { macs: 1, hosts: 1 });
        assert_eq!(hosts[0].mac.as_deref(), Some("DC:39:6F:4C:F5:4C"));
        assert_eq!(hosts[0].reason.as_deref(), Some("syn-ack"));
        assert!(hosts[0].vendor.as_deref().unwrap().starts_with("AVM"));
        assert_eq!(hosts[1].status, "up");
        assert_eq!(hosts[1].reason.as_deref(), Some(ARP_REASON));
        assert_eq!(hosts[2].status, "down");
        assert_eq!(hosts[2].mac, None);
        // .99 was not scanned: nothing is added for it
        assert_eq!(hosts.len(), 3);
    }

    #[test]
    fn nmaps_own_arp_result_stands() {
        let table = parse_table(
            "? (192.168.178.4) at 98:fa:9b:34:a2:b3 on en0\n\
             ? (192.168.178.7) at 98:fa:9b:34:a2:b7 on en0\n",
        );
        let mut hosts = vec![
            host("192.168.178.1", "up"),
            host("192.168.178.4", "down"),
            host("192.168.178.7", "up"),
        ];
        hosts[0].mac = Some("DC:39:6F:4C:F5:4C".into());
        hosts[0].vendor = Some("AVM GmbH".into());
        let added = enrich(&mut hosts, &table, None);
        assert_eq!(added, Enriched { macs: 1, hosts: 0 });
        assert_eq!(hosts[0].vendor.as_deref(), Some("AVM GmbH"));
        assert_eq!(hosts[1].status, "down");
        assert_eq!(hosts[2].mac.as_deref(), Some("98:FA:9B:34:A2:B7"));
        assert_eq!(hosts[2].vendor, None);
    }

    /// Reads this computer's table and Nmap's vendor list (`cargo test -- --ignored`). On macOS a
    /// test binary often lacks the "Local Network" permission: then the table is `hidden`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "reads the real ARP table"]
    async fn real_table_and_vendor_list() {
        let recorder = std::sync::Arc::new(crate::services::testing::Recorder::default());
        let table = read_system(&ProcessManager::new(recorder)).await;
        let db = VendorDb::find(&crate::services::nmap_scripts::data_dir_candidates(None));
        println!("hidden: {}", table.hidden);
        for n in &table.neighbors {
            let vendor = db.as_ref().and_then(|d| d.lookup(&n.mac));
            println!("{} {} {}", n.ip, n.mac, vendor.unwrap_or("–"));
        }
        assert!(!table.neighbors.is_empty() || table.hidden);
        assert!(db.is_some());
    }

    #[test]
    fn an_empty_table_changes_nothing() {
        let mut hosts = vec![host("192.168.178.4", "down")];
        assert_eq!(enrich(&mut hosts, &[], None), Enriched::default());
        assert_eq!(hosts[0].status, "down");
    }
}
