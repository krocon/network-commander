use crate::error::AppResult;
use crate::models::installer::{InstallPlan, InstallStatus};
use crate::models::{ToolId, ToolStatus};
use crate::AppState;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

/// Looks for all tools again and returns what was found.
#[tauri::command]
pub async fn tools_detect(state: State<'_, AppState>) -> AppResult<Vec<ToolStatus>> {
    state.tools.detect_all().await
}

/// Sets the executable of a tool (`path: null` = search automatically) and detects it again.
#[tauri::command]
pub async fn tool_set_path(
    state: State<'_, AppState>,
    tool: ToolId,
    path: Option<String>,
) -> AppResult<ToolStatus> {
    state.tools.set_custom_path(tool, path.as_deref())?;
    state.tools.detect(tool).await
}

/// The native "choose a file" dialog; `null` when it was cancelled. Nothing is stored here.
#[tauri::command]
pub async fn tool_pick_path(app: AppHandle) -> Option<String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Programmdatei wählen")
        .blocking_pick_file()?;
    picked.into_path().ok().map(|p| p.display().to_string())
}

/// What installing `tools` (`null` = every missing tool) would run, and what needs a terminal.
#[tauri::command]
pub async fn tools_install_plan(
    state: State<'_, AppState>,
    tools: Option<Vec<ToolId>>,
) -> AppResult<InstallPlan> {
    state.tool_installer.plan(tools).await
}

/// Installs `tools` with the system package manager; only with `confirmed: true`. Runs in the
/// background, progress as event `tools://install`.
#[tauri::command]
pub async fn tools_install_start(
    state: State<'_, AppState>,
    tools: Vec<ToolId>,
    confirmed: bool,
) -> AppResult<InstallStatus> {
    state.tool_installer.start(tools, confirmed).await
}

/// Cancels the running installation.
#[tauri::command]
pub async fn tools_install_stop(state: State<'_, AppState>) -> AppResult<InstallStatus> {
    state.tool_installer.stop()
}

/// The state of the installer (last run).
#[tauri::command]
pub async fn tools_install_status(state: State<'_, AppState>) -> AppResult<InstallStatus> {
    Ok(state.tool_installer.status())
}
