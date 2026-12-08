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
use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, RunEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
use tauri_plugin_window_state::StateFlags;

const SETTINGS_FILE: &str = "settings.json";
const LOG_FILE: &str = "network-commander";

/// A chosen entry of the native menu: the payload is its id, an action id of `action-catalog.ts`.
pub const EVENT_MENU_ACTION: &str = "menu://action";

/// Entries of the native menu that run an action of the frontend (menu id = action id), with
/// their accelerator. "Copy rows" has none: ⌘C stays with Edit → Copy for text fields, and the
/// frontend takes it first when the device list has the focus.
const MENU_ACTIONS: &[(&str, Option<&str>)] =
    &[("COPY_ROWS", None), ("COPY_IPS", Some("CmdOrCtrl+Shift+C"))];

/// The text of a menu entry in the language set (`set_language`).
fn menu_label(id: &str) -> String {
    match id {
        "COPY_ROWS" => tr!(
            de: "Ausgewählte Zeilen kopieren",
            en: "Copy Selected Rows",
            fr: "Copier les lignes sélectionnées",
            es: "Copiar filas seleccionadas",
            pl: "Kopiuj zaznaczone wiersze",
            ru: "Копировать выбранные строки",
        ),
        "COPY_IPS" => tr!(
            de: "IP-Adressen kopieren",
            en: "Copy IP Addresses",
            fr: "Copier les adresses IP",
            es: "Copiar direcciones IP",
            pl: "Kopiuj adresy IP",
            ru: "Копировать IP-адреса",
        ),
        _ => id.to_owned(),
    }
}

/// The platform's default menu; Edit gets the copy entries of the device list.
fn build_menu<R: tauri::Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    let mut items: Vec<MenuItem<R>> = Vec::new();
    for (id, accelerator) in MENU_ACTIONS {
        items.push(MenuItem::with_id(
            app,
            *id,
            menu_label(id),
            true,
            *accelerator,
        )?);
    }
    let edit = menu.items()?.into_iter().find_map(|item| {
        let submenu = item.as_submenu()?;
        (submenu.text().ok()? == "Edit").then(|| submenu.clone())
    });
    match edit {
        Some(edit) => {
            edit.append(&PredefinedMenuItem::separator(app)?)?;
            for item in &items {
                edit.append(item)?;
            }
        }
        None => {
            let mut edit = SubmenuBuilder::new(app, "Edit");
            for item in &items {
                edit = edit.item(item);
            }
            menu.append(&edit.build()?)?;
        }
    }
    Ok(menu)
}

/// Writes the menu entries in the language set; called by `set_language`.
pub fn relabel_menu<R: tauri::Runtime>(app: &AppHandle<R>) {
    let Some(menu) = app.menu() else {
        return;
    };
    for top in menu.items().unwrap_or_default() {
        let Some(submenu) = top.as_submenu() else {
            continue;
        };
        for (id, _) in MENU_ACTIONS {
            if let Some(MenuItemKind::MenuItem(item)) = submenu.get(*id) {
                let _ = item.set_text(menu_label(id));
            }
        }
    }
}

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
    i18n::set_language("system");
    let app = tauri::Builder::default()
        .plugin(log_plugin())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                // visibility is the frontend's business (see `show_main`)
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .menu(build_menu)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if MENU_ACTIONS.iter().any(|(action, _)| *action == id) {
                if let Err(e) = app.emit(EVENT_MENU_ACTION, id) {
                    log::warn!("menu action {id} could not be sent: {e}");
                }
            }
        })
        .setup(setup)
        .invoke_handler(tauri::generate_handler![
            commands::system::system_info,
            commands::system::set_window_chrome,
            commands::system::set_language,
            commands::system::clipboard_write_text,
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
