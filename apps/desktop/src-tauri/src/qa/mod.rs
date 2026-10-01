//! Same-login QA mode. Only present in debug macOS builds.

#[cfg(all(target_os = "macos", debug_assertions))]
mod native;
#[cfg(all(target_os = "macos", debug_assertions))]
mod server;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(all(target_os = "macos", debug_assertions))]
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

#[cfg(all(target_os = "macos", debug_assertions))]
use crate::computer::ComputerState;

const QA_IDENTIFIER: &str = "com.exec.app.qa";
const DEV_IDENTIFIER: &str = "com.exec.app";
static WINDOWS_READY: AtomicBool = AtomicBool::new(false);
#[cfg(all(target_os = "macos", debug_assertions))]
const READY_TIMEOUT: Duration = Duration::from_secs(5);

pub(crate) fn enabled() -> bool {
    cfg!(all(target_os = "macos", debug_assertions))
        && std::env::var("EXEC_ISOLATED_QA").as_deref() == Ok("1")
}

pub(crate) fn dev_attach_enabled() -> bool {
    cfg!(all(target_os = "macos", debug_assertions))
        && std::env::var("EXEC_DEV_QA_ATTACH").as_deref() == Ok("1")
}

pub(crate) fn isolated() -> bool {
    enabled() || dev_attach_enabled()
}

pub(crate) fn windows_ready() -> bool {
    !isolated() || WINDOWS_READY.load(Ordering::Acquire)
}

fn validate_mode(qa: bool, attach: bool, identifier: &str, supported: bool) -> Result<(), String> {
    if qa && attach {
        return Err("Choose one isolated desktop mode".into());
    }
    if (qa || attach) && !supported {
        return Err("Isolated desktop requires a macOS debug build".into());
    }
    if qa != (identifier == QA_IDENTIFIER) {
        return Err("QA mode and app identifier must match".into());
    }
    if attach && identifier != DEV_IDENTIFIER {
        return Err("Dev attachment requires the ordinary Exec app".into());
    }
    Ok(())
}

pub(crate) fn validate_profile(app: &AppHandle) -> Result<(), String> {
    validate_mode(
        std::env::var("EXEC_ISOLATED_QA").as_deref() == Ok("1"),
        std::env::var("EXEC_DEV_QA_ATTACH").as_deref() == Ok("1"),
        &app.config().identifier,
        cfg!(all(target_os = "macos", debug_assertions)),
    )
}

pub(crate) fn home_root(app: &AppHandle) -> tauri::Result<PathBuf> {
    if enabled() {
        Ok(app.path().app_data_dir()?.join("home"))
    } else {
        app.path().home_dir()
    }
}

#[cfg(all(target_os = "macos", debug_assertions))]
pub(crate) fn start(app: &AppHandle) -> Result<(), String> {
    let state = app
        .try_state::<ComputerState>()
        .ok_or("QA display manager unavailable")?;
    let geometry = state.acquire_display();
    if !geometry.is_virtual {
        return Err("QA virtual display unavailable; refusing primary display".into());
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let result = (|| {
            let deadline = Instant::now() + READY_TIMEOUT;
            let display = loop {
                let state = handle
                    .try_state::<ComputerState>()
                    .ok_or("QA display manager unavailable")?;
                let current = state.display_geometry();
                if current.is_virtual
                    && current.display_id == geometry.display_id
                    && current.is_ready()
                {
                    break current;
                }
                if Instant::now() >= deadline {
                    return Err("QA virtual display did not become ready".to_owned());
                }
                std::thread::sleep(Duration::from_millis(50));
            };
            native::place(&handle, "console", display.display_id, false)?;
            native::place(&handle, "auth", display.display_id, false)?;
            WINDOWS_READY.store(true, Ordering::Release);
            let target = if dev_attach_enabled()
                && handle
                    .try_state::<std::sync::Arc<crate::auth::AuthService>>()
                    .and_then(|service| service.current_user_id())
                    .is_some()
            {
                "console"
            } else {
                "auth"
            };
            native::place(&handle, target, display.display_id, true)?;
            let visible = native::info(&handle, target)?;
            if !visible.visible || !visible.contained || visible.display_id != display.display_id {
                return Err("Isolated app window left the virtual display".into());
            }
            let other = if target == "console" {
                "auth"
            } else {
                "console"
            };
            if let Some(window) = handle.get_webview_window(other) {
                let _ = window.hide();
            }
            server::start(handle.clone(), display)
        })();
        if let Err(error) = result {
            eprintln!("[qa] startup failed: {error}");
            handle.exit(1);
        }
    });
    Ok(())
}

#[cfg(not(all(target_os = "macos", debug_assertions)))]
pub(crate) fn start(_app: &AppHandle) -> Result<(), String> {
    Err("QA mode requires a macOS debug build".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_attachment_requires_debug_regular_app() {
        assert!(validate_mode(false, true, DEV_IDENTIFIER, true).is_ok());
        assert!(validate_mode(false, true, QA_IDENTIFIER, true).is_err());
        assert!(validate_mode(false, true, DEV_IDENTIFIER, false).is_err());
        assert!(validate_mode(true, true, DEV_IDENTIFIER, true).is_err());
        assert!(validate_mode(false, false, DEV_IDENTIFIER, true).is_ok());
    }
}
