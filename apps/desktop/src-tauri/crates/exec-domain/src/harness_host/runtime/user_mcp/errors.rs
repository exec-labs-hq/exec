//! Fixed, credential-free copy for every saved-tools failure.
use crate::reliability::ServiceError;

pub fn unavailable() -> ServiceError {
    ServiceError::new(
        "mcp_settings_unavailable",
        "Your saved tool settings could not be opened securely. Unlock your device and try again.",
        true,
    )
}
pub(super) fn corrupt() -> ServiceError {
    ServiceError::new(
        "mcp_settings_corrupt",
        "Your saved tool settings are damaged and cannot be read. Reset them to continue.",
        false,
    )
}
pub(super) fn invalid() -> ServiceError {
    ServiceError::new(
        "invalid_mcp_settings",
        "Check the server name, connection details, and supported agent.",
        false,
    )
}
pub(super) fn conflict() -> ServiceError {
    ServiceError::new(
        "user_mcp_conflict",
        "These settings changed. Refresh and try again.",
        true,
    )
}
