//! Connection-neutral state shared by the local and test-remote listeners.

use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::Arc;
use std::time::Duration;

#[cfg(feature = "remote-test-harness")]
use exec_domain::VerifiedPrincipal;
use exec_protocol::generated::StreamRequest;
use exec_protocol::UnaryRequest;

use crate::capabilities::SessionControl;
use crate::delegation::DelegatedActor;
use crate::services::Services;
use crate::supervise::Shutdown;
use crate::transport::stream::StreamRequests;
use crate::wire::{WirePrincipal, WireShellEffect};

/// The small framing surface a listener supplies after it has accepted a
/// connection. Domain dispatch deliberately cannot see the socket type.
pub(crate) trait ConnectionIo: Send {
    fn set_read_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()>;
    fn set_write_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()>;
    fn read_value(&mut self) -> io::Result<Option<serde_json::Value>>;
    fn write_value(&mut self, value: &serde_json::Value) -> io::Result<()>;
}

pub(super) enum OutboundFrame {
    Control(serde_json::Value),
    Unary(exec_protocol::UnaryResponse),
    Event(crate::wire::WireEventFrame),
}

pub(super) struct ConnectionControls {
    pub(super) controls: SyncSender<OutboundFrame>,
    pub(super) session_ends: SyncSender<OutboundFrame>,
    pub(super) terminal_delivery_failed: Arc<AtomicBool>,
}

impl SessionControl for ConnectionControls {
    fn request_credential(
        &self,
        request_id: String,
        session_epoch: u64,
        min_validity_ms: i64,
    ) -> bool {
        let frame = crate::wire::ServerTransportFrame::CredentialRequest {
            request_id,
            session_epoch,
            min_validity_ms,
        };
        serde_json::to_value(frame).ok().is_some_and(|frame| {
            self.controls
                .try_send(OutboundFrame::Control(frame))
                .is_ok()
        })
    }

    fn request_shell_effect(
        &self,
        request_id: String,
        session_epoch: u64,
        effect: WireShellEffect,
    ) -> bool {
        let frame = crate::wire::ServerTransportFrame::ShellEffectRequest {
            request_id,
            session_epoch,
            effect,
        };
        serde_json::to_value(frame).ok().is_some_and(|frame| {
            self.controls
                .try_send(OutboundFrame::Control(frame))
                .is_ok()
        })
    }
}

/// Agent tool calls ride the same bounded control queue as other replies.
impl crate::mcp::AppChannel for ConnectionControls {
    fn send(&self, frame: crate::wire::ServerTransportFrame) -> bool {
        serde_json::to_value(frame).ok().is_some_and(|frame| {
            self.controls
                .try_send(OutboundFrame::Control(frame))
                .is_ok()
        })
    }

    fn send_session_ended(&self, session: String) -> bool {
        let frame =
            serde_json::to_value(crate::wire::ServerTransportFrame::ToolSessionEnded { session });
        let sent = frame.ok().is_some_and(|frame| {
            self.session_ends
                .try_send(OutboundFrame::Control(frame))
                .is_ok()
        });
        if !sent {
            // The writer will tear down this connection on its next bounded
            // poll. The shell then releases every session scoped to it.
            self.terminal_delivery_failed.store(true, Ordering::Release);
        }
        sent
    }
}

#[derive(Clone)]
pub(crate) enum ConnectionAccess {
    Shell,
    Delegated(Box<DelegatedActor>),
}

#[derive(Clone)]
pub(crate) enum PrincipalSource {
    /// The user-only local channel may receive session changes after auth.
    LocalSession,
    /// The remote test bearer establishes this principal once at authentication.
    #[cfg(feature = "remote-test-harness")]
    Authenticated(VerifiedPrincipal),
}

/// Verified connection metadata. No request body can replace these fields.
pub(crate) struct AuthenticatedConnection {
    /// Unique wire identity for this physical connection. It is distinct from
    /// `subscriber_id`, which may survive a remote test reconnect.
    pub(crate) connection_id: String,
    pub(crate) access: ConnectionAccess,
    pub(crate) principal: PrincipalSource,
    pub(crate) initial_local_principal: Option<WirePrincipal>,
    pub(crate) session_epoch: u64,
    /// Server-derived event-owner key. It is a random connection id locally
    /// and an opaque, bearer-bound lease in the test remote harness.
    pub(crate) subscriber_id: String,
    /// Only the local native shell may publish Clerk changes or answer daemon
    /// requests for native credentials/effects.
    pub(crate) supports_native_session: bool,
    /// Remote test credentials are deny-by-default for operation admission.
    pub(crate) remote_test: bool,
}

pub(super) enum ConnectionRequest {
    Unary(UnaryRequest),
    Stream(StreamRequest),
}

pub(super) struct ConnectionJob {
    pub(super) request: ConnectionRequest,
    pub(super) received_at: std::time::Instant,
    pub(super) connection_id: String,
    pub(super) subscriber_id: String,
    pub(super) access: ConnectionAccess,
    pub(super) principal: PrincipalSource,
    pub(super) remote_test: bool,
}

/// Immutable inputs used while receiving frames on one authenticated link.
pub(super) struct FrameContext<'a> {
    pub(super) controls: &'a SyncSender<OutboundFrame>,
    pub(super) session_ends: &'a SyncSender<OutboundFrame>,
    pub(super) terminal_delivery_failed: Arc<AtomicBool>,
    pub(super) jobs: &'a SyncSender<ConnectionJob>,
    pub(super) services: &'a Services,
    pub(super) connection_id: &'a str,
    pub(super) subscriber_id: &'a str,
    pub(super) access: ConnectionAccess,
    pub(super) principal: PrincipalSource,
    pub(super) supports_native_session: bool,
    pub(super) remote_test: bool,
    pub(super) shutdown: &'a Shutdown,
    pub(super) stream_requests: &'a StreamRequests,
}
