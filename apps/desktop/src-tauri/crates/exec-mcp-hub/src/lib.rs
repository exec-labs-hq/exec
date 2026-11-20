//! The Exec MCP hub.
//!
//! ```text
//!   listener (unix socket today) ──▶ Hub::serve(session) ──▶ Registry ──▶ Provider
//! ```
//!
//! The hub owns sessions, routing, admission, and deadlines, and nothing
//! else: tools belong to providers, and bytes belong to whichever listener
//! accepted the session. It opens no socket and knows no domain, so the same
//! engine serves any listener and any provider.

mod admission;
mod authority;
mod decorator;
mod dispatch;
mod dispatch_policy;
mod external;
mod limits;
mod outbox;
mod provider;
mod registry;
mod session;
mod session_hello;
mod session_initialize;
mod terminal;
pub use terminal::TerminalScope;

#[cfg(test)]
mod tests;

use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};

use exec_mcp_protocol::limits::MAX_SESSIONS;

pub use authority::{CanvasScope, CapabilityAuthority, ConversationScope, OrchestrationAccess};
pub use external::ExternalScope;
pub use provider::{Principal, Provider, ToolCall};
pub use registry::{Registry, SessionMetadata};

pub struct Hub {
    registry: Arc<Registry>,
    gate: Arc<limits::Gate>,
    seats: Arc<AtomicUsize>,
    authority: RwLock<Option<Arc<dyn CapabilityAuthority>>>,
}

impl Hub {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            registry: Arc::new(Registry::default()),
            gate: Arc::new(limits::Gate::default()),
            seats: Arc::new(AtomicUsize::new(0)),
            authority: RwLock::new(None),
        })
    }

    /// Let sessions prove which conversation they are. Without an authority a
    /// hello that carries a token is refused, never ignored.
    pub fn set_authority(&self, authority: Arc<dyn CapabilityAuthority>) {
        *self
            .authority
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(authority);
    }

    pub(crate) fn authority(&self) -> Option<Arc<dyn CapabilityAuthority>> {
        self.authority
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Whether `principal` is still authorized by this hub's current authority.
    ///
    /// Repeats the check `Calls::still_authorized` makes for each call, so a
    /// retained native call can be rechecked without exposing the authority
    /// handle. LocalUser needs none; a scoped principal fails closed when no
    /// authority is installed.
    pub fn authorizes(&self, principal: &Principal) -> bool {
        dispatch_policy::authorized(principal, self.authority().as_deref())
    }

    /// A native listener has verified that the relay's immediate parent owns this process id.
    pub fn terminal_for_process(&self, process_id: u32) -> Option<Principal> {
        let owner = self.authority()?;
        let scope = owner.terminal_for_process(process_id)?;
        owner
            .still_valid_terminal(&scope)
            .then_some(Principal::Terminal(scope))
    }

    /// Retained native work rechecks the original tool, including inherited ceilings.
    pub fn authorizes_tool(&self, principal: &Principal, name: &str) -> bool {
        self.registry.resolve(name).is_some_and(|(_, tool)| {
            dispatch_policy::permits_with_authority(principal, &tool, self.authority().as_deref())
        })
    }

    pub fn permits_canvas_extension(
        &self,
        principal: &Principal,
        name: &str,
        arguments: &serde_json::Value,
    ) -> bool {
        dispatch_policy::permits_canvas_extension(
            principal,
            name,
            arguments,
            self.authority().as_deref(),
        )
    }

    pub fn external_policy_for(
        &self,
        principal: &Principal,
    ) -> Option<exec_mcp_protocol::external::ExternalPolicy> {
        match principal {
            Principal::ExternalClient(scope) => Some(scope.policy.clone()),
            Principal::Conversation(scope) => self
                .authority()
                .and_then(|owner| owner.external_policy_for_conversation(scope)),
            Principal::LocalUser | Principal::Canvas(_) | Principal::Terminal(_) => None,
        }
    }

    /// After a durable fence, retire native resources before the approval reply.
    /// The socket owner separately observes the fence and cancels its calls.
    pub fn retire_external_session(&self, session_id: &str) {
        self.registry.external_session_ended(session_id);
    }

    pub fn registry(&self) -> &Arc<Registry> {
        &self.registry
    }

    /// Serve one session on the calling thread until the peer leaves, the
    /// session is closed, or `stopping()` returns true.
    ///
    /// `reader` should have a short read timeout: the loop checks `stopping`
    /// between reads. `close` must end the session's I/O (shut the socket
    /// down); the hub calls it once, when the session ends or stalls.
    pub fn serve<R, W, C>(
        &self,
        reader: R,
        writer: W,
        close: C,
        principal: Principal,
        stopping: &dyn Fn() -> bool,
    ) -> io::Result<()>
    where
        R: Read,
        W: Write + Send + 'static,
        C: Fn() + Send + Sync + 'static,
    {
        session::serve(
            self,
            reader,
            writer,
            Box::new(close),
            principal,
            stopping,
            None,
        )
    }

    /// Native OS discovery is lazy: authenticated hellos never wait for terminal admission.
    pub fn serve_with_native<
        R: Read,
        W: Write + Send + 'static,
        C: Fn() + Send + Sync + 'static,
    >(
        &self,
        reader: R,
        writer: W,
        close: C,
        stopping: &dyn Fn() -> bool,
        native: &dyn Fn() -> Option<Principal>,
    ) -> io::Result<()> {
        session::serve(
            self,
            reader,
            writer,
            Box::new(close),
            Principal::LocalUser,
            stopping,
            Some(native),
        )
    }

    fn take_seat(&self) -> Option<Seat> {
        self.seats
            .try_update(Ordering::AcqRel, Ordering::Acquire, |taken| {
                (taken < MAX_SESSIONS).then_some(taken + 1)
            })
            .ok()?;
        Some(Seat(self.seats.clone()))
    }
}

/// One of `MAX_SESSIONS`, released when the session ends.
struct Seat(Arc<AtomicUsize>);

impl Drop for Seat {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}
