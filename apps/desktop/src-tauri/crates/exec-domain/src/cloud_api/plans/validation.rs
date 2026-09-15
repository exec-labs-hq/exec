use crate::reliability::ServiceError;

pub const MAX_IDENTIFIER_BYTES: usize = 128;
pub const MAX_TITLE_BYTES: usize = 200;
pub const MAX_SLUG_BYTES: usize = 200;
pub const MAX_REMOTE_BYTES: usize = 2048;
pub const MAX_BRANCH_BYTES: usize = 512;
pub const MAX_COMMIT_BYTES: usize = 64;

pub fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "That plan action could not be completed.",
        false,
    )
}

/// Validate an organization id before it becomes a path segment.
pub fn organization_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.len() <= MAX_IDENTIFIER_BYTES
        && value.starts_with("org_")
        && value.len() > 4
        && value[4..].chars().all(|c| c.is_ascii_alphanumeric());
    valid.then_some(value).ok_or_else(invalid_request)
}

/// Validate a client-reserved plan id: a safe, bounded, non-empty token.
pub fn plan_id(value: &str) -> Result<&str, ServiceError> {
    let valid = !value.is_empty()
        && value.len() <= MAX_IDENTIFIER_BYTES
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    valid.then_some(value).ok_or_else(invalid_request)
}

pub fn bounded(value: &str, limit: usize) -> Result<&str, ServiceError> {
    (!value.trim().is_empty() && value.len() <= limit)
        .then_some(value)
        .ok_or_else(invalid_request)
}

pub fn mutation_headers(
    expected_version: Option<i64>,
    idempotency_key: &str,
) -> Result<Vec<(&'static str, String)>, ServiceError> {
    let key = bounded(idempotency_key, MAX_IDENTIFIER_BYTES)?;
    let mut headers = vec![("Idempotency-Key", key.to_string())];
    if let Some(version) = expected_version {
        if version <= 0 {
            return Err(invalid_request());
        }
        headers.push(("If-Match", version.to_string()));
    }
    Ok(headers)
}
