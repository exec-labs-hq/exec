//! Native clicks carry an opaque id. Only the authenticated daemon resolves it.
#[path = "notification_activation_queue.rs"]
mod queue;
#[cfg(test)]
#[path = "notification_activation_tests.rs"]
mod tests;

use crate::auth::AuthService;
use crate::ui_webview::CallerWebview;
use queue::Pending;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;

pub(crate) const EVENT: &str = "exec://notification-activation";
pub(crate) struct NotificationActivation {
    pending: Pending,
}

pub(crate) fn parse(text: &str) -> Option<String> {
    let id = text.strip_prefix("exec://notification/open?id=")?;
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
    {
        return None;
    }
    Some(id.to_string())
}

pub(crate) fn install(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let activation = Arc::new(NotificationActivation {
        pending: Pending::default(),
    });
    if !app.manage(activation.clone()) {
        return Err("notification activation was already initialized".into());
    }
    let callback_app = app.clone();
    let callback_activation = activation.clone();
    app.deep_link().on_open_url(move |event| {
        // The native callback never takes an auth/DB lock or waits for a resolver.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            for url in event.urls().into_iter().take(8) {
                receive(&callback_app, &callback_activation, url.as_str());
            }
        }));
    });
    if let Some(urls) = app.deep_link().get_current()? {
        for url in urls.into_iter().take(8) {
            receive(app, &activation, url.as_str());
        }
    }
    Ok(())
}
fn receive(app: &AppHandle, activation: &NotificationActivation, text: &str) {
    let Some(id) = parse(text) else {
        return;
    };
    if !activation.pending.push(id.clone()) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = app.emit(EVENT, serde_json::json!({"id":id}));
    });
}

#[tauri::command]
pub(crate) fn take_notification_activation(
    webview: CallerWebview,
    auth: tauri::State<'_, Arc<AuthService>>,
    activation: tauri::State<'_, Arc<NotificationActivation>>,
) -> Result<Option<String>, String> {
    if !crate::ui_webview::is_primary(&webview) {
        return Err("not_allowed".into());
    }
    activation
        .pending
        .take(webview.label(), auth.verified_principal_parts().is_some())
}
