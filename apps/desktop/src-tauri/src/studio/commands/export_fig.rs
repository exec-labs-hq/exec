//! Save the selected layers as a Figma `.fig` file; the shared export owner does the rest.
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use base64::Engine;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::export_job::{self, Export};
use crate::studio::{
    clipboard::validate_node_ids,
    fig_file::{self, MAX_FIG_BYTES},
    file_dialogs::SAVE_FIG,
    file_operations::Kind,
    host::errors,
    state::StudioState,
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_export_fig(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    node_ids: Vec<String>,
) -> Result<Value, ServiceError> {
    validate_node_ids(&node_ids)?;
    let Value::Object(args) = json!({"nodeIds":node_ids}) else {
        return Err(errors::invalid());
    };
    export_job::start(
        &webview,
        &state,
        project_id,
        args,
        Export {
            kind: Kind::ExportFig,
            label: "export_fig",
            save: &SAVE_FIG,
            op: "export.fig",
            decode,
        },
    )
    .await
}

fn decode(value: &Value) -> Result<Vec<u8>, ServiceError> {
    if value.as_object().is_none_or(|map| map.len() != 2) {
        return Err(errors::unavailable());
    }
    let fig = value
        .get("fig")
        .and_then(Value::as_str)
        .ok_or_else(errors::unavailable)?;
    if fig.len() > MAX_FIG_BYTES.div_ceil(3) * 4 {
        return Err(errors::too_large());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(fig)
        .map_err(|_| errors::invalid())?;
    if bytes.len() > MAX_FIG_BYTES
        || value.get("bytes").and_then(Value::as_u64) != Some(bytes.len() as u64)
    {
        return Err(errors::invalid());
    }
    fig_file::check_archive(&bytes)?;
    Ok(bytes)
}
