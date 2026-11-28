//! Network Topology (prompt 010): devices from Nmap and Zabbix merged into nodes; edges only with
//! evidence (traceroute, Zabbix map, manual).

use serde::{Deserialize, Serialize};

/// Which data the graph is built from. Missing ids pick the latest finished scan and the first
/// enabled Zabbix server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologyQuery {
    pub scan_id: Option<i64>,
    pub zabbix_server_id: Option<i64>,
    /// Leave Nmap or Zabbix out (`false`).
    #[serde(default = "yes")]
    pub use_nmap: bool,
    #[serde(default = "yes")]
    pub use_zabbix: bool,
    #[serde(default = "yes")]
    pub include_manual: bool,
    /// Ask Zabbix now; otherwise (or when it fails) the cached hosts and links are used.
    #[serde(default)]
    pub live: bool,
}

fn yes() -> bool {
    true
}

impl Default for TopologyQuery {
    fn default() -> Self {
        Self {
            scan_id: None,
            zabbix_server_id: None,
            use_nmap: true,
            use_zabbix: true,
            include_manual: true,
            live: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortBrief {
    pub port: u16,
    pub protocol: String,
    pub service: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedPosition {
    pub node_key: String,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub locked: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeOverride {
    pub custom_label: Option<String>,
    /// One of the seven device types.
    pub device_type: Option<String>,
    pub group_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologyNode {
    pub key: String,
    pub label: String,
    /// `router`, `switch`, `firewall`, `server`, `client`, `wlan_ap`, `unknown`
    pub device_type: String,
    /// Where the type comes from: `override`, `zabbix`, `nmap`, `traceroute`, `ports`, `none`.
    pub device_type_source: String,
    /// `online`, `offline`, `warning`, `unknown`
    pub status: String,
    pub segment: Option<String>,
    pub host_groups: Vec<String>,
    /// `nmap`, `traceroute`, `zabbix`, `local`
    pub sources: Vec<String>,
    pub ip: Option<String>,
    pub ipv6: Option<String>,
    pub hostname: Option<String>,
    pub mac: Option<String>,
    pub vendor: Option<String>,
    pub os: Option<String>,
    pub open_ports: Vec<PortBrief>,
    pub services: Vec<String>,
    /// Zabbix: `available`, `unavailable`, `unknown`, `disabled`; `None` without Zabbix.
    pub monitoring_status: Option<String>,
    /// Highest severity of an open Zabbix problem (0–5).
    pub problem_severity: Option<u8>,
    pub zabbix_server_id: Option<i64>,
    pub zabbix_host_id: Option<String>,
    pub scan_id: Option<i64>,
    pub scan_host_id: Option<i64>,
    pub last_scan: Option<i64>,
    pub position: Option<SavedPosition>,
    pub overridden: NodeOverride,
    /// Why two records were not merged, and similar remarks.
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologyEdge {
    /// `trace:<a>|<b>`, `zbx:<a>|<b>`, `manual:<id>`
    pub id: String,
    pub source: String,
    pub target: String,
    /// `traceroute`, `zabbix`, `manual`
    pub evidence: String,
    pub label: Option<String>,
    /// Human-readable proof, one line per observation.
    pub details: Vec<String>,
    pub manual_id: Option<i64>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceCount {
    pub traceroute: u32,
    pub zabbix: u32,
    pub manual: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologyStats {
    pub node_count: u32,
    pub edge_count: u32,
    pub unconnected_count: u32,
    pub merged_count: u32,
    pub by_evidence: EvidenceCount,
    /// Manual edges whose end is not in this graph.
    pub hidden_manual: u32,
    /// Hosts of the scan with traceroute data.
    pub traced_hosts: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologyScanSource {
    pub id: i64,
    pub label: String,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologyZabbixSource {
    pub server_id: i64,
    pub name: String,
    /// Asked now (`true`) or from the cache.
    pub live: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologyGraph {
    pub nodes: Vec<TopologyNode>,
    pub edges: Vec<TopologyEdge>,
    pub stats: TopologyStats,
    pub scan: Option<TopologyScanSource>,
    pub zabbix: Option<TopologyZabbixSource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualEdgeDraft {
    pub source_key: String,
    pub target_key: String,
    pub label: Option<String>,
    pub notes: Option<String>,
}
