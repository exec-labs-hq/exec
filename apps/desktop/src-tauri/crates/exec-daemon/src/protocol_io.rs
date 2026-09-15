//! Conversions at the protocol boundary.
//!
//! The wire speaks the generated exec-protocol types; the brain speaks
//! `serde_json` and `ServiceError`. These helpers are the single place those
//! two representations meet, so the shape never drifts across call sites.

use exec_domain::reliability::ServiceError;
use exec_protocol::generated::{
    TerminalError, UnaryFailure, UnaryOperationName, UnaryResponse, UnarySuccess,
};

/// The wire name of a unary operation, taken from the generated serde rename.
pub fn operation_wire_name(name: &UnaryOperationName) -> String {
    serde_json::to_value(name)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_default()
}

// The wire carries an operation payload as `serde_json::Value` (see the
// exec-protocol build script), which is exactly what the brain speaks, so these
// boundary helpers are now pass-throughs. They are retained as the single named
// seam between the two representations so call sites and intent stay stable if
// the wire payload type ever diverges again.
pub fn protocol_to_json(value: &serde_json::Value) -> serde_json::Value {
    value.clone()
}

pub fn json_to_protocol(value: serde_json::Value) -> serde_json::Value {
    value
}

pub fn success(correlation_id: String, result: serde_json::Value) -> UnaryResponse {
    UnaryResponse::Success(UnarySuccess {
        t: "response".to_owned(),
        correlation_id,
        result: json_to_protocol(result),
    })
}

pub fn failure(correlation_id: String, error: &ServiceError) -> UnaryResponse {
    UnaryResponse::Failure(UnaryFailure {
        t: "response".to_owned(),
        correlation_id,
        error: service_error_to_terminal(error),
    })
}

/// Reduces an open-ended domain code to the closed protocol vocabulary while
/// preserving the exact domain error under `detail.service_error`, so a native
/// client can reconstruct the copy and suggested action the renderer expects.
pub fn service_error_to_terminal(error: &ServiceError) -> TerminalError {
    let value = serde_json::json!({
        "code": map_code(&error.code),
        "retryable": error.retryable,
        "detail": {
            "service_error": serde_json::to_value(error).unwrap_or(serde_json::Value::Null),
        },
    });
    serde_json::from_value(value).unwrap_or_else(|_| minimal_terminal(error.retryable))
}

fn minimal_terminal(retryable: bool) -> TerminalError {
    serde_json::from_value(serde_json::json!({
        "code": "unavailable",
        "retryable": retryable,
        "detail": {},
    }))
    .expect("minimal terminal error is well formed")
}

fn map_code(code: &str) -> &'static str {
    match code {
        "cancelled" => "cancelled",
        "conflict" | "already_running" => "conflict",
        "deadline_exceeded" | "timed_out" => "deadline_exceeded",
        "duplicate_request" => "duplicate_request",
        "invalid_frame" | "invalid_request" => "invalid_frame",
        "not_found" => "not_found",
        "unauthorized" | "signed_out" | "forbidden" => "unauthorized",
        "unsupported_operation" | "local_only" => "unsupported_operation",
        _ => "unavailable",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_domain_codes_collapse_to_unavailable_but_keep_the_original() {
        let error = ServiceError::new("keychain_unavailable", "Keychain is locked.", true);
        let terminal = service_error_to_terminal(&error);
        let value = serde_json::to_value(&terminal).unwrap();
        assert_eq!(value["code"], "unavailable");
        assert_eq!(value["retryable"], true);
        assert_eq!(
            value["detail"]["service_error"]["code"],
            "keychain_unavailable"
        );
    }

    #[test]
    fn known_codes_map_to_the_closed_protocol_vocabulary() {
        let error = ServiceError::new("not_found", "Missing.", false);
        let value = serde_json::to_value(service_error_to_terminal(&error)).unwrap();
        assert_eq!(value["code"], "not_found");
    }

    /// Regression: a JavaScript client cannot distinguish `25` from `25.0`, so an
    /// integer payload field must survive the wire and decode into an integer
    /// Rust field. Before the payload type carried `serde_json::Value`, the wire
    /// coerced every number to `f64` and this decode failed with
    /// "invalid type: floating point `25.0`, expected u32", breaking every core
    /// operation with an integer field (pagination, limits, counts).
    #[test]
    fn integer_payload_survives_the_wire_and_decodes_into_integer_fields() {
        use exec_protocol::generated::UnaryRequest;

        // The exact request frame the desktop client writes (see client/call.rs).
        let frame = serde_json::json!({
            "t": "request",
            "correlation_id": "c-1",
            "version": i64::from(exec_protocol::EXEC_PROTOCOL_VERSION),
            "deadline_ms": 45_000,
            "idempotency_key": "k",
            "operation": {
                "name": "orchestration_list_active",
                "payload": { "limit": 25, "offset": 50 },
            },
        });

        // Parse and project exactly as the daemon connection does.
        let request: UnaryRequest =
            serde_json::from_value(frame).expect("the daemon parses the request frame");
        let payload = protocol_to_json(&request.operation.payload);

        // The number kind is preserved on the wire, not floated.
        assert_eq!(payload["limit"].as_u64(), Some(25));
        assert!(payload["limit"].is_u64() || payload["limit"].is_i64());

        // And it decodes into the strict integer fields a dispatch arm expects.
        #[derive(serde::Deserialize)]
        struct Args {
            limit: u32,
            offset: i64,
        }
        let args: Args =
            serde_json::from_value(payload).expect("integer fields decode without float rejection");
        assert_eq!(args.limit, 25);
        assert_eq!(args.offset, 50);
    }
}
