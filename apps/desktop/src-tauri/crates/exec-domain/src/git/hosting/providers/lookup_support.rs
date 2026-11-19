use crate::reliability::ServiceError;

pub(super) fn validate_branch(branch: &str) -> Result<(), ServiceError> {
    if branch.len() > 1_024 || branch.contains('\0') || branch.contains("@{") {
        return Err(invalid());
    }
    super::super::super::safe_git_ref(branch).map(|_| ())
}

pub(super) fn valid_number(number: u64) -> Result<u64, ServiceError> {
    if number == 0 || number > i32::MAX as u64 {
        Err(invalid())
    } else {
        Ok(number)
    }
}

pub(super) fn safe_link(raw: &str) -> String {
    url::Url::parse(raw)
        .ok()
        .filter(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.username().is_empty()
                && url.password().is_none()
        })
        .map(|url| url.to_string())
        .unwrap_or_default()
}

pub(super) fn invalid() -> ServiceError {
    ServiceError::new("provider_response_invalid", "The review provider returned information that could not be verified. Refresh and try again.", true)
}

pub(super) fn unconfirmed() -> ServiceError {
    super::client::unknown_outcome()
}

pub(super) fn publish_required() -> ServiceError {
    ServiceError::new(
        "publish_required",
        "Publish this branch and its latest commits before creating a pull request.",
        false,
    )
}

pub(super) fn ambiguous() -> ServiceError {
    ServiceError::new("review_ambiguous", "Several pull requests use this branch. Open the one you want by number or on its hosting website.", false)
}
