use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::super::admission;
use crate::studio::{authority, files, host::errors, state::StudioState};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_reveal(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    slug: String,
) -> Result<Value, ServiceError> {
    effect(&webview, &state, thread_id, slug, false).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_copy_path(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    slug: String,
) -> Result<Value, ServiceError> {
    effect(&webview, &state, thread_id, slug, true).await
}

async fn effect(
    webview: &CallerWebview,
    state: &Arc<StudioState>,
    thread_id: String,
    slug: String,
    copy: bool,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(webview, state).await?;
    let grant = authority::authorize(state, &thread_id, deadline).await?;
    let checked = grant.clone();
    let checked_slug = slug.clone();
    let directory = state
        .blocking(deadline, Duration::from_secs(42), move || {
            files::project(&checked, files::Root::Saved, &checked_slug)
        })
        .await?;
    let latest = authority::authorize(state, &thread_id, deadline).await?;
    authority::same_grant(&grant, &latest)?;
    let owner = state.clone();
    state
        .blocking(deadline, Duration::from_secs(42), move || {
            if files::project(&grant, files::Root::Saved, &slug)? != directory {
                return Err(errors::invalid());
            }
            owner.require_epoch(grant.local_epoch)?;
            if copy {
                copy_text(directory.to_str().ok_or_else(errors::invalid)?)?;
            } else {
                tauri_plugin_opener::reveal_item_in_dir(&directory)
                    .map_err(|_| errors::unavailable())?;
            }
            owner.require_epoch(grant.local_epoch)?;
            Ok(())
        })
        .await?;
    Ok(json!({}))
}

#[cfg(target_os = "macos")]
fn copy_text(value: &str) -> Result<(), ServiceError> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    use objc2_foundation::NSString;
    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard.clearContents();
    if unsafe { pasteboard.setString_forType(&NSString::from_str(value), NSPasteboardTypeString) } {
        Ok(())
    } else {
        Err(errors::unavailable())
    }
}

#[cfg(not(target_os = "macos"))]
fn copy_text(_value: &str) -> Result<(), ServiceError> {
    Err(errors::unavailable())
}
