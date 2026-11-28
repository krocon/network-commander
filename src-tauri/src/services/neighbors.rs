//! The neighbour tables of the system (ARP for IPv4, NDP for IPv6) and MAC vendors.
//!
//! Probing an address makes the operating system resolve it; its tables then hold every device
//! that answered, even one whose firewall drops ping. Reading them needs no rights: macOS/BSD
//! `arp -an` and `ndp -an`. The parsers are pure; [`read_arp`] and [`read_ndp`] do the I/O.

use std::net::{Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use crate::services::exec;

const TABLE_LIMIT: Duration = Duration::from_secs(5);

/// One resolved IPv4 entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Neighbor {
    pub ip: Ipv4Addr,
    /// `AA:BB:CC:00:11:22`
    pub mac: String,
}

/// One resolved IPv6 entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Neighbor6 {
    pub ip: Ipv6Addr,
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
    // 02:00:00:00:00:00 is what macOS shows apps without the "Local Network" permission
    if bytes == [0; 6] || bytes == [2, 0, 0, 0, 0, 0] || bytes[0] & 1 == 1 {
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

/// A locally administered address (bit 1 of the first byte): the private Wi-Fi address of a phone
/// or a virtual machine. It belongs to no vendor.
pub fn is_random_mac(mac: &str) -> bool {
    u8::from_str_radix(mac.get(..2).unwrap_or("00"), 16).is_ok_and(|b| b & 0b10 != 0)
}

/// The vendor of a MAC address from the IEEE registries (the longest block wins: MA-S, MA-M,
/// MA-L). Random addresses have none.
pub fn vendor(mac: &str) -> Option<String> {
    let hex: String = mac
        .chars()
        .filter(char::is_ascii_hexdigit)
        .collect::<String>()
        .to_ascii_uppercase();
    if hex.len() != 12 || is_random_mac(&hex) {
        return None;
    }
    oui_data::lookup(&hex)
        .map(|record| record.organization().trim().to_owned())
        .filter(|name| !name.is_empty())
}

/// The entries of an ARP listing. One line is one entry; its first IPv4 address and its first MAC
/// address count, so the parser reads macOS/BSD `arp -an`
/// (`? (192.168.1.1) at dc:39:6f:4c:f5:4c on en0 ifscope [ethernet]`) as well as Linux
/// `/proc/net/arp`. Unresolved entries are left out.
pub fn parse_arp(text: &str) -> Vec<Neighbor> {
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

/// The entries of macOS/BSD `ndp -an` on `interface`:
/// `fe80::1%en0   dc:39:6f:4c:f5:4c   en0 23h59m58s S R`. Unresolved and multicast entries are
/// left out; the zone (`%en0`) is dropped.
pub fn parse_ndp(text: &str, interface: &str) -> Vec<Neighbor6> {
    let mut out: Vec<Neighbor6> = Vec::new();
    for line in text.lines() {
        let mut tokens = line.split_whitespace();
        let (Some(addr), Some(mac), Some(netif)) = (tokens.next(), tokens.next(), tokens.next())
        else {
            continue;
        };
        if netif != interface {
            continue;
        }
        let addr = addr.split('%').next().unwrap_or(addr);
        let (Ok(ip), Some(mac)) = (addr.parse::<Ipv6Addr>(), normalize_mac(mac)) else {
            continue;
        };
        if ip.is_multicast() || ip.is_unspecified() || ip.is_loopback() {
            continue;
        }
        if !out.iter().any(|n| n.ip == ip) {
            out.push(Neighbor6 { ip, mac });
        }
    }
    out
}

/// What reading the ARP table gave.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ArpTable {
    pub neighbors: Vec<Neighbor>,
    /// macOS answered with an empty table: it hides the link-layer addresses from apps that lack
    /// the "Local Network" permission (Privacy & Security), and does not say so.
    pub hidden: bool,
}

/// The ARP table of this computer; empty when it cannot be read.
pub async fn read_arp() -> ArpTable {
    if cfg!(target_os = "linux") {
        let text = tokio::fs::read_to_string("/proc/net/arp")
            .await
            .unwrap_or_default();
        return ArpTable {
            neighbors: parse_arp(&text),
            hidden: false,
        };
    }
    let Some(program) = exec::find_program(&["/usr/sbin/arp", "/sbin/arp"]) else {
        return ArpTable::default();
    };
    match exec::run(&program, &["-an"], TABLE_LIMIT).await {
        Ok(text) => ArpTable {
            hidden: cfg!(target_os = "macos") && text.trim().is_empty(),
            neighbors: parse_arp(&text),
        },
        Err(e) => {
            log::warn!("ARP table not read: {e}");
            ArpTable::default()
        }
    }
}

/// The IPv6 neighbours of this computer on `interface`; empty when they cannot be read.
pub async fn read_ndp(interface: &str) -> Vec<Neighbor6> {
    let Some(program) = exec::find_program(&["/usr/sbin/ndp", "/sbin/ndp"]) else {
        return Vec::new();
    };
    match exec::run(&program, &["-an"], TABLE_LIMIT).await {
        Ok(text) => parse_ndp(&text, interface),
        Err(e) => {
            log::warn!("NDP table not read: {e}");
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(normalize_mac("02:00:00:00:00:00"), None);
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
        let table = parse_arp(text);
        let ips: Vec<String> = table.iter().map(|n| n.ip.to_string()).collect();
        assert_eq!(ips, ["192.168.64.1", "192.168.178.1", "192.168.178.4"]);
        assert_eq!(table[1].mac, "DC:39:6F:4C:F5:4C");
    }

    #[test]
    fn reads_the_linux_listing() {
        let linux =
            "IP address       HW type     Flags       HW address            Mask     Device\n\
            192.168.1.1      0x1         0x2         dc:39:6f:4c:f5:4c     *        eth0\n\
            192.168.1.9      0x1         0x0         00:00:00:00:00:00     *        eth0\n";
        let table = parse_arp(linux);
        assert_eq!(table.len(), 1);
        assert_eq!(table[0].mac, "DC:39:6F:4C:F5:4C");
    }

    #[test]
    fn reads_the_ndp_listing_of_one_interface() {
        let text = "Neighbor                        Linklayer Address  Netif Expire    1s 5s\n\
            fe80::1%en0                     dc:39:6f:4c:f5:4c    en0 23h59m58s S  R\n\
            2003:de:2709:3d00::1            dc:39:6f:4c:f5:4c    en0 23h59m58s S  R\n\
            fe80::9afa:9bff:fe34:a2b3%en0   98:fa:9b:34:a2:b3    en0 permanent R\n\
            fe80::5%en0                     (incomplete)         en0 expired   N\n\
            ff02::fb%en0                    33:33:0:0:0:fb       en0 permanent R\n\
            fe80::aede:48ff:fe00:1122%en5   ac:de:48:0:11:22     en5 permanent R\n";
        let table = parse_ndp(text, "en0");
        let ips: Vec<String> = table.iter().map(|n| n.ip.to_string()).collect();
        assert_eq!(
            ips,
            [
                "fe80::1",
                "2003:de:2709:3d00::1",
                "fe80::9afa:9bff:fe34:a2b3"
            ]
        );
        assert_eq!(table[2].mac, "98:FA:9B:34:A2:B3");
    }

    #[test]
    fn finds_vendors_but_not_for_random_addresses() {
        let avm = vendor("DC:39:6F:4C:F5:4C").unwrap();
        assert!(avm.to_ascii_uppercase().contains("AVM"), "{avm}");
        assert!(is_random_mac("DE:39:6F:4C:F5:4C"));
        assert!(!is_random_mac("DC:39:6F:4C:F5:4C"));
        assert_eq!(vendor("DE:39:6F:4C:F5:4C"), None);
        assert_eq!(vendor("DC:39:6F"), None);
    }
}
