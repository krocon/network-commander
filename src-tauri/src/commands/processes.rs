use crate::error::AppResult;
use crate::models::{OutputSnapshot, ProcessInfo};
use crate::AppState;
use tauri::State;

#[tauri::command]
pub fn process_list(state: State<'_, AppState>) -> Vec<ProcessInfo> {
    state.processes.list()
}

#[tauri::command]
pub fn process_stop(state: State<'_, AppState>, id: u64) -> AppResult<()> {
    state.processes.stop(id)
}

#[tauri::command]
pub async fn process_restart(state: State<'_, AppState>, id: u64) -> AppResult<ProcessInfo> {
    state.processes.restart(id).await
}

#[tauri::command]
pub fn process_output(state: State<'_, AppState>, id: u64) -> AppResult<OutputSnapshot> {
    state.processes.output(id)
}

#[tauri::command]
pub fn process_clear_finished(state: State<'_, AppState>) -> Vec<ProcessInfo> {
    state.processes.clear_finished()
}
