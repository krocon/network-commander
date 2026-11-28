use crate::error::AppResult;
use crate::models::project::{DashboardSnapshot, GlobalSearchHit, Project, ProjectDraft};
use crate::AppState;
use tauri::State;

#[tauri::command(async)]
pub fn projects_list(state: State<'_, AppState>) -> AppResult<Vec<Project>> {
    state.storage.projects()
}

#[tauri::command(async)]
pub fn project_save(state: State<'_, AppState>, project: ProjectDraft) -> AppResult<Project> {
    state.storage.save_project(&project)
}

/// Deletes a project; its records move to `Standard`.
#[tauri::command(async)]
pub fn project_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.storage.delete_project(id)
}

/// Sets the project of new records and lists; answers the id really active (unknown → Standard).
#[tauri::command(async)]
pub fn project_activate(state: State<'_, AppState>, id: i64) -> AppResult<i64> {
    state.storage.activate_project(id)
}

#[tauri::command]
pub async fn dashboard_snapshot(
    state: State<'_, AppState>,
    project_id: i64,
) -> AppResult<DashboardSnapshot> {
    state.dashboard.snapshot(project_id).await
}

#[tauri::command(async)]
pub fn global_search(
    state: State<'_, AppState>,
    query: String,
    project_id: i64,
    limit: u32,
) -> AppResult<Vec<GlobalSearchHit>> {
    state.storage.global_search(&query, project_id, limit)
}
