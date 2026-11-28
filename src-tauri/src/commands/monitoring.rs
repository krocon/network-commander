use crate::error::AppResult;
use crate::models::zabbix::{
    AcknowledgeRequest, HostMetrics, MetricHistoryQuery, MetricSeries, ProblemFilter, TimeRange,
    ZabbixConnectionStatus, ZabbixDashboardSummary, ZabbixDiscovery, ZabbixHost,
    ZabbixIntegrations, ZabbixProblem, ZabbixServer, ZabbixServerDraft,
};
use crate::services::secrets::Secret;
use crate::AppState;
use tauri::State;

#[tauri::command(async)]
pub fn zabbix_servers_list(state: State<'_, AppState>) -> AppResult<Vec<ZabbixServer>> {
    state.zabbix.servers()
}

/// Saves a server; `secret` (token or password) goes straight to the OS keychain and is never
/// returned. `null` or empty keeps the stored one.
#[tauri::command(async)]
pub fn zabbix_server_save(
    state: State<'_, AppState>,
    server: ZabbixServerDraft,
    secret: Option<String>,
) -> AppResult<ZabbixServer> {
    state.zabbix.save(&server, secret.map(Secret::new))
}

#[tauri::command]
pub async fn zabbix_server_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.zabbix.delete(id).await
}

#[tauri::command]
pub async fn zabbix_server_test(
    state: State<'_, AppState>,
    id: i64,
) -> AppResult<ZabbixConnectionStatus> {
    state.zabbix.test(id).await
}

#[tauri::command]
pub async fn zabbix_hosts(
    state: State<'_, AppState>,
    server_id: i64,
    group_id: Option<String>,
) -> AppResult<Vec<ZabbixHost>> {
    state.zabbix.hosts(server_id, group_id).await
}

#[tauri::command]
pub async fn zabbix_host_metrics(
    state: State<'_, AppState>,
    server_id: i64,
    host_id: String,
) -> AppResult<HostMetrics> {
    state.zabbix.host_metrics(server_id, host_id).await
}

#[tauri::command]
pub async fn zabbix_discovery(
    state: State<'_, AppState>,
    server_id: i64,
) -> AppResult<ZabbixDiscovery> {
    state.zabbix.discovery(server_id).await
}

#[tauri::command]
pub async fn zabbix_dashboard_summary(
    state: State<'_, AppState>,
    server_id: i64,
) -> AppResult<ZabbixDashboardSummary> {
    state.zabbix.dashboard(server_id).await
}

#[tauri::command]
pub async fn zabbix_metric_history(
    state: State<'_, AppState>,
    server_id: i64,
    query: MetricHistoryQuery,
) -> AppResult<Vec<MetricSeries>> {
    state.zabbix.metric_history(server_id, query).await
}

#[tauri::command]
pub async fn zabbix_problems(
    state: State<'_, AppState>,
    server_id: i64,
    filter: Option<ProblemFilter>,
) -> AppResult<Vec<ZabbixProblem>> {
    state
        .zabbix
        .problems(server_id, filter.unwrap_or_default())
        .await
}

#[tauri::command]
pub async fn zabbix_problem_history(
    state: State<'_, AppState>,
    server_id: i64,
    range: TimeRange,
    host_id: Option<String>,
    min_severity: Option<u8>,
) -> AppResult<Vec<ZabbixProblem>> {
    state
        .zabbix
        .problem_history(server_id, range, host_id, min_severity)
        .await
}

#[tauri::command]
pub async fn zabbix_acknowledge(
    state: State<'_, AppState>,
    server_id: i64,
    request: AcknowledgeRequest,
) -> AppResult<Vec<ZabbixProblem>> {
    state.zabbix.acknowledge(server_id, request).await
}

#[tauri::command]
pub async fn zabbix_integrations(
    state: State<'_, AppState>,
    server_id: i64,
) -> AppResult<ZabbixIntegrations> {
    state.zabbix.integrations(server_id).await
}
