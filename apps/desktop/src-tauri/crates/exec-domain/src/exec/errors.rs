//! Stable Exec-domain error constructors.

use super::*;

// --- errors ------------------------------------------------------------------

pub fn auth_error() -> ServiceError {
    ServiceError::new("authentication_required", "Sign in to continue.", false)
}
pub fn path_error() -> ServiceError {
    ServiceError::new(
        "permission_denied",
        "That location is outside a registered repository.",
        false,
    )
}
pub fn invalid_request() -> ServiceError {
    ServiceError::new("invalid_request", "That plan could not be written.", false)
}
pub fn disk_error() -> ServiceError {
    ServiceError::new(
        "exec_write_failed",
        "Couldn't save the plan to disk. Try again.",
        true,
    )
}
