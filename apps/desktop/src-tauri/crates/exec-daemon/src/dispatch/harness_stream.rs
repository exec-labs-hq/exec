//! Connection-streamed Harness Host session operations.
//!
//! The Harness Host emits its durable progress through the daemon event sink.
//! These finite requests return only the domain operation's terminal value.

mod document;
mod session;

use exec_domain::reliability::ServiceError;

use super::support::unsupported;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(crate) fn supports(name: &str) -> bool {
    matches!(
        name,
        "document_harness_session_close"
            | "document_harness_session_respond"
            | "document_harness_session_create"
            | "document_harness_session_send"
            | "harness_session_close"
            | "harness_session_create"
            | "harness_session_interrupt"
            | "harness_session_invoke_command"
            | "harness_session_respond"
            | "harness_session_resume"
            | "harness_session_send"
            | "harness_session_steer"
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
        | "document_harness_session_respond"
        | "document_harness_session_create"
        | "document_harness_session_send" => document::dispatch(services, user_id, name, payload),
        "harness_session_close"
        | "harness_session_create"
        | "harness_session_interrupt"
        | "harness_session_invoke_command"
        | "harness_session_respond"
        | "harness_session_resume"
        | "harness_session_send"
        | "harness_session_steer" => {
            use exec_domain::auth_session::AuthSessionPort;
            let caller = if services
                .session
                .principal_for(&context.subscriber_id)
                .as_ref()
                == Some(&context.principal)
            {
                services
                    .accounts
                    .require(&context.principal.user_id)
                    .ok()
                    .map(|lease| {
                        let session = services.session.clone();
                        let accounts = services.accounts.clone();
                        let principal = context.principal.clone();
                        let subscriber = context.subscriber_id.clone();
                        exec_domain::harness_host::runtime::UserMcpCaller::new(move || {
                            session.principal_for(&subscriber).as_ref() == Some(&principal)
                                && accounts.validate(&lease).is_ok()
                        })
                    })
            } else {
                None
            };
            session::dispatch(services, context.principal.clone(), name, payload, caller)
        }
        other => Err(unsupported(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::supports;

    #[test]
    fn document_decisions_have_a_response_route() {
        assert!(supports("document_harness_session_respond"));
    }

    #[test]
    fn exposes_exactly_the_harness_stream_inventory() {
        let names = [
            "document_harness_session_close",
            "document_harness_session_respond",
            "document_harness_session_create",
            "document_harness_session_send",
            "harness_session_close",
            "harness_session_create",
            "harness_session_interrupt",
            "harness_session_invoke_command",
            "harness_session_respond",
            "harness_session_resume",
            "harness_session_send",
            "harness_session_steer",
        ];
        assert!(names.iter().all(|name| supports(name)));
        assert!(!supports("harness_inventory"));
        assert!(!supports("pty_create"));
    }
}
