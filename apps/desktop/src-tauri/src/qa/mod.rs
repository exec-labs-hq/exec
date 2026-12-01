//! Same-login QA. Debug macOS or explicit non-distributed optimized QA builds only.

#[cfg(all(
    target_os = "macos",
    any(debug_assertions, feature = "isolated-release-qa")
))]
mod native;
#[cfg(all(
    target_os = "macos",
    any(debug_assertions, feature = "isolated-release-qa")
))]
mod server;

mod window_policy;
pub(crate) use window_policy::new_window_plan;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use tauri::{AppHandle, Manager};

const QA_IDENTIFIER: &str = "com.exec.app.qa";
const DEV_IDENTIFIER: &str = "com.exec.app";
static WINDOWS_READY: AtomicBool = AtomicBool::new(false);
static DISPLAY_ID: AtomicU32 = AtomicU32::new(0);

pub(crate) fn enabled() -> bool {
    cfg!(all(
        target_os = "macos",
        any(debug_assertions, feature = "isolated-release-qa")
    )) && std::env::var("EXEC_ISOLATED_QA").as_deref() == Ok("1")
}

pub(crate) fn dev_attach_enabled() -> bool {
    cfg!(all(
        target_os = "macos",
        any(debug_assertions, feature = "isolated-release-qa")
    )) && std::env::var("EXEC_DEV_QA_ATTACH").as_deref() == Ok("1")
}

pub(crate) fn isolated() -> bool {
    enabled() || dev_attach_enabled()
}

pub(crate) fn prepare_application() -> Result<(), String> {
    #[cfg(all(
        target_os = "macos",
        any(debug_assertions, feature = "isolated-release-qa")
    ))]
    if isolated() {
        native::disable_activation()?;
    }
    Ok(())
}

pub(crate) fn windows_ready() -> bool {
    !isolated() || WINDOWS_READY.load(Ordering::Acquire)
}

fn validate_mode(qa: bool, attach: bool, identifier: &str, supported: bool) -> Result<(), String> {
    if qa && attach {
        return Err("Choose one isolated desktop mode".into());
    }
    if (qa || attach) && !supported {
        return Err("Isolated desktop requires a macOS QA-enabled build".into());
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
        cfg!(all(
            target_os = "macos",
            any(debug_assertions, feature = "isolated-release-qa")
        )),
    )
}

pub(crate) fn home_root(app: &AppHandle) -> tauri::Result<PathBuf> {
    if enabled() {
        Ok(app.path().app_data_dir()?.join("home"))
    } else {
        app.path().home_dir()
    }
}

#[cfg(all(
    target_os = "macos",
    any(debug_assertions, feature = "isolated-release-qa")
))]
pub(crate) fn start(app: &AppHandle) -> Result<(), String> {
    // Tauri's show() makes a key window on macOS even without set_focus().
    // Auth refreshes may show either window after isolated startup finishes.
    let oss_mode = crate::oss::is_oss_mode();
    let labels: &[&str] = if oss_mode {
        &["console"]
    } else {
        &["console", "auth"]
    };
    for &label in labels {
        if label == crate::auth::window::LABEL {
            crate::auth::window::ensure_on_main_thread(app)?;
        }
        let window = app.get_window(label).ok_or("QA window missing")?;
        window
            .set_focusable(false)
            .map_err(|error| error.to_string())?;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let result = (|| {
            let display = crate::computer::lifecycle::acquire_display(&handle)
                .ok_or("QA virtual display did not become ready")?;
            native::place(&handle, "console", display.display_id, false)?;
            if !oss_mode {
                native::place(&handle, "auth", display.display_id, false)?;
            }
            DISPLAY_ID.store(display.display_id, Ordering::Release);
            WINDOWS_READY.store(true, Ordering::Release);
            let target = if oss_mode
                || (dev_attach_enabled()
                    && handle
                        .try_state::<std::sync::Arc<crate::auth::AuthService>>()
                        .and_then(|service| service.current_user_id())
                        .is_some())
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
            if let Some(window) = handle.get_window(other) {
                let _ = window.hide();
            }
            server::start(handle.clone(), display)
        })();
        if result.is_err() {
            tracing::warn!(target: "qa", "qa startup failed");
            handle.exit(1);
        }
    });
    Ok(())
}

/// Show an app-owned window on the owned virtual display without activating
/// Exec, then require it visible and contained there. Blocks on the main
/// thread: call from `spawn_blocking`, never from an OS callback.
#[cfg(all(
    target_os = "macos",
    any(debug_assertions, feature = "isolated-release-qa")
))]
pub(crate) fn show_isolated(app: &AppHandle, label: &str) -> Result<(), String> {
    let display_id = DISPLAY_ID.load(Ordering::Acquire);
    if display_id == 0 || !windows_ready() {
        return Err("QA virtual display is not ready".into());
    }
    native::place(app, label, display_id, true)?;
    let info = native::info(app, label)?;
    if info.visible && info.contained && info.display_id == display_id {
        Ok(())
    } else {
        Err("Isolated window left the virtual display".into())
    }
}

#[cfg(not(all(
    target_os = "macos",
    any(debug_assertions, feature = "isolated-release-qa")
)))]
pub(crate) fn show_isolated(_app: &AppHandle, _label: &str) -> Result<(), String> {
    Err("QA mode requires a macOS QA-enabled build".into())
}

#[cfg(not(all(
    target_os = "macos",
    any(debug_assertions, feature = "isolated-release-qa")
)))]
pub(crate) fn start(_app: &AppHandle) -> Result<(), String> {
    Err("QA mode requires a macOS QA-enabled build".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_attachment_requires_opted_in_regular_app() {
        assert!(validate_mode(false, true, DEV_IDENTIFIER, true).is_ok());
        assert!(validate_mode(false, true, QA_IDENTIFIER, true).is_err());
        assert!(validate_mode(false, true, DEV_IDENTIFIER, false).is_err());
        assert!(validate_mode(true, true, DEV_IDENTIFIER, true).is_err());
        assert!(validate_mode(false, false, DEV_IDENTIFIER, true).is_ok());
    }
}

#[cfg(test)]
mod release_policy_tests {
    use super::*;
    #[test]
    fn compiled_availability_preserves_default_release_and_explicit_qa() {
        let supported = cfg!(all(
            target_os = "macos",
            any(debug_assertions, feature = "isolated-release-qa")
        ));
        assert_eq!(
            validate_mode(false, true, DEV_IDENTIFIER, supported).is_ok(),
            supported
        );
        assert_eq!(
            validate_mode(true, false, QA_IDENTIFIER, supported).is_ok(),
            supported
        );
        assert!(validate_mode(true, true, DEV_IDENTIFIER, supported).is_err());
        assert!(validate_mode(false, true, QA_IDENTIFIER, supported).is_err());
        assert!(validate_mode(true, false, DEV_IDENTIFIER, supported).is_err());
        assert!(validate_mode(false, false, DEV_IDENTIFIER, supported).is_ok());
    }
}
