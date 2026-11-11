//! The caller's UI view remains addressable when its window hosts native child pages.
pub(crate) use tauri::Webview as CallerWebview;
use tauri::{AppHandle, Manager, Runtime, Webview};

/// Native child pages must never inherit their host UI's command authority.
pub(crate) fn is_primary<R: Runtime>(view: &Webview<R>) -> bool {
    view.label() == view.window().label()
}

/// The Console's own UI view, for commands that act on the Console's behalf only.
pub(crate) fn is_console<R: Runtime>(view: &Webview<R>) -> bool {
    view.label() == "console" && is_primary(view)
}

pub(crate) fn find<R: Runtime>(app: &AppHandle<R>, label: &str) -> Option<Webview<R>> {
    app.get_webview(label).filter(is_primary)
}

#[cfg(test)]
#[path = "ui_webview_tests.rs"]
mod tests;
