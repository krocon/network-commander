use crate::commands::files;
use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::reports::{
    ChartImage, HistoryFilter, HistoryPage, MonitoringSnapshotSummary, NetworkEvolution,
    ReportSpec, ReportSummary,
};
use crate::services::export_service;
use crate::AppState;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

#[tauri::command(async)]
pub fn history_list(state: State<'_, AppState>, filter: HistoryFilter) -> AppResult<HistoryPage> {
    state.reports.history(&filter)
}

#[tauri::command]
pub async fn monitoring_snapshot_create(
    state: State<'_, AppState>,
    project_id: i64,
    server_id: i64,
) -> AppResult<MonitoringSnapshotSummary> {
    state.reports.snapshot(project_id, server_id).await
}

#[tauri::command(async)]
pub fn monitoring_snapshot_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.storage.delete_monitoring_snapshot(id)
}

#[tauri::command(async)]
pub fn network_evolution(
    state: State<'_, AppState>,
    project_id: i64,
    from_ms: Option<i64>,
    to_ms: Option<i64>,
) -> AppResult<NetworkEvolution> {
    state.reports.evolution(project_id, from_ms, to_ms)
}

#[tauri::command(async)]
pub fn reports_list(state: State<'_, AppState>, project_id: i64) -> AppResult<Vec<ReportSummary>> {
    state.storage.reports(project_id)
}

/// Asks where to save (native dialog; the path never comes from the frontend) and writes the
/// report there. `None` when the dialog was cancelled.
#[tauri::command]
pub async fn report_create(
    app: AppHandle,
    state: State<'_, AppState>,
    spec: ReportSpec,
    charts: Vec<ChartImage>,
) -> AppResult<Option<ReportSummary>> {
    let name = format!(
        "{}.{}",
        spec.title.trim(),
        export_service::extension(&spec.format)
    );
    let Some(target) = files::pick_save_path(&app, &name).await? else {
        return Ok(None);
    };
    let reports = state.reports.clone();
    tauri::async_runtime::spawn_blocking(move || reports.export(&spec, &charts, &target))
        .await
        .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))?
        .map(Some)
}

#[tauri::command(async)]
pub fn report_spec(state: State<'_, AppState>, id: i64) -> AppResult<ReportSpec> {
    state.reports.spec(id)
}

/// Deletes the entry; the file stays where the user saved it.
#[tauri::command(async)]
pub fn report_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.storage.delete_report(id)
}

/// Shows the exported file in Finder/Explorer; only paths of stored reports.
#[tauri::command(async)]
pub fn report_reveal(app: AppHandle, state: State<'_, AppState>, id: i64) -> AppResult<()> {
    let (report, _) = state.storage.report(id)?;
    let path = report
        .file_path
        .filter(|_| !report.file_missing)
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "die Datei ist nicht mehr vorhanden"))?;
    app.opener()
        .reveal_item_in_dir(&path)
        .map_err(|e| AppError::new(ErrorCode::Io, e.to_string()))
}
