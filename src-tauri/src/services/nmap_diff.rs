//! Scan A against scan B: new, gone and changed hosts, opened and closed ports, changed services
//! and operating systems. Free of Tauri. Hosts are matched by address; a MAC address seen under a
//! new address counts as a move, not as one host gone and another new.

use crate::models::scanner::{
    DiffHost, DiffPort, HostChange, HostMove, PortChange, ScanHost, ScanPort,
};
use std::collections::{BTreeMap, HashMap};

/// What the comparison found, without the two summaries.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HostDiff {
    pub added: Vec<DiffHost>,
    pub removed: Vec<DiffHost>,
    pub changed: Vec<HostChange>,
    pub moved: Vec<HostMove>,
    pub unchanged: u32,
}

fn diff_host(host: &ScanHost) -> DiffHost {
    DiffHost {
        key: host.key().unwrap_or("?").to_owned(),
        hostname: host.hostname.clone(),
        mac: host.mac.clone(),
        open_ports: host.open_port_count,
    }
}

fn diff_port(port: &ScanPort) -> DiffPort {
    DiffPort {
        port: port.port,
        protocol: port.protocol.clone(),
        service: port.service_name.clone(),
    }
}

/// `product version` of a service, or its name.
fn service_text(port: &ScanPort) -> String {
    let parts: Vec<&str> = [
        port.service_name.as_deref(),
        port.product.as_deref(),
        port.version.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect();
    if parts.is_empty() {
        "?".into()
    } else {
        parts.join(" ")
    }
}

fn compare_host(a: &ScanHost, b: &ScanHost) -> Option<HostChange> {
    let ports_a: BTreeMap<(u16, &str), &ScanPort> = a
        .ports
        .iter()
        .map(|p| ((p.port, p.protocol.as_str()), p))
        .collect();
    let ports_b: BTreeMap<(u16, &str), &ScanPort> = b
        .ports
        .iter()
        .map(|p| ((p.port, p.protocol.as_str()), p))
        .collect();
    let mut change = HostChange {
        host: diff_host(b),
        opened: Vec::new(),
        closed: Vec::new(),
        state_changes: Vec::new(),
        service_changes: Vec::new(),
        os_before: a.os_name.clone(),
        os_after: b.os_name.clone(),
        os_changed: false,
    };
    for (key, pb) in &ports_b {
        match ports_a.get(key) {
            Some(pa) => {
                let (open_a, open_b) = (pa.state == "open", pb.state == "open");
                if open_b && !open_a {
                    change.opened.push(diff_port(pb));
                } else if open_a && !open_b {
                    change.closed.push(diff_port(pb));
                } else if pa.state != pb.state {
                    change.state_changes.push(PortChange {
                        port: pb.port,
                        protocol: pb.protocol.clone(),
                        before: pa.state.clone(),
                        after: pb.state.clone(),
                    });
                }
                // a service is only compared when both scans looked for it
                let looked = pa.product.is_some() || pb.product.is_some();
                if open_a && open_b && looked && service_text(pa) != service_text(pb) {
                    change.service_changes.push(PortChange {
                        port: pb.port,
                        protocol: pb.protocol.clone(),
                        before: service_text(pa),
                        after: service_text(pb),
                    });
                }
            }
            None if pb.state == "open" => change.opened.push(diff_port(pb)),
            None => {}
        }
    }
    for (key, pa) in &ports_a {
        if pa.state == "open" && !ports_b.contains_key(key) {
            change.closed.push(diff_port(pa));
        }
    }
    // an OS is compared only when both scans detected one
    change.os_changed = a.os_name.is_some() && b.os_name.is_some() && a.os_name != b.os_name;
    let any = !change.opened.is_empty()
        || !change.closed.is_empty()
        || !change.state_changes.is_empty()
        || !change.service_changes.is_empty()
        || change.os_changed;
    any.then_some(change)
}

/// Compares the hosts that were up in scan A with those up in scan B.
pub fn compare(a: &[ScanHost], b: &[ScanHost]) -> HostDiff {
    let up = |hosts: &[ScanHost]| -> Vec<ScanHost> {
        hosts.iter().filter(|h| h.status == "up").cloned().collect()
    };
    let (a, b) = (up(a), up(b));
    let by_key_a: HashMap<&str, &ScanHost> = a.iter().filter_map(|h| Some((h.key()?, h))).collect();
    let by_key_b: HashMap<&str, &ScanHost> = b.iter().filter_map(|h| Some((h.key()?, h))).collect();
    let mut diff = HostDiff::default();
    let mut added: Vec<&ScanHost> = Vec::new();
    for host in &b {
        let Some(key) = host.key() else { continue };
        match by_key_a.get(key) {
            Some(before) => match compare_host(before, host) {
                Some(change) => diff.changed.push(change),
                None => diff.unchanged += 1,
            },
            None => added.push(host),
        }
    }
    let mut removed: Vec<&ScanHost> = a
        .iter()
        .filter(|h| h.key().is_some_and(|k| !by_key_b.contains_key(k)))
        .collect();
    // the same MAC under another address: a move
    added.retain(|new| {
        let Some(mac) = new.mac.as_deref() else {
            return true;
        };
        match removed
            .iter()
            .position(|old| old.mac.as_deref() == Some(mac))
        {
            Some(i) => {
                let old = removed.remove(i);
                diff.moved.push(HostMove {
                    mac: mac.to_owned(),
                    before: old.key().unwrap_or("?").to_owned(),
                    after: new.key().unwrap_or("?").to_owned(),
                });
                false
            }
            None => true,
        }
    });
    diff.added = added.into_iter().map(diff_host).collect();
    diff.removed = removed.into_iter().map(diff_host).collect();
    diff
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::scanner::ServiceCategory;

    fn port(port: u16, state: &str, product: Option<&str>, version: Option<&str>) -> ScanPort {
        ScanPort {
            port,
            protocol: "tcp".into(),
            state: state.into(),
            reason: None,
            service_name: Some("http".into()),
            product: product.map(Into::into),
            version: version.map(Into::into),
            extra_info: None,
            tunnel: None,
            category: ServiceCategory::Web,
            cpe: vec![],
            scripts: vec![],
        }
    }

    fn host(ip: &str, mac: Option<&str>, ports: Vec<ScanPort>) -> ScanHost {
        ScanHost {
            id: 0,
            ip: Some(ip.into()),
            ipv6: None,
            hostname: None,
            status: "up".into(),
            reason: None,
            mac: mac.map(Into::into),
            vendor: None,
            os_name: None,
            os_version: None,
            os_accuracy: None,
            device_type: None,
            segment: None,
            open_port_count: ports.iter().filter(|p| p.state == "open").count() as u32,
            last_seen: 0,
            ports,
            os_matches: vec![],
            scripts: vec![],
            trace: vec![],
        }
    }

    #[test]
    fn identical_scans_have_no_changes() {
        let a = vec![host("10.0.0.1", None, vec![port(80, "open", None, None)])];
        let d = compare(&a, &a);
        assert_eq!(d.unchanged, 1);
        assert!(d.added.is_empty() && d.removed.is_empty() && d.changed.is_empty());
    }

    #[test]
    fn finds_new_and_gone_hosts() {
        let a = vec![
            host("10.0.0.1", None, vec![]),
            host("10.0.0.2", None, vec![]),
        ];
        let mut down = host("10.0.0.2", None, vec![]);
        down.status = "down".into();
        let b = vec![
            host("10.0.0.1", None, vec![]),
            down,
            host("10.0.0.3", None, vec![]),
        ];
        let d = compare(&a, &b);
        assert_eq!(
            d.added.iter().map(|h| h.key.as_str()).collect::<Vec<_>>(),
            ["10.0.0.3"]
        );
        assert_eq!(
            d.removed.iter().map(|h| h.key.as_str()).collect::<Vec<_>>(),
            ["10.0.0.2"]
        );
    }

    #[test]
    fn finds_opened_closed_and_changed_ports() {
        let a = vec![host(
            "10.0.0.1",
            None,
            vec![
                port(22, "open", Some("OpenSSH"), Some("8.9")),
                port(80, "open", None, None),
                port(443, "closed", None, None),
                port(8080, "filtered", None, None),
            ],
        )];
        let b = vec![host(
            "10.0.0.1",
            None,
            vec![
                port(22, "open", Some("OpenSSH"), Some("9.6")),
                port(443, "open", None, None),
                port(8080, "closed", None, None),
                port(3306, "open", None, None),
            ],
        )];
        let d = compare(&a, &b);
        let c = &d.changed[0];
        assert_eq!(
            c.opened.iter().map(|p| p.port).collect::<Vec<_>>(),
            [443, 3306]
        );
        assert_eq!(c.closed.iter().map(|p| p.port).collect::<Vec<_>>(), [80]);
        assert_eq!(c.state_changes[0].before, "filtered");
        assert_eq!(c.service_changes[0].before, "http OpenSSH 8.9");
        assert_eq!(c.service_changes[0].after, "http OpenSSH 9.6");
    }

    #[test]
    fn a_new_operating_system_is_a_change() {
        let mut a = host("10.0.0.1", None, vec![]);
        a.os_name = Some("Linux 5".into());
        let mut b = a.clone();
        b.os_name = Some("Linux 6".into());
        let d = compare(&[a.clone()], &[b]);
        assert!(d.changed[0].os_changed);
        // no OS detection in one of them: no change
        let mut none = a.clone();
        none.os_name = None;
        assert!(compare(&[a], &[none]).changed.is_empty());
    }

    #[test]
    fn the_same_mac_under_a_new_address_is_a_move() {
        let a = vec![host("10.0.0.5", Some("AA:BB"), vec![])];
        let b = vec![host("10.0.0.9", Some("AA:BB"), vec![])];
        let d = compare(&a, &b);
        assert!(d.added.is_empty() && d.removed.is_empty());
        assert_eq!(
            d.moved,
            [HostMove {
                mac: "AA:BB".into(),
                before: "10.0.0.5".into(),
                after: "10.0.0.9".into()
            }]
        );
    }
}
