//! Save a layer or canvas page as a PNG through the shared export owner.
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use base64::Engine;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::export_job::{self, Export};
use crate::studio::{
    file_dialogs::SAVE_PNG, file_operations::Kind, host::errors, state::StudioState, validation,
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_export_png(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    node_id: Option<String>,
    page_id: Option<String>,
    scale: f64,
) -> Result<Value, ServiceError> {
    if !scale.is_finite() || scale <= 0.0 || scale > 4.0 {
        return Err(errors::invalid());
    }
    let args = match (node_id, page_id) {
        (Some(id), None) => {
            validation::id(&id)?;
            json!({"nodeId":id,"scale":scale})
        }
        (None, Some(id)) => {
            validation::id(&id)?;
            json!({"pageId":id,"scale":scale})
        }
        _ => return Err(errors::invalid()),
    };
    let Value::Object(args) = args else {
        return Err(errors::invalid());
    };
    export_job::start(
        &webview,
        &state,
        project_id,
        args,
        Export {
            kind: Kind::ExportPng,
            label: "export_png",
            save: &SAVE_PNG,
            op: "export.png",
            decode,
        },
    )
    .await
}

fn decode(value: &Value) -> Result<Vec<u8>, ServiceError> {
    const LIMIT: usize = crate::studio::media_registry::MAX_FILE_BYTES;
    if value.as_object().is_none_or(|map| map.len() != 3) {
        return Err(errors::unavailable());
    }
    let png = value
        .get("png")
        .and_then(Value::as_str)
        .ok_or_else(errors::unavailable)?;
    if png.len() > LIMIT.div_ceil(3) * 4 {
        return Err(errors::too_large());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(png)
        .map_err(|_| errors::invalid())?;
    if bytes.len() > LIMIT {
        return Err(errors::too_large());
    }
    let image = crate::studio::raster::inspect(&bytes)?;
    if image.ext != "png"
        || value.get("width").and_then(Value::as_u64) != Some(image.width)
        || value.get("height").and_then(Value::as_u64) != Some(image.height)
    {
        return Err(errors::invalid());
    }
    Ok(bytes)
}
