//! Connect, authorize, and demultiplex the single execd connection.

use std::io::BufReader;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use exec_protocol::{TerminalError, UnaryResponse, EXEC_PROTOCOL_VERSION};

use crate::client::pending::{PendingRegistry, StreamPendingRegistry, SubscriptionRegistry};
use crate::client::tools::ToolRunner;
use crate::client::{
    ConnectionTeardown, CredentialResponder, CredentialResult, DaemonClient, DaemonClientError,
    DaemonEvent, SharedReader, SharedWriter, ShellEffectResponder, ToolProvider,
};
use crate::wire::{
    ClientTransportFrame, ServerTransportFrame, WirePrincipal, WireShellEffectResult,
};

const MAX_CLIENT_EVENTS: usize = 512;

/// All client identity supplied at connection time. A desktop shell can attach
/// while signed out, then publish the restored Clerk session with
/// `DaemonClient::update_session`.
pub struct ConnectionOptions {
    pub principal: Option<WirePrincipal>,
    pub session_epoch: u64,
    pub credential_responder: Option<Arc<dyn CredentialResponder>>,
    pub shell_effect_responder: Option<Arc<dyn ShellEffectResponder>>,
    /// Agent tools this native shell offers; published once connected.
    pub tool_provider: Option<Arc<dyn ToolProvider>>,
}

impl ConnectionOptions {
    pub fn signed_in(principal: WirePrincipal) -> Self {
        Self {
            principal: Some(principal),
            session_epoch: 0,
            credential_responder: None,
            shell_effect_responder: None,
            tool_provider: None,
        }
    }
}

/// Opens the channel, proves authorization, and starts the reader.
pub fn connect(
    socket_path: &Path,
    token: &str,
    principal: WirePrincipal,
) -> Result<DaemonClient, DaemonClientError> {
    connect_with(socket_path, token, ConnectionOptions::signed_in(principal))
}

/// Opens a worker-scoped command channel. Unlike the native shell connection,
/// this sends neither the desktop channel token nor a caller-supplied identity.
pub fn connect_delegated(
    socket_path: &Path,
    capability: &str,
) -> Result<DaemonClient, DaemonClientError> {
    connect_local_authenticated(
        socket_path,
        ClientTransportFrame::DelegationAuth {
            capability: capability.to_owned(),
        },
        ConnectionOptions {
            principal: None,
            session_epoch: 0,
            credential_responder: None,
            shell_effect_responder: None,
            tool_provider: None,
        },
    )
}

/// Opens a connection with an optional current session and native credential
/// responder. This is the entry point the desktop supervisor uses in M7.
pub fn connect_with(
    socket_path: &Path,
    token: &str,
    options: ConnectionOptions,
) -> Result<DaemonClient, DaemonClientError> {
    let epoch = options.session_epoch;
    let auth = ClientTransportFrame::Auth {
        token: token.to_owned(),
        principal: options.principal.clone(),
        session_epoch: epoch,
    };
    connect_local_authenticated(socket_path, auth, options)
}

fn connect_local_authenticated(
    socket_path: &Path,
    auth: ClientTransportFrame,
    options: ConnectionOptions,
) -> Result<DaemonClient, DaemonClientError> {
    let stream = match UnixStream::connect(socket_path) {
        Ok(s) => s,
        Err(err)
            if err.kind() == std::io::ErrorKind::PermissionDenied
                && socket_path != Path::new("/tmp/execd.sock") =>
        {
            UnixStream::connect("/tmp/execd.sock").map_err(|_| io_error(err))?
        }
        Err(err) => return Err(io_error(err)),
    };
    stream.set_nonblocking(false).map_err(io_error)?;
    let reader = SharedReader::Local(BufReader::new(super::local_reader::LocalReader::new(
        stream.try_clone().map_err(io_error)?,
    )));
    let writer = SharedWriter::Local(Arc::new(
        super::local_writer::LocalWriter::new(stream).map_err(io_error)?,
    ));
    connect_authenticated(reader, writer, auth, options, true)
}

pub(crate) fn connect_authenticated<T: serde::Serialize>(
    mut reader: SharedReader,
    writer: SharedWriter,
    auth: T,
    options: ConnectionOptions,
    supports_native_session: bool,
) -> Result<DaemonClient, DaemonClientError> {
    write_locked(&writer, &auth)?;
    let connection_id = read_auth_ack(&mut reader)?;
    negotiate_stream(&writer, &mut reader, &connection_id)?;
    reader.begin_session().map_err(io_error)?;
    #[cfg(feature = "remote-test-harness")]
    reader.set_read_timeout(Some(std::time::Duration::from_millis(20)));

    let pending = Arc::new(PendingRegistry::default());
    let stream_pending = Arc::new(StreamPendingRegistry::default());
    let subscriptions = Arc::new(SubscriptionRegistry::default());
    let (events_tx, events_rx) = std::sync::mpsc::sync_channel(MAX_CLIENT_EVENTS);
    let session_epoch = Arc::new(AtomicU64::new(options.session_epoch));
    // Published before the reader starts, so no call can arrive for a
    // catalog execd has not seen. Only the local native shell offers tools.
    let teardown = ConnectionTeardown::new(
        supports_native_session
            .then(|| options.tool_provider.clone())
            .flatten(),
    );
    let tools = match options.tool_provider.clone() {
        Some(provider) if supports_native_session => {
            Some(ToolRunner::publish(provider, writer.clone())?)
        }
        _ => None,
    };
    let reader_handle = spawn_reader(
        reader,
        ReaderContext {
            pending: pending.clone(),
            stream_pending: stream_pending.clone(),
            subscriptions: subscriptions.clone(),
            events: events_tx,
            writer: writer.clone(),
            credential_responder: options.credential_responder.clone(),
            shell_effect_responder: options.shell_effect_responder.clone(),
            session_epoch: session_epoch.clone(),
            tools,
            teardown: teardown.clone(),
        },
    );

    Ok(DaemonClient {
        writer,
        pending,
        stream_pending,
        subscriptions,
        connection_id,
        events: Mutex::new(Some(events_rx)),
        next_correlation: AtomicU64::new(1),
        session_epoch,
        supports_native_session,
        _credential_responder: options.credential_responder,
        _shell_effect_responder: options.shell_effect_responder,
        teardown,
        _reader: reader_handle,
    })
}

fn read_auth_ack(reader: &mut SharedReader) -> Result<String, DaemonClientError> {
    let frame = reader
        .read()
        .map_err(io_error)?
        .ok_or_else(|| DaemonClientError::transport("the local channel closed during setup"))?;
    match serde_json::from_value::<ServerTransportFrame>(frame) {
        Ok(ServerTransportFrame::AuthAck { connection_id }) => Ok(connection_id),
        Ok(ServerTransportFrame::AuthRejected { error }) => {
            Err(DaemonClientError::Operation(error))
        }
        Ok(
            ServerTransportFrame::CredentialRequest { .. }
            | ServerTransportFrame::ShellEffectRequest { .. }
            | ServerTransportFrame::ToolCall { .. }
            | ServerTransportFrame::ToolSessionEnded { .. },
        ) => Err(DaemonClientError::transport(
            "the local channel sent a request before setup completed",
        )),
        Err(_) => Err(DaemonClientError::transport(
            "the local channel returned an unexpected setup reply",
        )),
    }
}

fn negotiate_stream(
    writer: &SharedWriter,
    reader: &mut SharedReader,
    connection_id: &str,
) -> Result<(), DaemonClientError> {
    write_locked(
        writer,
        &serde_json::json!({
            "t": "hello",
            "version": EXEC_PROTOCOL_VERSION,
            "connection_id": connection_id,
        }),
    )?;
    let frame = reader.read().map_err(io_error)?.ok_or_else(|| {
        DaemonClientError::transport("the local channel closed during stream setup")
    })?;
    if frame.get("t").and_then(serde_json::Value::as_str) == Some("hello_ack")
        && frame.get("version").and_then(serde_json::Value::as_i64)
            == Some(i64::from(EXEC_PROTOCOL_VERSION))
        && frame
            .get("connection_id")
            .and_then(serde_json::Value::as_str)
            == Some(connection_id)
    {
        return Ok(());
    }
    if frame.get("t").and_then(serde_json::Value::as_str) == Some("hello_rejected") {
        if let Some(error) = frame
            .get("error")
            .cloned()
            .and_then(|value| serde_json::from_value::<TerminalError>(value).ok())
        {
            return Err(DaemonClientError::Operation(error));
        }
    }
    Err(DaemonClientError::transport(
        "the local channel returned an unexpected stream setup reply",
    ))
}

/// Dependencies owned by the single socket reader.
struct ReaderContext {
    pending: Arc<PendingRegistry>,
    stream_pending: Arc<StreamPendingRegistry>,
    subscriptions: Arc<SubscriptionRegistry>,
    events: SyncSender<DaemonEvent>,
    writer: SharedWriter,
    credential_responder: Option<Arc<dyn CredentialResponder>>,
    shell_effect_responder: Option<Arc<dyn ShellEffectResponder>>,
    session_epoch: Arc<AtomicU64>,
    tools: Option<ToolRunner>,
    teardown: ConnectionTeardown,
}

/// The single reader: it settles unary responses by correlation id and forwards
/// events. Any read failure ends the thread and abandons every in-flight call,
/// which wakes each waiter with a disconnect.
fn spawn_reader(mut reader: SharedReader, context: ReaderContext) -> JoinHandle<()> {
    thread::spawn(move || loop {
        match reader.read() {
            Ok(Some(frame)) => route_frame(frame, &context),
            Ok(None) => {
                context.pending.clear();
                context.stream_pending.clear();
                context.subscriptions.clear();
                context.teardown.run();
                return;
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                ) => {}
            Err(_) => {
                context.pending.clear();
                context.stream_pending.clear();
                context.subscriptions.clear();
                context.teardown.run();
                return;
            }
        }
    })
}

fn route_frame(frame: serde_json::Value, context: &ReaderContext) {
    match frame.get("t").and_then(|value| value.as_str()) {
        Some("response") => {
            if let Ok(response) = serde_json::from_value::<UnaryResponse>(frame) {
                context.pending.settle(&correlation_of(&response), response);
            }
        }
        Some("stream_terminal") => {
            let Some(request_id) = frame.get("request_id").and_then(serde_json::Value::as_str)
            else {
                return;
            };
            if let Some(error) = frame.get("error") {
                if let Ok(error) = serde_json::from_value::<TerminalError>(error.clone()) {
                    context.stream_pending.settle(request_id, Err(error));
                }
            } else if let Some(result) = frame.get("result").cloned() {
                context.stream_pending.settle(request_id, Ok(result));
            }
        }
        Some("subscribed") => {
            if let Some(subscription_id) = frame
                .get("subscription_id")
                .and_then(serde_json::Value::as_str)
            {
                context.subscriptions.settle(subscription_id);
            }
        }
        Some("event") => {
            // The server frame carries a `&'static str` type tag that cannot be
            // deserialized as-is, so read the event fields from the JSON.
            let name = frame
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let payload = frame
                .get("payload")
                .cloned()
                .unwrap_or(serde_json::Value::Null);
            let cursor = frame
                .get("cursor")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let delivery = frame
                .get("delivery")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let _ = context.events.try_send(DaemonEvent {
                subscription_id: frame
                    .get("subscription_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_owned(),
                sequence: frame
                    .get("sequence")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_owned(),
                name: name.to_owned(),
                payload,
                cursor: cursor.to_owned(),
                delivery: delivery.to_owned(),
            });
        }
        Some("credential_request") => {
            let Ok(ServerTransportFrame::CredentialRequest {
                request_id,
                session_epoch: requested_epoch,
                min_validity_ms,
            }) = serde_json::from_value(frame)
            else {
                return;
            };
            // A request from a prior account is answered unavailable. It may
            // not make the native authority refresh a credential for the new
            // account, even briefly.
            let responder = context.credential_responder.clone();
            let writer = context.writer.clone();
            let current_epoch = context.session_epoch.load(Ordering::Acquire);
            thread::spawn(move || {
                let credential = (requested_epoch == current_epoch)
                    .then(|| responder.map(|responder| responder.credential(min_validity_ms)))
                    .flatten()
                    .and_then(|reply| match reply {
                        CredentialResult::Available(credential) => Some(credential),
                        CredentialResult::Unavailable => None,
                    });
                // The daemon validates connection and epoch again. There is
                // deliberately no error string here: a failed refresh should
                // not carry account details across the channel.
                let _ = write_locked(
                    &writer,
                    &ClientTransportFrame::CredentialResponse {
                        request_id,
                        session_epoch: requested_epoch,
                        credential,
                        unavailable_code: None,
                    },
                );
            });
        }
        Some("shell_effect_request") => {
            let Ok(ServerTransportFrame::ShellEffectRequest {
                request_id,
                session_epoch: requested_epoch,
                effect,
            }) = serde_json::from_value(frame)
            else {
                return;
            };
            let responder = context.shell_effect_responder.clone();
            let writer = context.writer.clone();
            let current_epoch = context.session_epoch.load(Ordering::Acquire);
            thread::spawn(move || {
                let result = if requested_epoch == current_epoch {
                    responder
                        .map(|responder| responder.execute(effect))
                        .unwrap_or(WireShellEffectResult::Unavailable)
                } else {
                    WireShellEffectResult::Unavailable
                };
                let _ = write_locked(
                    &writer,
                    &ClientTransportFrame::ShellEffectResponse {
                        request_id,
                        session_epoch: requested_epoch,
                        result,
                    },
                );
            });
        }
        Some("tool_call") => {
            if let Some(tools) = &context.tools {
                tools.handle(frame);
            }
        }
        Some("tool_session_ended") => {
            if let Some(tools) = &context.tools {
                tools.session_ended(frame);
            }
        }
        // Subscribe acknowledgements and other control frames are not needed by
        // a caller yet; the resume cursor arrives on each event.
        _ => {}
    }
}

fn correlation_of(response: &UnaryResponse) -> String {
    match response {
        UnaryResponse::Success(success) => success.correlation_id.clone(),
        UnaryResponse::Failure(failure) => failure.correlation_id.clone(),
    }
}

pub(crate) fn write_locked<T: serde::Serialize>(
    writer: &SharedWriter,
    value: &T,
) -> Result<(), DaemonClientError> {
    writer.write(value)
}

pub(crate) fn io_error(error: std::io::Error) -> DaemonClientError {
    DaemonClientError::transport(error.to_string())
}
