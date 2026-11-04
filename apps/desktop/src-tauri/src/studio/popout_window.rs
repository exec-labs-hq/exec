//! Isolated-QA placement for canvas popout windows.

use tauri::AppHandle;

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
