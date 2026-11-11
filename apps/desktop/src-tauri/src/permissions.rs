//! The standalone source of macOS privacy-grant facts.
//!
//! This module deliberately knows nothing about Voice Input, focused-app
//! tracking, hotkeys, Computer use, authentication, or Settings React code.
//! It reads the three system grants, performs one explicit person-initiated
//! setup action, and publishes a safe invalidation event when macOS changes.

use serde::{Deserialize, Serialize};

#[cfg(target_os = "macos")]
use std::ffi::CString;

#[cfg(target_os = "macos")]
use block2::RcBlock;
#[cfg(target_os = "macos")]
use core_foundation::base::TCFType;
#[cfg(target_os = "macos")]
use core_foundation::boolean::CFBoolean;
#[cfg(target_os = "macos")]
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
#[cfg(target_os = "macos")]
use core_foundation::string::{CFString, CFStringRef};
#[cfg(target_os = "macos")]
use core_graphics::access::ScreenCaptureAccess;
#[cfg(target_os = "macos")]
use objc2::{
    msg_send,
    runtime::{AnyClass, AnyObject, Bool},
};

#[cfg(target_os = "macos")]
const SYSTEM_OPEN: &str = "/usr/bin/open";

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

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: CFStringRef;
    fn AXIsProcessTrusted() -> core_foundation::base::Boolean;
    fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> core_foundation::base::Boolean;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    /// Input Monitoring read, without a prompt. Available since macOS 10.15.
    fn CGPreflightListenEventAccess() -> bool;
    /// Registers Exec in the Input Monitoring list and shows the system prompt once.
    fn CGRequestListenEventAccess() -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "AVFoundation", kind = "framework")]
extern "C" {
    static AVMediaTypeAudio: *const AnyObject;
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
    #[cfg(target_os = "macos")]
    {
        microphone_authorization().state()
    }
    #[cfg(not(target_os = "macos"))]
    {
        PermissionState::Unknown
    }
}

/// Start the app-lifetime, non-prompting permission monitor.
///
/// Its event is an update hint. Initial rendering and admission decisions use
/// [`snapshot`] directly, so late event listeners never remain in `Checking`.
#[cfg(target_os = "macos")]
pub fn spawn_monitor(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut previous: Option<PermissionSnapshot> = None;
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(1));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

        loop {
            ticker.tick().await;
            let current = tauri::async_runtime::spawn_blocking(snapshot)
                .await
                .unwrap_or_else(|_| PermissionSnapshot::unknown());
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
                // A granted row deliberately says "Open", so preserve that
                // contract instead of issuing a no-op second request.
                open_settings(kind)?;
            } else {
                // `request` is the documented, person-initiated Screen
                // Recording consent path. Its immediate return value is only
                // a current read, so the fresh snapshot below remains the
                // truth until macOS has settled the person's decision.
                let _ = ScreenCaptureAccess.request();
            }
        }
        PermissionKind::InputMonitoring => {
            if is_input_monitoring_granted() {
                open_settings(kind)?;
            } else {
                // The documented, person-initiated consent path. A denied request leaves the
                // row on "Fix", which opens the pane, so the person is never stuck.
                request_input_monitoring();
            }
        }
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

#[cfg(target_os = "macos")]
fn pane_url(kind: PermissionKind) -> &'static str {
    match kind {
        PermissionKind::Microphone => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        }
        PermissionKind::Accessibility => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        PermissionKind::ScreenRecording => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        PermissionKind::InputMonitoring => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"
        }
    }
}

/// Open the matching System Settings pane without pretending it changes a
/// grant. This process runs only from a deliberate setup request.
#[cfg(target_os = "macos")]
fn open_settings(kind: PermissionKind) -> Result<(), crate::reliability::ServiceError> {
    let mut child = std::process::Command::new(SYSTEM_OPEN)
        .arg(pane_url(kind))
        .spawn()
        .map_err(|_| {
            crate::reliability::ServiceError::new(
                "unavailable",
                "System Settings could not be opened.",
                true,
            )
        })?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) | Err(_) => {
                return Err(crate::reliability::ServiceError::new(
                    "unavailable",
                    "System Settings could not be opened.",
                    true,
                ));
            }
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(crate::reliability::ServiceError::new(
                    "timed_out",
                    "System Settings did not respond in time.",
                    true,
                ));
            }
        }
    }
}

#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MicrophoneAuthorization {
    NotDetermined,
    Restricted,
    Denied,
    Granted,
    Unknown,
}

#[cfg(target_os = "macos")]
impl MicrophoneAuthorization {
    fn from_raw(raw: isize) -> Self {
        match raw {
            0 => Self::NotDetermined,
            1 => Self::Restricted,
            2 => Self::Denied,
            3 => Self::Granted,
            _ => Self::Unknown,
        }
    }

    fn state(self) -> PermissionState {
        match self {
            Self::Granted => PermissionState::Granted,
            Self::NotDetermined | Self::Restricted | Self::Denied => PermissionState::NotGranted,
            Self::Unknown => PermissionState::Unknown,
        }
    }
}

/// Resolve the `AVCaptureDevice` class and the audio media-type constant.
///
/// Both microphone entry points need exactly this pair, so they share one
/// lookup rather than repeating the class and constant resolution. `None` means
/// AVFoundation is unavailable (non-macOS build stripped, framework missing),
/// which every caller maps to "unknown" rather than a false denial.
#[cfg(target_os = "macos")]
fn av_capture_device_audio() -> Option<(&'static AnyClass, &'static AnyObject)> {
    let class_name = CString::new("AVCaptureDevice").ok()?;
    let class = AnyClass::get(class_name.as_c_str())?;
    // SAFETY: AVFoundation owns this non-null constant for the process lifetime.
    let media_type = unsafe { AVMediaTypeAudio.as_ref() }?;
    Some((class, media_type))
}

/// Read the AVFoundation authorization status without opening a prompt.
#[cfg(target_os = "macos")]
fn microphone_authorization() -> MicrophoneAuthorization {
    let Some((class, media_type)) = av_capture_device_audio() else {
        return MicrophoneAuthorization::Unknown;
    };
    // SAFETY: The class method has the documented signature
    // `+[AVCaptureDevice authorizationStatusForMediaType:] -> NSInteger`, and
    // objc2 derives the exact Objective-C ABI from this typed selector. No
    // object ownership crosses the boundary.
    let raw: isize = unsafe { msg_send![class, authorizationStatusForMediaType: media_type] };
    MicrophoneAuthorization::from_raw(raw)
}

/// Ask AVFoundation for first-use microphone consent.
///
/// The completion block intentionally does no application work. macOS owns the
/// response timing and the independent monitor publishes the next direct
/// snapshot. Keeping the callback empty means no panic, lock, window lookup,
/// allocation, or I/O can escape an OS-owned callback.
#[cfg(target_os = "macos")]
fn request_microphone() {
    let Some((class, media_type)) = av_capture_device_audio() else {
        return;
    };
    // SAFETY: The class method has the documented signature
    // `+[AVCaptureDevice requestAccessForMediaType:completionHandler:]`.
    // AVFoundation copies the completion block before returning, and RcBlock
    // keeps it alive through the call. The callback has no captures or work.
    let completion: RcBlock<dyn Fn(Bool)> = RcBlock::new(|_granted: Bool| {});
    // SAFETY: objc2 derives the exact Objective-C ABI from this typed selector.
    unsafe {
        let _: () = msg_send![class,
            requestAccessForMediaType: media_type,
            completionHandler: &*completion
        ];
    }
}

/// Read Input Monitoring without prompting.
#[cfg(target_os = "macos")]
fn is_input_monitoring_granted() -> bool {
    // SAFETY: a pure current-process read with no arguments and no ownership transfer.
    unsafe { CGPreflightListenEventAccess() }
}

/// Ask macOS to register Exec for Input Monitoring and show its own prompt.
#[cfg(target_os = "macos")]
fn request_input_monitoring() {
    // SAFETY: a documented call with no arguments. The return value is only a current read;
    // the monitor publishes the settled state.
    let _ = unsafe { CGRequestListenEventAccess() };
}

/// Ask macOS to register or show the Accessibility setup prompt.
#[cfg(target_os = "macos")]
fn request_accessibility() {
    // SAFETY: The documented API copies the small Core Foundation dictionary
    // before it returns. The option only permits this explicit call to ask
    // macOS to show its own prompt.
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let value = CFBoolean::true_value();
        let options = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), value.as_CFType())]);
        let _ = AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef());
    }
}

/// Read Accessibility trust without prompting.
#[cfg(target_os = "macos")]
fn is_accessibility_trusted() -> bool {
    // SAFETY: `AXIsProcessTrusted` is a pure current-process trust read with no
    // options dictionary. Passing a non-null empty CFDictionary to
    // `AXIsProcessTrustedWithOptions` causes HIServices to look up
    // `kAXTrustedCheckOptionPrompt`, receive NULL, and pass NULL to
    // `CFGetTypeID` when the responsible process is not yet trusted.
    unsafe { AXIsProcessTrusted() != 0 }
}

#[cfg(test)]
mod tests {
    use super::{PermissionPlatform, PermissionSnapshot};

    #[test]
    fn an_unavailable_permission_read_is_not_misreported_as_an_unsupported_platform() {
        assert_eq!(
            PermissionSnapshot::unknown().platform,
            PermissionPlatform::Unknown,
        );
    }

    #[cfg(target_os = "macos")]
    use super::{MicrophoneAuthorization, PermissionState};

    #[cfg(target_os = "macos")]
    #[test]
    fn microphone_states_never_treat_an_unasked_or_denied_grant_as_available() {
        for raw in [0, 1, 2] {
            assert_eq!(
                MicrophoneAuthorization::from_raw(raw).state(),
                PermissionState::NotGranted,
            );
        }
        assert_eq!(
            MicrophoneAuthorization::from_raw(3).state(),
            PermissionState::Granted,
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_unknown_microphone_status_stays_unknown() {
        assert_eq!(
            MicrophoneAuthorization::from_raw(99).state(),
            PermissionState::Unknown,
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn non_prompting_accessibility_read_is_safe_when_untrusted() {
        let _ = super::is_accessibility_trusted();
    }

    /// The read must never prompt, so it is safe to call here and from the monitor loop.
    #[cfg(target_os = "macos")]
    #[test]
    fn non_prompting_input_monitoring_read_is_safe_when_not_granted() {
        let _ = super::is_input_monitoring_granted();
    }

    #[test]
    fn the_snapshot_wire_names_include_input_monitoring() {
        let wire = serde_json::to_value(PermissionSnapshot::unknown()).unwrap();
        assert_eq!(wire["inputMonitoring"], "unknown");
        let kind: super::PermissionKind = serde_json::from_str("\"input_monitoring\"").unwrap();
        assert_eq!(kind, super::PermissionKind::InputMonitoring);
    }
}
