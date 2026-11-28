use crate::error::AppResult;
use crate::models::iperf::{
    ExportFormat, LocationStats, PerformancePoint, ScheduleDraft, SeriesDraft, SeriesRun,
    ServerInfo, ServerRequest, SpeedTestComparison, SpeedTestConfig, SpeedTestDetail,
    SpeedTestFilter, SpeedTestProfile, SpeedTestProfileDraft, SpeedTestSchedule, SpeedTestSeries,
    SpeedTestSummary,
};
use crate::models::now_ms;
use crate::services::iperf_analytics;
use crate::AppState;
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn iperf_start(
    state: State<'_, AppState>,
    config: SpeedTestConfig,
) -> AppResult<SpeedTestSummary> {
    state.iperf.start(config).await
}

#[tauri::command]
pub fn iperf_stop(state: State<'_, AppState>, test_id: i64) -> AppResult<()> {
    state.iperf.stop(test_id)
}

#[tauri::command(async)]
pub fn iperf_list(
    state: State<'_, AppState>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<Vec<SpeedTestSummary>> {
    state.iperf.list(limit.unwrap_or(200), offset.unwrap_or(0))
}

#[tauri::command(async)]
pub fn iperf_detail(state: State<'_, AppState>, test_id: i64) -> AppResult<SpeedTestDetail> {
    state.iperf.detail(test_id)
}

#[tauri::command]
pub async fn iperf_delete(state: State<'_, AppState>, test_id: i64) -> AppResult<()> {
    state.iperf.delete(test_id).await
}

/// Writes the chosen tests as CSV or JSON to a file the user picks; `null` when cancelled.
#[tauri::command]
pub async fn iperf_export(
    app: AppHandle,
    state: State<'_, AppState>,
    test_ids: Vec<i64>,
    format: ExportFormat,
) -> AppResult<Option<String>> {
    let csv = format == ExportFormat::Csv;
    let text = state.iperf.export(&test_ids, csv)?;
    let name = if csv {
        "speed-tests.csv"
    } else {
        "speed-tests.json"
    };
    crate::commands::files::save_with_dialog(&app, name, text).await
}

#[tauri::command]
pub async fn iperf_server_start(
    state: State<'_, AppState>,
    request: ServerRequest,
) -> AppResult<ServerInfo> {
    state.iperf.start_server(request).await
}

#[tauri::command]
pub fn iperf_server_stop(state: State<'_, AppState>) -> AppResult<()> {
    state.iperf.stop_server()
}

#[tauri::command]
pub fn iperf_server_status(state: State<'_, AppState>) -> Option<ServerInfo> {
    state.iperf.server()
}

#[tauri::command(async)]
pub fn iperf_profiles_list(state: State<'_, AppState>) -> AppResult<Vec<SpeedTestProfile>> {
    state.iperf.profiles()
}

#[tauri::command(async)]
pub fn iperf_profile_save(
    state: State<'_, AppState>,
    profile: SpeedTestProfileDraft,
) -> AppResult<SpeedTestProfile> {
    state.iperf.save_profile(&profile)
}

#[tauri::command(async)]
pub fn iperf_profile_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.iperf.delete_profile(id)
}

#[tauri::command(async)]
pub fn iperf_schedules_list(state: State<'_, AppState>) -> AppResult<Vec<SpeedTestSchedule>> {
    state.storage.schedules()
}

#[tauri::command(async)]
pub fn iperf_schedule_save(
    state: State<'_, AppState>,
    schedule: ScheduleDraft,
) -> AppResult<SpeedTestSchedule> {
    state.storage.save_schedule(&schedule, now_ms())
}

#[tauri::command(async)]
pub fn iperf_schedule_toggle(
    state: State<'_, AppState>,
    id: i64,
    enabled: bool,
) -> AppResult<SpeedTestSchedule> {
    state.storage.set_schedule_enabled(id, enabled, now_ms())
}

#[tauri::command(async)]
pub fn iperf_schedule_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.storage.delete_schedule(id)
}

#[tauri::command(async)]
pub fn iperf_series_list(state: State<'_, AppState>) -> AppResult<Vec<SpeedTestSeries>> {
    state.storage.series_list()
}

#[tauri::command(async)]
pub fn iperf_series_save(
    state: State<'_, AppState>,
    series: SeriesDraft,
) -> AppResult<SpeedTestSeries> {
    state.storage.save_series(&series)
}

#[tauri::command(async)]
pub fn iperf_series_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.storage.delete_series(id)
}

#[tauri::command]
pub async fn iperf_series_run(state: State<'_, AppState>, id: i64) -> AppResult<SeriesRun> {
    state.automation.run_series(id)
}

#[tauri::command]
pub fn iperf_series_stop(state: State<'_, AppState>) {
    state.automation.stop_series()
}

#[tauri::command]
pub fn iperf_series_status(state: State<'_, AppState>) -> Option<SeriesRun> {
    state.automation.series_run()
}

#[tauri::command(async)]
pub fn iperf_compare(
    state: State<'_, AppState>,
    test_a_id: i64,
    test_b_id: i64,
) -> AppResult<SpeedTestComparison> {
    Ok(iperf_analytics::compare(
        state.iperf.detail(test_a_id)?,
        state.iperf.detail(test_b_id)?,
    ))
}

fn filtered_tests(state: &AppState, filter: &SpeedTestFilter) -> AppResult<Vec<SpeedTestSummary>> {
    state.storage.speed_tests_between(
        filter.from_ms.unwrap_or(0),
        filter.to_ms.unwrap_or(i64::MAX),
    )
}

#[tauri::command(async)]
pub fn iperf_location_stats(
    state: State<'_, AppState>,
    filter: SpeedTestFilter,
) -> AppResult<Vec<LocationStats>> {
    let tests = filtered_tests(&state, &filter)?;
    Ok(iperf_analytics::location_stats(&tests, &filter))
}

#[tauri::command(async)]
pub fn iperf_history_series(
    state: State<'_, AppState>,
    filter: SpeedTestFilter,
) -> AppResult<Vec<PerformancePoint>> {
    let tests = filtered_tests(&state, &filter)?;
    Ok(iperf_analytics::history(&tests, &filter))
}
