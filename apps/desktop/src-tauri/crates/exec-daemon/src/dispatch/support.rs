//! Shared helpers every dispatch area uses.
//!
//! The payload decode, result encode, and the small set of error shapes live
//! here so each area module is just its own operations. Error codes and copy
//! mirror the desktop command adapters exactly, so moving an operation behind
//! the wire does not change what a caller sees.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

/// Decodes a request payload into the operation's typed parameters.
pub(super) fn decode<T: for<'de> Deserialize<'de>>(
    payload: serde_json::Value,
) -> Result<T, ServiceError> {
    serde_json::from_value(payload).map_err(|error| {
        ServiceError::new(
            "invalid_request",
            format!("The request payload could not be read: {error}"),
            false,
        )
    })
}

/// Encodes a domain result as the JSON the caller reconstructs into its type.
pub(super) fn to_json<T: serde::Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    serde_json::to_value(value).map_err(|_| ServiceError::internal())
}

/// The error the desktop store adapters return when a `Result<_, String>` store
/// call fails. The message matches `run_store_command` so copy is unchanged.
pub(super) fn db_error(_message: String) -> ServiceError {
    ServiceError::new(
        "unavailable",
        "The local repository database is unavailable.",
        true,
    )
}

/// The typed refusal for an operation this daemon build does not serve.
pub(super) fn unsupported(name: &str) -> ServiceError {
    ServiceError::new(
        "unsupported_operation",
        format!("This daemon build does not serve the operation '{name}'."),
        false,
    )
}
