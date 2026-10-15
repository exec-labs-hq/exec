use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tauri::{State, WebviewWindow};

use super::admission;
use crate::studio::state::StudioState;

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_fonts_list(
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&window, &state).await?;
    let epoch = state.auth.transition_epoch();
    let result = state.fonts.list(deadline, state.io.clone()).await?;
    state.require_epoch(epoch)?;
    Ok(result)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_font_bytes(
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
    font_id: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&window, &state).await?;
    super::id(&font_id)?;
    let epoch = state.auth.transition_epoch();
    let result = state
        .fonts
        .bytes(&font_id, deadline, state.io.clone())
        .await?;
    state.require_epoch(epoch)?;
    Ok(result)
}
