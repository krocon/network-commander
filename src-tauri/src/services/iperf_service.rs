//! The Speed Test: checks a [`SpeedTestConfig`], builds the iPerf3 arguments, runs iPerf3 through
//! the process manager, reads its intervals while it runs (`--json-stream` or text) and stores the
//! result. Also the local iPerf3 server, which listens on 127.0.0.1 unless the user says otherwise.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::iperf::{
    Direction, IntervalBatch, IntervalPoint, IpVersion, Protocol, ServerInfo, ServerRequest,
    SpeedTestConfig, SpeedTestDetail, SpeedTestMode, SpeedTestProfile, SpeedTestProfileDraft,
    SpeedTestResults, SpeedTestStatus, SpeedTestSummary,
};
use crate::models::{now_ms, NewEvent, OutputLine, ProcessState, Severity, ToolId};
use crate::services::event_log::EventLog;
use crate::services::iperf_parser::{self, EndTotals, ParsedEvent, TextParser};
use crate::services::iperf_store::{TestOrigin, MAX_INTERVALS};
use crate::services::nmap_service::{parse_target, Family};
use crate::services::process_manager::{ProcessManager, ProcessSpec};
use crate::services::storage_service::Storage;
use crate::services::tool_service::ToolService;
use crate::services::Notifier;
use std::collections::HashMap;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::{mpsc, watch};

pub const EVENT_INTERVAL: &str = "iperf://interval";
pub const EVENT_STATE: &str = "iperf://state";
pub const EVENT_SERVER: &str = "iperf://server";
/// Live points are sent at most this often.
const BATCH_EVERY: Duration = Duration::from_millis(100);

fn invalid(message: impl Into<String>) -> AppError {
    AppError::invalid(message)
}

/// A single host: IPv4, IPv6 (with zone) or a host name; no network, no range, no option.
pub fn check_host(raw: &str) -> AppResult<String> {
    let target = parse_target(raw)?;
    if target.addresses != 1 || target.text.contains('/') {
        return Err(invalid(format!(
            "ein einzelner Host ist nötig: {}",
            target.text
        )));
    }
    if target.family == Family::V4 && target.text.contains('-') {
        return Err(invalid(format!(
            "ein einzelner Host ist nötig: {}",
            target.text
        )));
    }
    Ok(target.text)
}

/// `3.16` and later know `--json-stream`.
pub fn supports_json_stream(version: Option<&str>) -> bool {
    let Some(version) = version else {
        return false;
    };
    let mut parts = version.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    let major = parts.next().unwrap_or(0);
    let minor = parts.next().unwrap_or(0);
    (major, minor) >= (3, 16)
}

/// The protocol of a mode: the client modes fix it, reverse and bidirectional use the config.
pub fn effective_protocol(config: &SpeedTestConfig) -> Protocol {
    match config.mode {
        SpeedTestMode::TcpClient => Protocol::Tcp,
        SpeedTestMode::UdpClient => Protocol::Udp,
        _ => config.protocol,
    }
}

/// Checks a config and builds the iPerf3 arguments, one value each.
pub fn build_args(config: &SpeedTestConfig, json_stream: bool) -> AppResult<Vec<String>> {
    let host = check_host(&config.server_address)?;
    if config.port == 0 {
        return Err(invalid("Port zwischen 1 und 65535"));
    }
    if !(1..=3600).contains(&config.duration_secs) {
        return Err(invalid("Dauer zwischen 1 und 3600 s"));
    }
    if !(0.1..=60.0).contains(&config.interval_secs) || !config.interval_secs.is_finite() {
        return Err(invalid("Intervall zwischen 0,1 und 60 s"));
    }
    if !(1..=128).contains(&config.parallel_streams) {
        return Err(invalid("1 bis 128 parallele Streams"));
    }
    let protocol = effective_protocol(config);
    let mut args = vec![
        "-c".to_owned(),
        host,
        "-p".into(),
        config.port.to_string(),
        "-t".into(),
        config.duration_secs.to_string(),
        "-i".into(),
        format!("{}", (config.interval_secs * 10.0).round() / 10.0),
        "-P".into(),
        config.parallel_streams.to_string(),
    ];
    if protocol == Protocol::Udp {
        args.push("-u".into());
    }
    match config.mode {
        SpeedTestMode::Reverse => args.push("-R".into()),
        SpeedTestMode::Bidirectional => args.push("--bidir".into()),
        _ => {}
    }
    match config.ip_version {
        IpVersion::Ipv4 => args.push("-4".into()),
        IpVersion::Ipv6 => args.push("-6".into()),
        IpVersion::Auto => {}
    }
    if let Some(mbps) = config.target_bandwidth_mbps {
        if !(mbps > 0.0 && mbps <= 100_000.0) {
            return Err(invalid("Zielbandbreite zwischen 0 und 100 000 Mbit/s"));
        }
        args.push("-b".into());
        args.push(((mbps * 1e6).round() as u64).to_string());
    }
    if let Some(mss) = config.tcp_mss {
        if protocol != Protocol::Tcp {
            return Err(invalid("TCP MSS gilt nur für TCP"));
        }
        if !(88..=9216).contains(&mss) {
            return Err(invalid("TCP MSS zwischen 88 und 9216"));
        }
        args.push("-M".into());
        args.push(mss.to_string());
    }
    if let Some(kb) = config.window_size_kb {
        if !(1..=1_048_576).contains(&kb) {
            return Err(invalid("Fenstergröße zwischen 1 KB und 1 GB"));
        }
        args.push("-w".into());
        args.push(format!("{kb}K"));
    }
    if let Some(dscp) = config.dscp {
        if dscp > 63 {
            return Err(invalid("DSCP zwischen 0 und 63"));
        }
        args.push("--dscp".into());
        args.push(dscp.to_string());
    }
    if json_stream {
        args.push("-J".into());
        args.push("--json-stream".into());
    } else {
        args.push("-f".into());
        args.push("k".into());
    }
    args.push("--forceflush".into());
    Ok(args)
}

/// The arguments of the local server.
pub fn server_args(request: &ServerRequest) -> AppResult<Vec<String>> {
    let ip: IpAddr = request
        .bind_address
        .trim()
        .parse()
        .map_err(|_| invalid("Bind-Adresse muss eine IP-Adresse sein"))?;
    if !ip.is_loopback() && !request.expose_confirmed {
        return Err(invalid(
            "ein Server außerhalb von 127.0.0.1/::1 ist im Netzwerk erreichbar: bitte bestätigen",
        ));
    }
    if request.port == 0 {
        return Err(invalid("Port zwischen 1 und 65535"));
    }
    let mut args = vec![
        "-s".to_owned(),
        "-B".into(),
        ip.to_string(),
        "-p".into(),
        request.port.to_string(),
        "--forceflush".into(),
    ];
    if request.one_off {
        args.push("-1".into());
    }
    Ok(args)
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

fn opt<T: ToString>(v: Option<T>) -> String {
    v.map(|v| v.to_string()).unwrap_or_default()
}

/// RFC 4180 CSV: one line per interval with the test's columns in front.
pub fn export_csv(tests: &[SpeedTestDetail]) -> String {
    let mut out = String::from(
        "test_id,label,location,mode,protocol,server,port,started_at,status,download_bps,upload_bps,\
         avg_bps,max_bps,min_bps,jitter_ms,packet_loss_pct,retransmits,transfer_bytes,duration_secs,\
         seq,start_sec,end_sec,direction,bps,bytes,interval_retransmits,interval_jitter_ms,\
         lost_packets,total_packets\r\n",
    );
    for t in tests {
        let s = &t.summary;
        let r = &s.results;
        let head = [
            s.id.to_string(),
            csv_field(&s.label),
            csv_field(s.location.as_deref().unwrap_or("")),
            csv_field(&format!("{:?}", s.config.mode)),
            effective_protocol(&s.config).as_str().into(),
            csv_field(&s.config.server_address),
            s.config.port.to_string(),
            s.started_at.to_string(),
            s.status.as_str().into(),
            opt(r.download_bps),
            opt(r.upload_bps),
            opt(r.avg_bps),
            opt(r.max_bps),
            opt(r.min_bps),
            opt(r.jitter_ms),
            opt(r.packet_loss_pct),
            opt(r.retransmits),
            opt(r.transfer_bytes),
            opt(r.duration_secs),
        ]
        .join(",");
        if t.intervals.is_empty() {
            out.push_str(&head);
            out.push_str(",,,,,,,,,,\r\n");
        }
        for p in &t.intervals {
            out.push_str(&head);
            out.push_str(&format!(
                ",{},{},{},{},{},{},{},{},{},{}\r\n",
                p.seq,
                p.start_sec,
                p.end_sec,
                p.direction.as_str(),
                p.bps,
                p.bytes,
                opt(p.retransmits),
                opt(p.jitter_ms),
                opt(p.lost_packets),
                opt(p.total_packets)
            ));
        }
    }
    out
}

pub fn export_json(tests: &[SpeedTestDetail]) -> String {
    serde_json::to_string_pretty(&serde_json::json!({
        "format": "network-commander-speed-tests",
        "version": 1,
        "tests": tests,
    }))
    .unwrap_or_default()
}

struct Running {
    process_id: u64,
    done: watch::Receiver<bool>,
}

struct Inner {
    storage: Arc<Storage>,
    processes: ProcessManager,
    tools: Option<ToolService>,
    events: EventLog,
    notifier: Arc<dyn Notifier>,
    running: Mutex<HashMap<i64, Running>>,
    server: Mutex<Option<ServerInfo>>,
}

impl Inner {
    fn running(&self) -> MutexGuard<'_, HashMap<i64, Running>> {
        self.running.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn server(&self) -> MutexGuard<'_, Option<ServerInfo>> {
        self.server.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn summary(&self, id: i64) -> AppResult<SpeedTestSummary> {
        let mut s = self.storage.speed_test(id)?;
        s.process_id = self.running().get(&id).map(|r| r.process_id);
        Ok(s)
    }

    fn announce(&self, id: i64) {
        if let Ok(summary) = self.summary(id) {
            if let Ok(value) = serde_json::to_value(&summary) {
                self.notifier.module_event(EVENT_STATE, value);
            }
        }
    }

    fn record(&self, event: NewEvent) {
        if let Err(e) = self.events.record(event) {
            log::warn!("speed test event not stored: {e}");
        }
    }
}

#[derive(Clone)]
pub struct IperfService {
    inner: Arc<Inner>,
}

/// What a resolved iPerf3 is.
#[derive(Debug, Clone)]
pub struct IperfProgram {
    pub path: PathBuf,
    pub version: Option<String>,
}

impl IperfService {
    pub fn new(
        storage: Arc<Storage>,
        processes: ProcessManager,
        tools: Option<ToolService>,
        events: EventLog,
        notifier: Arc<dyn Notifier>,
    ) -> AppResult<Self> {
        storage.fail_running_speed_tests("Die App wurde während der Messung beendet")?;
        Ok(Self {
            inner: Arc::new(Inner {
                storage,
                processes,
                tools,
                events,
                notifier,
                running: Mutex::new(HashMap::new()),
                server: Mutex::new(None),
            }),
        })
    }

    /// Finds iPerf3 through tool detection.
    pub async fn program(&self) -> AppResult<IperfProgram> {
        let tools =
            self.inner.tools.as_ref().ok_or_else(|| {
                AppError::new(ErrorCode::NotFound, "iPerf3 ist nicht eingerichtet")
            })?;
        let status = tools.detect(ToolId::Iperf3).await?;
        match (status.available, status.executable_path) {
            (true, Some(path)) => Ok(IperfProgram {
                path: PathBuf::from(path),
                version: status.version,
            }),
            _ => Err(AppError::new(
                ErrorCode::NotFound,
                "iPerf3 ist nicht installiert oder nicht gefunden (Tools & Integrations)",
            )),
        }
    }

    pub async fn start(&self, config: SpeedTestConfig) -> AppResult<SpeedTestSummary> {
        build_args(&config, false)?;
        let program = self.program().await?;
        self.start_with(&program, config, TestOrigin::default())
    }

    /// Whether a test is running (automation does not start a second one).
    pub fn busy(&self) -> bool {
        !self.inner.running().is_empty()
    }

    /// Starts a test with a given iPerf3. Must be called inside the Tokio runtime.
    pub fn start_with(
        &self,
        program: &IperfProgram,
        config: SpeedTestConfig,
        origin: TestOrigin,
    ) -> AppResult<SpeedTestSummary> {
        let json_stream = supports_json_stream(program.version.as_deref());
        let args = build_args(&config, json_stream)?;
        let label = config
            .label
            .as_deref()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(|l| l.chars().take(120).collect::<String>())
            .unwrap_or_else(|| {
                format!(
                    "{} {}",
                    effective_protocol(&config).as_str().to_uppercase(),
                    config.server_address.trim()
                )
            });
        let location = config
            .location
            .as_deref()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(|l| l.chars().take(80).collect::<String>());
        let config = SpeedTestConfig { location, ..config };
        let id = self.inner.storage.insert_speed_test(
            &label,
            &config,
            program.version.as_deref(),
            now_ms(),
            &origin,
        )?;
        let spec = ProcessSpec {
            tool: ToolId::Iperf3.as_str().to_owned(),
            label: format!("Speed Test: {label}"),
            program: program.path.clone(),
            args,
            ..Default::default()
        };
        let (tx, rx) = mpsc::unbounded_channel();
        let info = match self.inner.processes.spawn_observed(spec, Some(tx)) {
            Ok(info) => info,
            Err(e) => {
                self.inner.storage.finish_speed_test(
                    id,
                    SpeedTestStatus::Failed,
                    &SpeedTestResults::default(),
                    Some(&e.message),
                    &[],
                )?;
                return Err(e);
            }
        };
        let (done_tx, done_rx) = watch::channel(false);
        self.inner.running().insert(
            id,
            Running {
                process_id: info.id,
                done: done_rx,
            },
        );
        let inner = self.inner.clone();
        tokio::spawn(async move {
            follow(inner, id, info.id, config, json_stream, rx).await;
            let _ = done_tx.send(true);
        });
        self.inner.announce(id);
        self.inner.summary(id)
    }

    pub fn stop(&self, id: i64) -> AppResult<()> {
        let pid = self.inner.running().get(&id).map(|r| r.process_id);
        match pid {
            Some(pid) => self.inner.processes.stop(pid),
            None => self.inner.storage.speed_test(id).map(|_| ()),
        }
    }

    /// Stops every running test (a series is cancelled).
    pub fn stop_all(&self) {
        let pids: Vec<u64> = self
            .inner
            .running()
            .values()
            .map(|r| r.process_id)
            .collect();
        for pid in pids {
            let _ = self.inner.processes.stop(pid);
        }
    }

    pub async fn wait(&self, id: i64) {
        let done = self.inner.running().get(&id).map(|r| r.done.clone());
        if let Some(mut done) = done {
            let _ = done.wait_for(|d| *d).await;
        }
    }

    pub fn list(&self, limit: u32, offset: u32) -> AppResult<Vec<SpeedTestSummary>> {
        let mut tests = self.inner.storage.list_speed_tests(limit, offset)?;
        let running = self.inner.running();
        for t in &mut tests {
            t.process_id = running.get(&t.id).map(|r| r.process_id);
        }
        Ok(tests)
    }

    pub fn detail(&self, id: i64) -> AppResult<SpeedTestDetail> {
        Ok(SpeedTestDetail {
            summary: self.inner.summary(id)?,
            intervals: self.inner.storage.speed_test_intervals(id)?,
        })
    }

    pub async fn delete(&self, id: i64) -> AppResult<()> {
        if self.inner.running().contains_key(&id) {
            self.stop(id)?;
            self.wait(id).await;
        }
        self.inner.storage.delete_speed_test(id)
    }

    pub fn export(&self, ids: &[i64], csv: bool) -> AppResult<String> {
        if ids.is_empty() || ids.len() > 1000 {
            return Err(invalid("1 bis 1000 Messungen exportieren"));
        }
        let tests = ids
            .iter()
            .map(|id| self.detail(*id))
            .collect::<AppResult<Vec<_>>>()?;
        Ok(if csv {
            export_csv(&tests)
        } else {
            export_json(&tests)
        })
    }

    pub fn profiles(&self) -> AppResult<Vec<SpeedTestProfile>> {
        self.inner.storage.speed_test_profiles()
    }

    pub fn save_profile(&self, draft: &SpeedTestProfileDraft) -> AppResult<SpeedTestProfile> {
        build_args(&draft.config, false)?;
        self.inner.storage.save_speed_test_profile(draft)
    }

    pub fn delete_profile(&self, id: i64) -> AppResult<()> {
        self.inner.storage.delete_speed_test_profile(id)
    }

    pub fn server(&self) -> Option<ServerInfo> {
        let mut slot = self.inner.server();
        // a one-off server ends by itself
        if let Some(info) = slot.as_ref() {
            let ended = self
                .inner
                .processes
                .get(info.process_id)
                .map(|p| p.state != ProcessState::Running)
                .unwrap_or(true);
            if ended {
                *slot = None;
            }
        }
        slot.clone()
    }

    /// Starts the local server (one at a time).
    pub fn start_server_with(
        &self,
        program: &IperfProgram,
        request: ServerRequest,
    ) -> AppResult<ServerInfo> {
        let args = server_args(&request)?;
        if let Some(running) = self.server() {
            return Err(invalid(format!(
                "ein lokaler Server läuft schon auf {}:{}",
                running.bind_address, running.port
            )));
        }
        let info = self.inner.processes.spawn(ProcessSpec {
            tool: ToolId::Iperf3.as_str().to_owned(),
            label: format!(
                "iPerf3-Server {}:{}",
                request.bind_address.trim(),
                request.port
            ),
            program: program.path.clone(),
            args,
            ..Default::default()
        })?;
        let server = ServerInfo {
            process_id: info.id,
            bind_address: request.bind_address.trim().to_owned(),
            port: request.port,
            one_off: request.one_off,
            started_at: now_ms(),
        };
        *self.inner.server() = Some(server.clone());
        if let Ok(value) = serde_json::to_value(Some(&server)) {
            self.inner.notifier.module_event(EVENT_SERVER, value);
        }
        Ok(server)
    }

    pub async fn start_server(&self, request: ServerRequest) -> AppResult<ServerInfo> {
        server_args(&request)?;
        let program = self.program().await?;
        self.start_server_with(&program, request)
    }

    pub fn stop_server(&self) -> AppResult<()> {
        let server = self.inner.server().take();
        if let Some(server) = server {
            self.inner.processes.stop(server.process_id)?;
        }
        self.inner
            .notifier
            .module_event(EVENT_SERVER, serde_json::Value::Null);
        Ok(())
    }

    pub(crate) fn storage(&self) -> &Arc<Storage> {
        &self.inner.storage
    }

    pub(crate) fn record(&self, event: NewEvent) {
        self.inner.record(event);
    }

    pub(crate) fn notifier(&self) -> &Arc<dyn Notifier> {
        &self.inner.notifier
    }
}

async fn follow(
    inner: Arc<Inner>,
    id: i64,
    process_id: u64,
    config: SpeedTestConfig,
    json_stream: bool,
    mut rx: mpsc::UnboundedReceiver<OutputLine>,
) {
    let mut text = TextParser::new(
        config.parallel_streams,
        config.mode == SpeedTestMode::Reverse,
        effective_protocol(&config) == Protocol::Udp,
    );
    let mut points: Vec<IntervalPoint> = Vec::new();
    let mut pending: Vec<IntervalPoint> = Vec::new();
    let mut end: Option<EndTotals> = None;
    let mut error: Option<String> = None;
    let mut stderr: Vec<String> = Vec::new();
    let mut flush_at = tokio::time::Instant::now() + BATCH_EVERY;
    loop {
        let line = tokio::select! {
            line = rx.recv() => line,
            _ = tokio::time::sleep_until(flush_at), if !pending.is_empty() => {
                flush(&inner, id, &mut pending);
                flush_at = tokio::time::Instant::now() + BATCH_EVERY;
                continue;
            }
        };
        let Some(line) = line else { break };
        if line.stream == crate::models::OutputStream::Stderr && stderr.len() < 40 {
            stderr.push(line.text.clone());
        }
        let event = if json_stream {
            iperf_parser::parse_stream_line(&line.text)
        } else {
            text.feed(&line.text)
        };
        match event {
            Some(ParsedEvent::Intervals(new)) => {
                for mut p in new {
                    if points.len() >= MAX_INTERVALS {
                        break;
                    }
                    p.seq = points.len() as u32;
                    points.push(p.clone());
                    pending.push(p);
                }
                if pending.len() == 1 {
                    flush_at = tokio::time::Instant::now() + BATCH_EVERY;
                }
            }
            Some(ParsedEvent::End(totals)) => end = Some(totals),
            Some(ParsedEvent::Error(message)) => error = Some(message),
            Some(ParsedEvent::Started { .. }) | None => {}
        }
    }
    flush(&inner, id, &mut pending);
    if end.is_none() && !json_stream {
        end = text.finish();
    }
    let info = inner.processes.wait(process_id).await.ok();
    let stopped = info
        .as_ref()
        .is_some_and(|i| i.state == ProcessState::Stopped);
    let ok = info
        .as_ref()
        .is_some_and(|i| i.state == ProcessState::Exited && i.exit_code == Some(0));
    let results = iperf_parser::summarize(&points, end.as_ref());
    let (status, message) = if stopped {
        (SpeedTestStatus::Stopped, None)
    } else if ok && error.is_none() && !points.is_empty() {
        (SpeedTestStatus::Finished, None)
    } else {
        let message = error
            .or_else(|| {
                stderr
                    .iter()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .map(|l| l.trim().trim_start_matches("iperf3: error - ").to_owned())
            })
            .unwrap_or_else(|| match info.as_ref().and_then(|i| i.exit_code) {
                Some(code) => format!("iPerf3 endete mit Code {code} ohne Messwerte"),
                None => "iPerf3 ist fehlgeschlagen".into(),
            });
        (SpeedTestStatus::Failed, Some(message))
    };
    if let Err(e) =
        inner
            .storage
            .finish_speed_test(id, status, &results, message.as_deref(), &points)
    {
        log::warn!("speed test {id} not stored: {e}");
    }
    inner.running().remove(&id);
    let summary = inner.summary(id).ok();
    let label = summary
        .as_ref()
        .map(|s| s.label.clone())
        .unwrap_or_default();
    match status {
        SpeedTestStatus::Finished => {
            let figure = |bps: Option<f64>| {
                bps.map(|b| format!("{:.1} Mbit/s", b / 1e6))
                    .unwrap_or_else(|| "–".into())
            };
            inner.record(NewEvent {
                kind: "speed_test_finished",
                severity: Severity::Success,
                title: format!(
                    "Speed Test: ↓ {} ↑ {}",
                    figure(results.download_bps),
                    figure(results.upload_bps)
                ),
                detail: Some(label),
                source: "iperf3".into(),
            });
        }
        SpeedTestStatus::Failed => inner.record(NewEvent {
            kind: "speed_test_failed",
            severity: Severity::Error,
            title: format!("Speed Test fehlgeschlagen: {label}"),
            detail: message,
            source: "iperf3".into(),
        }),
        _ => {}
    }
    inner.announce(id);
}

fn flush(inner: &Inner, id: i64, pending: &mut Vec<IntervalPoint>) {
    if pending.is_empty() {
        return;
    }
    let batch = IntervalBatch {
        test_id: id,
        points: std::mem::take(pending),
    };
    if let Ok(value) = serde_json::to_value(&batch) {
        inner.notifier.module_event(EVENT_INTERVAL, value);
    }
}

/// Directions a mode measures (for the frontend and exports).
pub fn directions(mode: SpeedTestMode) -> &'static [Direction] {
    match mode {
        SpeedTestMode::Reverse => &[Direction::Download],
        SpeedTestMode::Bidirectional => &[Direction::Upload, Direction::Download],
        _ => &[Direction::Upload],
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn config(mode: SpeedTestMode) -> SpeedTestConfig {
        SpeedTestConfig {
            mode,
            server_address: "127.0.0.1".into(),
            port: 5201,
            protocol: Protocol::Tcp,
            ip_version: IpVersion::Auto,
            duration_secs: 3,
            interval_secs: 1.0,
            parallel_streams: 1,
            target_bandwidth_mbps: None,
            tcp_mss: None,
            window_size_kb: None,
            dscp: None,
            label: None,
            location: Some("Büro".into()),
        }
    }

    #[test]
    fn builds_client_arguments() {
        let mut c = config(SpeedTestMode::UdpClient);
        c.target_bandwidth_mbps = Some(100.0);
        c.dscp = Some(46);
        c.ip_version = IpVersion::Ipv4;
        assert_eq!(
            build_args(&c, true).unwrap(),
            [
                "-c",
                "127.0.0.1",
                "-p",
                "5201",
                "-t",
                "3",
                "-i",
                "1",
                "-P",
                "1",
                "-u",
                "-4",
                "-b",
                "100000000",
                "--dscp",
                "46",
                "-J",
                "--json-stream",
                "--forceflush"
            ]
        );
        let mut r = config(SpeedTestMode::Reverse);
        r.protocol = Protocol::Udp;
        assert!(build_args(&r, false).unwrap().contains(&"-R".to_owned()));
        assert!(build_args(&r, false).unwrap().contains(&"-u".to_owned()));
        let b = build_args(&config(SpeedTestMode::Bidirectional), false).unwrap();
        assert!(b.contains(&"--bidir".to_owned()));
        assert_eq!(&b[b.len() - 3..], ["-f", "k", "--forceflush"]);
    }

    #[test]
    fn refuses_bad_configs() {
        let base = config(SpeedTestMode::TcpClient);
        type Change = Box<dyn Fn(&mut SpeedTestConfig)>;
        let cases: Vec<Change> = vec![
            Box::new(|c| c.server_address = "-oN x".into()),
            Box::new(|c| c.server_address = "10.0.0.0/24".into()),
            Box::new(|c| c.server_address = "10.0.0.1-5".into()),
            Box::new(|c| c.server_address = "host; id".into()),
            Box::new(|c| c.server_address = "".into()),
            Box::new(|c| c.port = 0),
            Box::new(|c| c.duration_secs = 0),
            Box::new(|c| c.duration_secs = 3601),
            Box::new(|c| c.interval_secs = 0.05),
            Box::new(|c| c.interval_secs = f32::NAN),
            Box::new(|c| c.parallel_streams = 0),
            Box::new(|c| c.parallel_streams = 129),
            Box::new(|c| c.target_bandwidth_mbps = Some(-1.0)),
            Box::new(|c| c.dscp = Some(64)),
            Box::new(|c| c.tcp_mss = Some(10)),
            Box::new(|c| c.window_size_kb = Some(0)),
            Box::new(|c| {
                c.mode = SpeedTestMode::UdpClient;
                c.tcp_mss = Some(1400);
            }),
        ];
        for change in cases {
            let mut c = base.clone();
            change(&mut c);
            assert!(build_args(&c, false).is_err(), "{c:?}");
        }
        let mut six = base.clone();
        six.server_address = "fe80::1%en0".into();
        assert!(build_args(&six, false).is_ok());
    }

    #[test]
    fn the_server_listens_locally_unless_confirmed() {
        let local = ServerRequest {
            bind_address: "127.0.0.1".into(),
            port: 5201,
            one_off: true,
            expose_confirmed: false,
        };
        assert_eq!(
            server_args(&local).unwrap(),
            ["-s", "-B", "127.0.0.1", "-p", "5201", "--forceflush", "-1"]
        );
        let open = ServerRequest {
            bind_address: "0.0.0.0".into(),
            ..local.clone()
        };
        assert!(server_args(&open).is_err());
        assert!(server_args(&ServerRequest {
            expose_confirmed: true,
            ..open
        })
        .is_ok());
        assert!(server_args(&ServerRequest {
            bind_address: "localhost; id".into(),
            ..local
        })
        .is_err());
    }

    #[test]
    fn knows_which_versions_stream_json() {
        assert!(supports_json_stream(Some("3.19")));
        assert!(supports_json_stream(Some("3.16")));
        assert!(!supports_json_stream(Some("3.12")));
        assert!(!supports_json_stream(Some("3.9.1")));
        assert!(!supports_json_stream(None));
    }

    #[test]
    fn exports_csv_and_json() {
        let summary = SpeedTestSummary {
            id: 1,
            label: "=cmd, \"Büro\"".into(),
            location: Some("Köln".into()),
            config: config(SpeedTestMode::TcpClient),
            status: SpeedTestStatus::Finished,
            started_at: 5,
            finished_at: Some(6),
            results: SpeedTestResults {
                upload_bps: Some(1e9),
                ..Default::default()
            },
            error: None,
            process_id: None,
            iperf_version: None,
            schedule_id: None,
            series_run_id: None,
            project_id: None,
        };
        let detail = SpeedTestDetail {
            summary,
            intervals: vec![IntervalPoint {
                seq: 0,
                start_sec: 0.0,
                end_sec: 1.0,
                direction: Direction::Upload,
                bps: 1e9,
                bytes: 125_000_000,
                retransmits: Some(0),
                jitter_ms: None,
                lost_packets: None,
                total_packets: None,
            }],
        };
        let csv = export_csv(std::slice::from_ref(&detail));
        let lines: Vec<&str> = csv.split("\r\n").collect();
        assert_eq!(lines.len(), 3);
        assert!(lines[1].starts_with("1,\"'=cmd, \"\"Büro\"\"\",Köln,TcpClient,tcp,127.0.0.1,5201"));
        assert!(lines[1].ends_with(",0,0,1,upload,1000000000,125000000,0,,,"));
        let json: serde_json::Value = serde_json::from_str(&export_json(&[detail])).unwrap();
        assert_eq!(json["tests"][0]["summary"]["location"], "Köln");
    }

    #[cfg(unix)]
    pub mod unix {
        use super::*;
        use crate::services::testing::Recorder;
        use std::os::unix::fs::PermissionsExt;
        use std::path::Path;

        fn fake(dir: &Path, body: &str) -> IperfProgram {
            let path = dir.join("iperf3");
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            IperfProgram {
                path,
                version: Some("3.19".into()),
            }
        }

        pub fn service() -> (IperfService, Arc<Recorder>, Arc<Storage>) {
            let recorder = Arc::new(Recorder::default());
            let storage = Arc::new(Storage::open_in_memory().unwrap());
            let processes = ProcessManager::new(recorder.clone());
            let events = EventLog::new(storage.clone(), recorder.clone());
            let service =
                IperfService::new(storage.clone(), processes, None, events, recorder.clone())
                    .unwrap();
            (service, recorder, storage)
        }

        fn fixture(name: &str) -> String {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/iperf3")
                .join(name)
                .display()
                .to_string()
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn runs_a_test_streams_points_and_stores_it() {
            let dir = tempfile::tempdir().unwrap();
            let program = fake(
                dir.path(),
                &format!("cat '{}'", fixture("tcp-stream.jsonl")),
            );
            let (service, recorder, _) = service();
            let started = service
                .start_with(
                    &program,
                    config(SpeedTestMode::TcpClient),
                    TestOrigin::default(),
                )
                .unwrap();
            assert_eq!(started.status, SpeedTestStatus::Running);
            service.wait(started.id).await;
            let detail = service.detail(started.id).unwrap();
            assert_eq!(
                detail.summary.status,
                SpeedTestStatus::Finished,
                "{:?}",
                detail.summary.error
            );
            assert_eq!(detail.intervals.len(), 3);
            assert_eq!(detail.summary.results.retransmits, Some(3));
            assert_eq!(detail.summary.location.as_deref(), Some("Büro"));
            let streamed: usize = recorder
                .module_events
                .lock()
                .unwrap()
                .iter()
                .filter(|(n, _)| *n == EVENT_INTERVAL)
                .map(|(_, v)| v["points"].as_array().map(|a| a.len()).unwrap_or(0))
                .sum();
            assert_eq!(streamed, 3);
            assert!(recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .any(|e| e.kind == "speed_test_finished"));
            let csv = service.export(&[started.id], true).unwrap();
            assert_eq!(csv.lines().count(), 4);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn an_unreachable_server_fails_with_its_message() {
            let dir = tempfile::tempdir().unwrap();
            let program = fake(
                dir.path(),
                &format!("cat '{}'\nexit 1", fixture("error-stream.jsonl")),
            );
            let (service, recorder, _) = service();
            let t = service
                .start_with(
                    &program,
                    config(SpeedTestMode::TcpClient),
                    TestOrigin::default(),
                )
                .unwrap();
            service.wait(t.id).await;
            let s = service.detail(t.id).unwrap().summary;
            assert_eq!(s.status, SpeedTestStatus::Failed);
            assert!(s.error.unwrap().contains("unable to connect"));
            assert!(recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .any(|e| e.kind == "speed_test_failed"));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn text_output_of_older_versions_works_too() {
            let dir = tempfile::tempdir().unwrap();
            let mut program = fake(dir.path(), &format!("cat '{}'", fixture("udp-text.txt")));
            program.version = Some("3.12".into());
            let (service, _, _) = service();
            let t = service
                .start_with(
                    &program,
                    config(SpeedTestMode::UdpClient),
                    TestOrigin::default(),
                )
                .unwrap();
            service.wait(t.id).await;
            let d = service.detail(t.id).unwrap();
            assert_eq!(d.summary.status, SpeedTestStatus::Finished);
            assert_eq!(d.summary.results.jitter_ms, Some(0.021));
            assert_eq!(d.intervals.len(), 2);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_stopped_test_keeps_its_points() {
            let dir = tempfile::tempdir().unwrap();
            let head = dir.path().join("head.jsonl");
            let lines: Vec<String> = std::fs::read_to_string(fixture("tcp-stream.jsonl"))
                .unwrap()
                .lines()
                .take(2)
                .map(str::to_owned)
                .collect();
            std::fs::write(&head, lines.join("\n") + "\n").unwrap();
            let program = fake(
                dir.path(),
                &format!("cat '{}'\nexec sleep 600", head.display()),
            );
            let (service, recorder, _) = service();
            let t = service
                .start_with(
                    &program,
                    config(SpeedTestMode::TcpClient),
                    TestOrigin::default(),
                )
                .unwrap();
            for _ in 0..500 {
                let got = recorder
                    .module_events
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|(n, _)| *n == EVENT_INTERVAL);
                if got {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            service.stop(t.id).unwrap();
            service.wait(t.id).await;
            let d = service.detail(t.id).unwrap();
            assert_eq!(d.summary.status, SpeedTestStatus::Stopped);
            assert_eq!(d.intervals.len(), 1);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn one_local_server_at_a_time() {
            let dir = tempfile::tempdir().unwrap();
            let program = fake(dir.path(), "exec sleep 600");
            let (service, _, _) = service();
            let request = ServerRequest {
                bind_address: "127.0.0.1".into(),
                port: 5201,
                one_off: false,
                expose_confirmed: false,
            };
            let server = service
                .start_server_with(&program, request.clone())
                .unwrap();
            assert_eq!(service.server().unwrap().process_id, server.process_id);
            assert!(service.start_server_with(&program, request).is_err());
            service.stop_server().unwrap();
            assert!(service.server().is_none());
        }
    }
}
