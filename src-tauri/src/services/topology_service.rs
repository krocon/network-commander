//! Network Topology (prompt 010): devices of a Nmap scan and of a Zabbix server merged into nodes,
//! edges **only** with evidence: consecutive traceroute hops (`ttl` → `ttl + 1` of one trace), links
//! of Zabbix maps between two hosts, connections the user drew. Addresses in the same subnet prove
//! nothing and create no edge.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::now_ms;
use crate::models::scanner::{ScanHost, ScanStatus};
use crate::models::topology::{
    ManualEdgeDraft, NodeOverride, PortBrief, SavedPosition, TopologyEdge, TopologyGraph,
    TopologyNode, TopologyQuery, TopologyScanSource, TopologyStats, TopologyZabbixSource,
};
use crate::models::zabbix::ZabbixHost;
use crate::services::storage_service::Storage;
use crate::services::zabbix_client::normalize_mac;
use crate::services::zabbix_service::{host_ips, MapLink, ZabbixService};
use rusqlite::params;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::Arc;

/// Migration 8: positions, manual edges, node overrides, cached map links; MAC and all interface
/// addresses in the Zabbix host cache.
pub const MIGRATION: &str = "
    ALTER TABLE zabbix_host_cache ADD COLUMN mac TEXT;
    ALTER TABLE zabbix_host_cache ADD COLUMN ips_json TEXT NOT NULL DEFAULT '[]';
    CREATE TABLE topology_positions (
        node_key   TEXT PRIMARY KEY,
        x          REAL NOT NULL,
        y          REAL NOT NULL,
        locked     INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE topology_manual_edges (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        source_key TEXT NOT NULL,
        target_key TEXT NOT NULL,
        label      TEXT,
        link_type  TEXT NOT NULL DEFAULT 'manual',
        notes      TEXT,
        created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE topology_node_overrides (
        node_key     TEXT PRIMARY KEY,
        custom_label TEXT,
        device_type  TEXT,
        group_name   TEXT,
        updated_at   INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE zabbix_map_links (
        server_id INTEGER NOT NULL REFERENCES zabbix_servers (id) ON DELETE CASCADE,
        host_a    TEXT NOT NULL,
        host_b    TEXT NOT NULL,
        map_name  TEXT NOT NULL,
        synced_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX zabbix_map_links_server ON zabbix_map_links (server_id);
";

pub const DEVICE_TYPES: [&str; 7] = [
    "router", "switch", "firewall", "server", "client", "wlan_ap", "unknown",
];

/// Most nodes and positions one call handles.
const MAX_POSITIONS: usize = 20_000;
const MAX_TEXT: usize = 200;
const MAX_NOTES: usize = 2000;

impl Storage {
    pub(crate) fn zabbix_cache_links(&self, server: i64, links: &[MapLink]) -> AppResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM zabbix_map_links WHERE server_id = ?1",
            [server],
        )?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO zabbix_map_links (server_id, host_a, host_b, map_name, synced_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            let now = now_ms();
            for l in links {
                stmt.execute(params![server, l.host_a, l.host_b, l.map, now])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn zabbix_cached_links(&self, server: i64) -> AppResult<Vec<MapLink>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT host_a, host_b, map_name FROM zabbix_map_links WHERE server_id = ?1 ORDER BY rowid",
        )?;
        let rows = stmt.query_map([server], |r| {
            Ok(MapLink {
                host_a: r.get(0)?,
                host_b: r.get(1)?,
                map: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Host id → all interface addresses of the cached hosts of one server.
    pub(crate) fn zabbix_cached_ips(&self, server: i64) -> AppResult<HashMap<String, Vec<String>>> {
        let conn = self.conn();
        let mut stmt =
            conn.prepare("SELECT hostid, ips_json FROM zabbix_host_cache WHERE server_id = ?1")?;
        let rows = stmt.query_map([server], |r| {
            let json: String = r.get(1)?;
            Ok((
                r.get::<_, String>(0)?,
                serde_json::from_str::<Vec<String>>(&json).unwrap_or_default(),
            ))
        })?;
        Ok(rows.collect::<Result<HashMap<_, _>, _>>()?)
    }

    pub fn topology_positions(&self) -> AppResult<HashMap<String, SavedPosition>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT node_key, x, y, locked FROM topology_positions")?;
        let rows = stmt.query_map([], |r| {
            let p = SavedPosition {
                node_key: r.get(0)?,
                x: r.get(1)?,
                y: r.get(2)?,
                locked: r.get::<_, i64>(3)? != 0,
            };
            Ok((p.node_key.clone(), p))
        })?;
        Ok(rows.collect::<Result<HashMap<_, _>, _>>()?)
    }

    pub fn topology_save_positions(&self, positions: &[SavedPosition]) -> AppResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO topology_positions (node_key, x, y, locked, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT (node_key) DO UPDATE SET x = ?2, y = ?3, locked = ?4, updated_at = ?5",
            )?;
            let now = now_ms();
            for p in positions {
                stmt.execute(params![p.node_key, p.x, p.y, p.locked as i64, now])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn topology_reset_positions(&self) -> AppResult<()> {
        self.conn().execute("DELETE FROM topology_positions", [])?;
        Ok(())
    }

    pub fn topology_manual_edges(&self) -> AppResult<Vec<ManualEdge>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, source_key, target_key, label, notes, created_at FROM topology_manual_edges \
             WHERE project_id = ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map([self.active_project()], |r| {
            Ok(ManualEdge {
                id: r.get(0)?,
                source_key: r.get(1)?,
                target_key: r.get(2)?,
                label: r.get(3)?,
                notes: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn topology_add_manual_edge(&self, draft: &ManualEdgeDraft) -> AppResult<ManualEdge> {
        let now = now_ms();
        let conn = self.conn();
        conn.execute(
            "INSERT INTO topology_manual_edges (source_key, target_key, label, notes, created_at, \
             project_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                draft.source_key,
                draft.target_key,
                draft.label,
                draft.notes,
                now,
                self.active_project()
            ],
        )?;
        Ok(ManualEdge {
            id: conn.last_insert_rowid(),
            source_key: draft.source_key.clone(),
            target_key: draft.target_key.clone(),
            label: draft.label.clone(),
            notes: draft.notes.clone(),
            created_at: now,
        })
    }

    pub fn topology_delete_manual_edge(&self, id: i64) -> AppResult<()> {
        let n = self
            .conn()
            .execute("DELETE FROM topology_manual_edges WHERE id = ?1", [id])?;
        if n == 0 {
            return Err(AppError::new(
                ErrorCode::NotFound,
                format!("manuelle Verbindung {id} gibt es nicht"),
            ));
        }
        Ok(())
    }

    pub fn topology_overrides(&self) -> AppResult<HashMap<String, NodeOverride>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT node_key, custom_label, device_type, group_name FROM topology_node_overrides",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                NodeOverride {
                    custom_label: r.get(1)?,
                    device_type: r.get(2)?,
                    group_name: r.get(3)?,
                },
            ))
        })?;
        Ok(rows.collect::<Result<HashMap<_, _>, _>>()?)
    }

    /// An override without any value is deleted.
    pub fn topology_set_override(&self, key: &str, o: &NodeOverride) -> AppResult<()> {
        let conn = self.conn();
        if o.custom_label.is_none() && o.device_type.is_none() && o.group_name.is_none() {
            conn.execute(
                "DELETE FROM topology_node_overrides WHERE node_key = ?1",
                [key],
            )?;
        } else {
            conn.execute(
                "INSERT INTO topology_node_overrides (node_key, custom_label, device_type, group_name, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (node_key) DO UPDATE SET custom_label = ?2, \
                 device_type = ?3, group_name = ?4, updated_at = ?5",
                params![key, o.custom_label, o.device_type, o.group_name, now_ms()],
            )?;
        }
        Ok(())
    }

    /// The newest finished scan (stopped scans count, they hold what was found until then).
    fn latest_scan_for_topology(&self) -> AppResult<Option<i64>> {
        Ok(self
            .list_scans(50, 0)?
            .into_iter()
            .find(|s| matches!(s.status, ScanStatus::Finished | ScanStatus::Stopped))
            .map(|s| s.id))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManualEdge {
    pub id: i64,
    pub source_key: String,
    pub target_key: String,
    pub label: Option<String>,
    pub notes: Option<String>,
    pub created_at: i64,
}

/// Everything `build` needs; no I/O inside.
#[derive(Debug, Clone, Default)]
pub struct TopologyInput {
    pub scan_id: Option<i64>,
    pub scan_hosts: Vec<ScanHost>,
    pub scan_finished_at: Option<i64>,
    pub zabbix_server_id: Option<i64>,
    pub zabbix_hosts: Vec<(ZabbixHost, Vec<String>)>,
    pub severities: HashMap<String, u8>,
    pub links: Vec<MapLink>,
    pub manual: Vec<ManualEdge>,
    pub include_manual: bool,
    pub positions: HashMap<String, SavedPosition>,
    pub overrides: HashMap<String, NodeOverride>,
}

/// Status priority: offline > warning > online > unknown.
pub fn worse_status<'a>(a: &'a str, b: &'a str) -> &'a str {
    let rank = |s: &str| match s {
        "offline" => 3,
        "warning" => 2,
        "online" => 1,
        _ => 0,
    };
    if rank(b) > rank(a) {
        b
    } else {
        a
    }
}

/// Ports that make a host a server when Nmap names no device type.
const SERVER_PORTS: [u16; 22] = [
    21, 22, 25, 53, 80, 110, 143, 389, 443, 465, 587, 636, 993, 995, 1433, 1521, 2049, 3306, 5432,
    6379, 8080, 8443,
];

/// Device type of a Nmap host (`osclass type`, else its open ports) with its source.
pub fn nmap_device_type(host: &ScanHost) -> (String, &'static str) {
    let t = host
        .device_type
        .clone()
        .or_else(|| host.os_matches.iter().find_map(|m| m.device_type.clone()))
        .unwrap_or_default()
        .to_ascii_lowercase();
    let by_os = if t.contains("router") {
        Some("router")
    } else if t.contains("switch") || t.contains("bridge") {
        Some("switch")
    } else if t.contains("firewall") {
        Some("firewall")
    } else if t == "wap" || t.contains("access point") {
        Some("wlan_ap")
    } else if t.contains("storage") || t.contains("load balancer") || t.contains("proxy") {
        Some("server")
    } else if t.contains("phone") || t.contains("media") || t.contains("game") {
        Some("client")
    } else {
        None
    };
    if let Some(d) = by_os {
        return (d.into(), "nmap");
    }
    let server = host
        .ports
        .iter()
        .any(|p| p.state == "open" && SERVER_PORTS.contains(&p.port));
    (if server { "server" } else { "client" }.into(), "ports")
}

/// Zabbix type → topology type; a mere "network device" stays unknown.
pub fn zabbix_device_type(t: &str) -> Option<&'static str> {
    match t {
        "router" => Some("router"),
        "switch" => Some("switch"),
        "firewall" => Some("firewall"),
        "accessPoint" => Some("wlan_ap"),
        "server" => Some("server"),
        _ => None,
    }
}

fn zabbix_status(h: &ZabbixHost, severity: Option<u8>) -> (&'static str, String) {
    if !h.monitored {
        return ("unknown", "disabled".into());
    }
    let base = match h.available.as_str() {
        "available" => "online",
        "unavailable" => "offline",
        _ => "unknown",
    };
    let status = if base != "offline" && severity.is_some_and(|s| s >= 2) {
        "warning"
    } else {
        base
    };
    (status, h.available.clone())
}

fn short_name(name: &str) -> String {
    name.split('.').next().unwrap_or(name).to_ascii_lowercase()
}

fn push_unique(list: &mut Vec<String>, v: &str) {
    if !list.iter().any(|x| x == v) {
        list.push(v.to_owned());
    }
}

struct Builder {
    nodes: Vec<TopologyNode>,
    by_ip: HashMap<String, usize>,
    by_key: HashMap<String, usize>,
}

impl Builder {
    fn add(&mut self, node: TopologyNode) -> usize {
        let i = self.nodes.len();
        for ip in node.ip.iter().chain(node.ipv6.iter()) {
            self.by_ip.entry(ip.clone()).or_insert(i);
        }
        self.by_key.insert(node.key.clone(), i);
        self.nodes.push(node);
        i
    }
}

fn empty_node(key: String, label: String) -> TopologyNode {
    TopologyNode {
        key,
        label,
        device_type: "unknown".into(),
        device_type_source: "none".into(),
        status: "unknown".into(),
        segment: None,
        host_groups: Vec::new(),
        sources: Vec::new(),
        ip: None,
        ipv6: None,
        hostname: None,
        mac: None,
        vendor: None,
        os: None,
        open_ports: Vec::new(),
        services: Vec::new(),
        monitoring_status: None,
        problem_severity: None,
        zabbix_server_id: None,
        zabbix_host_id: None,
        scan_id: None,
        scan_host_id: None,
        last_scan: None,
        position: None,
        overridden: NodeOverride::default(),
        notes: Vec::new(),
    }
}

fn nmap_node(h: &ScanHost, scan_id: Option<i64>, duplicate_mac: bool) -> Option<TopologyNode> {
    let mac = h.mac.as_deref().and_then(normalize_mac);
    let key = match (&mac, &h.ip, &h.ipv6) {
        (Some(m), _, _) if !duplicate_mac => format!("mac:{m}"),
        (_, Some(ip), _) | (_, None, Some(ip)) => format!("ip:{ip}"),
        (Some(m), None, None) => format!("mac:{m}"),
        (None, None, None) => return None,
    };
    let label = h
        .hostname
        .clone()
        .or_else(|| h.ip.clone())
        .or_else(|| h.ipv6.clone())
        .unwrap_or_else(|| key.clone());
    let mut n = empty_node(key, label);
    let (device, source) = nmap_device_type(h);
    n.device_type = device;
    n.device_type_source = source.into();
    n.status = if h.status == "up" {
        "online"
    } else {
        "offline"
    }
    .into();
    n.segment = h.segment.clone();
    n.sources = vec!["nmap".into()];
    n.ip = h.ip.clone();
    n.ipv6 = h.ipv6.clone();
    n.hostname = h.hostname.clone();
    n.mac = mac;
    n.vendor = h.vendor.clone();
    n.os = h.os_name.clone().map(|name| match &h.os_version {
        Some(v) if !name.contains(v.as_str()) => format!("{name} {v}"),
        _ => name,
    });
    for p in h.ports.iter().filter(|p| p.state == "open") {
        n.open_ports.push(PortBrief {
            port: p.port,
            protocol: p.protocol.clone(),
            service: p.service_name.clone(),
        });
        let service = match (&p.service_name, &p.product) {
            (Some(s), Some(prod)) => Some(format!("{s} ({prod})")),
            (Some(s), None) => Some(s.clone()),
            (None, Some(prod)) => Some(prod.clone()),
            (None, None) => None,
        };
        if let Some(s) = service {
            push_unique(&mut n.services, &s);
        }
    }
    n.scan_id = scan_id;
    n.scan_host_id = Some(h.id);
    n.last_scan = Some(h.last_seen);
    if duplicate_mac {
        n.notes.push(format!(
            "MAC {} kommt im Scan mehrfach vor (z. B. Router mit Proxy-ARP); Geräte nicht zusammengelegt",
            n.mac.as_deref().unwrap_or("")
        ));
    }
    Some(n)
}

/// Builds the graph. Pure: same input, same output.
pub fn build(input: &TopologyInput) -> TopologyGraph {
    let mut b = Builder {
        nodes: Vec::new(),
        by_ip: HashMap::new(),
        by_key: HashMap::new(),
    };
    let mut stats = TopologyStats::default();

    // 1. Nmap hosts
    let mut mac_count: HashMap<String, u32> = HashMap::new();
    for h in &input.scan_hosts {
        if let Some(m) = h.mac.as_deref().and_then(normalize_mac) {
            *mac_count.entry(m).or_default() += 1;
        }
    }
    for h in &input.scan_hosts {
        let dup = h
            .mac
            .as_deref()
            .and_then(normalize_mac)
            .is_some_and(|m| mac_count.get(&m).copied().unwrap_or(0) > 1);
        if let Some(n) = nmap_node(h, input.scan_id, dup) {
            if b.by_key.contains_key(&n.key) {
                continue;
            }
            b.add(n);
        }
    }

    // 2. Traceroute hops that are no scanned host
    let mut traced = 0u32;
    for h in &input.scan_hosts {
        if h.trace.is_empty() {
            continue;
        }
        traced += 1;
        for hop in &h.trace {
            if hop.ip.is_empty() || b.by_ip.contains_key(&hop.ip) {
                continue;
            }
            let mut n = empty_node(
                format!("ip:{}", hop.ip),
                hop.host.clone().unwrap_or_else(|| hop.ip.clone()),
            );
            n.device_type = "router".into();
            n.device_type_source = "traceroute".into();
            n.status = "online".into();
            n.sources = vec!["traceroute".into()];
            n.ip = Some(hop.ip.clone());
            n.hostname = hop.host.clone();
            n.scan_id = input.scan_id;
            n.last_scan = input.scan_finished_at;
            b.add(n);
        }
    }
    stats.traced_hosts = traced;

    // 3. Zabbix hosts: MAC, then exact IP, then a unique host name
    let nmap_count = b.nodes.len();
    let mut by_mac: HashMap<String, Vec<usize>> = HashMap::new();
    let mut by_full: HashMap<String, Vec<usize>> = HashMap::new();
    let mut by_short: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, n) in b.nodes.iter().enumerate() {
        if let Some(m) = &n.mac {
            by_mac.entry(m.clone()).or_default().push(i);
        }
        if let Some(h) = &n.hostname {
            by_full.entry(h.to_ascii_lowercase()).or_default().push(i);
            by_short.entry(short_name(h)).or_default().push(i);
        }
    }
    let mut zbx_short: HashMap<String, u32> = HashMap::new();
    for (h, _) in &input.zabbix_hosts {
        let mut names: BTreeSet<String> = BTreeSet::new();
        names.insert(short_name(&h.host));
        names.insert(short_name(&h.name));
        for n in names {
            *zbx_short.entry(n).or_default() += 1;
        }
    }
    let mut taken: HashMap<usize, String> = HashMap::new();
    let mut zbx_index: HashMap<String, usize> = HashMap::new();
    let server = input.zabbix_server_id;
    for (h, ips) in &input.zabbix_hosts {
        let severity = input.severities.get(&h.host_id).copied();
        let mac = h.mac.as_deref().and_then(normalize_mac);
        let ip_hits: BTreeSet<usize> = ips
            .iter()
            .filter_map(|ip| b.by_ip.get(ip).copied())
            .filter(|i| *i < nmap_count)
            .collect();
        let mut notes: Vec<String> = Vec::new();
        let mut target: Option<(usize, &str)> = None;
        let mac_hit = mac.as_ref().and_then(|m| match by_mac.get(m) {
            Some(v) if v.len() == 1 => Some(v[0]),
            _ => None,
        });
        if let Some(i) = mac_hit {
            if !ip_hits.is_empty() && !ip_hits.contains(&i) {
                notes.push(format!(
                    "MAC passt zu {}, IP-Adresse zu einem anderen Gerät; nicht zusammengelegt",
                    b.nodes[i].label
                ));
            } else {
                target = Some((i, "MAC-Adresse"));
            }
        } else if ip_hits.len() == 1 {
            let i = *ip_hits.iter().next().unwrap_or(&0);
            match (&b.nodes[i].mac, &mac) {
                (Some(a), Some(z)) if a != z => notes.push(format!(
                    "IP-Adresse wie {}, aber andere MAC (DHCP-Wechsel?); nicht zusammengelegt",
                    b.nodes[i].label
                )),
                _ => target = Some((i, "IP-Adresse")),
            }
        } else if ip_hits.len() > 1 {
            notes.push(
                "Adressen passen zu mehreren gescannten Geräten; nicht zusammengelegt".into(),
            );
        } else {
            let full: Vec<String> = [Some(&h.host), Some(&h.name), h.dns.as_ref()]
                .into_iter()
                .flatten()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_ascii_lowercase())
                .collect();
            let full_hit: BTreeSet<usize> = full
                .iter()
                .filter_map(|n| by_full.get(n))
                .flatten()
                .copied()
                .collect();
            if full_hit.len() == 1 {
                target = full_hit.iter().next().map(|i| (*i, "Hostname"));
            } else if full_hit.is_empty() {
                let shorts: BTreeSet<String> = [short_name(&h.host), short_name(&h.name)]
                    .into_iter()
                    .collect();
                let short_hit: BTreeSet<usize> = shorts
                    .iter()
                    .filter(|s| zbx_short.get(*s).copied() == Some(1))
                    .filter_map(|s| match by_short.get(s) {
                        Some(v) if v.len() == 1 => Some(v[0]),
                        _ => None,
                    })
                    .collect();
                if short_hit.len() == 1 {
                    target = short_hit.iter().next().map(|i| (*i, "Hostname"));
                }
            }
        }
        if let Some((i, _)) = target {
            if let Some(other) = taken.get(&i) {
                notes.push(format!(
                    "passt zu {}, das schon mit Zabbix-Host „{other}“ zusammengelegt ist",
                    b.nodes[i].label
                ));
                target = None;
            }
        }
        let (status, monitoring) = zabbix_status(h, severity);
        let index = match target {
            Some((i, why)) => {
                taken.insert(i, h.name.clone());
                stats.merged_count += 1;
                let n = &mut b.nodes[i];
                n.notes
                    .push(format!("Nmap und Zabbix über {why} zusammengelegt"));
                if n.hostname.is_none() {
                    n.hostname = h.dns.clone().filter(|d| !d.is_empty());
                }
                if n.mac.is_none() {
                    n.mac = mac.clone();
                }
                if n.segment.is_none() {
                    n.segment = h.segment.clone();
                }
                n.label = h.name.clone();
                i
            }
            None => {
                let key = match (&mac, ips.first()) {
                    (Some(m), _) if !by_mac.contains_key(m) => format!("mac:{m}"),
                    (_, Some(ip)) if !b.by_ip.contains_key(ip) => format!("ip:{ip}"),
                    _ => format!("zbx:{}:{}", server.unwrap_or(0), h.host_id),
                };
                let key = if b.by_key.contains_key(&key) {
                    format!("zbx:{}:{}", server.unwrap_or(0), h.host_id)
                } else {
                    key
                };
                let mut n = empty_node(key, h.name.clone());
                n.ip = h.ip.clone();
                n.hostname = h.dns.clone().filter(|d| !d.is_empty());
                n.mac = mac.clone();
                n.segment = h.segment.clone();
                n.status = "unknown".into();
                b.add(n)
            }
        };
        let n = &mut b.nodes[index];
        n.notes.extend(notes);
        push_unique(&mut n.sources, "zabbix");
        n.status = worse_status(&n.status, status).to_owned();
        n.monitoring_status = Some(monitoring);
        n.problem_severity = severity;
        n.zabbix_server_id = server;
        n.zabbix_host_id = Some(h.host_id.clone());
        for g in &h.groups {
            push_unique(&mut n.host_groups, g);
        }
        if let Some(d) = zabbix_device_type(&h.device_type) {
            n.device_type = d.into();
            n.device_type_source = "zabbix".into();
        }
        zbx_index.insert(h.host_id.clone(), index);
    }

    // 4. Edges
    let mut edges: BTreeMap<(String, String, String), TopologyEdge> = BTreeMap::new();
    let mut add_edge = |evidence: &str, a: &str, z: &str, detail: String| {
        if a == z {
            return;
        }
        let (x, y) = if a <= z { (a, z) } else { (z, a) };
        let prefix = if evidence == "traceroute" {
            "trace"
        } else {
            "zbx"
        };
        let e = edges
            .entry((evidence.to_owned(), x.to_owned(), y.to_owned()))
            .or_insert_with(|| TopologyEdge {
                id: format!("{prefix}:{x}|{y}"),
                source: a.to_owned(),
                target: z.to_owned(),
                evidence: evidence.to_owned(),
                label: None,
                details: Vec::new(),
                manual_id: None,
                notes: None,
            });
        if !e.details.contains(&detail) {
            e.details.push(detail);
        }
    };
    let scan_label = input
        .scan_id
        .map(|id| format!("Nmap-Traceroute Scan #{id}"))
        .unwrap_or_else(|| "Nmap-Traceroute".into());
    let mut local_needed = false;
    for h in &input.scan_hosts {
        let mut hops: Vec<_> = h.trace.iter().filter(|t| !t.ip.is_empty()).collect();
        hops.sort_by_key(|t| t.ttl);
        let target = h.ip.clone().or_else(|| h.ipv6.clone()).unwrap_or_default();
        let mut prev: Option<(u32, String)> = None;
        for hop in hops {
            let Some(&i) = b.by_ip.get(&hop.ip) else {
                continue;
            };
            let key = b.nodes[i].key.clone();
            if hop.ttl == 1 {
                local_needed = true;
                add_edge(
                    "traceroute",
                    "local",
                    &key,
                    format!("{scan_label}, TTL 0 → 1 (Ziel {target})"),
                );
            }
            if let Some((ttl, pkey)) = &prev {
                if hop.ttl == ttl + 1 {
                    add_edge(
                        "traceroute",
                        pkey,
                        &key,
                        format!("{scan_label}, TTL {ttl} → {} (Ziel {target})", hop.ttl),
                    );
                }
            }
            prev = Some((hop.ttl, key));
        }
    }
    for l in &input.links {
        if let (Some(&a), Some(&z)) = (zbx_index.get(&l.host_a), zbx_index.get(&l.host_b)) {
            let (ka, kz) = (b.nodes[a].key.clone(), b.nodes[z].key.clone());
            add_edge("zabbix", &ka, &kz, format!("Zabbix-Map „{}“", l.map));
        }
    }
    if local_needed {
        let mut n = empty_node("local".into(), "Dieser Rechner".into());
        n.device_type = "client".into();
        n.device_type_source = "none".into();
        n.status = "online".into();
        n.sources = vec!["local".into()];
        n.notes
            .push("Ausgangspunkt der Traceroute-Messungen (TTL 0)".into());
        b.add(n);
    }
    let mut edges: Vec<TopologyEdge> = edges.into_values().collect();
    for e in &mut edges {
        let n = e.details.len();
        if n > 6 {
            e.details.truncate(5);
            e.details.push(format!("… und {} weitere", n - 5));
        }
    }
    if input.include_manual {
        for m in &input.manual {
            if b.by_key.contains_key(&m.source_key) && b.by_key.contains_key(&m.target_key) {
                edges.push(TopologyEdge {
                    id: format!("manual:{}", m.id),
                    source: m.source_key.clone(),
                    target: m.target_key.clone(),
                    evidence: "manual".into(),
                    label: m.label.clone(),
                    details: vec!["Manuell angelegt".into()],
                    manual_id: Some(m.id),
                    notes: m.notes.clone(),
                });
            } else {
                stats.hidden_manual += 1;
            }
        }
    }

    // 5. Overrides, positions, stats
    for n in &mut b.nodes {
        if let Some(o) = input.overrides.get(&n.key) {
            if let Some(l) = &o.custom_label {
                n.label = l.clone();
            }
            if let Some(d) = o
                .device_type
                .as_deref()
                .filter(|d| DEVICE_TYPES.contains(d))
            {
                n.device_type = d.into();
                n.device_type_source = "override".into();
            }
            if let Some(g) = &o.group_name {
                n.host_groups.retain(|x| x != g);
                n.host_groups.insert(0, g.clone());
            }
            n.overridden = o.clone();
        }
        n.position = input.positions.get(&n.key).cloned();
    }
    let mut connected: HashSet<&str> = HashSet::new();
    for e in &edges {
        connected.insert(&e.source);
        connected.insert(&e.target);
        match e.evidence.as_str() {
            "traceroute" => stats.by_evidence.traceroute += 1,
            "zabbix" => stats.by_evidence.zabbix += 1,
            _ => stats.by_evidence.manual += 1,
        }
    }
    stats.node_count = b.nodes.len() as u32;
    stats.edge_count = edges.len() as u32;
    stats.unconnected_count = b
        .nodes
        .iter()
        .filter(|n| !connected.contains(n.key.as_str()))
        .count() as u32;
    TopologyGraph {
        nodes: b.nodes,
        edges,
        stats,
        scan: None,
        zabbix: None,
    }
}

fn check_text(v: Option<String>, what: &str) -> AppResult<Option<String>> {
    match v.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
        Some(s) if s.chars().count() > MAX_NOTES => {
            Err(AppError::invalid(format!("{what} ist zu lang")))
        }
        Some(s) if s.chars().any(|c| c.is_control() && c != '\n') => {
            Err(AppError::invalid(format!("{what} enthält Steuerzeichen")))
        }
        other => Ok(other),
    }
}

fn check_key(key: &str) -> AppResult<()> {
    let ok = !key.is_empty()
        && key.len() <= MAX_TEXT
        && (key == "local"
            || key.starts_with("mac:")
            || key.starts_with("ip:")
            || key.starts_with("zbx:"))
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '-' | '%' | '_'));
    if ok {
        Ok(())
    } else {
        Err(AppError::invalid(format!("ungültiger Knoten „{key}“")))
    }
}

pub struct TopologyService {
    storage: Arc<Storage>,
    zabbix: Arc<ZabbixService>,
}

impl TopologyService {
    pub fn new(storage: Arc<Storage>, zabbix: Arc<ZabbixService>) -> Self {
        Self { storage, zabbix }
    }

    pub async fn load(&self, q: TopologyQuery) -> AppResult<TopologyGraph> {
        let mut input = TopologyInput {
            include_manual: q.include_manual,
            positions: self.storage.topology_positions()?,
            overrides: self.storage.topology_overrides()?,
            manual: self.storage.topology_manual_edges()?,
            ..Default::default()
        };
        let mut scan_source = None;
        if q.use_nmap {
            let id = match q.scan_id {
                Some(id) => Some(id),
                None => self.storage.latest_scan_for_topology()?,
            };
            if let Some(id) = id {
                let summary = self.storage.scan(id)?;
                input.scan_id = Some(id);
                input.scan_hosts = self.storage.scan_hosts(id)?;
                input.scan_finished_at = summary.finished_at;
                scan_source = Some(TopologyScanSource {
                    id,
                    label: summary.label.clone(),
                    finished_at: summary.finished_at,
                });
            }
        }
        let mut zabbix_source = None;
        if q.use_zabbix {
            let servers = self.storage.zabbix_servers()?;
            let mine = self
                .storage
                .project_zabbix_servers(self.storage.active_project())?;
            let server = match q.zabbix_server_id {
                Some(id) => servers.into_iter().find(|s| s.id == id),
                None => servers.into_iter().find(|s| mine.contains(&s.id)),
            };
            if let Some(server) = server {
                input.zabbix_server_id = Some(server.id);
                let mut error = None;
                let mut live = false;
                if q.live && server.enabled {
                    match self.zabbix.topology_data(server.id).await {
                        Ok(data) => {
                            live = true;
                            error = (!data.notes.is_empty()).then(|| data.notes.join("; "));
                            input.zabbix_hosts = data
                                .hosts
                                .into_iter()
                                .map(|h| {
                                    let ips = host_ips(&h);
                                    (h, ips)
                                })
                                .collect();
                            input.severities = data.severities;
                            input.links = data.links;
                        }
                        Err(e) => error = Some(e.message),
                    }
                }
                if !live {
                    let ips = self.storage.zabbix_cached_ips(server.id)?;
                    input.zabbix_hosts = self
                        .storage
                        .zabbix_cached_hosts()?
                        .into_iter()
                        .filter(|(s, _)| *s == server.id)
                        .map(|(_, h)| {
                            let list = ips
                                .get(&h.host_id)
                                .cloned()
                                .filter(|l| !l.is_empty())
                                .unwrap_or_else(|| h.ip.iter().cloned().collect());
                            (h, list)
                        })
                        .collect();
                    input.links = self.storage.zabbix_cached_links(server.id)?;
                }
                zabbix_source = Some(TopologyZabbixSource {
                    server_id: server.id,
                    name: server.name,
                    live,
                    error,
                });
            }
        }
        let mut graph = build(&input);
        graph.scan = scan_source;
        graph.zabbix = zabbix_source;
        Ok(graph)
    }

    pub fn save_positions(&self, positions: Vec<SavedPosition>) -> AppResult<()> {
        if positions.len() > MAX_POSITIONS {
            return Err(AppError::invalid("zu viele Positionen auf einmal"));
        }
        for p in &positions {
            check_key(&p.node_key)?;
            if !p.x.is_finite() || !p.y.is_finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7 {
                return Err(AppError::invalid("ungültige Position"));
            }
        }
        self.storage.topology_save_positions(&positions)
    }

    pub fn reset_positions(&self) -> AppResult<()> {
        self.storage.topology_reset_positions()
    }

    pub fn add_edge(&self, draft: ManualEdgeDraft) -> AppResult<TopologyEdge> {
        check_key(&draft.source_key)?;
        check_key(&draft.target_key)?;
        if draft.source_key == draft.target_key {
            return Err(AppError::invalid(
                "eine Verbindung braucht zwei verschiedene Geräte",
            ));
        }
        let label = check_text(draft.label, "Bezeichnung")?;
        if label.as_ref().is_some_and(|l| l.chars().count() > MAX_TEXT) {
            return Err(AppError::invalid("Bezeichnung ist zu lang"));
        }
        let draft = ManualEdgeDraft {
            label,
            notes: check_text(draft.notes, "Notiz")?,
            ..draft
        };
        let m = self.storage.topology_add_manual_edge(&draft)?;
        Ok(TopologyEdge {
            id: format!("manual:{}", m.id),
            source: m.source_key,
            target: m.target_key,
            evidence: "manual".into(),
            label: m.label,
            details: vec!["Manuell angelegt".into()],
            manual_id: Some(m.id),
            notes: m.notes,
        })
    }

    pub fn delete_edge(&self, id: i64) -> AppResult<()> {
        self.storage.topology_delete_manual_edge(id)
    }

    pub fn set_override(&self, key: String, o: NodeOverride) -> AppResult<()> {
        check_key(&key)?;
        if let Some(d) = o.device_type.as_deref() {
            if !DEVICE_TYPES.contains(&d) {
                return Err(AppError::invalid(format!("unbekannter Gerätetyp „{d}“")));
            }
        }
        let label = check_text(o.custom_label, "Bezeichnung")?;
        let group = check_text(o.group_name, "Gruppe")?;
        if [&label, &group]
            .iter()
            .any(|v| v.as_ref().is_some_and(|s| s.chars().count() > MAX_TEXT))
        {
            return Err(AppError::invalid("Text ist zu lang"));
        }
        self.storage.topology_set_override(
            &key,
            &NodeOverride {
                custom_label: label,
                device_type: o.device_type,
                group_name: group,
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::scanner::{OsMatch, ScanPort, ServiceCategory, TraceHop};
    use crate::models::zabbix::{AuthMode, ZabbixServerDraft};
    use crate::services::event_log::EventLog;
    use crate::services::scan_store::{tests::request, ScanOutcome};
    use crate::services::secrets::{MemorySecretStore, Secret};
    use crate::services::testing::Recorder;

    fn port(port: u16) -> ScanPort {
        ScanPort {
            port,
            protocol: "tcp".into(),
            state: "open".into(),
            reason: None,
            service_name: Some("ssh".into()),
            product: Some("OpenSSH".into()),
            version: None,
            extra_info: None,
            tunnel: None,
            category: ServiceCategory::Ssh,
            cpe: vec![],
            scripts: vec![],
        }
    }

    fn host(id: i64, ip: &str, mac: Option<&str>) -> ScanHost {
        ScanHost {
            id,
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
            segment: Some("10.0.0.0/24".into()),
            open_port_count: 0,
            last_seen: 100,
            ports: vec![],
            os_matches: vec![],
            scripts: vec![],
            trace: vec![],
        }
    }

    fn hop(ttl: u32, ip: &str) -> TraceHop {
        TraceHop {
            ttl,
            ip: ip.into(),
            host: None,
            rtt_ms: Some(1.0),
        }
    }

    fn zhost(
        id: &str,
        name: &str,
        ip: Option<&str>,
        mac: Option<&str>,
    ) -> (ZabbixHost, Vec<String>) {
        (
            ZabbixHost {
                host_id: id.into(),
                host: name.into(),
                name: name.into(),
                monitored: true,
                available: "available".into(),
                ip: ip.map(Into::into),
                dns: None,
                device_type: "server".into(),
                groups: vec!["Servers".into()],
                templates: vec![],
                interfaces: vec![],
                segment: None,
                snmp_version: None,
                mac: mac.map(Into::into),
            },
            ip.iter().map(|s| s.to_string()).collect(),
        )
    }

    fn input() -> TopologyInput {
        TopologyInput {
            scan_id: Some(12),
            zabbix_server_id: Some(1),
            include_manual: true,
            ..Default::default()
        }
    }

    fn node<'a>(g: &'a TopologyGraph, label: &str) -> &'a TopologyNode {
        g.nodes
            .iter()
            .find(|n| n.label == label || n.ip.as_deref() == Some(label))
            .unwrap_or_else(|| panic!("no node {label}"))
    }

    #[test]
    fn hosts_in_one_subnet_get_no_edge() {
        let mut i = input();
        i.scan_hosts = (1..=20)
            .map(|n| host(n, &format!("10.0.0.{n}"), None))
            .collect();
        let g = build(&i);
        assert_eq!(g.stats.node_count, 20);
        assert_eq!(g.edges.len(), 0, "same subnet proves no connection");
        assert_eq!(g.stats.unconnected_count, 20);
    }

    #[test]
    fn only_consecutive_traceroute_hops_make_edges() {
        let mut i = input();
        let mut target = host(1, "203.0.113.9", None);
        // TTL 2 timed out: 1 → 3 must not become an edge
        target.trace = vec![
            hop(1, "10.0.0.1"),
            hop(3, "198.51.100.1"),
            hop(4, "203.0.113.9"),
        ];
        i.scan_hosts = vec![target];
        let g = build(&i);
        let mut pairs: Vec<(String, String, String)> = g
            .edges
            .iter()
            .map(|e| (e.source.clone(), e.target.clone(), e.evidence.clone()))
            .collect();
        pairs.sort();
        assert_eq!(
            pairs,
            vec![
                (
                    "ip:198.51.100.1".into(),
                    "ip:203.0.113.9".into(),
                    "traceroute".into()
                ),
                ("local".into(), "ip:10.0.0.1".into(), "traceroute".into()),
            ]
        );
        let far = g
            .edges
            .iter()
            .find(|e| e.source == "ip:198.51.100.1")
            .unwrap();
        assert!(far.details[0].contains("Scan #12, TTL 3 → 4"));
        assert!(
            !g.edges
                .iter()
                .any(|e| e.source == "ip:10.0.0.1"
                    || e.target == "ip:10.0.0.1" && e.source != "local")
        );
        assert_eq!(node(&g, "10.0.0.1").device_type, "router");
        assert_eq!(node(&g, "10.0.0.1").device_type_source, "traceroute");
        assert_eq!(g.stats.by_evidence.traceroute, 2);
        assert_eq!(g.stats.traced_hosts, 1);
    }

    #[test]
    fn shared_hops_are_one_edge_with_all_observations() {
        let mut i = input();
        let mut a = host(1, "10.1.0.5", None);
        a.trace = vec![hop(1, "10.0.0.1"), hop(2, "10.1.0.1"), hop(3, "10.1.0.5")];
        let mut b = host(2, "10.1.0.6", None);
        b.trace = vec![hop(1, "10.0.0.1"), hop(2, "10.1.0.1"), hop(3, "10.1.0.6")];
        i.scan_hosts = vec![a, b];
        let g = build(&i);
        let core = g
            .edges
            .iter()
            .find(|e| e.id == "trace:ip:10.0.0.1|ip:10.1.0.1")
            .unwrap();
        assert_eq!(core.details.len(), 2);
        assert_eq!(g.stats.edge_count, 4);
    }

    #[test]
    fn merges_by_mac_then_ip_then_unique_name() {
        let mut i = input();
        let mut a = host(1, "10.0.0.2", Some("aa:bb:cc:00:00:01"));
        a.hostname = Some("core-sw.lan".into());
        let b = host(2, "10.0.0.3", None);
        let mut c = host(3, "10.0.0.4", None);
        c.hostname = Some("nas.lan".into());
        i.scan_hosts = vec![a, b, c];
        i.zabbix_hosts = vec![
            zhost(
                "100",
                "Core Switch",
                Some("10.9.9.9"),
                Some("AA-BB-CC-00-00-01"),
            ),
            zhost("101", "Web", Some("10.0.0.3"), None),
            zhost("102", "NAS", None, None),
        ];
        i.zabbix_hosts[2].0.host = "nas".into();
        let g = build(&i);
        assert_eq!(g.stats.node_count, 3);
        assert_eq!(g.stats.merged_count, 3);
        let sw = node(&g, "Core Switch");
        assert_eq!(sw.key, "mac:AA:BB:CC:00:00:01");
        assert_eq!(sw.sources, ["nmap", "zabbix"]);
        assert!(sw.notes[0].contains("MAC-Adresse"));
        assert!(node(&g, "Web").notes[0].contains("IP-Adresse"));
        assert!(node(&g, "NAS").notes[0].contains("Hostname"));
        assert_eq!(node(&g, "NAS").ip.as_deref(), Some("10.0.0.4"));
    }

    #[test]
    fn ambiguous_names_and_conflicting_macs_stay_apart() {
        let mut i = input();
        let mut a = host(1, "10.0.0.2", None);
        a.hostname = Some("printer.a.lan".into());
        let mut b = host(2, "10.0.0.3", None);
        b.hostname = Some("printer.b.lan".into());
        let c = host(3, "10.0.0.9", Some("AA:BB:CC:00:00:09"));
        i.scan_hosts = vec![a, b, c];
        i.zabbix_hosts = vec![
            zhost("100", "printer", None, None),
            // same IP as c, but another MAC (DHCP moved the address)
            zhost("101", "Laptop", Some("10.0.0.9"), Some("AA:BB:CC:00:00:77")),
        ];
        let g = build(&i);
        assert_eq!(g.stats.merged_count, 0);
        assert_eq!(g.stats.node_count, 5);
        assert!(node(&g, "Laptop").notes[0].contains("andere MAC"));
        assert_eq!(node(&g, "printer").sources, ["zabbix"]);
        assert!(node(&g, "printer").key.starts_with("zbx:1:"));
    }

    #[test]
    fn status_priority_is_offline_warning_online_unknown() {
        assert_eq!(worse_status("online", "offline"), "offline");
        assert_eq!(worse_status("warning", "online"), "warning");
        assert_eq!(worse_status("offline", "warning"), "offline");
        assert_eq!(worse_status("unknown", "online"), "online");
        let mut i = input();
        i.scan_hosts = vec![host(1, "10.0.0.2", None), host(2, "10.0.0.3", None)];
        i.zabbix_hosts = vec![
            zhost("1", "A", Some("10.0.0.2"), None),
            zhost("2", "B", Some("10.0.0.3"), None),
        ];
        i.zabbix_hosts[0].0.available = "unavailable".into();
        i.severities.insert("2".into(), 3);
        let g = build(&i);
        assert_eq!(node(&g, "A").status, "offline");
        assert_eq!(node(&g, "B").status, "warning");
        assert_eq!(node(&g, "B").problem_severity, Some(3));
    }

    #[test]
    fn zabbix_map_links_and_manual_edges_are_kept() {
        let mut i = input();
        i.zabbix_hosts = vec![
            zhost("1", "Router", Some("10.0.0.1"), None),
            zhost("2", "Switch", Some("10.0.0.2"), None),
            zhost("3", "Lonely", None, None),
        ];
        i.links = vec![
            MapLink {
                host_a: "1".into(),
                host_b: "2".into(),
                map: "Office".into(),
            },
            MapLink {
                host_a: "2".into(),
                host_b: "99".into(),
                map: "Office".into(),
            },
        ];
        i.manual = vec![
            ManualEdge {
                id: 7,
                source_key: "ip:10.0.0.2".into(),
                target_key: "zbx:1:3".into(),
                label: Some("Patchfeld 4".into()),
                notes: None,
                created_at: 0,
            },
            ManualEdge {
                id: 8,
                source_key: "ip:10.0.0.2".into(),
                target_key: "ip:10.0.0.250".into(),
                label: None,
                notes: None,
                created_at: 0,
            },
        ];
        let g = build(&i);
        assert_eq!(g.stats.by_evidence.zabbix, 1);
        assert_eq!(g.stats.by_evidence.manual, 1);
        assert_eq!(g.stats.hidden_manual, 1);
        let z = g.edges.iter().find(|e| e.evidence == "zabbix").unwrap();
        assert_eq!(z.details, ["Zabbix-Map „Office“"]);
        let m = g.edges.iter().find(|e| e.evidence == "manual").unwrap();
        assert_eq!(m.manual_id, Some(7));
        i.include_manual = false;
        assert_eq!(build(&i).stats.by_evidence.manual, 0);
    }

    #[test]
    fn device_types_come_from_override_zabbix_nmap_and_ports() {
        let mut i = input();
        let mut fw = host(1, "10.0.0.1", None);
        fw.os_matches = vec![OsMatch {
            name: "pfSense".into(),
            accuracy: 95,
            vendor: None,
            family: None,
            generation: None,
            device_type: Some("firewall".into()),
        }];
        let mut srv = host(2, "10.0.0.2", None);
        srv.ports = vec![port(22)];
        let mut ap = host(3, "10.0.0.3", None);
        ap.device_type = Some("WAP".into());
        let client = host(4, "10.0.0.4", None);
        i.scan_hosts = vec![fw, srv, ap, client];
        i.overrides.insert(
            "ip:10.0.0.4".into(),
            NodeOverride {
                custom_label: Some("Empfang".into()),
                device_type: Some("switch".into()),
                group_name: Some("Erdgeschoss".into()),
            },
        );
        let g = build(&i);
        assert_eq!(node(&g, "10.0.0.1").device_type, "firewall");
        assert_eq!(node(&g, "10.0.0.2").device_type, "server");
        assert_eq!(node(&g, "10.0.0.2").device_type_source, "ports");
        assert_eq!(node(&g, "10.0.0.2").services, ["ssh (OpenSSH)"]);
        assert_eq!(node(&g, "10.0.0.3").device_type, "wlan_ap");
        let e = node(&g, "Empfang");
        assert_eq!(e.device_type, "switch");
        assert_eq!(e.device_type_source, "override");
        assert_eq!(e.host_groups, ["Erdgeschoss"]);
    }

    #[test]
    fn map_links_need_two_single_hosts() {
        let maps = serde_json::json!([{
            "sysmapid": "1", "name": "Office",
            "selements": [
                {"selementid": "1", "elementtype": "0", "elements": [{"hostid": "10"}]},
                {"selementid": "2", "elementtype": "0", "elements": [{"hostid": "11"}]},
                {"selementid": "3", "elementtype": "4", "elements": []},
                {"selementid": "4", "elementtype": "3", "elements": [{"groupid": "5"}]}
            ],
            "links": [
                {"linkid": "1", "selementid1": "1", "selementid2": "2"},
                {"linkid": "2", "selementid1": "1", "selementid2": "3"},
                {"linkid": "3", "selementid1": "4", "selementid2": "2"}
            ]
        }]);
        let links = crate::services::zabbix_service::parse_map_links(&maps);
        assert_eq!(
            links,
            [MapLink {
                host_a: "10".into(),
                host_b: "11".into(),
                map: "Office".into()
            }]
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_scan_cached_zabbix_hosts_and_manual_edges_survive_in_sqlite() {
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let recorder = Arc::new(Recorder::default());
        let zabbix = Arc::new(ZabbixService::new(
            storage.clone(),
            Arc::new(MemorySecretStore::default()),
            EventLog::new(storage.clone(), recorder),
        ));
        let svc = TopologyService::new(storage.clone(), zabbix.clone());

        let id = storage
            .insert_scan("LAN", &request(), "nmap", None, 1000)
            .unwrap();
        let mut target = host(0, "10.0.0.20", Some("AA:BB:CC:00:00:20"));
        target.trace = vec![hop(1, "10.0.0.1"), hop(2, "10.0.0.20")];
        let gw = host(0, "10.0.0.1", None);
        storage
            .finish_scan(
                id,
                &ScanOutcome {
                    status: ScanStatus::Finished,
                    finished_at: 2000,
                    host_count: 2,
                    nmap_version: None,
                    error: None,
                    raw_xml: None,
                    raw_xml_path: None,
                },
                &[gw, target],
            )
            .unwrap();
        let server = zabbix
            .save(
                &ZabbixServerDraft {
                    id: None,
                    name: "Lab".into(),
                    url: "https://zabbix.example.test".into(),
                    auth_mode: AuthMode::Token,
                    username: None,
                    allow_insecure_tls: false,
                    enabled: true,
                },
                Some(Secret::new("t")),
            )
            .unwrap();
        storage
            .zabbix_cache_hosts(
                server.id,
                &[zhost("500", "Fileserver", Some("10.0.0.20"), None).0],
            )
            .unwrap();

        let g = svc.load(TopologyQuery::default()).await.unwrap();
        assert_eq!(g.scan.as_ref().map(|s| s.id), Some(id));
        let z = g.zabbix.as_ref().unwrap();
        assert!(!z.live);
        assert_eq!(z.server_id, server.id);
        let fs = node(&g, "Fileserver");
        assert_eq!(fs.key, "mac:AA:BB:CC:00:00:20");
        assert_eq!(fs.sources, ["nmap", "zabbix"]);
        assert_eq!(g.stats.by_evidence.traceroute, 2);

        let edge = svc
            .add_edge(ManualEdgeDraft {
                source_key: "ip:10.0.0.1".into(),
                target_key: fs.key.clone(),
                label: Some(" Uplink ".into()),
                notes: None,
            })
            .unwrap();
        assert_eq!(edge.label.as_deref(), Some("Uplink"));
        assert!(svc
            .add_edge(ManualEdgeDraft {
                source_key: "ip:10.0.0.1".into(),
                target_key: "ip:10.0.0.1".into(),
                label: None,
                notes: None,
            })
            .is_err());
        assert!(svc
            .add_edge(ManualEdgeDraft {
                source_key: "; rm -rf".into(),
                target_key: "ip:10.0.0.1".into(),
                label: None,
                notes: None,
            })
            .is_err());
        svc.save_positions(vec![SavedPosition {
            node_key: fs.key.clone(),
            x: 10.5,
            y: -3.0,
            locked: false,
        }])
        .unwrap();
        assert!(svc
            .save_positions(vec![SavedPosition {
                node_key: "ip:1.2.3.4".into(),
                x: f64::NAN,
                y: 0.0,
                locked: false,
            }])
            .is_err());
        svc.set_override(
            fs.key.clone(),
            NodeOverride {
                custom_label: None,
                device_type: Some("server".into()),
                group_name: None,
            },
        )
        .unwrap();
        assert!(svc
            .set_override(
                fs.key.clone(),
                NodeOverride {
                    device_type: Some("toaster".into()),
                    ..Default::default()
                }
            )
            .is_err());

        // a new service on the same database: everything is still there
        let again = TopologyService::new(storage.clone(), zabbix.clone());
        let g = again.load(TopologyQuery::default()).await.unwrap();
        let fs = node(&g, "Fileserver");
        assert_eq!(fs.position.as_ref().map(|p| (p.x, p.y)), Some((10.5, -3.0)));
        assert_eq!(fs.device_type_source, "override");
        assert_eq!(g.stats.by_evidence.manual, 1);

        again.delete_edge(edge.manual_id.unwrap()).unwrap();
        assert!(again.delete_edge(edge.manual_id.unwrap()).is_err());
        again.reset_positions().unwrap();
        let g = again
            .load(TopologyQuery {
                use_zabbix: false,
                include_manual: true,
                use_nmap: true,
                ..Default::default()
            })
            .await
            .unwrap();
        assert!(g.zabbix.is_none());
        assert!(g.nodes.iter().all(|n| n.position.is_none()));
        assert_eq!(g.stats.by_evidence.manual, 0);
    }
}
