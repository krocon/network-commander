//! Which network to scan: the interfaces with an IPv4 address, the default route, the range of
//! addresses. Everything but [`interfaces`] and [`default_route`] is pure.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use crate::error::{AppError, AppResult};
use crate::services::exec;
use crate::services::neighbors::normalize_mac;

/// Smaller prefixes (larger networks) are scanned in the /24 around this computer's address:
/// ARP across a /16 would take minutes and flood the network.
pub const MIN_FULL_PREFIX: u8 = 22;

/// An interface with its IPv4 address and every IPv6 address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetInterface {
    pub name: String,
    pub index: Option<u32>,
    pub ipv4: Ipv4Addr,
    pub prefix: u8,
    pub ipv6: Vec<Ipv6Addr>,
}

/// The interfaces that can be scanned: up, not loopback, not point-to-point (VPN tunnels), with
/// an IPv4 address of a real subnet (prefix 8 … 30) that is not link-local (169.254/16).
pub fn interfaces() -> Vec<NetInterface> {
    let Ok(all) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };
    let mut out: Vec<NetInterface> = Vec::new();
    for iface in all
        .iter()
        .filter(|i| !i.is_loopback() && !i.is_p2p() && i.is_oper_up())
    {
        if let if_addrs::IfAddr::V4(v4) = &iface.addr {
            if (8..=30).contains(&v4.prefixlen)
                && !v4.ip.is_link_local()
                && !out.iter().any(|o| o.name == iface.name)
            {
                out.push(NetInterface {
                    name: iface.name.clone(),
                    index: iface.index,
                    ipv4: v4.ip,
                    prefix: v4.prefixlen,
                    ipv6: Vec::new(),
                });
            }
        }
    }
    for iface in &all {
        if let if_addrs::IfAddr::V6(v6) = &iface.addr {
            if let Some(o) = out.iter_mut().find(|o| o.name == iface.name) {
                o.ipv6.push(v6.ip);
            }
        }
    }
    out
}

/// The first and last host address to probe: the whole subnet from /22 on, else the /24 around
/// `ip`. Network and broadcast addresses are left out.
pub fn scan_range(ip: Ipv4Addr, prefix: u8) -> (Ipv4Addr, Ipv4Addr) {
    let prefix = if prefix < MIN_FULL_PREFIX {
        24
    } else {
        prefix.min(30)
    };
    let mask = u32::MAX << (32 - u32::from(prefix));
    let network = u32::from(ip) & mask;
    let broadcast = network | !mask;
    (Ipv4Addr::from(network + 1), Ipv4Addr::from(broadcast - 1))
}

/// Most addresses one scan probes (a /22): more would flood the network with ARP requests.
pub const MAX_ADDRESSES: u32 = 1024;

/// Network and broadcast address of `ip`/`prefix`.
pub fn subnet(ip: Ipv4Addr, prefix: u8) -> (Ipv4Addr, Ipv4Addr) {
    let prefix = prefix.min(32);
    let mask = u32::MAX.checked_shl(32 - u32::from(prefix)).unwrap_or(0);
    let network = u32::from(ip) & mask;
    (Ipv4Addr::from(network), Ipv4Addr::from(network | !mask))
}

/// `255.255.255.0` for 24.
pub fn netmask(prefix: u8) -> Ipv4Addr {
    Ipv4Addr::from(
        u32::MAX
            .checked_shl(32 - u32::from(prefix.min(32)))
            .unwrap_or(0),
    )
}

/// A range the user chose: both ends in the subnet of the interface (not its network or broadcast
/// address), in order, and at most [`MAX_ADDRESSES`] addresses. Other networks are not on the
/// link: ARP cannot reach them.
pub fn check_range(
    first: Ipv4Addr,
    last: Ipv4Addr,
    ip: Ipv4Addr,
    prefix: u8,
) -> AppResult<(Ipv4Addr, Ipv4Addr)> {
    let (network, broadcast) = subnet(ip, prefix);
    let (low, high) = if prefix >= 31 {
        (network, broadcast)
    } else {
        (
            Ipv4Addr::from(u32::from(network) + 1),
            Ipv4Addr::from(u32::from(broadcast) - 1),
        )
    };
    if !in_range(first, low, high) || !in_range(last, low, high) {
        return Err(AppError::invalid(crate::tr!(
            de: "der Bereich muss im Netz der Schnittstelle liegen ({low} – {high})",
            en: "the range must be in the network of the interface ({low} – {high})",
            fr: "la plage doit se trouver dans le réseau de l’interface ({low} – {high})",
            es: "el rango debe estar en la red de la interfaz ({low} – {high})",
            pl: "zakres musi mieścić się w sieci interfejsu ({low} – {high})",
            ru: "диапазон должен находиться в сети интерфейса ({low} – {high})",
        )));
    }
    if u32::from(first) > u32::from(last) {
        return Err(AppError::invalid(crate::tr!(
            de: "„Von“ muss vor „Bis“ liegen",
            en: "“From” must come before “To”",
            fr: "« De » doit précéder « À »",
            es: "«Desde» debe ser anterior a «Hasta»",
            pl: "„Od” musi być mniejsze lub równe „Do”",
            ru: "«От» должно быть не больше «До»",
        )));
    }
    if u32::from(last) - u32::from(first) + 1 > MAX_ADDRESSES {
        return Err(AppError::invalid(crate::tr!(
            de: "höchstens {MAX_ADDRESSES} Adressen auf einmal",
            en: "at most {MAX_ADDRESSES} addresses at a time",
            fr: "au maximum {MAX_ADDRESSES} adresses à la fois",
            es: "como máximo {MAX_ADDRESSES} direcciones a la vez",
            pl: "maksymalnie {MAX_ADDRESSES} adresów jednocześnie",
            ru: "не более {MAX_ADDRESSES} адресов за раз",
        )));
    }
    Ok((first, last))
}

/// Every address from `first` to `last`.
pub fn addresses(first: Ipv4Addr, last: Ipv4Addr) -> Vec<Ipv4Addr> {
    (u32::from(first)..=u32::from(last))
        .map(Ipv4Addr::from)
        .collect()
}

/// Gateway and interface of macOS/BSD `route -n get default`:
/// `    gateway: 192.168.178.1` / `  interface: en0`.
pub fn parse_route(text: &str) -> (Option<Ipv4Addr>, Option<String>) {
    let mut gateway = None;
    let mut interface = None;
    for line in text.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        match key.trim() {
            "gateway" => gateway = value.trim().parse().ok(),
            "interface" => interface = Some(value.trim().to_owned()).filter(|v| !v.is_empty()),
            _ => {}
        }
    }
    (gateway, interface)
}

/// The MAC address in `ifconfig <interface>`: `\tether 98:fa:9b:34:a2:b3`.
pub fn parse_ether(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let mut tokens = line.split_whitespace();
        (tokens.next() == Some("ether"))
            .then(|| tokens.next())
            .flatten()
            .and_then(normalize_mac)
    })
}

/// The MAC address of every interface in the output of `ifconfig` (all interfaces).
pub fn parse_ethers(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut current: Option<&str> = None;
    for line in text.lines() {
        if !line.starts_with(char::is_whitespace) {
            current = line.split_once(':').map(|(name, _)| name);
            continue;
        }
        if let (Some(name), Some(mac)) = (current, parse_ether(line)) {
            out.entry(name.to_owned()).or_insert(mac);
        }
    }
    out
}

/// Device → hardware port of `networksetup -listallhardwareports`:
/// `Hardware Port: Wi-Fi` / `Device: en0`.
pub fn parse_hardware_ports(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut port: Option<&str> = None;
    for line in text.lines() {
        if let Some(name) = line.strip_prefix("Hardware Port:") {
            port = Some(name.trim());
        } else if let (Some(device), Some(name)) = (line.strip_prefix("Device:"), port.take()) {
            out.insert(device.trim().to_owned(), name.to_owned());
        }
    }
    out
}

/// The first IPv4 `nameserver` of `/etc/resolv.conf`.
pub fn parse_resolv_conf(text: &str) -> Option<Ipv4Addr> {
    text.lines().find_map(|line| {
        let mut tokens = line.split_whitespace();
        (tokens.next() == Some("nameserver"))
            .then(|| tokens.next())
            .flatten()
            .and_then(|v| v.parse::<Ipv4Addr>().ok())
    })
}

/// Link-local IPv6 (`fe80::/10`).
pub fn is_link_local_v6(ip: &Ipv6Addr) -> bool {
    ip.segments()[0] & 0xffc0 == 0xfe80
}

/// `true` when `ip` is in the scanned range.
pub fn in_range(ip: Ipv4Addr, first: Ipv4Addr, last: Ipv4Addr) -> bool {
    (u32::from(first)..=u32::from(last)).contains(&u32::from(ip))
}

const HELPER_LIMIT: Duration = Duration::from_secs(5);

/// Gateway and interface of the default route; `(None, None)` when there is none or it cannot be
/// read.
pub async fn default_route() -> (Option<Ipv4Addr>, Option<String>) {
    let Some(route) = exec::find_program(&["/sbin/route", "/usr/sbin/route"]) else {
        return (None, None);
    };
    match exec::run(&route, &["-n", "get", "default"], HELPER_LIMIT).await {
        Ok(text) => parse_route(&text),
        Err(_) => (None, None),
    }
}

/// The gateway of the default route through `interface` (`route -n get -ifscope <if> default`).
pub async fn gateway_of(interface: &str) -> Option<Ipv4Addr> {
    let route = exec::find_program(&["/sbin/route", "/usr/sbin/route"])?;
    let args = ["-n", "get", "-ifscope", interface, "default"];
    let text = exec::run(&route, &args, HELPER_LIMIT).await.ok()?;
    let (gateway, through) = parse_route(&text);
    gateway.filter(|_| through.as_deref() == Some(interface))
}

/// The MAC address of every interface (one `ifconfig` call).
pub async fn ethers() -> HashMap<String, String> {
    let Some(program) = exec::find_program(&["/sbin/ifconfig", "/usr/sbin/ifconfig"]) else {
        return HashMap::new();
    };
    exec::run(&program, &[], HELPER_LIMIT)
        .await
        .map(|text| parse_ethers(&text))
        .unwrap_or_default()
}

/// The names the system gives the interfaces (`en0` → `Wi-Fi`).
pub async fn hardware_ports() -> HashMap<String, String> {
    let Some(program) = exec::find_program(&["/usr/sbin/networksetup"]) else {
        return HashMap::new();
    };
    exec::run(&program, &["-listallhardwareports"], HELPER_LIMIT)
        .await
        .map(|text| parse_hardware_ports(&text))
        .unwrap_or_default()
}

/// The DNS server for reverse lookups: the system's first IPv4 resolver, else the gateway.
pub async fn resolver(gateway: Option<Ipv4Addr>) -> Option<IpAddr> {
    let text = tokio::fs::read_to_string("/etc/resolv.conf")
        .await
        .unwrap_or_default();
    parse_resolv_conf(&text).or(gateway).map(IpAddr::V4)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }

    #[test]
    fn scans_small_subnets_whole_and_large_ones_around_this_computer() {
        assert_eq!(
            scan_range(ip("192.168.178.20"), 24),
            (ip("192.168.178.1"), ip("192.168.178.254"))
        );
        assert_eq!(
            scan_range(ip("10.0.5.20"), 22),
            (ip("10.0.4.1"), ip("10.0.7.254"))
        );
        assert_eq!(
            scan_range(ip("10.1.2.3"), 16),
            (ip("10.1.2.1"), ip("10.1.2.254"))
        );
        assert_eq!(
            scan_range(ip("192.168.1.130"), 25),
            (ip("192.168.1.129"), ip("192.168.1.254"))
        );
        assert_eq!(addresses(ip("10.0.0.1"), ip("10.0.0.3")).len(), 3);
        assert!(in_range(ip("10.0.0.2"), ip("10.0.0.1"), ip("10.0.0.3")));
        assert!(!in_range(ip("10.0.0.9"), ip("10.0.0.1"), ip("10.0.0.3")));
    }

    #[test]
    fn reads_route_ifconfig_and_resolv_conf() {
        let route = "   route to: default\ndestination: default\n       mask: default\n    \
                     gateway: 192.168.178.1\n  interface: en0\n      flags: <UP,GATEWAY,DONE>\n";
        assert_eq!(
            parse_route(route),
            (Some(ip("192.168.178.1")), Some("en0".into()))
        );
        assert_eq!(
            parse_route("route: writing to routing socket: not in table"),
            (None, None)
        );

        let ifconfig = "en0: flags=8863<UP,BROADCAST> mtu 1500\n\toptions=6460<TSO4>\n\t\
                        ether 98:fa:9b:34:a2:b3\n\tinet 192.168.178.20 netmask 0xffffff00\n";
        assert_eq!(parse_ether(ifconfig).as_deref(), Some("98:FA:9B:34:A2:B3"));
        assert_eq!(parse_ether("lo0: flags=8049<UP,LOOPBACK>\n"), None);

        let resolv =
            "#\n# macOS Notice\ndomain fritz.box\nnameserver fd00::1\nnameserver 192.168.178.1\n";
        assert_eq!(parse_resolv_conf(resolv), Some(ip("192.168.178.1")));
        assert_eq!(parse_resolv_conf(""), None);
    }

    #[test]
    fn checks_a_chosen_range() {
        let me = ip("192.168.178.140");
        assert_eq!(subnet(me, 24), (ip("192.168.178.0"), ip("192.168.178.255")));
        assert_eq!(netmask(24), ip("255.255.255.0"));
        assert_eq!(netmask(20), ip("255.255.240.0"));
        assert_eq!(
            check_range(ip("192.168.178.10"), ip("192.168.178.20"), me, 24).unwrap(),
            (ip("192.168.178.10"), ip("192.168.178.20"))
        );
        // one address is a range too
        assert!(check_range(ip("192.168.178.9"), ip("192.168.178.9"), me, 24).is_ok());
        for (first, last) in [
            ("192.168.178.20", "192.168.178.10"),
            ("192.168.178.0", "192.168.178.10"),
            ("192.168.178.10", "192.168.178.255"),
            ("192.168.179.1", "192.168.179.9"),
        ] {
            assert!(
                check_range(ip(first), ip(last), me, 24).is_err(),
                "{first}–{last}"
            );
        }
        // a /16 is scanned in parts of at most 1024 addresses
        assert!(check_range(ip("10.1.0.1"), ip("10.1.4.0"), ip("10.1.2.3"), 16).is_ok());
        let big = check_range(ip("10.1.0.1"), ip("10.1.4.1"), ip("10.1.2.3"), 16);
        assert!(big.unwrap_err().message.contains("1024"));
    }

    #[test]
    fn reads_macs_and_names_of_all_interfaces() {
        let ifconfig = "lo0: flags=8049<UP,LOOPBACK> mtu 16384\n\tinet 127.0.0.1\n\
                        en0: flags=8863<UP> mtu 1500\n\tether 12:e4:26:6c:7b:a9\n\tinet 192.168.178.140\n\
                        en7: flags=8863<UP> mtu 1500\n\tether 52:25:c7:65:3c:a9\n";
        let ethers = parse_ethers(ifconfig);
        assert_eq!(
            ethers.get("en0").map(String::as_str),
            Some("12:E4:26:6C:7B:A9")
        );
        assert_eq!(
            ethers.get("en7").map(String::as_str),
            Some("52:25:C7:65:3C:A9")
        );
        assert_eq!(ethers.get("lo0"), None);

        let ports = "\nHardware Port: Wi-Fi\nDevice: en0\nEthernet Address: 12:e4:26:6c:7b:a9\n\n\
                     Hardware Port: Thunderbolt Bridge\nDevice: bridge0\nEthernet Address: N/A\n";
        let ports = parse_hardware_ports(ports);
        assert_eq!(ports.get("en0").map(String::as_str), Some("Wi-Fi"));
        assert_eq!(
            ports.get("bridge0").map(String::as_str),
            Some("Thunderbolt Bridge")
        );
    }

    #[test]
    fn tells_link_local_ipv6() {
        assert!(is_link_local_v6(&"fe80::1".parse().unwrap()));
        assert!(!is_link_local_v6(&"2003:de::1".parse().unwrap()));
        assert!(!is_link_local_v6(&"fd00::1".parse().unwrap()));
    }
}
