//! Agent-session catalog, continuation, and local usage operations.
//!
//! The client supplies only repository and session handles. The daemon owns
//! provider paths, catalog rows, launch details, and opaque delivery tickets.

#[path = "agent_sessions/catalog.rs"]
mod catalog;
#[path = "agent_sessions/handoff_export.rs"]
mod handoff_export;
#[path = "agent_sessions/resume.rs"]
mod resume;
#[path = "agent_sessions/source_path.rs"]
mod source_path;
#[path = "agent_sessions/usage.rs"]
mod usage;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "agent_session_catalog_page"
            | "agent_session_catalog_refresh"
            | "coding_harness_usage_report"
            | "agent_session_resume"
            | "agent_session_continue"
            | "agent_session_get_source_path"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = &context.principal.user_id;
    match name {
        "agent_session_catalog_page" => {
            let args: CatalogPageArgs = decode(payload)?;
            to_json(&catalog::page(
                services,
                user_id,
                args.repository_id,
                args.cursor,
                args.limit,
            )?)
        }
        "agent_session_catalog_refresh" => {
            let args: CatalogRefreshArgs = decode(payload)?;
            to_json(&catalog::refresh(
                services,
                user_id,
                args.repository_id,
                args.thread_id,
                args.limit,
            )?)
        }
        "coding_harness_usage_report" => {
            let args: UsageArgs = decode(payload)?;
            to_json(&usage::report(
                services,
                user_id,
                args.repository_id,
                args.lookback_days,
            )?)
        }
        "agent_session_resume" => {
            let args: ResumeArgs = decode(payload)?;
            to_json(&resume::session(
                services,
                user_id,
                args.repository_id,
                args.session_id,
                args.thread_id,
            )?)
        }
        "agent_session_continue" => {
            let args: ContinueArgs = decode(payload)?;
            to_json(&resume::continue_session(services, user_id, args)?)
        }
        "agent_session_get_source_path" => {
            let args: SourcePathArgs = decode(payload)?;
            to_json(&source_path::source_path(
                services,
                user_id,
                args.repository_id,
                args.session_id,
                args.thread_id,
            )?)
        }
        other => Err(unsupported(other)),
    }
}

#[derive(Deserialize)]
struct SourcePathArgs {
    repository_id: String,
    session_id: String,
    thread_id: Option<String>,
}

#[derive(Deserialize)]
struct CatalogPageArgs {
    repository_id: String,
    cursor: Option<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct CatalogRefreshArgs {
    repository_id: String,
    thread_id: Option<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct UsageArgs {
    repository_id: Option<String>,
    lookback_days: Option<u16>,
}

#[derive(Deserialize)]
struct ResumeArgs {
    repository_id: String,
    session_id: String,
    thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct ContinueArgs {
    repository_id: String,
    session_id: String,
    destination_agent_id: String,
    thread_id: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::supports;

    #[test]
    fn exposes_only_the_agent_session_inventory() {
        assert!(supports("agent_session_catalog_page"));
        assert!(supports("agent_session_continue"));
        assert!(supports("agent_session_get_source_path"));
        assert!(!supports("pty_create_agent_session"));
    }

    /// Dispatch support is not enough: the wire protocol must also accept the
    /// name, or the daemon drops the request and the caller waits until timeout.
    #[test]
    fn the_wire_protocol_accepts_get_source_path() {
        let frame = serde_json::json!({
            "t": "request",
            "correlation_id": "c1",
            "version": exec_protocol::EXEC_PROTOCOL_VERSION,
            "deadline_ms": 1000,
            "idempotency_key": "k1",
            "operation": { "name": "agent_session_get_source_path", "payload": null },
        });
        let parsed: Result<exec_protocol::UnaryRequest, _> = serde_json::from_value(frame);
        assert!(parsed.is_ok(), "{:?}", parsed.err());
    }
}
