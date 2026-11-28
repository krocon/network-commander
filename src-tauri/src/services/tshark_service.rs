//! The Packet Analyzer on TShark, free of Tauri.
//!
//! Packets stay in their PCAP/PCAPNG file. For the table Rust keeps one summary row per packet of
//! the open captures (a session) and hands the frontend only the window it shows
//! (`packets(offset, limit, sort)`); sorting and the display filter are index lists in the session.
//! Live captures run `tshark -w <file> -P -T fields` and are stopped with SIGINT so the file is
//! complete. Every TShark run uses `LC_ALL=C` and gets its arguments one by one; interfaces must be
//! ones `-D` listed, frame numbers are numbers, filters are single arguments.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::capture::{
    CaptureExportFormat, CaptureInterface, CaptureInterfacesResult, CapturePermission,
    CaptureRequest, CaptureStats, CaptureSummary, ConversationRow, EndpointRow, ExpertEntry,
    ExportScope, FilterFieldSuggestion, FilterResult, FilterValidation, HierarchyNode, IoPoint,
    LengthBucket, NameCount, PacketDetail, PacketPage, PacketRow, PacketSort, PacketsAdded,
    PermissionStatus, SortDir, StatsLayer, TcpConversationStats, TcpGraphPoint, TcpStreamContent,
    TcpStreamGraphData, TrafficSummary,
};
use crate::models::{now_ms, NewEvent, OutputStream, ProcessState, Severity, ToolId};
use crate::services::capture_store::CaptureEnd;
use crate::services::event_log::EventLog;
use crate::services::process_manager::{ProcessManager, ProcessSpec};
use crate::services::storage_service::Storage;
use crate::services::tool_service::ToolService;
use crate::services::tshark_parse::{self, PacketColumns};
use crate::services::Notifier;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

pub const EVENT_STATS: &str = "capture://stats";
pub const EVENT_PACKETS: &str = "capture://packets-added";
pub const EVENT_STATE: &str = "capture://state";

/// Packets a session holds at most (the file keeps all of them).
pub const MAX_SESSION_PACKETS: usize = 2_000_000;
/// Rows of one page at most.
pub const MAX_PAGE: u32 = 2000;
/// Sessions kept in memory; the oldest that does not record is dropped.
const MAX_SESSIONS: usize = 4;
/// Decoded packets kept per session.
const DETAIL_CACHE: usize = 32;
/// Bytes of one frame shown at most.
pub const MAX_FRAME_BYTES: usize = 1024 * 1024;
/// A followed stream is cut here.
pub const MAX_STREAM_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_FILTER_LEN: usize = 2048;
/// A file opened for analysis may be this large.
pub const MAX_OPEN_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// Live figures at most this often.
const STATS_EVERY: Duration = Duration::from_millis(500);
/// TShark gets this long to finish its file after SIGINT.
const STOP_GRACE: Duration = Duration::from_secs(3);
const ANALYSIS_LIMIT: Duration = Duration::from_secs(600);

fn invalid(message: impl Into<String>) -> AppError {
    AppError::invalid(message)
}

/// A capture or display filter is one argument: bounded, no control characters, no leading `-`.
pub fn check_filter(expr: &str, what: &str) -> AppResult<String> {
    let t = expr.trim();
    if t.len() > MAX_FILTER_LEN {
        return Err(invalid(format!("{what} ist zu lang")));
    }
    if t.starts_with('-') {
        return Err(invalid(format!("{what} darf nicht mit „-“ beginnen")));
    }
    if t.chars().any(char::is_control) {
        return Err(invalid(format!("{what} enthält Steuerzeichen")));
    }
    Ok(t.to_owned())
}

/// Checks a request against the interfaces `-D` listed and builds the live capture arguments.
pub fn capture_args(
    request: &CaptureRequest,
    known: &[CaptureInterface],
    file: &Path,
    columns: &PacketColumns,
) -> AppResult<Vec<String>> {
    if !known.iter().any(|i| i.name == request.interface) {
        return Err(invalid(
            "unbekanntes Interface: bitte eines aus der Liste wählen (Liste neu laden)",
        ));
    }
    let mut args = vec![
        "-i".to_owned(),
        request.interface.clone(),
        "-w".into(),
        file.display().to_string(),
        "-P".into(),
        "-l".into(),
        "-n".into(),
    ];
    if let Some(f) = request
        .capture_filter
        .as_deref()
        .filter(|f| !f.trim().is_empty())
    {
        args.push("-f".into());
        args.push(check_filter(f, "Der Capture-Filter")?);
    }
    if let Some(n) = request.max_packets {
        if !(1..=100_000_000).contains(&n) {
            return Err(invalid("Paketlimit zwischen 1 und 100 000 000"));
        }
        args.push("-c".into());
        args.push(n.to_string());
    }
    if let Some(s) = request.max_duration_secs {
        if !(1..=7 * 24 * 3600).contains(&s) {
            return Err(invalid("Dauer zwischen 1 s und 7 Tagen"));
        }
        args.push("-a".into());
        args.push(format!("duration:{s}"));
    }
    if let Some(mb) = request.max_file_mb {
        if !(1..=1_000_000).contains(&mb) {
            return Err(invalid("Dateigröße zwischen 1 MB und 1 TB"));
        }
        args.push("-a".into());
        args.push(format!("filesize:{}", mb as u64 * 1000));
    }
    args.extend(fields_args(columns));
    Ok(args)
}

fn fields_args(columns: &PacketColumns) -> Vec<String> {
    let mut args = vec![
        "-T".to_owned(),
        "fields".into(),
        "-E".into(),
        "separator=/t".into(),
        "-E".into(),
        "quote=n".into(),
        "-E".into(),
        "occurrence=f".into(),
    ];
    args.extend(columns.field_args());
    args
}

/// Whether this user may capture live, by platform. Nothing is changed.
pub fn check_permission(interfaces: &[CaptureInterface]) -> CapturePermission {
    // Windows always answers from the Npcap check below; the count is for the other systems.
    #[cfg_attr(windows, allow(unused_variables))]
    let real = interfaces
        .iter()
        .filter(|i| i.kind != crate::models::capture::InterfaceKind::Extcap)
        .count();
    #[cfg(target_os = "macos")]
    {
        let mut denied = false;
        for n in 0..8 {
            match std::fs::File::open(format!("/dev/bpf{n}")) {
                Ok(_) => {
                    return CapturePermission {
                        status: PermissionStatus::Ok,
                        message: "Live-Mitschnitt ist möglich (/dev/bpf lesbar).".into(),
                        hint: None,
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => denied = true,
                Err(_) => {}
            }
        }
        if denied {
            return CapturePermission {
                status: PermissionStatus::Missing,
                message: "Keine Rechte auf /dev/bpf*: Live-Mitschnitt ist nicht möglich.".into(),
                hint: Some(
                    "Wireshark-Installer: „Install ChmodBPF.pkg“ ausführen (richtet die Gruppe access_bpf ein), \
                     danach ab- und wieder anmelden. Network Commander ändert keine Rechte."
                        .into(),
                ),
            };
        }
    }
    #[cfg(target_os = "linux")]
    {
        use nix::unistd::{geteuid, getgroups};
        if geteuid().is_root() {
            return CapturePermission {
                status: PermissionStatus::Ok,
                message: "Die App läuft als root.".into(),
                hint: None,
            };
        }
        let wireshark_gid = std::fs::read_to_string("/etc/group").ok().and_then(|t| {
            t.lines().find_map(|l| {
                let parts: Vec<&str> = l.split(':').collect();
                (parts.first() == Some(&"wireshark"))
                    .then(|| parts.get(2).and_then(|g| g.parse::<u32>().ok()))
                    .flatten()
            })
        });
        let member = wireshark_gid.is_some_and(|gid| {
            getgroups()
                .map(|gs| gs.iter().any(|g| g.as_raw() == gid))
                .unwrap_or(false)
        });
        if member {
            return CapturePermission {
                status: PermissionStatus::Ok,
                message: "Mitglied der Gruppe wireshark (dumpcap darf mitschneiden).".into(),
                hint: None,
            };
        }
        return CapturePermission {
            status: if real == 0 {
                PermissionStatus::Missing
            } else {
                PermissionStatus::Unknown
            },
            message: "Nicht in der Gruppe wireshark: Live-Mitschnitt geht womöglich nicht.".into(),
            hint: Some(
                "Debian/Ubuntu: „sudo dpkg-reconfigure wireshark-common“ (Ja wählen) und \
                 „sudo usermod -aG wireshark $USER“, danach neu anmelden. Network Commander ändert keine Rechte."
                    .into(),
            ),
        };
    }
    #[cfg(windows)]
    {
        let npcap = std::env::var_os("SystemRoot")
            .map(|r| Path::new(&r).join("System32").join("Npcap").is_dir())
            .unwrap_or(false);
        return if npcap {
            CapturePermission {
                status: PermissionStatus::Ok,
                message: "Npcap ist installiert.".into(),
                hint: None,
            }
        } else {
            CapturePermission {
                status: PermissionStatus::Missing,
                message: "Npcap fehlt: Live-Mitschnitt ist nicht möglich.".into(),
                hint: Some(
                    "Npcap von https://npcap.com installieren (bei Wireshark enthalten).".into(),
                ),
            }
        };
    }
    #[allow(unreachable_code)]
    CapturePermission {
        status: if real == 0 {
            PermissionStatus::Missing
        } else {
            PermissionStatus::Unknown
        },
        message: if real == 0 {
            "TShark meldet keine Netzwerk-Interfaces: vermutlich fehlen Rechte.".into()
        } else {
            "Ob Live-Mitschnitt erlaubt ist, zeigt sich beim Start.".into()
        },
        hint: None,
    }
}

/// A clear text for TShark's capture errors.
pub fn capture_error_hint(stderr: &str) -> Option<String> {
    let l = stderr.to_ascii_lowercase();
    if l.contains("permission")
        || l.contains("don't have permission")
        || l.contains("operation not permitted")
    {
        return Some(
            "Keine Rechte für den Live-Mitschnitt auf diesem Interface. Die Diagnose oben zeigt, wie sie sich \
             einrichten lassen; PCAP-Dateien lassen sich ohne Rechte öffnen."
                .into(),
        );
    }
    if l.contains("can't parse filter expression") || l.contains("syntax error") {
        return Some("Der Capture-Filter (BPF) ist ungültig.".into());
    }
    None
}

// ---- sessions ----

/// Sort, direction and display filter of a cached view.
type ViewKey = (PacketSort, SortDir, Option<String>);

#[derive(Default)]
struct Session {
    file: PathBuf,
    packets: Vec<PacketRow>,
    /// Position of each frame number in `packets`.
    by_frame: HashMap<u32, usize>,
    bytes: u64,
    indexing: bool,
    capped: bool,
    filter: Option<(String, Vec<u32>)>,
    order: Option<(ViewKey, Vec<u32>)>,
    details: VecDeque<PacketDetail>,
    cache: HashMap<String, serde_json::Value>,
    used: u64,
    live: bool,
}

impl Session {
    fn push(&mut self, row: PacketRow) -> bool {
        if self.packets.len() >= MAX_SESSION_PACKETS {
            self.capped = true;
            return false;
        }
        self.bytes += row.length as u64;
        self.by_frame.insert(row.number, self.packets.len());
        self.packets.push(row);
        self.order = None;
        true
    }

    /// Positions of the view: filtered, sorted.
    fn view(&mut self, sort: PacketSort, dir: SortDir) -> &[u32] {
        let filter = self.filter.as_ref().map(|(f, _)| f.clone());
        let key = (sort, dir, filter);
        let fresh = self.order.as_ref().is_some_and(|(k, _)| *k == key);
        if !fresh {
            let mut positions: Vec<u32> = match &self.filter {
                Some((_, list)) => list.clone(),
                None => (0..self.packets.len() as u32).collect(),
            };
            let p = &self.packets;
            let cmp = |a: &u32, b: &u32| -> std::cmp::Ordering {
                let (x, y) = (&p[*a as usize], &p[*b as usize]);
                let o = match sort {
                    PacketSort::Number => x.number.cmp(&y.number),
                    PacketSort::Time => x.time_rel.total_cmp(&y.time_rel),
                    PacketSort::Source => x.source.cmp(&y.source),
                    PacketSort::Destination => x.destination.cmp(&y.destination),
                    PacketSort::Protocol => x.protocol.cmp(&y.protocol),
                    PacketSort::Length => x.length.cmp(&y.length),
                    PacketSort::Info => x.info.cmp(&y.info),
                    PacketSort::TcpFlags => x.tcp_flags.cmp(&y.tcp_flags),
                    PacketSort::SrcPort => x.src_port.cmp(&y.src_port),
                    PacketSort::DstPort => x.dst_port.cmp(&y.dst_port),
                };
                o.then(x.number.cmp(&y.number))
            };
            if sort != PacketSort::Number {
                positions.sort_by(cmp);
            }
            if dir == SortDir::Desc {
                positions.reverse();
            }
            self.order = Some((key, positions));
        }
        self.order
            .as_ref()
            .map(|(_, v)| v.as_slice())
            .unwrap_or(&[])
    }
}

/// The page of a view; pure, for tests and the service.
pub fn page_of(rows: &[PacketRow], view: &[u32], offset: u32, limit: u32) -> Vec<PacketRow> {
    view.iter()
        .skip(offset as usize)
        .take(limit.min(MAX_PAGE) as usize)
        .filter_map(|p| rows.get(*p as usize).cloned())
        .collect()
}

/// Packets per protocol column (most first), for the dashboard (prompt 011).
pub fn protocol_counts(rows: &[PacketRow]) -> Vec<(String, u64)> {
    let mut m: HashMap<&str, u64> = HashMap::new();
    for r in rows {
        *m.entry(r.protocol.as_str()).or_default() += 1;
    }
    let mut v: Vec<(String, u64)> = m.into_iter().map(|(k, n)| (k.to_owned(), n)).collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    v.truncate(50);
    v
}

/// Totals of the traffic of a set of rows.
pub fn traffic_summary(rows: &[&PacketRow]) -> TrafficSummary {
    let packets = rows.len() as u64;
    let bytes: u64 = rows.iter().map(|r| r.length as u64).sum();
    let first = rows
        .iter()
        .map(|r| r.time_rel)
        .reduce(f64::min)
        .unwrap_or(0.0);
    let last = rows
        .iter()
        .map(|r| r.time_rel)
        .reduce(f64::max)
        .unwrap_or(0.0);
    let duration = (last - first).max(0.0);
    let mut protocols: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    let mut talkers: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    for r in rows {
        let e = protocols.entry(r.protocol.clone()).or_default();
        e.0 += 1;
        e.1 += r.length as u64;
        for addr in [&r.source, &r.destination] {
            if !addr.is_empty() {
                let e = talkers.entry(addr.clone()).or_default();
                e.0 += 1;
                e.1 += r.length as u64;
            }
        }
    }
    let top = |m: BTreeMap<String, (u64, u64)>| {
        let mut v: Vec<NameCount> = m
            .into_iter()
            .map(|(name, (packets, bytes))| NameCount {
                name,
                packets,
                bytes,
            })
            .collect();
        v.sort_by(|a, b| b.bytes.cmp(&a.bytes).then(a.name.cmp(&b.name)));
        v.truncate(10);
        v
    };
    TrafficSummary {
        packets,
        bytes,
        duration_secs: duration,
        packets_per_sec: if duration > 0.0 {
            packets as f64 / duration
        } else {
            0.0
        },
        bits_per_sec: if duration > 0.0 {
            bytes as f64 * 8.0 / duration
        } else {
            0.0
        },
        avg_packet_size: if packets > 0 {
            bytes as f64 / packets as f64
        } else {
            0.0
        },
        first_epoch: rows.iter().map(|r| r.time_epoch).reduce(f64::min),
        top_protocols: top(protocols),
        top_talkers: top(talkers),
    }
}

/// One TCP row of the analysis pass.
#[derive(Debug, Clone, PartialEq)]
pub struct TcpRow {
    pub stream: u32,
    pub frame: u32,
    pub time: f64,
    pub src: String,
    pub dst: String,
    pub len: u32,
    pub syn: bool,
    pub ack: bool,
    pub fin: bool,
    pub rst: bool,
    pub rtt_ms: Option<f64>,
    pub window: Option<u64>,
    pub seq: Option<u64>,
}

pub const TCP_FIELDS: [&str; 15] = [
    "tcp.stream",
    "frame.number",
    "frame.time_relative",
    "ip.src",
    "ipv6.src",
    "tcp.srcport",
    "ip.dst",
    "ipv6.dst",
    "tcp.dstport",
    "frame.len",
    "tcp.flags",
    "tcp.analysis.ack_rtt",
    "tcp.window_size",
    "tcp.seq_raw",
    "tcp.len",
];

/// A line of the TCP pass; `tcp.flags` is the flag byte (`0x0012`).
pub fn parse_tcp_row(line: &str) -> Option<TcpRow> {
    let f: Vec<&str> = line.split('\t').collect();
    if f.len() < TCP_FIELDS.len() {
        return None;
    }
    let flags = u32::from_str_radix(f[10].trim().trim_start_matches("0x"), 16).unwrap_or(0);
    let host = |ip4: &str, ip6: &str, port: &str| {
        let ip = if ip4.trim().is_empty() {
            ip6.trim()
        } else {
            ip4.trim()
        };
        if ip.contains(':') {
            format!("[{ip}]:{}", port.trim())
        } else {
            format!("{ip}:{}", port.trim())
        }
    };
    Some(TcpRow {
        stream: f[0].trim().parse().ok()?,
        frame: f[1].trim().parse().ok()?,
        time: f[2].trim().parse().unwrap_or(0.0),
        src: host(f[3], f[4], f[5]),
        dst: host(f[6], f[7], f[8]),
        len: f[14].trim().parse().unwrap_or(0),
        syn: flags & 0x02 != 0,
        ack: flags & 0x10 != 0,
        fin: flags & 0x01 != 0,
        rst: flags & 0x04 != 0,
        rtt_ms: f[11].trim().parse::<f64>().ok().map(|s| s * 1000.0),
        window: f[12].trim().parse().ok(),
        seq: f[13].trim().parse().ok(),
    })
}

/// Frames TShark's analysis flagged, by kind.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TcpFlags {
    pub retransmissions: HashSet<u32>,
    pub dup_acks: HashSet<u32>,
    pub lost: HashSet<u32>,
    pub zero_window: HashSet<u32>,
}

/// Per stream: handshake, teardown, problems, RTT and window figures.
pub fn tcp_conversations(rows: &[TcpRow], flags: &TcpFlags) -> Vec<TcpConversationStats> {
    let mut by_stream: BTreeMap<u32, Vec<&TcpRow>> = BTreeMap::new();
    for r in rows {
        by_stream.entry(r.stream).or_default().push(r);
    }
    by_stream
        .into_iter()
        .map(|(stream, rows)| {
            let first = rows[0];
            let client = &first.src;
            let syn = rows.iter().find(|r| r.syn && !r.ack);
            let syn_ack = rows.iter().find(|r| r.syn && r.ack);
            let handshake_ack = syn_ack.and_then(|sa| {
                rows.iter()
                    .find(|r| r.frame > sa.frame && r.ack && !r.syn && &r.src == client)
            });
            let handshake_ok = syn.is_some() && syn_ack.is_some() && handshake_ack.is_some();
            let handshake_ms = match (syn, handshake_ack) {
                (Some(s), Some(a)) => Some((a.time - s.time) * 1000.0),
                _ => None,
            };
            let teardown = if rows.iter().any(|r| r.rst) {
                "rst"
            } else if rows.iter().any(|r| r.fin) {
                "fin"
            } else {
                "open"
            };
            let rtts: Vec<f64> = rows.iter().filter_map(|r| r.rtt_ms).collect();
            let windows: Vec<u64> = rows.iter().filter_map(|r| r.window).collect();
            let count =
                |set: &HashSet<u32>| rows.iter().filter(|r| set.contains(&r.frame)).count() as u32;
            let start = rows.iter().map(|r| r.time).reduce(f64::min).unwrap_or(0.0);
            let end = rows.iter().map(|r| r.time).reduce(f64::max).unwrap_or(0.0);
            TcpConversationStats {
                stream_id: stream,
                src: first.src.clone(),
                dst: first.dst.clone(),
                packets: rows.len() as u32,
                bytes: rows.iter().map(|r| r.len as u64).sum(),
                duration_secs: end - start,
                handshake_ok,
                handshake_ms,
                teardown: teardown.into(),
                retransmissions: count(&flags.retransmissions),
                dup_acks: count(&flags.dup_acks),
                lost_segments: count(&flags.lost),
                avg_rtt_ms: (!rtts.is_empty())
                    .then(|| rtts.iter().sum::<f64>() / rtts.len() as f64),
                min_rtt_ms: rtts.iter().cloned().reduce(f64::min),
                max_rtt_ms: rtts.iter().cloned().reduce(f64::max),
                min_window: windows.iter().min().copied(),
                max_window: windows.iter().max().copied(),
                zero_window_count: count(&flags.zero_window),
                first_frame: rows.iter().map(|r| r.frame).min().unwrap_or(0),
            }
        })
        .collect()
}

/// The points of one stream for its graphs.
pub fn tcp_graph(rows: &[TcpRow], flags: &TcpFlags, stream: u32) -> TcpStreamGraphData {
    let rows: Vec<&TcpRow> = rows.iter().filter(|r| r.stream == stream).collect();
    let client = rows.first().map(|r| r.src.clone()).unwrap_or_default();
    TcpStreamGraphData {
        stream_id: stream,
        points: rows
            .into_iter()
            .map(|r| TcpGraphPoint {
                frame: r.frame,
                time: r.time,
                from_client: r.src == client,
                seq: r.seq,
                len: r.len,
                rtt_ms: r.rtt_ms,
                window: r.window,
                retransmission: flags.retransmissions.contains(&r.frame),
                dup_ack: flags.dup_acks.contains(&r.frame),
                lost_segment: flags.lost.contains(&r.frame),
            })
            .collect(),
    }
}

struct Live {
    process_id: u64,
    started: Instant,
}

struct Inner {
    storage: Arc<Storage>,
    processes: ProcessManager,
    tools: Option<ToolService>,
    events: EventLog,
    notifier: Arc<dyn Notifier>,
    data_dir: PathBuf,
    sessions: Mutex<HashMap<i64, Arc<Mutex<Session>>>>,
    live: Mutex<HashMap<i64, Live>>,
    interfaces: Mutex<Vec<CaptureInterface>>,
    fields: Mutex<Option<Arc<Vec<FilterFieldSuggestion>>>>,
    program: Mutex<Option<TsharkProgram>>,
    tick: std::sync::atomic::AtomicU64,
}

/// A resolved TShark.
#[derive(Debug, Clone)]
pub struct TsharkProgram {
    pub path: PathBuf,
    pub version: Option<String>,
}

impl TsharkProgram {
    /// `dftest` next to TShark, if there.
    fn dftest(&self) -> Option<PathBuf> {
        let dir = self.path.parent()?;
        let name = if cfg!(windows) {
            "dftest.exe"
        } else {
            "dftest"
        };
        let p = dir.join(name);
        p.is_file().then_some(p)
    }
}

/// What a finished TShark run printed.
#[derive(Debug, Default)]
pub struct RunOutput {
    pub stdout: Vec<String>,
    pub stderr: String,
    pub ok: bool,
    pub truncated: bool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

#[derive(Clone)]
pub struct CaptureService {
    inner: Arc<Inner>,
}

impl CaptureService {
    pub fn new(
        storage: Arc<Storage>,
        processes: ProcessManager,
        tools: Option<ToolService>,
        events: EventLog,
        notifier: Arc<dyn Notifier>,
        data_dir: PathBuf,
    ) -> AppResult<Self> {
        storage.fail_open_captures("Die App wurde während des Mitschnitts beendet")?;
        Ok(Self {
            inner: Arc::new(Inner {
                storage,
                processes,
                tools,
                events,
                notifier,
                data_dir,
                sessions: Mutex::new(HashMap::new()),
                live: Mutex::new(HashMap::new()),
                interfaces: Mutex::new(Vec::new()),
                fields: Mutex::new(None),
                program: Mutex::new(None),
                tick: std::sync::atomic::AtomicU64::new(1),
            }),
        })
    }

    /// Uses this TShark (tests); the app finds it through tool detection.
    pub fn set_program(&self, program: Option<TsharkProgram>) {
        *lock(&self.inner.program) = program;
    }

    pub async fn program(&self) -> AppResult<TsharkProgram> {
        if let Some(p) = lock(&self.inner.program).clone() {
            return Ok(p);
        }
        let tools =
            self.inner.tools.as_ref().ok_or_else(|| {
                AppError::new(ErrorCode::NotFound, "TShark ist nicht eingerichtet")
            })?;
        let status = tools.detect(ToolId::Tshark).await?;
        match (status.available, status.executable_path) {
            (true, Some(path)) => Ok(TsharkProgram {
                path: PathBuf::from(path),
                version: status.version,
            }),
            _ => Err(AppError::new(
                ErrorCode::NotFound,
                "TShark ist nicht installiert oder nicht gefunden (Tools & Integrations)",
            )),
        }
    }

    fn spec(&self, program: &TsharkProgram, label: &str, args: Vec<String>) -> ProcessSpec {
        ProcessSpec {
            tool: ToolId::Tshark.as_str().to_owned(),
            label: label.to_owned(),
            program: program.path.clone(),
            args,
            env: vec![("LC_ALL".into(), "C".into())],
            observe_only: true,
            no_restart: false,
        }
    }

    /// Runs TShark to its end; stdout is collected up to `max_lines`, then it is stopped.
    pub async fn run(
        &self,
        program: &Path,
        label: &str,
        args: Vec<String>,
        max_lines: usize,
        limit: Duration,
    ) -> AppResult<RunOutput> {
        let spec = ProcessSpec {
            tool: ToolId::Tshark.as_str().to_owned(),
            label: label.to_owned(),
            program: program.to_path_buf(),
            args,
            env: vec![("LC_ALL".into(), "C".into())],
            observe_only: true,
            no_restart: false,
        };
        let (tx, mut rx) = mpsc::unbounded_channel();
        let info = self.inner.processes.spawn_observed(spec, Some(tx))?;
        let mut out = RunOutput::default();
        let collect = async {
            while let Some(line) = rx.recv().await {
                match line.stream {
                    OutputStream::Stdout => {
                        if out.stdout.len() < max_lines {
                            out.stdout.push(line.text);
                        } else if !out.truncated {
                            out.truncated = true;
                            let _ = self.inner.processes.stop(info.id);
                        }
                    }
                    OutputStream::Stderr => {
                        if out.stderr.len() < 64 * 1024 {
                            out.stderr.push_str(&line.text);
                            out.stderr.push('\n');
                        }
                    }
                }
            }
        };
        if tokio::time::timeout(limit, collect).await.is_err() {
            self.inner.processes.stop(info.id)?;
            self.inner.processes.wait(info.id).await?;
            return Err(AppError::new(
                ErrorCode::ProcessFailed,
                format!(
                    "TShark hat nicht innerhalb von {} s geantwortet",
                    limit.as_secs()
                ),
            ));
        }
        let ended = self.inner.processes.wait(info.id).await?;
        out.ok = ended.state == ProcessState::Exited && ended.exit_code == Some(0);
        Ok(out)
    }

    async fn columns(&self, program: &TsharkProgram) -> PacketColumns {
        match self.fields_catalog(program).await {
            Ok(fields) => {
                let names: HashSet<String> = fields.iter().map(|f| f.name.clone()).collect();
                PacketColumns::from_catalog(&names)
            }
            Err(_) => PacketColumns::default(),
        }
    }

    async fn fields_catalog(
        &self,
        program: &TsharkProgram,
    ) -> AppResult<Arc<Vec<FilterFieldSuggestion>>> {
        if let Some(f) = lock(&self.inner.fields).clone() {
            return Ok(f);
        }
        let out = self
            .run(
                &program.path,
                "TShark: Feldkatalog",
                vec!["-G".into(), "fields".into()],
                2_000_000,
                Duration::from_secs(60),
            )
            .await?;
        let mut list = tshark_parse::parse_fields_catalog(&out.stdout.join("\n"));
        list.sort_by(|a, b| a.name.cmp(&b.name));
        let list = Arc::new(list);
        if !list.is_empty() {
            *lock(&self.inner.fields) = Some(list.clone());
        }
        Ok(list)
    }

    // ---- interfaces and live capture ----

    pub async fn interfaces(&self) -> AppResult<CaptureInterfacesResult> {
        let program = self.program().await?;
        let out = self
            .run(
                &program.path,
                "TShark: Interfaces",
                vec!["-D".into()],
                1000,
                Duration::from_secs(20),
            )
            .await?;
        let interfaces = tshark_parse::parse_interfaces(&out.stdout.join("\n"));
        *lock(&self.inner.interfaces) = interfaces.clone();
        let error = (interfaces.is_empty() || !out.ok)
            .then(|| {
                out.stderr
                    .lines()
                    .find(|l| !l.trim().is_empty())
                    .map(str::to_owned)
            })
            .flatten();
        Ok(CaptureInterfacesResult {
            permission: check_permission(&interfaces),
            interfaces,
            tshark_version: program.version,
            error,
        })
    }

    fn summary(&self, id: i64) -> AppResult<CaptureSummary> {
        let mut s = self.inner.storage.capture(id)?;
        if let Some(live) = lock(&self.inner.live).get(&id) {
            s.running = true;
            s.process_id = Some(live.process_id);
            if let Some(session) = lock(&self.inner.sessions).get(&id) {
                let session = lock(session);
                s.packet_count = session.packets.len() as u64;
                s.byte_count = session.bytes;
            }
            s.file_size_bytes = std::fs::metadata(&s.file_path)
                .map(|m| m.len())
                .unwrap_or(0);
        }
        Ok(s)
    }

    fn announce(&self, id: i64) {
        if let Ok(s) = self.summary(id) {
            if let Ok(v) = serde_json::to_value(&s) {
                self.inner.notifier.module_event(EVENT_STATE, v);
            }
        }
    }

    fn record(&self, event: NewEvent) {
        if let Err(e) = self.inner.events.record(event) {
            log::warn!("capture event not stored: {e}");
        }
    }

    fn session(&self, id: i64, file: &Path, live: bool) -> Arc<Mutex<Session>> {
        let mut sessions = lock(&self.inner.sessions);
        let used = self
            .inner
            .tick
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if let Some(s) = sessions.get(&id) {
            lock(s).used = used;
            return s.clone();
        }
        if sessions.len() >= MAX_SESSIONS {
            let live_ids: HashSet<i64> = lock(&self.inner.live).keys().copied().collect();
            let oldest = sessions
                .iter()
                .filter(|(k, _)| !live_ids.contains(k))
                .min_by_key(|(_, s)| lock(s).used)
                .map(|(k, _)| *k);
            if let Some(k) = oldest {
                sessions.remove(&k);
            }
        }
        let session = Arc::new(Mutex::new(Session {
            file: file.to_path_buf(),
            live,
            used,
            ..Default::default()
        }));
        sessions.insert(id, session.clone());
        session
    }

    pub async fn start(&self, request: CaptureRequest) -> AppResult<CaptureSummary> {
        let program = self.program().await?;
        if lock(&self.inner.interfaces).is_empty() {
            self.interfaces().await?;
        }
        let columns = self.columns(&program).await;
        let dir = self.inner.data_dir.join("captures");
        std::fs::create_dir_all(&dir).map_err(|e| AppError::from_io(&e, &dir))?;
        let stamp = now_ms();
        let file = dir.join(format!("capture-{stamp}.pcapng"));
        let known = lock(&self.inner.interfaces).clone();
        let args = capture_args(&request, &known, &file, &columns)?;
        let name = request
            .name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .map(|n| n.chars().take(120).collect::<String>())
            .unwrap_or_else(|| format!("Mitschnitt {}", request.interface));
        let filter = request
            .capture_filter
            .as_deref()
            .map(str::trim)
            .filter(|f| !f.is_empty());
        let id = self.inner.storage.insert_capture(
            &name,
            &file.display().to_string(),
            Some(&request.interface),
            filter,
            true,
            true,
            0,
        )?;
        let session = self.session(id, &file, true);
        let (tx, rx) = mpsc::unbounded_channel();
        let spec = self.spec(&program, &format!("Capture: {name}"), args);
        let info = match self.inner.processes.spawn_observed(spec, Some(tx)) {
            Ok(i) => i,
            Err(e) => {
                self.inner.storage.finish_capture(
                    id,
                    &CaptureEnd {
                        error: Some(e.message.clone()),
                        ..Default::default()
                    },
                )?;
                return Err(e);
            }
        };
        lock(&self.inner.live).insert(
            id,
            Live {
                process_id: info.id,
                started: Instant::now(),
            },
        );
        self.record(NewEvent {
            kind: "capture_started",
            severity: Severity::Info,
            title: format!("Mitschnitt gestartet: {name}"),
            detail: filter.map(|f| format!("Filter: {f}")),
            source: "tshark".into(),
        });
        let me = self.clone();
        tokio::spawn(async move { me.follow_live(id, info.id, session, columns, rx).await });
        self.announce(id);
        self.summary(id)
    }

    async fn follow_live(
        &self,
        id: i64,
        process_id: u64,
        session: Arc<Mutex<Session>>,
        columns: PacketColumns,
        mut rx: mpsc::UnboundedReceiver<crate::models::OutputLine>,
    ) {
        let mut stderr = String::new();
        let mut last = Instant::now();
        let mut last_count = 0u64;
        let mut last_bytes = 0u64;
        let mut dirty = false;
        loop {
            let line = tokio::select! {
                line = rx.recv() => line,
                _ = tokio::time::sleep(STATS_EVERY), if dirty => {
                    self.emit_live(id, &session, &mut last, &mut last_count, &mut last_bytes);
                    dirty = false;
                    continue;
                }
            };
            let Some(line) = line else { break };
            match line.stream {
                OutputStream::Stdout => {
                    if let Some(row) = tshark_parse::parse_packet_line(&line.text, &columns) {
                        lock(&session).push(row);
                        dirty = true;
                    }
                }
                OutputStream::Stderr => {
                    if stderr.len() < 16 * 1024 {
                        stderr.push_str(&line.text);
                        stderr.push('\n');
                    }
                }
            }
            if dirty && last.elapsed() >= STATS_EVERY {
                self.emit_live(id, &session, &mut last, &mut last_count, &mut last_bytes);
                dirty = false;
            }
        }
        let info = self.inner.processes.wait(process_id).await.ok();
        let (packets, bytes) = {
            let mut s = lock(&session);
            s.live = false;
            (s.packets.len() as u64, s.bytes)
        };
        let file = lock(&session).file.clone();
        let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
        let stopped = info
            .as_ref()
            .is_some_and(|i| i.state == ProcessState::Stopped);
        let ok = stopped
            || info
                .as_ref()
                .is_some_and(|i| i.state == ProcessState::Exited && i.exit_code == Some(0));
        let error = (!ok).then(|| {
            tshark_parse::clean_text(
                &capture_error_hint(&stderr).unwrap_or_else(|| {
                    stderr
                        .lines()
                        .rev()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or("TShark ist fehlgeschlagen")
                        .to_owned()
                }),
                500,
            )
        });
        let end = CaptureEnd {
            packet_count: packets,
            byte_count: bytes,
            file_size_bytes: size,
            error: error.clone(),
            dropped: tshark_parse::parse_dropped(&stderr),
        };
        if let Err(e) = self.inner.storage.finish_capture(id, &end) {
            log::warn!("capture {id} not stored: {e}");
        }
        let counts = protocol_counts(&lock(&session).packets);
        if let Err(e) = self.inner.storage.set_capture_protocols(id, &counts) {
            log::warn!("capture {id}: protocols not stored: {e}");
        }
        self.emit_live(id, &session, &mut Instant::now(), &mut 0, &mut 0);
        let name = self
            .inner
            .storage
            .capture(id)
            .map(|c| c.name)
            .unwrap_or_default();
        match error {
            None => self.record(NewEvent {
                kind: "capture_stopped",
                severity: Severity::Success,
                title: format!("Mitschnitt beendet: {packets} Pakete"),
                detail: Some(name),
                source: "tshark".into(),
            }),
            Some(e) => self.record(NewEvent {
                kind: "capture_failed",
                severity: Severity::Error,
                title: format!("Mitschnitt fehlgeschlagen: {name}"),
                detail: Some(e),
                source: "tshark".into(),
            }),
        }
        // only now the capture counts as ended: everything above is stored
        lock(&self.inner.live).remove(&id);
        self.announce(id);
    }

    fn emit_live(
        &self,
        id: i64,
        session: &Arc<Mutex<Session>>,
        last: &mut Instant,
        last_count: &mut u64,
        last_bytes: &mut u64,
    ) {
        let (count, bytes, file) = {
            let s = lock(session);
            (s.packets.len() as u64, s.bytes, s.file.clone())
        };
        let secs = last.elapsed().as_secs_f64().max(0.001);
        let duration = lock(&self.inner.live)
            .get(&id)
            .map(|l| l.started.elapsed().as_secs_f64())
            .unwrap_or(0.0);
        let stats = CaptureStats {
            capture_id: id,
            packet_count: count,
            packets_per_sec: count.saturating_sub(*last_count) as f64 / secs,
            bytes_per_sec: bytes.saturating_sub(*last_bytes) as f64 / secs,
            dropped_packets: None,
            duration_secs: duration,
            file_size_bytes: std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0),
        };
        *last = Instant::now();
        *last_count = count;
        *last_bytes = bytes;
        if let Ok(v) = serde_json::to_value(&stats) {
            self.inner.notifier.module_event(EVENT_STATS, v);
        }
        if let Ok(v) = serde_json::to_value(PacketsAdded {
            capture_id: id,
            total_all: count as u32,
        }) {
            self.inner.notifier.module_event(EVENT_PACKETS, v);
        }
    }

    /// Stops a live capture cleanly (SIGINT, then a kill after 3 s).
    pub async fn stop(&self, id: i64) -> AppResult<()> {
        let pid = lock(&self.inner.live).get(&id).map(|l| l.process_id);
        if let Some(pid) = pid {
            self.inner
                .processes
                .stop_gracefully(pid, STOP_GRACE)
                .await?;
        }
        Ok(())
    }

    /// Waits until a live capture is stored (tests).
    pub async fn wait_live(&self, id: i64) {
        while lock(&self.inner.live).contains_key(&id) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    // ---- files ----

    /// Registers a PCAP/PCAPNG file for analysis (it stays where it is).
    pub fn open_file(&self, path: &Path) -> AppResult<CaptureSummary> {
        let meta = std::fs::metadata(path).map_err(|e| AppError::from_io(&e, path))?;
        if !meta.is_file() {
            return Err(invalid("keine Datei").with_path(path));
        }
        if meta.len() > MAX_OPEN_FILE_BYTES {
            return Err(invalid("die Datei ist größer als 4 GB").with_path(path));
        }
        let mut head = [0u8; 4];
        use std::io::Read;
        std::fs::File::open(path)
            .and_then(|mut f| f.read_exact(&mut head))
            .map_err(|e| AppError::from_io(&e, path))?;
        if !tshark_parse::is_capture_file(&head) {
            return Err(invalid("keine PCAP- oder PCAPNG-Datei").with_path(path));
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Datei".into());
        let id = self.inner.storage.insert_capture(
            &name,
            &path.display().to_string(),
            None,
            None,
            false,
            false,
            meta.len(),
        )?;
        self.inner.storage.set_capture_counts(id, 0, 0)?;
        self.summary(id)
    }

    pub fn list(&self) -> AppResult<Vec<CaptureSummary>> {
        let list = self.inner.storage.list_captures(500)?;
        Ok(list
            .into_iter()
            .map(|c| self.summary(c.id).unwrap_or(c))
            .collect())
    }

    /// Deletes a capture; its file only when the app wrote it and `delete_file` says so.
    pub async fn delete(&self, id: i64, delete_file: bool) -> AppResult<()> {
        if lock(&self.inner.live).contains_key(&id) {
            self.stop(id).await?;
            self.wait_live(id).await;
        }
        lock(&self.inner.sessions).remove(&id);
        let capture = self.inner.storage.delete_capture(id)?;
        if delete_file && capture.owned_file {
            let path = PathBuf::from(&capture.file_path);
            let dir = self.inner.data_dir.join("captures");
            // only a file in the app's capture folder
            if path.parent() == Some(dir.as_path()) {
                if let Err(e) = std::fs::remove_file(&path) {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        return Err(AppError::from_io(&e, &path));
                    }
                }
            }
        }
        Ok(())
    }

    /// Reads the packets of a file into its session (in the background).
    async fn ensure_indexed(&self, id: i64) -> AppResult<Arc<Mutex<Session>>> {
        let capture = self.inner.storage.capture(id)?;
        let live = lock(&self.inner.live).contains_key(&id);
        let exists = lock(&self.inner.sessions).contains_key(&id);
        let session = self.session(id, Path::new(&capture.file_path), live);
        if exists || live {
            return Ok(session);
        }
        lock(&session).indexing = true;
        let program = self.program().await?;
        let columns = self.columns(&program).await;
        let mut args = vec!["-r".to_owned(), capture.file_path.clone(), "-n".into()];
        args.extend(fields_args(&columns));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let spec = self.spec(&program, &format!("TShark: {} lesen", capture.name), args);
        let info = match self.inner.processes.spawn_observed(spec, Some(tx)) {
            Ok(i) => i,
            Err(e) => {
                lock(&session).indexing = false;
                lock(&self.inner.sessions).remove(&id);
                return Err(e);
            }
        };
        let me = self.clone();
        let s = session.clone();
        tokio::spawn(async move {
            let mut last = Instant::now();
            while let Some(line) = rx.recv().await {
                if line.stream != OutputStream::Stdout {
                    continue;
                }
                if let Some(row) = tshark_parse::parse_packet_line(&line.text, &columns) {
                    if !lock(&s).push(row) {
                        let _ = me.inner.processes.stop(info.id);
                    }
                }
                if last.elapsed() >= STATS_EVERY {
                    last = Instant::now();
                    let total = lock(&s).packets.len() as u32;
                    if let Ok(v) = serde_json::to_value(PacketsAdded {
                        capture_id: id,
                        total_all: total,
                    }) {
                        me.inner.notifier.module_event(EVENT_PACKETS, v);
                    }
                }
            }
            let _ = me.inner.processes.wait(info.id).await;
            let (total, bytes, counts) = {
                let mut g = lock(&s);
                g.indexing = false;
                (g.packets.len(), g.bytes, protocol_counts(&g.packets))
            };
            let _ = me.inner.storage.set_capture_counts(id, total as u64, bytes);
            let _ = me.inner.storage.set_capture_protocols(id, &counts);
            if let Ok(v) = serde_json::to_value(PacketsAdded {
                capture_id: id,
                total_all: total as u32,
            }) {
                me.inner.notifier.module_event(EVENT_PACKETS, v);
            }
            me.announce(id);
        });
        Ok(session)
    }

    /// Waits until a file is indexed (tests).
    pub async fn wait_indexed(&self, id: i64) {
        loop {
            let busy = lock(&self.inner.sessions)
                .get(&id)
                .map(|s| lock(s).indexing)
                .unwrap_or(false);
            if !busy {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    pub async fn packets(
        &self,
        id: i64,
        offset: u32,
        limit: u32,
        sort: PacketSort,
        dir: SortDir,
    ) -> AppResult<PacketPage> {
        let session = self.ensure_indexed(id).await?;
        let notes = self.inner.storage.annotations(id)?;
        let mut s = lock(&session);
        let total_all = s.packets.len() as u32;
        let indexing = s.indexing || s.live;
        let capped = s.capped;
        let filter = s.filter.as_ref().map(|(f, _)| f.clone());
        let view: Vec<u32> = s.view(sort, dir).to_vec();
        let mut rows = page_of(&s.packets, &view, offset, limit);
        for r in &mut rows {
            if let Some((marked, comment)) = notes.get(&r.number) {
                r.marked = *marked;
                r.comment = comment.clone();
            }
        }
        Ok(PacketPage {
            capture_id: id,
            offset,
            total: view.len() as u32,
            total_all,
            rows,
            display_filter: filter,
            indexing,
            capped,
        })
    }

    pub fn annotate(
        &self,
        id: i64,
        frame: u32,
        marked: bool,
        comment: Option<&str>,
    ) -> AppResult<()> {
        self.inner.storage.annotate(id, frame, marked, comment)?;
        if let Some(s) = lock(&self.inner.sessions).get(&id) {
            let mut s = lock(s);
            for d in s.details.iter_mut().filter(|d| d.frame_number == frame) {
                d.marked = marked;
                d.comment = comment.map(str::to_owned);
            }
        }
        Ok(())
    }

    /// Rows of a scope, in the order of the view.
    async fn scope_rows(
        &self,
        id: i64,
        scope: ExportScope,
        frames: &[u32],
    ) -> AppResult<Vec<PacketRow>> {
        let session = self.ensure_indexed(id).await?;
        let mut s = lock(&session);
        Ok(match scope {
            ExportScope::Selected => {
                let wanted: HashSet<u32> = frames.iter().copied().collect();
                s.packets
                    .iter()
                    .filter(|r| wanted.contains(&r.number))
                    .cloned()
                    .collect()
            }
            ExportScope::Filtered => {
                let view = s.view(PacketSort::Number, SortDir::Asc).to_vec();
                view.iter()
                    .filter_map(|p| s.packets.get(*p as usize).cloned())
                    .collect()
            }
            ExportScope::All => s.packets.clone(),
        })
    }

    /// Writes the chosen packets to `target` as PCAPNG (TShark) or CSV/JSON (from the index).
    pub async fn export(
        &self,
        id: i64,
        format: CaptureExportFormat,
        scope: ExportScope,
        frames: &[u32],
        target: &Path,
    ) -> AppResult<u64> {
        let capture = self.inner.storage.capture(id)?;
        if frames.len() > 100_000 {
            return Err(invalid("höchstens 100 000 ausgewählte Pakete"));
        }
        match format {
            CaptureExportFormat::Pcapng => {
                let program = self.program().await?;
                let mut args = vec![
                    "-r".to_owned(),
                    capture.file_path.clone(),
                    "-F".into(),
                    "pcapng".into(),
                ];
                let filter = match scope {
                    ExportScope::All => None,
                    ExportScope::Selected => {
                        if frames.is_empty() {
                            return Err(invalid("keine Pakete gewählt"));
                        }
                        let list: Vec<String> = frames.iter().map(u32::to_string).collect();
                        Some(format!("frame.number in {{{}}}", list.join(" ")))
                    }
                    ExportScope::Filtered => {
                        lock(&self.session(id, Path::new(&capture.file_path), false))
                            .filter
                            .as_ref()
                            .map(|(f, _)| f.clone())
                    }
                };
                if let Some(f) = filter {
                    args.push("-Y".into());
                    args.push(f);
                }
                args.push("-w".into());
                args.push(target.display().to_string());
                let out = self
                    .run(&program.path, "TShark: Export", args, 10, ANALYSIS_LIMIT)
                    .await?;
                if !out.ok {
                    return Err(AppError::new(
                        ErrorCode::ProcessFailed,
                        out.stderr.trim().to_owned(),
                    ));
                }
                Ok(std::fs::metadata(target).map(|m| m.len()).unwrap_or(0))
            }
            CaptureExportFormat::Csv | CaptureExportFormat::Json => {
                let rows = self.scope_rows(id, scope, frames).await?;
                let text = if format == CaptureExportFormat::Csv {
                    export_csv(&rows)
                } else {
                    serde_json::to_string_pretty(&rows).unwrap_or_default()
                };
                let len = text.len() as u64;
                let path = target.to_path_buf();
                tokio::task::spawn_blocking(move || std::fs::write(&path, text))
                    .await
                    .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))?
                    .map_err(|e| AppError::from_io(&e, target))?;
                Ok(len)
            }
        }
    }

    pub fn file_of(&self, id: i64) -> AppResult<PathBuf> {
        Ok(PathBuf::from(self.inner.storage.capture(id)?.file_path))
    }

    // ---- prompt 006: details and filters ----

    pub async fn packet_detail(&self, id: i64, frame: u32) -> AppResult<PacketDetail> {
        let capture = self.inner.storage.capture(id)?;
        let session = self.session(id, Path::new(&capture.file_path), false);
        if let Some(hit) = lock(&session)
            .details
            .iter()
            .find(|d| d.frame_number == frame)
            .cloned()
        {
            return Ok(hit);
        }
        let program = self.program().await?;
        let select = vec![
            "-r".to_owned(),
            capture.file_path.clone(),
            "-Y".into(),
            format!("frame.number == {frame}"),
        ];
        let mut pdml_args = select.clone();
        pdml_args.extend(["-T".into(), "pdml".into()]);
        let mut hex_args = select;
        hex_args.push("-x".into());
        let pdml_label = format!("TShark: Paket {frame}");
        let hex_label = format!("TShark: Bytes {frame}");
        let (pdml, hex) = tokio::join!(
            self.run(
                &program.path,
                &pdml_label,
                pdml_args,
                200_000,
                Duration::from_secs(120)
            ),
            self.run(
                &program.path,
                &hex_label,
                hex_args,
                200_000,
                Duration::from_secs(120)
            ),
        );
        let (pdml, hex) = (pdml?, hex?);
        let layers = tshark_parse::parse_pdml(&pdml.stdout.join("\n"));
        if layers.is_empty() {
            return Err(AppError::new(
                ErrorCode::NotFound,
                format!(
                    "Paket {frame} nicht gefunden{}",
                    if pdml.stderr.trim().is_empty() {
                        String::new()
                    } else {
                        format!(": {}", pdml.stderr.trim())
                    }
                ),
            ));
        }
        let (bytes, truncated) =
            tshark_parse::parse_hex_dump(&hex.stdout.join("\n"), MAX_FRAME_BYTES);
        let note = self.inner.storage.annotations(id)?.remove(&frame);
        let detail = PacketDetail {
            capture_id: id,
            frame_number: frame,
            layers,
            bytes,
            truncated,
            marked: note.as_ref().is_some_and(|n| n.0),
            comment: note.and_then(|n| n.1),
        };
        let mut s = lock(&session);
        s.details.push_back(detail.clone());
        while s.details.len() > DETAIL_CACHE {
            s.details.pop_front();
        }
        Ok(detail)
    }

    pub async fn validate_filter(&self, expression: &str) -> AppResult<FilterValidation> {
        let expr = check_filter(expression, "Der Display-Filter")?;
        if expr.is_empty() {
            return Ok(FilterValidation {
                valid: true,
                error: None,
            });
        }
        let program = self.program().await?;
        let out = match program.dftest() {
            Some(dftest) => {
                self.run(
                    &dftest,
                    "dftest",
                    vec!["--".into(), expr],
                    2000,
                    Duration::from_secs(2),
                )
                .await
            }
            None => {
                let empty = self.empty_pcap()?;
                self.run(
                    &program.path,
                    "TShark: Filter prüfen",
                    vec!["-r".into(), empty.display().to_string(), "-Y".into(), expr],
                    10,
                    Duration::from_secs(2),
                )
                .await
            }
        }?;
        if out.ok {
            return Ok(FilterValidation {
                valid: true,
                error: None,
            });
        }
        let message = out
            .stderr
            .lines()
            .map(|l| {
                l.trim()
                    .trim_start_matches("tshark: ")
                    .trim_start_matches("dftest: ")
            })
            .find(|l| !l.is_empty())
            .unwrap_or("ungültiger Filter")
            .to_owned();
        Ok(FilterValidation {
            valid: false,
            error: Some(tshark_parse::clean_text(&message, 500)),
        })
    }

    /// A PCAP file without packets, to check a filter when `dftest` is missing.
    fn empty_pcap(&self) -> AppResult<PathBuf> {
        let path = self.inner.data_dir.join("captures").join("empty.pcap");
        if !path.exists() {
            std::fs::create_dir_all(path.parent().unwrap_or(Path::new(".")))
                .map_err(|e| AppError::from_io(&e, &path))?;
            let header: [u8; 24] = [
                0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 1, 0,
                0, 0,
            ];
            std::fs::write(&path, header).map_err(|e| AppError::from_io(&e, &path))?;
        }
        Ok(path)
    }

    pub async fn filter_fields(
        &self,
        prefix: &str,
        limit: u32,
    ) -> AppResult<Vec<FilterFieldSuggestion>> {
        let program = self.program().await?;
        let all = self.fields_catalog(&program).await?;
        let prefix = prefix.trim().to_ascii_lowercase();
        let limit = limit.clamp(1, 200) as usize;
        let start = all.partition_point(|f| f.name.as_str() < prefix.as_str());
        Ok(all[start..]
            .iter()
            .take_while(|f| f.name.starts_with(&prefix))
            .take(limit)
            .cloned()
            .collect())
    }

    /// Applies a display filter (empty = none) to a capture's table.
    pub async fn apply_filter(&self, id: i64, expression: &str) -> AppResult<FilterResult> {
        let expr = check_filter(expression, "Der Display-Filter")?;
        let session = self.ensure_indexed(id).await?;
        if expr.is_empty() {
            let mut s = lock(&session);
            s.filter = None;
            s.order = None;
            let n = s.packets.len() as u32;
            return Ok(FilterResult {
                matched: n,
                total: n,
            });
        }
        let program = self.program().await?;
        let file = lock(&session).file.clone();
        let out = self
            .run(
                &program.path,
                "TShark: Display-Filter",
                vec![
                    "-r".into(),
                    file.display().to_string(),
                    "-n".into(),
                    "-Y".into(),
                    expr.clone(),
                    "-T".into(),
                    "fields".into(),
                    "-e".into(),
                    "frame.number".into(),
                ],
                MAX_SESSION_PACKETS,
                ANALYSIS_LIMIT,
            )
            .await?;
        if !out.ok {
            return Err(invalid(tshark_parse::clean_text(out.stderr.trim(), 500)));
        }
        let frames: Vec<u32> = out
            .stdout
            .iter()
            .filter_map(|l| l.trim().parse().ok())
            .collect();
        let mut s = lock(&session);
        let mut positions: Vec<u32> = frames
            .iter()
            .filter_map(|f| s.by_frame.get(f).map(|p| *p as u32))
            .collect();
        positions.sort_unstable();
        let matched = positions.len() as u32;
        s.filter = Some((expr, positions));
        s.order = None;
        s.cache.clear();
        Ok(FilterResult {
            matched,
            total: s.packets.len() as u32,
        })
    }

    // ---- prompt 007: statistics ----

    async fn cached<T: serde::Serialize + serde::de::DeserializeOwned>(
        &self,
        id: i64,
        key: String,
        work: impl std::future::Future<Output = AppResult<T>>,
    ) -> AppResult<T> {
        let capture = self.inner.storage.capture(id)?;
        let live = lock(&self.inner.live).contains_key(&id);
        let session = self.session(id, Path::new(&capture.file_path), false);
        if !live {
            if let Some(v) = lock(&session).cache.get(&key).cloned() {
                if let Ok(t) = serde_json::from_value(v) {
                    return Ok(t);
                }
            }
        }
        let value = work.await?;
        if !live {
            if let Ok(v) = serde_json::to_value(&value) {
                lock(&session).cache.insert(key, v);
            }
        }
        Ok(value)
    }

    async fn tap(&self, id: i64, tap: String) -> AppResult<String> {
        let program = self.program().await?;
        let file = self.file_of(id)?;
        let out = self
            .run(
                &program.path,
                &format!(
                    "TShark: {}",
                    tap.split(',').take(2).collect::<Vec<_>>().join(",")
                ),
                vec![
                    "-q".into(),
                    "-n".into(),
                    "-r".into(),
                    file.display().to_string(),
                    "-z".into(),
                    tap,
                ],
                500_000,
                ANALYSIS_LIMIT,
            )
            .await?;
        if !out.ok {
            return Err(AppError::new(
                ErrorCode::ProcessFailed,
                tshark_parse::clean_text(out.stderr.trim(), 500),
            ));
        }
        Ok(out.stdout.join("\n"))
    }

    fn tap_filter(filter: &str) -> AppResult<String> {
        let f = check_filter(filter, "Der Display-Filter")?;
        Ok(if f.is_empty() {
            String::new()
        } else {
            format!(",{f}")
        })
    }

    pub async fn protocol_hierarchy(&self, id: i64, filter: &str) -> AppResult<Vec<HierarchyNode>> {
        let f = Self::tap_filter(filter)?;
        self.cached(id, format!("phs{f}"), async {
            Ok(tshark_parse::parse_phs(
                &self.tap(id, format!("io,phs{f}")).await?,
            ))
        })
        .await
    }

    pub async fn endpoints(
        &self,
        id: i64,
        layer: StatsLayer,
        filter: &str,
    ) -> AppResult<Vec<EndpointRow>> {
        let f = Self::tap_filter(filter)?;
        let with_port = matches!(layer, StatsLayer::Tcp | StatsLayer::Udp);
        self.cached(id, format!("ep,{}{f}", layer.tap()), async {
            Ok(tshark_parse::parse_endpoints(
                &self
                    .tap(id, format!("endpoints,{}{f}", layer.tap()))
                    .await?,
                with_port,
            ))
        })
        .await
    }

    pub async fn conversations(
        &self,
        id: i64,
        layer: StatsLayer,
        filter: &str,
    ) -> AppResult<Vec<ConversationRow>> {
        let f = Self::tap_filter(filter)?;
        self.cached(id, format!("conv,{}{f}", layer.tap()), async {
            Ok(tshark_parse::parse_conversations(
                &self.tap(id, format!("conv,{}{f}", layer.tap())).await?,
            ))
        })
        .await
    }

    pub async fn io_graph(
        &self,
        id: i64,
        interval_secs: f64,
        filter: &str,
    ) -> AppResult<Vec<IoPoint>> {
        if !(0.001..=3600.0).contains(&interval_secs) {
            return Err(invalid("Intervall zwischen 0,001 und 3600 s"));
        }
        let f = Self::tap_filter(filter)?;
        let interval = format!("{interval_secs}");
        self.cached(id, format!("io,{interval}{f}"), async {
            Ok(tshark_parse::parse_io_stat(
                &self.tap(id, format!("io,stat,{interval}{f}")).await?,
            ))
        })
        .await
    }

    pub async fn packet_lengths(&self, id: i64, filter: &str) -> AppResult<Vec<LengthBucket>> {
        let f = Self::tap_filter(filter)?;
        self.cached(id, format!("plen{f}"), async {
            Ok(tshark_parse::parse_plen(
                &self.tap(id, format!("plen,tree{f}")).await?,
            ))
        })
        .await
    }

    async fn fields_pass(
        &self,
        id: i64,
        filter: String,
        fields: &[&str],
        extra: &[&str],
        label: &str,
    ) -> AppResult<Vec<String>> {
        let program = self.program().await?;
        let file = self.file_of(id)?;
        let mut args = vec![
            "-r".to_owned(),
            file.display().to_string(),
            "-n".into(),
            "-Y".into(),
            filter,
            "-T".into(),
            "fields".into(),
            "-E".into(),
            "separator=/t".into(),
        ];
        for e in extra {
            args.push("-E".into());
            args.push((*e).into());
        }
        for f in fields {
            args.push("-e".into());
            args.push((*f).into());
        }
        let out = self
            .run(
                &program.path,
                label,
                args,
                MAX_SESSION_PACKETS,
                ANALYSIS_LIMIT,
            )
            .await?;
        if !out.ok {
            return Err(AppError::new(
                ErrorCode::ProcessFailed,
                tshark_parse::clean_text(out.stderr.trim(), 500),
            ));
        }
        Ok(out.stdout)
    }

    fn and_filter(base: &str, filter: &str) -> AppResult<String> {
        let f = check_filter(filter, "Der Display-Filter")?;
        Ok(if f.is_empty() {
            base.to_owned()
        } else {
            format!("({base}) && ({f})")
        })
    }

    pub async fn expert_info(&self, id: i64, filter: &str) -> AppResult<Vec<ExpertEntry>> {
        let program = self.program().await?;
        let columns = self.columns(&program).await;
        let protocol = columns.protocol.unwrap_or_else(|| "frame.protocols".into());
        let display = Self::and_filter("_ws.expert", filter)?;
        self.cached(id, format!("expert,{display}"), async {
            let lines = self
                .fields_pass(
                    id,
                    display.clone(),
                    &[
                        "frame.number",
                        "_ws.expert.severity",
                        "_ws.expert.group",
                        &protocol,
                        "_ws.expert.message",
                    ],
                    &["aggregator=|", "occurrence=a"],
                    "TShark: Expert Info",
                )
                .await?;
            Ok(tshark_parse::parse_expert(&lines.join("\n")))
        })
        .await
    }

    async fn tcp_data(&self, id: i64) -> AppResult<(Vec<TcpRow>, TcpFlags)> {
        let rows: Vec<String> = self
            .fields_pass(
                id,
                "tcp".into(),
                &TCP_FIELDS,
                &["occurrence=f"],
                "TShark: TCP-Analyse",
            )
            .await?;
        let rows: Vec<TcpRow> = rows.iter().filter_map(|l| parse_tcp_row(l)).collect();
        let mut flags = TcpFlags::default();
        for (filter, set) in [
            ("tcp.analysis.retransmission", &mut flags.retransmissions),
            ("tcp.analysis.duplicate_ack", &mut flags.dup_acks),
            ("tcp.analysis.lost_segment", &mut flags.lost),
            ("tcp.analysis.zero_window", &mut flags.zero_window),
        ] {
            let frames = self
                .fields_pass(
                    id,
                    filter.into(),
                    &["frame.number"],
                    &[],
                    &format!("TShark: {filter}"),
                )
                .await?;
            set.extend(frames.iter().filter_map(|l| l.trim().parse::<u32>().ok()));
        }
        Ok((rows, flags))
    }

    pub async fn tcp_streams(&self, id: i64) -> AppResult<Vec<TcpConversationStats>> {
        self.cached(id, "tcp-streams".into(), async {
            let (rows, flags) = self.tcp_data(id).await?;
            Ok(tcp_conversations(&rows, &flags))
        })
        .await
    }

    pub async fn tcp_graph(&self, id: i64, stream: u32) -> AppResult<TcpStreamGraphData> {
        self.cached(id, format!("tcp-graph,{stream}"), async {
            let (rows, flags) = self.tcp_data(id).await?;
            Ok(tcp_graph(&rows, &flags, stream))
        })
        .await
    }

    pub async fn follow_tcp(&self, id: i64, stream: u32) -> AppResult<TcpStreamContent> {
        self.cached(id, format!("follow,{stream}"), async {
            let text = self.tap(id, format!("follow,tcp,raw,{stream}")).await?;
            let (client, server, chunks, truncated) =
                tshark_parse::parse_follow_raw(&text, MAX_STREAM_BYTES);
            let client_bytes = chunks
                .iter()
                .filter(|c| c.from_client)
                .map(|c| c.length)
                .sum();
            let server_bytes = chunks
                .iter()
                .filter(|c| !c.from_client)
                .map(|c| c.length)
                .sum();
            Ok(TcpStreamContent {
                stream_id: stream,
                client,
                server,
                chunks,
                client_bytes,
                server_bytes,
                truncated,
            })
        })
        .await
    }

    /// Totals of the packets of the current view (display filter respected).
    pub async fn traffic(&self, id: i64) -> AppResult<TrafficSummary> {
        let session = self.ensure_indexed(id).await?;
        let mut s = lock(&session);
        let view = s.view(PacketSort::Number, SortDir::Asc).to_vec();
        let rows: Vec<&PacketRow> = view
            .iter()
            .filter_map(|p| s.packets.get(*p as usize))
            .collect();
        Ok(traffic_summary(&rows))
    }

    /// Stops every live capture cleanly (the app is closing).
    pub async fn shutdown(&self) {
        let ids: Vec<i64> = lock(&self.inner.live).keys().copied().collect();
        for id in ids {
            let _ = self.stop(id).await;
        }
    }
}

fn csv_field(value: &str) -> String {
    let mut text = value.to_owned();
    if text.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        text.insert(0, '\'');
    }
    if text.contains([',', '"', '\n', '\r', ';']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text
    }
}

/// The table rows as RFC 4180 CSV (foreign text never becomes a formula).
pub fn export_csv(rows: &[PacketRow]) -> String {
    let mut out = String::from("No.,Time,Source,Destination,Protocol,Length,Info,TCP Flags,Source Port,Destination Port,Marked,Comment\r\n");
    for r in rows {
        let cells = [
            r.number.to_string(),
            format!("{:.6}", r.time_rel),
            csv_field(&r.source),
            csv_field(&r.destination),
            csv_field(&r.protocol),
            r.length.to_string(),
            csv_field(&r.info),
            csv_field(&r.tcp_flags),
            r.src_port.map(|p| p.to_string()).unwrap_or_default(),
            r.dst_port.map(|p| p.to_string()).unwrap_or_default(),
            if r.marked { "1".into() } else { String::new() },
            csv_field(r.comment.as_deref().unwrap_or("")),
        ];
        out.push_str(&cells.join(","));
        out.push_str("\r\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::capture::InterfaceKind;

    fn row(n: u32, protocol: &str, len: u32, src: &str) -> PacketRow {
        PacketRow {
            number: n,
            time_rel: n as f64 * 0.1,
            time_epoch: 1000.0 + n as f64 * 0.1,
            source: src.into(),
            destination: "10.0.0.1".into(),
            protocol: protocol.into(),
            length: len,
            info: format!("info {n}"),
            tcp_flags: String::new(),
            src_port: Some((n % 1000) as u16),
            dst_port: Some(443),
            tcp_stream: None,
            marked: false,
            comment: None,
        }
    }

    fn iface(name: &str) -> CaptureInterface {
        CaptureInterface {
            index: 1,
            name: name.into(),
            description: None,
            kind: InterfaceKind::Ethernet,
        }
    }

    #[test]
    fn capture_arguments_take_only_known_interfaces_and_one_filter_argument() {
        let known = vec![iface("en0")];
        let request = CaptureRequest {
            interface: "en0".into(),
            capture_filter: Some("tcp port 443 and host 10.0.0.1".into()),
            name: None,
            max_packets: Some(1000),
            max_duration_secs: Some(60),
            max_file_mb: Some(10),
        };
        let args = capture_args(
            &request,
            &known,
            Path::new("/d/c.pcapng"),
            &PacketColumns::default(),
        )
        .unwrap();
        assert_eq!(
            &args[..7],
            ["-i", "en0", "-w", "/d/c.pcapng", "-P", "-l", "-n"]
        );
        assert!(args
            .windows(2)
            .any(|w| w == ["-f", "tcp port 443 and host 10.0.0.1"]));
        assert!(args.windows(2).any(|w| w == ["-a", "duration:60"]));
        assert!(args.windows(2).any(|w| w == ["-a", "filesize:10000"]));
        for bad in [
            CaptureRequest {
                interface: "eth9".into(),
                ..request.clone()
            },
            CaptureRequest {
                interface: "-w /etc/x".into(),
                ..request.clone()
            },
            CaptureRequest {
                capture_filter: Some("-i lo".into()),
                ..request.clone()
            },
            CaptureRequest {
                capture_filter: Some("tcp\nport 1".into()),
                ..request.clone()
            },
            CaptureRequest {
                max_packets: Some(0),
                ..request.clone()
            },
        ] {
            assert!(
                capture_args(&bad, &known, Path::new("/d/c"), &PacketColumns::default()).is_err(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn sorts_and_pages_fifty_thousand_rows() {
        let mut s = Session::default();
        for n in 1..=50_000u32 {
            s.push(row(
                n,
                if n % 3 == 0 { "DNS" } else { "TCP" },
                1500 - (n % 1400),
                "192.168.1.2",
            ));
        }
        let started = Instant::now();
        let view = s.view(PacketSort::Length, SortDir::Desc).to_vec();
        assert!(started.elapsed() < Duration::from_secs(2));
        let page = page_of(&s.packets, &view, 0, 3);
        assert!(page[0].length >= page[1].length && page[1].length >= page[2].length);
        let tail = page_of(&s.packets, &view, 49_999, 10);
        assert_eq!(tail.len(), 1);
        assert_eq!(
            page_of(&s.packets, &view, 0, 10_000).len(),
            MAX_PAGE as usize
        );
        // a filter narrows the view; the sort is rebuilt
        let dns: Vec<u32> = (0..s.packets.len() as u32)
            .filter(|p| s.packets[*p as usize].protocol == "DNS")
            .collect();
        s.filter = Some(("dns".into(), dns));
        let v = s.view(PacketSort::Number, SortDir::Asc).to_vec();
        assert_eq!(v.len(), 16_666);
        assert_eq!(s.packets[v[0] as usize].number, 3);
        let desc = s.view(PacketSort::Number, SortDir::Desc).to_vec();
        assert_eq!(s.packets[desc[0] as usize].number, 49_998);
    }

    /// Measurement for the design document: `cargo test --release -- --ignored measure_200k --nocapture`.
    #[test]
    #[ignore]
    fn measure_200k() {
        let mut s = Session::default();
        let started = Instant::now();
        for n in 1..=200_000u32 {
            s.push(row(
                n,
                if n % 3 == 0 { "DNS" } else { "TCP" },
                1500 - (n % 1400),
                &format!("10.0.{}.{}", n % 250, n % 200),
            ));
        }
        println!("push 200k: {:?}", started.elapsed());
        for sort in [
            PacketSort::Number,
            PacketSort::Length,
            PacketSort::Source,
            PacketSort::Info,
        ] {
            s.order = None;
            let t = Instant::now();
            let view = s.view(sort, SortDir::Desc).to_vec();
            let sorted = t.elapsed();
            let t = Instant::now();
            let page = page_of(&s.packets, &view, 150_000, 500);
            println!(
                "{sort:?}: sort {sorted:?}, page of 500 {:?} ({} rows)",
                t.elapsed(),
                page.len()
            );
        }
        let first = s.view(PacketSort::Number, SortDir::Asc).to_vec();
        let bytes = serde_json::to_vec(&page_of(&s.packets, &first, 0, 500)).unwrap();
        println!("JSON of one page: {} bytes", bytes.len());
    }

    /// Prompt 013: 250 000 packets: index, display filter (a frame list as TShark answers it),
    /// four sorts, 50 pages of scrolling. `cargo test --release -- --ignored measure_ --nocapture`.
    #[test]
    #[ignore]
    fn measure_250k_packets() {
        let mut s = Session::default();
        let t = Instant::now();
        for n in 1..=250_000u32 {
            s.push(row(
                n,
                if n % 3 == 0 { "DNS" } else { "TCP" },
                1500 - (n % 1400),
                &format!("10.0.{}.{}", n % 250, n % 200),
            ));
        }
        println!("index 250k rows: {:?}", t.elapsed());
        let heap: usize = s
            .packets
            .iter()
            .map(|r| {
                std::mem::size_of::<PacketRow>()
                    + r.source.capacity()
                    + r.destination.capacity()
                    + r.protocol.capacity()
                    + r.info.capacity()
            })
            .sum();
        println!("rows in memory: ~{} MiB", heap / 1024 / 1024);
        let t = Instant::now();
        let dns: Vec<u32> = s
            .packets
            .iter()
            .enumerate()
            .filter(|(_, r)| r.protocol == "DNS")
            .map(|(i, _)| i as u32)
            .collect();
        s.filter = Some(("dns".into(), dns));
        s.order = None;
        let view = s.view(PacketSort::Number, SortDir::Asc).to_vec();
        println!("filter view ({} rows): {:?}", view.len(), t.elapsed());
        s.filter = None;
        for sort in [
            PacketSort::Number,
            PacketSort::Length,
            PacketSort::Source,
            PacketSort::Info,
        ] {
            s.order = None;
            let t = Instant::now();
            let view = s.view(sort, SortDir::Desc).to_vec();
            println!("sort {sort:?}: {:?}", t.elapsed());
            let t = Instant::now();
            let mut rows = 0;
            for page in 0..50u32 {
                rows += page_of(&s.packets, &view, page * 2000, 2000).len();
            }
            println!("  50 pages of 2000 ({rows} rows): {:?}", t.elapsed());
        }
    }

    #[test]
    fn a_session_is_capped() {
        let mut s = Session::default();
        for n in 0..10 {
            assert!(s.push(row(n, "TCP", 60, "a")));
        }
        assert_eq!(s.bytes, 600);
        assert_eq!(s.by_frame[&5], 5);
    }

    #[test]
    fn sums_up_the_traffic() {
        let rows = [
            row(1, "TCP", 100, "a"),
            row(2, "TCP", 300, "b"),
            row(11, "DNS", 100, "a"),
        ];
        let refs: Vec<&PacketRow> = rows.iter().collect();
        let t = traffic_summary(&refs);
        assert_eq!((t.packets, t.bytes), (3, 500));
        assert!((t.duration_secs - 1.0).abs() < 1e-9);
        assert_eq!(t.top_protocols[0].name, "TCP");
        assert_eq!(t.top_talkers[0].name, "10.0.0.1");
        assert_eq!(traffic_summary(&[]).packets, 0);
    }

    #[test]
    fn analyses_tcp_streams() {
        let line = |stream: u32,
                    frame: u32,
                    t: f64,
                    src: &str,
                    dst: &str,
                    flags: &str,
                    rtt: &str,
                    win: &str| {
            let (sh, sp) = src.split_once(':').unwrap();
            let (dh, dp) = dst.split_once(':').unwrap();
            format!("{stream}\t{frame}\t{t}\t{sh}\t\t{sp}\t{dh}\t\t{dp}\t60\t{flags}\t{rtt}\t{win}\t{frame}00\t10")
        };
        let text = [
            line(
                0,
                1,
                0.0,
                "10.0.0.2:5000",
                "10.0.0.1:443",
                "0x0002",
                "",
                "64240",
            ),
            line(
                0,
                2,
                0.010,
                "10.0.0.1:443",
                "10.0.0.2:5000",
                "0x0012",
                "0.010",
                "65160",
            ),
            line(
                0,
                3,
                0.011,
                "10.0.0.2:5000",
                "10.0.0.1:443",
                "0x0010",
                "0.001",
                "502",
            ),
            line(
                0,
                4,
                0.5,
                "10.0.0.2:5000",
                "10.0.0.1:443",
                "0x0018",
                "",
                "0",
            ),
            line(
                0,
                5,
                0.6,
                "10.0.0.1:443",
                "10.0.0.2:5000",
                "0x0004",
                "",
                "0",
            ),
            line(
                1,
                6,
                1.0,
                "10.0.0.2:5001",
                "10.0.0.1:80",
                "0x0018",
                "",
                "100",
            ),
        ];
        let rows: Vec<TcpRow> = text.iter().filter_map(|l| parse_tcp_row(l)).collect();
        assert_eq!(rows.len(), 6);
        let flags = TcpFlags {
            retransmissions: [4].into(),
            dup_acks: [3].into(),
            lost: HashSet::new(),
            zero_window: [4, 5].into(),
        };
        let stats = tcp_conversations(&rows, &flags);
        assert_eq!(stats.len(), 2);
        let s = &stats[0];
        assert!(s.handshake_ok);
        assert!((s.handshake_ms.unwrap() - 11.0).abs() < 1e-6);
        assert_eq!(s.teardown, "rst");
        assert_eq!(
            (s.retransmissions, s.dup_acks, s.zero_window_count),
            (1, 1, 2)
        );
        assert_eq!((s.min_rtt_ms, s.max_rtt_ms), (Some(1.0), Some(10.0)));
        assert_eq!((s.min_window, s.max_window), (Some(0), Some(65160)));
        assert!(!stats[1].handshake_ok, "no SYN seen");
        assert_eq!(stats[1].teardown, "open");
        let graph = tcp_graph(&rows, &flags, 0);
        assert_eq!(graph.points.len(), 5);
        assert!(graph.points[0].from_client && !graph.points[1].from_client);
        assert!(graph.points[3].retransmission);
    }

    #[test]
    fn csv_never_makes_formulas() {
        let mut r = row(1, "HTTP", 60, "=cmd|' /C calc'!A0");
        r.info = "a,\"b\"".into();
        let csv = export_csv(&[r]);
        assert!(csv.contains(",'=cmd|' /C calc'!A0,"));
        assert!(csv.contains("\"a,\"\"b\"\"\""));
    }

    #[test]
    fn filters_are_single_arguments_without_control_characters() {
        assert_eq!(
            check_filter("  tcp.port == 443 ", "x").unwrap(),
            "tcp.port == 443"
        );
        assert!(check_filter("-r /etc/passwd", "x").is_err());
        assert!(check_filter("tcp\u{0}", "x").is_err());
        assert!(check_filter(&"a".repeat(MAX_FILTER_LEN + 1), "x").is_err());
        assert!(
            capture_error_hint("You don't have permission to capture on that device").is_some()
        );
        assert!(capture_error_hint("all fine").is_none());
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use crate::services::testing::Recorder;
        use std::os::unix::fs::PermissionsExt;

        const FIX: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/tshark/");

        /// A fake TShark: answers by its arguments.
        fn fake(dir: &Path) -> TsharkProgram {
            let script = format!(
                r#"#!/bin/sh
case "$*" in
  *"-D"*) cat '{f}interfaces-macos.txt' ;;
  *"-G fields"*) cat '{f}fields-catalog.txt' ;;
  *"-T pdml"*) cat '{f}packet-http.pdml' ;;
  *" -x"*) cat '{f}packet-http.hex' ;;
  *"frame.number == "*) cat '{f}packet-http.pdml' ;;
  *"-Y dns"*) printf '2\n4\n' ;;
  *"io,phs"*) cat '{f}phs.txt' ;;
  *"follow,tcp,raw"*) cat '{f}follow-raw.txt' ;;
  *"-i en0"*)
    echo "Capturing on 'Wi-Fi: en0'" >&2
    trap 'echo "2 packets captured" >&2; exit 0' INT
    cat '{f}packets-fields.tsv' | head -2
    while true; do sleep 0.05; done ;;
  *"-r"*) cat '{f}packets-fields.tsv' ;;
  *) echo "unknown: $*" >&2; exit 2 ;;
esac
"#,
                f = FIX
            );
            let path = dir.join("tshark");
            std::fs::write(&path, script).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            TsharkProgram {
                path,
                version: Some("4.4.2".into()),
            }
        }

        fn service(dir: &Path) -> (CaptureService, Arc<Recorder>, Arc<Storage>) {
            let recorder = Arc::new(Recorder::default());
            let storage = Arc::new(Storage::open_in_memory().unwrap());
            let processes = ProcessManager::new(recorder.clone());
            let events = EventLog::new(storage.clone(), recorder.clone());
            let s = CaptureService::new(
                storage.clone(),
                processes,
                None,
                events,
                recorder.clone(),
                dir.to_path_buf(),
            )
            .unwrap();
            s.set_program(Some(fake(dir)));
            (s, recorder, storage)
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn lists_interfaces_and_captures_live_until_stopped() {
            let dir = tempfile::tempdir().unwrap();
            let (svc, recorder, _) = service(dir.path());
            let list = svc.interfaces().await.unwrap();
            assert_eq!(list.interfaces.len(), 12);
            assert_eq!(list.tshark_version.as_deref(), Some("4.4.2"));
            let capture = svc
                .start(CaptureRequest {
                    interface: "en0".into(),
                    capture_filter: Some("tcp".into()),
                    name: None,
                    max_packets: None,
                    max_duration_secs: None,
                    max_file_mb: None,
                })
                .await
                .unwrap();
            assert!(capture.running);
            for _ in 0..500 {
                let n = svc
                    .packets(capture.id, 0, 10, PacketSort::Number, SortDir::Asc)
                    .await
                    .unwrap()
                    .total_all;
                if n == 2 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            svc.stop(capture.id).await.unwrap();
            svc.wait_live(capture.id).await;
            let done = svc
                .list()
                .unwrap()
                .into_iter()
                .find(|c| c.id == capture.id)
                .unwrap();
            assert!(!done.running);
            assert_eq!(
                done.packet_count, 2,
                "{:?} {:?}",
                done.error, done.file_path
            );
            assert!(done.error.is_none(), "{:?}", done.error);
            let kinds: Vec<String> = recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .map(|e| e.kind.clone())
                .collect();
            assert!(
                kinds.contains(&"capture_started".to_owned())
                    && kinds.contains(&"capture_stopped".to_owned())
            );
            assert!(recorder
                .module_events
                .lock()
                .unwrap()
                .iter()
                .any(|(n, _)| *n == EVENT_STATS));
            // unknown interfaces are refused
            let bad = svc
                .start(CaptureRequest {
                    interface: "eth9".into(),
                    capture_filter: None,
                    name: None,
                    max_packets: None,
                    max_duration_secs: None,
                    max_file_mb: None,
                })
                .await;
            assert!(bad.is_err());
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn opens_a_file_pages_filters_annotates_and_decodes() {
            let dir = tempfile::tempdir().unwrap();
            let (svc, _, storage) = service(dir.path());
            let file = dir.path().join("in.pcapng");
            std::fs::write(&file, [0x0a, 0x0d, 0x0d, 0x0a, 0, 0, 0, 0]).unwrap();
            let not_pcap = dir.path().join("x.txt");
            std::fs::write(&not_pcap, "hello").unwrap();
            assert!(svc.open_file(&not_pcap).is_err());
            let c = svc.open_file(&file).unwrap();
            assert!(!c.is_live && !c.owned_file);
            svc.packets(c.id, 0, 10, PacketSort::Number, SortDir::Asc)
                .await
                .unwrap();
            svc.wait_indexed(c.id).await;
            let page = svc
                .packets(c.id, 0, 10, PacketSort::Length, SortDir::Desc)
                .await
                .unwrap();
            assert_eq!(page.total, 4);
            assert_eq!(page.rows[0].length, 110);
            svc.annotate(c.id, 4, true, Some("verdächtig")).unwrap();
            let r = svc.apply_filter(c.id, "dns").await.unwrap();
            assert_eq!((r.matched, r.total), (2, 4));
            let page = svc
                .packets(c.id, 0, 10, PacketSort::Number, SortDir::Asc)
                .await
                .unwrap();
            assert_eq!(
                page.rows.iter().map(|r| r.number).collect::<Vec<_>>(),
                [2, 4]
            );
            assert!(page.rows[1].marked);
            assert_eq!(page.rows[1].comment.as_deref(), Some("verdächtig"));
            assert_eq!(svc.traffic(c.id).await.unwrap().packets, 2);
            svc.apply_filter(c.id, "").await.unwrap();
            assert_eq!(
                svc.packets(c.id, 0, 10, PacketSort::Number, SortDir::Asc)
                    .await
                    .unwrap()
                    .total,
                4
            );

            let d = svc.packet_detail(c.id, 5).await.unwrap();
            assert_eq!(d.layers.len(), 5);
            assert_eq!(d.bytes.len(), 70);
            let again = svc.packet_detail(c.id, 5).await.unwrap();
            assert_eq!(again, d, "second time from the cache");

            let phs = svc.protocol_hierarchy(c.id, "").await.unwrap();
            assert_eq!(phs[0].protocol, "eth");
            let stream = svc.follow_tcp(c.id, 0).await.unwrap();
            assert_eq!(stream.chunks.len(), 3);
            let fields = svc.filter_fields("ip.", 10).await.unwrap();
            assert_eq!(
                fields.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
                ["ip.addr", "ip.dst", "ip.src"]
            );

            let csv_path = dir.path().join("out.csv");
            svc.export(
                c.id,
                CaptureExportFormat::Csv,
                ExportScope::Selected,
                &[1, 4],
                &csv_path,
            )
            .await
            .unwrap();
            assert_eq!(
                std::fs::read_to_string(&csv_path).unwrap().lines().count(),
                3
            );
            svc.delete(c.id, true).await.unwrap();
            assert!(file.exists(), "a file the app did not write stays");
            assert!(storage.capture(c.id).is_err());
        }
    }
}
