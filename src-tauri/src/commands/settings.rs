use crate::error::AppResult;
use crate::AppState;
use serde_json::Value;
use tauri::State;

/// The stored settings; `null` when nothing was saved yet (or what is there cannot be read).
#[tauri::command(async)]
pub fn settings_load(state: State<'_, AppState>) -> Option<Value> {
    state.settings.load()
}

#[tauri::command(async)]
pub fn settings_save(state: State<'_, AppState>, settings: Value) -> AppResult<()> {
    state.settings.save(&settings)
}
