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
        if browser::receive_callback(&app, &url).is_err() {
            // Callback parameters carry nonces. Never log URLs or provider errors.
            eprintln!("[auth] Browser sign-in needs another attempt");
        }
    });
    Ok(())
}
