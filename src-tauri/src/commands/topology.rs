use crate::error::AppResult;
use crate::models::topology::{
    ManualEdgeDraft, NodeOverride, SavedPosition, TopologyEdge, TopologyGraph, TopologyQuery,
};
use crate::AppState;
use tauri::State;

#[tauri::command]
pub async fn topology_load(
    state: State<'_, AppState>,
    query: TopologyQuery,
) -> AppResult<TopologyGraph> {
    state.topology.load(query).await
}

#[tauri::command(async)]
pub fn topology_save_positions(
    state: State<'_, AppState>,
    positions: Vec<SavedPosition>,
) -> AppResult<()> {
    state.topology.save_positions(positions)
}

#[tauri::command(async)]
pub fn topology_reset_positions(state: State<'_, AppState>) -> AppResult<()> {
    state.topology.reset_positions()
}

#[tauri::command(async)]
pub fn topology_edge_add(
    state: State<'_, AppState>,
    edge: ManualEdgeDraft,
) -> AppResult<TopologyEdge> {
    state.topology.add_edge(edge)
}

#[tauri::command(async)]
pub fn topology_edge_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.topology.delete_edge(id)
}

#[tauri::command(async)]
pub fn topology_node_override(
    state: State<'_, AppState>,
    node_key: String,
    value: NodeOverride,
) -> AppResult<()> {
    state.topology.set_override(node_key, value)
}
