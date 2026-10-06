//! Authorization and error mapping for Loop and Run commands.

use exec_domain::reliability::ServiceError;

pub(super) fn loop_unavailable() -> ServiceError {
    ServiceError::new("loop_unavailable", "That Loop is unavailable.", false)
}

pub(super) fn repository_unavailable() -> ServiceError {
    ServiceError::new(
        "repository_unavailable",
        "That repository is unavailable.",
        false,
    )
}

pub(super) fn invalid_request(message: &str) -> ServiceError {
    ServiceError::new("invalid_request", message, false)
}

pub(super) fn storage_error(_error: String) -> ServiceError {
    ServiceError::new(
        "loops_unavailable",
        "Loop data is unavailable right now. Try again.",
        true,
    )
}

pub(super) fn mutation_error(error: String) -> ServiceError {
    match error.as_str() {
        "Loop is unavailable." | "Repository is unavailable." => loop_unavailable(),
        "This Loop changed since you loaded it. Reload and try again." => ServiceError::new(
            "loop_version_conflict",
            "This Loop changed since you loaded it. Reload and try again.",
            true,
        ),
        _ => storage_error(error),
    }
}
