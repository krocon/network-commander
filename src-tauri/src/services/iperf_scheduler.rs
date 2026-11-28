//! Automation of speed tests while the app runs (migration 5): schedules that repeat a profile
//! every N minutes, and series that run several profiles one after the other. Free of Tauri.
//!
//! Never two tests at once: a schedule that falls due while a test runs is skipped and reported.
//! After a sleep of the computer a schedule runs once and moves on to its next slot; missed runs
//! are not caught up.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::iperf::{
    ScheduleDraft, SeriesDraft, SeriesItem, SeriesRun, SeriesRunStatus, SpeedTestSchedule,
    SpeedTestSeries,
};
use crate::models::{now_ms, NewEvent, Severity};
use crate::services::iperf_service::{build_args, IperfProgram, IperfService};
use crate::services::iperf_store::TestOrigin;
use crate::services::storage_service::Storage;
use rusqlite::{params, OptionalExtension};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::watch;

pub const MIGRATION: &str = "
    CREATE TABLE speed_test_schedules (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        name          TEXT NOT NULL,
        profile_id    INTEGER NOT NULL REFERENCES speed_test_profiles (id) ON DELETE CASCADE,
        location      TEXT,
        interval_mins INTEGER NOT NULL,
        enabled       INTEGER NOT NULL DEFAULT 1,
        next_run_at   INTEGER NOT NULL,
        last_run_at   INTEGER,
        last_test_id  INTEGER,
        created_at    INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE speed_test_series (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        pause_secs INTEGER NOT NULL,
        items_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
    ) STRICT;
";

pub const EVENT_SCHEDULE: &str = "iperf://schedule";
pub const EVENT_SERIES: &str = "iperf://series";
/// Shortest interval of a schedule.
pub const MIN_INTERVAL_MINS: u32 = 1;
pub const MAX_INTERVAL_MINS: u32 = 7 * 24 * 60;
pub const MAX_SERIES_ITEMS: usize = 50;
pub const MAX_PAUSE_SECS: u32 = 3600;
/// How often the scheduler looks for due schedules.
const TICK: Duration = Duration::from_secs(15);

/// The next slot after `now`: `next` moved on by whole intervals, never into the past and never
/// more than one run for many missed slots.
pub fn advance(next: i64, interval_mins: u32, now: i64) -> i64 {
    let step = interval_mins.max(MIN_INTERVAL_MINS) as i64 * 60_000;
    if next > now {
        return next;
    }
    let missed = (now - next) / step + 1;
    next + missed * step
}

fn schedule_row(row: &rusqlite::Row) -> rusqlite::Result<SpeedTestSchedule> {
    Ok(SpeedTestSchedule {
        id: row.get(0)?,
        name: row.get(1)?,
        profile_id: row.get(2)?,
        location: row.get(3)?,
        interval_mins: row.get(4)?,
        enabled: row.get::<_, i64>(5)? != 0,
        next_run_at: row.get(6)?,
        last_run_at: row.get(7)?,
        last_test_id: row.get(8)?,
        created_at: row.get(9)?,
    })
}

const SCHEDULE_COLUMNS: &str = "id, name, profile_id, location, interval_mins, enabled, \
    next_run_at, last_run_at, last_test_id, created_at";

fn check_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err(AppError::invalid("der Name braucht 1 bis 80 Zeichen"));
    }
    Ok(name.to_owned())
}

impl Storage {
    pub fn schedules(&self) -> AppResult<Vec<SpeedTestSchedule>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {SCHEDULE_COLUMNS} FROM speed_test_schedules ORDER BY name COLLATE NOCASE, id"
        ))?;
        let rows = stmt.query_map([], schedule_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn schedule(&self, id: i64) -> AppResult<SpeedTestSchedule> {
        self.conn()
            .query_row(
                &format!("SELECT {SCHEDULE_COLUMNS} FROM speed_test_schedules WHERE id = ?1"),
                [id],
                schedule_row,
            )
            .optional()?
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, format!("Zeitplan {id} unbekannt")))
    }

    pub fn save_schedule(&self, draft: &ScheduleDraft, now: i64) -> AppResult<SpeedTestSchedule> {
        let name = check_name(&draft.name)?;
        if !(MIN_INTERVAL_MINS..=MAX_INTERVAL_MINS).contains(&draft.interval_mins) {
            return Err(AppError::invalid("Intervall zwischen 1 Minute und 7 Tagen"));
        }
        self.speed_test_profile(draft.profile_id)?;
        let location = draft
            .location
            .as_deref()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(|l| l.chars().take(80).collect::<String>());
        let next = now + draft.interval_mins as i64 * 60_000;
        let id = match draft.id {
            Some(id) => {
                let changed = self.conn().execute(
                    "UPDATE speed_test_schedules SET name = ?2, profile_id = ?3, location = ?4, \
                     interval_mins = ?5, enabled = ?6, next_run_at = ?7 WHERE id = ?1",
                    params![
                        id,
                        name,
                        draft.profile_id,
                        location,
                        draft.interval_mins,
                        draft.enabled,
                        next
                    ],
                )?;
                if changed == 0 {
                    return Err(AppError::new(
                        ErrorCode::NotFound,
                        format!("Zeitplan {id} unbekannt"),
                    ));
                }
                id
            }
            None => {
                let conn = self.conn();
                conn.execute(
                    "INSERT INTO speed_test_schedules (name, profile_id, location, interval_mins, \
                     enabled, next_run_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        name,
                        draft.profile_id,
                        location,
                        draft.interval_mins,
                        draft.enabled,
                        next,
                        now
                    ],
                )?;
                conn.last_insert_rowid()
            }
        };
        self.schedule(id)
    }

    pub fn set_schedule_enabled(
        &self,
        id: i64,
        enabled: bool,
        now: i64,
    ) -> AppResult<SpeedTestSchedule> {
        let s = self.schedule(id)?;
        // switched on again: the next run is one interval from now
        let next = if enabled && !s.enabled {
            now + s.interval_mins as i64 * 60_000
        } else {
            s.next_run_at
        };
        self.conn().execute(
            "UPDATE speed_test_schedules SET enabled = ?2, next_run_at = ?3 WHERE id = ?1",
            params![id, enabled, next],
        )?;
        self.schedule(id)
    }

    pub fn delete_schedule(&self, id: i64) -> AppResult<()> {
        self.conn()
            .execute("DELETE FROM speed_test_schedules WHERE id = ?1", [id])?;
        Ok(())
    }

    fn schedule_ran(&self, id: i64, ran_at: i64, test_id: Option<i64>, next: i64) -> AppResult<()> {
        self.conn().execute(
            "UPDATE speed_test_schedules SET last_run_at = ?2, last_test_id = COALESCE(?3, last_test_id), \
             next_run_at = ?4 WHERE id = ?1",
            params![id, ran_at, test_id, next],
        )?;
        Ok(())
    }

    fn schedule_skipped(&self, id: i64, next: i64) -> AppResult<()> {
        self.conn().execute(
            "UPDATE speed_test_schedules SET next_run_at = ?2 WHERE id = ?1",
            params![id, next],
        )?;
        Ok(())
    }

    pub fn series_list(&self) -> AppResult<Vec<SpeedTestSeries>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, name, pause_secs, items_json, created_at FROM speed_test_series \
             ORDER BY name COLLATE NOCASE, id",
        )?;
        let rows = stmt.query_map([], |row| {
            let items: String = row.get(3)?;
            Ok(SpeedTestSeries {
                id: row.get(0)?,
                name: row.get(1)?,
                pause_secs: row.get(2)?,
                items: serde_json::from_str(&items).unwrap_or_default(),
                created_at: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn series(&self, id: i64) -> AppResult<SpeedTestSeries> {
        self.series_list()?
            .into_iter()
            .find(|s| s.id == id)
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, format!("Testreihe {id} unbekannt")))
    }

    pub fn save_series(&self, draft: &SeriesDraft) -> AppResult<SpeedTestSeries> {
        let name = check_name(&draft.name)?;
        if draft.items.is_empty() || draft.items.len() > MAX_SERIES_ITEMS {
            return Err(AppError::invalid(format!(
                "1 bis {MAX_SERIES_ITEMS} Schritte"
            )));
        }
        if draft.pause_secs > MAX_PAUSE_SECS {
            return Err(AppError::invalid("Pause höchstens eine Stunde"));
        }
        for item in &draft.items {
            let profile = self.speed_test_profile(item.profile_id)?;
            let mut config = profile.config;
            if let Some(server) = item
                .server_address
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                config.server_address = server.trim().to_owned();
            }
            build_args(&config, false)?;
        }
        let items =
            serde_json::to_string(&draft.items).map_err(|e| AppError::invalid(e.to_string()))?;
        let id = match draft.id {
            Some(id) => {
                let changed = self.conn().execute(
                    "UPDATE speed_test_series SET name = ?2, pause_secs = ?3, items_json = ?4 WHERE id = ?1",
                    params![id, name, draft.pause_secs, items],
                )?;
                if changed == 0 {
                    return Err(AppError::new(
                        ErrorCode::NotFound,
                        format!("Testreihe {id} unbekannt"),
                    ));
                }
                id
            }
            None => {
                let conn = self.conn();
                conn.execute(
                    "INSERT INTO speed_test_series (name, pause_secs, items_json, created_at) \
                     VALUES (?1, ?2, ?3, ?4)",
                    params![name, draft.pause_secs, items, now_ms()],
                )?;
                conn.last_insert_rowid()
            }
        };
        self.series(id)
    }

    pub fn delete_series(&self, id: i64) -> AppResult<()> {
        self.conn()
            .execute("DELETE FROM speed_test_series WHERE id = ?1", [id])?;
        Ok(())
    }
}

struct Inner {
    iperf: IperfService,
    /// Tests use this program instead of tool detection (tests).
    program: Mutex<Option<IperfProgram>>,
    series: Mutex<Option<(SeriesRun, watch::Sender<bool>)>>,
    shutdown: watch::Sender<bool>,
}

/// Runs schedules and series on top of [`IperfService`].
#[derive(Clone)]
pub struct Automation {
    inner: Arc<Inner>,
}

impl Automation {
    pub fn new(iperf: IperfService) -> Self {
        let (shutdown, _) = watch::channel(false);
        Self {
            inner: Arc::new(Inner {
                iperf,
                program: Mutex::new(None),
                series: Mutex::new(None),
                shutdown,
            }),
        }
    }

    fn storage(&self) -> &Arc<Storage> {
        self.inner.iperf.storage()
    }

    fn series_slot(&self) -> MutexGuard<'_, Option<(SeriesRun, watch::Sender<bool>)>> {
        self.inner.series.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn set_program(&self, program: Option<IperfProgram>) {
        *self.inner.program.lock().unwrap_or_else(|p| p.into_inner()) = program;
    }

    async fn program(&self) -> AppResult<IperfProgram> {
        let fixed = self
            .inner
            .program
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        match fixed {
            Some(p) => Ok(p),
            None => self.inner.iperf.program().await,
        }
    }

    /// Starts the background loop (inside the Tokio runtime). It ends with [`Self::shutdown`].
    pub fn spawn(&self) {
        let me = self.clone();
        let mut stop = self.inner.shutdown.subscribe();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(TICK) => {}
                    _ = async { let _ = stop.wait_for(|s| *s).await; } => break,
                }
                if let Err(e) = me.tick(now_ms()).await {
                    log::warn!("scheduler: {e}");
                }
            }
        });
    }

    /// Stops the loop and a running series (the app is closing).
    pub fn shutdown(&self) {
        let _ = self.inner.shutdown.send(true);
        self.stop_series();
    }

    fn announce_schedules(&self) {
        if let Ok(list) = self.storage().schedules() {
            if let Ok(value) = serde_json::to_value(list) {
                self.inner
                    .iperf
                    .notifier()
                    .module_event(EVENT_SCHEDULE, value);
            }
        }
    }

    /// Runs what is due at `now`; returns the ids of the started tests.
    pub async fn tick(&self, now: i64) -> AppResult<Vec<i64>> {
        let due: Vec<SpeedTestSchedule> = self
            .storage()
            .schedules()?
            .into_iter()
            .filter(|s| s.enabled && s.next_run_at <= now)
            .collect();
        if due.is_empty() {
            return Ok(Vec::new());
        }
        let mut started = Vec::new();
        for schedule in due {
            let next = advance(schedule.next_run_at, schedule.interval_mins, now);
            let busy = self.inner.iperf.busy() || self.series_slot().is_some();
            if busy {
                self.storage().schedule_skipped(schedule.id, next)?;
                self.inner.iperf.record(NewEvent {
                    kind: "speed_test_skipped",
                    severity: Severity::Info,
                    title: format!(
                        "Zeitplan „{}“ übersprungen: eine Messung läuft noch",
                        schedule.name
                    ),
                    detail: None,
                    source: "iperf3".into(),
                });
                continue;
            }
            let result = async {
                let profile = self.storage().speed_test_profile(schedule.profile_id)?;
                let mut config = profile.config;
                if schedule.location.is_some() {
                    config.location = schedule.location.clone();
                }
                if config.label.is_none() {
                    config.label = Some(schedule.name.clone());
                }
                let program = self.program().await?;
                self.inner.iperf.start_with(
                    &program,
                    config,
                    TestOrigin {
                        schedule_id: Some(schedule.id),
                        series_run_id: None,
                    },
                )
            }
            .await;
            match result {
                Ok(test) => {
                    self.storage()
                        .schedule_ran(schedule.id, now, Some(test.id), next)?;
                    started.push(test.id);
                }
                Err(e) => {
                    self.storage().schedule_ran(schedule.id, now, None, next)?;
                    self.inner.iperf.record(NewEvent {
                        kind: "speed_test_failed",
                        severity: Severity::Error,
                        title: format!("Zeitplan „{}“ konnte nicht starten", schedule.name),
                        detail: Some(e.message),
                        source: "iperf3".into(),
                    });
                }
            }
        }
        self.announce_schedules();
        Ok(started)
    }

    pub fn series_run(&self) -> Option<SeriesRun> {
        self.series_slot().as_ref().map(|(run, _)| run.clone())
    }

    fn update_run(&self, change: impl FnOnce(&mut SeriesRun)) -> Option<SeriesRun> {
        let mut slot = self.series_slot();
        let (run, _) = slot.as_mut()?;
        change(run);
        let run = run.clone();
        drop(slot);
        if let Ok(value) = serde_json::to_value(&run) {
            self.inner
                .iperf
                .notifier()
                .module_event(EVENT_SERIES, value);
        }
        Some(run)
    }

    /// Starts a series; one at a time and not while a test runs.
    pub fn run_series(&self, id: i64) -> AppResult<SeriesRun> {
        let series = self.storage().series(id)?;
        if self.inner.iperf.busy() {
            return Err(AppError::invalid("eine Messung läuft noch"));
        }
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let run = SeriesRun {
            run_id: format!("series-{id}-{}", now_ms()),
            series_id: id,
            name: series.name.clone(),
            step: 0,
            total: series.items.len() as u32,
            status: SeriesRunStatus::Running,
            test_ids: Vec::new(),
            message: None,
        };
        {
            let mut slot = self.series_slot();
            if slot.is_some() {
                return Err(AppError::invalid("eine Testreihe läuft schon"));
            }
            *slot = Some((run.clone(), cancel_tx));
        }
        let me = self.clone();
        tokio::spawn(async move {
            me.series_loop(series, cancel_rx).await;
        });
        Ok(run)
    }

    async fn series_loop(&self, series: SpeedTestSeries, mut cancel: watch::Receiver<bool>) {
        let run_id = self.series_run().map(|r| r.run_id).unwrap_or_default();
        let mut status = SeriesRunStatus::Finished;
        let mut message = None;
        for (index, item) in series.items.iter().enumerate() {
            if *cancel.borrow() {
                status = SeriesRunStatus::Stopped;
                break;
            }
            self.update_run(|r| {
                r.step = index as u32 + 1;
                r.status = SeriesRunStatus::Running;
            });
            match self.start_item(item, &series.name, &run_id).await {
                Ok(test_id) => {
                    self.update_run(|r| r.test_ids.push(test_id));
                    tokio::select! {
                        _ = self.inner.iperf.wait(test_id) => {}
                        _ = async { let _ = cancel.wait_for(|c| *c).await; } => {
                            let _ = self.inner.iperf.stop(test_id);
                            self.inner.iperf.wait(test_id).await;
                        }
                    }
                }
                Err(e) => {
                    status = SeriesRunStatus::Failed;
                    message = Some(format!("Schritt {}: {}", index + 1, e.message));
                    break;
                }
            }
            if *cancel.borrow() {
                status = SeriesRunStatus::Stopped;
                break;
            }
            if index + 1 < series.items.len() && series.pause_secs > 0 {
                self.update_run(|r| r.status = SeriesRunStatus::Pausing);
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(series.pause_secs as u64)) => {}
                    _ = async { let _ = cancel.wait_for(|c| *c).await; } => {
                        status = SeriesRunStatus::Stopped;
                        break;
                    }
                }
            }
        }
        let ended = self.update_run(|r| {
            r.status = status;
            r.message = message.clone();
        });
        *self.series_slot() = None;
        if let Some(run) = ended {
            self.inner.iperf.record(NewEvent {
                kind: if status == SeriesRunStatus::Finished {
                    "speed_series_finished"
                } else {
                    "speed_series_stopped"
                },
                severity: if status == SeriesRunStatus::Failed {
                    Severity::Error
                } else {
                    Severity::Info
                },
                title: format!(
                    "Testreihe „{}“: {} von {} Schritten",
                    run.name,
                    run.test_ids.len(),
                    run.total
                ),
                detail: message,
                source: "iperf3".into(),
            });
        }
    }

    async fn start_item(&self, item: &SeriesItem, series: &str, run_id: &str) -> AppResult<i64> {
        let profile = self.storage().speed_test_profile(item.profile_id)?;
        let mut config = profile.config;
        if let Some(server) = item
            .server_address
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            config.server_address = server.trim().to_owned();
        }
        if item.location.is_some() {
            config.location = item.location.clone();
        }
        if config.label.is_none() {
            config.label = Some(format!("{series}: {}", profile.name));
        }
        let program = self.program().await?;
        let test = self.inner.iperf.start_with(
            &program,
            config,
            TestOrigin {
                schedule_id: None,
                series_run_id: Some(run_id.to_owned()),
            },
        )?;
        Ok(test.id)
    }

    /// Cancels the running series and its test.
    pub fn stop_series(&self) {
        if let Some((_, cancel)) = self.series_slot().as_ref() {
            let _ = cancel.send(true);
        }
    }

    /// Waits until no series runs (tests).
    pub async fn wait_series(&self) {
        while self.series_slot().is_some() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_due_schedule_moves_to_its_next_slot_without_catching_up() {
        let minute = 60_000;
        assert_eq!(advance(1000, 5, 500), 1000, "not due yet");
        assert_eq!(advance(0, 5, 0), 5 * minute);
        // the computer slept for three hours: one run, then the next slot after now
        let now = 3 * 60 * minute + 7;
        let next = advance(0, 5, now);
        assert!(next > now && next - now <= 5 * minute);
        assert_eq!(next % (5 * minute), 0);
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use crate::models::iperf::{SpeedTestMode, SpeedTestProfileDraft, SpeedTestStatus};
        use crate::services::iperf_service::tests::config;
        use crate::services::iperf_service::tests::unix::service;
        use std::os::unix::fs::PermissionsExt;
        use std::path::Path;

        fn program(dir: &Path, body: &str) -> IperfProgram {
            let path = dir.join("iperf3");
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            IperfProgram {
                path,
                version: Some("3.19".into()),
            }
        }

        fn fixture() -> String {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/iperf3/tcp-stream.jsonl")
                .display()
                .to_string()
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_schedule_runs_once_stores_its_id_and_skips_while_busy() {
            let dir = tempfile::tempdir().unwrap();
            let (iperf, recorder, storage) = service();
            let auto = Automation::new(iperf.clone());
            auto.set_program(Some(program(dir.path(), &format!("cat '{}'", fixture()))));
            let profile = storage
                .save_speed_test_profile(&SpeedTestProfileDraft {
                    id: None,
                    name: "TCP".into(),
                    config: config(SpeedTestMode::TcpClient),
                })
                .unwrap();
            let schedule = storage
                .save_schedule(
                    &ScheduleDraft {
                        id: None,
                        name: "Alle 5 min".into(),
                        profile_id: profile.id,
                        location: Some("Keller".into()),
                        interval_mins: 5,
                        enabled: true,
                    },
                    0,
                )
                .unwrap();
            assert!(auto.tick(60_000).await.unwrap().is_empty(), "not due");
            let started = auto.tick(5 * 60_000).await.unwrap();
            assert_eq!(started.len(), 1);
            iperf.wait(started[0]).await;
            let test = storage.speed_test(started[0]).unwrap();
            assert_eq!(test.schedule_id, Some(schedule.id));
            assert_eq!(test.location.as_deref(), Some("Keller"));
            assert_eq!(test.status, SpeedTestStatus::Finished);
            let after = storage.schedule(schedule.id).unwrap();
            assert_eq!(after.next_run_at, 10 * 60_000);
            assert_eq!(after.last_test_id, Some(started[0]));

            // a long sleep: one run only
            let slow = program(dir.path(), "exec sleep 600");
            auto.set_program(Some(slow));
            let started = auto.tick(60 * 60_000).await.unwrap();
            assert_eq!(started.len(), 1);
            assert!(storage.schedule(schedule.id).unwrap().next_run_at > 60 * 60_000);
            // due again while that test runs: skipped
            let skipped = auto.tick(2 * 60 * 60_000).await.unwrap();
            assert!(skipped.is_empty());
            assert!(recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .any(|e| e.kind == "speed_test_skipped"));
            iperf.stop_all();
            iperf.wait(started[0]).await;
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_series_runs_in_order_and_stops_when_cancelled() {
            let dir = tempfile::tempdir().unwrap();
            let (iperf, _, storage) = service();
            let auto = Automation::new(iperf.clone());
            auto.set_program(Some(program(dir.path(), &format!("cat '{}'", fixture()))));
            let profile = storage
                .save_speed_test_profile(&SpeedTestProfileDraft {
                    id: None,
                    name: "TCP".into(),
                    config: config(SpeedTestMode::TcpClient),
                })
                .unwrap();
            let item = |server: &str| SeriesItem {
                profile_id: profile.id,
                server_address: Some(server.into()),
                location: None,
            };
            let series = storage
                .save_series(&SeriesDraft {
                    id: None,
                    name: "Zwei".into(),
                    pause_secs: 0,
                    items: vec![item("127.0.0.1"), item("127.0.0.2")],
                })
                .unwrap();
            let run = auto.run_series(series.id).unwrap();
            assert_eq!(run.total, 2);
            assert!(auto.run_series(series.id).is_err(), "one at a time");
            auto.wait_series().await;
            let tests = storage.list_speed_tests(10, 0).unwrap();
            assert_eq!(tests.len(), 2);
            assert!(tests
                .iter()
                .all(|t| t.series_run_id.as_deref() == Some(run.run_id.as_str())));
            assert_eq!(tests[0].config.server_address, "127.0.0.2");

            // a slow series, cancelled during step 1
            auto.set_program(Some(program(dir.path(), "exec sleep 600")));
            let run = auto.run_series(series.id).unwrap();
            for _ in 0..500 {
                if auto.series_run().is_some_and(|r| !r.test_ids.is_empty()) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            auto.stop_series();
            auto.wait_series().await;
            let tests: Vec<_> = storage
                .list_speed_tests(10, 0)
                .unwrap()
                .into_iter()
                .filter(|t| t.series_run_id.as_deref() == Some(run.run_id.as_str()))
                .collect();
            assert_eq!(tests.len(), 1, "step 2 never started");
            assert_eq!(tests[0].status, SpeedTestStatus::Stopped);
        }

        #[test]
        fn a_series_needs_valid_steps() {
            let (_, _, storage) = service();
            let draft = SeriesDraft {
                id: None,
                name: "x".into(),
                pause_secs: 0,
                items: vec![],
            };
            assert!(storage.save_series(&draft).is_err());
            let draft = SeriesDraft {
                items: vec![SeriesItem {
                    profile_id: 99,
                    server_address: None,
                    location: None,
                }],
                ..draft
            };
            assert!(storage.save_series(&draft).is_err());
        }
    }
}
