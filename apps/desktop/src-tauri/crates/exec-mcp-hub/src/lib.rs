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
mod dispatch;
mod limits;
mod outbox;
mod provider;
mod registry;
mod session;
mod session_hello;
mod session_initialize;

#[cfg(test)]
mod tests;

use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};

use exec_mcp_protocol::limits::MAX_SESSIONS;

pub use authority::{CanvasScope, CapabilityAuthority, ConversationScope};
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
        match principal {
            Principal::LocalUser => true,
            Principal::Conversation(scope) => self
                .authority()
                .is_some_and(|authority| authority.still_valid(scope)),
            Principal::Canvas(scope) => self
                .authority()
                .is_some_and(|authority| authority.still_valid_canvas(scope)),
        }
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
        session::serve(self, reader, writer, Box::new(close), principal, stopping)
    }

    fn take_seat(&self) -> Option<Seat> {
        self.seats
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |taken| {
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
