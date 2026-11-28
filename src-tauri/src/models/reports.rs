//! Reports & History (prompt 012).

use serde::{Deserialize, Serialize};

/// The six kinds of the history (section 10).
pub const HISTORY_KINDS: [&str; 6] = [
    "scan",
    "capture",
    "speedTest",
    "monitoringSnapshot",
    "alert",
    "networkChange",
];

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFilter {
    pub project_id: i64,
    /// Empty = all kinds.
    #[serde(default)]
    pub kinds: Vec<String>,
    pub from_ms: Option<i64>,
    pub to_ms: Option<i64>,
    #[serde(default)]
    pub search: String,
    #[serde(default = "default_limit")]
    pub limit: u32,
    #[serde(default)]
    pub offset: u32,
}

fn default_limit() -> u32 {
    200
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub kind: String,
    pub id: i64,
    pub title: String,
    pub detail: String,
    pub timestamp: i64,
    /// Captures: the file is gone from disk.
    pub file_missing: bool,
    /// Open with: scan id, capture id, test id, Zabbix server id …
    pub ref_id: Option<i64>,
    pub ref_sub: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    pub items: Vec<HistoryItem>,
    pub total: u32,
    /// Count per kind (for the filter chips).
    pub counts: Vec<(String, u32)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitoringSnapshotSummary {
    pub id: i64,
    pub server_id: i64,
    pub server_name: String,
    pub captured_at: i64,
    pub total_hosts: u32,
    pub unavailable_hosts: u32,
    pub active_problems: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkChange {
    pub id: i64,
    pub detected_at: i64,
    /// `device_added`, `device_removed`, `port_opened`, `port_closed`, `service_changed`
    pub change_kind: String,
    pub host_ip: String,
    pub hostname: Option<String>,
    pub detail: String,
    pub scan_a_id: Option<i64>,
    pub scan_b_id: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvolutionPoint {
    pub t: i64,
    pub scan_id: i64,
    pub devices: u32,
    pub open_ports: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkEvolution {
    pub points: Vec<EvolutionPoint>,
    pub changes: Vec<NetworkChange>,
    pub devices_added: u32,
    pub devices_removed: u32,
    pub ports_opened: u32,
    pub ports_closed: u32,
    pub services_changed: u32,
}

/// What a report contains. Without ids, everything of the kinds in the period is taken.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportSpec {
    pub title: String,
    pub project_id: i64,
    pub from_ms: Option<i64>,
    pub to_ms: Option<i64>,
    #[serde(default)]
    pub kinds: Vec<String>,
    #[serde(default)]
    pub scan_ids: Vec<i64>,
    #[serde(default)]
    pub test_ids: Vec<i64>,
    #[serde(default)]
    pub capture_ids: Vec<i64>,
    pub compare_scans: Option<(i64, i64)>,
    pub compare_tests: Option<(i64, i64)>,
    /// `pdf`, `csv`, `json`, `xml`, `pcapng`
    pub format: String,
}

/// A chart the frontend drew in the light print palette.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartImage {
    pub title: String,
    /// PNG, base64 (with or without `data:image/png;base64,`).
    pub png_base64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportSummary {
    pub id: i64,
    pub project_id: i64,
    pub title: String,
    pub report_type: String,
    pub format: String,
    pub file_path: Option<String>,
    pub file_size: Option<u64>,
    pub file_missing: bool,
    pub created_at: i64,
}
