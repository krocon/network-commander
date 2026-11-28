//! DTOs of the Speed Test (iPerf3). `src/app/core/models/iperf.models.ts` mirrors them.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SpeedTestMode {
    /// TCP, the client sends (upload).
    TcpClient,
    /// UDP, the client sends (upload).
    UdpClient,
    /// `-R`: the server sends (download).
    Reverse,
    /// `--bidir`: both send at once.
    Bidirectional,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Protocol {
    Tcp,
    Udp,
}

impl Protocol {
    pub fn as_str(self) -> &'static str {
        match self {
            Protocol::Tcp => "tcp",
            Protocol::Udp => "udp",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IpVersion {
    #[default]
    Auto,
    Ipv4,
    Ipv6,
}

fn default_port() -> u16 {
    5201
}
fn default_duration() -> u32 {
    10
}
fn default_interval() -> f32 {
    1.0
}
fn default_streams() -> u16 {
    1
}

/// One measurement as the user configures it; checked by `iperf_service::build_args`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestConfig {
    pub mode: SpeedTestMode,
    pub server_address: String,
    #[serde(default = "default_port")]
    pub port: u16,
    pub protocol: Protocol,
    #[serde(default)]
    pub ip_version: IpVersion,
    #[serde(default = "default_duration")]
    pub duration_secs: u32,
    #[serde(default = "default_interval")]
    pub interval_secs: f32,
    #[serde(default = "default_streams")]
    pub parallel_streams: u16,
    /// `-b`; without it iPerf3 sends UDP at only 1 Mbit/s.
    #[serde(default)]
    pub target_bandwidth_mbps: Option<f64>,
    /// `-M` (TCP)
    #[serde(default)]
    pub tcp_mss: Option<u32>,
    /// `-w`
    #[serde(default)]
    pub window_size_kb: Option<u32>,
    /// `--dscp` 0–63
    #[serde(default)]
    pub dscp: Option<u8>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Upload,
    Download,
}

impl Direction {
    pub fn as_str(self) -> &'static str {
        match self {
            Direction::Upload => "upload",
            Direction::Download => "download",
        }
    }

    pub fn parse(value: &str) -> Direction {
        if value == "download" {
            Direction::Download
        } else {
            Direction::Upload
        }
    }
}

/// One interval of one direction.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntervalPoint {
    pub seq: u32,
    pub start_sec: f64,
    pub end_sec: f64,
    pub direction: Direction,
    pub bps: f64,
    pub bytes: u64,
    pub retransmits: Option<u64>,
    pub jitter_ms: Option<f64>,
    pub lost_packets: Option<u64>,
    pub total_packets: Option<u64>,
}

/// Live points of a running test (event `iperf://interval`, batched).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntervalBatch {
    pub test_id: i64,
    pub points: Vec<IntervalPoint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeedTestStatus {
    Running,
    Finished,
    Failed,
    Stopped,
}

impl SpeedTestStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            SpeedTestStatus::Running => "running",
            SpeedTestStatus::Finished => "finished",
            SpeedTestStatus::Failed => "failed",
            SpeedTestStatus::Stopped => "stopped",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "running" => SpeedTestStatus::Running,
            "finished" => SpeedTestStatus::Finished,
            "stopped" => SpeedTestStatus::Stopped,
            _ => SpeedTestStatus::Failed,
        }
    }
}

/// What a test measured in total; `None` = not measured (e.g. jitter of TCP).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestResults {
    pub download_bps: Option<f64>,
    pub upload_bps: Option<f64>,
    pub avg_bps: Option<f64>,
    pub max_bps: Option<f64>,
    pub min_bps: Option<f64>,
    pub jitter_ms: Option<f64>,
    pub packet_loss_pct: Option<f64>,
    pub retransmits: Option<u64>,
    pub transfer_bytes: Option<u64>,
    pub duration_secs: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestSummary {
    pub id: i64,
    pub label: String,
    pub location: Option<String>,
    pub config: SpeedTestConfig,
    pub status: SpeedTestStatus,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub results: SpeedTestResults,
    pub error: Option<String>,
    pub process_id: Option<u64>,
    /// iPerf3 version that measured.
    pub iperf_version: Option<String>,
    /// Automation (prompt 004).
    pub schedule_id: Option<i64>,
    pub series_run_id: Option<String>,
    /// Project (prompt 011).
    pub project_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestDetail {
    pub summary: SpeedTestSummary,
    pub intervals: Vec<IntervalPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestProfile {
    pub id: i64,
    pub name: String,
    pub config: SpeedTestConfig,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestProfileDraft {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    pub config: SpeedTestConfig,
}

/// The local iPerf3 server (`iperf3 -s`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerRequest {
    /// `127.0.0.1` by default; any other address listens in the network.
    pub bind_address: String,
    pub port: u16,
    /// `-1`: end after one test.
    #[serde(default)]
    pub one_off: bool,
    /// The user confirmed listening beyond this computer.
    #[serde(default)]
    pub expose_confirmed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub process_id: u64,
    pub bind_address: String,
    pub port: u16,
    pub one_off: bool,
    pub started_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Csv,
    Json,
}

/// A measurement that repeats while the app runs (prompt 004).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestSchedule {
    pub id: i64,
    pub name: String,
    pub profile_id: i64,
    pub location: Option<String>,
    pub interval_mins: u32,
    pub enabled: bool,
    pub next_run_at: i64,
    pub last_run_at: Option<i64>,
    pub last_test_id: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleDraft {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    pub profile_id: i64,
    #[serde(default)]
    pub location: Option<String>,
    pub interval_mins: u32,
    #[serde(default = "yes")]
    pub enabled: bool,
}

fn yes() -> bool {
    true
}

/// One step of a test series: a profile, optionally against another server or with a location.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesItem {
    pub profile_id: i64,
    #[serde(default)]
    pub server_address: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestSeries {
    pub id: i64,
    pub name: String,
    pub pause_secs: u32,
    pub items: Vec<SeriesItem>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesDraft {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    pub pause_secs: u32,
    pub items: Vec<SeriesItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SeriesRunStatus {
    Running,
    Pausing,
    Finished,
    Stopped,
    Failed,
}

/// A running (or just ended) series, event `iperf://series`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesRun {
    pub run_id: String,
    pub series_id: i64,
    pub name: String,
    /// 1-based step that runs or ran last.
    pub step: u32,
    pub total: u32,
    pub status: SeriesRunStatus,
    pub test_ids: Vec<i64>,
    pub message: Option<String>,
}

/// Filter of comparisons and trends; empty fields do not filter.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestFilter {
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub server: Option<String>,
    #[serde(default)]
    pub protocol: Option<Protocol>,
    #[serde(default)]
    pub from_ms: Option<i64>,
    #[serde(default)]
    pub to_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricDelta {
    /// `downloadBps`, `uploadBps`, `avgBps`, `maxBps`, `minBps`, `jitterMs`, `packetLossPct`,
    /// `retransmits`
    pub metric: String,
    pub a: Option<f64>,
    pub b: Option<f64>,
    pub delta: Option<f64>,
    /// `None` when A is 0 or missing.
    pub delta_pct: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestComparison {
    pub a: SpeedTestDetail,
    pub b: SpeedTestDetail,
    pub deltas: Vec<MetricDelta>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub count: u32,
    pub mean: Option<f64>,
    pub median: Option<f64>,
    pub min: Option<f64>,
    pub max: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationStats {
    /// `None` = without location.
    pub location: Option<String>,
    pub runs: u32,
    pub download_bps: Stats,
    pub upload_bps: Stats,
    pub jitter_ms: Stats,
    pub packet_loss_pct: Stats,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerformancePoint {
    pub test_id: i64,
    pub at: i64,
    pub location: Option<String>,
    pub server: String,
    pub protocol: Protocol,
    pub download_bps: Option<f64>,
    pub upload_bps: Option<f64>,
    pub jitter_ms: Option<f64>,
    pub packet_loss_pct: Option<f64>,
}
