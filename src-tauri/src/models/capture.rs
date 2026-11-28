//! DTOs of the Packet Analyzer (TShark). `src/app/core/models/capture.models.ts` mirrors them.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InterfaceKind {
    Ethernet,
    Wifi,
    Loopback,
    Bluetooth,
    Virtual,
    Extcap,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInterface {
    pub index: u32,
    /// What `-i` takes.
    pub name: String,
    pub description: Option<String>,
    pub kind: InterfaceKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionStatus {
    Ok,
    Missing,
    Unknown,
}

/// Whether this user may capture live, and how to change it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePermission {
    pub status: PermissionStatus,
    pub message: String,
    /// Steps for the platform; nothing is changed by the app.
    pub hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInterfacesResult {
    pub interfaces: Vec<CaptureInterface>,
    pub permission: CapturePermission,
    pub tshark_version: Option<String>,
    /// Why the list is empty, in TShark's words.
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRequest {
    /// One of the names `capture_interfaces` returned.
    pub interface: String,
    #[serde(default)]
    pub capture_filter: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    /// `-c`: stop after this many packets.
    #[serde(default)]
    pub max_packets: Option<u64>,
    /// `-a duration:N`
    #[serde(default)]
    pub max_duration_secs: Option<u32>,
    /// `-a filesize:KB`
    #[serde(default)]
    pub max_file_mb: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSummary {
    pub id: i64,
    pub name: String,
    pub file_path: String,
    pub interface_name: Option<String>,
    pub capture_filter: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub packet_count: u64,
    pub byte_count: u64,
    pub file_size_bytes: u64,
    /// Recorded here (`true`) or opened from a file (`false`).
    pub is_live: bool,
    /// The capture is still running.
    pub running: bool,
    pub notes: Option<String>,
    pub error: Option<String>,
    pub dropped: Option<u64>,
    pub process_id: Option<u64>,
    /// The file the app wrote lives in its data folder (deleting it is allowed).
    pub owned_file: bool,
    pub project_id: Option<i64>,
}

/// Live figures of a running capture (event `capture://stats`, at most 2 per second).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStats {
    pub capture_id: i64,
    pub packet_count: u64,
    pub packets_per_sec: f64,
    pub bytes_per_sec: f64,
    pub dropped_packets: Option<u64>,
    pub duration_secs: f64,
    pub file_size_bytes: u64,
}

/// One line of the packet table.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacketRow {
    pub number: u32,
    pub time_rel: f64,
    pub time_epoch: f64,
    pub source: String,
    pub destination: String,
    pub protocol: String,
    pub length: u32,
    pub info: String,
    pub tcp_flags: String,
    pub src_port: Option<u16>,
    pub dst_port: Option<u16>,
    pub tcp_stream: Option<u32>,
    #[serde(default)]
    pub marked: bool,
    #[serde(default)]
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum PacketSort {
    #[default]
    Number,
    Time,
    Source,
    Destination,
    Protocol,
    Length,
    Info,
    TcpFlags,
    SrcPort,
    DstPort,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum SortDir {
    #[default]
    Asc,
    Desc,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacketPage {
    pub capture_id: i64,
    pub offset: u32,
    /// Rows of the current view (after the display filter).
    pub total: u32,
    /// All packets read so far.
    pub total_all: u32,
    pub rows: Vec<PacketRow>,
    pub display_filter: Option<String>,
    /// The index is still being read (live capture or a large file).
    pub indexing: bool,
    /// More packets than the table holds; the file has them all.
    pub capped: bool,
}

/// Packets were added to a capture (event `capture://packets-added`): only the count.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacketsAdded {
    pub capture_id: i64,
    pub total_all: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptureExportFormat {
    Pcapng,
    Csv,
    Json,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportScope {
    All,
    Selected,
    Filtered,
}

// ---- prompt 006: details and display filters ----

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolNode {
    pub name: String,
    pub showname: String,
    pub value: Option<String>,
    /// Byte range `[pos, pos + size)` in the frame.
    pub pos: usize,
    pub size: usize,
    pub children: Vec<ProtocolNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacketDetail {
    pub capture_id: i64,
    pub frame_number: u32,
    pub layers: Vec<ProtocolNode>,
    pub bytes: Vec<u8>,
    /// More bytes than kept (reassembled frames).
    pub truncated: bool,
    pub marked: bool,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterValidation {
    pub valid: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterFieldSuggestion {
    pub name: String,
    pub label: String,
    pub field_type: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterResult {
    pub matched: u32,
    pub total: u32,
}

// ---- prompt 007: TCP and statistics ----

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcpConversationStats {
    pub stream_id: u32,
    pub src: String,
    pub dst: String,
    pub packets: u32,
    pub bytes: u64,
    pub duration_secs: f64,
    pub handshake_ok: bool,
    pub handshake_ms: Option<f64>,
    /// `fin`, `rst` or `open`
    pub teardown: String,
    pub retransmissions: u32,
    pub dup_acks: u32,
    pub lost_segments: u32,
    pub avg_rtt_ms: Option<f64>,
    pub min_rtt_ms: Option<f64>,
    pub max_rtt_ms: Option<f64>,
    pub min_window: Option<u64>,
    pub max_window: Option<u64>,
    pub zero_window_count: u32,
    pub first_frame: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamChunk {
    /// Sent by the node that opened the connection.
    pub from_client: bool,
    /// The bytes as hex.
    pub hex: String,
    pub length: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcpStreamContent {
    pub stream_id: u32,
    pub client: Option<String>,
    pub server: Option<String>,
    pub chunks: Vec<StreamChunk>,
    pub client_bytes: usize,
    pub server_bytes: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcpGraphPoint {
    pub frame: u32,
    pub time: f64,
    pub from_client: bool,
    pub seq: Option<u64>,
    pub len: u32,
    pub rtt_ms: Option<f64>,
    pub window: Option<u64>,
    pub retransmission: bool,
    pub dup_ack: bool,
    pub lost_segment: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcpStreamGraphData {
    pub stream_id: u32,
    pub points: Vec<TcpGraphPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HierarchyNode {
    pub protocol: String,
    pub frames: u64,
    pub bytes: u64,
    /// Share of all frames.
    pub percent: f64,
    pub children: Vec<HierarchyNode>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StatsLayer {
    Ethernet,
    Ipv4,
    Ipv6,
    Tcp,
    Udp,
}

impl StatsLayer {
    pub fn tap(self) -> &'static str {
        match self {
            StatsLayer::Ethernet => "eth",
            StatsLayer::Ipv4 => "ip",
            StatsLayer::Ipv6 => "ipv6",
            StatsLayer::Tcp => "tcp",
            StatsLayer::Udp => "udp",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointRow {
    pub address: String,
    pub port: Option<u16>,
    pub packets: u64,
    pub bytes: u64,
    pub tx_packets: u64,
    pub tx_bytes: u64,
    pub rx_packets: u64,
    pub rx_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationRow {
    pub a: String,
    pub b: String,
    /// Frames and bytes B → A (`<-`) and A → B (`->`).
    pub b_to_a_frames: u64,
    pub b_to_a_bytes: u64,
    pub a_to_b_frames: u64,
    pub a_to_b_bytes: u64,
    pub frames: u64,
    pub bytes: u64,
    pub rel_start: f64,
    pub duration: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IoPoint {
    pub start: f64,
    pub end: f64,
    pub frames: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LengthBucket {
    pub label: String,
    pub count: u64,
    pub average: Option<f64>,
    pub percent: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpertEntry {
    /// `error`, `warning`, `note`, `chat`, `comment`
    pub severity: String,
    pub group: String,
    pub protocol: String,
    pub summary: String,
    pub count: u64,
    pub first_frame: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NameCount {
    pub name: String,
    pub packets: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficSummary {
    pub packets: u64,
    pub bytes: u64,
    pub duration_secs: f64,
    pub packets_per_sec: f64,
    pub bits_per_sec: f64,
    pub avg_packet_size: f64,
    pub first_epoch: Option<f64>,
    pub top_protocols: Vec<NameCount>,
    pub top_talkers: Vec<NameCount>,
}
