use crate::error::AppResult;
use crate::models::capture::{
    CaptureExportFormat, CaptureInterfacesResult, CaptureRequest, CaptureSummary, ConversationRow,
    EndpointRow, ExpertEntry, ExportScope, FilterFieldSuggestion, FilterResult, FilterValidation,
    HierarchyNode, IoPoint, LengthBucket, PacketDetail, PacketPage, PacketSort, SortDir,
    StatsLayer, TcpConversationStats, TcpStreamContent, TcpStreamGraphData, TrafficSummary,
};
use crate::AppState;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn capture_interfaces(state: State<'_, AppState>) -> AppResult<CaptureInterfacesResult> {
    state.capture.interfaces().await
}

#[tauri::command]
pub async fn capture_start(
    state: State<'_, AppState>,
    request: CaptureRequest,
) -> AppResult<CaptureSummary> {
    state.capture.start(request).await
}

#[tauri::command]
pub async fn capture_stop(state: State<'_, AppState>, capture_id: i64) -> AppResult<()> {
    state.capture.stop(capture_id).await
}

/// Native "open" dialog for a PCAP/PCAPNG file; `null` when cancelled.
#[tauri::command]
pub async fn capture_open_file(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<CaptureSummary>> {
    let picked = crate::commands::files::pick_file(
        &app,
        "Mitschnitt öffnen",
        &[("Mitschnitte", &["pcapng", "pcap", "cap", "pcapng.gz"])],
    )
    .await?;
    match picked {
        Some(path) => state.capture.open_file(&path).map(Some),
        None => Ok(None),
    }
}

/// Copies the capture file to a place the user picks; `null` when cancelled.
#[tauri::command]
pub async fn capture_save_as(
    app: AppHandle,
    state: State<'_, AppState>,
    capture_id: i64,
) -> AppResult<Option<String>> {
    let source = state.capture.file_of(capture_id)?;
    let name = source
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "capture.pcapng".into());
    let Some(target) = save_path(&app, &name).await? else {
        return Ok(None);
    };
    let (from, to) = (source.clone(), target.clone());
    tauri::async_runtime::spawn_blocking(move || std::fs::copy(&from, &to))
        .await
        .map_err(|e| crate::error::AppError::new(crate::error::ErrorCode::Io, e.to_string()))?
        .map_err(|e| crate::error::AppError::from_io(&e, &source))?;
    Ok(Some(target.display().to_string()))
}

async fn save_path(app: &AppHandle, name: &str) -> AppResult<Option<std::path::PathBuf>> {
    let name = name.to_owned();
    let app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Speichern unter")
            .set_file_name(&name)
            .blocking_save_file()
    })
    .await
    .map_err(|e| crate::error::AppError::new(crate::error::ErrorCode::Io, e.to_string()))?;
    match picked {
        Some(p) => p
            .into_path()
            .map(Some)
            .map_err(|e| crate::error::AppError::invalid(e.to_string())),
        None => Ok(None),
    }
}

#[tauri::command(async)]
pub fn capture_list(state: State<'_, AppState>) -> AppResult<Vec<CaptureSummary>> {
    state.capture.list()
}

#[tauri::command]
pub async fn capture_delete(
    state: State<'_, AppState>,
    capture_id: i64,
    delete_file: bool,
) -> AppResult<()> {
    state.capture.delete(capture_id, delete_file).await
}

#[tauri::command]
pub async fn capture_packets(
    state: State<'_, AppState>,
    capture_id: i64,
    offset: u32,
    limit: u32,
    sort_by: Option<PacketSort>,
    sort_dir: Option<SortDir>,
) -> AppResult<PacketPage> {
    state
        .capture
        .packets(
            capture_id,
            offset,
            limit,
            sort_by.unwrap_or_default(),
            sort_dir.unwrap_or_default(),
        )
        .await
}

#[tauri::command(async)]
pub fn capture_annotate(
    state: State<'_, AppState>,
    capture_id: i64,
    frame_number: u32,
    marked: bool,
    comment: Option<String>,
) -> AppResult<()> {
    state
        .capture
        .annotate(capture_id, frame_number, marked, comment.as_deref())
}

/// Writes packets to a file the user picks; `null` when cancelled.
#[tauri::command]
pub async fn capture_export(
    app: AppHandle,
    state: State<'_, AppState>,
    capture_id: i64,
    format: CaptureExportFormat,
    scope: ExportScope,
    frame_numbers: Vec<u32>,
) -> AppResult<Option<String>> {
    let name = match format {
        CaptureExportFormat::Pcapng => "pakete.pcapng",
        CaptureExportFormat::Csv => "pakete.csv",
        CaptureExportFormat::Json => "pakete.json",
    };
    let Some(target) = save_path(&app, name).await? else {
        return Ok(None);
    };
    state
        .capture
        .export(capture_id, format, scope, &frame_numbers, &target)
        .await?;
    Ok(Some(target.display().to_string()))
}

#[tauri::command]
pub async fn capture_packet_detail(
    state: State<'_, AppState>,
    capture_id: i64,
    frame_number: u32,
) -> AppResult<PacketDetail> {
    state.capture.packet_detail(capture_id, frame_number).await
}

#[tauri::command]
pub async fn capture_validate_filter(
    state: State<'_, AppState>,
    expression: String,
) -> AppResult<FilterValidation> {
    state.capture.validate_filter(&expression).await
}

#[tauri::command]
pub async fn capture_filter_fields(
    state: State<'_, AppState>,
    prefix: String,
    limit: u32,
) -> AppResult<Vec<FilterFieldSuggestion>> {
    state.capture.filter_fields(&prefix, limit).await
}

#[tauri::command]
pub async fn capture_apply_filter(
    state: State<'_, AppState>,
    capture_id: i64,
    expression: String,
) -> AppResult<FilterResult> {
    state.capture.apply_filter(capture_id, &expression).await
}

#[tauri::command]
pub async fn capture_tcp_streams(
    state: State<'_, AppState>,
    capture_id: i64,
) -> AppResult<Vec<TcpConversationStats>> {
    state.capture.tcp_streams(capture_id).await
}

#[tauri::command]
pub async fn capture_follow_tcp_stream(
    state: State<'_, AppState>,
    capture_id: i64,
    stream_id: u32,
) -> AppResult<TcpStreamContent> {
    state.capture.follow_tcp(capture_id, stream_id).await
}

#[tauri::command]
pub async fn capture_tcp_graph(
    state: State<'_, AppState>,
    capture_id: i64,
    stream_id: u32,
) -> AppResult<TcpStreamGraphData> {
    state.capture.tcp_graph(capture_id, stream_id).await
}

#[tauri::command]
pub async fn capture_protocol_hierarchy(
    state: State<'_, AppState>,
    capture_id: i64,
    display_filter: String,
) -> AppResult<Vec<HierarchyNode>> {
    state
        .capture
        .protocol_hierarchy(capture_id, &display_filter)
        .await
}

#[tauri::command]
pub async fn capture_endpoints(
    state: State<'_, AppState>,
    capture_id: i64,
    layer: StatsLayer,
    display_filter: String,
) -> AppResult<Vec<EndpointRow>> {
    state
        .capture
        .endpoints(capture_id, layer, &display_filter)
        .await
}

#[tauri::command]
pub async fn capture_conversations(
    state: State<'_, AppState>,
    capture_id: i64,
    layer: StatsLayer,
    display_filter: String,
) -> AppResult<Vec<ConversationRow>> {
    state
        .capture
        .conversations(capture_id, layer, &display_filter)
        .await
}

#[tauri::command]
pub async fn capture_io_graph(
    state: State<'_, AppState>,
    capture_id: i64,
    interval_secs: f64,
    display_filter: String,
) -> AppResult<Vec<IoPoint>> {
    state
        .capture
        .io_graph(capture_id, interval_secs, &display_filter)
        .await
}

#[tauri::command]
pub async fn capture_packet_lengths(
    state: State<'_, AppState>,
    capture_id: i64,
    display_filter: String,
) -> AppResult<Vec<LengthBucket>> {
    state
        .capture
        .packet_lengths(capture_id, &display_filter)
        .await
}

#[tauri::command]
pub async fn capture_expert_info(
    state: State<'_, AppState>,
    capture_id: i64,
    display_filter: String,
) -> AppResult<Vec<ExpertEntry>> {
    state.capture.expert_info(capture_id, &display_filter).await
}

#[tauri::command]
pub async fn capture_traffic_summary(
    state: State<'_, AppState>,
    capture_id: i64,
) -> AppResult<TrafficSummary> {
    state.capture.traffic(capture_id).await
}
