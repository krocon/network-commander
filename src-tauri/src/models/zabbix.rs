//! DTOs of Network Monitoring (Zabbix). `src/app/core/models/zabbix.models.ts` mirrors them.
//! None of them carries a token or password.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AuthMode {
    /// API token (Zabbix ≥ 5.4).
    Token,
    /// User name and password (`user.login`).
    Credentials,
}

impl AuthMode {
    pub fn as_str(self) -> &'static str {
        match self {
            AuthMode::Token => "token",
            AuthMode::Credentials => "credentials",
        }
    }

    pub fn parse(v: &str) -> Self {
        if v == "credentials" {
            AuthMode::Credentials
        } else {
            AuthMode::Token
        }
    }
}

/// What the frontend sends to save a server; the secret travels separately and goes to the
/// keychain only.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixServerDraft {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    pub url: String,
    pub auth_mode: AuthMode,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub allow_insecure_tls: bool,
    #[serde(default = "yes")]
    pub enabled: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixServer {
    pub id: i64,
    pub name: String,
    /// As entered, normalised (`https://host`).
    pub url: String,
    /// The JSON-RPC endpoint (`https://host/api_jsonrpc.php`).
    pub api_endpoint: String,
    pub auth_mode: AuthMode,
    pub username: Option<String>,
    pub allow_insecure_tls: bool,
    pub enabled: bool,
    /// A token or password is in the keychain.
    pub has_secret: bool,
    /// `online`, `offline`, `warning`, `unknown`
    pub last_status: String,
    pub last_version: Option<String>,
    pub last_checked_at: Option<i64>,
    pub last_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixConnectionStatus {
    pub server_id: i64,
    pub ok: bool,
    pub version: Option<String>,
    pub error: Option<String>,
    pub checked_at: i64,
    /// Plain HTTP or TLS checks off: the token travels or is accepted unprotected.
    pub insecure: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnmpDetails {
    /// `v1`, `v2c`, `v3`
    pub version: String,
    /// The community shown masked (`pu***`); never the full string.
    pub community_masked: Option<String>,
    pub security_name: Option<String>,
    /// `noAuthNoPriv`, `authNoPriv`, `authPriv`
    pub security_level: Option<String>,
    pub auth_protocol: Option<String>,
    pub priv_protocol: Option<String>,
    pub context_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixInterface {
    pub interface_id: String,
    /// `agent`, `snmp`, `ipmi`, `jmx`
    pub kind: String,
    pub ip: Option<String>,
    pub dns: Option<String>,
    pub port: String,
    pub main: bool,
    /// `available`, `unavailable`, `unknown`
    pub available: String,
    pub error: Option<String>,
    pub snmp: Option<SnmpDetails>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixHost {
    pub host_id: String,
    /// Technical name.
    pub host: String,
    /// Visible name.
    pub name: String,
    /// Monitoring on (`true`) or disabled.
    pub monitored: bool,
    /// `available`, `unavailable`, `unknown` (from the interfaces).
    pub available: String,
    pub ip: Option<String>,
    pub dns: Option<String>,
    /// `router`, `switch`, `firewall`, `accessPoint`, `server`, `networkDevice`
    pub device_type: String,
    pub groups: Vec<String>,
    pub templates: Vec<String>,
    pub interfaces: Vec<ZabbixInterface>,
    /// `/24` of the main IPv4 address.
    pub segment: Option<String>,
    pub snmp_version: Option<String>,
    /// Inventory field `macaddress_a` (normalized), for the topology.
    #[serde(default)]
    pub mac: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixMetric {
    /// `cpu`, `memory`, `disk`, `netIn`, `netOut`, `ifUtilization`, `packetErrors`, `packetLoss`,
    /// `latency`, `uptime`, `availability`, `temperature`
    pub key: String,
    pub label: String,
    pub value: Option<f64>,
    /// `%`, `bps`, `ms`, `s`, `°C`, ``
    pub unit: String,
    /// The Zabbix item it comes from.
    pub item_key: Option<String>,
    pub clock: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawItem {
    pub item_id: String,
    pub name: String,
    pub key: String,
    pub value: Option<String>,
    pub units: String,
    pub clock: Option<i64>,
    /// 0 float, 1 char, 2 log, 3 unsigned, 4 text
    pub value_type: u8,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostMetrics {
    pub host_id: String,
    pub metrics: Vec<ZabbixMetric>,
    pub items: Vec<RawItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedCount {
    pub id: String,
    pub name: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryRule {
    pub rule_id: String,
    pub name: String,
    pub ip_range: String,
    pub delay: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredHost {
    pub dhost_id: String,
    pub rule_id: String,
    pub ip: Option<String>,
    pub up: bool,
    pub last_up: Option<i64>,
    pub last_down: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixDiscovery {
    pub groups: Vec<NamedCount>,
    pub templates: Vec<NamedCount>,
    pub segments: Vec<NamedCount>,
    pub rules: Vec<DiscoveryRule>,
    pub discovered: Vec<DiscoveredHost>,
    /// Why rules or hosts could not be read (rights).
    pub notes: Vec<String>,
}

// ---- prompt 009 ----

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterfaceTraffic {
    pub host_id: String,
    pub host: String,
    pub interface: String,
    pub in_bps: f64,
    pub out_bps: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixDashboardSummary {
    pub server_id: i64,
    pub total_hosts: u32,
    pub available_hosts: u32,
    pub unavailable_hosts: u32,
    /// Active problems per severity 0 (not classified) … 5 (disaster).
    pub problems_by_severity: [u32; 6],
    pub active_problems: u32,
    pub network_throughput_bps: Option<f64>,
    pub cpu_usage_pct: Option<f64>,
    pub memory_usage_pct: Option<f64>,
    pub interface_traffic: Vec<InterfaceTraffic>,
    pub network_latency_ms: Option<f64>,
    pub system_availability_pct: Option<f64>,
    pub refreshed_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum TimeRange {
    Last15m,
    Last1h,
    Last24h,
    Last7d,
    Last30d,
    #[serde(rename_all = "camelCase")]
    Custom {
        from_ts: i64,
        to_ts: i64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MetricKind {
    Throughput,
    Cpu,
    Memory,
    PacketErrors,
    Latency,
    Availability,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricHistoryQuery {
    pub host_ids: Vec<String>,
    pub metric: MetricKind,
    pub range: TimeRange,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricSeries {
    pub host_id: String,
    pub host: String,
    pub label: String,
    pub unit: String,
    /// `history` (raw values) or `trend` (hourly avg/min/max).
    pub source: String,
    /// `[ms, value]`
    pub points: Vec<(i64, f64)>,
    pub min: Vec<(i64, f64)>,
    pub max: Vec<(i64, f64)>,
    /// Fewer points than Zabbix had (every n-th averaged).
    pub downsampled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Acknowledge {
    pub clock: i64,
    pub user: String,
    pub message: String,
    /// What was done: `acknowledged`, `closed`, `message`, `severity` …
    pub actions: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertInfo {
    pub clock: i64,
    pub step: u32,
    pub media_type: Option<String>,
    pub send_to: String,
    /// `sent`, `failed`, `pending`
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixProblem {
    pub event_id: String,
    pub trigger_id: String,
    pub host_id: Option<String>,
    pub host_name: Option<String>,
    pub name: String,
    pub severity: u8,
    pub clock: i64,
    pub r_clock: Option<i64>,
    pub acknowledged: bool,
    pub acknowledges: Vec<Acknowledge>,
    pub alerts: Vec<AlertInfo>,
    pub expression: Option<String>,
    pub manual_close: bool,
    pub opdata: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemFilter {
    #[serde(default)]
    pub min_severity: Option<u8>,
    #[serde(default)]
    pub host_id: Option<String>,
    #[serde(default)]
    pub unacknowledged_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcknowledgeRequest {
    pub event_ids: Vec<String>,
    pub message: String,
    #[serde(default)]
    pub close: bool,
    #[serde(default)]
    pub change_severity: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaTypeInfo {
    pub id: String,
    pub name: String,
    /// `email`, `script`, `sms`, `webhook`, `other`
    pub kind: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionInfo {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// `trigger`, `discovery`, `autoregistration`, `internal`, `service`
    pub event_source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZabbixIntegrations {
    pub media_types: Vec<MediaTypeInfo>,
    pub actions: Vec<ActionInfo>,
    /// The token may not read these (Zabbix admin rights).
    pub permission_note: Option<String>,
}
