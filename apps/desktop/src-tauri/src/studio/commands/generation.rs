//! Console entry points for paid image and audio generation, per-kind model catalogs,
//! per-device defaults, and session-scoped option chips (SL10).
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::{admission, call};
use crate::studio::{
    authority,
    generation::{
        begin_and_spawn, catalog_for_kind_picker_refresh, catalog_for_picker_refresh,
        device_default, BeginInput, Capability, Start,
    },
    host::errors,
    response_validation,
    state::StudioState,
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_generate_image(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    request: Option<Value>,
    retry_of: Option<String>,
) -> Result<Value, ServiceError> {
    let start = Start::from_parts(request, retry_of)?;
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, grant) =
        authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    begin_and_spawn(
        &state,
        BeginInput {
            project,
            grant,
            capability: Capability::Person { client_id },
            start,
            recheck: None,
            deadline,
        },
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_generate_audio(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    request: Option<Value>,
    retry_of: Option<String>,
) -> Result<Value, ServiceError> {
    if let Some(req) = &request {
        let kind = req.get("kind").and_then(Value::as_str);
        if !matches!(kind, Some("music" | "voice" | "sfx")) {
            return Err(errors::invalid());
        }
    }
    studio_generate_image(webview, state, project_id, client_id, request, retry_of).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_media_transcribe(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    mut request: Value,
) -> Result<Value, ServiceError> {
    let Some(obj) = request.as_object_mut() else {
        return Err(errors::invalid());
    };
    obj.insert("kind".into(), json!("transcribe"));
    studio_generate_image(webview, state, project_id, client_id, Some(request), None).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_image_models(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    refresh: Option<bool>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let epoch = state.auth.transition_epoch();
    catalog_for_picker_refresh(&state, epoch, deadline, refresh.unwrap_or(false)).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_media_models(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    kind: Option<String>,
    refresh: Option<bool>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let epoch = state.auth.transition_epoch();
    let kind = kind.as_deref().unwrap_or("image");
    catalog_for_kind_picker_refresh(&state, kind, epoch, deadline, refresh.unwrap_or(false)).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_image_default(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
) -> Result<Value, ServiceError> {
    studio_media_default(webview, state, Some("image".into())).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_media_default(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    kind: Option<String>,
) -> Result<Value, ServiceError> {
    let (_deadline, _admission) = admission(&webview, &state).await?;
    let kind = kind.as_deref().unwrap_or("image");
    let model =
        device_default::directory(&state).and_then(|dir| device_default::read_kind(&dir, kind));
    Ok(json!({ "model": model }))
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_image_default_set(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    model: Option<String>,
) -> Result<Value, ServiceError> {
    studio_media_default_set(webview, state, Some("image".into()), model).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_media_default_set(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    kind: Option<String>,
    model: Option<String>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let epoch = state.auth.transition_epoch();
    let kind = kind.as_deref().unwrap_or("image");
    let model = device_default::set_kind(&state, kind, model, epoch, deadline).await?;
    Ok(json!({ "model": model }))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_generation_chips(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    kind: String,
    model: Option<String>,
    params: Option<Value>,
    set_by_person: Option<Vec<String>>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, _grant) =
        authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    let mut args = json!({
        "projectId": project.id,
        "clientId": client_id,
        "kind": kind,
        "model": model,
    });
    if let Some(p) = params {
        args["params"] = p;
    }
    if let Some(keys) = set_by_person {
        args["setByPerson"] = json!(keys);
    }
    let reply = call(&state, &project, "generation.chips", args, deadline).await?;
    response_validation::empty_result(&reply)?;
    Ok(json!({}))
}
