use crate::error::AppResult;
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
