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
        "media_settings" => &["kind", "mediaKind", "model", "params"],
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
    if kind == "media_settings" {
        validate_media_settings(object)?;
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

fn validate_media_settings(object: &Map<String, Value>) -> Result<(), ServiceError> {
    if !matches!(
        object["mediaKind"].as_str(),
        Some("image" | "music" | "voice" | "sfx" | "transcribe")
    ) {
        return Err(errors::invalid());
    }
    let params = object["params"].as_object().ok_or_else(errors::invalid)?;
    if params.len() > 32 {
        return Err(errors::invalid());
    }
    for (key, value) in params {
        if key.is_empty()
            || key.len() > 64
            || !key
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(errors::invalid());
        }
        match value {
            Value::Bool(_) => {}
            Value::Number(num) if num.as_f64().is_some_and(f64::is_finite) => {}
            Value::String(_) => text(value, 500)?,
            _ => return Err(errors::invalid()),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_settings_accepts_music_voice_sfx_image_and_transcribe_defaults() {
        for edit in [
            json!({"kind":"media_settings","mediaKind":"music","model":"openrouter:google/lyria-3-pro-preview","params":{"length_s":45,"instrumental":true}}),
            json!({"kind":"media_settings","mediaKind":"voice","model":"openrouter:google/gemini-3.8-flash-tts","params":{"voice":"Kore","speed":1.15,"instructions":"Warm studio tone"}}),
            json!({"kind":"media_settings","mediaKind":"sfx","model":"openrouter:elevenlabs/sfx-v2","params":{"length_s":8}}),
            json!({"kind":"media_settings","mediaKind":"image","model":"openrouter:black-forest-labs/flux.2-pro","params":{"aspect_ratio":"16:9"}}),
            json!({"kind":"media_settings","mediaKind":"transcribe","model":"openrouter:openai/whisper-large-v3","params":{}}),
        ] {
            validate(&edit).expect("valid media_settings");
        }
        for bad in [
            json!({"kind":"media_settings","mediaKind":"video","model":"m","params":{}}),
            json!({"kind":"media_settings","mediaKind":"music","model":"","params":{}}),
            json!({"kind":"media_settings","mediaKind":"music","model":"m","params":{"BadKey":1}}),
            json!({"kind":"media_settings","mediaKind":"music","model":"m","params":{"ok":""}}),
            json!({"kind":"media_settings","mediaKind":"music","model":"m","params":{"ok":null}}),
            json!({"kind":"media_settings","mediaKind":"music","model":"m","params":{},"extra":1}),
        ] {
            assert!(validate(&bad).is_err(), "{bad}");
        }
    }
}
