use exec_domain::reliability::ServiceError;
use serde_json::Value;

pub(crate) fn unavailable() -> ServiceError {
    ServiceError::new(
        "unavailable",
        "Canvas is reconnecting. Your saved work is safe.",
        true,
    )
}
pub(crate) fn busy() -> ServiceError {
    ServiceError::new(
        "busy",
        "Canvas has too many pending operations. Try again in a moment.",
        true,
    )
}
pub(crate) fn timeout() -> ServiceError {
    ServiceError::new(
        "timeout",
        "Canvas took too long to respond. Try again.",
        true,
    )
}
pub(crate) fn too_large() -> ServiceError {
    ServiceError::new("too_large", "This canvas operation is too large.", false)
}
pub(crate) fn invalid() -> ServiceError {
    ServiceError::new("invalid_arguments", "Canvas input is invalid.", false)
}
pub(crate) fn response(error: &Value) -> ServiceError {
    let code = error
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or("internal");
    match code {
        "not_found" => ServiceError::new(code, "This canvas item is no longer available.", false),
        "read_only" => ServiceError::new(code, "This canvas is read only.", false),
        "invalid_arguments" => {
            super::invalid_reason::from_details(error.get("details")).unwrap_or_else(invalid)
        }
        "busy" => busy(),
        "generation_request_conflict" => ServiceError::new(
            code,
            "This request ID already belongs to a different generation.",
            false,
        ),
        "stale_revision" => ServiceError::new(
            code,
            "This Canvas changed. Read the drawing again before editing.",
            false,
        ),
        "agent_busy" => ServiceError::new(code, "The agent is still editing the timeline.", true),
        "corrupt_media" => ServiceError::new(
            code,
            "A clip could not be read. Replace it and try again.",
            false,
        ),
        "conflict" => ServiceError::new(
            code,
            "This canvas changed on disk. Choose which version to keep.",
            false,
        ),
        "too_large" | "limit" => too_large(),
        "timeout" => timeout(),
        "unavailable" => unavailable(),
        _ => ServiceError::new(
            "internal",
            "Canvas could not complete this operation.",
            false,
        ),
    }
}
