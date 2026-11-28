//! DTOs of the Network Scanner (Nmap). `src/app/core/models/scanner.models.ts` mirrors them.

use super::ProcessProgress;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The Nmap scan technique. Everything but `Discovery` and `TcpConnect` needs raw sockets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScanType {
    /// `-sn`: which hosts answer, no port scan.
    Discovery,
    /// `-sS`
    TcpSyn,
    /// `-sT`: works without privileges.
    TcpConnect,
    /// `-sU`
    Udp,
    /// `-sA`
    Ack,
    /// `-sF`
    Fin,
    /// `-sN`
    Null,
    /// `-sX`
    Xmas,
}

impl ScanType {
    pub fn flag(self) -> &'static str {
        match self {
            ScanType::Discovery => "-sn",
            ScanType::TcpSyn => "-sS",
            ScanType::TcpConnect => "-sT",
            ScanType::Udp => "-sU",
            ScanType::Ack => "-sA",
            ScanType::Fin => "-sF",
            ScanType::Null => "-sN",
            ScanType::Xmas => "-sX",
        }
    }

    /// Needs administrator/root rights (raw sockets; on Windows Npcap).
    pub fn needs_privileges(self) -> bool {
        !matches!(self, ScanType::Discovery | ScanType::TcpConnect)
    }

    /// May disturb the scanned network or trip its intrusion detection.
    pub fn intrusive(self) -> bool {
        matches!(
            self,
            ScanType::Udp | ScanType::Ack | ScanType::Fin | ScanType::Null | ScanType::Xmas
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum TimingTemplate {
    T0,
    T1,
    T2,
    #[default]
    T3,
    T4,
    T5,
}

impl TimingTemplate {
    pub fn flag(self) -> &'static str {
        match self {
            TimingTemplate::T0 => "-T0",
            TimingTemplate::T1 => "-T1",
            TimingTemplate::T2 => "-T2",
            TimingTemplate::T3 => "-T3",
            TimingTemplate::T4 => "-T4",
            TimingTemplate::T5 => "-T5",
        }
    }
}

/// What the user asks to scan. Every field is checked by `nmap_service::build_args`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanRequest {
    #[serde(default)]
    pub label: Option<String>,
    pub targets: Vec<String>,
    pub scan_type: ScanType,
    #[serde(default)]
    pub port_range: Option<String>,
    #[serde(default)]
    pub service_detection: bool,
    #[serde(default)]
    pub os_detection: bool,
    #[serde(default)]
    pub timing: TimingTemplate,
    #[serde(default)]
    pub max_parallelism: Option<u32>,
    #[serde(default)]
    pub host_timeout_secs: Option<u32>,
    #[serde(default)]
    pub excluded_hosts: Vec<String>,
    #[serde(default)]
    pub excluded_ports: Option<String>,
    /// NSE scripts by name (prompt 002); empty = none.
    #[serde(default)]
    pub scripts: Vec<String>,
    /// `--script-args`: key and value checked one by one.
    #[serde(default)]
    pub script_args: BTreeMap<String, String>,
    /// `--traceroute` (prompt 002).
    #[serde(default)]
    pub traceroute: bool,
    /// The user confirmed that they may scan these networks.
    #[serde(default)]
    pub authorized_confirmed: bool,
    /// The user confirmed options that may disturb the network.
    #[serde(default)]
    pub intrusive_confirmed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScanStatus {
    Running,
    Finished,
    Failed,
    Stopped,
}

impl ScanStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            ScanStatus::Running => "running",
            ScanStatus::Finished => "finished",
            ScanStatus::Failed => "failed",
            ScanStatus::Stopped => "stopped",
        }
    }

    pub fn parse(value: &str) -> ScanStatus {
        match value {
            "running" => ScanStatus::Running,
            "finished" => ScanStatus::Finished,
            "stopped" => ScanStatus::Stopped,
            _ => ScanStatus::Failed,
        }
    }
}

/// A scan as listed in the history.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSummary {
    pub id: i64,
    pub label: String,
    pub targets: Vec<String>,
    pub request: ScanRequest,
    pub status: ScanStatus,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    /// Addresses Nmap scanned (up and down).
    pub host_count: u32,
    /// Hosts that answered; only these are stored.
    pub online_count: u32,
    pub open_port_count: u32,
    pub nmap_version: Option<String>,
    pub command_line: String,
    pub error: Option<String>,
    /// The Nmap process while it runs.
    pub process_id: Option<u64>,
    pub progress: Option<ProcessProgress>,
    /// Whether the raw XML is kept.
    pub has_raw_xml: bool,
    /// Project the scan belongs to (prompt 011).
    pub project_id: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ServiceCategory {
    Web,
    Ssh,
    Database,
    FtpMail,
    SslTls,
    Other,
}

impl ServiceCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            ServiceCategory::Web => "web",
            ServiceCategory::Ssh => "ssh",
            ServiceCategory::Database => "database",
            ServiceCategory::FtpMail => "ftpMail",
            ServiceCategory::SslTls => "sslTls",
            ServiceCategory::Other => "other",
        }
    }

    pub fn parse(value: &str) -> ServiceCategory {
        match value {
            "web" => ServiceCategory::Web,
            "ssh" => ServiceCategory::Ssh,
            "database" => ServiceCategory::Database,
            "ftpMail" => ServiceCategory::FtpMail,
            "sslTls" => ServiceCategory::SslTls,
            _ => ServiceCategory::Other,
        }
    }
}

/// Output of one NSE script (`<script id output>`), on a port or a host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptResult {
    pub id: String,
    pub output: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanPort {
    pub port: u16,
    /// `tcp`, `udp`, `sctp`
    pub protocol: String,
    /// `open`, `closed`, `filtered`, `open|filtered` …
    pub state: String,
    pub reason: Option<String>,
    pub service_name: Option<String>,
    pub product: Option<String>,
    pub version: Option<String>,
    pub extra_info: Option<String>,
    /// `ssl` when the service runs over TLS.
    pub tunnel: Option<String>,
    pub category: ServiceCategory,
    #[serde(default)]
    pub cpe: Vec<String>,
    #[serde(default)]
    pub scripts: Vec<ScriptResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsMatch {
    pub name: String,
    pub accuracy: u8,
    pub vendor: Option<String>,
    pub family: Option<String>,
    pub generation: Option<String>,
    /// `osclass type`: router, switch, firewall, WAP, general purpose …
    pub device_type: Option<String>,
}

/// One hop of `--traceroute` (prompt 002).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceHop {
    pub ttl: u32,
    pub ip: String,
    pub host: Option<String>,
    pub rtt_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanHost {
    pub id: i64,
    pub ip: Option<String>,
    pub ipv6: Option<String>,
    pub hostname: Option<String>,
    /// `up` or `down`
    pub status: String,
    pub reason: Option<String>,
    pub mac: Option<String>,
    pub vendor: Option<String>,
    pub os_name: Option<String>,
    pub os_version: Option<String>,
    pub os_accuracy: Option<u8>,
    pub device_type: Option<String>,
    /// The target network the host belongs to (`192.168.1.0/24`).
    pub segment: Option<String>,
    pub open_port_count: u32,
    pub last_seen: i64,
    pub ports: Vec<ScanPort>,
    pub os_matches: Vec<OsMatch>,
    #[serde(default)]
    pub scripts: Vec<ScriptResult>,
    #[serde(default)]
    pub trace: Vec<TraceHop>,
}

impl ScanHost {
    /// The address that identifies the host: IPv4, else IPv6, else MAC.
    pub fn key(&self) -> Option<&str> {
        self.ip
            .as_deref()
            .or(self.ipv6.as_deref())
            .or(self.mac.as_deref())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanDetail {
    pub summary: ScanSummary,
    pub hosts: Vec<ScanHost>,
}

/// The options of a scan profile: a [`ScanRequest`] without targets and confirmations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileOptions {
    pub scan_type: ScanType,
    #[serde(default)]
    pub port_range: Option<String>,
    #[serde(default)]
    pub service_detection: bool,
    #[serde(default)]
    pub os_detection: bool,
    #[serde(default)]
    pub timing: TimingTemplate,
    #[serde(default)]
    pub max_parallelism: Option<u32>,
    #[serde(default)]
    pub host_timeout_secs: Option<u32>,
    #[serde(default)]
    pub excluded_ports: Option<String>,
    #[serde(default)]
    pub scripts: Vec<String>,
    #[serde(default)]
    pub script_args: BTreeMap<String, String>,
    #[serde(default)]
    pub traceroute: bool,
}

/// A scan profile: one of the seven built in ones (read only) or one of the user's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProfile {
    /// `builtin:<slug>` or `user:<row id>`.
    pub id: String,
    pub name: String,
    pub description: String,
    pub builtin: bool,
    pub options: ProfileOptions,
    pub created_at: i64,
    pub updated_at: i64,
}

/// What the frontend sends to save a profile; `id` = `None` creates one.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileDraft {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub options: ProfileOptions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileImport {
    pub imported: Vec<ScanProfile>,
    /// What was left out and why, for the user.
    pub warnings: Vec<String>,
}

/// An NSE script of the local Nmap installation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NseScript {
    pub name: String,
    pub categories: Vec<String>,
    /// First paragraph of its `description`.
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NseCatalog {
    /// The `scripts` folder the list comes from; `None` = not found.
    pub scripts_dir: Option<String>,
    pub scripts: Vec<NseScript>,
}

/// A host as the comparison names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHost {
    pub key: String,
    pub hostname: Option<String>,
    pub mac: Option<String>,
    pub open_ports: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffPort {
    pub port: u16,
    pub protocol: String,
    pub service: Option<String>,
}

/// Something of a port that differs: its state or the service found on it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortChange {
    pub port: u16,
    pub protocol: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostChange {
    pub host: DiffHost,
    pub opened: Vec<DiffPort>,
    pub closed: Vec<DiffPort>,
    pub state_changes: Vec<PortChange>,
    pub service_changes: Vec<PortChange>,
    /// Operating system before and after, when it differs.
    pub os_before: Option<String>,
    pub os_after: Option<String>,
    pub os_changed: bool,
}

/// The same MAC address under another IP address.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostMove {
    pub mac: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanDiff {
    pub scan_a: ScanSummary,
    pub scan_b: ScanSummary,
    /// Up in B, not in A.
    pub added: Vec<DiffHost>,
    /// Up in A, not (or no longer up) in B.
    pub removed: Vec<DiffHost>,
    pub changed: Vec<HostChange>,
    pub moved: Vec<HostMove>,
    pub unchanged: u32,
}
