//! Lightweight native drop hints follow the real window during AppKit's tracking loop.

use tauri::AppHandle;

#[cfg(target_os = "macos")]
use tauri::Manager;

#[cfg(target_os = "macos")]
#[link(name = "exec_voice_drop_targets", kind = "static")]
unsafe extern "C" {
    fn exec_voice_drop_targets_show(widget: *mut std::ffi::c_void, width: f64, height: f64) -> i32;
    fn exec_voice_drop_targets_hide() -> i32;
}

pub(super) fn show(app: &AppHandle, revision: u64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let target = app.clone();
        super::window::on_main(app, move || {
            let store = target.state::<super::CompanionStore>();
            let feedback = store.drag_feedback();
            if feedback.revision != revision || !feedback.dragging {
                return Ok(());
            }
            let window = target
                .get_webview_window(super::COMPANION_LABEL)
                .ok_or("Voice controls aren't available.")?;
            let pointer = window.ns_window().map_err(|error| error.to_string())?;
            // SAFETY: a live NSWindow, on AppKit's main thread. Objective-C contains exceptions.
            let status = unsafe {
                exec_voice_drop_targets_show(
                    pointer,
                    f64::from(super::window::LAUNCHER.0 + 8),
                    f64::from(super::window::LAUNCHER.1 + 8),
                )
            };
            if status != 0 {
                return Err(format!("Couldn't show voice corner targets ({status})."));
            }
            Ok(())
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, revision);
        Ok(())
    }
}

pub(super) fn hide(app: &AppHandle, revision: u64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let target = app.clone();
        super::window::on_main(app, move || {
            let store = target.state::<super::CompanionStore>();
            let feedback = store.drag_feedback();
            // A delayed cleanup must never hide a newer drag's targets.
            if feedback.revision != revision || feedback.dragging {
                return Ok(());
            }
            // SAFETY: main thread only; Objective-C owns the reusable panel and contains exceptions.
            let status = unsafe { exec_voice_drop_targets_hide() };
            if status != 0 {
                return Err(format!("Couldn't hide voice corner targets ({status})."));
            }
            Ok(())
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, revision);
        Ok(())
    }
}

#[cfg(all(test, target_os = "macos"))]
#[path = "drop_targets_tests.rs"]
mod tests;
