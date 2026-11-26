//! Bounded callback admission keeps filesystem-contended auth off OS callbacks.
use super::*;

pub fn enqueue_browser_callback(app: &AppHandle, url: tauri::Url) -> Result<(), String> {
    static ADMISSION: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    let permit = ADMISSION
        .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(8)))
        .clone()
        .try_acquire_owned()
        .map_err(|_| "auth_busy".to_string())?;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        if dispatch_browser_callback(
            &url,
            |url| browser::receive_callback(&app, url),
            || browser::foreground_active_window(&app),
        )
        .is_err()
        {
            // Callback parameters carry nonces. Never log URLs or provider errors.
            tracing::warn!(target: "auth", "Browser sign-in needs another attempt");
        }
    });
    Ok(())
}

fn dispatch_browser_callback(
    url: &tauri::Url,
    callback: impl FnOnce(&tauri::Url) -> Result<(), String>,
    foreground: impl FnOnce(),
) -> Result<(), String> {
    let is_continue = url.scheme() == "exec"
        && url.host_str() == Some("auth")
        && url.path() == "/continue"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    if is_continue {
        foreground();
        Ok(())
    } else {
        callback(url)
    }
}

#[cfg(test)]
#[path = "callback_dispatch_tests.rs"]
mod tests;
