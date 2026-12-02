//! Browser actions for DevTools and in-page evaluation.

use tauri::AppHandle;

#[cfg(any(debug_assertions, feature = "isolated-release-qa"))]
use super::inspector::keep_detached;
use super::tab_webview;

/// Evaluates a JavaScript snippet inside a child webview.
#[tauri::command]
pub fn browser_eval(app: AppHandle, label: String, script: String) -> Result<String, String> {
    let webview = tab_webview(&app, &label)?;
    webview.eval(&script).map_err(|e| e.to_string())?;
    Ok("ok".to_owned())
}

/// Toggle the WebKit inspector for this tab in its own window.
///
/// The inspector is pinned detached (see `inspector.rs`), so it can never dock
/// into the Exec window or resize the tab.
#[tauri::command]
pub fn browser_open_devtools(app: AppHandle, label: String) -> Result<(), String> {
    #[cfg(any(debug_assertions, feature = "isolated-release-qa"))]
    {
        let webview = tab_webview(&app, &label)?;
        if webview.is_devtools_open() {
            webview.close_devtools();
        } else {
            keep_detached(&webview);
            webview.open_devtools();
        }
        Ok(())
    }
    #[cfg(not(any(debug_assertions, feature = "isolated-release-qa")))]
    {
        let _ = (&app, &label);
        Err("Developer tools are unavailable in this build.".to_owned())
    }
}
