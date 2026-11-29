//! The neighbour tables of macOS (ARP and NDP) straight from the kernel: the routing sysctl
//! `net.route.0.<family>.flags.llinfo`, the dump that `arp -an` and `ndp -an` print.
//!
//! Read in our own process on purpose. macOS hides the link-layer entries from processes without
//! the "Local Network" permission, and a helper program started by the app does not reliably get
//! the app's permission: `arp -an` printed nothing while the app itself could ping every device.
//!
//! [`parse`] is pure and runs on every platform; only [`dump`] talks to the kernel.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use crate::services::neighbors::normalize_mac;

/// `sizeof(struct rt_msghdr)` on macOS (checked against `libc` in the tests).
pub const RT_MSGHDR_LEN: usize = 92;
const RTM_VERSION: u8 = 5;
const RTA_DST: i32 = 0x1;
const RTA_GATEWAY: i32 = 0x2;
const AF_INET: u8 = 2;
const AF_LINK: u8 = 18;
const AF_INET6: u8 = 30;

/// One entry of the dump that has a link-layer address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub ip: IpAddr,
    /// `AA:BB:CC:00:11:22`
    pub mac: String,
    /// The interface index (`if_nametoindex`).
    pub interface: u16,
}

/// What a dump held.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Table {
    /// Resolved entries; unresolved, broadcast and multicast ones are left out.
    pub entries: Vec<Entry>,
    /// Messages in the dump, resolved or not. None at all means macOS hid the table.
    pub messages: usize,
}

/// Socket addresses are padded to four bytes in routing messages (`ROUNDUP` in `arp.c`).
fn roundup(len: usize) -> usize {
    if len == 0 {
        4
    } else {
        1 + ((len - 1) | 3)
    }
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_ne_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn i32_at(bytes: &[u8], at: usize) -> Option<i32> {
    Some(i32::from_ne_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// The address of a `sockaddr_in` or `sockaddr_in6`.
fn ip_of(sa: &[u8]) -> Option<IpAddr> {
    let len = usize::from(*sa.first()?);
    match *sa.get(1)? {
        AF_INET if len >= 8 => {
            let octets: [u8; 4] = sa.get(4..8)?.try_into().ok()?;
            Some(IpAddr::V4(Ipv4Addr::from(octets)))
        }
        AF_INET6 if len >= 24 => {
            let mut octets: [u8; 16] = sa.get(8..24)?.try_into().ok()?;
            // the kernel keeps the scope of a link-local address in bytes 2 and 3 (KAME)
            if octets[0] == 0xfe && octets[1] & 0xc0 == 0x80 {
                octets[2] = 0;
                octets[3] = 0;
            }
            Some(IpAddr::V6(Ipv6Addr::from(octets)))
        }
        _ => None,
    }
}

/// The address of a `sockaddr_dl`: `len, family, index(2), type, nlen, alen, slen, data…`; the
/// link-layer address follows the interface name in `data`.
fn mac_of(sa: &[u8]) -> Option<String> {
    if *sa.get(1)? != AF_LINK {
        return None;
    }
    let name_len = usize::from(*sa.get(5)?);
    if *sa.get(6)? != 6 {
        return None; // unresolved (0) or no Ethernet address
    }
    let start = 8 + name_len;
    let bytes = sa.get(start..start + 6)?;
    if start + 6 > usize::from(*sa.first()?) {
        return None;
    }
    let text = bytes
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join(":");
    normalize_mac(&text)
}

fn entry(msg: &[u8]) -> Option<Entry> {
    if msg.len() < RT_MSGHDR_LEN || *msg.get(2)? != RTM_VERSION {
        return None;
    }
    let interface = u16_at(msg, 4)?;
    let addrs = i32_at(msg, 12)?;
    if addrs & (RTA_DST | RTA_GATEWAY) != RTA_DST | RTA_GATEWAY {
        return None;
    }
    let dst = msg.get(RT_MSGHDR_LEN..)?;
    let ip = ip_of(dst)?;
    let gateway = dst.get(roundup(usize::from(*dst.first()?))..)?;
    let mac = mac_of(gateway)?;
    let usable = match ip {
        IpAddr::V4(v4) => !(v4.is_unspecified() || v4.is_broadcast() || v4.is_multicast()),
        IpAddr::V6(v6) => !(v6.is_unspecified() || v6.is_multicast() || v6.is_loopback()),
    };
    usable.then_some(Entry { ip, mac, interface })
}

/// The entries of a routing dump (a sequence of `rt_msghdr` + `sockaddr`s). Broken or truncated
/// messages end the walk or are skipped; nothing panics.
pub fn parse(dump: &[u8]) -> Table {
    let mut table = Table::default();
    let mut at = 0;
    while let Some(len) = u16_at(dump, at).map(usize::from) {
        let Some(msg) = dump.get(at..at + len).filter(|_| len > 0) else {
            break;
        };
        at += len;
        table.messages += 1;
        if let Some(e) = entry(msg) {
            if !table.entries.iter().any(|known| known.ip == e.ip) {
                table.entries.push(e);
            }
        }
    }
    table
}

/// The neighbour table of `ipv6 == false` → ARP, `true` → NDP.
#[cfg(target_os = "macos")]
pub fn read(ipv6: bool) -> std::io::Result<Table> {
    sys::dump(if ipv6 { libc::AF_INET6 } else { libc::AF_INET }).map(|bytes| parse(&bytes))
}

/// The index of the interface `name`, if there is one.
#[cfg(target_os = "macos")]
pub fn interface_index(name: &str) -> Option<u16> {
    sys::interface_index(name)
}

/// The only unsafe code of the app: two libc calls with buffers we own.
#[cfg(target_os = "macos")]
mod sys {
    #![allow(unsafe_code)]

    use std::ffi::CString;
    use std::io;

    pub fn dump(family: libc::c_int) -> io::Result<Vec<u8>> {
        let mut mib = [
            libc::CTL_NET,
            libc::PF_ROUTE,
            0,
            family,
            libc::NET_RT_FLAGS,
            libc::RTF_LLINFO,
        ];
        // the table may grow between asking its size and reading it
        for _ in 0..4 {
            let mut len: libc::size_t = 0;
            // SAFETY: `mib` holds 6 ints; a null buffer asks the kernel for the needed size only.
            let rc = unsafe {
                libc::sysctl(
                    mib.as_mut_ptr(),
                    6,
                    std::ptr::null_mut(),
                    &mut len,
                    std::ptr::null_mut(),
                    0,
                )
            };
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            if len == 0 {
                return Ok(Vec::new());
            }
            len += len / 4 + 1024;
            let mut buf = vec![0u8; len];
            // SAFETY: `buf` is `len` bytes long and the kernel writes at most `len` bytes.
            let rc = unsafe {
                libc::sysctl(
                    mib.as_mut_ptr(),
                    6,
                    buf.as_mut_ptr().cast(),
                    &mut len,
                    std::ptr::null_mut(),
                    0,
                )
            };
            if rc == 0 {
                buf.truncate(len);
                return Ok(buf);
            }
            let e = io::Error::last_os_error();
            if e.raw_os_error() != Some(libc::ENOMEM) {
                return Err(e);
            }
        }
        Err(io::Error::from_raw_os_error(libc::ENOMEM))
    }

    pub fn interface_index(name: &str) -> Option<u16> {
        let name = CString::new(name).ok()?;
        // SAFETY: `name` is a valid NUL-terminated string that outlives the call.
        let index = unsafe { libc::if_nametoindex(name.as_ptr()) };
        u16::try_from(index).ok().filter(|i| *i != 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One routing message as macOS writes it: header, destination, `sockaddr_dl` gateway.
    fn message(index: u16, dst: &[u8], mac: Option<[u8; 6]>) -> Vec<u8> {
        let mut gw = vec![0u8, AF_LINK, 0, 0, 6, 3, 0, 0];
        gw[2..4].copy_from_slice(&index.to_ne_bytes());
        gw.extend_from_slice(b"en0");
        if let Some(mac) = mac {
            gw[6] = 6;
            gw.extend_from_slice(&mac);
        }
        gw.resize(gw.len().max(20), 0);
        gw[0] = gw.len() as u8;
        let mut msg = vec![0u8; RT_MSGHDR_LEN];
        msg[2] = RTM_VERSION;
        msg[3] = 4; // RTM_GET
        msg[4..6].copy_from_slice(&index.to_ne_bytes());
        msg[12..16].copy_from_slice(&(RTA_DST | RTA_GATEWAY).to_ne_bytes());
        msg.extend_from_slice(dst);
        msg.resize(RT_MSGHDR_LEN + roundup(dst.len()), 0);
        msg.extend_from_slice(&gw);
        let len = msg.len() as u16;
        msg[0..2].copy_from_slice(&len.to_ne_bytes());
        msg
    }

    fn v4(ip: [u8; 4]) -> Vec<u8> {
        let mut sa = vec![16u8, AF_INET, 0, 0];
        sa.extend_from_slice(&ip);
        sa.resize(16, 0);
        sa
    }

    fn v6(ip: Ipv6Addr) -> Vec<u8> {
        let mut sa = vec![28u8, AF_INET6, 0, 0, 0, 0, 0, 0];
        sa.extend_from_slice(&ip.octets());
        sa.resize(28, 0);
        sa
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn header_length_matches_libc() {
        assert_eq!(std::mem::size_of::<libc::rt_msghdr>(), RT_MSGHDR_LEN);
    }

    #[test]
    fn reads_resolved_ipv4_entries() {
        let mut dump = message(
            4,
            &v4([192, 168, 178, 1]),
            Some([0xdc, 0x39, 0x6f, 0x4c, 0xf5, 0x4c]),
        );
        dump.extend(message(4, &v4([192, 168, 178, 2]), None)); // incomplete
        dump.extend(message(4, &v4([192, 168, 178, 255]), Some([0xff; 6])));
        dump.extend(message(
            4,
            &v4([224, 0, 0, 251]),
            Some([1, 0, 0x5e, 0, 0, 0xfb]),
        ));
        dump.extend(message(
            9,
            &v4([192, 168, 178, 1]),
            Some([0xdc, 0x39, 0x6f, 0x4c, 0xf5, 0x4c]),
        ));
        let table = parse(&dump);
        assert_eq!(table.messages, 5);
        assert_eq!(
            table.entries,
            [Entry {
                ip: "192.168.178.1".parse().unwrap(),
                mac: "DC:39:6F:4C:F5:4C".into(),
                interface: 4
            }]
        );
    }

    #[test]
    fn clears_the_embedded_scope_of_link_local_addresses() {
        let mut scoped: Ipv6Addr = "fe80::9afa:9bff:fe34:a2b3".parse().unwrap();
        let mut octets = scoped.octets();
        octets[3] = 4;
        scoped = Ipv6Addr::from(octets);
        let mut dump = message(4, &v6(scoped), Some([0x98, 0xfa, 0x9b, 0x34, 0xa2, 0xb3]));
        dump.extend(message(
            4,
            &v6("2003:de:2709:3d00::1".parse().unwrap()),
            Some([0xdc, 0x39, 0x6f, 0x4c, 0xf5, 0x4c]),
        ));
        dump.extend(message(
            4,
            &v6("ff02::fb".parse().unwrap()),
            Some([0x33, 0x33, 0, 0, 0, 0xfb]),
        ));
        let ips: Vec<String> = parse(&dump)
            .entries
            .iter()
            .map(|e| e.ip.to_string())
            .collect();
        assert_eq!(ips, ["fe80::9afa:9bff:fe34:a2b3", "2003:de:2709:3d00::1"]);
    }

    #[test]
    fn survives_broken_dumps() {
        assert_eq!(parse(&[]), Table::default());
        assert_eq!(parse(&[0, 0, 0, 0]).messages, 0); // length 0 would loop forever
        let good = message(
            4,
            &v4([10, 0, 0, 1]),
            Some([0, 0x11, 0x22, 0x33, 0x44, 0x55]),
        );
        for cut in 0..good.len() {
            let table = parse(&good[..cut]);
            assert!(table.entries.is_empty(), "cut at {cut}");
        }
        let mut wrong_version = good.clone();
        wrong_version[2] = 4;
        assert!(parse(&wrong_version).entries.is_empty());
        let mut short_dst = good.clone();
        short_dst[RT_MSGHDR_LEN] = 2;
        assert!(parse(&short_dst).entries.is_empty());
        assert_eq!(parse(&good).entries.len(), 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_the_tables_of_this_computer() {
        // without the permission the tables may be empty; reading them must not fail
        read(false).unwrap();
        read(true).unwrap();
        assert!(interface_index("lo0").is_some());
        assert_eq!(interface_index("no-such-if"), None);
    }
}
