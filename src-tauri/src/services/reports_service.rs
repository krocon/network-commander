//! Reports & History (prompt 012): one timeline over scans, captures, speed tests, monitoring
//! snapshots, alerts and network changes; the network evolution of a period; stored reports and
//! the data a report is built from (`ReportData`, exported by `export_service`).

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::capture::CaptureSummary;
use crate::models::iperf::{
    SpeedTestComparison, SpeedTestDetail, SpeedTestStatus, SpeedTestSummary,
};
use crate::models::now_ms;
use crate::models::reports::ChartImage;
use crate::models::reports::{
    EvolutionPoint, HistoryFilter, HistoryItem, HistoryPage, MonitoringSnapshotSummary,
    NetworkChange, NetworkEvolution, ReportSpec, ReportSummary, HISTORY_KINDS,
};
use crate::models::scanner::{ScanHost, ScanStatus, ScanSummary};
use crate::models::zabbix::{ProblemFilter, ZabbixDashboardSummary, ZabbixProblem};
use crate::services::export_service;
use crate::services::nmap_diff::{self, HostDiff};
use crate::services::storage_service::Storage;
use crate::services::zabbix_service::ZabbixService;
use crate::services::{capture_store, iperf_analytics, iperf_store, scan_store};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

/// Migration 10.
pub const MIGRATION: &str = "
    CREATE TABLE reports (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id       INTEGER NOT NULL DEFAULT 1,
        title            TEXT NOT NULL,
        report_type      TEXT NOT NULL,
        summary_json     TEXT NOT NULL,
        source_refs_json TEXT NOT NULL,
        file_path        TEXT,
        format           TEXT NOT NULL,
        created_at       INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX reports_project ON reports (project_id, created_at DESC);
    CREATE TABLE monitoring_snapshots (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id   INTEGER NOT NULL DEFAULT 1,
        server_id    INTEGER NOT NULL,
        server_name  TEXT NOT NULL,
        captured_at  INTEGER NOT NULL,
        summary_json TEXT NOT NULL,
        alerts_json  TEXT NOT NULL
    ) STRICT;
    CREATE INDEX monitoring_snapshots_project ON monitoring_snapshots (project_id, captured_at DESC);
    CREATE TABLE network_changes (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id  INTEGER NOT NULL DEFAULT 1,
        detected_at INTEGER NOT NULL,
        change_kind TEXT NOT NULL,
        host_ip     TEXT NOT NULL,
        hostname    TEXT,
        detail      TEXT NOT NULL,
        scan_a_id   INTEGER,
        scan_b_id   INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX network_changes_project ON network_changes (project_id, detected_at DESC);
";

/// A stored alert: event id, title, detail, time.
pub type AlertRow = (i64, String, Option<String>, i64);

/// Changes of one scan stored at most (a /16 sweep could differ in thousands of ports).
const MAX_CHANGES_PER_SCAN: usize = 5000;

/// Network changes of `b` against `a`, one per device or port.
pub fn changes_from_diff(diff: &HostDiff) -> Vec<(&'static str, String, Option<String>, String)> {
    let mut out = Vec::new();
    for h in &diff.added {
        out.push((
            "device_added",
            h.key.clone(),
            h.hostname.clone(),
            format!("neu, {} offene Ports", h.open_ports),
        ));
    }
    for h in &diff.removed {
        out.push((
            "device_removed",
            h.key.clone(),
            h.hostname.clone(),
            "nicht mehr erreichbar".into(),
        ));
    }
    for c in &diff.changed {
        let port = |p: &crate::models::scanner::DiffPort| match &p.service {
            Some(s) => format!("{}/{} {s}", p.port, p.protocol),
            None => format!("{}/{}", p.port, p.protocol),
        };
        for p in &c.opened {
            out.push((
                "port_opened",
                c.host.key.clone(),
                c.host.hostname.clone(),
                port(p),
            ));
        }
        for p in &c.closed {
            out.push((
                "port_closed",
                c.host.key.clone(),
                c.host.hostname.clone(),
                port(p),
            ));
        }
        for s in &c.service_changes {
            out.push((
                "service_changed",
                c.host.key.clone(),
                c.host.hostname.clone(),
                format!("{}/{}: {} → {}", s.port, s.protocol, s.before, s.after),
            ));
        }
    }
    out.truncate(MAX_CHANGES_PER_SCAN);
    out
}

fn change_row(r: &rusqlite::Row) -> rusqlite::Result<NetworkChange> {
    Ok(NetworkChange {
        id: r.get(0)?,
        detected_at: r.get(1)?,
        change_kind: r.get(2)?,
        host_ip: r.get(3)?,
        hostname: r.get(4)?,
        detail: r.get(5)?,
        scan_a_id: r.get(6)?,
        scan_b_id: r.get(7)?,
    })
}

const CHANGE_COLUMNS: &str =
    "id, detected_at, change_kind, host_ip, hostname, detail, scan_a_id, scan_b_id";

fn report_row(r: &rusqlite::Row) -> rusqlite::Result<ReportSummary> {
    let path: Option<String> = r.get(5)?;
    let size = path
        .as_deref()
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| m.len());
    Ok(ReportSummary {
        id: r.get(0)?,
        project_id: r.get(1)?,
        title: r.get(2)?,
        report_type: r.get(3)?,
        format: r.get(4)?,
        file_missing: path.is_some() && size.is_none(),
        file_size: size,
        file_path: path,
        created_at: r.get(6)?,
    })
}

fn snapshot_row(r: &rusqlite::Row) -> rusqlite::Result<MonitoringSnapshotSummary> {
    let summary: String = r.get(4)?;
    let z: Option<ZabbixDashboardSummary> = serde_json::from_str(&summary).ok();
    Ok(MonitoringSnapshotSummary {
        id: r.get(0)?,
        server_id: r.get(1)?,
        server_name: r.get(2)?,
        captured_at: r.get(3)?,
        total_hosts: z.as_ref().map(|z| z.total_hosts).unwrap_or(0),
        unavailable_hosts: z.as_ref().map(|z| z.unavailable_hosts).unwrap_or(0),
        active_problems: z.as_ref().map(|z| z.active_problems).unwrap_or(0),
    })
}

impl Storage {
    /// Stores the changes of scan `b` against `a` under the project of `b`.
    pub fn record_network_changes(&self, a: i64, b: i64, diff: &HostDiff) -> AppResult<usize> {
        let changes = changes_from_diff(diff);
        let mut conn = self.conn();
        let (project, at): (i64, i64) = conn.query_row(
            "SELECT project_id, COALESCE(finished_at, started_at) FROM scans WHERE id = ?1",
            [b],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO network_changes (project_id, detected_at, change_kind, host_ip, hostname, \
                 detail, scan_a_id, scan_b_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for (kind, ip, host, detail) in &changes {
                stmt.execute(params![project, at, kind, ip, host, detail, a, b])?;
            }
        }
        tx.commit()?;
        Ok(changes.len())
    }

    pub fn network_changes(
        &self,
        project: i64,
        from: i64,
        to: i64,
        limit: u32,
    ) -> AppResult<Vec<NetworkChange>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {CHANGE_COLUMNS} FROM network_changes WHERE project_id = ?1 \
             AND detected_at >= ?2 AND detected_at <= ?3 ORDER BY detected_at DESC, id DESC LIMIT ?4"
        ))?;
        let rows = stmt.query_map(params![project, from, to, limit], change_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn insert_monitoring_snapshot(
        &self,
        project: i64,
        server: i64,
        server_name: &str,
        summary: &ZabbixDashboardSummary,
        alerts: &[ZabbixProblem],
    ) -> AppResult<MonitoringSnapshotSummary> {
        let at = now_ms();
        let id = {
            let conn = self.conn();
            conn.execute(
                "INSERT INTO monitoring_snapshots (project_id, server_id, server_name, captured_at, \
                 summary_json, alerts_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    project,
                    server,
                    server_name,
                    at,
                    serde_json::to_string(summary).unwrap_or_else(|_| "{}".into()),
                    serde_json::to_string(alerts).unwrap_or_else(|_| "[]".into()),
                ],
            )?;
            conn.last_insert_rowid()
        };
        Ok(MonitoringSnapshotSummary {
            id,
            server_id: server,
            server_name: server_name.to_owned(),
            captured_at: at,
            total_hosts: summary.total_hosts,
            unavailable_hosts: summary.unavailable_hosts,
            active_problems: summary.active_problems,
        })
    }

    pub fn monitoring_snapshots(
        &self,
        project: i64,
        from: i64,
        to: i64,
    ) -> AppResult<Vec<(MonitoringSnapshotSummary, Vec<serde_json::Value>)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, server_id, server_name, captured_at, summary_json, alerts_json \
             FROM monitoring_snapshots WHERE project_id = ?1 AND captured_at >= ?2 AND captured_at <= ?3 \
             ORDER BY captured_at DESC LIMIT 1000",
        )?;
        let rows = stmt.query_map(params![project, from, to], |r| {
            let alerts: String = r.get(5)?;
            Ok((
                snapshot_row(r)?,
                serde_json::from_str(&alerts).unwrap_or_default(),
            ))
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn delete_monitoring_snapshot(&self, id: i64) -> AppResult<()> {
        self.conn()
            .execute("DELETE FROM monitoring_snapshots WHERE id = ?1", [id])?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn insert_report(
        &self,
        project: i64,
        title: &str,
        report_type: &str,
        summary: &str,
        refs: &str,
        path: Option<&str>,
        format: &str,
    ) -> AppResult<i64> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO reports (project_id, title, report_type, summary_json, source_refs_json, \
             file_path, format, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                project,
                title,
                report_type,
                summary,
                refs,
                path,
                format,
                now_ms()
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn reports(&self, project: i64) -> AppResult<Vec<ReportSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, project_id, title, report_type, format, file_path, created_at FROM reports \
             WHERE project_id = ?1 ORDER BY created_at DESC, id DESC LIMIT 500",
        )?;
        let rows = stmt.query_map([project], report_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn report(&self, id: i64) -> AppResult<(ReportSummary, String)> {
        self.conn()
            .query_row(
                "SELECT id, project_id, title, report_type, format, file_path, created_at, summary_json \
                 FROM reports WHERE id = ?1",
                [id],
                |r| Ok((report_row(r)?, r.get(7)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, format!("Report {id} gibt es nicht")))
    }

    /// Deletes the entry; the exported file stays where the user saved it.
    pub fn delete_report(&self, id: i64) -> AppResult<()> {
        let n = self
            .conn()
            .execute("DELETE FROM reports WHERE id = ?1", [id])?;
        if n == 0 {
            return Err(AppError::new(
                ErrorCode::NotFound,
                format!("Report {id} gibt es nicht"),
            ));
        }
        Ok(())
    }

    /// Every capture file path (the export must never overwrite one).
    pub fn capture_paths(&self) -> AppResult<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT file_path FROM captures")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn period_scans(&self, project: i64, from: i64, to: i64) -> AppResult<Vec<ScanSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM scans WHERE project_id = ?1 AND started_at >= ?2 AND started_at <= ?3 \
             ORDER BY started_at DESC, id DESC LIMIT 2000",
            scan_store::SUMMARY_COLUMNS
        ))?;
        let rows = stmt.query_map(params![project, from, to], scan_store::summary)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn period_tests(&self, project: i64, from: i64, to: i64) -> AppResult<Vec<SpeedTestSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM speed_tests WHERE project_id = ?1 AND started_at >= ?2 AND started_at <= ?3 \
             ORDER BY started_at DESC, id DESC LIMIT 5000",
            iperf_store::COLUMNS
        ))?;
        let rows = stmt.query_map(params![project, from, to], iperf_store::summary)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn period_captures(&self, project: i64, from: i64, to: i64) -> AppResult<Vec<CaptureSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM captures WHERE project_id = ?1 AND started_at >= ?2 AND started_at <= ?3 \
             ORDER BY started_at DESC, id DESC LIMIT 2000",
            capture_store::COLUMNS
        ))?;
        let rows = stmt.query_map(params![project, from, to], capture_store::summary)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn period_alerts(&self, from: i64, to: i64) -> AppResult<Vec<AlertRow>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, title, detail, created_at FROM events WHERE kind = 'monitoring_alert' \
             AND created_at >= ?1 AND created_at <= ?2 ORDER BY created_at DESC LIMIT 2000",
        )?;
        let rows = stmt.query_map(params![from, to], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
}

fn period(from: Option<i64>, to: Option<i64>) -> (i64, i64) {
    (from.unwrap_or(0), to.unwrap_or(i64::MAX))
}

fn finished(s: &ScanSummary) -> bool {
    matches!(s.status, ScanStatus::Finished | ScanStatus::Stopped)
}

/// The timeline of the history; pure over what the storage read.
pub fn history_items(
    scans: &[ScanSummary],
    captures: &[CaptureSummary],
    tests: &[SpeedTestSummary],
    snapshots: &[MonitoringSnapshotSummary],
    alerts: &[AlertRow],
    changes: &[NetworkChange],
    exists: &dyn Fn(&str) -> bool,
) -> Vec<HistoryItem> {
    let mut items = Vec::new();
    for s in scans {
        items.push(HistoryItem {
            kind: "scan".into(),
            id: s.id,
            title: s.label.clone(),
            detail: format!(
                "{} · {} online · {} offene Ports · {}",
                s.targets.join(", "),
                s.online_count,
                s.open_port_count,
                match s.status {
                    ScanStatus::Finished => "fertig",
                    ScanStatus::Running => "läuft",
                    ScanStatus::Failed => "fehlgeschlagen",
                    ScanStatus::Stopped => "gestoppt",
                }
            ),
            timestamp: s.started_at,
            file_missing: false,
            ref_id: Some(s.id),
            ref_sub: None,
        });
    }
    for c in captures {
        let missing = !exists(&c.file_path);
        items.push(HistoryItem {
            kind: "capture".into(),
            id: c.id,
            title: c.name.clone(),
            detail: if missing {
                "Datei nicht mehr vorhanden".into()
            } else {
                format!("{} Pakete · {} Bytes", c.packet_count, c.byte_count)
            },
            timestamp: c.started_at,
            file_missing: missing,
            ref_id: Some(c.id),
            ref_sub: None,
        });
    }
    for t in tests {
        let r = &t.results;
        items.push(HistoryItem {
            kind: "speedTest".into(),
            id: t.id,
            title: t.label.clone(),
            detail: format!(
                "{} · {}",
                t.config.server_address,
                match (t.status, r.avg_bps) {
                    (SpeedTestStatus::Finished, Some(bps)) => format!("{:.1} Mbit/s", bps / 1e6),
                    (SpeedTestStatus::Finished, None) => "ohne Ergebnis".into(),
                    (status, _) => format!("{status:?}").to_lowercase(),
                }
            ),
            timestamp: t.started_at,
            file_missing: false,
            ref_id: Some(t.id),
            ref_sub: None,
        });
    }
    for s in snapshots {
        items.push(HistoryItem {
            kind: "monitoringSnapshot".into(),
            id: s.id,
            title: format!("Monitoring {}", s.server_name),
            detail: format!(
                "{} Hosts · {} nicht erreichbar · {} Probleme",
                s.total_hosts, s.unavailable_hosts, s.active_problems
            ),
            timestamp: s.captured_at,
            file_missing: false,
            ref_id: Some(s.server_id),
            ref_sub: None,
        });
    }
    for (id, title, detail, at) in alerts {
        items.push(HistoryItem {
            kind: "alert".into(),
            id: *id,
            title: title.clone(),
            detail: detail.clone().unwrap_or_default(),
            timestamp: *at,
            file_missing: false,
            ref_id: None,
            ref_sub: None,
        });
    }
    for c in changes {
        items.push(HistoryItem {
            kind: "networkChange".into(),
            id: c.id,
            title: format!(
                "{}: {}{}",
                change_label(&c.change_kind),
                c.host_ip,
                c.hostname
                    .as_ref()
                    .map(|h| format!(" ({h})"))
                    .unwrap_or_default()
            ),
            detail: c.detail.clone(),
            timestamp: c.detected_at,
            file_missing: false,
            ref_id: Some(c.scan_b_id),
            ref_sub: None,
        });
    }
    items.sort_by(|a, b| {
        b.timestamp
            .cmp(&a.timestamp)
            .then(a.kind.cmp(&b.kind))
            .then(b.id.cmp(&a.id))
    });
    items
}

pub fn change_label(kind: &str) -> &'static str {
    match kind {
        "device_added" => "Neues Gerät",
        "device_removed" => "Gerät verschwunden",
        "port_opened" => "Port geöffnet",
        "port_closed" => "Port geschlossen",
        "service_changed" => "Dienst geändert",
        _ => "Änderung",
    }
}

/// Device and port counts per finished scan, oldest first, and the change totals.
pub fn evolution(scans: &[ScanSummary], changes: Vec<NetworkChange>) -> NetworkEvolution {
    let mut points: Vec<EvolutionPoint> = scans
        .iter()
        .filter(|s| finished(s))
        .map(|s| EvolutionPoint {
            t: s.finished_at.unwrap_or(s.started_at),
            scan_id: s.id,
            devices: s.online_count,
            open_ports: s.open_port_count,
        })
        .collect();
    points.sort_by_key(|p| (p.t, p.scan_id));
    let count = |k: &str| changes.iter().filter(|c| c.change_kind == k).count() as u32;
    NetworkEvolution {
        points,
        devices_added: count("device_added"),
        devices_removed: count("device_removed"),
        ports_opened: count("port_opened"),
        ports_closed: count("port_closed"),
        services_changed: count("service_changed"),
        changes,
    }
}

/// Everything a report shows; stored as `summary_json`, so a report can be exported again.
#[derive(Debug, Clone, Default, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportData {
    pub schema_version: u32,
    pub title: String,
    pub project: String,
    pub from_ms: Option<i64>,
    pub to_ms: Option<i64>,
    pub created_at: i64,
    pub app_version: String,
    pub summary: Vec<String>,
    pub kpis: Vec<(String, String)>,
    pub sections: Vec<ReportSection>,
}

/// A titled table of a report.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportSection {
    /// Stable key (`scans`, `hosts-12`, `changes` …), also the CSV/XML element name.
    pub key: String,
    pub title: String,
    pub note: Option<String>,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
}

fn dt(ms: i64) -> String {
    chrono_like(ms)
}

/// `2026-11-28 14:05` in UTC (no time zone library; the PDF says UTC).
pub fn chrono_like(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // civil from days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}",
        rem / 3600,
        (rem % 3600) / 60
    )
}

fn mbit(v: Option<f64>) -> String {
    v.map(|b| format!("{:.1}", b / 1e6))
        .unwrap_or_else(|| "–".into())
}

fn opt(v: Option<f64>, digits: usize) -> String {
    v.map(|x| format!("{x:.digits$}"))
        .unwrap_or_else(|| "–".into())
}

pub fn hosts_section(scan: &ScanSummary, hosts: &[ScanHost]) -> ReportSection {
    ReportSection {
        key: format!("hosts-{}", scan.id),
        title: format!("Geräte aus Scan #{} „{}“", scan.id, scan.label),
        note: Some(format!("Ziele: {}", scan.targets.join(", "))),
        columns: [
            "IP",
            "Hostname",
            "MAC",
            "Hersteller",
            "Betriebssystem",
            "Offene Ports",
        ]
        .map(String::from)
        .to_vec(),
        rows: hosts
            .iter()
            .map(|h| {
                vec![
                    h.ip.clone().or_else(|| h.ipv6.clone()).unwrap_or_default(),
                    h.hostname.clone().unwrap_or_default(),
                    h.mac.clone().unwrap_or_default(),
                    h.vendor.clone().unwrap_or_default(),
                    h.os_name.clone().unwrap_or_default(),
                    h.ports
                        .iter()
                        .filter(|p| p.state == "open")
                        .map(|p| match &p.service_name {
                            Some(s) => format!("{}/{} {s}", p.port, p.protocol),
                            None => format!("{}/{}", p.port, p.protocol),
                        })
                        .collect::<Vec<_>>()
                        .join(", "),
                ]
            })
            .collect(),
    }
}

pub fn scan_diff_section(a: &ScanSummary, b: &ScanSummary, diff: &HostDiff) -> ReportSection {
    let rows = changes_from_diff(diff)
        .into_iter()
        .map(|(kind, ip, host, detail)| {
            vec![
                change_label(kind).to_owned(),
                ip,
                host.unwrap_or_default(),
                detail,
            ]
        })
        .collect::<Vec<_>>();
    ReportSection {
        key: "scan-compare".into(),
        title: format!("Vergleich Scan #{} → Scan #{}", a.id, b.id),
        note: Some(format!(
            "{} neue, {} verschwundene, {} geänderte, {} unveränderte Geräte",
            diff.added.len(),
            diff.removed.len(),
            diff.changed.len(),
            diff.unchanged
        )),
        columns: ["Änderung", "Adresse", "Hostname", "Detail"]
            .map(String::from)
            .to_vec(),
        rows,
    }
}

pub fn test_compare_section(c: &SpeedTestComparison) -> ReportSection {
    ReportSection {
        key: "test-compare".into(),
        title: format!(
            "Vergleich Speed Test #{} → #{}",
            c.a.summary.id, c.b.summary.id
        ),
        note: Some(format!(
            "{} gegen {}",
            c.a.summary.config.server_address, c.b.summary.config.server_address
        )),
        columns: ["Kennzahl", "A", "B", "Differenz"]
            .map(String::from)
            .to_vec(),
        rows: c
            .deltas
            .iter()
            .map(|d| {
                vec![
                    metric_label(&d.metric).to_owned(),
                    opt(d.a, 2),
                    opt(d.b, 2),
                    d.delta_pct
                        .map(|p| format!("{p:+.1} %"))
                        .unwrap_or_else(|| "–".into()),
                ]
            })
            .collect(),
    }
}

fn metric_label(m: &str) -> &str {
    match m {
        "downloadBps" => "Download (bit/s)",
        "uploadBps" => "Upload (bit/s)",
        "avgBps" => "Durchsatz Ø (bit/s)",
        "maxBps" => "Durchsatz max (bit/s)",
        "minBps" => "Durchsatz min (bit/s)",
        "jitterMs" => "Jitter (ms)",
        "packetLossPct" => "Paketverlust (%)",
        "retransmits" => "Retransmits",
        other => other,
    }
}

pub struct ReportsService {
    storage: Arc<Storage>,
    zabbix: Arc<ZabbixService>,
    database: std::path::PathBuf,
}

impl ReportsService {
    pub fn new(
        storage: Arc<Storage>,
        zabbix: Arc<ZabbixService>,
        database: std::path::PathBuf,
    ) -> Self {
        Self {
            storage,
            zabbix,
            database,
        }
    }

    /// Builds the report of `spec` in its format and writes it to `target` (from the native
    /// dialog), atomically; stores the report with its data and spec.
    pub fn export(
        &self,
        spec: &ReportSpec,
        charts: &[ChartImage],
        target: &Path,
    ) -> AppResult<ReportSummary> {
        if !export_service::FORMATS.contains(&spec.format.as_str()) {
            return Err(AppError::invalid(format!(
                "unbekanntes Format „{}“",
                spec.format
            )));
        }
        export_service::check_target(target, &self.database, &self.storage.capture_paths()?)?;
        let data = self.collect(spec)?;
        match spec.format.as_str() {
            "pdf" => {
                let charts = export_service::decode_charts(charts)?;
                export_service::write_atomic(target, &export_service::to_pdf(&data, &charts)?)?;
            }
            "csv" => {
                export_service::write_atomic(target, export_service::to_csv(&data).as_bytes())?
            }
            "json" => {
                let titles: Vec<String> = charts.iter().map(|c| c.title.clone()).collect();
                export_service::write_atomic(
                    target,
                    export_service::to_json(&data, &titles)?.as_bytes(),
                )?
            }
            "xml" => {
                export_service::write_atomic(target, export_service::to_xml(&data)?.as_bytes())?
            }
            _ => {
                let [id] = spec.capture_ids.as_slice() else {
                    return Err(AppError::invalid(
                        "für PCAPNG genau einen Mitschnitt auswählen",
                    ));
                };
                let capture = self.storage.capture(*id)?;
                export_service::copy_atomic(Path::new(&capture.file_path), target)?;
            }
        }
        let summary = serde_json::to_string(&data)
            .map_err(|e| AppError::new(ErrorCode::ExportFailed, e.to_string()))?;
        let refs = serde_json::to_string(spec)
            .map_err(|e| AppError::new(ErrorCode::ExportFailed, e.to_string()))?;
        let path = target.display().to_string();
        let id = self.storage.insert_report(
            spec.project_id,
            &data.title,
            if spec.kinds.len() == 1 {
                spec.kinds[0].as_str()
            } else {
                "combined"
            },
            &summary,
            &refs,
            Some(&path),
            &spec.format,
        )?;
        Ok(self.storage.report(id)?.0)
    }

    /// The spec a report was made with (to export it again).
    pub fn spec(&self, id: i64) -> AppResult<ReportSpec> {
        let json: String = self
            .storage
            .conn()
            .query_row(
                "SELECT source_refs_json FROM reports WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| {
                AppError::new(ErrorCode::NotFound, format!("Report {id} gibt es nicht"))
            })?;
        serde_json::from_str(&json).map_err(|e| AppError::new(ErrorCode::Storage, e.to_string()))
    }

    pub fn history(&self, f: &HistoryFilter) -> AppResult<HistoryPage> {
        for k in &f.kinds {
            if !HISTORY_KINDS.contains(&k.as_str()) {
                return Err(AppError::invalid(format!("unbekannte Art „{k}“")));
            }
        }
        if f.search.chars().count() > 200 {
            return Err(AppError::invalid("Suchtext ist zu lang"));
        }
        let want = |k: &str| f.kinds.is_empty() || f.kinds.iter().any(|x| x == k);
        let (from, to) = period(f.from_ms, f.to_ms);
        let s = &self.storage;
        let scans = if want("scan") {
            s.period_scans(f.project_id, from, to)?
        } else {
            vec![]
        };
        let captures = if want("capture") {
            s.period_captures(f.project_id, from, to)?
        } else {
            vec![]
        };
        let tests = if want("speedTest") {
            s.period_tests(f.project_id, from, to)?
        } else {
            vec![]
        };
        let snapshots: Vec<MonitoringSnapshotSummary> = if want("monitoringSnapshot") {
            s.monitoring_snapshots(f.project_id, from, to)?
                .into_iter()
                .map(|(x, _)| x)
                .collect()
        } else {
            vec![]
        };
        let alerts = if want("alert") {
            s.period_alerts(from, to)?
        } else {
            vec![]
        };
        let changes = if want("networkChange") {
            s.network_changes(f.project_id, from, to, 5000)?
        } else {
            vec![]
        };
        let mut items = history_items(
            &scans,
            &captures,
            &tests,
            &snapshots,
            &alerts,
            &changes,
            &|p| Path::new(p).exists(),
        );
        let needle = f.search.trim().to_lowercase();
        if !needle.is_empty() {
            items.retain(|i| {
                i.title.to_lowercase().contains(&needle)
                    || i.detail.to_lowercase().contains(&needle)
            });
        }
        let mut counts: HashMap<&str, u32> = HashMap::new();
        for i in &items {
            *counts.entry(i.kind.as_str()).or_default() += 1;
        }
        let counts = HISTORY_KINDS
            .iter()
            .map(|k| ((*k).to_owned(), counts.get(k).copied().unwrap_or(0)))
            .collect();
        let total = items.len() as u32;
        let items = items
            .into_iter()
            .skip(f.offset as usize)
            .take(f.limit.clamp(1, 1000) as usize)
            .collect();
        Ok(HistoryPage {
            items,
            total,
            counts,
        })
    }

    pub fn evolution(
        &self,
        project: i64,
        from: Option<i64>,
        to: Option<i64>,
    ) -> AppResult<NetworkEvolution> {
        let (from, to) = period(from, to);
        let scans = self.storage.period_scans(project, from, to)?;
        let changes = self.storage.network_changes(project, from, to, 5000)?;
        Ok(evolution(&scans, changes))
    }

    /// Asks Zabbix now and keeps the state (summary and open problems) in the history.
    pub async fn snapshot(
        &self,
        project: i64,
        server: i64,
    ) -> AppResult<MonitoringSnapshotSummary> {
        let name = self.storage.zabbix_server(server)?.name;
        let summary = self.zabbix.dashboard(server).await?;
        let problems = self
            .zabbix
            .problems(server, ProblemFilter::default())
            .await?;
        self.storage
            .insert_monitoring_snapshot(project, server, &name, &summary, &problems)
    }

    /// Collects the data of a report from SQLite (no Zabbix call: snapshots are the record).
    pub fn collect(&self, spec: &ReportSpec) -> AppResult<ReportData> {
        let title = spec.title.trim();
        if title.is_empty() || title.chars().count() > 200 || title.chars().any(char::is_control) {
            return Err(AppError::invalid("der Titel braucht 1 bis 200 Zeichen"));
        }
        for k in &spec.kinds {
            if !HISTORY_KINDS.contains(&k.as_str()) {
                return Err(AppError::invalid(format!("unbekannte Art „{k}“")));
            }
        }
        let project = self.storage.project(spec.project_id)?;
        let s = &self.storage;
        let (from, to) = period(spec.from_ms, spec.to_ms);
        let want = |k: &str| spec.kinds.is_empty() || spec.kinds.iter().any(|x| x == k);
        let mut data = ReportData {
            schema_version: 1,
            title: title.to_owned(),
            project: project.name.clone(),
            from_ms: spec.from_ms,
            to_ms: spec.to_ms,
            created_at: now_ms(),
            app_version: env!("CARGO_PKG_VERSION").into(),
            ..Default::default()
        };
        let pick = |ids: &[i64], id: i64| ids.is_empty() || ids.contains(&id);

        let scans: Vec<ScanSummary> = if want("scan") {
            s.period_scans(spec.project_id, from, to)?
                .into_iter()
                .filter(|x| pick(&spec.scan_ids, x.id))
                .collect()
        } else {
            vec![]
        };
        let tests: Vec<SpeedTestSummary> = if want("speedTest") {
            s.period_tests(spec.project_id, from, to)?
                .into_iter()
                .filter(|x| pick(&spec.test_ids, x.id))
                .collect()
        } else {
            vec![]
        };
        let captures: Vec<CaptureSummary> = if want("capture") {
            s.period_captures(spec.project_id, from, to)?
                .into_iter()
                .filter(|x| pick(&spec.capture_ids, x.id))
                .collect()
        } else {
            vec![]
        };
        let snapshots = if want("monitoringSnapshot") {
            s.monitoring_snapshots(spec.project_id, from, to)?
        } else {
            vec![]
        };
        let alerts = if want("alert") {
            s.period_alerts(from, to)?
        } else {
            vec![]
        };
        let changes = if want("networkChange") {
            s.network_changes(spec.project_id, from, to, 5000)?
        } else {
            vec![]
        };

        // management summary and KPIs
        let latest = scans.iter().find(|x| finished(x));
        let finished_tests: Vec<&SpeedTestSummary> = tests
            .iter()
            .filter(|t| t.status == SpeedTestStatus::Finished)
            .collect();
        data.summary.push(format!(
            "Projekt „{}“, Zeitraum {} bis {}.",
            project.name,
            spec.from_ms.map(dt).unwrap_or_else(|| "Beginn".into()),
            spec.to_ms.map(dt).unwrap_or_else(|| "heute".into())
        ));
        data.summary.push(format!(
            "Enthalten: {} Scans, {} Speed Tests, {} Mitschnitte, {} Monitoring-Snapshots, {} Alerts, {} Netzwerkänderungen.",
            scans.len(),
            tests.len(),
            captures.len(),
            snapshots.len(),
            alerts.len(),
            changes.len()
        ));
        if let Some(l) = latest {
            data.summary.push(format!(
                "Letzter Scan „{}“: {} Geräte erreichbar, {} offene Ports.",
                l.label, l.online_count, l.open_port_count
            ));
            data.kpis
                .push(("Geräte (letzter Scan)".into(), l.online_count.to_string()));
            data.kpis
                .push(("Offene Ports".into(), l.open_port_count.to_string()));
        }
        if !finished_tests.is_empty() {
            let st = iperf_analytics::stats(finished_tests.iter().map(|t| t.results.avg_bps));
            data.summary.push(format!(
                "Durchsatz: Median {} Mbit/s über {} Messungen (min {}, max {}).",
                mbit(st.median),
                st.count,
                mbit(st.min),
                mbit(st.max)
            ));
            data.kpis
                .push(("Durchsatz Median (Mbit/s)".into(), mbit(st.median)));
        }
        if let Some((snap, _)) = snapshots.first() {
            data.kpis.push((
                "Aktive Probleme (letzter Snapshot)".into(),
                snap.active_problems.to_string(),
            ));
        }
        let added = changes
            .iter()
            .filter(|c| c.change_kind == "device_added")
            .count();
        let removed = changes
            .iter()
            .filter(|c| c.change_kind == "device_removed")
            .count();
        let opened = changes
            .iter()
            .filter(|c| c.change_kind == "port_opened")
            .count();
        if !changes.is_empty() {
            data.summary.push(format!(
                "Änderungen: {added} neue und {removed} verschwundene Geräte, {opened} neu geöffnete Ports."
            ));
        }
        data.kpis.push(("Neue Geräte".into(), added.to_string()));
        data.kpis.push(("Alerts".into(), alerts.len().to_string()));

        // sections
        if !scans.is_empty() {
            data.sections.push(ReportSection {
                key: "scans".into(),
                title: "Netzwerk-Scans".into(),
                note: None,
                columns: [
                    "#",
                    "Bezeichnung",
                    "Ziele",
                    "Start",
                    "Status",
                    "Online",
                    "Offene Ports",
                ]
                .map(String::from)
                .to_vec(),
                rows: scans
                    .iter()
                    .map(|x| {
                        vec![
                            x.id.to_string(),
                            x.label.clone(),
                            x.targets.join(", "),
                            dt(x.started_at),
                            format!("{:?}", x.status).to_lowercase(),
                            x.online_count.to_string(),
                            x.open_port_count.to_string(),
                        ]
                    })
                    .collect(),
            });
            // hosts of the newest finished scan, or of each explicitly chosen scan
            let detailed: Vec<&ScanSummary> = if spec.scan_ids.is_empty() {
                latest.into_iter().collect()
            } else {
                scans.iter().filter(|x| finished(x)).collect()
            };
            for x in detailed.into_iter().take(10) {
                data.sections.push(hosts_section(x, &s.scan_hosts(x.id)?));
            }
        }
        if let Some((a, b)) = spec.compare_scans {
            let (sa, sb) = (s.scan(a)?, s.scan(b)?);
            let diff = nmap_diff::compare(&s.scan_hosts(a)?, &s.scan_hosts(b)?);
            data.sections.push(scan_diff_section(&sa, &sb, &diff));
        }
        if !tests.is_empty() {
            data.sections.push(ReportSection {
                key: "speed-tests".into(),
                title: "Speed Tests".into(),
                note: None,
                columns: [
                    "#",
                    "Bezeichnung",
                    "Server",
                    "Standort",
                    "Start",
                    "Download Mbit/s",
                    "Upload Mbit/s",
                    "Jitter ms",
                    "Verlust %",
                ]
                .map(String::from)
                .to_vec(),
                rows: tests
                    .iter()
                    .map(|t| {
                        vec![
                            t.id.to_string(),
                            t.label.clone(),
                            t.config.server_address.clone(),
                            t.location.clone().unwrap_or_default(),
                            dt(t.started_at),
                            mbit(t.results.download_bps),
                            mbit(t.results.upload_bps),
                            opt(t.results.jitter_ms, 2),
                            opt(t.results.packet_loss_pct, 2),
                        ]
                    })
                    .collect(),
            });
        }
        if let Some((a, b)) = spec.compare_tests {
            let detail = |id: i64| -> AppResult<SpeedTestDetail> {
                Ok(SpeedTestDetail {
                    summary: s.speed_test(id)?,
                    intervals: s.speed_test_intervals(id)?,
                })
            };
            let c = iperf_analytics::compare(detail(a)?, detail(b)?);
            data.sections.push(test_compare_section(&c));
        }
        if !captures.is_empty() {
            data.sections.push(ReportSection {
                key: "captures".into(),
                title: "Packet Captures".into(),
                note: None,
                columns: [
                    "#",
                    "Name",
                    "Interface",
                    "Start",
                    "Pakete",
                    "Bytes",
                    "Datei",
                ]
                .map(String::from)
                .to_vec(),
                rows: captures
                    .iter()
                    .map(|c| {
                        vec![
                            c.id.to_string(),
                            c.name.clone(),
                            c.interface_name.clone().unwrap_or_default(),
                            dt(c.started_at),
                            c.packet_count.to_string(),
                            c.byte_count.to_string(),
                            if Path::new(&c.file_path).exists() {
                                c.file_path.clone()
                            } else {
                                "Datei nicht mehr vorhanden".into()
                            },
                        ]
                    })
                    .collect(),
            });
        }
        if !snapshots.is_empty() {
            data.sections.push(ReportSection {
                key: "monitoring".into(),
                title: "Monitoring-Snapshots".into(),
                note: None,
                columns: ["Zeit", "Server", "Hosts", "Nicht erreichbar", "Probleme"]
                    .map(String::from)
                    .to_vec(),
                rows: snapshots
                    .iter()
                    .map(|(x, _)| {
                        vec![
                            dt(x.captured_at),
                            x.server_name.clone(),
                            x.total_hosts.to_string(),
                            x.unavailable_hosts.to_string(),
                            x.active_problems.to_string(),
                        ]
                    })
                    .collect(),
            });
        }
        if !alerts.is_empty() {
            data.sections.push(ReportSection {
                key: "alerts".into(),
                title: "Alerts".into(),
                note: Some("Neue Zabbix-Probleme ab Schweregrad „Hoch“".into()),
                columns: ["Zeit", "Alert", "Detail"].map(String::from).to_vec(),
                rows: alerts
                    .iter()
                    .map(|(_, t, d, at)| vec![dt(*at), t.clone(), d.clone().unwrap_or_default()])
                    .collect(),
            });
        }
        if !changes.is_empty() {
            data.sections.push(ReportSection {
                key: "changes".into(),
                title: "Netzwerkänderungen".into(),
                note: None,
                columns: ["Zeit", "Änderung", "Adresse", "Hostname", "Detail", "Scan"]
                    .map(String::from)
                    .to_vec(),
                rows: changes
                    .iter()
                    .map(|c| {
                        vec![
                            dt(c.detected_at),
                            change_label(&c.change_kind).to_owned(),
                            c.host_ip.clone(),
                            c.hostname.clone().unwrap_or_default(),
                            c.detail.clone(),
                            format!("#{}", c.scan_b_id),
                        ]
                    })
                    .collect(),
            });
        }
        Ok(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::iperf::{SpeedTestMode, SpeedTestResults};
    use crate::models::scanner::{ScanPort, ServiceCategory};
    use crate::models::NewEvent;
    use crate::models::Severity;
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
            hostname: Some(format!("h-{ip}")),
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
                    // with a product: the diff compares services only when one was detected
                    product: Some(format!("{s}d")),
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

    fn scan(s: &Storage, at: i64, hosts: &[ScanHost]) -> i64 {
        let id = s.insert_scan("LAN", &request(), "nmap", None, at).unwrap();
        s.finish_scan(
            id,
            &ScanOutcome {
                status: ScanStatus::Finished,
                finished_at: at + 5,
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

    fn service() -> (ReportsService, Arc<Storage>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let zabbix = Arc::new(ZabbixService::new(
            storage.clone(),
            Arc::new(MemorySecretStore::default()),
            EventLog::new(storage.clone(), Arc::new(Recorder::default())),
        ));
        let db = dir.path().join("network-commander.sqlite");
        (
            ReportsService::new(storage.clone(), zabbix, db),
            storage,
            dir,
        )
    }

    /// Three scans: B adds a host and a port, C drops a host and changes a service.
    fn three_scans(s: &Storage) -> (i64, i64, i64) {
        let a = scan(
            s,
            1000,
            &[host("10.0.0.1", &[(22, "ssh")]), host("10.0.0.2", &[])],
        );
        let b = scan(
            s,
            2000,
            &[
                host("10.0.0.1", &[(22, "ssh"), (443, "https")]),
                host("10.0.0.2", &[]),
                host("10.0.0.3", &[(80, "http")]),
            ],
        );
        let c = scan(
            s,
            3000,
            &[
                host("10.0.0.1", &[(22, "ssh"), (443, "nginx")]),
                host("10.0.0.3", &[(80, "http")]),
            ],
        );
        for (x, y) in [(a, b), (b, c)] {
            let diff = nmap_diff::compare(&s.scan_hosts(x).unwrap(), &s.scan_hosts(y).unwrap());
            s.record_network_changes(x, y, &diff).unwrap();
        }
        (a, b, c)
    }

    #[test]
    fn evolution_over_three_scans() {
        let (svc, s, _d) = service();
        let (a, b, c) = three_scans(&s);
        let e = svc.evolution(1, None, None).unwrap();
        assert_eq!(
            e.points
                .iter()
                .map(|p| (p.scan_id, p.devices, p.open_ports))
                .collect::<Vec<_>>(),
            [(a, 2, 1), (b, 3, 3), (c, 2, 3)]
        );
        assert_eq!(
            (
                e.devices_added,
                e.devices_removed,
                e.ports_opened,
                e.ports_closed
            ),
            (1, 1, 1, 0)
        );
        assert_eq!(e.services_changed, 1, "443 https → nginx");
        assert!(e.changes.iter().any(|c| c.change_kind == "service_changed"
            && c.detail.contains("https httpsd → nginx nginxd")));
        let only_b = svc.evolution(1, Some(1500), Some(2500)).unwrap();
        assert_eq!(only_b.points.len(), 1);
        assert_eq!(only_b.changes.len(), 2, "device_added and port_opened of B");
    }

    #[test]
    fn history_has_all_six_kinds_and_filters() {
        let (svc, s, dir) = service();
        three_scans(&s);
        let t = s
            .insert_speed_test(
                "Nachts",
                &config(SpeedTestMode::TcpClient),
                None,
                4000,
                &TestOrigin::default(),
            )
            .unwrap();
        s.finish_speed_test(
            t,
            SpeedTestStatus::Finished,
            &SpeedTestResults {
                avg_bps: Some(9.4e8),
                ..Default::default()
            },
            None,
            &[],
        )
        .unwrap();
        let file = dir.path().join("a.pcapng");
        std::fs::write(&file, b"pcap").unwrap();
        s.insert_capture(
            "da",
            &file.display().to_string(),
            None,
            None,
            false,
            false,
            4,
        )
        .unwrap();
        s.insert_capture("weg", "/nicht/da.pcapng", None, None, false, false, 0)
            .unwrap();
        s.insert_monitoring_snapshot(
            1,
            7,
            "Lab",
            &serde_json::from_value(serde_json::json!({
                "serverId": 7, "totalHosts": 5, "availableHosts": 4, "unavailableHosts": 1,
                "problemsBySeverity": [0,0,0,0,1,0], "activeProblems": 1, "networkThroughputBps": null,
                "cpuUsagePct": null, "memoryUsagePct": null, "interfaceTraffic": [],
                "networkLatencyMs": null, "systemAvailabilityPct": null, "refreshedAt": 0
            }))
            .unwrap(),
            &[],
        )
        .unwrap();
        s.insert_event(&NewEvent {
            kind: "monitoring_alert",
            severity: Severity::Error,
            title: "core: Link down".into(),
            detail: Some("Lab · Schweregrad 5".into()),
            source: "zabbix".into(),
        })
        .unwrap();

        let page = svc
            .history(&HistoryFilter {
                project_id: 1,
                limit: 100,
                ..Default::default()
            })
            .unwrap();
        let counts: HashMap<String, u32> = page.counts.into_iter().collect();
        for k in HISTORY_KINDS {
            assert!(counts[k] > 0, "{k} missing");
        }
        let gone = page.items.iter().find(|i| i.title == "weg").unwrap();
        assert!(gone.file_missing);
        assert_eq!(gone.detail, "Datei nicht mehr vorhanden");
        assert!(
            !page
                .items
                .iter()
                .find(|i| i.title == "da")
                .unwrap()
                .file_missing
        );

        let only = svc
            .history(&HistoryFilter {
                project_id: 1,
                kinds: vec!["networkChange".into()],
                search: "nginx".into(),
                limit: 100,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(only.total, 1);
        assert!(svc
            .history(&HistoryFilter {
                project_id: 1,
                kinds: vec!["bogus".into()],
                ..Default::default()
            })
            .is_err());
        let paged = svc
            .history(&HistoryFilter {
                project_id: 1,
                limit: 2,
                offset: 1,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(paged.items.len(), 2);
        assert_eq!(paged.total, page.total);
        assert!(svc
            .history(&HistoryFilter {
                project_id: 2,
                kinds: vec!["scan".into()],
                ..Default::default()
            })
            .unwrap()
            .items
            .is_empty());
    }

    #[test]
    fn a_full_report_exports_to_every_format() {
        let (svc, s, dir) = service();
        let (a, _b, c) = three_scans(&s);
        let file = dir.path().join("cap.pcapng");
        std::fs::write(&file, b"\x0a\x0d\x0d\x0apcapng").unwrap();
        let cap = s
            .insert_capture(
                "Büro",
                &file.display().to_string(),
                Some("en0"),
                None,
                true,
                true,
                10,
            )
            .unwrap();
        let spec = |format: &str| ReportSpec {
            title: "Monatsbericht November".into(),
            project_id: 1,
            from_ms: None,
            to_ms: None,
            kinds: vec![],
            scan_ids: vec![],
            test_ids: vec![],
            capture_ids: if format == "pcapng" {
                vec![cap]
            } else {
                vec![]
            },
            compare_scans: Some((a, c)),
            compare_tests: None,
            format: format.into(),
        };
        let data = svc.collect(&spec("pdf")).unwrap();
        let keys: Vec<&str> = data.sections.iter().map(|x| x.key.as_str()).collect();
        assert!(keys.contains(&"scans"));
        assert!(keys.contains(&"scan-compare"));
        assert!(keys.contains(&"changes"));
        assert!(keys.contains(&"captures"));
        assert!(keys.iter().any(|k| k.starts_with("hosts-")));
        assert!(data.summary[1].contains("3 Scans"));

        let chart = ChartImage {
            title: "Entwicklung".into(),
            png_base64: crate::services::export_service::tests::PNG.into(),
        };
        for format in ["pdf", "csv", "json", "xml", "pcapng"] {
            let target = dir.path().join(format!("report.{format}"));
            let r = svc
                .export(&spec(format), std::slice::from_ref(&chart), &target)
                .unwrap();
            assert_eq!(r.format, format);
            assert!(!r.file_missing);
            let bytes = std::fs::read(&target).unwrap();
            assert!(!bytes.is_empty(), "{format}");
        }
        assert!(std::fs::read(dir.path().join("report.pdf"))
            .unwrap()
            .starts_with(b"%PDF-"));
        assert_eq!(
            std::fs::read(dir.path().join("report.pcapng")).unwrap(),
            b"\x0a\x0d\x0d\x0apcapng"
        );
        assert_eq!(s.reports(1).unwrap().len(), 5);
        let again = svc.spec(s.reports(1).unwrap()[0].id).unwrap();
        assert_eq!(again.title, "Monatsbericht November");

        // never over the capture or the database, never a half file
        assert!(svc.export(&spec("csv"), &[], &file).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"\x0a\x0d\x0d\x0apcapng");
        assert!(svc
            .export(
                &spec("csv"),
                &[],
                &dir.path().join("network-commander.sqlite")
            )
            .is_err());
        let mut two = spec("pcapng");
        two.capture_ids = vec![];
        assert!(svc.export(&two, &[], &dir.path().join("x.pcapng")).is_err());
        let mut bad = spec("docx");
        bad.title = "x".into();
        assert!(svc.export(&bad, &[], &dir.path().join("x.docx")).is_err());
        let mut untitled = spec("csv");
        untitled.title = "  ".into();
        assert!(svc.collect(&untitled).is_err());
        assert!(!dir.path().join("x.pcapng").exists());

        std::fs::remove_file(dir.path().join("report.csv")).unwrap();
        let listed = s.reports(1).unwrap();
        assert!(
            listed
                .iter()
                .find(|r| r.format == "csv")
                .unwrap()
                .file_missing
        );
        s.delete_report(listed[0].id).unwrap();
        assert_eq!(s.reports(1).unwrap().len(), 4);
    }

    /// Prompt 013: a scan of 1000 hosts with 10 000 open ports: parse the XML, store, load,
    /// compare against a changed second scan, history, search and a PDF of everything.
    #[test]
    #[ignore]
    fn measure_large_scan() {
        use std::fmt::Write as _;
        use std::time::Instant;
        let xml = |shift: u16| {
            let mut x = String::from(
                "<?xml version=\"1.0\"?><nmaprun scanner=\"nmap\" version=\"7.98\"><runstats><hosts up=\"1000\" down=\"0\" total=\"1000\"/></runstats>",
            );
            for h in 0..1000u32 {
                let _ = write!(
                    x,
                    "<host><status state=\"up\" reason=\"syn-ack\"/><address addr=\"10.{}.{}.{}\" addrtype=\"ipv4\"/><hostnames><hostname name=\"host{h}.lan\"/></hostnames><ports>",
                    h / 65536 % 256,
                    h / 256 % 256,
                    h % 256
                );
                for p in 0..10u16 {
                    let port = 1000 + p * 7 + if h % 10 == 0 { shift } else { 0 };
                    let _ = write!(
                        x,
                        "<port protocol=\"tcp\" portid=\"{port}\"><state state=\"open\" reason=\"syn-ack\"/><service name=\"svc{p}\" product=\"prod {p}\" version=\"1.{p}\"/></port>"
                    );
                }
                x.push_str("</ports></host>");
            }
            x.push_str("</nmaprun>");
            x
        };
        let (svc, s, dir) = service();
        let _ = dir;
        let a_xml = xml(0);
        println!("XML: {} KiB", a_xml.len() / 1024);
        let t = Instant::now();
        let run = crate::services::nmap_xml::parse(&a_xml).unwrap();
        println!("parse 1000 hosts / 10000 ports: {:?}", t.elapsed());
        let store = |run: &crate::services::nmap_xml::NmapRun, at: i64| {
            let id = s.insert_scan("Groß", &request(), "nmap", None, at).unwrap();
            s.finish_scan(
                id,
                &ScanOutcome {
                    status: ScanStatus::Finished,
                    finished_at: at + 1,
                    host_count: 1000,
                    nmap_version: None,
                    error: None,
                    raw_xml: None,
                    raw_xml_path: None,
                },
                &run.hosts,
            )
            .unwrap();
            id
        };
        let t = Instant::now();
        let a = store(&run, 1000);
        println!("store in SQLite: {:?}", t.elapsed());
        let t = Instant::now();
        let hosts_a = s.scan_hosts(a).unwrap();
        println!("load {} hosts: {:?}", hosts_a.len(), t.elapsed());
        let b = store(&crate::services::nmap_xml::parse(&xml(3)).unwrap(), 2000);
        let hosts_b = s.scan_hosts(b).unwrap();
        let t = Instant::now();
        let diff = nmap_diff::compare(&hosts_a, &hosts_b);
        println!(
            "compare: {:?} ({} changed hosts)",
            t.elapsed(),
            diff.changed.len()
        );
        let t = Instant::now();
        let n = s.record_network_changes(a, b, &diff).unwrap();
        println!("store {n} network changes: {:?}", t.elapsed());
        let t = Instant::now();
        let page = svc
            .history(&HistoryFilter {
                project_id: 1,
                limit: 200,
                ..Default::default()
            })
            .unwrap();
        println!("history ({} entries): {:?}", page.total, t.elapsed());
        let t = Instant::now();
        let hits = s.global_search("host99", 1, 25).unwrap();
        println!("global search ({} hits): {:?}", hits.len(), t.elapsed());
        let t = Instant::now();
        let data = svc
            .collect(&ReportSpec {
                title: "Groß".into(),
                project_id: 1,
                from_ms: None,
                to_ms: None,
                kinds: vec![],
                scan_ids: vec![],
                test_ids: vec![],
                capture_ids: vec![],
                compare_scans: Some((a, b)),
                compare_tests: None,
                format: "pdf".into(),
            })
            .unwrap();
        println!("collect report: {:?}", t.elapsed());
        let t = Instant::now();
        let pdf = crate::services::export_service::to_pdf(&data, &[]).unwrap();
        println!("PDF: {} KiB in {:?}", pdf.len() / 1024, t.elapsed());
    }

    #[test]
    fn dates_are_utc_calendar_dates() {
        assert_eq!(chrono_like(0), "1970-01-01 00:00");
        assert_eq!(chrono_like(1_764_288_000_000), "2025-11-28 00:00");
        assert_eq!(chrono_like(951_782_400_000 + 3_660_000), "2000-02-29 01:01");
    }
}
