//! Network Commander – Tauri desktop shell.
//!
//! Layers: `commands` (Tauri commands, thin) → `services` (process manager, tool detection,
//! storage; free of Tauri) → `models`/`error` (DTOs shared with the frontend). Only this file and
//! `commands` know Tauri.

pub mod commands;
pub mod error;
pub mod models;
pub mod services;

use crate::models::{AppEvent, ProcessInfo, ProcessOutput};
use crate::services::event_log::EventLog;
use crate::services::process_manager::ProcessManager;
use crate::services::storage_service::Storage;
use crate::services::tool_service::ToolService;
use crate::services::Notifier;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
use tauri_plugin_window_state::StateFlags;

/// Event names; `src/app/core/api/` mirrors them.
pub const EVENT_PROCESS_STATE: &str = "process://state";
pub const EVENT_PROCESS_OUTPUT: &str = "process://output";
pub const EVENT_APP_EVENT: &str = "events://new";

const DATABASE_FILE: &str = "network-commander.sqlite";
const LOG_FILE: &str = "network-commander";

/// State shared by the commands. It belongs to the process, not to a window.
pub struct AppState {
    pub storage: Arc<Storage>,
    pub processes: ProcessManager,
    pub tools: ToolService,
    pub events: EventLog,
    pub data_dir: PathBuf,
    pub database_path: PathBuf,
}

/// Passes state changes on to the webview as Tauri events.
struct TauriNotifier(AppHandle);

impl TauriNotifier {
    fn emit<T: serde::Serialize + Clone>(&self, event: &str, payload: &T) {
        if let Err(e) = self.0.emit(event, payload.clone()) {
            log::warn!("event {event} could not be sent: {e}");
        }
    }
}

impl Notifier for TauriNotifier {
    fn process_state(&self, info: &ProcessInfo) {
        log::info!(
            "process {} ({}) {:?} exit={:?}: {}",
            info.id,
            info.tool,
            info.state,
            info.exit_code,
            info.command_line
        );
        self.emit(EVENT_PROCESS_STATE, info);
    }

    fn process_output(&self, output: &ProcessOutput) {
        self.emit(EVENT_PROCESS_OUTPUT, output);
    }

    fn app_event(&self, event: &AppEvent) {
        log::info!("event {} [{}]: {}", event.kind, event.source, event.title);
        self.emit(EVENT_APP_EVENT, event);
    }
}

/// Shows the main window (it starts hidden until the colour scheme is on).
pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if !window.is_visible().unwrap_or(false) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

fn log_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let level = if cfg!(debug_assertions) {
        log::LevelFilter::Debug
    } else {
        log::LevelFilter::Info
    };
    tauri_plugin_log::Builder::new()
        .clear_targets()
        .target(Target::new(TargetKind::Stdout))
        .target(Target::new(TargetKind::LogDir {
            file_name: Some(LOG_FILE.to_owned()),
        }))
        .level(level)
        .max_file_size(2_000_000)
        .rotation_strategy(RotationStrategy::KeepSome(3))
        .build()
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let data_dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&data_dir)?;
    let database_path = data_dir.join(DATABASE_FILE);
    let storage = Arc::new(Storage::open(&database_path)?);
    let notifier: Arc<dyn Notifier> = Arc::new(TauriNotifier(handle.clone()));
    let processes = ProcessManager::new(notifier.clone());
    let events = EventLog::new(storage.clone(), notifier);
    let tools = ToolService::new(storage.clone(), processes.clone(), events.clone());
    log::info!("database: {}", database_path.display());
    app.manage(AppState {
        storage,
        processes,
        tools,
        events,
        data_dir,
        database_path,
    });

    // Fallback: the frontend shows the window once its scheme is on; if it never does, show it anyway.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(1));
        show_main(&handle);
    });
    Ok(())
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(log_plugin())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                // visibility is the frontend's business (see `show_main`)
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .setup(setup)
        .invoke_handler(tauri::generate_handler![
            commands::system::system_info,
            commands::system::set_window_chrome,
            commands::tools::tools_detect,
            commands::tools::tool_set_path,
            commands::tools::tool_pick_path,
            commands::processes::process_list,
            commands::processes::process_stop,
            commands::processes::process_restart,
            commands::processes::process_output,
            commands::processes::process_clear_finished,
            commands::settings::settings_load,
            commands::settings::settings_save,
            commands::events::events_list,
            commands::events::events_mark_read,
        ])
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|handle, event| {
            if let RunEvent::Exit = event {
                // no child process outlives the app
                if let Some(state) = handle.try_state::<AppState>() {
                    state.processes.shutdown();
                }
            }
        }),
        Err(e) => {
            eprintln!("error while starting Network Commander: {e}");
            std::process::exit(1);
        }
    }
}
