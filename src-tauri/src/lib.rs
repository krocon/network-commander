//! Network Commander – a fast, simple LAN scanner (Tauri desktop shell).
//!
//! Layers: `commands` (Tauri commands, thin) → `services` (LAN scan, settings; free of Tauri) →
//! `models`/`error` (DTOs shared with the frontend). Only this file and `commands` know Tauri.

pub mod commands;
pub mod error;
pub mod i18n;
pub mod models;
pub mod services;

use crate::services::lan::LanService;
use crate::services::settings_store::SettingsStore;
use crate::services::Notifier;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
use tauri_plugin_window_state::StateFlags;

const SETTINGS_FILE: &str = "settings.json";
const LOG_FILE: &str = "network-commander";

/// State shared by the commands. It belongs to the process, not to a window.
pub struct AppState {
    pub settings: SettingsStore,
    pub lan: LanService,
    pub data_dir: PathBuf,
}

/// Passes state changes on to the webview as Tauri events.
struct TauriNotifier(AppHandle);

impl Notifier for TauriNotifier {
    fn emit(&self, name: &'static str, payload: serde_json::Value) {
        if let Err(e) = self.0.emit(name, payload) {
            log::warn!("event {name} could not be sent: {e}");
        }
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
    let settings = SettingsStore::new(data_dir.join(SETTINGS_FILE));
    let lan = LanService::new(Arc::new(TauriNotifier(handle.clone())));
    log::info!("settings: {}", settings.path().display());
    app.manage(AppState {
        settings,
        lan,
        data_dir,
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
            commands::system::set_language,
            commands::settings::settings_load,
            commands::settings::settings_save,
            commands::files::file_save_text,
            commands::lan::lan_interfaces,
            commands::lan::lan_scan_start,
            commands::lan::lan_scan_stop,
            commands::lan::lan_scan_clear,
            commands::lan::lan_scan_state,
            commands::lan::lan_port_scan_start,
            commands::lan::lan_port_scan_stop,
            commands::lan::lan_port_scan_state,
        ])
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|handle, event| {
            if let RunEvent::Exit = event {
                if let Some(state) = handle.try_state::<AppState>() {
                    state.lan.shutdown();
                }
            }
        }),
        Err(e) => {
            eprintln!("error while starting Network Commander: {e}");
            std::process::exit(1);
        }
    }
}
