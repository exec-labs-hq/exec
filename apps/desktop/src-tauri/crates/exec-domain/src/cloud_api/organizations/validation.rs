use crate::reliability::ServiceError;

/// Bounds that mirror the server's own limits, applied before a request leaves
/// the desktop so obviously invalid input never consumes a round trip.
pub const MAX_NAME_BYTES: usize = 400;
pub const MAX_INVITEES: usize = 10;
const MAX_IDENTIFIER_BYTES: usize = 64;
pub const MAX_INVITATION_ID_BYTES: usize = 255;

/// Validate an identifier before it becomes a URL path segment.
pub fn organization_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.len() <= MAX_IDENTIFIER_BYTES
        && value.starts_with("org_")
        && value.len() > 4
        && value[4..].chars().all(|c| c.is_ascii_alphanumeric());
    valid.then_some(value).ok_or_else(invalid_request)
}

pub fn user_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.len() <= MAX_IDENTIFIER_BYTES
        && value.starts_with("user_")
        && value.len() > 5
        && value[5..].chars().all(|c| c.is_ascii_alphanumeric());
    valid.then_some(value).ok_or_else(invalid_request)
}

pub fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "That workspace action could not be completed.",
        false,
    )
}

pub fn bounded(value: &str, limit: usize) -> Result<&str, ServiceError> {
    (!value.trim().is_empty() && value.len() <= limit)
        .then_some(value)
        .ok_or_else(invalid_request)
}

/// Build a bounded page query. The limit is clamped here as well as on the
/// server so a desktop bug cannot ask the database for unbounded work.
pub fn page_query(
    cursor: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<(&'static str, String)>, ServiceError> {
    let mut query = Vec::with_capacity(2);
    if let Some(cursor) = cursor {
        if cursor.len() > 512 {
            return Err(invalid_request());
        }
        if !cursor.is_empty() {
            query.push(("cursor", cursor));
        }
    }
    if let Some(limit) = limit {
        query.push(("limit", limit.clamp(1, 100).to_string()));
    }
    Ok(query)
}
