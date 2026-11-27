use crate::error::{AppError, AppResult, ErrorCode};
use crate::AppState;
use serde_json::Value;
use tauri::State;

/// The settings of the frontend are one JSON document under this key.
const KEY: &str = "settings";

/// The stored settings; `null` when nothing was saved yet (or what is there cannot be read).
#[tauri::command(async)]
pub fn settings_load(state: State<'_, AppState>) -> AppResult<Option<Value>> {
    let Some(text) = state.storage.setting(KEY)? else {
        return Ok(None);
    };
    Ok(serde_json::from_str::<Value>(&text)
        .ok()
        .filter(Value::is_object))
}

#[tauri::command(async)]
pub fn settings_save(state: State<'_, AppState>, settings: Value) -> AppResult<()> {
    if !settings.is_object() {
        return Err(AppError::invalid("settings must be an object"));
    }
    let text = serde_json::to_string(&settings)
        .map_err(|e| AppError::new(ErrorCode::InvalidInput, e.to_string()))?;
    state.storage.set_setting(KEY, &text)
}
