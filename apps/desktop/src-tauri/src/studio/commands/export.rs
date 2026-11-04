use std::collections::HashSet;
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::{admission, call};
use crate::studio::{authority, host::errors, state::StudioState};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_export_code(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    node_id: Option<String>,
    node_ids: Option<Vec<String>>,
    format: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, _) = authority::project_readable(&state, &project_id, None, deadline).await?;
    if !matches!(format.as_str(), "jsx" | "tailwind") || node_id.is_some() == node_ids.is_some() {
        return Err(errors::invalid());
    }
    let mut args = json!({"projectId":project_id,"format":format});
    if let Some(id) = node_id {
        super::id(&id)?;
        args["nodeId"] = Value::String(id);
    }
    if let Some(ids) = node_ids {
        if ids.is_empty()
            || ids.len() > 1_000
            || ids.iter().any(|id| super::id(id).is_err())
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        {
            return Err(errors::invalid());
        }
        args["nodeIds"] = json!(ids);
    }
    let value = call(&state, &project, "export.code", args, deadline).await?;
    let code = value
        .get("code")
        .and_then(Value::as_str)
        .ok_or_else(errors::unavailable)?;
    if code.len() > 8 * 1024 * 1024 {
        return Err(errors::too_large());
    }
    Ok(json!({"code":code}))
}
