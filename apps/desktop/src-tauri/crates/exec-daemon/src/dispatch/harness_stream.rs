//! Connection-streamed Harness Host session operations.
//!
//! The Harness Host emits its durable progress through the daemon event sink.
//! These finite requests return only the domain operation's terminal value.

mod document;
mod plan;
mod session;

use exec_domain::reliability::ServiceError;

use super::support::unsupported;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(crate) fn supports(name: &str) -> bool {
    matches!(
        name,
        "document_harness_session_close"
            | "document_harness_session_create"
            | "document_harness_session_send"
            | "harness_session_close"
            | "harness_session_create"
            | "harness_session_interrupt"
            | "harness_session_invoke_command"
            | "harness_session_respond"
            | "harness_session_resume"
            | "harness_session_send"
            | "plan_harness_session_close"
            | "plan_harness_session_create"
            | "plan_harness_session_interrupt"
            | "plan_harness_session_send"
    )
}

pub(crate) fn dispatch_stream(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = context.principal.user_id.clone();
    match name {
        "document_harness_session_close"
        | "document_harness_session_create"
        | "document_harness_session_send" => document::dispatch(services, user_id, name, payload),
        "harness_session_close"
        | "harness_session_create"
        | "harness_session_interrupt"
        | "harness_session_invoke_command"
        | "harness_session_respond"
        | "harness_session_resume"
        | "harness_session_send" => {
            session::dispatch(services, context.principal.clone(), name, payload)
        }
        "plan_harness_session_close"
        | "plan_harness_session_create"
        | "plan_harness_session_interrupt"
        | "plan_harness_session_send" => plan::dispatch(services, user_id, name, payload),
        other => Err(unsupported(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::supports;

    #[test]
    fn exposes_exactly_the_harness_stream_inventory() {
        let names = [
            "document_harness_session_close",
            "document_harness_session_create",
            "document_harness_session_send",
            "harness_session_close",
            "harness_session_create",
            "harness_session_interrupt",
            "harness_session_invoke_command",
            "harness_session_respond",
            "harness_session_resume",
            "harness_session_send",
            "plan_harness_session_close",
            "plan_harness_session_create",
            "plan_harness_session_interrupt",
            "plan_harness_session_send",
        ];
        assert!(names.iter().all(|name| supports(name)));
        assert!(!supports("harness_inventory"));
        assert!(!supports("pty_create"));
    }
}
