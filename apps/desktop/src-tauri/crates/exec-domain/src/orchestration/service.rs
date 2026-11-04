//! The orchestration service: what the tools and the Console call.
//!
//! Each operation is one ledger transaction followed by a wake of whoever it
//! concerns, never the other way round, so a woken agent always finds the change.

use std::sync::Arc;
use std::time::{Duration, Instant};

mod catalog;
mod delegate;
mod fallback;
mod finalize;
mod lease;
mod personal;
mod personal_browser;
mod personal_owner;
mod ports;
mod promote;
mod report;
mod sources;
mod status;
mod stop;

pub use catalog::{Catalog, CatalogAdhoc, CatalogAgent, CatalogRole, CatalogSwarm};
pub use delegate::DelegateRequest;
pub use finalize::{Ending, Finalized};
pub use personal_browser::{safe_address, ReceiptOwner, SavedBrowserPage, TaskBrowserPages};
pub use personal_owner::PersonalOwner;
pub use ports::{AgentRuntime, PromoteFiles, SwarmWorktrees};
pub use promote::Promoted;
pub use sources::{DelegationSettings, DelegationSources};

use super::message::{MessageKind, SenderKind};
use super::notifier::{Canceller, Notifier, Woken};
use super::outgoing::Outgoing;
use super::refusal::ServiceRefusal;
use crate::store::orchestration::{
    agent_for_conversation, Delivered, Peek, PersonSend, SendReceipt,
};
use crate::store::Store;

pub const WAIT_MIN_MS: u64 = 1_000;
pub const WAIT_MAX_MS: u64 = 30_000;
pub const WAIT_DEFAULT_MS: u64 = 20_000;
/// How many waiting messages a wait describes.
const SUMMARY_LIMIT: usize = 12;

#[derive(Debug, Clone, Default)]
pub struct WaitRequest {
    pub timeout_ms: Option<u64>,
    /// Wake only for these kinds. A message from a person always wakes.
    pub kinds: Option<Vec<MessageKind>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitReason {
    Message,
    Timeout,
    UserInput,
    Closing,
}

impl WaitReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::Timeout => "timeout",
            Self::UserInput => "user_input",
            Self::Closing => "closing",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitEntry {
    pub id: String,
    pub from: String,
    pub kind: MessageKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitResult {
    pub ready: bool,
    pub reason: WaitReason,
    pub unread: i64,
    pub summary: Vec<WaitEntry>,
}

/// What the service asks of its surroundings, each behind a port.
#[derive(Clone)]
pub struct Ports {
    pub sources: Arc<dyn DelegationSources>,
    pub runtime: Arc<dyn AgentRuntime>,
    pub worktrees: Arc<dyn SwarmWorktrees>,
}

#[derive(Clone)]
pub struct OrchestrationService {
    store: Arc<Store>,
    notifier: Arc<Notifier>,
    ports: Ports,
}

impl OrchestrationService {
    pub fn new(store: Arc<Store>, ports: Ports) -> Self {
        Self {
            store,
            notifier: Arc::new(Notifier::default()),
            ports,
        }
    }

    /// Send as the agent behind `conversation_id`, then wake the agents it reached.
    ///
    /// An isolated worker's result carries the commit of its end state. When the caller
    /// brings none, Exec commits the worker's worktree here, so the worker only has to say it is done.
    pub fn send(
        &self,
        conversation_id: &str,
        outgoing: &Outgoing,
        result_commit_sha: Option<&str>,
        now_ms: i64,
    ) -> Result<SendReceipt, ServiceRefusal> {
        self.send_with_source(
            conversation_id,
            outgoing,
            result_commit_sha,
            super::message::ResultSource::Reported,
            now_ms,
        )
    }

    /// Send as the person who owns the Run, then wake the agent it reached.
    pub fn person_send(
        &self,
        user_id: &str,
        send: &PersonSend,
        now_ms: i64,
    ) -> Result<Delivered, ServiceRefusal> {
        let delivered = self
            .store
            .orchestration_person_send(user_id, send, now_ms)?;
        if !delivered.replayed {
            self.notifier
                .notify(&[delivered.message.to_worker_id.as_str()]);
            self.ports.runtime.wake_engine();
        }
        Ok(delivered)
    }

    /// Synchronously settle any `settling` workers before a gate check.
    pub fn settle_workers(&self) {
        self.ports.runtime.settle_workers();
    }

    /// Wake the orchestration engine to launch admitted workers or deliver messages.
    pub fn wake_engine(&self) {
        self.ports.runtime.wake_engine();
    }

    /// The commit of the end state of the worktree the agent works in, when that is its own
    /// isolated one and the agent can still finish. Nothing for any other agent.
    fn snapshot_for(&self, conversation_id: &str) -> Result<Option<String>, ServiceRefusal> {
        let Some(peek) = self.store.orchestration_peek(conversation_id)? else {
            return Ok(None);
        };
        if !peek.live {
            return Ok(None);
        }
        let Some(facts) = self.store.orchestration_worktree(&peek.worker_id)? else {
            return Ok(None);
        };
        let Some(worktree) = facts.worktree_path.as_deref() else {
            return Ok(None);
        };
        self.ports
            .worktrees
            .snapshot(&facts.path, worktree)
            .map(Some)
    }

    /// Wake whoever waits for `worker_ids`, for a message the engine wrote itself.
    pub fn wake(&self, worker_ids: &[&str]) {
        self.notifier.notify(worker_ids);
    }

    /// Whether `conversation_id` is the agent with no parent: the chat a person opened.
    ///
    /// What the ledger cannot answer is not top-level, so the caller keeps its default.
    pub fn is_top_level(&self, conversation_id: &str) -> bool {
        let Ok(connection) = self.store.lock_connection() else {
            return false;
        };
        agent_for_conversation(&connection, conversation_id)
            .ok()
            .flatten()
            .is_some_and(|agent| agent.parent_worker_id.is_none())
    }

    /// How many messages wait unread for the agent behind `conversation_id`.
    pub fn unread(&self, conversation_id: &str) -> Option<u64> {
        let peek = self.store.orchestration_peek(conversation_id).ok()??;
        u64::try_from(peek.unread).ok()
    }

    /// Park until a message worth waking for arrives, the call is cancelled, or the time is up.
    ///
    /// `parked` receives a handle that ends this wait from another thread. It is
    /// called once, before the wait begins. Callers must retain cancellation
    /// received before registration and apply it to this handle.
    pub fn wait(
        &self,
        conversation_id: &str,
        request: &WaitRequest,
        parked: impl FnOnce(Canceller),
    ) -> Result<WaitResult, ServiceRefusal> {
        let timeout = request.timeout_ms.unwrap_or(WAIT_DEFAULT_MS);
        if !(WAIT_MIN_MS..=WAIT_MAX_MS).contains(&timeout) {
            return Err(ServiceRefusal::invalid_argument("timeoutMs"));
        }
        let deadline = Instant::now() + Duration::from_millis(timeout);
        let first = self.peek(conversation_id, request)?;
        let waiter = self.notifier.waiter(&first.worker_id);
        parked(waiter.canceller());
        loop {
            // Look after registering and before sleeping, so nothing slips between.
            let peek = self.peek(conversation_id, request)?;
            if let Some(done) = decide(&peek, request) {
                return Ok(done);
            }
            match waiter.wait(deadline) {
                Woken::Notified => {}
                Woken::TimedOut => return Ok(result(WaitReason::Timeout, false, &peek, &[])),
                Woken::Cancelled => return Ok(result(WaitReason::Closing, false, &peek, &[])),
            }
        }
    }

    fn peek(&self, conversation_id: &str, request: &WaitRequest) -> Result<Peek, ServiceRefusal> {
        self.store
            .orchestration_peek_for_wait(conversation_id, request.kinds.as_deref())?
            .ok_or_else(|| ServiceRefusal::new("not_found"))
    }
}

/// The answer if the agent already has a reason to stop waiting.
fn decide(peek: &Peek, request: &WaitRequest) -> Option<WaitResult> {
    if !peek.live {
        return Some(result(WaitReason::Closing, true, peek, &[]));
    }
    let wanted: Vec<_> = peek
        .entries
        .iter()
        .filter(|entry| {
            entry.from_kind == SenderKind::User
                || request
                    .kinds
                    .as_ref()
                    .is_none_or(|kinds| kinds.contains(&entry.kind))
        })
        .collect();
    if wanted.is_empty() {
        return None;
    }
    let from_person = wanted.iter().any(|e| e.from_kind == SenderKind::User);
    let reason = if from_person {
        WaitReason::UserInput
    } else {
        WaitReason::Message
    };
    let entries: Vec<_> = wanted.into_iter().cloned().collect();
    Some(result(reason, true, peek, &entries))
}

fn result(
    reason: WaitReason,
    ready: bool,
    peek: &Peek,
    entries: &[crate::store::orchestration::MessageRow],
) -> WaitResult {
    WaitResult {
        ready,
        reason,
        unread: peek.unread,
        summary: entries
            .iter()
            .take(SUMMARY_LIMIT)
            .map(|entry| WaitEntry {
                id: entry.message_id.clone(),
                from: entry.from_path.clone(),
                kind: entry.kind,
            })
            .collect(),
    }
}
