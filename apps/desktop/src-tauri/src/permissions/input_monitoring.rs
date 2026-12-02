//! Input Monitoring authorization for the running process.

#[cfg(target_os = "macos")]
const LISTEN_EVENT: std::ffi::c_uint = 1;
#[cfg(target_os = "macos")]
const ACCESS_GRANTED: std::ffi::c_uint = 0;
#[cfg(target_os = "macos")]
const ACCESS_UNDECIDED: std::ffi::c_uint = 2;

#[cfg(target_os = "macos")]
#[link(name = "IOKit", kind = "framework")]
extern "C" {
    fn IOHIDCheckAccess(request_type: std::ffi::c_uint) -> std::ffi::c_uint;
    fn IOHIDRequestAccess(request_type: std::ffi::c_uint) -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightListenEventAccess() -> bool;
}

#[cfg(target_os = "macos")]
fn read_access() -> std::ffi::c_uint {
    // SAFETY: LISTEN_EVENT is kIOHIDRequestTypeListenEvent. This reads the
    // current process's grant without prompting or transferring ownership.
    unsafe { IOHIDCheckAccess(LISTEN_EVENT) }
}

#[cfg(target_os = "macos")]
pub(crate) fn is_input_monitoring_granted() -> bool {
    read_access() == ACCESS_GRANTED
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn is_input_monitoring_granted() -> bool {
    false
}

/// Read whether WindowServer will admit a listen-only event tap for this process
/// right now without prompting. Unlike `IOHIDCheckAccess`, this stays `false` when
/// Input Monitoring was enabled in System Settings and "Later" was chosen on the
/// macOS Quit & Reopen sheet.
#[cfg(target_os = "macos")]
pub(crate) fn is_event_tap_ready() -> bool {
    // SAFETY: `CGPreflightListenEventAccess` is a pure non-prompting CoreGraphics
    // preflight query for the current process with no arguments.
    unsafe { CGPreflightListenEventAccess() }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn is_event_tap_ready() -> bool {
    false
}

#[cfg(target_os = "macos")]
pub(super) fn setup() -> Result<(), crate::reliability::ServiceError> {
    if read_access() != ACCESS_UNDECIDED {
        // An existing entry can be enabled or managed in System Settings.
        // The native prompt may be suppressed after the first request.
        tracing::debug!(target: "permissions", "opening Input Monitoring settings for an existing decision");
        return super::open_settings(super::PermissionKind::InputMonitoring);
    }
    tracing::debug!(target: "permissions", "requesting initial Input Monitoring access");
    // SAFETY: LISTEN_EVENT is kIOHIDRequestTypeListenEvent. This asks for the
    // dedicated grant on the setup worker, which may wait for macOS to reply.
    let _ = unsafe { IOHIDRequestAccess(LISTEN_EVENT) };
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn non_prompting_event_tap_preflight_is_safe_to_call() {
        let _ = super::is_event_tap_ready();
    }
}
