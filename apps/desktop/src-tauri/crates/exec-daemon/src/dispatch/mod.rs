//! Unary operation dispatch.
//!
//! One authorized principal, one named operation, one typed result. The router
//! delegates to a per-area module; each area owns its operations, their typed
//! parameters, and the exact error mapping its desktop command adapter used, so
//! moving an operation behind the wire never changes what a caller sees. An
//! unknown name is a typed `unsupported_operation`, never a panic or a silent
//! success. Voice operations are shell in-process and are never routed here.

mod agent_sessions;
mod artifact_errors;
pub(crate) mod canvas_stream;
mod filesystem;
pub(crate) use filesystem::finish_native_mcp_work;
mod filesystem_effects;
mod git;
mod host_browse;
mod loops;
pub(crate) use loops::write_terminal_run_reports;
mod harness;
mod harness_effects;
pub(crate) mod harness_stream;
mod loops_mcp_grants;
mod mcp_client_config;
mod mcp_client_credentials;
mod mcp_clients;
mod memory;
mod memory_args;
mod memory_candidates;
mod memory_create;
mod memory_scope;
mod memory_sources;
mod notifications;
mod operation;
pub(crate) mod orchestration;
mod oss;
pub(crate) use oss::apply_oss_memory_enabled;
mod plans;
pub(crate) mod pty;
mod pty_user_mcp;
mod remote_tools;
mod repository_navigation;
mod repository_operations;
mod reviews;
mod storage;
mod store;
mod support;
mod tasks;
mod terminal_agents;
mod usage_outbox;
mod user_mcp_servers;
pub(crate) mod voice;
mod workspace_paths;

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use exec_domain::reliability::ServiceError;
use exec_domain::VerifiedPrincipal;

use crate::services::Services;

/// Trusted request metadata supplied only by the authenticated transport.
///
/// A command payload can never choose a subscriber id. Stream-producing work
/// uses this id so its owner events return only to the window that initiated it.
#[derive(Clone)]
pub struct RequestContext {
    pub principal: VerifiedPrincipal,
    pub subscriber_id: String,
    /// Transport cancellation and the instant the request arrived. Internal: never serialized and
    /// never a wire DTO. `None` outside a streamed request.
    pub control: Option<RequestControl>,
}

/// The stream transport's own cancellation flag and the request's received-at instant. `pub` because
/// `tests/regression_memory_project_scope.rs` is an external crate that builds a `RequestContext`.
#[derive(Clone)]
pub struct RequestControl {
    pub cancelled: Arc<AtomicBool>,
    pub received_at: Instant,
}

/// Every area router, tried in order. Each returns `true` from `supports` only
/// for its own operations, so exactly one area handles a given name.
type AreaSupports = fn(&str) -> bool;
type AreaDispatch = fn(
    &Services,
    &RequestContext,
    &str,
    serde_json::Value,
) -> Result<serde_json::Value, ServiceError>;

const AREAS: &[(AreaSupports, AreaDispatch)] = &[
    (agent_sessions::supports, agent_sessions::dispatch),
    (mcp_clients::supports, mcp_clients::dispatch),
    (user_mcp_servers::supports, user_mcp_servers::dispatch),
    (orchestration::supports, orchestration::dispatch),
    (store::supports, store::dispatch),
    (usage_outbox::supports, usage_outbox::dispatch),
    (voice::supports, voice::dispatch),
    (notifications::supports, notifications::dispatch),
    (filesystem::supports, filesystem::dispatch),
    (filesystem_effects::supports, filesystem_effects::dispatch),
    (git::supports, git::dispatch),
    (loops::supports, loops::dispatch),
    (host_browse::supports, host_browse::dispatch),
    (loops_mcp_grants::supports, loops_mcp_grants::dispatch),
    (remote_tools::supports, remote_tools::dispatch),
    (plans::supports, plans::dispatch),
    (reviews::supports, reviews::dispatch),
    (harness::supports, harness::dispatch),
    (harness_effects::supports, harness_effects::dispatch),
    (operation::supports, operation::dispatch),
    (
        repository_operations::supports,
        repository_operations::dispatch,
    ),
    (terminal_agents::supports, terminal_agents::dispatch),
    (storage::supports, storage::dispatch),
    (tasks::supports, tasks::dispatch),
    (workspace_paths::supports, workspace_paths::dispatch),
    (memory::supports, memory::dispatch),
];

/// Dispatches one unary operation to the brain and returns its JSON result.
pub fn dispatch_unary(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    for (supports, dispatch) in AREAS {
        if supports(name) {
            return dispatch(services, context, name, payload);
        }
    }
    Err(support::unsupported(name))
}

/// True for every operation this daemon build can serve. The transport uses it
/// to answer capability probes without executing anything.
pub fn is_supported(name: &str) -> bool {
    AREAS.iter().any(|(supports, _)| supports(name))
}
