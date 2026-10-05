//! Authorization and error mapping for Goal and Run commands.

use exec_domain::reliability::ServiceError;

pub(super) fn goal_unavailable() -> ServiceError {
    ServiceError::new("goal_unavailable", "That Goal is unavailable.", false)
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
        "goals_unavailable",
        "Goal data is unavailable right now. Try again.",
        true,
    )
}

pub(super) fn mutation_error(error: String) -> ServiceError {
    match error.as_str() {
        "Goal is unavailable." | "Repository is unavailable." => goal_unavailable(),
        "This Goal changed since you loaded it. Reload and try again." => ServiceError::new(
            "goal_version_conflict",
            "This Goal changed since you loaded it. Reload and try again.",
            true,
        ),
        _ => storage_error(error),
    }
}
