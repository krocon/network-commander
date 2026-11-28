//! The local SQLite database: settings, tool configuration and events. Later phases add their
//! tables (scans, profiles, measurements) as further migrations. PCAP files never go in here,
//! only their metadata.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{now_ms, AppEvent, NewEvent, Severity, ToolId};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// Every migration runs once, in order; `PRAGMA user_version` is the number of those applied.
const MIGRATIONS: &[&str] = &[
    "
    CREATE TABLE settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE tool_config (
        tool_id         TEXT PRIMARY KEY,
        executable_path TEXT,
        last_available  INTEGER,
        last_version    TEXT,
        updated_at      INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE events (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        kind       TEXT NOT NULL,
        severity   TEXT NOT NULL,
        title      TEXT NOT NULL,
        detail     TEXT,
        source     TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        read       INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX events_created_at ON events (created_at DESC);
",
    "
    CREATE TABLE scans (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        label           TEXT NOT NULL,
        targets_json    TEXT NOT NULL,
        options_json    TEXT NOT NULL,
        status          TEXT NOT NULL,
        started_at      INTEGER NOT NULL,
        finished_at     INTEGER,
        host_count      INTEGER NOT NULL DEFAULT 0,
        online_count    INTEGER NOT NULL DEFAULT 0,
        open_port_count INTEGER NOT NULL DEFAULT 0,
        nmap_version    TEXT,
        command_line    TEXT NOT NULL,
        error           TEXT,
        raw_xml         TEXT,
        raw_xml_path    TEXT
    ) STRICT;
    CREATE INDEX scans_started_at ON scans (started_at DESC);
    CREATE TABLE scan_hosts (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        scan_id         INTEGER NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
        ip              TEXT,
        ipv6            TEXT,
        hostname        TEXT,
        status          TEXT NOT NULL,
        reason          TEXT,
        mac             TEXT,
        vendor          TEXT,
        os_name         TEXT,
        os_version      TEXT,
        os_accuracy     INTEGER,
        device_type     TEXT,
        segment         TEXT,
        open_port_count INTEGER NOT NULL DEFAULT 0,
        last_seen       INTEGER NOT NULL,
        os_matches_json TEXT NOT NULL DEFAULT '[]',
        scripts_json    TEXT NOT NULL DEFAULT '[]',
        trace_json      TEXT NOT NULL DEFAULT '[]'
    ) STRICT;
    CREATE INDEX scan_hosts_scan_ip ON scan_hosts (scan_id, ip);
    CREATE INDEX scan_hosts_ip ON scan_hosts (ip);
    CREATE TABLE scan_ports (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        host_id      INTEGER NOT NULL REFERENCES scan_hosts (id) ON DELETE CASCADE,
        port         INTEGER NOT NULL,
        protocol     TEXT NOT NULL,
        state        TEXT NOT NULL,
        reason       TEXT,
        service_name TEXT,
        product      TEXT,
        version      TEXT,
        extra_info   TEXT,
        tunnel       TEXT,
        category     TEXT NOT NULL,
        cpe_json     TEXT NOT NULL DEFAULT '[]',
        scripts_json TEXT NOT NULL DEFAULT '[]'
    ) STRICT;
    CREATE INDEX scan_ports_host_port ON scan_ports (host_id, port);
",
    "
    CREATE TABLE scan_profiles (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        description  TEXT NOT NULL DEFAULT '',
        options_json TEXT NOT NULL,
        builtin      INTEGER NOT NULL DEFAULT 0,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE scan_hops (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        host_id  INTEGER NOT NULL REFERENCES scan_hosts (id) ON DELETE CASCADE,
        ttl      INTEGER NOT NULL,
        ip       TEXT NOT NULL,
        hostname TEXT,
        rtt_ms   REAL
    ) STRICT;
    CREATE INDEX scan_hops_host ON scan_hops (host_id, ttl);
    CREATE TABLE scan_scripts (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        host_id       INTEGER NOT NULL REFERENCES scan_hosts (id) ON DELETE CASCADE,
        port_id       INTEGER REFERENCES scan_ports (id) ON DELETE CASCADE,
        script_id     TEXT NOT NULL,
        output        TEXT NOT NULL,
        elements_json TEXT
    ) STRICT;
    CREATE INDEX scan_scripts_host ON scan_scripts (host_id);
",
    crate::services::iperf_store::MIGRATION,
    crate::services::iperf_scheduler::MIGRATION,
    crate::services::capture_store::MIGRATION,
    crate::services::zabbix_service::MIGRATION,
    crate::services::topology_service::MIGRATION,
    crate::services::project_service::MIGRATION,
    crate::services::reports_service::MIGRATION,
];

/// The project that always exists (id of migration 9).
pub const DEFAULT_PROJECT: i64 = 1;

/// Events kept; older ones are deleted when new ones arrive.
pub const MAX_EVENTS: i64 = 2000;
/// The largest value of a setting (the settings document of the frontend).
pub const MAX_SETTING_BYTES: usize = 256 * 1024;

/// What is stored about a tool between two detections.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ToolRecord {
    pub custom_path: Option<String>,
    /// `None` = never detected yet.
    pub last_available: Option<bool>,
    pub last_version: Option<String>,
}

pub struct Storage {
    conn: Mutex<Connection>,
    /// The project new scans, tests and captures belong to and lists show (prompt 011).
    active_project: AtomicI64,
}

impl Storage {
    pub fn open(path: &Path) -> AppResult<Self> {
        let conn = Connection::open(path)
            .map_err(|e| AppError::new(ErrorCode::Storage, e.to_string()).with_path(path))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> AppResult<Self> {
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        migrate(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            active_project: AtomicI64::new(DEFAULT_PROJECT),
        })
    }

    pub fn active_project(&self) -> i64 {
        self.active_project.load(Ordering::Relaxed)
    }

    pub(crate) fn set_active_project_unchecked(&self, id: i64) {
        self.active_project.store(id, Ordering::Relaxed);
    }

    pub(crate) fn conn(&self) -> MutexGuard<'_, Connection> {
        // a panic while holding the lock leaves the connection usable
        self.conn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn schema_version(&self) -> AppResult<i64> {
        Ok(self
            .conn()
            .query_row("PRAGMA user_version", [], |row| row.get(0))?)
    }

    // ---- settings ----

    pub fn setting(&self, key: &str) -> AppResult<Option<String>> {
        Ok(self
            .conn()
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> AppResult<()> {
        if value.len() > MAX_SETTING_BYTES {
            return Err(AppError::invalid(format!("setting {key} is too large")));
        }
        self.conn().execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now_ms()],
        )?;
        Ok(())
    }

    // ---- tools ----

    pub fn tool_record(&self, tool: ToolId) -> AppResult<ToolRecord> {
        let record = self
            .conn()
            .query_row(
                "SELECT executable_path, last_available, last_version FROM tool_config WHERE tool_id = ?1",
                [tool.as_str()],
                |row| {
                    Ok(ToolRecord {
                        custom_path: row.get(0)?,
                        last_available: row.get::<_, Option<i64>>(1)?.map(|v| v != 0),
                        last_version: row.get(2)?,
                    })
                },
            )
            .optional()?;
        Ok(record.unwrap_or_default())
    }

    pub fn set_tool_path(&self, tool: ToolId, path: Option<&str>) -> AppResult<()> {
        self.conn().execute(
            "INSERT INTO tool_config (tool_id, executable_path, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT (tool_id) DO UPDATE SET executable_path = excluded.executable_path,
                                                 updated_at = excluded.updated_at",
            params![tool.as_str(), path, now_ms()],
        )?;
        Ok(())
    }

    pub fn set_tool_result(
        &self,
        tool: ToolId,
        available: bool,
        version: Option<&str>,
    ) -> AppResult<()> {
        self.conn().execute(
            "INSERT INTO tool_config (tool_id, last_available, last_version, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (tool_id) DO UPDATE SET last_available = excluded.last_available,
                                                 last_version = excluded.last_version,
                                                 updated_at = excluded.updated_at",
            params![tool.as_str(), available as i64, version, now_ms()],
        )?;
        Ok(())
    }

    // ---- events ----

    pub fn insert_event(&self, event: &NewEvent) -> AppResult<AppEvent> {
        let created_at = now_ms();
        let conn = self.conn();
        conn.execute(
            "INSERT INTO events (kind, severity, title, detail, source, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                event.kind,
                event.severity.as_str(),
                event.title,
                event.detail,
                event.source,
                created_at
            ],
        )?;
        let id = conn.last_insert_rowid();
        conn.execute("DELETE FROM events WHERE id <= ?1", [id - MAX_EVENTS])?;
        Ok(AppEvent {
            id,
            kind: event.kind.to_owned(),
            severity: event.severity,
            title: event.title.clone(),
            detail: event.detail.clone(),
            source: event.source.clone(),
            created_at,
            read: false,
        })
    }

    /// The newest events first, at most `limit` (1–500).
    pub fn list_events(&self, limit: u32) -> AppResult<Vec<AppEvent>> {
        let conn = self.conn();
        let mut statement = conn.prepare(
            "SELECT id, kind, severity, title, detail, source, created_at, read
             FROM events ORDER BY id DESC LIMIT ?1",
        )?;
        let rows = statement.query_map([limit.clamp(1, 500)], |row| {
            Ok(AppEvent {
                id: row.get(0)?,
                kind: row.get(1)?,
                severity: Severity::parse(&row.get::<_, String>(2)?),
                title: row.get(3)?,
                detail: row.get(4)?,
                source: row.get(5)?,
                created_at: row.get(6)?,
                read: row.get::<_, i64>(7)? != 0,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Marks every event as read; returns how many were unread.
    pub fn mark_events_read(&self) -> AppResult<usize> {
        Ok(self
            .conn()
            .execute("UPDATE events SET read = 1 WHERE read = 0", [])?)
    }
}

fn migrate(conn: &mut Connection) -> AppResult<()> {
    let applied: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if applied as usize > MIGRATIONS.len() {
        return Err(AppError::new(
            ErrorCode::Storage,
            format!(
                "database has schema {applied}, this version knows {}",
                MIGRATIONS.len()
            ),
        ));
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(applied as usize) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", index as i64 + 1)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(title: &str) -> NewEvent {
        NewEvent {
            kind: "tool_detected",
            severity: Severity::Success,
            title: title.to_owned(),
            detail: Some("7.98".to_owned()),
            source: "nmap".to_owned(),
        }
    }

    #[test]
    fn creates_the_schema_once_and_reopens_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nc.sqlite");
        {
            let storage = Storage::open(&path).unwrap();
            assert_eq!(storage.schema_version().unwrap(), MIGRATIONS.len() as i64);
            storage.set_setting("settings", "{\"a\":1}").unwrap();
        }
        let storage = Storage::open(&path).unwrap();
        assert_eq!(storage.schema_version().unwrap(), MIGRATIONS.len() as i64);
        assert_eq!(
            storage.setting("settings").unwrap().as_deref(),
            Some("{\"a\":1}")
        );
    }

    #[test]
    fn refuses_a_database_of_a_newer_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nc.sqlite");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "user_version", 99).unwrap();
        }
        let error = Storage::open(&path).err().unwrap();
        assert_eq!(error.code, ErrorCode::Storage);
    }

    #[test]
    fn settings_are_replaced_and_limited() {
        let storage = Storage::open_in_memory().unwrap();
        assert_eq!(storage.setting("x").unwrap(), None);
        storage.set_setting("x", "1").unwrap();
        storage.set_setting("x", "ä🙂").unwrap();
        assert_eq!(storage.setting("x").unwrap().as_deref(), Some("ä🙂"));
        let big = "x".repeat(MAX_SETTING_BYTES + 1);
        assert_eq!(
            storage.set_setting("x", &big).unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn a_tool_keeps_path_and_result_apart() {
        let storage = Storage::open_in_memory().unwrap();
        assert_eq!(
            storage.tool_record(ToolId::Nmap).unwrap(),
            ToolRecord::default()
        );
        storage
            .set_tool_result(ToolId::Nmap, true, Some("7.98"))
            .unwrap();
        storage
            .set_tool_path(ToolId::Nmap, Some("/opt/nmap"))
            .unwrap();
        storage.set_tool_result(ToolId::Nmap, false, None).unwrap();
        assert_eq!(
            storage.tool_record(ToolId::Nmap).unwrap(),
            ToolRecord {
                custom_path: Some("/opt/nmap".to_owned()),
                last_available: Some(false),
                last_version: None
            }
        );
        storage.set_tool_path(ToolId::Nmap, None).unwrap();
        assert_eq!(storage.tool_record(ToolId::Nmap).unwrap().custom_path, None);
        assert_eq!(
            storage.tool_record(ToolId::Iperf3).unwrap(),
            ToolRecord::default()
        );
    }

    #[test]
    fn events_come_newest_first_and_can_be_read() {
        let storage = Storage::open_in_memory().unwrap();
        let first = storage.insert_event(&event("one")).unwrap();
        let second = storage.insert_event(&event("two")).unwrap();
        assert!(second.id > first.id);
        let listed = storage.list_events(10).unwrap();
        assert_eq!(
            listed.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(),
            ["two", "one"]
        );
        assert_eq!(listed[0], second);
        assert_eq!(storage.list_events(1).unwrap().len(), 1);
        assert_eq!(storage.mark_events_read().unwrap(), 2);
        assert_eq!(storage.mark_events_read().unwrap(), 0);
        assert!(storage.list_events(10).unwrap().iter().all(|e| e.read));
    }
}
