//! A reusable client for the daemon's authenticated channels.
//!
//! This is the single client the desktop shell (M7) and the agent CLI (M8) both
//! use, so the connect, handshake, and call contract lives here rather than
//! being forked per caller. It speaks the exact frames the transport listener
//! serves: a transport auth handshake, then Lane A unary calls and Lane B events
//! multiplexed over one pipe. The client owns none of the brain; it only carries
//! JSON payloads and reconstructs typed results at the call site.

mod call;
mod connect;
mod pending;
#[cfg(feature = "remote-test-harness")]
mod remote;
mod stream;
mod teardown;
mod tools;

use std::io::{BufReader, BufWriter, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::sync::atomic::AtomicU64;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use exec_protocol::TerminalError;

use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};

use crate::wire::{WireCredential, WireShellEffect, WireShellEffectResult};
use pending::{PendingRegistry, StreamPendingRegistry, SubscriptionRegistry};
use teardown::ConnectionTeardown;

pub use connect::{connect, connect_delegated, connect_with, ConnectionOptions};
#[cfg(feature = "remote-test-harness")]
pub use remote::{
    connect_remote_delegated_test, connect_remote_test, ReconnectingRemoteTestClient,
};

/// A native-shell capability that can provide a short-lived Clerk credential
/// after the daemon asks for it. Implementations must never persist or log the
/// bearer. The callback runs off the socket reader, so a renderer refresh can
/// complete while other commands are in flight.
pub trait CredentialResponder: Send + Sync + 'static {
    fn credential(&self, min_validity_ms: i64) -> CredentialResult;
}

/// The sole credential data that may travel back to execd. This type has no
/// Debug implementation so accidental logging cannot disclose its bearer.
pub enum CredentialResult {
    Available(WireCredential),
    Unavailable,
}

/// A native-shell capability for the small set of operating system effects the
/// daemon cannot own. Implementations must execute only the supplied variant;
/// they must not interpret renderer-controlled operation names or paths.
pub trait ShellEffectResponder: Send + Sync + 'static {
    fn execute(&self, effect: WireShellEffect) -> WireShellEffectResult;
}

/// A native-shell capability: tools agents reach through execd's MCP hub.
/// `call` runs on a bounded worker thread, never on the socket reader, and
/// should return within `timeout`; execd stops waiting at that point anyway.
/// `session` identifies the calling agent session; see
/// `exec_mcp_hub::ToolCall::session`.
pub trait ToolProvider: Send + Sync + 'static {
    fn catalog(&self) -> Vec<ToolDescriptor>;
    fn instructions(&self) -> Option<String>;
    fn call(
        &self,
        session: &str,
        tool: &str,
        arguments: serde_json::Value,
        timeout: std::time::Duration,
    ) -> ToolOutcome;

    /// `session` ended. Runs on the socket reader, so it must return at once.
    fn session_ended(&self, _session: &str) {}

    /// This client reached a terminal connection state. Implementations must
    /// release ownership atomically and hand any native cleanup to a bounded
    /// worker; this can run on the socket reader or a reconnect worker.
    fn connection_ended(&self) {}
}

/// A locked socket writer so the caller thread and any future writer never
/// interleave a half-written frame on the same connection.
#[derive(Clone)]
pub(crate) enum SharedWriter {
    Local(Arc<Mutex<BufWriter<UnixStream>>>),
    #[cfg(feature = "remote-test-harness")]
    Remote(Arc<Mutex<BufReader<RemoteTlsStream>>>),
}

pub(crate) enum SharedReader {
    Local(BufReader<UnixStream>),
    #[cfg(feature = "remote-test-harness")]
    Remote(Arc<Mutex<BufReader<RemoteTlsStream>>>),
}

#[cfg(feature = "remote-test-harness")]
pub(crate) type RemoteTlsStream =
    rustls::StreamOwned<rustls::ClientConnection, std::net::TcpStream>;

/// A live connection to a running execd.
pub struct DaemonClient {
    writer: SharedWriter,
    pending: Arc<PendingRegistry>,
    stream_pending: Arc<StreamPendingRegistry>,
    subscriptions: Arc<SubscriptionRegistry>,
    connection_id: String,
    events: Mutex<Option<Receiver<DaemonEvent>>>,
    next_correlation: AtomicU64,
    session_epoch: Arc<AtomicU64>,
    supports_native_session: bool,
    // Holding this keeps the implementation alive for callbacks dispatched by
    // the reader thread. Its contents never cross a Tauri command boundary.
    _credential_responder: Option<Arc<dyn CredentialResponder>>,
    _shell_effect_responder: Option<Arc<dyn ShellEffectResponder>>,
    teardown: ConnectionTeardown,
    _reader: JoinHandle<()>,
}

impl DaemonClient {
    /// The connection id the daemon assigned at handshake. It scopes requests
    /// and diagnostics, while remote owner streams use a bearer-bound key the
    /// server never exposes.
    pub fn connection_id(&self) -> &str {
        &self.connection_id
    }

    /// Takes the event stream. Only the first caller receives it; the shell's
    /// single subscribe path owns it for the life of the connection.
    pub fn take_events(&self) -> Option<Receiver<DaemonEvent>> {
        self.events.lock().ok().and_then(|mut guard| guard.take())
    }

    /// Updates the daemon's ephemeral session authority. Call this before the
    /// shell announces any sign-in, sign-out, or workspace transition to
    /// webviews, so queued daemon work cannot observe stale account state.
    pub fn update_session(
        &self,
        session_epoch: u64,
        principal: Option<crate::wire::WirePrincipal>,
    ) -> Result<(), DaemonClientError> {
        if !self.supports_native_session {
            return Err(DaemonClientError::transport(
                "this connection cannot publish a desktop session",
            ));
        }
        self.session_epoch
            .store(session_epoch, std::sync::atomic::Ordering::Release);
        connect::write_locked(
            &self.writer,
            &crate::wire::ClientTransportFrame::SessionUpdate {
                session_epoch,
                principal,
            },
        )
    }

    /// Closes both directions of the channel and wakes every caller waiting on
    /// this connection. Reconnect replaces a client only after this close, so
    /// the daemon does not retain stale session authority or reader threads.
    pub fn close(&self) {
        self.pending.clear();
        self.stream_pending.clear();
        self.subscriptions.clear();
        self.teardown.run();
        self.writer.close();
    }
}

impl Drop for DaemonClient {
    /// A post-connect setup error can drop a client before the supervisor has
    /// stored it. Treat that as terminal too, so a published provider cannot
    /// retain native resources until a later reconnect.
    fn drop(&mut self) {
        self.close();
    }
}

/// One event as it crossed the channel. The delivery class is preserved so the
/// shell can route owner streams and durable-state broadcasts differently.
#[derive(Clone, Debug)]
pub struct DaemonEvent {
    pub subscription_id: String,
    pub sequence: String,
    pub name: String,
    pub payload: serde_json::Value,
    pub cursor: String,
    pub delivery: String,
}

/// Why a call did not return a value.
#[derive(Debug)]
pub enum DaemonClientError {
    /// The channel itself failed: not reachable, closed, or timed out. This is
    /// never an application-level failure and never a false "crashed" claim.
    Transport(String),
    /// The daemon executed the operation and returned a terminal failure. The
    /// full domain error is preserved under `detail.service_error`.
    Operation(TerminalError),
}

impl DaemonClientError {
    pub(crate) fn transport(message: impl Into<String>) -> Self {
        Self::Transport(message.into())
    }
}

impl std::fmt::Display for DaemonClientError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Transport(message) => write!(formatter, "local channel error: {message}"),
            Self::Operation(_) => write!(formatter, "the operation returned a terminal error"),
        }
    }
}

impl std::error::Error for DaemonClientError {}

impl SharedWriter {
    pub(crate) fn write<T: serde::Serialize>(&self, value: &T) -> Result<(), DaemonClientError> {
        match self {
            Self::Local(writer) => {
                let mut writer = writer.lock().map_err(|_| {
                    DaemonClientError::transport("the local channel writer is unavailable")
                })?;
                crate::transport::frame::write_frame(&mut *writer, value).map_err(connect::io_error)
            }
            #[cfg(feature = "remote-test-harness")]
            Self::Remote(stream) => {
                let mut stream = stream.lock().map_err(|_| {
                    DaemonClientError::transport("the remote test channel writer is unavailable")
                })?;
                crate::transport::frame::write_frame(stream.get_mut(), value)
                    .map_err(connect::io_error)
            }
        }
    }

    fn close(&self) {
        match self {
            Self::Local(writer) => {
                if let Ok(mut writer) = writer.lock() {
                    let _ = writer.flush();
                    let _ = writer.get_ref().shutdown(Shutdown::Both);
                }
            }
            #[cfg(feature = "remote-test-harness")]
            Self::Remote(stream) => {
                if let Ok(mut stream) = stream.lock() {
                    let _ = stream.get_mut().flush();
                    let _ = stream.get_ref().get_ref().shutdown(Shutdown::Both);
                }
            }
        }
    }
}

impl SharedReader {
    pub(crate) fn read(&mut self) -> std::io::Result<Option<serde_json::Value>> {
        match self {
            Self::Local(reader) => crate::transport::frame::read_frame(reader),
            #[cfg(feature = "remote-test-harness")]
            Self::Remote(stream) => {
                let mut stream = stream.lock().map_err(|_| {
                    std::io::Error::other("the remote test channel reader is unavailable")
                })?;
                crate::transport::frame::read_frame(&mut *stream)
            }
        }
    }

    #[cfg(feature = "remote-test-harness")]
    pub(crate) fn set_read_timeout(&mut self, timeout: Option<std::time::Duration>) {
        if let Self::Remote(stream) = self {
            if let Ok(stream) = stream.lock() {
                let _ = stream.get_ref().get_ref().set_read_timeout(timeout);
            }
        }
    }
}

#[cfg(test)]
mod teardown_tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};

    use super::{ConnectionTeardown, ToolProvider};

    #[derive(Default)]
    struct RecordingProvider {
        ended: AtomicUsize,
    }

    impl ToolProvider for RecordingProvider {
        fn catalog(&self) -> Vec<ToolDescriptor> {
            Vec::new()
        }

        fn instructions(&self) -> Option<String> {
            None
        }

        fn call(
            &self,
            _session: &str,
            _tool: &str,
            _arguments: serde_json::Value,
            _timeout: std::time::Duration,
        ) -> ToolOutcome {
            Ok(serde_json::Value::Null.into())
        }

        fn connection_ended(&self) {
            self.ended.fetch_add(1, Ordering::AcqRel);
        }
    }

    #[test]
    fn terminal_connection_teardown_notifies_its_provider_once() {
        let provider = Arc::new(RecordingProvider::default());
        let teardown = ConnectionTeardown::new(Some(provider.clone()));

        teardown.run();
        teardown.run();

        assert_eq!(provider.ended.load(Ordering::Acquire), 1);
    }
}
