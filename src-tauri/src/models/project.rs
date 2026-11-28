//! Projects, the dashboard snapshot and the global search (prompt 011).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    /// `chart-1` … `chart-8`
    pub color_token: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub scan_count: u32,
    pub speed_test_count: u32,
    pub capture_count: u32,
    pub zabbix_server_ids: Vec<i64>,
    pub is_default: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDraft {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub color_token: Option<String>,
    #[serde(default)]
    pub zabbix_server_ids: Vec<i64>,
}

/// The eight KPIs; `None` = no source for it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardKpis {
    pub total_devices: Option<u32>,
    pub online_devices: Option<u32>,
    pub offline_devices: Option<u32>,
    pub open_ports: Option<u32>,
    pub active_alerts: Option<u32>,
    pub current_bandwidth_bps: Option<f64>,
    pub average_latency_ms: Option<f64>,
    pub last_scan_at: Option<i64>,
    /// Where each KPI comes from, for the tooltip (`key` → text).
    pub sources: Vec<(String, String)>,
}

/// A point of a time series (`t` in ms).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct TimePoint {
    pub t: i64,
    pub v: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedSeries {
    pub name: String,
    pub points: Vec<TimePoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedValue {
    pub name: String,
    pub value: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficBar {
    pub name: String,
    pub in_bps: f64,
    pub out_bps: f64,
}

/// The network health score with its parts; `score` only with at least one part.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthScore {
    pub score: Option<f64>,
    /// Each part 0–100 with its explanation.
    pub parts: Vec<HealthPart>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthPart {
    pub key: String,
    pub label: String,
    pub value: f64,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentAnalysis {
    /// `scan`, `capture`, `speedTest`
    pub kind: String,
    pub id: i64,
    pub title: String,
    pub detail: String,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSnapshot {
    pub project_id: i64,
    pub kpis: DashboardKpis,
    /// Zabbix interface traffic (in, out) of the interfaces with the most traffic now.
    pub network_traffic: Vec<TrafficBar>,
    /// Download/upload of the speed tests.
    pub bandwidth_history: Vec<NamedSeries>,
    /// Devices online per scan.
    pub device_availability: Vec<NamedSeries>,
    /// Packets per protocol of the recent captures.
    pub protocol_distribution: Vec<NamedValue>,
    /// Open ports per service of the latest scan.
    pub open_ports_distribution: Vec<NamedValue>,
    pub network_health: HealthScore,
    /// Throughput, jitter and retransmits of the speed tests.
    pub performance_history: Vec<NamedSeries>,
    pub recent_analyses: Vec<RecentAnalysis>,
    /// Zabbix: server name and whether it answered.
    pub zabbix_note: Option<String>,
    pub generated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSearchHit {
    /// `device`, `service`, `scan`, `capture`, `speedTest`, `zabbixHost`
    pub kind: String,
    pub title: String,
    pub detail: String,
    /// What to open: scan id, capture id, test id, Zabbix server id.
    pub id: i64,
    /// Second key: scan host id, Zabbix host id.
    pub sub_id: Option<String>,
}
