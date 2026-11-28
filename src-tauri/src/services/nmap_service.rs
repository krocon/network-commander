//! The Network Scanner: checks a [`ScanRequest`], builds the Nmap arguments from it, runs Nmap
//! through the process manager, reads its XML while it runs and stores the result.
//!
//! No input reaches Nmap unchecked: every target, port list and exclusion is checked on its own
//! against a whitelist and passed as an argument of its own. A target never starts with `-`.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::scanner::{
    NseCatalog, ProfileDraft, ProfileImport, ScanDetail, ScanDiff, ScanHost, ScanProfile,
    ScanRequest, ScanStatus, ScanSummary, ScanType,
};
use crate::models::{
    now_ms, NewEvent, OutputStream, ProcessProgress, ProcessState, Severity, ToolId,
};
use crate::services::event_log::EventLog;
use crate::services::neighbors::{self, SystemTable, VendorDb};
use crate::services::nmap_xml;
use crate::services::process_manager::{ProcessManager, ProcessSpec};
use crate::services::scan_store::{ScanOutcome, INLINE_XML_BYTES};
use crate::services::storage_service::Storage;
use crate::services::tool_service::ToolService;
use crate::services::Notifier;
use crate::services::{nmap_diff, nmap_profiles, nmap_scripts};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::{mpsc, watch};

/// Event with the [`ScanSummary`] of a running or just finished scan.
pub const EVENT_SCANNER_UPDATED: &str = "scanner://updated";

pub const MAX_TARGETS: usize = 64;
pub const MAX_TARGET_LEN: usize = 255;
pub const MAX_PORT_SPEC_LEN: usize = 512;
/// More addresses than this (an IPv4 /16) are not scanned in one go.
pub const MAX_ADDRESSES: u128 = 65_536;
/// Networks larger than a /22 count as intrusive.
pub const LARGE_NETWORK: u128 = 1024;
/// XML kept of one scan; what comes after is not written (the scan is marked as cut).
pub const MAX_XML_BYTES: u64 = 64 * 1024 * 1024;
/// Raw XML handed to the frontend at most.
pub const MAX_RAW_XML_VIEW: usize = 4 * 1024 * 1024;
/// Single "new device" events per scan; more are reported together.
const MAX_DEVICE_EVENTS: usize = 5;
/// A `<host>` block larger than this is not shown while the scan runs (it is stored at the end).
const MAX_LIVE_BLOCK: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Family {
    V4,
    V6,
    /// A host name: Nmap resolves it for the family of the scan.
    Name,
}

/// A checked target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub text: String,
    pub family: Family,
    /// How many addresses it stands for.
    pub addresses: u128,
    /// The address range it covers (for IPv4 and IPv6), to find a host's segment.
    range: Option<(u128, u128)>,
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::invalid(message)
}

fn is_hostname(text: &str) -> bool {
    text.len() <= 253
        && text.chars().any(|c| c.is_ascii_alphabetic())
        && text.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

fn v4_range(ip: Ipv4Addr, prefix: u32) -> (u128, u128) {
    let base = u32::from(ip) as u128;
    let size = 1u128 << (32 - prefix);
    let start = base & !(size - 1);
    (start, start + size - 1)
}

fn v6_range(ip: Ipv6Addr, prefix: u32) -> (u128, u128) {
    let base = u128::from(ip);
    if prefix == 0 {
        return (0, u128::MAX);
    }
    let mask = u128::MAX << (128 - prefix);
    let start = base & mask;
    (start, start | !mask)
}

/// Checks one target: IPv4 (`192.168.1.10`, `/24`, `192.168.1.10-20`), IPv6 (`fe80::1`,
/// `fe80::1%en0`, `/120`) or a host name. Nothing else, so no option can be smuggled in.
pub fn parse_target(raw: &str) -> AppResult<Target> {
    let text = raw.trim();
    if text.is_empty() {
        return Err(invalid("ein Ziel ist leer"));
    }
    if text.len() > MAX_TARGET_LEN {
        return Err(invalid(format!("Ziel zu lang: {}…", &text[..20])));
    }
    if text.starts_with('-') {
        return Err(invalid(format!("Ziel darf nicht mit „-“ beginnen: {text}")));
    }
    if !text
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '/' | '-' | '%'))
    {
        return Err(invalid(format!("Ziel enthält unzulässige Zeichen: {text}")));
    }
    let (addr, prefix) = match text.split_once('/') {
        Some((a, p)) => {
            let prefix: u32 = p
                .parse()
                .map_err(|_| invalid(format!("ungültige Netzmaske: {text}")))?;
            (a, Some(prefix))
        }
        None => (text, None),
    };
    // IPv4 with a range in the last part
    if let Some((head, last)) = addr.rsplit_once('-') {
        if prefix.is_none() && head.contains('.') && !head.contains(':') {
            let ip: Ipv4Addr = head
                .parse()
                .map_err(|_| invalid(format!("ungültiger Adressbereich: {text}")))?;
            let end: u8 = last
                .parse()
                .map_err(|_| invalid(format!("ungültiger Adressbereich: {text}")))?;
            let start = ip.octets()[3];
            if end < start {
                return Err(invalid(format!("Bereich endet vor seinem Anfang: {text}")));
            }
            let base = u32::from(ip) as u128;
            return Ok(Target {
                text: text.to_owned(),
                family: Family::V4,
                addresses: (end - start) as u128 + 1,
                range: Some((base, base + (end - start) as u128)),
            });
        }
    }
    if let Ok(ip) = addr.parse::<Ipv4Addr>() {
        let prefix = prefix.unwrap_or(32);
        if !(16..=32).contains(&prefix) {
            return Err(invalid(format!(
                "IPv4-Netz zu groß oder ungültig (höchstens /16): {text}"
            )));
        }
        return Ok(Target {
            text: text.to_owned(),
            family: Family::V4,
            addresses: 1u128 << (32 - prefix),
            range: Some(v4_range(ip, prefix)),
        });
    }
    let (v6, zone) = match addr.split_once('%') {
        Some((a, z)) => (a, Some(z)),
        None => (addr, None),
    };
    if let Ok(ip) = v6.parse::<Ipv6Addr>() {
        if let Some(zone) = zone {
            if zone.is_empty()
                || zone.len() > 32
                || !zone.chars().all(|c| c.is_ascii_alphanumeric())
            {
                return Err(invalid(format!("ungültige Zone: {text}")));
            }
        }
        let prefix = prefix.unwrap_or(128);
        if !(112..=128).contains(&prefix) {
            return Err(invalid(format!(
                "IPv6-Netz zu groß oder ungültig (höchstens /112): {text}"
            )));
        }
        return Ok(Target {
            text: text.to_owned(),
            family: Family::V6,
            addresses: 1u128 << (128 - prefix),
            range: Some(v6_range(ip, prefix)),
        });
    }
    if prefix.is_none() && zone.is_none() && is_hostname(addr) {
        return Ok(Target {
            text: text.to_owned(),
            family: Family::Name,
            addresses: 1,
            range: None,
        });
    }
    Err(invalid(format!(
        "kein gültiges Ziel (IP-Adresse, Netz oder Hostname): {text}"
    )))
}

/// Checks a port list as Nmap takes it: `80,443,8000-8100`, `1-1024`, `T:80,U:53`.
pub fn parse_ports(raw: &str) -> AppResult<String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err(invalid("die Portliste ist leer"));
    }
    if text.len() > MAX_PORT_SPEC_LEN {
        return Err(invalid("die Portliste ist zu lang"));
    }
    for item in text.split(',') {
        let bare = match item.split_once(':') {
            Some(("T" | "U" | "S", rest)) => rest,
            Some(_) => return Err(invalid(format!("unbekanntes Protokoll in „{item}“"))),
            None => item,
        };
        let port = |p: &str| -> AppResult<u32> {
            if p.is_empty() || p.len() > 5 || !p.chars().all(|c| c.is_ascii_digit()) {
                return Err(invalid(format!("ungültiger Port in „{item}“")));
            }
            let n: u32 = p
                .parse()
                .map_err(|_| invalid(format!("ungültiger Port in „{item}“")))?;
            if !(1..=65535).contains(&n) {
                return Err(invalid(format!("Port außerhalb 1–65535 in „{item}“")));
            }
            Ok(n)
        };
        match bare.split_once('-') {
            Some((a, b)) => {
                if port(a)? > port(b)? {
                    return Err(invalid(format!("Bereich endet vor seinem Anfang: {item}")));
                }
            }
            None => {
                port(bare)?;
            }
        }
    }
    Ok(text.to_owned())
}

/// NSE script names or categories: lower case letters, digits, `-`, `_`, `.`.
pub fn check_script_name(name: &str) -> AppResult<()> {
    let ok = !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_' | '.'))
        && !name.contains("..");
    if ok {
        Ok(())
    } else {
        Err(invalid(format!("ungültiger Skriptname: {name}")))
    }
}

/// Needs administrator/root rights.
pub fn needs_privileges(request: &ScanRequest) -> bool {
    request.scan_type.needs_privileges() || request.os_detection || request.traceroute
}

/// The checked targets of a request.
pub fn check_targets(request: &ScanRequest) -> AppResult<Vec<Target>> {
    if request.targets.is_empty() {
        return Err(invalid("mindestens ein Ziel angeben"));
    }
    if request.targets.len() > MAX_TARGETS || request.excluded_hosts.len() > MAX_TARGETS {
        return Err(invalid(format!("höchstens {MAX_TARGETS} Ziele")));
    }
    let targets = request
        .targets
        .iter()
        .map(|t| parse_target(t))
        .collect::<AppResult<Vec<_>>>()?;
    let v4 = targets.iter().any(|t| t.family == Family::V4);
    let v6 = targets.iter().any(|t| t.family == Family::V6);
    if v4 && v6 {
        return Err(invalid(
            "IPv4- und IPv6-Ziele lassen sich nicht in einem Nmap-Lauf mischen; bitte getrennt scannen",
        ));
    }
    Ok(targets)
}

/// Why a request counts as intrusive, in words; empty = it does not.
pub fn intrusive_reasons(request: &ScanRequest, addresses: u128) -> Vec<String> {
    let mut reasons = Vec::new();
    if matches!(
        request.timing,
        crate::models::scanner::TimingTemplate::T4 | crate::models::scanner::TimingTemplate::T5
    ) {
        reasons.push(format!("aggressives Timing {:?}", request.timing));
    }
    if request.scan_type.intrusive() {
        reasons.push(format!("Scan-Typ {}", request.scan_type.flag()));
    }
    if request.os_detection {
        reasons.push("OS-Erkennung".into());
    }
    if addresses > LARGE_NETWORK {
        reasons.push(format!("{addresses} Adressen (größer als /22)"));
    }
    if request
        .scripts
        .iter()
        .any(|s| crate::services::nse::is_intrusive(s))
    {
        reasons.push("NSE-Skripte der Kategorien intrusive/vuln/exploit/brute/dos".into());
    }
    reasons
}

/// `--script-args` keys: `http.useragent`, `smbdomain` …
fn check_script_arg(key: &str, value: &str) -> AppResult<()> {
    let key_ok = !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    // no `,`, `=`, quotes, braces, blanks or control characters: they would change the list
    let value_ok = value.len() <= 256
        && value.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/' | '@' | '%' | '+')
        });
    if key_ok && value_ok {
        Ok(())
    } else {
        Err(invalid(format!("ungültiges Skript-Argument: {key}")))
    }
}

/// Checks a request and builds the Nmap arguments, each a value of its own.
pub fn build_args(request: &ScanRequest) -> AppResult<Vec<String>> {
    build_args_checked(request, None)
}

/// Like [`build_args`], with script names checked against the local NSE catalog.
pub fn build_args_checked(
    request: &ScanRequest,
    catalog: Option<&NseCatalog>,
) -> AppResult<Vec<String>> {
    if !request.authorized_confirmed {
        return Err(invalid(
            "bitte bestätigen, dass Sie diese Netzwerke scannen dürfen",
        ));
    }
    let targets = check_targets(request)?;
    let v6 = targets.iter().any(|t| t.family == Family::V6);
    let addresses: u128 = targets.iter().map(|t| t.addresses).sum();
    if addresses > MAX_ADDRESSES {
        return Err(invalid(format!(
            "zu viele Adressen ({addresses}); höchstens {MAX_ADDRESSES} je Scan"
        )));
    }
    let excluded = request
        .excluded_hosts
        .iter()
        .map(|t| parse_target(t))
        .collect::<AppResult<Vec<_>>>()?;
    if excluded
        .iter()
        .any(|t| t.family == if v6 { Family::V4 } else { Family::V6 })
    {
        return Err(invalid(
            "ausgeschlossene Hosts müssen dieselbe IP-Version haben wie die Ziele",
        ));
    }
    let discovery = request.scan_type == ScanType::Discovery;
    if discovery
        && (request.port_range.is_some()
            || request.service_detection
            || request.os_detection
            || request.excluded_ports.is_some())
    {
        return Err(invalid(
            "Host Discovery prüft keine Ports: Portbereich, Service- und OS-Erkennung passen nicht dazu",
        ));
    }
    if request.scripts.len() > 32 {
        return Err(invalid("höchstens 32 NSE-Skripte je Scan"));
    }
    for script in &request.scripts {
        check_script_name(script)?;
        if script == "all" {
            return Err(invalid(
                "„all“ würde jedes NSE-Skript starten, auch Exploits",
            ));
        }
        if let Some(catalog) = catalog {
            nmap_scripts::check_known(catalog, script)?;
        }
    }
    if request.script_args.len() > 32 {
        return Err(invalid("höchstens 32 Skript-Argumente"));
    }
    for (key, value) in &request.script_args {
        check_script_arg(key, value)?;
    }
    let mut reasons = intrusive_reasons(request, addresses);
    if let Some(catalog) = catalog {
        let named: Vec<&str> = request
            .scripts
            .iter()
            .filter(|s| {
                nmap_scripts::intrusive(catalog, s) && !crate::services::nse::is_intrusive(s)
            })
            .map(String::as_str)
            .collect();
        if !named.is_empty() {
            reasons.push(format!("störende NSE-Skripte: {}", named.join(", ")));
        }
    }
    if !reasons.is_empty() && !request.intrusive_confirmed {
        return Err(invalid(format!(
            "potenziell störende Optionen bestätigen: {}",
            reasons.join(", ")
        )));
    }

    let mut args = vec![request.scan_type.flag().to_owned()];
    if v6 {
        args.push("-6".into());
    }
    if let Some(ports) = &request.port_range {
        args.push("-p".into());
        args.push(parse_ports(ports)?);
    }
    if request.service_detection {
        args.push("-sV".into());
    }
    if request.os_detection {
        args.push("-O".into());
        args.push("--osscan-limit".into());
    }
    args.push(request.timing.flag().into());
    if let Some(n) = request.max_parallelism {
        if !(1..=1024).contains(&n) {
            return Err(invalid("Parallelisierung zwischen 1 und 1024"));
        }
        args.push("--max-parallelism".into());
        args.push(n.to_string());
    }
    if let Some(secs) = request.host_timeout_secs {
        if !(1..=86_400).contains(&secs) {
            return Err(invalid("Host-Timeout zwischen 1 s und 24 h"));
        }
        args.push("--host-timeout".into());
        args.push(format!("{secs}s"));
    }
    if !excluded.is_empty() {
        args.push("--exclude".into());
        args.push(
            excluded
                .iter()
                .map(|t| t.text.as_str())
                .collect::<Vec<_>>()
                .join(","),
        );
    }
    if let Some(ports) = &request.excluded_ports {
        args.push("--exclude-ports".into());
        args.push(parse_ports(ports)?);
    }
    if !request.scripts.is_empty() {
        args.push(format!("--script={}", request.scripts.join(",")));
    }
    if !request.script_args.is_empty() {
        let list: Vec<String> = request
            .script_args
            .iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect();
        args.push(format!("--script-args={}", list.join(",")));
    }
    if request.traceroute {
        args.push("--traceroute".into());
    }
    // `-v`: stages (`<taskbegin>`) and every finished host, also those that are down, reach the
    // XML at once – the progress comes from them. `--stats-every` only reports with a terminal.
    for fixed in ["-v", "--stats-every", "2s", "--noninteractive", "-oX", "-"] {
        args.push(fixed.into());
    }
    args.extend(targets.into_iter().map(|t| t.text));
    Ok(args)
}

/// The target network a host belongs to: the first target range that holds it, else its /24.
pub fn segment_of(host: &ScanHost, targets: &[Target]) -> Option<String> {
    let value = if let Some(ip) = host
        .ip
        .as_deref()
        .and_then(|ip| ip.parse::<Ipv4Addr>().ok())
    {
        Some((u32::from(ip) as u128, Family::V4, ip.to_string()))
    } else {
        host.ipv6
            .as_deref()
            .and_then(|ip| ip.split('%').next())
            .and_then(|ip| ip.parse::<Ipv6Addr>().ok())
            .map(|ip| (u128::from(ip), Family::V6, ip.to_string()))
    };
    let (value, family, text) = value?;
    let held = targets.iter().find(|t| {
        t.family == family
            && t.addresses > 1
            && t.range.is_some_and(|(a, b)| a <= value && value <= b)
    });
    if let Some(target) = held {
        return Some(target.text.clone());
    }
    match family {
        Family::V4 => text.parse::<Ipv4Addr>().ok().map(|ip| {
            let o = ip.octets();
            format!("{}.{}.{}.0/24", o[0], o[1], o[2])
        }),
        _ => Some(text),
    }
}

/// Where the ARP table and the MAC vendor list come from; tests fix them.
#[derive(Clone)]
enum NeighborSource {
    /// The table of this computer, the vendor list next to the Nmap of the scan.
    System,
    Fixed {
        table: SystemTable,
        vendors: Option<Arc<VendorDb>>,
    },
}

struct Running {
    process_id: u64,
    progress: Option<ProcessProgress>,
    done: watch::Receiver<bool>,
    /// Hosts Nmap reported so far (online only), with temporary negative ids; the stored result
    /// replaces them at the end.
    hosts: Vec<ScanHost>,
}

impl Running {
    /// What a running scan has found so far, in the figures of its summary.
    fn apply(&self, summary: &mut ScanSummary) {
        summary.process_id = Some(self.process_id);
        summary.progress = self.progress.clone();
        summary.online_count = self.hosts.len() as u32;
        summary.open_port_count = self.hosts.iter().map(|h| h.open_port_count).sum();
    }

    /// Adds a host or replaces the earlier report of the same address (a `<hosthint>` by its
    /// `<host>` with the ports). Returns whether something changed.
    fn upsert(&mut self, mut host: ScanHost) -> bool {
        let key = host.key().map(str::to_owned);
        match self
            .hosts
            .iter_mut()
            .find(|h| h.key().map(str::to_owned) == key)
        {
            Some(old)
                if *old
                    == ScanHost {
                        id: old.id,
                        ..host.clone()
                    } =>
            {
                false
            }
            Some(old) => {
                host.id = old.id;
                *old = host;
                true
            }
            None => {
                host.id = -(self.hosts.len() as i64) - 1;
                self.hosts.push(host);
                true
            }
        }
    }
}

/// The online host of one `<host>` or `<hosthint>` block of Nmap's XML output, while the scan
/// still runs. A hint comes right after host discovery, the host after its port scan.
pub fn live_host(block: &str, targets: &[Target]) -> Option<ScanHost> {
    let block = block
        .replace("<hosthint>", "<host>")
        .replace("</hosthint>", "</host>");
    let run = nmap_xml::parse(&format!("<nmaprun>{block}</nmaprun>")).ok()?;
    let mut host = run.hosts.into_iter().find(|h| h.status == "up")?;
    host.key()?;
    host.segment = segment_of(&host, targets);
    Some(host)
}

struct Inner {
    storage: Arc<Storage>,
    processes: ProcessManager,
    tools: Option<ToolService>,
    events: EventLog,
    notifier: Arc<dyn Notifier>,
    data_dir: PathBuf,
    running: Mutex<HashMap<i64, Running>>,
    /// The NSE catalog and its folder, read once per Nmap.
    catalog: Mutex<Option<(Arc<NseCatalog>, Option<PathBuf>)>>,
    neighbors: Mutex<NeighborSource>,
}

impl Inner {
    fn running(&self) -> MutexGuard<'_, HashMap<i64, Running>> {
        self.running
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn summary(&self, id: i64) -> AppResult<ScanSummary> {
        let mut summary = self.storage.scan(id)?;
        if let Some(run) = self.running().get(&id) {
            run.apply(&mut summary);
        }
        Ok(summary)
    }

    fn announce(&self, id: i64) {
        if let Ok(summary) = self.summary(id) {
            if let Ok(value) = serde_json::to_value(&summary) {
                self.notifier.module_event(EVENT_SCANNER_UPDATED, value);
            }
        }
    }

    fn record(&self, event: NewEvent) {
        if let Err(e) = self.events.record(event) {
            log::warn!("scanner event not stored: {e}");
        }
    }
}

#[derive(Clone)]
pub struct ScannerService {
    inner: Arc<Inner>,
}

impl ScannerService {
    /// Scans marked running from an earlier start of the app are marked failed.
    pub fn new(
        storage: Arc<Storage>,
        processes: ProcessManager,
        tools: Option<ToolService>,
        events: EventLog,
        notifier: Arc<dyn Notifier>,
        data_dir: PathBuf,
    ) -> AppResult<Self> {
        storage.fail_running_scans("Die App wurde während des Scans beendet", now_ms())?;
        Ok(Self {
            inner: Arc::new(Inner {
                storage,
                processes,
                tools,
                events,
                notifier,
                data_dir,
                running: Mutex::new(HashMap::new()),
                catalog: Mutex::new(None),
                neighbors: Mutex::new(NeighborSource::System),
            }),
        })
    }

    /// Uses the scripts of this folder (tests; the app finds them next to Nmap).
    pub fn set_scripts_dir(&self, dir: Option<PathBuf>) {
        let catalog = dir
            .as_deref()
            .map(nmap_scripts::read_catalog)
            .unwrap_or(NseCatalog {
                scripts_dir: None,
                scripts: Vec::new(),
            });
        *self.catalog_slot() = Some((Arc::new(catalog), dir));
    }

    /// Uses this ARP table and vendor list instead of the system's (tests).
    pub fn set_neighbors(&self, table: SystemTable, vendors: Option<VendorDb>) {
        *self
            .inner
            .neighbors
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = NeighborSource::Fixed {
            table,
            vendors: vendors.map(Arc::new),
        };
    }

    fn catalog_slot(&self) -> MutexGuard<'_, Option<(Arc<NseCatalog>, Option<PathBuf>)>> {
        self.inner
            .catalog
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The NSE scripts of the installed Nmap (read once).
    pub async fn nse_catalog(&self) -> AppResult<Arc<NseCatalog>> {
        if let Some((catalog, _)) = self.catalog_slot().as_ref() {
            return Ok(catalog.clone());
        }
        let nmap = match &self.inner.tools {
            Some(tools) => tools
                .detect(ToolId::Nmap)
                .await?
                .executable_path
                .map(PathBuf::from),
            None => None,
        };
        let dir = tokio::task::spawn_blocking(move || {
            nmap_scripts::find_scripts_dir(&nmap_scripts::data_dir_candidates(nmap.as_deref()))
        })
        .await
        .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))?;
        let read_dir = dir.clone();
        let catalog = tokio::task::spawn_blocking(move || match read_dir {
            Some(d) => nmap_scripts::read_catalog(&d),
            None => NseCatalog {
                scripts_dir: None,
                scripts: Vec::new(),
            },
        })
        .await
        .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))?;
        let catalog = Arc::new(catalog);
        // a catalog without scripts is not kept: Nmap may be installed later
        if !catalog.scripts.is_empty() {
            *self.catalog_slot() = Some((catalog.clone(), dir));
        }
        Ok(catalog)
    }

    /// The source of a script of the catalog.
    pub async fn nse_source(&self, name: &str) -> AppResult<String> {
        let catalog = self.nse_catalog().await?;
        let dir = self
            .catalog_slot()
            .as_ref()
            .and_then(|(_, d)| d.clone())
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "kein NSE-Skriptordner gefunden"))?;
        let name = name.to_owned();
        tokio::task::spawn_blocking(move || nmap_scripts::source(&catalog, &dir, &name))
            .await
            .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))?
    }

    /// The catalog to check scripts against, when the request has any and one is known.
    async fn catalog_for(&self, request: &ScanRequest) -> Option<Arc<NseCatalog>> {
        if request.scripts.is_empty() {
            return None;
        }
        self.nse_catalog()
            .await
            .ok()
            .filter(|c| !c.scripts.is_empty())
    }

    pub fn profiles(&self) -> AppResult<Vec<ScanProfile>> {
        self.inner.storage.list_profiles()
    }

    pub fn save_profile(&self, draft: &ProfileDraft) -> AppResult<ScanProfile> {
        self.inner.storage.save_profile(draft)
    }

    pub fn delete_profile(&self, id: &str) -> AppResult<()> {
        self.inner.storage.delete_profile(id)
    }

    /// The chosen profiles as the JSON of an export file.
    pub fn export_profiles(&self, ids: &[String]) -> AppResult<String> {
        let profiles = ids
            .iter()
            .map(|id| self.inner.storage.profile(id))
            .collect::<AppResult<Vec<_>>>()?;
        Ok(nmap_profiles::export_json(&profiles))
    }

    /// Imports the profiles of a file's text; what is not safe is reported, not kept.
    pub fn import_profiles(&self, text: &str) -> AppResult<ProfileImport> {
        let (drafts, mut warnings) = nmap_profiles::parse_import(text)?;
        let mut imported = Vec::new();
        for draft in drafts {
            match self.inner.storage.save_profile(&draft) {
                Ok(p) => imported.push(p),
                Err(e) => warnings.push(format!("„{}“: {}", draft.name, e.message)),
            }
        }
        Ok(ProfileImport { imported, warnings })
    }

    /// Scan A against scan B.
    pub fn compare(&self, a: i64, b: i64) -> AppResult<ScanDiff> {
        let scan_a = self.inner.summary(a)?;
        let scan_b = self.inner.summary(b)?;
        let diff = nmap_diff::compare(
            &self.inner.storage.scan_hosts(a)?,
            &self.inner.storage.scan_hosts(b)?,
        );
        Ok(ScanDiff {
            scan_a,
            scan_b,
            added: diff.added,
            removed: diff.removed,
            changed: diff.changed,
            moved: diff.moved,
            unchanged: diff.unchanged,
        })
    }

    /// Checks the request, finds Nmap and starts the scan.
    pub async fn start(&self, request: ScanRequest) -> AppResult<ScanSummary> {
        let catalog = self.catalog_for(&request).await;
        build_args_checked(&request, catalog.as_deref())?;
        let tools = self
            .inner
            .tools
            .as_ref()
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "Nmap ist nicht eingerichtet"))?;
        let status = tools.detect(ToolId::Nmap).await?;
        let program = match (status.available, status.executable_path) {
            (true, Some(path)) => PathBuf::from(path),
            _ => {
                return Err(AppError::new(
                    ErrorCode::NotFound,
                    "Nmap ist nicht installiert oder nicht gefunden (Tools & Integrations)",
                ))
            }
        };
        self.start_checked(program, status.version, request, catalog.as_deref())
    }

    /// Starts a scan with a given Nmap executable. Must be called inside the Tokio runtime.
    pub fn start_with(
        &self,
        program: PathBuf,
        version: Option<String>,
        request: ScanRequest,
    ) -> AppResult<ScanSummary> {
        let catalog = self.catalog_slot().as_ref().map(|(c, _)| c.clone());
        let catalog = catalog.filter(|c| !c.scripts.is_empty() && !request.scripts.is_empty());
        self.start_checked(program, version, request, catalog.as_deref())
    }

    fn start_checked(
        &self,
        program: PathBuf,
        version: Option<String>,
        request: ScanRequest,
        catalog: Option<&NseCatalog>,
    ) -> AppResult<ScanSummary> {
        let args = build_args_checked(&request, catalog)?;
        let targets = check_targets(&request)?;
        let label = request
            .label
            .as_deref()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(|l| l.chars().take(120).collect::<String>())
            .unwrap_or_else(|| {
                let joined = request.targets.join(", ");
                format!("Nmap {}", joined.chars().take(80).collect::<String>())
            });
        let spec = ProcessSpec {
            tool: ToolId::Nmap.as_str().to_owned(),
            label: format!("Scan: {label}"),
            program: program.clone(),
            args,
            ..Default::default()
        };
        let started_at = now_ms();
        let id = self.inner.storage.insert_scan(
            &label,
            &request,
            &spec.command_line(),
            version.as_deref(),
            started_at,
        )?;
        let (tx, rx) = mpsc::unbounded_channel();
        let info = match self.inner.processes.spawn_observed(spec, Some(tx)) {
            Ok(info) => info,
            Err(e) => {
                let outcome = ScanOutcome {
                    status: ScanStatus::Failed,
                    finished_at: now_ms(),
                    host_count: 0,
                    nmap_version: None,
                    error: Some(e.message.clone()),
                    raw_xml: None,
                    raw_xml_path: None,
                };
                self.inner.storage.finish_scan(id, &outcome, &[])?;
                return Err(e);
            }
        };
        let (done_tx, done_rx) = watch::channel(false);
        self.inner.running().insert(
            id,
            Running {
                process_id: info.id,
                progress: None,
                done: done_rx,
                hosts: Vec::new(),
            },
        );
        let inner = self.inner.clone();
        tokio::spawn(async move {
            follow(inner, id, info.id, program, targets, rx).await;
            let _ = done_tx.send(true);
        });
        self.inner.announce(id);
        self.inner.summary(id)
    }

    /// Stops a running scan; a finished one stays as it is.
    pub fn stop(&self, id: i64) -> AppResult<()> {
        let process = self.inner.running().get(&id).map(|r| r.process_id);
        match process {
            Some(pid) => self.inner.processes.stop(pid),
            None => self.inner.storage.scan(id).map(|_| ()),
        }
    }

    /// Waits until a scan is stored completely (tests, shutdown).
    pub async fn wait(&self, id: i64) {
        let done = self.inner.running().get(&id).map(|r| r.done.clone());
        if let Some(mut done) = done {
            let _ = done.wait_for(|d| *d).await;
        }
    }

    pub fn list(&self, limit: u32, offset: u32) -> AppResult<Vec<ScanSummary>> {
        let mut scans = self.inner.storage.list_scans(limit, offset)?;
        let running = self.inner.running();
        for scan in &mut scans {
            if let Some(run) = running.get(&scan.id) {
                run.apply(scan);
            }
        }
        Ok(scans)
    }

    /// A scan with its hosts; while it runs, the hosts Nmap reported so far.
    pub fn detail(&self, id: i64) -> AppResult<ScanDetail> {
        let summary = self.inner.summary(id)?;
        let live = self.inner.running().get(&id).map(|r| r.hosts.clone());
        let hosts = match live {
            Some(hosts) => hosts,
            None => self.inner.storage.scan_hosts(id)?,
        };
        Ok(ScanDetail { summary, hosts })
    }

    /// The raw XML, at most [`MAX_RAW_XML_VIEW`] bytes of it.
    pub fn raw_xml(&self, id: i64) -> AppResult<String> {
        let (inline, path) = self.inner.storage.scan_raw(id)?;
        if let Some(text) = inline {
            return Ok(text);
        }
        let Some(relative) = path else {
            return Ok(String::new());
        };
        let path = self.xml_path(&relative)?;
        let file = std::fs::File::open(&path).map_err(|e| AppError::from_io(&e, &path))?;
        let mut bytes = Vec::new();
        file.take(MAX_RAW_XML_VIEW as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| AppError::from_io(&e, &path))?;
        let cut = bytes.len() > MAX_RAW_XML_VIEW;
        bytes.truncate(MAX_RAW_XML_VIEW);
        let mut text = String::from_utf8_lossy(&bytes).into_owned();
        if cut {
            text.push_str(
                "\n<!-- … gekürzt: die vollständige Datei liegt im App-Datenordner -->\n",
            );
        }
        Ok(text)
    }

    /// Deletes a scan, its hosts, ports and XML file. A running scan is stopped first.
    pub async fn delete(&self, id: i64) -> AppResult<()> {
        if self.inner.running().contains_key(&id) {
            self.stop(id)?;
            self.wait(id).await;
        }
        if let Some(relative) = self.inner.storage.delete_scan(id)? {
            let path = self.xml_path(&relative)?;
            if let Err(e) = std::fs::remove_file(&path) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(AppError::from_io(&e, &path));
                }
            }
        }
        Ok(())
    }

    /// A stored relative path inside the data folder; nothing outside of it.
    fn xml_path(&self, relative: &str) -> AppResult<PathBuf> {
        let rel = Path::new(relative);
        if rel.is_absolute()
            || rel
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            return Err(invalid("ungültiger Pfad der Scan-Datei"));
        }
        Ok(self.inner.data_dir.join(rel))
    }
}

/// Collects the lines of one host block; at its end the host is shown in the running scan.
/// Returns whether the running scan's hosts changed.
fn follow_block(
    inner: &Inner,
    id: i64,
    block: &mut Option<String>,
    text: &str,
    targets: &[Target],
) -> bool {
    let trimmed = text.trim_start();
    if block.is_none()
        && (trimmed.starts_with("<hosthint>")
            || trimmed.starts_with("<host ")
            || trimmed.starts_with("<host>"))
    {
        *block = Some(String::new());
    }
    let Some(collected) = block.as_mut() else {
        return false;
    };
    if collected.len() + text.len() < MAX_LIVE_BLOCK {
        collected.push_str(text);
        collected.push('\n');
    }
    if !(text.contains("</host>") || text.contains("</hosthint>")) {
        return false;
    }
    let done = block.take().unwrap_or_default();
    let Some(host) = live_host(&done, targets) else {
        return false;
    };
    inner
        .running()
        .get_mut(&id)
        .is_some_and(|run| run.upsert(host))
}

/// Reads the output of a running scan to its end and stores the result.
async fn follow(
    inner: Arc<Inner>,
    id: i64,
    process_id: u64,
    program: PathBuf,
    targets: Vec<Target>,
    mut rx: mpsc::UnboundedReceiver<crate::models::OutputLine>,
) {
    let dir = inner.data_dir.join("scans");
    let part = dir.join(format!("{id}.xml.part"));
    let mut file = std::fs::create_dir_all(&dir)
        .and_then(|_| std::fs::File::create(&part))
        .map(std::io::BufWriter::new)
        .map_err(|e| log::warn!("scan {id}: XML file not created: {e}"))
        .ok();
    let mut written: u64 = 0;
    let mut cut = false;
    let total: u128 = targets.iter().map(|t| t.addresses).sum();
    let mut hosts_done: u128 = 0;
    let mut stage: Option<String> = None;
    let mut stderr: VecDeque<String> = VecDeque::new();
    // the `<host>`/`<hosthint>` block being read, to show its host before the scan ends
    let mut block: Option<String> = None;
    while let Some(line) = rx.recv().await {
        if line.stream == OutputStream::Stdout
            && follow_block(&inner, id, &mut block, &line.text, &targets)
        {
            inner.announce(id);
        }
        let mut update = nmap_xml::parse_progress(&line.text);
        if update.as_ref().is_some_and(|p| p.percent.is_none()) {
            stage = update.as_ref().and_then(|p| p.message.clone());
            update = None;
        }
        let host_done = line.stream == OutputStream::Stdout
            && (line.text.starts_with("<host ") || line.text.starts_with("<host>"));
        if host_done {
            hosts_done += 1;
        }
        if update.is_none() && (host_done || stage.is_some()) {
            update = Some(ProcessProgress {
                percent: (total > 1)
                    .then(|| (hosts_done.min(total) as f32 / total as f32 * 100.0).min(100.0)),
                message: match (&stage, total > 1) {
                    (Some(s), true) => Some(format!("{s} · {hosts_done}/{total} Hosts")),
                    (Some(s), false) => Some(s.clone()),
                    (None, _) => Some(format!("{hosts_done}/{total} Hosts")),
                },
                eta_secs: None,
            });
        }
        if let Some(progress) = update {
            let changed = {
                let mut running = inner.running();
                match running.get_mut(&id) {
                    Some(run) if run.progress.as_ref() != Some(&progress) => {
                        run.progress = Some(progress.clone());
                        true
                    }
                    _ => false,
                }
            };
            if changed {
                let _ = inner.processes.set_progress(process_id, Some(progress));
                inner.announce(id);
            }
        }
        match line.stream {
            OutputStream::Stdout => {
                if written + line.text.len() as u64 + 1 > MAX_XML_BYTES {
                    cut = true;
                    continue;
                }
                if let Some(f) = file.as_mut() {
                    if f.write_all(line.text.as_bytes())
                        .and_then(|_| f.write_all(b"\n"))
                        .is_ok()
                    {
                        written += line.text.len() as u64 + 1;
                    }
                }
            }
            OutputStream::Stderr => {
                stderr.push_back(line.text);
                if stderr.len() > 40 {
                    stderr.pop_front();
                }
            }
        }
    }
    if let Some(mut f) = file.take() {
        let _ = f.flush();
    }
    let info = inner.processes.wait(process_id).await;
    let (table, vendors) = arp_table(&inner, &program, &targets).await;
    let live = inner
        .running()
        .get(&id)
        .map(|r| r.hosts.clone())
        .unwrap_or_default();
    let stderr_text = stderr.into_iter().collect::<Vec<_>>().join("\n");
    let (inner2, part2) = (inner.clone(), part.clone());
    let stored = tokio::task::spawn_blocking(move || {
        let arp = ArpTable {
            table: &table,
            vendors: vendors.as_deref(),
            live: &live,
        };
        store_result(&inner2, id, &part2, info, &stderr_text, cut, &targets, arp)
    })
    .await;
    match stored {
        Ok(Ok(())) => {}
        Ok(Err(e)) => log::warn!("scan {id} could not be stored: {e}"),
        Err(e) => log::warn!("scan {id}: storing task failed: {e}"),
    }
    inner.running().remove(&id);
    inner.announce(id);
}

/// The ARP table of this computer and Nmap's vendor list, read after an IPv4 scan. The vendor list
/// is only read when the table has entries.
async fn arp_table(
    inner: &Inner,
    program: &Path,
    targets: &[Target],
) -> (SystemTable, Option<Arc<VendorDb>>) {
    if targets.iter().all(|t| t.family == Family::V6) {
        return (SystemTable::default(), None);
    }
    let source = inner
        .neighbors
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    match source {
        NeighborSource::Fixed { table, vendors } => (table, vendors),
        NeighborSource::System => {
            let table = neighbors::read_system(&inner.processes).await;
            if table.neighbors.is_empty() {
                return (table, None);
            }
            let program = program.to_path_buf();
            let vendors = tokio::task::spawn_blocking(move || {
                VendorDb::find(&nmap_scripts::data_dir_candidates(Some(&program)))
            })
            .await
            .ok()
            .flatten()
            .map(Arc::new);
            (table, vendors)
        }
    }
}

/// Shown with a finished scan when macOS hid the ARP table from the app.
const LOCAL_NETWORK_HINT: &str = "macOS hat der App die MAC-Adressen im lokalen Netz nicht \
    gezeigt, deshalb fehlen MAC und Hersteller, womöglich auch Geräte. Abhilfe: \
    Systemeinstellungen → Datenschutz & Sicherheit → Lokales Netzwerk → Network Commander \
    einschalten (im Entwicklungsmodus das Terminal bzw. die IDE, aus der die App läuft) und \
    erneut scannen.";

/// What [`neighbors::enrich`] adds to the hosts of a scan.
struct ArpTable<'a> {
    table: &'a SystemTable,
    vendors: Option<&'a VendorDb>,
    /// The hosts shown while the scan ran: a stopped scan keeps those whose port scan did not end.
    live: &'a [ScanHost],
}

#[allow(clippy::too_many_arguments)]
fn store_result(
    inner: &Inner,
    id: i64,
    part: &Path,
    info: AppResult<crate::models::ProcessInfo>,
    stderr: &str,
    cut: bool,
    targets: &[Target],
    arp: ArpTable<'_>,
) -> AppResult<()> {
    let xml = std::fs::read(part)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    let parsed = if xml.trim().is_empty() {
        Err(invalid("Nmap hat kein XML ausgegeben"))
    } else {
        nmap_xml::parse(&xml)
    };
    let info = info.ok();
    let stopped = info
        .as_ref()
        .is_some_and(|i| i.state == ProcessState::Stopped);
    let exit_ok = info
        .as_ref()
        .is_some_and(|i| i.state == ProcessState::Exited && i.exit_code == Some(0));
    let mut hosts: Vec<ScanHost> = parsed.as_ref().map(|r| r.hosts.clone()).unwrap_or_default();
    if stopped {
        for host in arp.live {
            if !hosts
                .iter()
                .any(|h| h.key().is_some() && h.key() == host.key())
            {
                hosts.push(ScanHost {
                    id: 0,
                    ..host.clone()
                });
            }
        }
    }
    let enriched = neighbors::enrich(&mut hosts, &arp.table.neighbors, arp.vendors);
    if enriched != neighbors::Enriched::default() {
        log::info!(
            "scan {id}: ARP table added {} MAC addresses and {} hosts",
            enriched.macs,
            enriched.hosts
        );
    }
    for host in &mut hosts {
        host.segment = segment_of(host, targets);
    }
    let run_error = parsed.as_ref().ok().and_then(|r| r.error.clone());
    let (status, error) = if stopped {
        (ScanStatus::Stopped, None)
    } else if exit_ok && parsed.is_ok() && run_error.is_none() {
        // Nmap did no ARP itself (no rights): what the table would have added is missing
        let without_mac = hosts.iter().all(|h| h.mac.is_none());
        let note = if cut {
            Some("Die XML-Ausgabe war zu groß und wurde gekürzt".to_owned())
        } else if arp.table.hidden && without_mac {
            Some(LOCAL_NETWORK_HINT.to_owned())
        } else {
            None
        };
        (ScanStatus::Finished, note)
    } else {
        let message = nmap_xml::privilege_hint(stderr)
            .or(run_error)
            .or_else(|| {
                let tail: Vec<&str> = stderr.lines().rev().take(6).collect();
                (!tail.is_empty()).then(|| tail.into_iter().rev().collect::<Vec<_>>().join("\n"))
            })
            .or_else(|| parsed.as_ref().err().map(|e| e.message.clone()))
            .or_else(|| {
                info.as_ref()
                    .map(|i| format!("Nmap endete mit Code {:?}", i.exit_code))
            })
            .unwrap_or_else(|| "Nmap ist fehlgeschlagen".into());
        (ScanStatus::Failed, Some(message))
    };
    let host_count = parsed
        .as_ref()
        .ok()
        .and_then(|r| r.total)
        .unwrap_or(hosts.len() as u32);
    let size = xml.len();
    let (raw_xml, raw_xml_path) = if size == 0 {
        let _ = std::fs::remove_file(part);
        (None, None)
    } else if size <= INLINE_XML_BYTES {
        let _ = std::fs::remove_file(part);
        (Some(xml), None)
    } else {
        let name = format!("{id}.xml");
        let target = part.with_file_name(&name);
        std::fs::rename(part, &target).map_err(|e| AppError::from_io(&e, &target))?;
        (None, Some(format!("scans/{name}")))
    };
    let outcome = ScanOutcome {
        status,
        finished_at: now_ms(),
        host_count,
        nmap_version: parsed.as_ref().ok().and_then(|r| r.version.clone()),
        error: error.clone(),
        raw_xml,
        raw_xml_path,
    };
    inner.storage.finish_scan(id, &outcome, &hosts)?;
    let summary = inner.storage.scan(id)?;
    let up: Vec<&ScanHost> = hosts.iter().filter(|h| h.status == "up").collect();
    match status {
        ScanStatus::Finished => inner.record(NewEvent {
            kind: "scan_finished",
            severity: Severity::Success,
            title: format!(
                "Scan abgeschlossen: {} Hosts online, {} offene Ports",
                summary.online_count, summary.open_port_count
            ),
            detail: Some(summary.label.clone()),
            source: "nmap".into(),
        }),
        ScanStatus::Stopped => inner.record(NewEvent {
            kind: "scan_stopped",
            severity: Severity::Info,
            title: format!("Scan abgebrochen: {}", summary.label),
            detail: None,
            source: "nmap".into(),
        }),
        _ => inner.record(NewEvent {
            kind: "scan_failed",
            severity: Severity::Error,
            title: format!("Scan fehlgeschlagen: {}", summary.label),
            detail: error,
            source: "nmap".into(),
        }),
    }
    if status == ScanStatus::Finished {
        if let Some(previous) = inner.storage.previous_scan_of_targets(id)? {
            let diff = nmap_diff::compare(
                &inner.storage.scan_hosts(previous)?,
                &inner.storage.scan_hosts(id)?,
            );
            record_changes(inner, &summary.label, &diff);
            if let Err(e) = inner.storage.record_network_changes(previous, id, &diff) {
                log::warn!("network changes of scan {id} not stored: {e}");
            }
        }
    }
    let keys: Vec<String> = up
        .iter()
        .filter_map(|h| h.key())
        .map(str::to_owned)
        .collect();
    let known = inner.storage.known_ips(&keys, id)?;
    let new: Vec<&ScanHost> = up
        .into_iter()
        .filter(|h| h.key().is_some_and(|k| !known.contains(k)))
        .collect();
    if new.len() > MAX_DEVICE_EVENTS {
        inner.record(NewEvent {
            kind: "device_discovered",
            severity: Severity::Info,
            title: format!("{} neue Geräte entdeckt", new.len()),
            detail: Some(summary.label.clone()),
            source: "nmap".into(),
        });
    } else {
        for host in new {
            let key = host.key().unwrap_or_default();
            inner.record(NewEvent {
                kind: "device_discovered",
                severity: Severity::Info,
                title: match &host.hostname {
                    Some(name) => format!("Neues Gerät: {key} ({name})"),
                    None => format!("Neues Gerät: {key}"),
                },
                detail: host.vendor.clone(),
                source: "nmap".into(),
            });
        }
    }
    Ok(())
}

/// Events for what changed since the last scan of the same targets: opened and closed ports,
/// hosts that no longer answer. Many of one kind are reported together.
fn record_changes(inner: &Inner, label: &str, diff: &nmap_diff::HostDiff) {
    let mut opened = Vec::new();
    let mut closed = Vec::new();
    for change in &diff.changed {
        for p in &change.opened {
            opened.push(format!("{}:{}/{}", change.host.key, p.port, p.protocol));
        }
        for p in &change.closed {
            closed.push(format!("{}:{}/{}", change.host.key, p.port, p.protocol));
        }
    }
    let offline: Vec<String> = diff.removed.iter().map(|h| h.key.clone()).collect();
    let groups: [(&'static str, Severity, &str, Vec<String>); 3] = [
        ("port_opened", Severity::Warning, "Port geöffnet", opened),
        ("port_closed", Severity::Info, "Port geschlossen", closed),
        (
            "device_offline",
            Severity::Warning,
            "Gerät nicht mehr erreichbar",
            offline,
        ),
    ];
    for (kind, severity, what, items) in groups {
        if items.is_empty() {
            continue;
        }
        if items.len() > MAX_DEVICE_EVENTS {
            inner.record(NewEvent {
                kind,
                severity,
                title: format!("{what}: {} seit dem letzten Scan", items.len()),
                detail: Some(format!(
                    "{label}: {}",
                    items.join(", ").chars().take(500).collect::<String>()
                )),
                source: "nmap".into(),
            });
        } else {
            for item in items {
                inner.record(NewEvent {
                    kind,
                    severity,
                    title: format!("{what}: {item}"),
                    detail: Some(label.to_owned()),
                    source: "nmap".into(),
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::scanner::TimingTemplate;

    pub fn request(targets: &[&str]) -> ScanRequest {
        ScanRequest {
            label: None,
            targets: targets.iter().map(|t| (*t).to_owned()).collect(),
            scan_type: ScanType::TcpConnect,
            port_range: None,
            service_detection: false,
            os_detection: false,
            timing: TimingTemplate::T3,
            max_parallelism: None,
            host_timeout_secs: None,
            excluded_hosts: vec![],
            excluded_ports: None,
            scripts: vec![],
            script_args: Default::default(),
            traceroute: false,
            authorized_confirmed: true,
            intrusive_confirmed: false,
        }
    }

    #[test]
    fn accepts_addresses_networks_ranges_and_names() {
        let t = parse_target("192.168.1.0/24").unwrap();
        assert_eq!((t.family, t.addresses), (Family::V4, 256));
        assert_eq!(parse_target("10.0.0.5").unwrap().addresses, 1);
        assert_eq!(parse_target("10.0.0.10-20").unwrap().addresses, 11);
        assert_eq!(parse_target("fe80::1").unwrap().family, Family::V6);
        assert_eq!(parse_target("fe80::1%en0").unwrap().family, Family::V6);
        assert_eq!(parse_target("2001:db8::/120").unwrap().addresses, 256);
        assert_eq!(
            parse_target("router.fritz.box").unwrap().family,
            Family::Name
        );
        assert_eq!(
            parse_target("  scanme.nmap.org ").unwrap().text,
            "scanme.nmap.org"
        );
    }

    #[test]
    fn refuses_anything_that_could_be_an_option_or_a_command() {
        for bad in [
            "-oN /tmp/x",
            "-iL",
            "--script=x",
            "127.0.0.1; id",
            "$(id)",
            "`id`",
            "a b",
            "127.0.0.1\n-oN",
            "host,other",
            "10.0.0.1/7",
            "10.0.0.0/33",
            "10.0.0.20-10",
            "10.0.0.1-300",
            "999.1.1.1",
            "1.2.3",
            "fe80::/64",
            "fe80::1%",
            "-host",
            "host-",
            "",
            "ä.example",
            "a..b",
            "../etc/passwd",
        ] {
            assert!(parse_target(bad).is_err(), "{bad:?} must be refused");
        }
    }

    #[test]
    fn checks_port_lists() {
        for good in [
            "80",
            "80,443,8000-8100",
            "1-1024",
            "T:80,U:53",
            "S:1-10,T:22",
        ] {
            assert_eq!(parse_ports(good).unwrap(), good);
        }
        for bad in [
            "", "0", "65536", "80-", "-80", "100-10", "X:80", "80;id", "80 443", "-oN", "1-2-3",
            "999999",
        ] {
            assert!(parse_ports(bad).is_err(), "{bad:?} must be refused");
        }
    }

    #[test]
    fn builds_one_argument_per_value_with_xml_and_progress() {
        let mut r = request(&["192.168.1.0/24"]);
        r.port_range = Some("22,80,443".into());
        r.service_detection = true;
        r.max_parallelism = Some(10);
        r.host_timeout_secs = Some(30);
        r.excluded_hosts = vec!["192.168.1.1".into()];
        r.excluded_ports = Some("23".into());
        assert_eq!(
            build_args(&r).unwrap(),
            [
                "-sT",
                "-p",
                "22,80,443",
                "-sV",
                "-T3",
                "--max-parallelism",
                "10",
                "--host-timeout",
                "30s",
                "--exclude",
                "192.168.1.1",
                "--exclude-ports",
                "23",
                "-v",
                "--stats-every",
                "2s",
                "--noninteractive",
                "-oX",
                "-",
                "192.168.1.0/24"
            ]
        );
    }

    #[test]
    fn ipv6_targets_get_dash_6_and_cannot_be_mixed() {
        let args = build_args(&request(&["fe80::1"])).unwrap();
        assert_eq!(&args[..2], ["-sT", "-6"]);
        assert!(build_args(&request(&["fe80::1", "10.0.0.1"])).is_err());
        let mut r = request(&["10.0.0.1"]);
        r.excluded_hosts = vec!["fe80::2".into()];
        assert!(build_args(&r).is_err());
    }

    #[test]
    fn requires_the_confirmations() {
        let mut r = request(&["127.0.0.1"]);
        r.authorized_confirmed = false;
        assert_eq!(build_args(&r).unwrap_err().code, ErrorCode::InvalidInput);

        for change in [
            |r: &mut ScanRequest| r.timing = TimingTemplate::T4,
            |r: &mut ScanRequest| r.scan_type = ScanType::Udp,
            |r: &mut ScanRequest| r.scan_type = ScanType::Xmas,
            |r: &mut ScanRequest| r.os_detection = true,
            |r: &mut ScanRequest| r.targets = vec!["10.0.0.0/21".into()],
        ] {
            let mut r = request(&["127.0.0.1"]);
            change(&mut r);
            assert!(build_args(&r).is_err(), "{r:?} needs a confirmation");
            r.intrusive_confirmed = true;
            assert!(build_args(&r).is_ok(), "{r:?} confirmed");
        }
        // a /22 is still fine
        assert!(build_args(&request(&["10.0.0.0/22"])).is_ok());
        let mut huge = request(&["10.0.0.0/16", "10.1.0.0/24"]);
        huge.intrusive_confirmed = true;
        assert!(build_args(&huge).is_err(), "more than a /16");
    }

    #[test]
    fn script_args_and_names_are_checked() {
        let mut r = request(&["127.0.0.1"]);
        r.scripts = vec!["http-title".into(), "default".into()];
        r.script_args
            .insert("http-title.url".into(), "/admin".into());
        let args = build_args(&r).unwrap();
        assert!(args.contains(&"--script=http-title,default".to_owned()));
        assert!(args.contains(&"--script-args=http-title.url=/admin".to_owned()));
        for (k, v) in [
            ("a,b", "1"),
            ("k", "x,y"),
            ("k", "a=b"),
            ("k", "\"q\""),
            ("k", "a b"),
            ("", "1"),
        ] {
            let mut bad = r.clone();
            bad.script_args = [(k.to_owned(), v.to_owned())].into();
            assert!(build_args(&bad).is_err(), "{k}={v}");
        }
        for name in ["/tmp/evil.nse", "../x", "all", "Http"] {
            let mut bad = r.clone();
            bad.scripts = vec![name.into()];
            assert!(build_args(&bad).is_err(), "{name}");
        }
        r.scripts = vec!["vuln".into()];
        r.script_args.clear();
        assert!(build_args(&r).is_err(), "vuln needs the confirmation");
    }

    #[test]
    fn the_catalog_decides_which_scripts_exist_and_disturb() {
        let catalog = NseCatalog {
            scripts_dir: None,
            scripts: vec![
                crate::models::scanner::NseScript {
                    name: "http-title".into(),
                    categories: vec!["default".into(), "safe".into()],
                    description: None,
                },
                crate::models::scanner::NseScript {
                    name: "ftp-brute".into(),
                    categories: vec!["brute".into(), "intrusive".into()],
                    description: None,
                },
            ],
        };
        let mut r = request(&["127.0.0.1"]);
        r.scripts = vec!["http-title".into(), "safe".into()];
        assert!(build_args_checked(&r, Some(&catalog)).is_ok());
        r.scripts = vec!["made-up".into()];
        assert!(build_args_checked(&r, Some(&catalog)).is_err());
        r.scripts = vec!["ftp-brute".into()];
        assert!(build_args_checked(&r, Some(&catalog)).is_err());
        r.intrusive_confirmed = true;
        assert!(build_args_checked(&r, Some(&catalog)).is_ok());
    }

    #[test]
    fn discovery_takes_no_port_options() {
        let mut r = request(&["192.168.0.0/24"]);
        r.scan_type = ScanType::Discovery;
        assert_eq!(build_args(&r).unwrap()[0], "-sn");
        r.port_range = Some("80".into());
        assert!(build_args(&r).is_err());
    }

    #[test]
    fn marks_what_needs_privileges() {
        let mut r = request(&["127.0.0.1"]);
        assert!(!needs_privileges(&r));
        r.scan_type = ScanType::TcpSyn;
        assert!(needs_privileges(&r));
        r.scan_type = ScanType::Discovery;
        r.os_detection = true;
        assert!(needs_privileges(&r));
    }

    #[test]
    fn reads_a_live_host_from_a_hint_or_a_host_block() {
        let targets = vec![parse_target("127.0.0.0/30").unwrap()];
        let hint = "<hosthint><status state=\"up\" reason=\"unknown-response\" reason_ttl=\"0\"/>\n\
            <address addr=\"127.0.0.1\" addrtype=\"ipv4\"/>\n<hostnames>\n</hostnames>\n</hosthint>\n";
        let host = live_host(hint, &targets).unwrap();
        assert_eq!(host.ip.as_deref(), Some("127.0.0.1"));
        assert_eq!(host.segment.as_deref(), Some("127.0.0.0/30"));
        let full = "<host starttime=\"1\" endtime=\"2\"><status state=\"up\" reason=\"conn-refused\" reason_ttl=\"0\"/>\n\
            <address addr=\"127.0.0.1\" addrtype=\"ipv4\"/>\n<ports><port protocol=\"tcp\" portid=\"22\">\
            <state state=\"open\" reason=\"syn-ack\" reason_ttl=\"0\"/><service name=\"ssh\"/></port>\n\
            </ports>\n</host>\n";
        let host = live_host(full, &targets).unwrap();
        assert_eq!(host.open_port_count, 1);
        let down = "<host><status state=\"down\" reason=\"no-response\" reason_ttl=\"0\"/>\n\
            <address addr=\"127.0.0.2\" addrtype=\"ipv4\"/>\n</host>\n";
        assert!(live_host(down, &targets).is_none());
        assert!(live_host("<host><status state=\"up\"", &targets).is_none());

        let mut run = Running {
            process_id: 1,
            progress: None,
            done: watch::channel(false).1,
            hosts: Vec::new(),
        };
        assert!(run.upsert(live_host(hint, &targets).unwrap()));
        assert!(!run.upsert(live_host(hint, &targets).unwrap()));
        assert!(run.upsert(live_host(full, &targets).unwrap()));
        assert_eq!(run.hosts.len(), 1);
        assert_eq!(run.hosts[0].id, -1);
        assert_eq!(run.hosts[0].open_port_count, 1);
    }

    #[test]
    fn finds_the_segment_of_a_host() {
        let targets = vec![parse_target("192.168.1.0/24").unwrap()];
        let mut host = crate::services::nmap_xml::parse(include_str!(
            "../../tests/fixtures/nmap/lan-os-udp.xml"
        ))
        .unwrap()
        .hosts
        .remove(0);
        assert_eq!(
            segment_of(&host, &targets).as_deref(),
            Some("192.168.1.0/24")
        );
        host.ip = Some("10.1.2.3".into());
        assert_eq!(segment_of(&host, &targets).as_deref(), Some("10.1.2.0/24"));
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use crate::services::testing::Recorder;
        use std::os::unix::fs::PermissionsExt;

        fn fake_nmap(dir: &Path, body: &str) -> PathBuf {
            let path = dir.join("nmap");
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        fn service(dir: &Path) -> (ScannerService, Arc<Recorder>, Arc<Storage>) {
            let recorder = Arc::new(Recorder::default());
            let storage = Arc::new(Storage::open_in_memory().unwrap());
            let processes = ProcessManager::new(recorder.clone());
            let events = EventLog::new(storage.clone(), recorder.clone());
            let service = ScannerService::new(
                storage.clone(),
                processes,
                None,
                events,
                recorder.clone(),
                dir.to_path_buf(),
            )
            .unwrap();
            // the ARP table of the machine running the tests must not change the results
            service.set_neighbors(SystemTable::default(), None);
            (service, recorder, storage)
        }

        fn fixture(name: &str) -> PathBuf {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/nmap")
                .join(name)
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn runs_a_scan_stores_it_and_reports_progress_and_events() {
            let dir = tempfile::tempdir().unwrap();
            let script = format!(
                "echo '<taskprogress task=\"Connect Scan\" time=\"1\" percent=\"40.00\" remaining=\"3\"/>'\ncat '{}'",
                fixture("lan-os-udp.xml").display()
            );
            let nmap = fake_nmap(dir.path(), &script);
            let (service, recorder, _) = service(dir.path());
            let started = service
                .start_with(nmap, Some("7.98".into()), request(&["192.168.1.0/30"]))
                .unwrap();
            assert_eq!(started.status, ScanStatus::Running);
            assert!(started.process_id.is_some());
            service.wait(started.id).await;

            let detail = service.detail(started.id).unwrap();
            assert_eq!(
                detail.summary.status,
                ScanStatus::Finished,
                "{:?}",
                detail.summary.error
            );
            assert_eq!(detail.summary.online_count, 2);
            assert_eq!(detail.summary.host_count, 4);
            assert_eq!(detail.hosts.len(), 2);
            assert_eq!(detail.hosts[0].segment.as_deref(), Some("192.168.1.0/30"));
            assert!(detail.summary.process_id.is_none());
            assert!(service.raw_xml(started.id).unwrap().contains("<nmaprun"));
            assert!(!dir
                .path()
                .join("scans")
                .join(format!("{}.xml.part", started.id))
                .exists());

            // The scan's own updates carry the progress. The process states may not: the fake
            // Nmap can end before the scan reads the line, and `set_progress` ignores a finished
            // process (that is right, but made this test flaky on slow CI runners).
            let progress_seen = recorder
                .module_events
                .lock()
                .unwrap()
                .iter()
                .filter(|(name, _)| *name == EVENT_SCANNER_UPDATED)
                .any(|(_, summary)| summary["progress"]["percent"].as_f64() == Some(40.0));
            assert!(progress_seen);
            let updates = recorder
                .module_events
                .lock()
                .unwrap()
                .iter()
                .filter(|(name, _)| *name == EVENT_SCANNER_UPDATED)
                .count();
            assert!(updates >= 2);
            let kinds: Vec<String> = recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .map(|e| e.kind.clone())
                .collect();
            assert!(kinds.contains(&"scan_finished".to_owned()));
            assert_eq!(
                kinds.iter().filter(|k| *k == "device_discovered").count(),
                2
            );

            // the same devices again are not new
            let nmap = fake_nmap(
                dir.path(),
                &format!("cat '{}'", fixture("lan-os-udp.xml").display()),
            );
            let again = service
                .start_with(nmap, None, request(&["192.168.1.0/30"]))
                .unwrap();
            service.wait(again.id).await;
            let discovered = recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .filter(|e| e.kind == "device_discovered")
                .count();
            assert_eq!(discovered, 2);
            assert_eq!(service.list(10, 0).unwrap().len(), 2);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_second_scan_reports_changes_and_compares() {
            let dir = tempfile::tempdir().unwrap();
            let xml = std::fs::read_to_string(fixture("lan-os-udp.xml")).unwrap();
            let later = xml
                .replace(
                    "portid=\"4433\"><state state=\"open\"",
                    "portid=\"4433\"><state state=\"closed\"",
                )
                .replace(
                    "<host starttime=\"1795822500\" endtime=\"1795822510\"><status state=\"up\"",
                    "<host starttime=\"1795822500\" endtime=\"1795822510\"><status state=\"down\"",
                );
            let first = dir.path().join("first.xml");
            let second = dir.path().join("second.xml");
            std::fs::write(&first, &xml).unwrap();
            std::fs::write(&second, later).unwrap();
            let (service, recorder, _) = service(dir.path());
            let a = service
                .start_with(
                    fake_nmap(dir.path(), &format!("cat '{}'", first.display())),
                    None,
                    request(&["192.168.1.0/30"]),
                )
                .unwrap();
            service.wait(a.id).await;
            let b = service
                .start_with(
                    fake_nmap(dir.path(), &format!("cat '{}'", second.display())),
                    None,
                    request(&["192.168.1.0/30"]),
                )
                .unwrap();
            service.wait(b.id).await;
            let kinds: Vec<String> = recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .map(|e| e.kind.clone())
                .collect();
            assert!(kinds.contains(&"port_closed".to_owned()), "{kinds:?}");
            assert!(kinds.contains(&"device_offline".to_owned()), "{kinds:?}");
            let diff = service.compare(a.id, b.id).unwrap();
            assert_eq!(diff.removed.len(), 1);
            assert_eq!(diff.changed[0].closed[0].port, 4433);
            // hops and scripts come back from their own tables
            let hosts = service.detail(b.id).unwrap().hosts;
            assert_eq!(hosts[0].trace.len(), 1);
            assert_eq!(hosts[0].scripts[0].id, "smb-os-discovery");
            assert!(hosts[0]
                .ports
                .iter()
                .any(|p| p.scripts.iter().any(|s| s.id == "ssl-cert")));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn the_arp_table_adds_macs_vendors_and_silent_devices() {
            let dir = tempfile::tempdir().unwrap();
            let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<nmaprun scanner="nmap" args="nmap -sn -v -oX - 192.168.178.0/30" start="1795822316" version="7.993" xmloutputversion="1.05">
<host><status state="up" reason="conn-refused" reason_ttl="0"/>
<address addr="192.168.178.1" addrtype="ipv4"/>
</host>
<host><status state="down" reason="no-response" reason_ttl="0"/>
<address addr="192.168.178.2" addrtype="ipv4"/>
</host>
<host><status state="down" reason="no-response" reason_ttl="0"/>
<address addr="192.168.178.3" addrtype="ipv4"/>
</host>
<runstats><finished time="1795822317" elapsed="1.43" exit="success"/><hosts up="1" down="3" total="4"/>
</runstats>
</nmaprun>
"#;
            let xml_path = dir.path().join("scan.xml");
            std::fs::write(&xml_path, xml).unwrap();
            let nmap = fake_nmap(dir.path(), &format!("cat '{}'", xml_path.display()));
            let (service, _, _) = service(dir.path());
            service.set_neighbors(
                SystemTable {
                    hidden: false,
                    neighbors: neighbors::parse_table(
                        "? (192.168.178.1) at dc:39:6f:4c:f5:4c on en0 ifscope [ethernet]\n\
                     ? (192.168.178.2) at 98:fa:9b:34:a2:b3 on en0 ifscope [ethernet]\n\
                     ? (192.168.178.3) at (incomplete) on en0 ifscope [ethernet]\n\
                     ? (192.168.178.9) at 98:fa:9b:00:00:09 on en0 ifscope [ethernet]\n",
                    ),
                },
                Some(VendorDb::parse(
                    "DC396F AVM Audiovisuelles Marketing\n98FA9B LCFC(Hefei) Electronics\n",
                )),
            );
            let mut req = request(&["192.168.178.0/30"]);
            req.scan_type = ScanType::Discovery;
            let scan = service.start_with(nmap, None, req).unwrap();
            service.wait(scan.id).await;
            let detail = service.detail(scan.id).unwrap();
            assert_eq!(detail.summary.status, ScanStatus::Finished);
            assert_eq!(detail.summary.online_count, 2);
            let hosts: Vec<[Option<&str>; 4]> = detail
                .hosts
                .iter()
                .map(|h| {
                    [
                        h.ip.as_deref(),
                        h.mac.as_deref(),
                        h.vendor.as_deref(),
                        h.reason.as_deref(),
                    ]
                })
                .collect();
            assert_eq!(
                hosts,
                [
                    [
                        Some("192.168.178.1"),
                        Some("DC:39:6F:4C:F5:4C"),
                        Some("AVM Audiovisuelles Marketing"),
                        Some("conn-refused")
                    ],
                    [
                        Some("192.168.178.2"),
                        Some("98:FA:9B:34:A2:B3"),
                        Some("LCFC(Hefei) Electronics"),
                        Some(neighbors::ARP_REASON)
                    ],
                ]
            );
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_hidden_arp_table_is_explained() {
            let dir = tempfile::tempdir().unwrap();
            let nmap = fake_nmap(
                dir.path(),
                &format!("cat '{}'", fixture("discovery.xml").display()),
            );
            let (service, _, _) = service(dir.path());
            service.set_neighbors(
                SystemTable {
                    neighbors: Vec::new(),
                    hidden: true,
                },
                None,
            );
            let mut req = request(&["127.0.0.1/30"]);
            req.scan_type = ScanType::Discovery;
            let scan = service.start_with(nmap, None, req).unwrap();
            service.wait(scan.id).await;
            let summary = service.detail(scan.id).unwrap().summary;
            assert_eq!(summary.status, ScanStatus::Finished);
            assert!(summary.error.unwrap().contains("Lokales Netzwerk"));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn hosts_show_while_the_scan_runs() {
            let dir = tempfile::tempdir().unwrap();
            let xml = std::fs::read_to_string(fixture("localhost-tcp-sv.xml")).unwrap();
            let head = &xml[..xml.find("<host starttime").unwrap()];
            let head_path = dir.path().join("head.xml");
            std::fs::write(&head_path, head).unwrap();
            let nmap = fake_nmap(
                dir.path(),
                &format!("cat '{}'\nexec sleep 600", head_path.display()),
            );
            let (service, _, _) = service(dir.path());
            let scan = service
                .start_with(nmap, None, request(&["127.0.0.1"]))
                .unwrap();
            let mut live = Vec::new();
            for _ in 0..500 {
                live = service.detail(scan.id).unwrap().hosts;
                if !live.is_empty() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            assert_eq!(live.len(), 1);
            assert_eq!(live[0].ip.as_deref(), Some("127.0.0.1"));
            assert!(live[0].id < 0);
            let summary = service.detail(scan.id).unwrap().summary;
            assert_eq!(summary.status, ScanStatus::Running);
            assert_eq!(summary.online_count, 1);
            service.stop(scan.id).unwrap();
            service.wait(scan.id).await;
            let detail = service.detail(scan.id).unwrap();
            assert_eq!(detail.summary.status, ScanStatus::Stopped);
            // what was shown stays when the scan is stopped
            assert_eq!(detail.hosts.len(), 1);
            assert!(detail.hosts[0].id > 0);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_stopped_scan_keeps_what_it_found() {
            let dir = tempfile::tempdir().unwrap();
            let xml = std::fs::read_to_string(fixture("lan-os-udp.xml")).unwrap();
            let head = &xml[..xml.find("<host starttime=\"1795822500\"").unwrap()];
            let head_path = dir.path().join("head.xml");
            std::fs::write(&head_path, head).unwrap();
            let nmap = fake_nmap(
                dir.path(),
                &format!("cat '{}'\nexec sleep 600", head_path.display()),
            );
            let (service, recorder, _) = service(dir.path());
            let scan = service
                .start_with(nmap, None, request(&["192.168.1.0/30"]))
                .unwrap();
            // wait until the first host arrived in the process output, then stop
            let pid = scan.process_id.unwrap();
            for _ in 0..500 {
                let seen = recorder
                    .outputs
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|o| o.id == pid && o.lines.iter().any(|l| l.text.contains("</host>")));
                if seen {
                    break;
                }
                tokio::task::yield_now().await;
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            service.stop(scan.id).unwrap();
            service.wait(scan.id).await;
            let detail = service.detail(scan.id).unwrap();
            assert_eq!(detail.summary.status, ScanStatus::Stopped);
            assert_eq!(detail.hosts.len(), 1);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn missing_rights_fail_with_a_clear_hint() {
            let dir = tempfile::tempdir().unwrap();
            let nmap = fake_nmap(
                dir.path(),
                "echo 'You requested a scan type which requires root privileges.' >&2\necho 'QUITTING!' >&2\nexit 1",
            );
            let (service, recorder, _) = service(dir.path());
            let mut r = request(&["127.0.0.1"]);
            r.scan_type = ScanType::TcpSyn;
            let scan = service.start_with(nmap, None, r).unwrap();
            service.wait(scan.id).await;
            let summary = service.detail(scan.id).unwrap().summary;
            assert_eq!(summary.status, ScanStatus::Failed);
            assert!(summary.error.unwrap().contains("TCP Connect"));
            assert!(recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .any(|e| e.kind == "scan_failed"));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn large_xml_goes_to_a_file_that_is_deleted_with_the_scan() {
            let dir = tempfile::tempdir().unwrap();
            let xml = std::fs::read_to_string(fixture("lan-os-udp.xml")).unwrap();
            let padded = xml.replacen(
                "<verbose level=\"0\"/>",
                &format!(
                    "<verbose level=\"0\"/>\n<!-- {} -->",
                    "x".repeat(300 * 1024)
                ),
                1,
            );
            let big = dir.path().join("big.xml");
            std::fs::write(&big, padded).unwrap();
            let nmap = fake_nmap(dir.path(), &format!("cat '{}'", big.display()));
            let (service, _, storage) = service(dir.path());
            let scan = service
                .start_with(nmap, None, request(&["192.168.1.0/30"]))
                .unwrap();
            service.wait(scan.id).await;
            let (inline, path) = storage.scan_raw(scan.id).unwrap();
            assert!(inline.is_none());
            let file = dir.path().join(path.unwrap());
            assert!(file.exists());
            assert!(service.raw_xml(scan.id).unwrap().contains("<nmaprun"));
            assert_eq!(service.detail(scan.id).unwrap().hosts.len(), 2);
            service.delete(scan.id).await.unwrap();
            assert!(!file.exists());
            assert!(service.detail(scan.id).is_err());
        }

        /// Against the real Nmap: `cargo test -- --ignored real_nmap` (needs Nmap in PATH).
        #[tokio::test(flavor = "multi_thread")]
        #[ignore]
        async fn real_nmap_scans_localhost() {
            let dir = tempfile::tempdir().unwrap();
            let dirs =
                crate::services::tool_service::search_dirs(std::env::var_os("PATH").as_deref());
            let nmap = crate::services::tool_service::find_executable(
                crate::services::tool_service::tool_def(ToolId::Nmap),
                &dirs,
            )
            .expect("nmap installed");
            let (service, recorder, _) = service(dir.path());
            let mut r = request(&["127.0.0.1"]);
            r.port_range = Some("1-1024,5000,5432,7000".into());
            r.service_detection = true;
            let scan = service.start_with(nmap, None, r).unwrap();
            service.wait(scan.id).await;
            let detail = service.detail(scan.id).unwrap();
            println!("{:#?}", detail.summary);
            for host in &detail.hosts {
                for p in &host.ports {
                    println!(
                        "{} {} {:?} {:?}",
                        p.port, p.state, p.service_name, p.product
                    );
                }
            }
            assert_eq!(
                detail.summary.status,
                ScanStatus::Finished,
                "{:?}",
                detail.summary.error
            );
            assert_eq!(detail.hosts.len(), 1);
            assert!(detail.summary.nmap_version.is_some());
            println!("states: {}", recorder.states.lock().unwrap().len());
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn an_invalid_request_starts_nothing() {
            let dir = tempfile::tempdir().unwrap();
            let nmap = fake_nmap(dir.path(), "exit 0");
            let (service, recorder, _) = service(dir.path());
            let error = service
                .start_with(nmap, None, request(&["-oN /tmp/pwned"]))
                .unwrap_err();
            assert_eq!(error.code, ErrorCode::InvalidInput);
            assert!(recorder.states.lock().unwrap().is_empty());
            assert!(service.list(10, 0).unwrap().is_empty());
        }
    }
}
