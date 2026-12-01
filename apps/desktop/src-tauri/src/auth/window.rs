//! Lifetime of the `"auth"` window.
//!
//! With `EXEC_OPT_LAZY_AUTH` on (the default), a returning person's launch builds only the Console.
//! The window is then built hidden, on demand and off the auth transition lock, and destroyed once
//! the Console is visible. With `EXEC_OPT_LAZY_AUTH` off, the window is created at boot and only
//! ever hidden. The cached credential record is an advisory hint: the Console still reconciles with
//! Clerk and asks for this window whenever the session is signed out, revoked or unrecoverable.

use std::sync::Mutex;

use std::sync::Arc;

use tauri::{AppHandle, Manager};

use super::AuthService;
use crate::reliability::ServiceError;

use crate::lifecycle_switch::{self, LAZY_AUTH};

pub(crate) const LABEL: &str = "auth";

/// Serializes building and retiring the window. It is never held while waiting for the auth
/// transition lock, and no main-thread caller may take it, because building waits on that thread.
static LIFETIME: Mutex<()> = Mutex::new(());

pub(crate) fn lazy() -> bool {
    lifecycle_switch::enabled(LAZY_AUTH)
}

/// Boot builds only the Console when lazy mode is on and a returning session is likely.
pub(crate) fn defer_at_boot(lazy: bool, returning_hint: bool) -> bool {
    lazy && returning_hint
}

/// The Console may ask for sign-in only while native state holds no session. A stale signed-out
/// view that races a completed sign-in must never bring the window back.
pub(crate) fn console_may_reveal(lazy: bool, native_signed_in: bool) -> bool {
    lazy && !native_signed_in
}

/// Retiring `"auth"` requires the exact post-sign-in epoch and an active native session.
/// A stale sign-in retirement that runs after a later sign-out must never hide or destroy `"auth"`.
pub(crate) fn may_retire_for_epoch(
    current_epoch: u64,
    expected_epoch: u64,
    native_signed_in: bool,
) -> bool {
    native_signed_in && current_epoch == expected_epoch
}

/// Revealing `"auth"` (and hiding Console on sign-out) requires the exact signed-out epoch and no
/// active native session. A stale sign-out reveal after a later sign-in must never cover Console.
pub(crate) fn may_reveal_signed_out_for_epoch(
    current_epoch: u64,
    expected_epoch: u64,
    native_signed_in: bool,
) -> bool {
    !native_signed_in && current_epoch == expected_epoch
}

/// Evaluates `may_retire_for_epoch` against `AuthService` without touching `transition_lock`.
pub(crate) fn service_may_retire(service: &AuthService, expected_epoch: u64) -> bool {
    may_retire_for_epoch(
        service.transition_epoch(),
        expected_epoch,
        service.current_user_id().is_some(),
    )
}

/// Evaluates `may_reveal_signed_out_for_epoch` against `AuthService` without touching `transition_lock`.
pub(crate) fn service_may_reveal_signed_out(service: &AuthService, expected_epoch: u64) -> bool {
    may_reveal_signed_out_for_epoch(
        service.transition_epoch(),
        expected_epoch,
        service.current_user_id().is_some(),
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RevealOutcome {
    Revealed,
    Superseded,
    Failed,
}

/// Retiring destroys only after the Console is visible and only in lazy mode; otherwise it hides.
pub(crate) fn retirement(lazy: bool, console_visible: bool) -> Retirement {
    if lazy && console_visible {
        Retirement::Destroy
    } else {
        Retirement::Hide
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Retirement {
    Destroy,
    Hide,
}

/// Whether native state says a returning person is likely. It reads no credential.
pub(crate) fn returning_hint(app: &AppHandle) -> bool {
    app.try_state::<std::sync::Arc<super::AuthService>>()
        .is_some_and(|service| service.has_cached_client_record())
}

/// Build the window hidden when it is missing. A concurrent build can win the race, and a window
/// that exists afterwards is success, whichever caller created it.
fn build_if_missing<E: ToString>(
    exists: impl Fn() -> bool,
    create: impl FnOnce() -> Result<(), E>,
) -> Result<(), String> {
    if exists() {
        return Ok(());
    }
    match create() {
        Ok(()) => Ok(()),
        Err(_) if exists() => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

/// Build the window hidden if it does not exist. Idempotent, and safe against a boot-time build.
/// Worker threads only: the build waits on the main thread while this holds `LIFETIME`.
pub(crate) fn ensure(app: &AppHandle) -> Result<(), String> {
    if crate::oss::is_oss_mode() {
        return Ok(());
    }
    let _guard = LIFETIME
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    ensure_unlocked(app)
}

/// Main-thread twin of `ensure` for start-up. It takes no lock, so the main thread can never wait
/// on a worker that is itself waiting for the main thread to finish a build. Boot runs before any
/// worker can retire the window, and a lost build race still resolves to success.
pub(crate) fn ensure_on_main_thread(app: &AppHandle) -> Result<(), String> {
    if crate::oss::is_oss_mode() {
        return Ok(());
    }
    ensure_unlocked(app)
}

fn ensure_unlocked(app: &AppHandle) -> Result<(), String> {
    build_if_missing(
        || app.get_window(LABEL).is_some(),
        || crate::create_configured_window(app, LABEL),
    )
}

/// Show and focus an existing window. Safe on any thread, including the main thread.
pub(crate) fn show(app: &AppHandle) -> bool {
    if crate::oss::is_oss_mode() {
        return false;
    }
    let Some(win) = app.get_window(LABEL) else {
        tracing::warn!(target: "auth", "returning-user window missing");
        return false;
    };
    if !crate::qa::windows_ready() {
        return true;
    }
    crate::foreground_app_for_window(app);
    let _ = win.show();
    if !crate::qa::isolated() {
        let _ = win.set_focus();
    }
    true
}

/// Build if needed, then reveal `"auth"` (and optionally hide `"console"`) only while
/// `expected_epoch` remains current and native state holds no session under `LIFETIME`.
/// Call from a worker thread, never from the main thread.
pub(crate) fn reveal_signed_out_for_epoch(
    app: &AppHandle,
    expected_epoch: u64,
    hide_console: bool,
) -> RevealOutcome {
    if crate::oss::is_oss_mode() {
        return RevealOutcome::Superseded;
    }
    let _guard = LIFETIME
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let allows = || {
        app.try_state::<Arc<AuthService>>()
            .is_some_and(|service| service_may_reveal_signed_out(&service, expected_epoch))
    };
    if !allows() {
        return RevealOutcome::Superseded;
    }
    if ensure_unlocked(app).is_err() {
        tracing::warn!(target: "auth", "could not prepare the sign-in window");
        return RevealOutcome::Failed;
    }
    if !allows() {
        return RevealOutcome::Superseded;
    }
    if !show(app) {
        return RevealOutcome::Failed;
    }
    if hide_console {
        if let Some(console) = app.get_window("console") {
            let _ = console.hide();
        }
    }
    RevealOutcome::Revealed
}

/// Bring an existing or rebuilt window forward without changing the app activation policy.
pub(crate) fn foreground(app: &AppHandle) {
    if crate::oss::is_oss_mode() || crate::qa::isolated() || ensure(app).is_err() {
        return;
    }
    if let Some(win) = app.get_window(LABEL) {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// Hide, or in lazy mode destroy, the window once the Console is visible and `expected_epoch`
/// still owns an active native session.
pub(crate) fn retire_for_epoch(app: &AppHandle, expected_epoch: u64) -> bool {
    let _guard = LIFETIME
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let allowed = app
        .try_state::<Arc<AuthService>>()
        .is_some_and(|service| service_may_retire(&service, expected_epoch));
    if !allowed {
        return false;
    }
    let Some(win) = app.get_window(LABEL) else {
        return false;
    };
    let console_visible = app
        .get_window("console")
        .is_some_and(|console| console.is_visible().unwrap_or(false));
    match retirement(lazy(), console_visible) {
        Retirement::Destroy => {
            let _ = win.destroy();
        }
        Retirement::Hide => {
            let _ = win.hide();
        }
    }
    true
}

/// Console-driven reconciliation: Clerk resolved signed-out, revoked or unrecoverable, so the
/// sign-in window must exist. Console only, ignored when `EXEC_OPT_LAZY_AUTH` is off, and gated
/// by `expected_epoch` under `LIFETIME`.
#[tauri::command]
pub async fn ensure_and_reveal_auth_window(
    app: AppHandle,
    webview: crate::ui_webview::CallerWebview,
    service: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    if !crate::ui_webview::is_console(&webview) {
        return Err(ServiceError::new(
            "forbidden",
            "This action is unavailable here.",
            false,
        ));
    }
    let expected_epoch = service.transition_epoch();
    if crate::oss::is_oss_mode()
        || crate::qa::isolated()
        || !console_may_reveal(lazy(), service.current_user_id().is_some())
    {
        return Ok(());
    }
    let worker = app.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        reveal_signed_out_for_epoch(&worker, expected_epoch, false)
    })
    .await
    .unwrap_or(RevealOutcome::Failed);
    match outcome {
        RevealOutcome::Revealed | RevealOutcome::Superseded => Ok(()),
        RevealOutcome::Failed => {
            // The Console's signed-out notice is better than leaving the person with no window.
            crate::show_exec_console_window(&app, None, true);
            Err(ServiceError::new(
                "auth_window_unavailable",
                "Sign-in could not open. Try again.",
                true,
            ))
        }
    }
}

#[cfg(test)]
#[path = "window_tests.rs"]
mod tests;
