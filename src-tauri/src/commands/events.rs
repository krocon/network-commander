use crate::error::AppResult;
use crate::models::AppEvent;
use crate::AppState;
use tauri::State;

/// The newest events first.
#[tauri::command(async)]
pub fn events_list(state: State<'_, AppState>, limit: Option<u32>) -> AppResult<Vec<AppEvent>> {
    state.events.list(limit.unwrap_or(100))
}

/// Marks all events as read; returns how many were unread.
#[tauri::command(async)]
pub fn events_mark_read(state: State<'_, AppState>) -> AppResult<usize> {
    state.events.mark_read()
}
