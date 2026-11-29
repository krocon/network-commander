use crate::error::AppResult;
use crate::models::{LanInterface, LanScanOptions, LanScanState, PortScanSpec, PortScanState};
use crate::AppState;
use tauri::State;

/// The interfaces with an IPv4 address that can be scanned.
#[tauri::command]
pub async fn lan_interfaces(state: State<'_, AppState>) -> AppResult<Vec<LanInterface>> {
    Ok(state.lan.interfaces().await)
}

/// Starts a scan of the interface and range in `options` (each `null` = automatic).
#[tauri::command]
pub async fn lan_scan_start(
    state: State<'_, AppState>,
    options: LanScanOptions,
) -> AppResult<LanScanState> {
    state.lan.start(options).await
}

#[tauri::command]
pub fn lan_scan_stop(state: State<'_, AppState>) -> LanScanState {
    state.lan.stop()
}

#[tauri::command]
pub fn lan_scan_clear(state: State<'_, AppState>) -> LanScanState {
    state.lan.clear()
}

#[tauri::command]
pub fn lan_scan_state(state: State<'_, AppState>) -> LanScanState {
    state.lan.state()
}

/// Scans the ports of `spec` on the device `ip` (a device of the list). Async: the scan is
/// spawned on the runtime, which a sync command (main thread) does not have.
#[tauri::command]
pub async fn lan_port_scan_start(
    state: State<'_, AppState>,
    ip: String,
    spec: PortScanSpec,
) -> AppResult<PortScanState> {
    state.lan.port_scan_start(&ip, &spec).await
}

#[tauri::command]
pub fn lan_port_scan_stop(state: State<'_, AppState>) -> PortScanState {
    state.lan.port_scan_stop()
}

#[tauri::command]
pub fn lan_port_scan_state(state: State<'_, AppState>) -> PortScanState {
    state.lan.port_scan_state()
}
