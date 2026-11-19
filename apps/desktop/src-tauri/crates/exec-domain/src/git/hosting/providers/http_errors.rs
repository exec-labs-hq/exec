use crate::reliability::ServiceError;
pub(in crate::git::hosting) fn status_error(status: u16) -> ServiceError {
    match status {
        401 => super::auth::auth_required(),
        403 => ServiceError::new(
            "provider_permission",
            "Your hosting account cannot perform this action. Check repository access.",
            false,
        ),
        404 => ServiceError::new(
            "provider_not_found",
            "This pull request or repository is unavailable. Check the number and refresh.",
            false,
        ),
        400..=428 | 430..=499 => ServiceError::new(
            "provider_action_blocked",
            "The hosting provider could not apply this action. Refresh and check its requirements.",
            false,
        ),
        429 => ServiceError::new(
            "provider_rate_limited",
            "The hosting provider needs a pause. Try again later.",
            true,
        ),
        _ => unavailable(),
    }
}
pub(super) fn too_large() -> ServiceError {
    ServiceError::new(
        "provider_response_too_large",
        "This response is too large. Open the pull request on its hosting website.",
        false,
    )
}
pub(in crate::git::hosting) fn unavailable() -> ServiceError {
    ServiceError::new(
        "provider_unavailable",
        "Could not reach the Git hosting provider. Check your connection and refresh.",
        true,
    )
}
pub(in crate::git::hosting) fn unknown_outcome() -> ServiceError {
    ServiceError::new("provider_outcome_unknown","The hosting provider may have completed this action. Refresh and check its result before submitting again.",false)
}
