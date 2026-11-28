use crate::error::AppResult;
use crate::models::scanner::{
    NseCatalog, ProfileDraft, ProfileImport, ScanDetail, ScanDiff, ScanProfile, ScanRequest,
    ScanSummary,
};
use crate::AppState;
use tauri::{AppHandle, State};

/// Checks the request, finds Nmap and starts the scan; returns at once with the running scan.
#[tauri::command]
pub async fn scanner_start(
    state: State<'_, AppState>,
    request: ScanRequest,
) -> AppResult<ScanSummary> {
    state.scanner.start(request).await
}

#[tauri::command]
pub fn scanner_stop(state: State<'_, AppState>, scan_id: i64) -> AppResult<()> {
    state.scanner.stop(scan_id)
}

#[tauri::command(async)]
pub fn scanner_list(
    state: State<'_, AppState>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<Vec<ScanSummary>> {
    state
        .scanner
        .list(limit.unwrap_or(100), offset.unwrap_or(0))
}

#[tauri::command(async)]
pub fn scanner_detail(state: State<'_, AppState>, scan_id: i64) -> AppResult<ScanDetail> {
    state.scanner.detail(scan_id)
}

#[tauri::command(async)]
pub fn scanner_raw_xml(state: State<'_, AppState>, scan_id: i64) -> AppResult<String> {
    state.scanner.raw_xml(scan_id)
}

#[tauri::command]
pub async fn scanner_delete(state: State<'_, AppState>, scan_id: i64) -> AppResult<()> {
    state.scanner.delete(scan_id).await
}

#[tauri::command(async)]
pub fn scanner_profiles_list(state: State<'_, AppState>) -> AppResult<Vec<ScanProfile>> {
    state.scanner.profiles()
}

#[tauri::command(async)]
pub fn scanner_profile_save(
    state: State<'_, AppState>,
    profile: ProfileDraft,
) -> AppResult<ScanProfile> {
    state.scanner.save_profile(&profile)
}

#[tauri::command(async)]
pub fn scanner_profile_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.scanner.delete_profile(&id)
}

/// Writes the chosen profiles as JSON to a file the user picks; `null` when cancelled.
#[tauri::command]
pub async fn scanner_profile_export(
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<String>,
) -> AppResult<Option<String>> {
    let json = state.scanner.export_profiles(&ids)?;
    crate::commands::files::save_with_dialog(&app, "scan-profiles.json", json).await
}

/// Reads profiles from a file the user picks (our JSON or Zenmap's `scan_profile.usp`).
#[tauri::command]
pub async fn scanner_profile_import(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<ProfileImport>> {
    let Some(text) = crate::commands::files::open_text_with_dialog(
        &app,
        "Profile importieren",
        &[("Profile", &["json", "usp"])],
        crate::services::nmap_profiles::MAX_IMPORT_BYTES as u64,
    )
    .await?
    else {
        return Ok(None);
    };
    state.scanner.import_profiles(&text).map(Some)
}

#[tauri::command]
pub async fn scanner_nse_list(state: State<'_, AppState>) -> AppResult<NseCatalog> {
    Ok(state.scanner.nse_catalog().await?.as_ref().clone())
}

#[tauri::command]
pub async fn scanner_nse_source(state: State<'_, AppState>, name: String) -> AppResult<String> {
    state.scanner.nse_source(&name).await
}

#[tauri::command(async)]
pub fn scanner_compare(
    state: State<'_, AppState>,
    scan_a_id: i64,
    scan_b_id: i64,
) -> AppResult<ScanDiff> {
    state.scanner.compare(scan_a_id, scan_b_id)
}
