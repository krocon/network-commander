//! Speed tests in SQLite (migration 4): `speed_tests`, `speed_test_intervals`,
//! `speed_test_profiles`.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::iperf::{
    Direction, IntervalPoint, SpeedTestConfig, SpeedTestProfile, SpeedTestProfileDraft,
    SpeedTestResults, SpeedTestStatus, SpeedTestSummary,
};
use crate::models::now_ms;
use crate::services::storage_service::Storage;
use rusqlite::{params, OptionalExtension, Row};

pub const MIGRATION: &str = "
    CREATE TABLE speed_tests (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        label           TEXT NOT NULL,
        location        TEXT,
        mode            TEXT NOT NULL,
        protocol        TEXT NOT NULL,
        server_address  TEXT NOT NULL,
        port            INTEGER NOT NULL,
        config_json     TEXT NOT NULL,
        status          TEXT NOT NULL,
        started_at      INTEGER NOT NULL,
        finished_at     INTEGER,
        duration_secs   REAL,
        download_bps    REAL,
        upload_bps      REAL,
        avg_bps         REAL,
        max_bps         REAL,
        min_bps         REAL,
        jitter_ms       REAL,
        packet_loss_pct REAL,
        retransmits     INTEGER,
        transfer_bytes  INTEGER,
        error           TEXT,
        iperf_version   TEXT,
        schedule_id     INTEGER,
        series_run_id   TEXT
    ) STRICT;
    CREATE INDEX speed_tests_started_at ON speed_tests (started_at DESC);
    CREATE INDEX speed_tests_location ON speed_tests (location, started_at);
    CREATE TABLE speed_test_intervals (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        test_id       INTEGER NOT NULL REFERENCES speed_tests (id) ON DELETE CASCADE,
        seq           INTEGER NOT NULL,
        start_sec     REAL NOT NULL,
        end_sec       REAL NOT NULL,
        direction     TEXT NOT NULL,
        bps           REAL NOT NULL,
        bytes         INTEGER NOT NULL,
        retransmits   INTEGER,
        jitter_ms     REAL,
        lost_packets  INTEGER,
        total_packets INTEGER
    ) STRICT;
    CREATE INDEX speed_test_intervals_test ON speed_test_intervals (test_id, seq);
    CREATE TABLE speed_test_profiles (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        name        TEXT NOT NULL,
        config_json TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    ) STRICT;
";

/// Intervals stored per test at most (an hour at 0.1 s, both directions).
pub const MAX_INTERVALS: usize = 72_000;

pub(crate) const COLUMNS: &str =
    "id, label, location, config_json, status, started_at, finished_at, \
    download_bps, upload_bps, avg_bps, max_bps, min_bps, jitter_ms, packet_loss_pct, retransmits, \
    transfer_bytes, duration_secs, error, iperf_version, schedule_id, series_run_id, project_id";

pub(crate) fn summary(row: &Row) -> rusqlite::Result<SpeedTestSummary> {
    let config: String = row.get(3)?;
    let config: SpeedTestConfig = serde_json::from_str(&config).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(SpeedTestSummary {
        id: row.get(0)?,
        label: row.get(1)?,
        location: row.get(2)?,
        config,
        status: SpeedTestStatus::parse(&row.get::<_, String>(4)?),
        started_at: row.get(5)?,
        finished_at: row.get(6)?,
        results: SpeedTestResults {
            download_bps: row.get(7)?,
            upload_bps: row.get(8)?,
            avg_bps: row.get(9)?,
            max_bps: row.get(10)?,
            min_bps: row.get(11)?,
            jitter_ms: row.get(12)?,
            packet_loss_pct: row.get(13)?,
            retransmits: row.get::<_, Option<i64>>(14)?.map(|v| v.max(0) as u64),
            transfer_bytes: row.get::<_, Option<i64>>(15)?.map(|v| v.max(0) as u64),
            duration_secs: row.get(16)?,
        },
        error: row.get(17)?,
        process_id: None,
        iperf_version: row.get(18)?,
        schedule_id: row.get(19)?,
        series_run_id: row.get(20)?,
        project_id: row.get(21)?,
    })
}

pub fn unknown_test(id: i64) -> AppError {
    AppError::new(ErrorCode::NotFound, format!("speed test {id} is not known"))
}

/// Where a test belongs: a schedule or a run of a series (prompt 004).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TestOrigin {
    pub schedule_id: Option<i64>,
    pub series_run_id: Option<String>,
}

impl Storage {
    pub fn insert_speed_test(
        &self,
        label: &str,
        config: &SpeedTestConfig,
        version: Option<&str>,
        started_at: i64,
        origin: &TestOrigin,
    ) -> AppResult<i64> {
        let json = serde_json::to_string(config).map_err(|e| AppError::invalid(e.to_string()))?;
        let mode = serde_json::to_value(config.mode)
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default();
        let conn = self.conn();
        conn.execute(
            "INSERT INTO speed_tests (label, location, mode, protocol, server_address, port, \
             config_json, status, started_at, iperf_version, schedule_id, series_run_id, project_id) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'running', ?8, ?9, ?10, ?11, ?12)",
            params![
                label,
                config.location,
                mode,
                config.protocol.as_str(),
                config.server_address,
                config.port,
                json,
                started_at,
                version,
                origin.schedule_id,
                origin.series_run_id,
                self.active_project(),
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Stores the end of a test with its results and intervals in one transaction.
    pub fn finish_speed_test(
        &self,
        id: i64,
        status: SpeedTestStatus,
        results: &SpeedTestResults,
        error: Option<&str>,
        intervals: &[IntervalPoint],
    ) -> AppResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM speed_test_intervals WHERE test_id = ?1", [id])?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO speed_test_intervals (test_id, seq, start_sec, end_sec, direction, \
                 bps, bytes, retransmits, jitter_ms, lost_packets, total_packets) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            )?;
            for p in intervals.iter().take(MAX_INTERVALS) {
                stmt.execute(params![
                    id,
                    p.seq,
                    p.start_sec,
                    p.end_sec,
                    p.direction.as_str(),
                    p.bps,
                    p.bytes as i64,
                    p.retransmits.map(|v| v as i64),
                    p.jitter_ms,
                    p.lost_packets.map(|v| v as i64),
                    p.total_packets.map(|v| v as i64),
                ])?;
            }
        }
        let changed = tx.execute(
            "UPDATE speed_tests SET status = ?2, finished_at = ?3, download_bps = ?4, \
             upload_bps = ?5, avg_bps = ?6, max_bps = ?7, min_bps = ?8, jitter_ms = ?9, \
             packet_loss_pct = ?10, retransmits = ?11, transfer_bytes = ?12, duration_secs = ?13, \
             error = ?14 WHERE id = ?1",
            params![
                id,
                status.as_str(),
                now_ms(),
                results.download_bps,
                results.upload_bps,
                results.avg_bps,
                results.max_bps,
                results.min_bps,
                results.jitter_ms,
                results.packet_loss_pct,
                results.retransmits.map(|v| v as i64),
                results.transfer_bytes.map(|v| v as i64),
                results.duration_secs,
                error,
            ],
        )?;
        if changed == 0 {
            return Err(unknown_test(id));
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_speed_tests(&self, limit: u32, offset: u32) -> AppResult<Vec<SpeedTestSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM speed_tests WHERE project_id = ?3 \
             ORDER BY started_at DESC, id DESC LIMIT ?1 OFFSET ?2"
        ))?;
        let rows = stmt.query_map(
            params![limit.clamp(1, 5000), offset, self.active_project()],
            summary,
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Finished tests in a time range, oldest first (trends, prompt 004).
    pub fn speed_tests_between(&self, from: i64, to: i64) -> AppResult<Vec<SpeedTestSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM speed_tests WHERE status = 'finished' AND started_at >= ?1 \
             AND started_at <= ?2 AND project_id = ?3 ORDER BY started_at, id LIMIT 20000"
        ))?;
        let rows = stmt.query_map(params![from, to, self.active_project()], summary)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn speed_test(&self, id: i64) -> AppResult<SpeedTestSummary> {
        self.conn()
            .query_row(
                &format!("SELECT {COLUMNS} FROM speed_tests WHERE id = ?1"),
                [id],
                summary,
            )
            .optional()?
            .ok_or_else(|| unknown_test(id))
    }

    pub fn speed_test_intervals(&self, id: i64) -> AppResult<Vec<IntervalPoint>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT seq, start_sec, end_sec, direction, bps, bytes, retransmits, jitter_ms, \
             lost_packets, total_packets FROM speed_test_intervals WHERE test_id = ?1 ORDER BY seq",
        )?;
        let rows = stmt.query_map([id], |row| {
            Ok(IntervalPoint {
                seq: row.get(0)?,
                start_sec: row.get(1)?,
                end_sec: row.get(2)?,
                direction: Direction::parse(&row.get::<_, String>(3)?),
                bps: row.get(4)?,
                bytes: row.get::<_, i64>(5)?.max(0) as u64,
                retransmits: row.get::<_, Option<i64>>(6)?.map(|v| v.max(0) as u64),
                jitter_ms: row.get(7)?,
                lost_packets: row.get::<_, Option<i64>>(8)?.map(|v| v.max(0) as u64),
                total_packets: row.get::<_, Option<i64>>(9)?.map(|v| v.max(0) as u64),
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn delete_speed_test(&self, id: i64) -> AppResult<()> {
        let changed = self
            .conn()
            .execute("DELETE FROM speed_tests WHERE id = ?1", [id])?;
        if changed == 0 {
            return Err(unknown_test(id));
        }
        Ok(())
    }

    pub fn fail_running_speed_tests(&self, message: &str) -> AppResult<usize> {
        Ok(self.conn().execute(
            "UPDATE speed_tests SET status = 'failed', error = ?1, finished_at = ?2 WHERE status = 'running'",
            params![message, now_ms()],
        )?)
    }

    pub fn speed_test_profiles(&self) -> AppResult<Vec<SpeedTestProfile>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, name, config_json, created_at, updated_at FROM speed_test_profiles \
             ORDER BY name COLLATE NOCASE, id",
        )?;
        let rows = stmt.query_map([], |row| {
            let config: String = row.get(2)?;
            Ok((row.get(0)?, row.get(1)?, config, row.get(3)?, row.get(4)?))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (id, name, config, created_at, updated_at): (i64, String, String, i64, i64) = item?;
            if let Ok(config) = serde_json::from_str(&config) {
                out.push(SpeedTestProfile {
                    id,
                    name,
                    config,
                    created_at,
                    updated_at,
                });
            }
        }
        Ok(out)
    }

    pub fn speed_test_profile(&self, id: i64) -> AppResult<SpeedTestProfile> {
        self.speed_test_profiles()?
            .into_iter()
            .find(|p| p.id == id)
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, format!("Testprofil {id} unbekannt")))
    }

    /// Saves a profile; the config must already be checked.
    pub fn save_speed_test_profile(
        &self,
        draft: &SpeedTestProfileDraft,
    ) -> AppResult<SpeedTestProfile> {
        let name = draft.name.trim();
        if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err(AppError::invalid("der Profilname braucht 1 bis 80 Zeichen"));
        }
        let json =
            serde_json::to_string(&draft.config).map_err(|e| AppError::invalid(e.to_string()))?;
        let now = now_ms();
        let id = match draft.id {
            Some(id) => {
                let changed = self.conn().execute(
                    "UPDATE speed_test_profiles SET name = ?2, config_json = ?3, updated_at = ?4 WHERE id = ?1",
                    params![id, name, json, now],
                )?;
                if changed == 0 {
                    return Err(AppError::new(
                        ErrorCode::NotFound,
                        format!("Testprofil {id} unbekannt"),
                    ));
                }
                id
            }
            None => {
                let conn = self.conn();
                conn.execute(
                    "INSERT INTO speed_test_profiles (name, config_json, created_at, updated_at) \
                     VALUES (?1, ?2, ?3, ?3)",
                    params![name, json, now],
                )?;
                conn.last_insert_rowid()
            }
        };
        self.speed_test_profile(id)
    }

    pub fn delete_speed_test_profile(&self, id: i64) -> AppResult<()> {
        self.conn()
            .execute("DELETE FROM speed_test_profiles WHERE id = ?1", [id])?;
        Ok(())
    }
}
