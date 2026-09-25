//! Stable error constructors for generic Exec workspace files.

use super::*;

pub fn path_error() -> ServiceError {
    ServiceError::new(
        "permission_denied",
        "That location is outside a registered repository.",
        false,
    )
}

pub fn disk_error() -> ServiceError {
    ServiceError::new(
        "exec_write_failed",
        "Couldn't save Exec workspace data to disk. Try again.",
        true,
    )
}
