//! macOS privacy-grant reads, explicit setup actions, and change notifications.

pub(crate) mod accessibility;
mod input_monitoring;
mod microphone;
mod settings_pane;

#[cfg(target_os = "macos")]
pub(crate) use accessibility::is_accessibility_trusted;
#[cfg(target_os = "macos")]
use accessibility::request_accessibility;
pub(crate) use input_monitoring::{is_event_tap_ready, is_input_monitoring_granted};
#[cfg(target_os = "macos")]
use microphone::{microphone_authorization, request_microphone, MicrophoneAuthorization};
#[cfg(target_os = "macos")]
use settings_pane::open_settings;

use serde::{Deserialize, Serialize};

#[cfg(target_os = "macos")]
use core_graphics::access::ScreenCaptureAccess;

/// One macOS grant the application can read or set up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionKind {
    Accessibility,
    ScreenRecording,
    Microphone,
    /// Lets Exec see the voice key. A listen-only keyboard tap needs this, not Accessibility.
    InputMonitoring,
}

impl PermissionKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Accessibility => "accessibility",
            Self::ScreenRecording => "screen_recording",
            Self::Microphone => "microphone",
            Self::InputMonitoring => "input_monitoring",
        }
    }
}

/// A fact reported by the operating system, never a feature-policy decision.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionState {
    Granted,
    NotGranted,
    Unknown,
}

/// The host platform that answered the permission query.
///
/// `Unknown` means the permission service could not establish the platform
/// identity. It must not be used to hide access controls, because that would
/// turn a transient read failure into a silent absence of recovery UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionPlatform {
    Macos,
    Unsupported,
    Unknown,
}

/// All privacy grants Settings needs in one coherent, safe snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionSnapshot {
    pub platform: PermissionPlatform,
    pub accessibility: PermissionState,
    pub screen_recording: PermissionState,
    pub microphone: PermissionState,
    pub input_monitoring: PermissionState,
}

impl PermissionSnapshot {
    pub const fn unknown() -> Self {
        Self {
            platform: PermissionPlatform::Unknown,
            accessibility: PermissionState::Unknown,
            screen_recording: PermissionState::Unknown,
            microphone: PermissionState::Unknown,
            input_monitoring: PermissionState::Unknown,
        }
    }
}

/// Read every grant directly from macOS without presenting a prompt.
///
/// The command path and every action-time consumer call this rather than
/// trusting the monitor's last event. A monitor event can be missed by a newly
/// mounted WebView, but a direct snapshot cannot be stale for that reason.
#[cfg(target_os = "macos")]
pub fn snapshot() -> PermissionSnapshot {
    PermissionSnapshot {
        platform: PermissionPlatform::Macos,
        accessibility: if is_accessibility_trusted() {
            PermissionState::Granted
        } else {
            PermissionState::NotGranted
        },
        screen_recording: if ScreenCaptureAccess.preflight() {
            PermissionState::Granted
        } else {
            PermissionState::NotGranted
        },
        microphone: microphone_state(),
        input_monitoring: if is_input_monitoring_granted() {
            PermissionState::Granted
        } else {
            PermissionState::NotGranted
        },
    }
}

#[cfg(not(target_os = "macos"))]
pub fn snapshot() -> PermissionSnapshot {
    PermissionSnapshot {
        platform: PermissionPlatform::Unsupported,
        accessibility: PermissionState::Unknown,
        screen_recording: PermissionState::Unknown,
        microphone: PermissionState::Unknown,
        input_monitoring: PermissionState::Unknown,
    }
}

/// Read just the microphone grant at voice admission, without probing unrelated OS grants.
pub fn microphone_state() -> PermissionState {
    microphone::microphone_state()
}

/// Start the app-lifetime, non-prompting permission monitor.
#[cfg(target_os = "macos")]
pub fn spawn_monitor(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut previous: Option<PermissionSnapshot> = None;
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(1));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

        loop {
            ticker.tick().await;
            let (current, tap_ready) = tauri::async_runtime::spawn_blocking(|| {
                let current = snapshot();
                let tap_ready =
                    current.input_monitoring == PermissionState::Granted && is_event_tap_ready();
                (current, tap_ready)
            })
            .await
            .unwrap_or_else(|_| (PermissionSnapshot::unknown(), false));
            crate::hotkey::note_input_monitoring(tap_ready);
            if previous.as_ref().map(|p| p.microphone) != Some(current.microphone) {
                crate::voice_input::wake::microphone_changed(&app, current.microphone);
            }
            if previous.as_ref() != Some(&current) {
                crate::ipc::emit_all(&app, crate::ipc::EV_PERMS_CHANGED, current.clone());
                previous = Some(current);
            }
        }
    });
}

/// Unsupported hosts have no TCC state to observe.
#[cfg(not(target_os = "macos"))]
pub fn spawn_monitor(_app: tauri::AppHandle) {}

/// Enforce Console-only caller authority before running [`request_setup`].
pub(crate) async fn request_setup_for_caller<R: tauri::Runtime>(
    webview: &crate::ui_webview::CallerWebview<R>,
    kind: PermissionKind,
) -> Result<PermissionSnapshot, crate::reliability::ServiceError> {
    if !crate::ui_webview::is_console(webview) {
        let error = crate::reliability::ServiceError::new(
            "forbidden",
            "Open this action from Exec Console.",
            false,
        );
        tracing::warn!(
            target: "permissions",
            kind = kind.as_str(),
            code = %error.code,
            "permission setup refused outside Exec Console"
        );
        return Err(error);
    }
    tauri::async_runtime::spawn_blocking(move || request_setup(kind))
        .await
        .map_err(|_| crate::reliability::ServiceError::internal())?
}

/// Perform exactly one permission-specific setup action after a person clicks
/// the Settings control. No caller may use this from startup or a background
/// poll. The returned snapshot is a fresh non-prompting read, not a promise
/// that a user-facing macOS prompt has already settled.
#[cfg(target_os = "macos")]
pub fn request_setup(
    kind: PermissionKind,
) -> Result<PermissionSnapshot, crate::reliability::ServiceError> {
    match kind {
        PermissionKind::Accessibility => {
            if is_accessibility_trusted() {
                open_settings(kind)?;
            } else {
                request_accessibility();
            }
        }
        PermissionKind::ScreenRecording => {
            if ScreenCaptureAccess.preflight() {
                open_settings(kind)?;
            } else {
                // Person-initiated consent path; `snapshot()` below reads current OS state.
                let _ = ScreenCaptureAccess.request();
            }
        }
        PermissionKind::InputMonitoring => input_monitoring::setup()?,
        PermissionKind::Microphone => match microphone_authorization() {
            MicrophoneAuthorization::NotDetermined => request_microphone(),
            MicrophoneAuthorization::Granted => open_settings(kind)?,
            MicrophoneAuthorization::Denied
            | MicrophoneAuthorization::Restricted
            | MicrophoneAuthorization::Unknown => open_settings(kind)?,
        },
    }
    Ok(snapshot())
}

#[cfg(not(target_os = "macos"))]
pub fn request_setup(
    _kind: PermissionKind,
) -> Result<PermissionSnapshot, crate::reliability::ServiceError> {
    Err(crate::reliability::ServiceError::new(
        "unavailable",
        "This permission is available only on macOS.",
        false,
    ))
}

#[cfg(test)]
mod caller_guard_tests;

#[cfg(test)]
#[path = "permissions_tests.rs"]
mod tests;
