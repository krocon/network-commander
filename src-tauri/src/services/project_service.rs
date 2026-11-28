//! Projects (prompt 011): separate customer or network environments in one database. Scans, speed
//! tests, captures and manual topology edges belong to a project; Zabbix servers can be assigned to
//! projects (a server without assignment is visible in all). The project `Standard` always exists.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::now_ms;
use crate::models::project::{Project, ProjectDraft};
use crate::services::storage_service::{Storage, DEFAULT_PROJECT};
use rusqlite::{params, OptionalExtension};

/// Migration 9.
pub const MIGRATION: &str = "
    CREATE TABLE projects (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        name        TEXT NOT NULL,
        description TEXT,
        color_token TEXT,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX projects_name ON projects (name COLLATE NOCASE);
    INSERT INTO projects (id, name, description, color_token, created_at, updated_at)
        VALUES (1, 'Standard', NULL, NULL, 0, 0);
    ALTER TABLE scans ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE speed_tests ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE captures ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE captures ADD COLUMN protocols_json TEXT;
    ALTER TABLE topology_manual_edges ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1;
    CREATE INDEX scans_project ON scans (project_id, started_at DESC);
    CREATE INDEX speed_tests_project ON speed_tests (project_id, started_at DESC);
    CREATE INDEX captures_project ON captures (project_id, started_at DESC);
    CREATE TABLE project_zabbix_servers (
        project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        server_id  INTEGER NOT NULL REFERENCES zabbix_servers (id) ON DELETE CASCADE,
        PRIMARY KEY (project_id, server_id)
    ) STRICT;
";

/// Colour tokens a project may carry (the chart palette).
pub const PROJECT_COLORS: [&str; 8] = [
    "chart-1", "chart-2", "chart-3", "chart-4", "chart-5", "chart-6", "chart-7", "chart-8",
];

const MAX_NAME: usize = 80;
const MAX_DESCRIPTION: usize = 500;

fn clean(v: Option<&str>, max: usize, what: &str) -> AppResult<Option<String>> {
    match v.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) if s.chars().count() > max => Err(AppError::invalid(format!(
            "{what}: höchstens {max} Zeichen"
        ))),
        Some(s) if s.chars().any(|c| c.is_control() && c != '\n') => {
            Err(AppError::invalid(format!("{what} enthält Steuerzeichen")))
        }
        Some(s) => Ok(Some(s.to_owned())),
    }
}

fn unknown_project(id: i64) -> AppError {
    AppError::new(ErrorCode::NotFound, format!("Projekt {id} gibt es nicht"))
}

impl Storage {
    pub fn projects(&self) -> AppResult<Vec<Project>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT p.id, p.name, p.description, p.color_token, p.created_at, p.updated_at, \
             (SELECT COUNT(*) FROM scans WHERE project_id = p.id), \
             (SELECT COUNT(*) FROM speed_tests WHERE project_id = p.id), \
             (SELECT COUNT(*) FROM captures WHERE project_id = p.id), \
             (SELECT group_concat(server_id) FROM project_zabbix_servers WHERE project_id = p.id) \
             FROM projects p ORDER BY p.id = 1 DESC, p.name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([], |r| {
            let servers: Option<String> = r.get(9)?;
            Ok(Project {
                id: r.get(0)?,
                name: r.get(1)?,
                description: r.get(2)?,
                color_token: r.get(3)?,
                created_at: r.get(4)?,
                updated_at: r.get(5)?,
                scan_count: r.get(6)?,
                speed_test_count: r.get(7)?,
                capture_count: r.get(8)?,
                zabbix_server_ids: servers
                    .unwrap_or_default()
                    .split(',')
                    .filter_map(|s| s.parse().ok())
                    .collect(),
                is_default: r.get::<_, i64>(0)? == DEFAULT_PROJECT,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn project(&self, id: i64) -> AppResult<Project> {
        self.projects()?
            .into_iter()
            .find(|p| p.id == id)
            .ok_or_else(|| unknown_project(id))
    }

    pub fn save_project(&self, draft: &ProjectDraft) -> AppResult<Project> {
        let name = clean(Some(&draft.name), MAX_NAME, "Name")?
            .ok_or_else(|| AppError::invalid("ein Projekt braucht einen Namen"))?;
        let description = clean(
            draft.description.as_deref(),
            MAX_DESCRIPTION,
            "Beschreibung",
        )?;
        if let Some(c) = draft.color_token.as_deref() {
            if !PROJECT_COLORS.contains(&c) {
                return Err(AppError::invalid(format!("unbekannte Farbe „{c}“")));
            }
        }
        let now = now_ms();
        let id = {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            let taken: Option<i64> = tx
                .query_row(
                    "SELECT id FROM projects WHERE name = ?1 COLLATE NOCASE",
                    [&name],
                    |r| r.get(0),
                )
                .optional()?;
            if taken.is_some_and(|t| Some(t) != draft.id) {
                return Err(AppError::invalid(format!(
                    "ein Projekt „{name}“ gibt es schon"
                )));
            }
            let id = match draft.id {
                Some(id) => {
                    let n = tx.execute(
                        "UPDATE projects SET name = ?2, description = ?3, color_token = ?4, \
                         updated_at = ?5 WHERE id = ?1",
                        params![id, name, description, draft.color_token, now],
                    )?;
                    if n == 0 {
                        return Err(unknown_project(id));
                    }
                    id
                }
                None => {
                    tx.execute(
                        "INSERT INTO projects (name, description, color_token, created_at, updated_at) \
                         VALUES (?1, ?2, ?3, ?4, ?4)",
                        params![name, description, draft.color_token, now],
                    )?;
                    tx.last_insert_rowid()
                }
            };
            tx.execute(
                "DELETE FROM project_zabbix_servers WHERE project_id = ?1",
                [id],
            )?;
            for server in &draft.zabbix_server_ids {
                let exists: bool = tx
                    .query_row(
                        "SELECT 1 FROM zabbix_servers WHERE id = ?1",
                        [server],
                        |_| Ok(true),
                    )
                    .optional()?
                    .unwrap_or(false);
                if !exists {
                    return Err(AppError::invalid(format!(
                        "Zabbix-Server {server} gibt es nicht"
                    )));
                }
                tx.execute(
                    "INSERT INTO project_zabbix_servers (project_id, server_id) VALUES (?1, ?2)",
                    params![id, server],
                )?;
            }
            tx.commit()?;
            id
        };
        self.project(id)
    }

    /// Deletes a project; its scans, tests, captures and manual edges move to `Standard`, nothing
    /// is lost. `Standard` itself cannot be deleted.
    pub fn delete_project(&self, id: i64) -> AppResult<()> {
        if id == DEFAULT_PROJECT {
            return Err(AppError::invalid(
                "das Projekt „Standard“ kann nicht gelöscht werden",
            ));
        }
        {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            for table in ["scans", "speed_tests", "captures", "topology_manual_edges"] {
                tx.execute(
                    &format!("UPDATE {table} SET project_id = ?2 WHERE project_id = ?1"),
                    params![id, DEFAULT_PROJECT],
                )?;
            }
            let n = tx.execute("DELETE FROM projects WHERE id = ?1", [id])?;
            if n == 0 {
                return Err(unknown_project(id));
            }
            tx.commit()?;
        }
        if self.active_project() == id {
            self.set_active_project_unchecked(DEFAULT_PROJECT);
        }
        Ok(())
    }

    /// Makes `id` the project of new records and of the lists; an unknown id falls back to
    /// `Standard` (a settings document may name a deleted project).
    pub fn activate_project(&self, id: i64) -> AppResult<i64> {
        let exists = self
            .conn()
            .query_row("SELECT 1 FROM projects WHERE id = ?1", [id], |_| Ok(()))
            .optional()?
            .is_some();
        let id = if exists { id } else { DEFAULT_PROJECT };
        self.set_active_project_unchecked(id);
        Ok(id)
    }

    /// Zabbix servers of a project: those assigned to it and those assigned to no project.
    pub fn project_zabbix_servers(&self, project: i64) -> AppResult<Vec<i64>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT s.id FROM zabbix_servers s WHERE s.enabled = 1 AND (\
             EXISTS (SELECT 1 FROM project_zabbix_servers m WHERE m.server_id = s.id AND m.project_id = ?1) \
             OR NOT EXISTS (SELECT 1 FROM project_zabbix_servers m WHERE m.server_id = s.id)) \
             ORDER BY s.name COLLATE NOCASE, s.id",
        )?;
        let rows = stmt.query_map([project], |r| r.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(name: &str) -> ProjectDraft {
        ProjectDraft {
            id: None,
            name: name.into(),
            description: None,
            color_token: None,
            zabbix_server_ids: vec![],
        }
    }

    #[test]
    fn standard_exists_and_is_protected() {
        let s = Storage::open_in_memory().unwrap();
        let list = s.projects().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "Standard");
        assert!(list[0].is_default);
        assert!(s.delete_project(DEFAULT_PROJECT).is_err());
        assert_eq!(s.active_project(), DEFAULT_PROJECT);
    }

    #[test]
    fn creates_renames_checks_and_deletes_moving_records_to_standard() {
        let s = Storage::open_in_memory().unwrap();
        let p = s.save_project(&draft("  Büro München ")).unwrap();
        assert_eq!(p.name, "Büro München");
        assert!(
            s.save_project(&draft("büro münchen")).is_err(),
            "names are unique"
        );
        assert!(s.save_project(&draft("  ")).is_err());
        assert!(s.save_project(&draft(&"x".repeat(81))).is_err());
        assert!(s
            .save_project(&ProjectDraft {
                color_token: Some("red; }".into()),
                ..draft("RZ")
            })
            .is_err());
        assert!(s
            .save_project(&ProjectDraft {
                zabbix_server_ids: vec![99],
                ..draft("RZ")
            })
            .is_err());
        let renamed = s
            .save_project(&ProjectDraft {
                id: Some(p.id),
                color_token: Some("chart-3".into()),
                ..draft("Büro München-Ost")
            })
            .unwrap();
        assert_eq!(renamed.color_token.as_deref(), Some("chart-3"));

        assert_eq!(s.activate_project(p.id).unwrap(), p.id);
        s.conn()
            .execute(
                "INSERT INTO captures (name, file_path, started_at, is_live, project_id) VALUES ('c', '/x', 1, 0, ?1)",
                [p.id],
            )
            .unwrap();
        assert_eq!(s.project(p.id).unwrap().capture_count, 1);
        s.delete_project(p.id).unwrap();
        assert_eq!(
            s.active_project(),
            DEFAULT_PROJECT,
            "falls back to Standard"
        );
        assert_eq!(s.project(DEFAULT_PROJECT).unwrap().capture_count, 1);
        assert_eq!(s.activate_project(4711).unwrap(), DEFAULT_PROJECT);
        assert!(s.delete_project(p.id).is_err());
    }
}
