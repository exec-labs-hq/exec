//! What a tool provider implements.

use std::sync::{atomic::AtomicBool, Arc};
use std::time::Instant;

use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};

use crate::authority::{CanvasScope, ConversationScope};
use serde_json::Value;

/// Who is calling. The listener that accepted the session decides this.
///
/// Policy matches on it exhaustively, so a new kind of caller cannot reach a
/// tool until someone decides what it may call.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Principal {
    /// A process of the same OS user, proven by the socket's peer credentials.
    /// It sees only the tools that name no scope.
    LocalUser,
    /// One conversation, proven by the capability its process was started with.
    Conversation(ConversationScope),
    /// One coding terminal admitted by Exec's native launch path.
    Terminal(crate::TerminalScope),
    /// One fixed Canvas turn; it can use only the curated Canvas tools.
    Canvas(CanvasScope),
    /// One human-approved local connection, bound to an exact checkout.
    ExternalClient(crate::ExternalScope),
}

/// One routed tool call.
#[derive(Clone, Debug)]
pub struct ToolCall {
    /// Unique per hub process; the handle `Provider::cancel` receives.
    pub call_id: String,
    /// The agent session that made the call: unique per hub process and fixed
    /// for the session's life. Per-session state (an agent's own browser tabs)
    /// is keyed on it and released by `Provider::session_ended`.
    pub session: String,
    pub tool: String,
    /// Who is calling, so a tool derives its subject from this and never from arguments.
    pub principal: Principal,
    /// Always a JSON object.
    pub arguments: Value,
    /// The hub answers `timeout` at this instant whether or not `call` has
    /// returned. A provider should stop work by then; its result is dropped.
    pub deadline: Instant,
}

/// Owns a group of tools.
///
/// `call` blocks and runs on a hub worker thread, never on a socket reader.
/// A provider that runs past the deadline keeps its global capacity until it
/// returns, so a stuck provider degrades to `busy` instead of piling up work.
pub trait Provider: Send + Sync {
    /// Stable id, e.g. `"app"`. Registering the same id again replaces it.
    fn id(&self) -> &str;

    /// The tools this provider owns, read once at registration.
    fn catalog(&self) -> Vec<ToolDescriptor>;

    /// Guidance merged into the `initialize` instructions every agent reads.
    fn instructions(&self) -> Option<String> {
        None
    }

    /// Guidance for one caller, when it differs by who is calling. Defaults to the
    /// same guidance for everyone.
    fn instructions_for(&self, _principal: &Principal) -> Option<String> {
        self.instructions()
    }

    fn call(&self, call: ToolCall) -> ToolOutcome;

    /// The hub's cancellation state survives cancellation before provider entry.
    /// Providers that register cancellable work must check it after registration.
    fn call_with_cancellation(&self, call: ToolCall, _cancelled: Arc<AtomicBool>) -> ToolOutcome {
        self.call(call)
    }

    /// The agent cancelled `call_id` or its deadline passed. Best effort.
    fn cancel(&self, _call_id: &str) {}

    /// `session` started with an optional authenticated project id and workspace path.
    fn session_started(
        &self,
        _session: &str,
        _project_id: Option<&str>,
        _workspace_path: Option<&str>,
        _harness_id: Option<&str>,
    ) {
    }

    /// `session` ended; it makes no further calls. Runs on the session's own
    /// thread as it finishes, so it must only enqueue, never block.
    fn session_ended(&self, _session: &str) {}
}
