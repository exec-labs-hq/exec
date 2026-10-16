use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};
use tauri::State;

use super::super::{admission, call};
use crate::studio::{authority, host::errors, state::StudioState};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_resolve_conflict(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    choice: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    if !matches!(choice.as_str(), "keep_mine" | "load_disk") {
        return Err(errors::invalid());
    }
    let (project, _) = authority::project(&state, &project_id, None, deadline).await?;
    call(
        &state,
        &project,
        "files.resolve",
        json!({"projectId":project_id,"choice":choice}),
        deadline,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_edit(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    edit: Value,
    state_vector: Option<String>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    validate(&edit)?;
    if let Some(vector) = &state_vector {
        crate::studio::validation::validate_update(vector)?;
    }
    let (project, _) = authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    let mut args = json!({"projectId":project_id,"clientId":client_id,"edit":edit});
    if let Some(vector) = state_vector {
        args["stateVector"] = Value::String(vector);
    }
    let value = call(&state, &project, "project.edit", args, deadline).await?;
    crate::studio::response_validation::project_edit(&value)?;
    Ok(value)
}

fn validate(edit: &Value) -> Result<(), ServiceError> {
    let object = edit.as_object().ok_or_else(errors::invalid)?;
    let kind = object
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(errors::invalid)?;
    let fields: &[&str] = match kind {
        "title" => &["kind", "title"],
        "page_create" => &["kind", "name"],
        "page_rename" => &["kind", "id", "name"],
        "page_delete" => &["kind", "id"],
        "page_order" => &["kind", "ids"],
        "image_settings" => &["kind", "model", "params"],
        _ => return Err(errors::invalid()),
    };
    exact(object, fields)?;
    for key in ["title", "name", "model"] {
        if let Some(value) = object.get(key) {
            text(value, 256)?;
        }
    }
    if let Some(value) = object.get("id") {
        text(value, 128)?;
    }
    if kind == "page_order" {
        let ids = object["ids"].as_array().ok_or_else(errors::invalid)?;
        if ids.is_empty() || ids.len() > 1_000 {
            return Err(errors::invalid());
        }
        for id in ids {
            text(id, 128)?;
        }
    }
    if kind == "image_settings" {
        let params = object["params"].as_object().ok_or_else(errors::invalid)?;
        if params.keys().any(|key| {
            !matches!(
                key.as_str(),
                "resolution" | "aspect_ratio" | "quality" | "seed"
            )
        }) {
            return Err(errors::invalid());
        }
        for (key, value) in params {
            if key == "seed" {
                if value
                    .as_f64()
                    .is_none_or(|value| !value.is_finite() || value.fract() != 0.0)
                {
                    return Err(errors::invalid());
                }
            } else {
                text(value, 256)?;
            }
        }
    }
    Ok(())
}

fn exact(object: &Map<String, Value>, fields: &[&str]) -> Result<(), ServiceError> {
    if object.len() != fields.len() || fields.iter().any(|field| !object.contains_key(*field)) {
        Err(errors::invalid())
    } else {
        Ok(())
    }
}

fn text(value: &Value, limit: usize) -> Result<(), ServiceError> {
    if value
        .as_str()
        .is_none_or(|value| value.is_empty() || value.chars().count() > limit)
    {
        Err(errors::invalid())
    } else {
        Ok(())
    }
}
