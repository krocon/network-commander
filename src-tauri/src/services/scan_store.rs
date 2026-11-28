//! The scans of the Network Scanner in SQLite (migration 2): `scans`, `scan_hosts`, `scan_ports`.
//! Raw XML up to [`INLINE_XML_BYTES`] stays in the row, larger files lie under `<app-data>/scans/`.

use crate::error::{AppError, AppResult};
use crate::models::scanner::{
    ScanHost, ScanPort, ScanRequest, ScanStatus, ScanSummary, ServiceCategory,
};
use crate::services::storage_service::Storage;
use rusqlite::{params, OptionalExtension, Row};
use std::collections::HashSet;

/// Raw XML larger than this goes to a file.
pub const INLINE_XML_BYTES: usize = 256 * 1024;

/// What is known when a scan ends.
#[derive(Debug, Clone, PartialEq)]
pub struct ScanOutcome {
    pub status: ScanStatus,
    pub finished_at: i64,
    pub host_count: u32,
    pub nmap_version: Option<String>,
    pub error: Option<String>,
    pub raw_xml: Option<String>,
    /// Relative to the app data folder.
    pub raw_xml_path: Option<String>,
}

fn json<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "[]".into())
}

fn from_json<T: serde::de::DeserializeOwned + Default>(text: Option<String>) -> T {
    text.and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

pub(crate) const SUMMARY_COLUMNS: &str =
    "id, label, targets_json, options_json, status, started_at, \
     finished_at, host_count, online_count, open_port_count, nmap_version, command_line, error, \
     raw_xml IS NOT NULL OR raw_xml_path IS NOT NULL, project_id";

pub(crate) fn summary(row: &Row) -> rusqlite::Result<ScanSummary> {
    let targets: Vec<String> = from_json(row.get(2)?);
    let options: String = row.get(3)?;
    let request = serde_json::from_str::<ScanRequest>(&options).unwrap_or(ScanRequest {
        label: None,
        targets: targets.clone(),
        scan_type: crate::models::scanner::ScanType::TcpConnect,
        port_range: None,
        service_detection: false,
        os_detection: false,
        timing: Default::default(),
        max_parallelism: None,
        host_timeout_secs: None,
        excluded_hosts: Vec::new(),
        excluded_ports: None,
        scripts: Vec::new(),
        script_args: Default::default(),
        traceroute: false,
        authorized_confirmed: true,
        intrusive_confirmed: false,
    });
    Ok(ScanSummary {
        id: row.get(0)?,
        label: row.get(1)?,
        targets,
        request,
        status: ScanStatus::parse(&row.get::<_, String>(4)?),
        started_at: row.get(5)?,
        finished_at: row.get(6)?,
        host_count: row.get(7)?,
        online_count: row.get(8)?,
        open_port_count: row.get(9)?,
        nmap_version: row.get(10)?,
        command_line: row.get(11)?,
        error: row.get(12)?,
        process_id: None,
        progress: None,
        has_raw_xml: row.get(13)?,
        project_id: row.get(14)?,
    })
}

impl Storage {
    pub fn insert_scan(
        &self,
        label: &str,
        request: &ScanRequest,
        command_line: &str,
        nmap_version: Option<&str>,
        started_at: i64,
    ) -> AppResult<i64> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO scans (label, targets_json, options_json, status, started_at, \
             command_line, nmap_version, project_id) VALUES (?1, ?2, ?3, 'running', ?4, ?5, ?6, ?7)",
            params![
                label,
                json(&request.targets),
                json(request),
                started_at,
                command_line,
                nmap_version,
                self.active_project()
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Stores the end of a scan and its hosts (only those that are up) in one transaction.
    pub fn finish_scan(&self, id: i64, outcome: &ScanOutcome, hosts: &[ScanHost]) -> AppResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM scan_hosts WHERE scan_id = ?1", [id])?;
        let mut online = 0u32;
        let mut open = 0u32;
        {
            let mut host_stmt = tx.prepare(
                "INSERT INTO scan_hosts (scan_id, ip, ipv6, hostname, status, reason, mac, vendor, \
                 os_name, os_version, os_accuracy, device_type, segment, open_port_count, \
                 last_seen, os_matches_json) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            )?;
            let mut port_stmt = tx.prepare(
                "INSERT INTO scan_ports (host_id, port, protocol, state, reason, service_name, \
                 product, version, extra_info, tunnel, category, cpe_json) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            )?;
            let mut hop_stmt = tx.prepare(
                "INSERT INTO scan_hops (host_id, ttl, ip, hostname, rtt_ms) VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            let mut script_stmt = tx.prepare(
                "INSERT INTO scan_scripts (host_id, port_id, script_id, output) VALUES (?1, ?2, ?3, ?4)",
            )?;
            for host in hosts.iter().filter(|h| h.status == "up") {
                online += 1;
                open += host.open_port_count;
                host_stmt.execute(params![
                    id,
                    host.ip,
                    host.ipv6,
                    host.hostname,
                    host.status,
                    host.reason,
                    host.mac,
                    host.vendor,
                    host.os_name,
                    host.os_version,
                    host.os_accuracy,
                    host.device_type,
                    host.segment,
                    host.open_port_count,
                    host.last_seen,
                    json(&host.os_matches),
                ])?;
                let host_id = tx.last_insert_rowid();
                for hop in &host.trace {
                    hop_stmt.execute(params![host_id, hop.ttl, hop.ip, hop.host, hop.rtt_ms])?;
                }
                for script in &host.scripts {
                    script_stmt.execute(params![
                        host_id,
                        Option::<i64>::None,
                        script.id,
                        script.output
                    ])?;
                }
                for port in &host.ports {
                    port_stmt.execute(params![
                        host_id,
                        port.port,
                        port.protocol,
                        port.state,
                        port.reason,
                        port.service_name,
                        port.product,
                        port.version,
                        port.extra_info,
                        port.tunnel,
                        port.category.as_str(),
                        json(&port.cpe),
                    ])?;
                    let port_id = tx.last_insert_rowid();
                    for script in &port.scripts {
                        script_stmt.execute(params![host_id, port_id, script.id, script.output])?;
                    }
                }
            }
        }
        let changed = tx.execute(
            "UPDATE scans SET status = ?2, finished_at = ?3, host_count = ?4, online_count = ?5, \
             open_port_count = ?6, nmap_version = COALESCE(?7, nmap_version), error = ?8, \
             raw_xml = ?9, raw_xml_path = ?10 WHERE id = ?1",
            params![
                id,
                outcome.status.as_str(),
                outcome.finished_at,
                outcome.host_count.max(online),
                online,
                open,
                outcome.nmap_version,
                outcome.error,
                outcome.raw_xml,
                outcome.raw_xml_path,
            ],
        )?;
        if changed == 0 {
            return Err(unknown_scan(id));
        }
        tx.commit()?;
        Ok(())
    }

    /// The newest scans first.
    pub fn list_scans(&self, limit: u32, offset: u32) -> AppResult<Vec<ScanSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {SUMMARY_COLUMNS} FROM scans WHERE project_id = ?3 \
             ORDER BY started_at DESC, id DESC LIMIT ?1 OFFSET ?2"
        ))?;
        let rows = stmt.query_map(
            params![limit.clamp(1, 1000), offset, self.active_project()],
            summary,
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn scan(&self, id: i64) -> AppResult<ScanSummary> {
        self.conn()
            .query_row(
                &format!("SELECT {SUMMARY_COLUMNS} FROM scans WHERE id = ?1"),
                [id],
                summary,
            )
            .optional()?
            .ok_or_else(|| unknown_scan(id))
    }

    pub fn scan_hosts(&self, scan_id: i64) -> AppResult<Vec<ScanHost>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, ip, ipv6, hostname, status, reason, mac, vendor, os_name, os_version, \
             os_accuracy, device_type, segment, open_port_count, last_seen, os_matches_json, \
             scripts_json, trace_json FROM scan_hosts WHERE scan_id = ?1 ORDER BY id",
        )?;
        let mut hosts = stmt
            .query_map([scan_id], |row| {
                Ok(ScanHost {
                    id: row.get(0)?,
                    ip: row.get(1)?,
                    ipv6: row.get(2)?,
                    hostname: row.get(3)?,
                    status: row.get(4)?,
                    reason: row.get(5)?,
                    mac: row.get(6)?,
                    vendor: row.get(7)?,
                    os_name: row.get(8)?,
                    os_version: row.get(9)?,
                    os_accuracy: row.get(10)?,
                    device_type: row.get(11)?,
                    segment: row.get(12)?,
                    open_port_count: row.get(13)?,
                    last_seen: row.get(14)?,
                    ports: Vec::new(),
                    os_matches: from_json(row.get(15)?),
                    scripts: from_json(row.get(16)?),
                    trace: from_json(row.get(17)?),
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut port_stmt = conn.prepare(
            "SELECT p.host_id, p.port, p.protocol, p.state, p.reason, p.service_name, p.product, \
             p.version, p.extra_info, p.tunnel, p.category, p.cpe_json, p.scripts_json, p.id \
             FROM scan_ports p JOIN scan_hosts h ON h.id = p.host_id \
             WHERE h.scan_id = ?1 ORDER BY p.host_id, p.port, p.protocol",
        )?;
        let ports = port_stmt.query_map([scan_id], |row| {
            Ok((
                row.get::<_, i64>(13)?,
                row.get::<_, i64>(0)?,
                ScanPort {
                    port: row.get(1)?,
                    protocol: row.get(2)?,
                    state: row.get(3)?,
                    reason: row.get(4)?,
                    service_name: row.get(5)?,
                    product: row.get(6)?,
                    version: row.get(7)?,
                    extra_info: row.get(8)?,
                    tunnel: row.get(9)?,
                    category: ServiceCategory::parse(&row.get::<_, String>(10)?),
                    cpe: from_json(row.get(11)?),
                    scripts: from_json(row.get(12)?),
                },
            ))
        })?;
        let index: std::collections::HashMap<i64, usize> =
            hosts.iter().enumerate().map(|(i, h)| (h.id, i)).collect();
        let mut port_at: std::collections::HashMap<i64, (usize, usize)> = Default::default();
        for item in ports {
            let (port_id, host_id, port) = item?;
            if let Some(&i) = index.get(&host_id) {
                port_at.insert(port_id, (i, hosts[i].ports.len()));
                hosts[i].ports.push(port);
            }
        }
        // hops and script output (migration 3); scans of before keep their JSON columns
        let mut hop_stmt = conn.prepare(
            "SELECT o.host_id, o.ttl, o.ip, o.hostname, o.rtt_ms FROM scan_hops o \
             JOIN scan_hosts h ON h.id = o.host_id WHERE h.scan_id = ?1 ORDER BY o.host_id, o.ttl",
        )?;
        let mut hops_seen: HashSet<usize> = HashSet::new();
        for item in hop_stmt.query_map([scan_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                crate::models::scanner::TraceHop {
                    ttl: row.get(1)?,
                    ip: row.get(2)?,
                    host: row.get(3)?,
                    rtt_ms: row.get(4)?,
                },
            ))
        })? {
            let (host_id, hop) = item?;
            if let Some(&i) = index.get(&host_id) {
                if hops_seen.insert(i) {
                    hosts[i].trace.clear();
                }
                hosts[i].trace.push(hop);
            }
        }
        let mut script_stmt = conn.prepare(
            "SELECT s.host_id, s.port_id, s.script_id, s.output FROM scan_scripts s \
             JOIN scan_hosts h ON h.id = s.host_id WHERE h.scan_id = ?1 ORDER BY s.id",
        )?;
        let mut scripts_seen: HashSet<(usize, Option<usize>)> = HashSet::new();
        for item in script_stmt.query_map([scan_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                crate::models::scanner::ScriptResult {
                    id: row.get(2)?,
                    output: row.get(3)?,
                },
            ))
        })? {
            let (host_id, port_id, script) = item?;
            let Some(&i) = index.get(&host_id) else {
                continue;
            };
            match port_id.and_then(|p| port_at.get(&p)) {
                Some(&(hi, pi)) => {
                    if scripts_seen.insert((hi, Some(pi))) {
                        hosts[hi].ports[pi].scripts.clear();
                    }
                    hosts[hi].ports[pi].scripts.push(script);
                }
                None => {
                    if scripts_seen.insert((i, None)) {
                        hosts[i].scripts.clear();
                    }
                    hosts[i].scripts.push(script);
                }
            }
        }
        Ok(hosts)
    }

    /// The raw XML of a scan: inline text or the relative path of its file.
    pub fn scan_raw(&self, id: i64) -> AppResult<(Option<String>, Option<String>)> {
        self.conn()
            .query_row(
                "SELECT raw_xml, raw_xml_path FROM scans WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| unknown_scan(id))
    }

    /// Deletes a scan with its hosts and ports; returns the path of its XML file, if any.
    pub fn delete_scan(&self, id: i64) -> AppResult<Option<String>> {
        let (_, path) = self.scan_raw(id)?;
        self.conn()
            .execute("DELETE FROM scans WHERE id = ?1", [id])?;
        Ok(path)
    }

    /// Scans still marked running from an earlier start of the app.
    pub fn fail_running_scans(&self, message: &str, now: i64) -> AppResult<usize> {
        Ok(self.conn().execute(
            "UPDATE scans SET status = 'failed', error = ?1, finished_at = ?2 WHERE status = 'running'",
            params![message, now],
        )?)
    }

    /// The newest finished scan before `id` with the same targets (for the change detection).
    pub fn previous_scan_of_targets(&self, id: i64) -> AppResult<Option<i64>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT p.id FROM scans p JOIN scans s ON s.id = ?1 \
                 WHERE p.id <> s.id AND p.targets_json = s.targets_json AND p.status = 'finished' \
                 AND p.started_at <= s.started_at ORDER BY p.started_at DESC, p.id DESC LIMIT 1",
                [id],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// Which of `ips` were seen in a scan other than `except`.
    pub fn known_ips(&self, ips: &[String], except: i64) -> AppResult<HashSet<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare_cached(
            "SELECT 1 FROM scan_hosts WHERE (ip = ?1 OR ipv6 = ?1) AND scan_id <> ?2 LIMIT 1",
        )?;
        let mut known = HashSet::new();
        for ip in ips {
            if stmt.exists(params![ip, except])? {
                known.insert(ip.clone());
            }
        }
        Ok(known)
    }
}

pub fn unknown_scan(id: i64) -> AppError {
    AppError::new(
        crate::error::ErrorCode::NotFound,
        format!("scan {id} is not known"),
    )
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::models::scanner::ScanType;
    use crate::services::nmap_xml;

    pub(crate) fn request() -> ScanRequest {
        ScanRequest {
            label: None,
            targets: vec!["192.168.1.0/30".into()],
            scan_type: ScanType::TcpConnect,
            port_range: Some("443".into()),
            service_detection: true,
            os_detection: false,
            timing: Default::default(),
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
    fn stores_only_hosts_that_are_up_and_reads_them_back() {
        let storage = Storage::open_in_memory().unwrap();
        let run =
            nmap_xml::parse(include_str!("../../tests/fixtures/nmap/lan-os-udp.xml")).unwrap();
        let id = storage
            .insert_scan("LAN", &request(), "nmap -sT", Some("7.98"), 1000)
            .unwrap();
        assert_eq!(storage.scan(id).unwrap().status, ScanStatus::Running);
        let outcome = ScanOutcome {
            status: ScanStatus::Finished,
            finished_at: 2000,
            host_count: run.total.unwrap(),
            nmap_version: run.version.clone(),
            error: None,
            raw_xml: Some("<nmaprun/>".into()),
            raw_xml_path: None,
        };
        storage.finish_scan(id, &outcome, &run.hosts).unwrap();
        let summary = storage.scan(id).unwrap();
        assert_eq!(summary.status, ScanStatus::Finished);
        assert_eq!((summary.host_count, summary.online_count), (4, 2));
        assert_eq!(summary.open_port_count, 2);
        assert!(summary.has_raw_xml);
        assert_eq!(summary.request, request());
        let hosts = storage.scan_hosts(id).unwrap();
        assert_eq!(hosts.len(), 2);
        let router = &hosts[0];
        assert_eq!(router.vendor.as_deref(), Some("AVM GmbH"));
        assert_eq!(router.ports.len(), 3);
        assert_eq!(router.os_matches.len(), 2);
        assert_eq!(router.trace.len(), 1);
        assert_eq!(router.ports[0].port, 53, "ports come in order");
        let https = router.ports.iter().find(|p| p.port == 443).unwrap();
        assert_eq!(https.scripts[0].id, "ssl-cert");
        assert_eq!(https.category, ServiceCategory::Web);

        let second = storage
            .insert_scan("again", &request(), "nmap", None, 3000)
            .unwrap();
        let known = storage
            .known_ips(&["192.168.1.1".into(), "10.0.0.9".into()], second)
            .unwrap();
        assert_eq!(known.into_iter().collect::<Vec<_>>(), ["192.168.1.1"]);
        assert_eq!(
            storage
                .list_scans(10, 0)
                .unwrap()
                .iter()
                .map(|s| s.id)
                .collect::<Vec<_>>(),
            [second, id]
        );
        assert_eq!(storage.fail_running_scans("weg", 4000).unwrap(), 1);
        assert_eq!(storage.scan(second).unwrap().status, ScanStatus::Failed);

        assert_eq!(storage.delete_scan(id).unwrap(), None);
        assert!(storage.scan(id).is_err());
        let left: i64 = storage
            .conn()
            .query_row("SELECT COUNT(*) FROM scan_ports", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0, "ports go with their scan");
    }
}
