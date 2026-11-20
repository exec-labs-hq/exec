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

use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::SyncSender;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use exec_domain::auth_session::AuthSessionPort;
use exec_mcp_hub::{Hub, Provider, Registry, SessionMetadata};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome};

use crate::wire::ServerTransportFrame;
#[path = "app_context.rs"]
mod context;
#[path = "app_provider.rs"]
mod provider;
// [S9 provider] 1/2: crate-only re-export so the native-only daemon operations can name the retained record.
pub(crate) use context::TrustedToolCall;

const PROVIDER_ID: &str = "app";
/// A catalog larger than this is refused as malformed.
const MAX_TOOLS: usize = 128;
/// Tools that start work outliving their own call (contracts 13.9, background job authority).
const BACKGROUND_TOOLS: [&str; 2] = ["canvas_generate_image", "canvas_generate_audio"];
/// The 240-second audio job deadline plus a 10-second margin, from the moment the call settles.
const BACKGROUND_CALL_WINDOW: Duration = Duration::from_secs(250);
/// Most kept calls per app connection; the oldest leaves first.
const MAX_BACKGROUND_CALLS: usize = 64;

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
    accounts: Arc<dyn AuthSessionPort>,
    current: Mutex<Option<Attached>>,
}

struct Attached {
    link: Arc<AppLink>,
    /// The exact instance registered with the hub, for unregistering it.
    registered: Arc<dyn Provider>,
}

impl AppTools {
    pub fn new(hub: Arc<Hub>, accounts: Arc<dyn AuthSessionPort>) -> Arc<Self> {
        Arc::new(Self {
            hub,
            accounts,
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
            accounts: self.accounts.clone(),
            registry: Arc::downgrade(self.hub.registry()),
            tools,
            instructions,
            pending: Mutex::new(Pending {
                open: true,
                calls: HashMap::new(),
                background: VecDeque::new(),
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

    pub(crate) fn trusted_call(
        &self,
        connection_id: &str,
        call_id: &str,
    ) -> Option<TrustedToolCall> {
        self.trusted_call_at(connection_id, call_id, Instant::now())
    }

    /// `trusted_call` at an explicit instant, so the job window is testable without sleeping.
    pub(crate) fn trusted_call_at(
        &self,
        connection_id: &str,
        call_id: &str,
        now: Instant,
    ) -> Option<TrustedToolCall> {
        let link = lock(&self.current)
            .as_ref()
            .filter(|attached| attached.link.connection_id == connection_id)
            .map(|attached| attached.link.clone())?;
        let record = {
            let pending = lock(&link.pending);
            match pending.calls.get(call_id) {
                Some(call) => {
                    (pending.open && call.record.deadline > now).then(|| call.record.clone())?
                }
                None => pending.kept(call_id, now)?,
            }
        };
        link.admits(&record).then_some(record)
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
    accounts: Arc<dyn AuthSessionPort>,
    registry: Weak<Registry>,
    tools: Vec<ToolDescriptor>,
    instructions: Option<String>,
    pending: Mutex<Pending>,
}

/// `open` and `calls` change under one lock, so a call is either registered
/// before `close` (and fails with it) or refused. Never left waiting.
struct Pending {
    open: bool,
    calls: HashMap<String, PendingCall>,
    /// Settled background-tool calls kept for their job, oldest first (contracts 13.9).
    background: VecDeque<KeptCall>,
}

struct KeptCall {
    call_id: String,
    record: TrustedToolCall,
    until: Instant,
}

impl Pending {
    fn kept(&self, call_id: &str, now: Instant) -> Option<TrustedToolCall> {
        self.background
            .iter()
            .find(|kept| kept.call_id == call_id && kept.until > now)
            .map(|kept| kept.record.clone())
    }

    fn keep(&mut self, call_id: &str, record: TrustedToolCall, now: Instant) {
        self.background.retain(|kept| kept.until > now);
        while self.background.len() >= MAX_BACKGROUND_CALLS {
            self.background.pop_front();
        }
        self.background.push_back(KeptCall {
            call_id: call_id.to_owned(),
            record,
            until: now + BACKGROUND_CALL_WINDOW,
        });
    }
}

struct PendingCall {
    record: TrustedToolCall,
    waiter: SyncSender<ToolOutcome>,
}

impl AppLink {
    fn metadata(&self, session: &str) -> Option<SessionMetadata> {
        self.registry.upgrade()?.session_metadata(session)
    }

    fn admits(&self, record: &TrustedToolCall) -> bool {
        match record.session_revision {
            Some(revision) => self
                .metadata(&record.session)
                .is_some_and(|metadata| metadata.revision == revision),
            None => record.context.is_none(),
        }
    }

    fn settle(&self, call_id: &str, outcome: ToolOutcome) {
        let settled = {
            let mut pending = lock(&self.pending);
            let call = pending.calls.remove(call_id);
            if let Some(call) = &call {
                if outcome.is_ok() && BACKGROUND_TOOLS.contains(&call.record.tool.as_str()) {
                    pending.keep(call_id, call.record.clone(), Instant::now());
                }
            }
            call
        };
        if let Some(call) = settled {
            let _ = call.waiter.send(outcome);
        }
    }

    /// Fail every waiting call: dropping its sender wakes it as closed.
    fn close(&self) {
        let mut pending = lock(&self.pending);
        pending.open = false;
        pending.calls.clear();
        pending.background.clear();
    }

    fn forget(&self, call_id: &str) {
        lock(&self.pending).calls.remove(call_id);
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

#[cfg(test)]
#[path = "app_hint_tests.rs"]
mod hint_tests;

#[cfg(test)]
#[path = "app_background_tests.rs"]
mod background_tests;

// Shared fixture for the provider-level tests, declared once for every test module below.
#[cfg(test)]
#[path = "app_hint_test_support.rs"]
mod hint_support;

// Shared synthetic sessions, declared once for every test module below.
#[cfg(test)]
#[path = "app_hint_session_support.rs"]
mod hint_sessions;

// [S9 provider] 2/2: owning daemon-seam tests for authorize_studio_mcp/authorize_studio_worktrees.
#[cfg(test)]
#[path = "app_studio_tests.rs"]
mod studio_tests;
