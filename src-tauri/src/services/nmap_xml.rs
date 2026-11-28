//! Parser for the XML output of Nmap (`-oX -`), free of Tauri: a streaming reader over the whole
//! document. It never fails on a cut or broken document once `<nmaprun>` was seen; what was read so
//! far is returned with `complete: false` (a stopped scan still shows its hosts).
//!
//! Also here: the live progress Nmap prints with `--stats-every` and the hints for missing rights.

use crate::error::{AppError, AppResult};
use crate::models::scanner::{
    OsMatch, ScanHost, ScanPort, ScriptResult, ServiceCategory, TraceHop,
};
use crate::models::ProcessProgress;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use std::collections::HashMap;

/// Hosts read from one document at most (an IPv4 /16 has 65 536 addresses).
pub const MAX_HOSTS: usize = 70_000;
/// Script output kept per script.
pub const MAX_SCRIPT_OUTPUT: usize = 64 * 1024;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct NmapRun {
    pub version: Option<String>,
    pub args: Option<String>,
    /// Seconds since the epoch.
    pub start: Option<i64>,
    pub end: Option<i64>,
    pub hosts: Vec<ScanHost>,
    /// From `<runstats><hosts up down total>`.
    pub total: Option<u32>,
    pub up: Option<u32>,
    pub down: Option<u32>,
    /// `<finished exit="error" errormsg="…">`
    pub error: Option<String>,
    /// The closing `</nmaprun>` was read.
    pub complete: bool,
}

type Attrs = HashMap<String, String>;

fn attrs(element: &BytesStart) -> Attrs {
    element
        .attributes()
        .flatten()
        .filter_map(|a| {
            let key = a.key.as_ref().to_owned();
            let value = a
                .normalized_value(XmlVersion::Implicit1_0)
                .ok()?
                .into_owned();
            Some((key, value))
        })
        .collect()
}

fn get(attrs: &Attrs, key: &str) -> Option<String> {
    attrs
        .get(key)
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

fn cut(mut text: String, max: usize) -> String {
    if text.len() > max {
        let mut end = max;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push('…');
    }
    text
}

/// Which group a service belongs to, from its name and tunnel.
pub fn categorize(name: Option<&str>, tunnel: Option<&str>) -> ServiceCategory {
    let name = name.unwrap_or_default().to_ascii_lowercase();
    const DATABASE: &[&str] = &[
        "mysql",
        "postgresql",
        "ms-sql-s",
        "ms-sql-m",
        "oracle",
        "oracle-tns",
        "mongodb",
        "mongod",
        "redis",
        "memcached",
        "couchdb",
        "cassandra",
        "elasticsearch",
        "db2",
        "mariadb",
        "influxdb",
    ];
    const FTP_MAIL: &[&str] = &[
        "ftp",
        "ftps",
        "ftp-data",
        "tftp",
        "smtp",
        "smtps",
        "submission",
        "pop3",
        "pop3s",
        "imap",
        "imaps",
        "lmtp",
    ];
    if name.starts_with("http") || name == "www" || name == "webcache" {
        ServiceCategory::Web
    } else if name == "ssh" {
        ServiceCategory::Ssh
    } else if DATABASE.contains(&name.as_str()) {
        ServiceCategory::Database
    } else if FTP_MAIL.contains(&name.as_str()) {
        ServiceCategory::FtpMail
    } else if tunnel == Some("ssl") || name.contains("ssl") || name.contains("tls") {
        ServiceCategory::SslTls
    } else {
        ServiceCategory::Other
    }
}

#[derive(Default)]
struct State {
    run: NmapRun,
    host: Option<ScanHost>,
    port: Option<ScanPort>,
    os_match: Option<OsMatch>,
    /// Inside `<hosthint>`: its status and address are not a host.
    in_hint: bool,
    in_hostscript: bool,
    /// The element whose text is a CPE: `service` or `osclass`.
    cpe_of: Option<&'static str>,
    cpe_text: String,
    /// Depth inside `<script>`: its child elements are not parsed.
    script_depth: usize,
}

impl State {
    fn open(&mut self, name: &str, a: Attrs) {
        if self.script_depth > 0 {
            self.script_depth += 1;
            return;
        }
        match name {
            "nmaprun" => {
                self.run.version = get(&a, "version");
                self.run.args = get(&a, "args");
                self.run.start = get(&a, "start").and_then(|v| v.parse().ok());
            }
            "hosthint" => self.in_hint = true,
            "host" if !self.in_hint => {
                let seen = get(&a, "endtime")
                    .or_else(|| get(&a, "starttime"))
                    .and_then(|v| v.parse::<i64>().ok())
                    .map(|s| s * 1000)
                    .unwrap_or(0);
                self.host = Some(ScanHost {
                    id: 0,
                    ip: None,
                    ipv6: None,
                    hostname: None,
                    status: "unknown".into(),
                    reason: None,
                    mac: None,
                    vendor: None,
                    os_name: None,
                    os_version: None,
                    os_accuracy: None,
                    device_type: None,
                    segment: None,
                    open_port_count: 0,
                    last_seen: seen,
                    ports: Vec::new(),
                    os_matches: Vec::new(),
                    scripts: Vec::new(),
                    trace: Vec::new(),
                });
            }
            _ => self.open_in_host(name, a),
        }
    }

    fn open_in_host(&mut self, name: &str, a: Attrs) {
        let Some(host) = self.host.as_mut() else {
            if name == "finished" {
                self.run.end = get(&a, "time").and_then(|v| v.parse().ok());
                if get(&a, "exit").as_deref() == Some("error") {
                    self.run.error = Some(
                        get(&a, "errormsg").unwrap_or_else(|| "Nmap meldet einen Fehler".into()),
                    );
                }
            } else if name == "hosts" {
                self.run.up = get(&a, "up").and_then(|v| v.parse().ok());
                self.run.down = get(&a, "down").and_then(|v| v.parse().ok());
                self.run.total = get(&a, "total").and_then(|v| v.parse().ok());
            }
            return;
        };
        match name {
            "status" => {
                host.status = get(&a, "state").unwrap_or_else(|| "unknown".into());
                host.reason = get(&a, "reason");
            }
            "address" => {
                let addr = get(&a, "addr");
                match get(&a, "addrtype").as_deref() {
                    Some("ipv4") => host.ip = addr,
                    Some("ipv6") => host.ipv6 = addr,
                    Some("mac") => {
                        host.mac = addr;
                        host.vendor = get(&a, "vendor");
                    }
                    _ => {}
                }
            }
            "hostname" => {
                // the name the user gave wins over the reverse lookup
                let user = get(&a, "type").as_deref() == Some("user");
                if host.hostname.is_none() || user {
                    host.hostname = get(&a, "name");
                }
            }
            "port" => {
                self.port = Some(ScanPort {
                    port: get(&a, "portid").and_then(|v| v.parse().ok()).unwrap_or(0),
                    protocol: get(&a, "protocol").unwrap_or_else(|| "tcp".into()),
                    state: "unknown".into(),
                    reason: None,
                    service_name: None,
                    product: None,
                    version: None,
                    extra_info: None,
                    tunnel: None,
                    category: ServiceCategory::Other,
                    cpe: Vec::new(),
                    scripts: Vec::new(),
                });
            }
            "state" => {
                if let Some(port) = self.port.as_mut() {
                    port.state = get(&a, "state").unwrap_or_else(|| "unknown".into());
                    port.reason = get(&a, "reason");
                }
            }
            "service" => {
                if let Some(port) = self.port.as_mut() {
                    port.service_name = get(&a, "name");
                    port.product = get(&a, "product");
                    port.version = get(&a, "version");
                    port.extra_info = get(&a, "extrainfo");
                    port.tunnel = get(&a, "tunnel");
                    port.category =
                        categorize(port.service_name.as_deref(), port.tunnel.as_deref());
                    if host.device_type.is_none() {
                        host.device_type = get(&a, "devicetype");
                    }
                    self.cpe_of = Some("service");
                }
            }
            "cpe" => self.cpe_text.clear(),
            "script" => {
                let result = ScriptResult {
                    id: get(&a, "id").unwrap_or_default(),
                    output: cut(
                        a.get("output").cloned().unwrap_or_default(),
                        MAX_SCRIPT_OUTPUT,
                    ),
                };
                if let Some(port) = self.port.as_mut() {
                    port.scripts.push(result);
                } else if self.in_hostscript {
                    host.scripts.push(result);
                }
                self.script_depth = 1;
            }
            "hostscript" => self.in_hostscript = true,
            "osmatch" => {
                self.os_match = Some(OsMatch {
                    name: get(&a, "name").unwrap_or_default(),
                    accuracy: get(&a, "accuracy")
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(0),
                    vendor: None,
                    family: None,
                    generation: None,
                    device_type: None,
                });
            }
            "osclass" => {
                if let Some(m) = self.os_match.as_mut() {
                    // the first class of a match describes it best
                    if m.device_type.is_none() && m.family.is_none() {
                        m.vendor = get(&a, "vendor");
                        m.family = get(&a, "osfamily");
                        m.generation = get(&a, "osgen");
                        m.device_type = get(&a, "type");
                    }
                }
                self.cpe_of = Some("osclass");
            }
            "hop" => host.trace.push(TraceHop {
                ttl: get(&a, "ttl").and_then(|v| v.parse().ok()).unwrap_or(0),
                ip: get(&a, "ipaddr").unwrap_or_default(),
                host: get(&a, "host"),
                rtt_ms: get(&a, "rtt").and_then(|v| v.parse().ok()),
            }),
            _ => {}
        }
    }

    fn close(&mut self, name: &str) {
        if self.script_depth > 0 {
            self.script_depth -= 1;
            return;
        }
        match name {
            "hosthint" => self.in_hint = false,
            "hostscript" => self.in_hostscript = false,
            "cpe" => {
                let cpe = self.cpe_text.trim().to_owned();
                if !cpe.is_empty() && self.cpe_of == Some("service") {
                    if let Some(port) = self.port.as_mut() {
                        port.cpe.push(cpe);
                    }
                }
                self.cpe_text.clear();
            }
            "service" | "osclass" => self.cpe_of = None,
            "port" => {
                if let (Some(port), Some(host)) = (self.port.take(), self.host.as_mut()) {
                    if port.state == "open" {
                        host.open_port_count += 1;
                    }
                    host.ports.push(port);
                }
            }
            "osmatch" => {
                if let (Some(m), Some(host)) = (self.os_match.take(), self.host.as_mut()) {
                    if host.os_name.is_none() {
                        host.os_name = Some(m.name.clone());
                        host.os_version = m.generation.clone();
                        host.os_accuracy = Some(m.accuracy);
                        if m.device_type.is_some() {
                            host.device_type = m.device_type.clone();
                        }
                    }
                    host.os_matches.push(m);
                }
            }
            "host" => {
                if let Some(host) = self.host.take() {
                    if self.run.hosts.len() < MAX_HOSTS {
                        self.run.hosts.push(host);
                    }
                }
            }
            "nmaprun" => self.run.complete = true,
            _ => {}
        }
    }
}

/// Parses a document; an error only when it is not Nmap XML at all.
pub fn parse(xml: &str) -> AppResult<NmapRun> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_end_names = false;
    let mut state = State::default();
    let mut seen_root = false;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                seen_root |= e.name().as_ref() == "nmaprun";
                let name = e.name().as_ref().to_owned();
                state.open(&name, attrs(&e));
            }
            Ok(Event::Empty(e)) => {
                let name = e.name().as_ref().to_owned();
                state.open(&name, attrs(&e));
                state.close(&name);
            }
            Ok(Event::End(e)) => state.close(e.name().as_ref()),
            Ok(Event::Text(t)) if state.cpe_of.is_some() => {
                state.cpe_text.push_str(&t.xml10_content());
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            // a cut document: keep what was complete
            Err(_) => break,
        }
    }
    if !seen_root {
        return Err(AppError::invalid("the output is not Nmap XML"));
    }
    Ok(state.run)
}

/// Progress from one output line: `<taskprogress>`, `<taskbegin>` or the text form
/// `… Timing: About 12.34% done; ETC: 00:35 (0:00:23 remaining)`.
pub fn parse_progress(line: &str) -> Option<ProcessProgress> {
    let line = line.trim();
    if line.starts_with("<taskprogress") || line.starts_with("<taskbegin") {
        let mut reader = Reader::from_str(line);
        if let Ok(Event::Empty(e) | Event::Start(e)) = reader.read_event() {
            let a = attrs(&e);
            return Some(ProcessProgress {
                percent: get(&a, "percent")
                    .and_then(|v| v.parse::<f32>().ok())
                    .map(|p| p.clamp(0.0, 100.0)),
                message: get(&a, "task"),
                eta_secs: get(&a, "remaining").and_then(|v| v.parse().ok()),
            });
        }
        return None;
    }
    let about = line.find("About ")?;
    let rest = &line[about + 6..];
    let percent = rest.split('%').next()?.trim().parse::<f32>().ok()?;
    let stage = line
        .split(" Timing:")
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let eta_secs = line
        .rfind('(')
        .and_then(|i| line[i + 1..].split(' ').next())
        .and_then(parse_clock);
    Some(ProcessProgress {
        percent: Some(percent.clamp(0.0, 100.0)),
        message: stage.map(str::to_owned),
        eta_secs,
    })
}

/// `0:00:23` → 23 seconds.
fn parse_clock(text: &str) -> Option<u64> {
    let parts: Vec<u64> = text
        .split(':')
        .map(|p| p.parse().ok())
        .collect::<Option<_>>()?;
    match parts.as_slice() {
        [h, m, s] => Some(h * 3600 + m * 60 + s),
        [m, s] => Some(m * 60 + s),
        _ => None,
    }
}

/// A clear text when Nmap's error output says it lacks rights for raw sockets.
pub fn privilege_hint(stderr: &str) -> Option<String> {
    let lower = stderr.to_ascii_lowercase();
    let needs_rights = [
        "requires root privileges",
        "operation not permitted",
        "dnet: failed to open device",
        "pcap_open_live",
        "you are not root",
        "failed to open ethernet",
    ]
    .iter()
    .any(|needle| lower.contains(needle));
    if needs_rights {
        return Some(
            "Dieser Scan-Typ braucht Administrator-/Root-Rechte (Raw Sockets). Network Commander \
             erhöht keine Rechte. Mit „TCP Connect“ (-sT) geht es ohne, oder Nmap mit passenden \
             Rechten einrichten."
                .into(),
        );
    }
    if lower.contains("npcap") || lower.contains("winpcap") {
        return Some(
            "Nmap findet Npcap nicht. Unter Windows brauchen SYN-Scans und MAC-Erkennung Npcap \
             (https://npcap.com); „TCP Connect“ (-sT) geht ohne."
                .into(),
        );
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCALHOST: &str = include_str!("../../tests/fixtures/nmap/localhost-tcp-sv.xml");
    const DISCOVERY: &str = include_str!("../../tests/fixtures/nmap/discovery.xml");
    const LAN: &str = include_str!("../../tests/fixtures/nmap/lan-os-udp.xml");

    #[test]
    fn reads_a_real_service_scan_of_localhost() {
        let run = parse(LOCALHOST).unwrap();
        assert!(run.complete);
        assert_eq!(run.version.as_deref(), Some("7.98"));
        assert!(run.args.as_deref().unwrap().contains("-sV"));
        assert_eq!(run.hosts.len(), 1, "the host hint is not a host");
        let host = &run.hosts[0];
        assert_eq!(host.ip.as_deref(), Some("127.0.0.1"));
        assert_eq!(host.status, "up");
        assert_eq!(host.hostname.as_deref(), Some("localhost"));
        assert_eq!(host.ports.len(), 8);
        let pg = host.ports.iter().find(|p| p.port == 5432).unwrap();
        assert_eq!(pg.state, "open");
        assert_eq!(pg.product.as_deref(), Some("PostgreSQL DB"));
        assert_eq!(pg.version.as_deref(), Some("9.6.0 or later"));
        assert_eq!(pg.category, ServiceCategory::Database);
        assert_eq!(pg.cpe, ["cpe:/a:postgresql:postgresql"]);
        assert_eq!(host.open_port_count, 4);
        assert_eq!(run.up, Some(1));
        assert_eq!(run.total, Some(1));
        assert!(host.last_seen > 0);
    }

    #[test]
    fn reads_host_discovery_with_down_hosts_counted() {
        let run = parse(DISCOVERY).unwrap();
        assert_eq!(run.hosts.len(), 1);
        assert_eq!((run.up, run.down, run.total), (Some(1), Some(3), Some(4)));
        assert!(run.hosts[0].ports.is_empty());
    }

    #[test]
    fn reads_mac_vendor_os_udp_ssl_scripts_and_trace() {
        let run = parse(LAN).unwrap();
        let router = run
            .hosts
            .iter()
            .find(|h| h.ip.as_deref() == Some("192.168.1.1"))
            .unwrap();
        assert_eq!(router.mac.as_deref(), Some("AA:BB:CC:00:11:22"));
        assert_eq!(router.vendor.as_deref(), Some("AVM GmbH"));
        assert_eq!(router.os_name.as_deref(), Some("Linux 4.15 - 5.19"));
        assert_eq!(router.os_accuracy, Some(98));
        assert_eq!(router.device_type.as_deref(), Some("router"));
        assert_eq!(router.os_matches.len(), 2);
        assert_eq!(router.os_matches[1].device_type.as_deref(), Some("WAP"));
        let https = router.ports.iter().find(|p| p.port == 443).unwrap();
        assert_eq!(https.tunnel.as_deref(), Some("ssl"));
        assert_eq!(https.category, ServiceCategory::Web);
        assert_eq!(https.scripts[0].id, "ssl-cert");
        assert!(https.scripts[0].output.contains("fritz.box"));
        let dns = router.ports.iter().find(|p| p.protocol == "udp").unwrap();
        assert_eq!((dns.port, dns.state.as_str()), (53, "open|filtered"));
        let smtps = router.ports.iter().find(|p| p.port == 4433).unwrap();
        assert_eq!(smtps.category, ServiceCategory::SslTls);
        assert_eq!(router.scripts[0].id, "smb-os-discovery");
        assert_eq!(router.trace.len(), 1);
        assert_eq!(router.trace[0].rtt_ms, Some(0.52));
        let six = run.hosts.iter().find(|h| h.ipv6.is_some()).unwrap();
        assert_eq!(six.ipv6.as_deref(), Some("fe80::1"));
        assert_eq!(run.hosts.iter().filter(|h| h.status == "down").count(), 1);
    }

    #[test]
    fn a_cut_document_keeps_the_complete_hosts() {
        let cut_at = LAN.find("<host starttime=\"1795822500\"").unwrap();
        let run = parse(&LAN[..cut_at + 40]).unwrap();
        assert!(!run.complete);
        assert_eq!(run.hosts.len(), 1);
        let garbage = format!("{}<<<&&&", &LAN[..cut_at]);
        assert_eq!(parse(&garbage).unwrap().hosts.len(), 1);
    }

    #[test]
    fn something_else_is_no_nmap_xml() {
        assert!(parse("Starting Nmap 7.98").is_err());
        assert!(parse("<html></html>").is_err());
        assert!(parse("").is_err());
    }

    #[test]
    fn an_error_run_reports_its_message() {
        let xml = r#"<nmaprun version="7.98"><runstats><finished time="1" exit="error" errormsg="Failed to resolve"/></runstats></nmaprun>"#;
        let run = parse(xml).unwrap();
        assert_eq!(run.error.as_deref(), Some("Failed to resolve"));
    }

    #[test]
    fn reads_progress_from_xml_and_text() {
        let p = parse_progress(
            r#"<taskprogress task="SYN Stealth Scan" time="1" percent="23.45" remaining="7" etc="9"/>"#,
        )
        .unwrap();
        assert_eq!(p.percent, Some(23.45));
        assert_eq!(p.message.as_deref(), Some("SYN Stealth Scan"));
        assert_eq!(p.eta_secs, Some(7));
        let begin = parse_progress(r#"<taskbegin task="Service scan" time="1"/>"#).unwrap();
        assert_eq!(
            (begin.percent, begin.message.as_deref()),
            (None, Some("Service scan"))
        );
        let text = parse_progress(
            "Connect Scan Timing: About 12.34% done; ETC: 00:35 (0:01:23 remaining)",
        )
        .unwrap();
        assert_eq!(text.percent, Some(12.34));
        assert_eq!(text.message.as_deref(), Some("Connect Scan"));
        assert_eq!(text.eta_secs, Some(83));
        assert_eq!(parse_progress("<host>"), None);
        assert_eq!(parse_progress("Nmap scan report"), None);
    }

    #[test]
    fn explains_missing_rights() {
        assert!(privilege_hint(
            "You requested a scan type which requires root privileges.\nQUITTING!"
        )
        .unwrap()
        .contains("-sT"));
        assert!(privilege_hint("dnet: Failed to open device en0").is_some());
        assert!(
            privilege_hint("WARNING: Could not import all necessary Npcap functions")
                .unwrap()
                .contains("Npcap")
        );
        assert_eq!(privilege_hint("Failed to resolve \"nohost\"."), None);
    }

    #[test]
    fn categories_of_services() {
        assert_eq!(categorize(Some("http"), None), ServiceCategory::Web);
        assert_eq!(categorize(Some("https"), Some("ssl")), ServiceCategory::Web);
        assert_eq!(categorize(Some("ssh"), None), ServiceCategory::Ssh);
        assert_eq!(categorize(Some("mysql"), None), ServiceCategory::Database);
        assert_eq!(
            categorize(Some("imaps"), Some("ssl")),
            ServiceCategory::FtpMail
        );
        assert_eq!(
            categorize(Some("unknown"), Some("ssl")),
            ServiceCategory::SslTls
        );
        assert_eq!(
            categorize(Some("ms-wbt-server"), None),
            ServiceCategory::Other
        );
        assert_eq!(categorize(None, None), ServiceCategory::Other);
    }
}
