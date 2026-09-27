//! The Exec app's agent tools, attached over its native daemon connection.
//!
//! ```text
//!   app ── ToolCatalog ──▶ execd: register provider "app" with the hub
//!   hub ── call ─▶ AppLink ── ToolCall ──▶ app runs it ── ToolResult ──▶ AppLink ─▶ hub
//!   hub ── session ended ─▶ AppLink ── ToolSessionEnded ──▶ app releases that session
//!   app disconnects ─▶ unregister; its in-flight calls end provider_unavailable
//! ```
//!
//! Only the native shell connection may attach (the same trust as shell
//! effects). A reconnecting app replaces its previous registration.

use std::collections::HashMap;
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use exec_mcp_hub::{Hub, Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome};

use crate::wire::ServerTransportFrame;

const PROVIDER_ID: &str = "app";
/// A catalog larger than this is refused as malformed.
const MAX_TOOLS: usize = 128;

/// The bounded route from execd to the app's connection.
pub(crate) trait AppChannel: Send + Sync {
    /// Queue a frame without waiting. `false` when the queue is full or gone.
    fn send(&self, frame: ServerTransportFrame) -> bool;

    /// Queue a terminal release signal without waiting. A full terminal path
    /// closes the app connection so the shell reconciles every session.
    fn send_session_ended(&self, session: String) -> bool;
}

/// Which app connection currently owns the app's tools.
pub struct AppTools {
    hub: Arc<Hub>,
    current: Mutex<Option<Attached>>,
}

struct Attached {
    link: Arc<AppLink>,
    /// The exact instance registered with the hub, for unregistering it.
    registered: Arc<dyn Provider>,
}

impl AppTools {
    pub fn new(hub: Arc<Hub>) -> Arc<Self> {
        Arc::new(Self {
            hub,
            current: Mutex::new(None),
        })
    }

    pub(crate) fn attach(
        &self,
        connection_id: &str,
        channel: Arc<dyn AppChannel>,
        tools: Vec<ToolDescriptor>,
        instructions: Option<String>,
    ) {
        if tools.len() > MAX_TOOLS {
            eprintln!("[execd] agent tools: refused an oversized catalog from the app");
            return;
        }
        let link = Arc::new(AppLink {
            connection_id: connection_id.to_owned(),
            channel,
            tools,
            instructions,
            pending: Mutex::new(Pending {
                open: true,
                calls: HashMap::new(),
            }),
        });
        let registered: Arc<dyn Provider> = link.clone();
        let mut current = lock(&self.current);
        if let Err(error) = self.hub.registry().register(registered.clone()) {
            eprintln!("[execd] agent tools: refused the app's catalog: {error}");
            return;
        }
        if let Some(previous) = current.replace(Attached { link, registered }) {
            previous.link.close();
        }
    }

    pub(crate) fn settle(&self, connection_id: &str, call_id: &str, outcome: ToolOutcome) {
        let link = lock(&self.current)
            .as_ref()
            .filter(|attached| attached.link.connection_id == connection_id)
            .map(|attached| attached.link.clone());
        if let Some(link) = link {
            link.settle(call_id, outcome);
        }
    }

    pub(crate) fn detach(&self, connection_id: &str) {
        let mut current = lock(&self.current);
        if current
            .as_ref()
            .is_some_and(|attached| attached.link.connection_id == connection_id)
        {
            if let Some(attached) = current.take() {
                self.hub.registry().unregister(&attached.registered);
                attached.link.close();
            }
        }
    }
}

/// One app connection, as a hub provider.
struct AppLink {
    connection_id: String,
    channel: Arc<dyn AppChannel>,
    tools: Vec<ToolDescriptor>,
    instructions: Option<String>,
    pending: Mutex<Pending>,
}

/// `open` and `calls` change under one lock, so a call is either registered
/// before `close` (and fails with it) or refused. Never left waiting.
struct Pending {
    open: bool,
    calls: HashMap<String, SyncSender<ToolOutcome>>,
}

impl AppLink {
    fn settle(&self, call_id: &str, outcome: ToolOutcome) {
        if let Some(waiter) = lock(&self.pending).calls.remove(call_id) {
            let _ = waiter.send(outcome);
        }
    }

    /// Fail every waiting call: dropping its sender wakes it as closed.
    fn close(&self) {
        let mut pending = lock(&self.pending);
        pending.open = false;
        pending.calls.clear();
    }

    fn forget(&self, call_id: &str) {
        lock(&self.pending).calls.remove(call_id);
    }
}

impl Provider for AppLink {
    fn id(&self) -> &str {
        PROVIDER_ID
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        self.tools.clone()
    }

    fn instructions(&self) -> Option<String> {
        self.instructions.clone()
    }

    fn call(&self, call: ToolCall) -> ToolOutcome {
        let remaining = call.deadline.saturating_duration_since(Instant::now());
        let (waiter, outcome) = mpsc::sync_channel(1);
        {
            let mut pending = lock(&self.pending);
            if !pending.open {
                return Err(app_closed());
            }
            pending.calls.insert(call.call_id.clone(), waiter);
        }
        let frame = ServerTransportFrame::ToolCall {
            call_id: call.call_id.clone(),
            session: call.session,
            tool: call.tool,
            arguments: call.arguments,
            timeout_ms: u64::try_from(remaining.as_millis()).unwrap_or(u64::MAX),
        };
        if !self.channel.send(frame) {
            self.forget(&call.call_id);
            return Err(ToolError::new(
                ErrorCode::Busy,
                "The Exec app is busy. Try again shortly.",
            ));
        }
        match outcome.recv_timeout(remaining) {
            Ok(outcome) => outcome,
            Err(RecvTimeoutError::Timeout) => {
                self.forget(&call.call_id);
                Err(ToolError::new(
                    ErrorCode::Timeout,
                    "The Exec app did not finish in time.",
                ))
            }
            Err(RecvTimeoutError::Disconnected) => Err(app_closed()),
        }
    }

    /// The app has no way to stop a running browser action; forgetting the
    /// call makes its late result harmless.
    fn cancel(&self, call_id: &str) {
        self.forget(call_id);
    }

    /// Terminal session release uses the dedicated bounded path. If that path
    /// cannot admit the frame, its connection closes and the app reconciles
    /// every agent session it owns.
    fn session_ended(&self, session: &str) {
        let _ = self.channel.send_session_ended(session.to_owned());
    }
}

fn app_closed() -> ToolError {
    ToolError::new(
        ErrorCode::ProviderUnavailable,
        "The Exec app is not open. Open Exec, then try again.",
    )
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
#[path = "app_tests.rs"]
mod tests;
