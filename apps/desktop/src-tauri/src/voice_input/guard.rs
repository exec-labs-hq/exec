//! Who may drive the voice host and the voice settings: the Console, and nothing else.
//!
//! Why: the Stage and the click-through overlays are separate windows that show model-written
//! content. They must not be able to answer tool calls, narrate, or rewrite the voice settings.

use tauri::{Runtime, Webview};

use crate::ui_webview::is_console;

/// `Ok` only for the Console's own page, never for another window or a native child page.
pub(crate) fn console_only<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    if is_console(webview) {
        Ok(())
    } else {
        Err("That is not available here.".into())
    }
}
