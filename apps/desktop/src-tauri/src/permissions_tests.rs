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
