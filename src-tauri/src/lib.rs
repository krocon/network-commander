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
use crate::services::dashboard_service::DashboardService;
use crate::services::event_log::EventLog;
use crate::services::iperf_scheduler::Automation;
use crate::services::iperf_service::IperfService;
use crate::services::nmap_service::ScannerService;
use crate::services::process_manager::ProcessManager;
use crate::services::reports_service::ReportsService;
use crate::services::secrets::KeyringSecretStore;
use crate::services::storage_service::Storage;
use crate::services::tool_installer::ToolInstallerService;
use crate::services::tool_service::ToolService;
use crate::services::topology_service::TopologyService;
use crate::services::tshark_service::CaptureService;
use crate::services::zabbix_service::ZabbixService;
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
    pub tool_installer: ToolInstallerService,
    pub events: EventLog,
    pub scanner: ScannerService,
    pub iperf: IperfService,
    pub automation: Automation,
    pub capture: CaptureService,
    pub zabbix: Arc<ZabbixService>,
    pub topology: TopologyService,
    pub dashboard: DashboardService,
    pub reports: Arc<ReportsService>,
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

    fn module_event(&self, name: &'static str, payload: serde_json::Value) {
        self.emit(name, &payload);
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
    let events = EventLog::new(storage.clone(), notifier.clone());
    let tools = ToolService::new(storage.clone(), processes.clone(), events.clone());
    let tool_installer = ToolInstallerService::new(
        tools.clone(),
        processes.clone(),
        events.clone(),
        notifier.clone(),
    );
    let scanner = ScannerService::new(
        storage.clone(),
        processes.clone(),
        Some(tools.clone()),
        events.clone(),
        notifier.clone(),
        data_dir.clone(),
    )?;
    let iperf = IperfService::new(
        storage.clone(),
        processes.clone(),
        Some(tools.clone()),
        events.clone(),
        notifier.clone(),
    )?;
    let capture = CaptureService::new(
        storage.clone(),
        processes.clone(),
        Some(tools.clone()),
        events.clone(),
        notifier,
        data_dir.clone(),
    )?;
    let zabbix = Arc::new(ZabbixService::new(
        storage.clone(),
        Arc::new(KeyringSecretStore),
        events.clone(),
    ));
    let topology = TopologyService::new(storage.clone(), zabbix.clone());
    let dashboard = DashboardService::new(storage.clone(), zabbix.clone());
    let reports = Arc::new(ReportsService::new(
        storage.clone(),
        zabbix.clone(),
        database_path.clone(),
    ));
    let automation = Automation::new(iperf.clone());
    {
        let automation = automation.clone();
        tauri::async_runtime::spawn(async move { automation.spawn() });
    }
    log::info!("database: {}", database_path.display());
    app.manage(AppState {
        storage,
        processes,
        tools,
        tool_installer,
        events,
        scanner,
        iperf,
        automation,
        capture,
        zabbix,
        topology,
        dashboard,
        reports,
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
        .plugin(tauri_plugin_opener::init())
        .setup(setup)
        .invoke_handler(tauri::generate_handler![
            commands::system::system_info,
            commands::system::set_window_chrome,
            commands::tools::tools_detect,
            commands::tools::tool_set_path,
            commands::tools::tool_pick_path,
            commands::tools::tools_install_plan,
            commands::tools::tools_install_start,
            commands::tools::tools_install_stop,
            commands::tools::tools_install_status,
            commands::processes::process_list,
            commands::processes::process_stop,
            commands::processes::process_restart,
            commands::processes::process_output,
            commands::processes::process_clear_finished,
            commands::settings::settings_load,
            commands::settings::settings_save,
            commands::events::events_list,
            commands::events::events_mark_read,
            commands::files::file_save_text,
            commands::scanner::scanner_start,
            commands::scanner::scanner_stop,
            commands::scanner::scanner_list,
            commands::scanner::scanner_detail,
            commands::scanner::scanner_raw_xml,
            commands::scanner::scanner_delete,
            commands::scanner::scanner_profiles_list,
            commands::scanner::scanner_profile_save,
            commands::scanner::scanner_profile_delete,
            commands::scanner::scanner_profile_export,
            commands::scanner::scanner_profile_import,
            commands::scanner::scanner_nse_list,
            commands::scanner::scanner_nse_source,
            commands::scanner::scanner_compare,
            commands::iperf::iperf_start,
            commands::iperf::iperf_stop,
            commands::iperf::iperf_list,
            commands::iperf::iperf_detail,
            commands::iperf::iperf_delete,
            commands::iperf::iperf_export,
            commands::iperf::iperf_server_start,
            commands::iperf::iperf_server_stop,
            commands::iperf::iperf_server_status,
            commands::iperf::iperf_profiles_list,
            commands::iperf::iperf_profile_save,
            commands::iperf::iperf_profile_delete,
            commands::iperf::iperf_schedules_list,
            commands::iperf::iperf_schedule_save,
            commands::iperf::iperf_schedule_toggle,
            commands::iperf::iperf_schedule_delete,
            commands::iperf::iperf_series_list,
            commands::iperf::iperf_series_save,
            commands::iperf::iperf_series_delete,
            commands::iperf::iperf_series_run,
            commands::iperf::iperf_series_stop,
            commands::iperf::iperf_series_status,
            commands::iperf::iperf_compare,
            commands::iperf::iperf_location_stats,
            commands::iperf::iperf_history_series,
            commands::capture::capture_interfaces,
            commands::capture::capture_start,
            commands::capture::capture_stop,
            commands::capture::capture_open_file,
            commands::capture::capture_save_as,
            commands::capture::capture_list,
            commands::capture::capture_delete,
            commands::capture::capture_packets,
            commands::capture::capture_annotate,
            commands::capture::capture_export,
            commands::capture::capture_packet_detail,
            commands::capture::capture_validate_filter,
            commands::capture::capture_filter_fields,
            commands::capture::capture_apply_filter,
            commands::capture::capture_tcp_streams,
            commands::capture::capture_follow_tcp_stream,
            commands::capture::capture_tcp_graph,
            commands::capture::capture_protocol_hierarchy,
            commands::capture::capture_endpoints,
            commands::capture::capture_conversations,
            commands::capture::capture_io_graph,
            commands::capture::capture_packet_lengths,
            commands::capture::capture_expert_info,
            commands::capture::capture_traffic_summary,
            commands::monitoring::zabbix_servers_list,
            commands::monitoring::zabbix_server_save,
            commands::monitoring::zabbix_server_delete,
            commands::monitoring::zabbix_server_test,
            commands::monitoring::zabbix_hosts,
            commands::monitoring::zabbix_host_metrics,
            commands::monitoring::zabbix_discovery,
            commands::monitoring::zabbix_dashboard_summary,
            commands::monitoring::zabbix_metric_history,
            commands::monitoring::zabbix_problems,
            commands::monitoring::zabbix_problem_history,
            commands::monitoring::zabbix_acknowledge,
            commands::monitoring::zabbix_integrations,
            commands::topology::topology_load,
            commands::topology::topology_save_positions,
            commands::topology::topology_reset_positions,
            commands::topology::topology_edge_add,
            commands::topology::topology_edge_delete,
            commands::topology::topology_node_override,
            commands::dashboard::projects_list,
            commands::dashboard::project_save,
            commands::dashboard::project_delete,
            commands::dashboard::project_activate,
            commands::dashboard::dashboard_snapshot,
            commands::dashboard::global_search,
            commands::reports::history_list,
            commands::reports::monitoring_snapshot_create,
            commands::reports::monitoring_snapshot_delete,
            commands::reports::network_evolution,
            commands::reports::reports_list,
            commands::reports::report_create,
            commands::reports::report_spec,
            commands::reports::report_delete,
            commands::reports::report_reveal,
        ])
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|handle, event| {
            if let RunEvent::Exit = event {
                // no child process outlives the app
                if let Some(state) = handle.try_state::<AppState>() {
                    state.automation.shutdown();
                    // no package manager keeps running unseen
                    state.tool_installer.shutdown();
                    // TShark finishes its files before everything else is stopped
                    tauri::async_runtime::block_on(async {
                        state.capture.shutdown().await;
                        state.zabbix.shutdown().await;
                    });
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
