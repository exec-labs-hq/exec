//! Stable wire codes for plan and review query failures.

use exec_domain::reliability::ServiceError;
use exec_domain::store::checkouts::ArtifactQueryError;

/// A rejected argument, before any store call.
pub(super) fn invalid_request(message: &str) -> ServiceError {
    ServiceError::new("invalid_request", message, false)
}

/// Plan and review query failures as stable codes.
pub(super) fn artifact_error(error: ArtifactQueryError) -> ServiceError {
    match error {
        ArtifactQueryError::RepositoryUnavailable => ServiceError::new(
            "repository_unavailable",
            "That repository is unavailable.",
            false,
        ),
        ArtifactQueryError::InvalidArgument => invalid_request("That plan request is invalid."),
        ArtifactQueryError::FileUnavailable => ServiceError::new(
            "plan_file_unavailable",
            "That plan file is unavailable.",
            false,
        ),
        ArtifactQueryError::WorkspaceUnavailable => ServiceError::new(
            "workspace_unavailable",
            "That workspace is unavailable.",
            false,
        ),
        ArtifactQueryError::Storage(_) => ServiceError::new(
            "artifacts_unavailable",
            "Plan files are unavailable right now. Try again.",
            true,
        ),
    }
}
