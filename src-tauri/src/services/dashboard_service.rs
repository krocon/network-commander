//! Dashboard (prompt 011): KPIs, the seven charts and the recent analyses of one project, only
//! from stored scans, speed tests, captures and Zabbix. Without a source a value stays `None`.
//! Reading is split from `build` (pure), so the numbers are tested without I/O.

use crate::error::AppResult;
use crate::models::capture::CaptureSummary;
use crate::models::iperf::{SpeedTestStatus, SpeedTestSummary};
use crate::models::now_ms;
use crate::models::project::{
    DashboardKpis, DashboardSnapshot, HealthPart, HealthScore, NamedSeries, NamedValue,
    RecentAnalysis, TimePoint, TrafficBar,
};
use crate::models::scanner::{ScanHost, ScanSummary};
use crate::models::zabbix::{ZabbixDashboardSummary, ZabbixHost};
use crate::services::storage_service::Storage;
use crate::services::zabbix_service::ZabbixService;
use crate::services::{capture_store, iperf_store, scan_store};
use rusqlite::params;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

/// A capture and its packets per protocol.
pub type CaptureWithProtocols = (CaptureSummary, Vec<(String, u64)>);

/// Longest wait for one Zabbix server; the dashboard shows the rest without it.
const ZABBIX_TIMEOUT: Duration = Duration::from_secs(8);
const HISTORY_TESTS: u32 = 500;
const HISTORY_SCANS: u32 = 100;
const PROTOCOL_CAPTURES: u32 = 10;

impl Storage {
    fn project_scans(&self, project: i64, limit: u32) -> AppResult<Vec<ScanSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM scans WHERE project_id = ?1 ORDER BY started_at DESC, id DESC LIMIT ?2",
            scan_store::SUMMARY_COLUMNS
        ))?;
        let rows = stmt.query_map(params![project, limit], scan_store::summary)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn project_tests(&self, project: i64, limit: u32) -> AppResult<Vec<SpeedTestSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM speed_tests WHERE project_id = ?1 ORDER BY started_at DESC, id DESC LIMIT ?2",
            iperf_store::COLUMNS
        ))?;
        let rows = stmt.query_map(params![project, limit], iperf_store::summary)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn project_captures(&self, project: i64, limit: u32) -> AppResult<Vec<CaptureWithProtocols>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {}, protocols_json FROM captures WHERE project_id = ?1 \
             ORDER BY started_at DESC, id DESC LIMIT ?2",
            capture_store::COLUMNS
        ))?;
        let rows = stmt.query_map(params![project, limit], |r| {
            let json: Option<String> = r.get(16)?;
            Ok((
                capture_store::summary(r)?,
                json.and_then(|j| serde_json::from_str(&j).ok())
                    .unwrap_or_default(),
            ))
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
}

/// Everything `build` reads.
#[derive(Debug, Clone, Default)]
pub struct DashboardInput {
    pub project_id: i64,
    /// Newest first.
    pub scans: Vec<ScanSummary>,
    /// Hosts of the newest finished scan.
    pub scan_hosts: Vec<ScanHost>,
    /// Addresses of the previous scan of the same targets that the newest one did not find.
    pub missing_ips: Vec<String>,
    /// Newest first.
    pub tests: Vec<SpeedTestSummary>,
    /// Newest first, with packets per protocol.
    pub captures: Vec<CaptureWithProtocols>,
    pub zabbix_hosts: Vec<ZabbixHost>,
    /// Server name and its live summary (or why there is none).
    pub zabbix: Vec<(String, Result<ZabbixDashboardSummary, String>)>,
    pub now: i64,
}

fn finished_scan(s: &ScanSummary) -> bool {
    matches!(
        s.status,
        crate::models::scanner::ScanStatus::Finished | crate::models::scanner::ScanStatus::Stopped
    )
}

/// Health parts (0–100) and their mean. Documented in the tooltip:
/// availability = online / (online + offline); alerts = 100 − 20 per open High/Disaster problem
/// − 5 per other open problem; loss = 100 − 10 × packet loss % of the newest UDP test.
pub fn health(
    online: Option<u32>,
    offline: Option<u32>,
    severities: Option<[u32; 6]>,
    loss_pct: Option<(f64, String)>,
) -> HealthScore {
    let mut parts = Vec::new();
    if let (Some(on), Some(off)) = (online, offline) {
        if on + off > 0 {
            parts.push(HealthPart {
                key: "availability".into(),
                label: "Verfügbarkeit".into(),
                value: on as f64 * 100.0 / (on + off) as f64,
                detail: format!("{on} von {} Geräten erreichbar", on + off),
            });
        }
    }
    if let Some(sev) = severities {
        let high = sev[4] + sev[5];
        let other: u32 = sev[..4].iter().sum();
        parts.push(HealthPart {
            key: "alerts".into(),
            label: "Alarme".into(),
            value: (100.0 - 20.0 * high as f64 - 5.0 * other as f64).max(0.0),
            detail: format!("{high} hohe/katastrophale, {other} weitere offene Probleme"),
        });
    }
    if let Some((loss, from)) = loss_pct {
        parts.push(HealthPart {
            key: "loss".into(),
            label: "Paketverlust".into(),
            value: (100.0 - 10.0 * loss).clamp(0.0, 100.0),
            detail: format!("{loss:.2} % Verlust ({from})"),
        });
    }
    let score = (!parts.is_empty()).then(|| {
        (parts.iter().map(|p| p.value).sum::<f64>() / parts.len() as f64 * 10.0).round() / 10.0
    });
    HealthScore { score, parts }
}

fn kb(v: f64) -> String {
    if v >= 1e9 {
        format!("{:.2} Gbit/s", v / 1e9)
    } else {
        format!("{:.1} Mbit/s", v / 1e6)
    }
}

pub fn build(input: &DashboardInput) -> DashboardSnapshot {
    let mut kpis = DashboardKpis::default();
    let mut sources: Vec<(String, String)> = Vec::new();
    let latest = input.scans.iter().find(|s| finished_scan(s));

    // devices by address: Nmap up, Nmap missing since the previous scan, Zabbix availability
    let mut state: HashMap<String, &'static str> = HashMap::new();
    let mut set = |key: String, s: &'static str| {
        let e = state.entry(key).or_insert(s);
        if s == "offline" {
            *e = "offline";
        }
    };
    let have_nmap = latest.is_some();
    for h in &input.scan_hosts {
        if let Some(k) = h.ip.clone().or_else(|| h.ipv6.clone()) {
            set(k, "online");
        }
    }
    for ip in &input.missing_ips {
        set(ip.clone(), "offline");
    }
    let have_zabbix = !input.zabbix_hosts.is_empty();
    for h in input.zabbix_hosts.iter().filter(|h| h.monitored) {
        let key = h.ip.clone().unwrap_or_else(|| format!("zbx:{}", h.host_id));
        match h.available.as_str() {
            "available" => set(key, "online"),
            "unavailable" => set(key, "offline"),
            _ => set(key, "unknown"),
        }
    }
    if have_nmap || have_zabbix {
        kpis.total_devices = Some(state.len() as u32);
        kpis.online_devices = Some(state.values().filter(|s| **s == "online").count() as u32);
        kpis.offline_devices = Some(state.values().filter(|s| **s == "offline").count() as u32);
        let mut from = Vec::new();
        if let Some(s) = latest {
            from.push(format!("Scan #{} „{}“", s.id, s.label));
        }
        if have_zabbix {
            from.push(format!(
                "{} Zabbix-Hosts (zuletzt geladen)",
                input.zabbix_hosts.len()
            ));
        }
        sources.push(("devices".into(), from.join(" + ")));
    }
    if let Some(s) = latest {
        kpis.open_ports = Some(input.scan_hosts.iter().map(|h| h.open_port_count).sum());
        kpis.last_scan_at = s.finished_at.or(Some(s.started_at));
        sources.push(("openPorts".into(), format!("Scan #{}", s.id)));
    }
    let answered: Vec<(&String, &ZabbixDashboardSummary)> = input
        .zabbix
        .iter()
        .filter_map(|(n, r)| r.as_ref().ok().map(|z| (n, z)))
        .collect();
    let mut severities: Option<[u32; 6]> = None;
    if !answered.is_empty() {
        kpis.active_alerts = Some(answered.iter().map(|(_, z)| z.active_problems).sum());
        let mut sev = [0u32; 6];
        for (_, z) in &answered {
            for (i, n) in z.problems_by_severity.iter().enumerate() {
                sev[i] += n;
            }
        }
        severities = Some(sev);
        let lat: Vec<f64> = answered
            .iter()
            .filter_map(|(_, z)| z.network_latency_ms)
            .collect();
        if !lat.is_empty() {
            kpis.average_latency_ms = Some(lat.iter().sum::<f64>() / lat.len() as f64);
            sources.push(("latency".into(), "Zabbix ICMP-Ping (icmppingsec)".into()));
        }
        sources.push((
            "alerts".into(),
            answered
                .iter()
                .map(|(n, _)| n.as_str())
                .collect::<Vec<_>>()
                .join(", "),
        ));
    }
    let finished_tests: Vec<&SpeedTestSummary> = input
        .tests
        .iter()
        .filter(|t| t.status == SpeedTestStatus::Finished)
        .collect();
    if let Some(t) = finished_tests.first() {
        let bps = t
            .results
            .download_bps
            .or(t.results.avg_bps)
            .or(t.results.upload_bps);
        if let Some(bps) = bps {
            kpis.current_bandwidth_bps = Some(bps);
            sources.push((
                "bandwidth".into(),
                format!("Speed Test #{} ({})", t.id, t.config.server_address),
            ));
        }
    }
    kpis.sources = sources;

    // charts
    let mut traffic: Vec<TrafficBar> = answered
        .iter()
        .flat_map(|(_, z)| z.interface_traffic.iter())
        .map(|i| TrafficBar {
            name: format!("{} {}", i.host, i.interface),
            in_bps: i.in_bps,
            out_bps: i.out_bps,
        })
        .collect();
    traffic.sort_by(|a, b| (b.in_bps + b.out_bps).total_cmp(&(a.in_bps + a.out_bps)));
    traffic.truncate(10);

    let oldest_first: Vec<&&SpeedTestSummary> = finished_tests.iter().rev().collect();
    let series = |name: &str, f: &dyn Fn(&SpeedTestSummary) -> Option<f64>| NamedSeries {
        name: name.into(),
        points: oldest_first
            .iter()
            .filter_map(|t| f(t).map(|v| TimePoint { t: t.started_at, v }))
            .collect(),
    };
    let keep = |v: Vec<NamedSeries>| -> Vec<NamedSeries> {
        v.into_iter().filter(|s| !s.points.is_empty()).collect()
    };
    let bandwidth_history = keep(vec![
        series("Download", &|t| t.results.download_bps),
        series("Upload", &|t| t.results.upload_bps),
    ]);
    let performance_history = keep(vec![
        series("Durchsatz", &|t| t.results.avg_bps),
        series("Jitter (ms)", &|t| t.results.jitter_ms),
        series("Retransmits", &|t| t.results.retransmits.map(|r| r as f64)),
    ]);
    let device_availability = keep(vec![NamedSeries {
        name: "Online (Nmap)".into(),
        points: input
            .scans
            .iter()
            .rev()
            .filter(|s| finished_scan(s))
            .map(|s| TimePoint {
                t: s.finished_at.unwrap_or(s.started_at),
                v: s.online_count as f64,
            })
            .collect(),
    }]);
    let mut protocols: BTreeMap<String, u64> = BTreeMap::new();
    for (_, counts) in &input.captures {
        for (p, n) in counts {
            *protocols.entry(p.clone()).or_default() += n;
        }
    }
    let protocol_distribution = top(protocols.into_iter().map(|(k, v)| (k, v as f64)).collect());
    let mut ports: HashMap<String, f64> = HashMap::new();
    for h in &input.scan_hosts {
        for p in h.ports.iter().filter(|p| p.state == "open") {
            let name = match &p.service_name {
                Some(s) => format!("{}/{} {s}", p.port, p.protocol),
                None => format!("{}/{}", p.port, p.protocol),
            };
            *ports.entry(name).or_default() += 1.0;
        }
    }
    let open_ports_distribution = top(ports.into_iter().collect());
    let loss = finished_tests.iter().find_map(|t| {
        t.results
            .packet_loss_pct
            .map(|l| (l, format!("Speed Test #{}", t.id)))
    });
    let network_health = health(kpis.online_devices, kpis.offline_devices, severities, loss);

    // recent analyses
    let mut recent: Vec<RecentAnalysis> = Vec::new();
    for s in input.scans.iter().take(10) {
        recent.push(RecentAnalysis {
            kind: "scan".into(),
            id: s.id,
            title: s.label.clone(),
            detail: format!("Scan · {} online", s.online_count),
            timestamp: s.started_at,
        });
    }
    for (c, _) in input.captures.iter().take(10) {
        recent.push(RecentAnalysis {
            kind: "capture".into(),
            id: c.id,
            title: c.name.clone(),
            detail: format!("Mitschnitt · {} Pakete", c.packet_count),
            timestamp: c.started_at,
        });
    }
    for t in input.tests.iter().take(10) {
        recent.push(RecentAnalysis {
            kind: "speedTest".into(),
            id: t.id,
            title: t.label.clone(),
            detail: format!(
                "Speed Test · {}",
                t.results
                    .avg_bps
                    .map(kb)
                    .unwrap_or_else(|| "ohne Ergebnis".into())
            ),
            timestamp: t.started_at,
        });
    }
    recent.sort_by(|a, b| b.timestamp.cmp(&a.timestamp).then(a.kind.cmp(&b.kind)));
    recent.truncate(10);

    let zabbix_note = (!input.zabbix.is_empty()).then(|| {
        input
            .zabbix
            .iter()
            .map(|(n, r)| match r {
                Ok(_) => format!("{n}: verbunden"),
                Err(e) => format!("{n}: {e}"),
            })
            .collect::<Vec<_>>()
            .join(" · ")
    });

    DashboardSnapshot {
        project_id: input.project_id,
        kpis,
        network_traffic: traffic,
        bandwidth_history,
        device_availability,
        protocol_distribution,
        open_ports_distribution,
        network_health,
        performance_history,
        recent_analyses: recent,
        zabbix_note,
        generated_at: input.now,
    }
}

fn top(mut v: Vec<(String, f64)>) -> Vec<NamedValue> {
    v.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    let rest: f64 = v.iter().skip(9).map(|(_, n)| n).sum();
    let mut out: Vec<NamedValue> = v
        .into_iter()
        .take(9)
        .map(|(name, value)| NamedValue { name, value })
        .collect();
    if rest > 0.0 {
        out.push(NamedValue {
            name: "Andere".into(),
            value: rest,
        });
    }
    out
}

pub struct DashboardService {
    storage: Arc<Storage>,
    zabbix: Arc<ZabbixService>,
}

impl DashboardService {
    pub fn new(storage: Arc<Storage>, zabbix: Arc<ZabbixService>) -> Self {
        Self { storage, zabbix }
    }

    pub async fn snapshot(&self, project: i64) -> AppResult<DashboardSnapshot> {
        let project = self.storage.project(project)?.id;
        let scans = self.storage.project_scans(project, HISTORY_SCANS)?;
        let mut input = DashboardInput {
            project_id: project,
            tests: self.storage.project_tests(project, HISTORY_TESTS)?,
            captures: self.storage.project_captures(project, PROTOCOL_CAPTURES)?,
            now: now_ms(),
            ..Default::default()
        };
        if let Some(latest) = scans.iter().find(|s| finished_scan(s)) {
            input.scan_hosts = self.storage.scan_hosts(latest.id)?;
            let previous = scans.iter().find(|s| {
                s.id != latest.id
                    && finished_scan(s)
                    && s.targets == latest.targets
                    && s.started_at <= latest.started_at
            });
            if let Some(p) = previous {
                let now: HashSet<String> = input
                    .scan_hosts
                    .iter()
                    .filter_map(|h| h.ip.clone().or_else(|| h.ipv6.clone()))
                    .collect();
                input.missing_ips = self
                    .storage
                    .scan_hosts(p.id)?
                    .into_iter()
                    .filter_map(|h| h.ip.or(h.ipv6))
                    .filter(|ip| !now.contains(ip))
                    .collect();
            }
        }
        input.scans = scans;
        let servers = self.storage.project_zabbix_servers(project)?;
        let names: HashMap<i64, String> = self
            .storage
            .zabbix_servers()?
            .into_iter()
            .map(|s| (s.id, s.name))
            .collect();
        input.zabbix_hosts = self
            .storage
            .zabbix_cached_hosts()?
            .into_iter()
            .filter(|(s, _)| servers.contains(s))
            .map(|(_, h)| h)
            .collect();
        for id in servers {
            let name = names.get(&id).cloned().unwrap_or_default();
            let result = match tokio::time::timeout(ZABBIX_TIMEOUT, self.zabbix.dashboard(id)).await
            {
                Ok(Ok(z)) => Ok(z),
                Ok(Err(e)) => Err(e.message),
                Err(_) => Err("keine Antwort in 8 s".into()),
            };
            input.zabbix.push((name, result));
        }
        Ok(build(&input))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::iperf::{SpeedTestMode, SpeedTestResults};
    use crate::models::project::ProjectDraft;
    use crate::models::scanner::{ScanPort, ScanStatus, ServiceCategory};
    use crate::models::zabbix::InterfaceTraffic;
    use crate::services::event_log::EventLog;
    use crate::services::iperf_service::tests::config;
    use crate::services::iperf_store::TestOrigin;
    use crate::services::scan_store::{tests::request, ScanOutcome};
    use crate::services::secrets::MemorySecretStore;
    use crate::services::testing::Recorder;

    fn host(ip: &str, ports: &[(u16, &str)]) -> ScanHost {
        ScanHost {
            id: 0,
            ip: Some(ip.into()),
            ipv6: None,
            hostname: None,
            status: "up".into(),
            reason: None,
            mac: None,
            vendor: None,
            os_name: None,
            os_version: None,
            os_accuracy: None,
            device_type: None,
            segment: None,
            open_port_count: ports.len() as u32,
            last_seen: 0,
            ports: ports
                .iter()
                .map(|(p, s)| ScanPort {
                    port: *p,
                    protocol: "tcp".into(),
                    state: "open".into(),
                    reason: None,
                    service_name: Some((*s).into()),
                    product: None,
                    version: None,
                    extra_info: None,
                    tunnel: None,
                    category: ServiceCategory::Web,
                    cpe: vec![],
                    scripts: vec![],
                })
                .collect(),
            os_matches: vec![],
            scripts: vec![],
            trace: vec![],
        }
    }

    fn zsummary(problems: [u32; 6], latency: Option<f64>) -> ZabbixDashboardSummary {
        ZabbixDashboardSummary {
            server_id: 1,
            total_hosts: 2,
            available_hosts: 1,
            unavailable_hosts: 1,
            problems_by_severity: problems,
            active_problems: problems.iter().sum(),
            network_throughput_bps: None,
            cpu_usage_pct: None,
            memory_usage_pct: None,
            interface_traffic: vec![
                InterfaceTraffic {
                    host_id: "1".into(),
                    host: "core".into(),
                    interface: "eth0".into(),
                    in_bps: 10.0,
                    out_bps: 5.0,
                },
                InterfaceTraffic {
                    host_id: "2".into(),
                    host: "edge".into(),
                    interface: "wan".into(),
                    in_bps: 100.0,
                    out_bps: 50.0,
                },
            ],
            network_latency_ms: latency,
            system_availability_pct: None,
            refreshed_at: 0,
        }
    }

    #[test]
    fn an_empty_project_has_no_numbers() {
        let snap = build(&DashboardInput::default());
        assert_eq!(snap.kpis.total_devices, None);
        assert_eq!(snap.kpis.active_alerts, None);
        assert_eq!(snap.kpis.current_bandwidth_bps, None);
        assert_eq!(snap.kpis.average_latency_ms, None);
        assert_eq!(snap.kpis.last_scan_at, None);
        assert_eq!(snap.network_health.score, None);
        assert!(snap.network_health.parts.is_empty());
        assert!(snap.bandwidth_history.is_empty());
        assert!(snap.protocol_distribution.is_empty());
        assert!(snap.recent_analyses.is_empty());
        assert_eq!(snap.zabbix_note, None);
    }

    #[test]
    fn health_is_the_mean_of_the_parts_it_has() {
        let h = health(
            Some(9),
            Some(1),
            Some([0, 0, 1, 0, 1, 0]),
            Some((0.5, "x".into())),
        );
        let values: Vec<f64> = h.parts.iter().map(|p| p.value).collect();
        assert_eq!(values, [90.0, 75.0, 95.0]);
        assert_eq!(h.score, Some(86.7));
        assert_eq!(health(None, None, None, None).score, None);
        assert_eq!(health(Some(0), Some(0), None, None).score, None);
        assert_eq!(
            health(None, None, Some([0, 0, 0, 0, 3, 3]), None).parts[0].value,
            0.0,
            "never below zero"
        );
    }

    #[test]
    fn mixed_sources_give_exact_kpis_and_series() {
        let mut input = DashboardInput {
            project_id: 1,
            now: 9,
            ..Default::default()
        };
        input.scan_hosts = vec![
            host("10.0.0.1", &[(22, "ssh"), (443, "https")]),
            host("10.0.0.2", &[(443, "https")]),
        ];
        input.missing_ips = vec!["10.0.0.9".into()];
        input.zabbix_hosts = vec![
            ZabbixHost {
                host_id: "1".into(),
                host: "a".into(),
                name: "a".into(),
                monitored: true,
                available: "unavailable".into(),
                ip: Some("10.0.0.2".into()),
                dns: None,
                device_type: "server".into(),
                groups: vec![],
                templates: vec![],
                interfaces: vec![],
                segment: None,
                snmp_version: None,
                mac: None,
            },
            ZabbixHost {
                host_id: "2".into(),
                ip: Some("10.0.0.50".into()),
                available: "available".into(),
                ..ZabbixHost {
                    host_id: String::new(),
                    host: "b".into(),
                    name: "b".into(),
                    monitored: true,
                    available: String::new(),
                    ip: None,
                    dns: None,
                    device_type: "server".into(),
                    groups: vec![],
                    templates: vec![],
                    interfaces: vec![],
                    segment: None,
                    snmp_version: None,
                    mac: None,
                }
            },
        ];
        input.zabbix = vec![
            ("Lab".into(), Ok(zsummary([0, 0, 2, 0, 1, 0], Some(4.0)))),
            ("Alt".into(), Err("keine Antwort in 8 s".into())),
        ];
        let snap = build(&input);
        let k = &snap.kpis;
        // 10.0.0.1 online, 10.0.0.2 offline (Zabbix), 10.0.0.9 missing, 10.0.0.50 online
        assert_eq!(
            (k.total_devices, k.online_devices, k.offline_devices),
            (Some(4), Some(2), Some(2))
        );
        assert_eq!(k.open_ports, None, "no finished scan summary in the input");
        assert_eq!(k.active_alerts, Some(3));
        assert_eq!(k.average_latency_ms, Some(4.0));
        assert_eq!(snap.network_traffic[0].name, "edge wan");
        assert_eq!(
            snap.open_ports_distribution[0],
            NamedValue {
                name: "443/tcp https".into(),
                value: 2.0
            }
        );
        assert_eq!(snap.network_health.parts.len(), 2);
        assert!(snap.zabbix_note.unwrap().contains("Alt: keine Antwort"));
    }

    fn finish_scan(s: &Storage, label: &str, at: i64, hosts: &[ScanHost]) -> i64 {
        let id = s.insert_scan(label, &request(), "nmap", None, at).unwrap();
        s.finish_scan(
            id,
            &ScanOutcome {
                status: ScanStatus::Finished,
                finished_at: at + 10,
                host_count: 256,
                nmap_version: None,
                error: None,
                raw_xml: None,
                raw_xml_path: None,
            },
            hosts,
        )
        .unwrap();
        id
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn projects_are_isolated_and_history_is_read() {
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let zabbix = Arc::new(ZabbixService::new(
            storage.clone(),
            Arc::new(MemorySecretStore::default()),
            EventLog::new(storage.clone(), Arc::new(Recorder::default())),
        ));
        let svc = DashboardService::new(storage.clone(), zabbix);
        finish_scan(
            &storage,
            "LAN",
            1000,
            &[host("10.0.0.1", &[(80, "http")]), host("10.0.0.2", &[])],
        );
        let latest = finish_scan(&storage, "LAN", 2000, &[host("10.0.0.1", &[(80, "http")])]);
        let t = storage
            .insert_speed_test(
                "Nachts",
                &config(SpeedTestMode::TcpClient),
                None,
                3000,
                &TestOrigin::default(),
            )
            .unwrap();
        storage
            .finish_speed_test(
                t,
                SpeedTestStatus::Finished,
                &SpeedTestResults {
                    download_bps: Some(9.4e8),
                    avg_bps: Some(9.4e8),
                    ..Default::default()
                },
                None,
                &[],
            )
            .unwrap();
        let c = storage
            .insert_capture("dump", "/x/a.pcapng", None, None, false, false, 0)
            .unwrap();
        storage
            .set_capture_protocols(c, &[("TCP".into(), 90), ("DNS".into(), 10)])
            .unwrap();

        let other = storage
            .save_project(&ProjectDraft {
                id: None,
                name: "RZ".into(),
                description: None,
                color_token: None,
                zabbix_server_ids: vec![],
            })
            .unwrap();
        storage.activate_project(other.id).unwrap();
        finish_scan(&storage, "RZ", 5000, &[host("172.16.0.1", &[])]);

        let snap = svc.snapshot(1).await.unwrap();
        let k = &snap.kpis;
        assert_eq!(k.last_scan_at, Some(2010));
        assert_eq!(
            (k.total_devices, k.online_devices, k.offline_devices),
            (Some(2), Some(1), Some(1))
        );
        assert_eq!(k.open_ports, Some(1));
        assert_eq!(k.current_bandwidth_bps, Some(9.4e8));
        assert_eq!(k.active_alerts, None, "no Zabbix server");
        assert_eq!(snap.device_availability[0].points.len(), 2);
        assert_eq!(
            snap.bandwidth_history[0].points,
            [TimePoint { t: 3000, v: 9.4e8 }]
        );
        assert_eq!(snap.protocol_distribution[0].name, "TCP");
        assert_eq!(snap.recent_analyses.len(), 4);
        // the capture was stored "now", the others at fixed old times
        assert_eq!(snap.recent_analyses[0].kind, "capture");
        assert_eq!(snap.recent_analyses[1].kind, "speedTest");
        assert!(snap.recent_analyses.iter().any(|r| r.id == latest));
        assert!(!snap.recent_analyses.iter().any(|r| r.title == "RZ"));

        let rz = svc.snapshot(other.id).await.unwrap();
        assert_eq!(rz.kpis.total_devices, Some(1));
        assert_eq!(rz.kpis.current_bandwidth_bps, None);
        assert!(svc.snapshot(4711).await.is_err());
    }
}
