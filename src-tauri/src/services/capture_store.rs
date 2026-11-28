//! Captures in SQLite (migration 6): only metadata and annotations; the packets stay in their
//! PCAP/PCAPNG file in the file system.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::capture::CaptureSummary;
use crate::models::now_ms;
use crate::services::storage_service::Storage;
use rusqlite::{params, OptionalExtension, Row};
use std::collections::HashMap;

pub const MIGRATION: &str = "
    CREATE TABLE captures (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        name             TEXT NOT NULL,
        file_path        TEXT NOT NULL,
        interface_name   TEXT,
        capture_filter   TEXT,
        started_at       INTEGER NOT NULL,
        finished_at      INTEGER,
        packet_count     INTEGER NOT NULL DEFAULT 0,
        byte_count       INTEGER NOT NULL DEFAULT 0,
        file_size_bytes  INTEGER NOT NULL DEFAULT 0,
        is_live          INTEGER NOT NULL,
        owned_file       INTEGER NOT NULL DEFAULT 0,
        notes            TEXT,
        error            TEXT,
        dropped          INTEGER
    ) STRICT;
    CREATE INDEX captures_started_at ON captures (started_at DESC);
    CREATE TABLE packet_annotations (
        capture_id   INTEGER NOT NULL REFERENCES captures (id) ON DELETE CASCADE,
        frame_number INTEGER NOT NULL,
        marked       INTEGER NOT NULL DEFAULT 0,
        comment      TEXT,
        updated_at   INTEGER NOT NULL,
        PRIMARY KEY (capture_id, frame_number)
    ) STRICT;
";

pub const MAX_COMMENT_CHARS: usize = 2000;

pub(crate) const COLUMNS: &str = "id, name, file_path, interface_name, capture_filter, started_at, \
    finished_at, packet_count, byte_count, file_size_bytes, is_live, notes, error, dropped, owned_file, \
    project_id";

pub(crate) fn summary(row: &Row) -> rusqlite::Result<CaptureSummary> {
    Ok(CaptureSummary {
        id: row.get(0)?,
        name: row.get(1)?,
        file_path: row.get(2)?,
        interface_name: row.get(3)?,
        capture_filter: row.get(4)?,
        started_at: row.get(5)?,
        finished_at: row.get(6)?,
        packet_count: row.get::<_, i64>(7)?.max(0) as u64,
        byte_count: row.get::<_, i64>(8)?.max(0) as u64,
        file_size_bytes: row.get::<_, i64>(9)?.max(0) as u64,
        is_live: row.get::<_, i64>(10)? != 0,
        running: false,
        notes: row.get(11)?,
        error: row.get(12)?,
        dropped: row.get::<_, Option<i64>>(13)?.map(|v| v.max(0) as u64),
        process_id: None,
        owned_file: row.get::<_, i64>(14)? != 0,
        project_id: row.get(15)?,
    })
}

pub fn unknown_capture(id: i64) -> AppError {
    AppError::new(ErrorCode::NotFound, format!("capture {id} is not known"))
}

/// What a finished capture stores.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CaptureEnd {
    pub packet_count: u64,
    pub byte_count: u64,
    pub file_size_bytes: u64,
    pub error: Option<String>,
    pub dropped: Option<u64>,
}

impl Storage {
    #[allow(clippy::too_many_arguments)]
    pub fn insert_capture(
        &self,
        name: &str,
        file_path: &str,
        interface: Option<&str>,
        filter: Option<&str>,
        is_live: bool,
        owned_file: bool,
        file_size: u64,
    ) -> AppResult<i64> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO captures (name, file_path, interface_name, capture_filter, started_at, \
             is_live, owned_file, file_size_bytes, project_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                name,
                file_path,
                interface,
                filter,
                now_ms(),
                is_live,
                owned_file,
                file_size as i64,
                self.active_project()
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn finish_capture(&self, id: i64, end: &CaptureEnd) -> AppResult<()> {
        let changed = self.conn().execute(
            "UPDATE captures SET finished_at = ?2, packet_count = ?3, byte_count = ?4, \
             file_size_bytes = ?5, error = ?6, dropped = ?7 WHERE id = ?1",
            params![
                id,
                now_ms(),
                end.packet_count as i64,
                end.byte_count as i64,
                end.file_size_bytes as i64,
                end.error,
                end.dropped.map(|v| v as i64)
            ],
        )?;
        if changed == 0 {
            return Err(unknown_capture(id));
        }
        Ok(())
    }

    /// Packets per protocol of a capture (dashboard, prompt 011).
    pub fn set_capture_protocols(&self, id: i64, counts: &[(String, u64)]) -> AppResult<()> {
        self.conn().execute(
            "UPDATE captures SET protocols_json = ?2 WHERE id = ?1",
            params![
                id,
                serde_json::to_string(counts).unwrap_or_else(|_| "[]".into())
            ],
        )?;
        Ok(())
    }

    /// Counts of an opened file once it is indexed.
    pub fn set_capture_counts(&self, id: i64, packets: u64, bytes: u64) -> AppResult<()> {
        self.conn().execute(
            "UPDATE captures SET packet_count = ?2, byte_count = ?3, \
             finished_at = COALESCE(finished_at, ?4) WHERE id = ?1",
            params![id, packets as i64, bytes as i64, now_ms()],
        )?;
        Ok(())
    }

    pub fn list_captures(&self, limit: u32) -> AppResult<Vec<CaptureSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM captures WHERE project_id = ?2 ORDER BY started_at DESC, id DESC LIMIT ?1"
        ))?;
        let rows = stmt.query_map(
            params![limit.clamp(1, 1000), self.active_project()],
            summary,
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn capture(&self, id: i64) -> AppResult<CaptureSummary> {
        self.conn()
            .query_row(
                &format!("SELECT {COLUMNS} FROM captures WHERE id = ?1"),
                [id],
                summary,
            )
            .optional()?
            .ok_or_else(|| unknown_capture(id))
    }

    pub fn delete_capture(&self, id: i64) -> AppResult<CaptureSummary> {
        let capture = self.capture(id)?;
        self.conn()
            .execute("DELETE FROM captures WHERE id = ?1", [id])?;
        Ok(capture)
    }

    /// Live captures still marked as running from an earlier start of the app.
    pub fn fail_open_captures(&self, message: &str) -> AppResult<usize> {
        Ok(self.conn().execute(
            "UPDATE captures SET finished_at = ?2, error = ?1 WHERE is_live = 1 AND finished_at IS NULL",
            params![message, now_ms()],
        )?)
    }

    pub fn annotate(
        &self,
        capture: i64,
        frame: u32,
        marked: bool,
        comment: Option<&str>,
    ) -> AppResult<()> {
        let comment = comment
            .map(str::trim)
            .filter(|c| !c.is_empty())
            .map(|c| c.chars().take(MAX_COMMENT_CHARS).collect::<String>());
        self.capture(capture)?;
        if !marked && comment.is_none() {
            self.conn().execute(
                "DELETE FROM packet_annotations WHERE capture_id = ?1 AND frame_number = ?2",
                params![capture, frame],
            )?;
            return Ok(());
        }
        self.conn().execute(
            "INSERT INTO packet_annotations (capture_id, frame_number, marked, comment, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (capture_id, frame_number) DO UPDATE SET \
             marked = excluded.marked, comment = excluded.comment, updated_at = excluded.updated_at",
            params![capture, frame, marked, comment, now_ms()],
        )?;
        Ok(())
    }

    /// Marks and comments of a capture by frame number.
    pub fn annotations(&self, capture: i64) -> AppResult<HashMap<u32, (bool, Option<String>)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT frame_number, marked, comment FROM packet_annotations WHERE capture_id = ?1",
        )?;
        let rows = stmt.query_map([capture], |row| {
            Ok((
                row.get::<_, u32>(0)?,
                (row.get::<_, i64>(1)? != 0, row.get::<_, Option<String>>(2)?),
            ))
        })?;
        Ok(rows.collect::<Result<HashMap<_, _>, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_and_annotations_survive_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("db.sqlite");
        let id;
        {
            let storage = Storage::open(&path).unwrap();
            id = storage
                .insert_capture(
                    "en0",
                    "/x/1.pcapng",
                    Some("en0"),
                    Some("tcp"),
                    true,
                    true,
                    0,
                )
                .unwrap();
            storage.annotate(id, 7, true, Some("  Login  ")).unwrap();
            storage
                .annotate(id, 8, false, Some("nur Kommentar"))
                .unwrap();
            storage.annotate(id, 9, true, None).unwrap();
            storage.annotate(id, 9, false, None).unwrap();
            assert_eq!(storage.fail_open_captures("weg").unwrap(), 1);
        }
        let storage = Storage::open(&path).unwrap();
        let notes = storage.annotations(id).unwrap();
        assert_eq!(notes.len(), 2, "an empty annotation is removed");
        assert_eq!(notes[&7], (true, Some("Login".to_owned())));
        assert_eq!(notes[&8], (false, Some("nur Kommentar".to_owned())));
        let c = storage.capture(id).unwrap();
        assert_eq!(c.error.as_deref(), Some("weg"));
        assert!(c.owned_file);
        storage.delete_capture(id).unwrap();
        assert!(storage.annotations(id).unwrap().is_empty());
        assert!(storage.annotate(id, 1, true, None).is_err());
    }
}
