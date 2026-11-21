//! Isolated-QA placement for canvas popout windows.

use serde_json::Value;
use tauri::AppHandle;

/// The window title of a generic detached workspace tab (`view: "tab"`), if the payload is one.
///
/// The payload only names the stash the window reads its tab from, so it stays tiny.
pub(super) fn tab_popout_title(payload: &str) -> Result<Option<String>, String> {
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(payload) else {
        return Ok(None);
    };
    if obj.get("view").and_then(Value::as_str) != Some("tab") {
        return Ok(None);
    }
    let title = obj
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.len() <= 120)
        .unwrap_or_default();
    Ok(Some(if title.is_empty() {
        "Exec".to_owned()
    } else {
        title.to_owned()
    }))
}

/// Native placement blocks on the main thread, so it never runs on the async runtime.
pub(super) async fn place_isolated(app: &AppHandle, label: &str) -> Result<(), String> {
    let (app, label) = (app.clone(), label.to_owned());
    tauri::async_runtime::spawn_blocking(move || crate::qa::show_isolated(&app, &label))
        .await
        .map_err(|e| e.to_string())?
}

pub(super) async fn show_existing(
    app: &AppHandle,
    label: &str,
    existing: &tauri::Window,
) -> Result<(), String> {
    if crate::qa::isolated() {
        return place_isolated(app, label).await;
    }
    let _ = existing.show();
    let _ = existing.set_focus();
    Ok(())
}
