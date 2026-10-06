//! User-only Unix-socket listener.
//!
//! This module owns only Unix permissions and the local authentication rule.
//! Framing, dispatch, stream negotiation, events, and backpressure all live in
//! `transport::connection`, which is also used by the M9 TLS test harness.

use std::io::{BufReader, BufWriter};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use exec_domain::reliability::ServiceError;

use crate::boot::Daemon;
use crate::services::Services;
use crate::supervise::Shutdown;
use crate::transport::connection::{
    serve_authenticated, AuthenticatedConnection, ConnectionAccess, ConnectionIo, PrincipalSource,
};
use crate::transport::frame::{read_frame, write_frame};
use crate::transport::random_connection_id;
use crate::wire::{ClientTransportFrame, ServerTransportFrame, WirePrincipal};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_CONNECTIONS: usize = 16;

struct LocalIo {
    reader: BufReader<UnixStream>,
    writer: BufWriter<UnixStream>,
}

impl LocalIo {
    fn new(stream: UnixStream) -> std::io::Result<Self> {
        Ok(Self {
            reader: BufReader::new(stream.try_clone()?),
            writer: BufWriter::new(stream),
        })
    }
}

impl ConnectionIo for LocalIo {
    fn set_read_timeout(&mut self, timeout: Option<Duration>) -> std::io::Result<()> {
        self.reader.get_ref().set_read_timeout(timeout)
    }

    fn set_write_timeout(&mut self, timeout: Option<Duration>) -> std::io::Result<()> {
        self.writer.get_ref().set_write_timeout(timeout)
    }

    fn read_value(&mut self) -> std::io::Result<Option<serde_json::Value>> {
        read_frame(&mut self.reader)
    }

    fn write_value(&mut self, value: &serde_json::Value) -> std::io::Result<()> {
        write_frame(&mut self.writer, value)
    }
}

struct ConnectionPermit(Arc<AtomicUsize>);

impl Drop for ConnectionPermit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}

/// Binds the user-only socket and serves until shutdown, then drains the
/// daemon-owned brain in the same ordered sequence used by all listeners.
pub fn serve(daemon: Daemon, shutdown: Arc<Shutdown>) -> std::io::Result<()> {
    let Daemon {
        services: daemon_services,
        socket_path,
        token,
        background,
        loop_engine,
        shutdown_owner,
        _lock,
    } = daemon;
    let _ = std::fs::remove_file(&socket_path);
    let listener = UnixListener::bind(&socket_path)?;
    lock_socket_to_user(&socket_path)?;
    if socket_path != std::path::Path::new("/tmp/execd.sock") {
        let _ = std::fs::remove_file("/tmp/execd.sock");
        let _ = std::os::unix::fs::symlink(&socket_path, "/tmp/execd.sock");
    }
    listener.set_nonblocking(true)?;
    // Agent tools are optional: without them the daemon still serves Exec.
    let mcp_socket = socket_path.with_file_name(crate::mcp::SOCKET_NAME);
    let mcp_listener = crate::mcp::spawn(mcp_socket, daemon_services.mcp.clone(), shutdown.clone())
        .map_err(|error| eprintln!("[execd] agent tools are unavailable: {error}"))
        .ok();

    let services = daemon_services.clone();
    let token = Arc::new(token);
    let connections = Arc::new(AtomicUsize::new(0));
    while !shutdown.is_requested() {
        match listener.accept() {
            Ok((stream, _)) => {
                let previous = connections.fetch_add(1, Ordering::AcqRel);
                if previous >= MAX_CONNECTIONS {
                    connections.fetch_sub(1, Ordering::Release);
                    eprintln!("[execd] refusing connection: connection limit reached");
                    continue;
                }
                let services = services.clone();
                let token = token.clone();
                let shutdown = shutdown.clone();
                let permit = ConnectionPermit(connections.clone());
                thread::spawn(move || {
                    let _permit = permit;
                    if let Err(error) = handle_connection(stream, services, token, shutdown) {
                        eprintln!("[execd] connection ended: {error}");
                    }
                });
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(50));
            }
            Err(error) => {
                eprintln!("[execd] accept failed: {error}");
                thread::sleep(Duration::from_millis(200));
            }
        }
    }

    if let Some(mcp_listener) = mcp_listener {
        let _ = mcp_listener.join();
    }
    crate::transport::connection::drain(&daemon_services, background, loop_engine, shutdown_owner);
    let _ = std::fs::remove_file(socket_path);
    let _ = std::fs::remove_file("/tmp/execd.sock");
    let _ = _lock;
    Ok(())
}

fn handle_connection(
    stream: UnixStream,
    services: Services,
    token: Arc<crate::transport::token::ChannelToken>,
    shutdown: Arc<Shutdown>,
) -> std::io::Result<()> {
    stream.set_nonblocking(false)?;
    let mut io = LocalIo::new(stream)?;
    io.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    let Some(authenticated) = authenticate(&mut io, &token, &services)? else {
        return Ok(());
    };
    serve_authenticated(io, services, authenticated, shutdown)
}

fn authenticate<I: ConnectionIo>(
    io: &mut I,
    token: &crate::transport::token::ChannelToken,
    services: &Services,
) -> std::io::Result<Option<AuthenticatedConnection>> {
    let Some(frame) = io.read_value()? else {
        return Ok(None);
    };
    match serde_json::from_value::<ClientTransportFrame>(frame) {
        Ok(ClientTransportFrame::Auth {
            token: presented,
            principal,
            session_epoch,
        }) if token.verify(&presented) && principal.as_ref().is_none_or(valid_principal) => {
            #[cfg(test)]
            services
                .accounts
                .attest_fixture(principal.as_ref().map(|p| p.user_id.as_str()));
            if principal
                .as_ref()
                .is_some_and(|p| !services.accounts.permits(&p.user_id))
            {
                reject(
                    io,
                    ServiceError::new("unauthorized", "Sign in to continue.", false),
                )?;
                return Ok(None);
            }
            if !persist_public_user(services, principal.as_ref()) {
                reject(
                    io,
                    ServiceError::new("unavailable", "Exec could not open its local data.", true),
                )?;
                return Ok(None);
            }
            let connection_id = random_connection_id();
            Ok(Some(AuthenticatedConnection {
                subscriber_id: connection_id.clone(),
                connection_id,
                access: ConnectionAccess::Shell,
                principal: PrincipalSource::LocalSession,
                initial_local_principal: principal,
                session_epoch,
                supports_native_session: true,
                remote_test: false,
            }))
        }
        Ok(ClientTransportFrame::DelegationAuth { capability }) => {
            if let Some(actor) = services
                .delegations
                .authenticate(&capability, services.now_ms())
            {
                let connection_id = random_connection_id();
                Ok(Some(AuthenticatedConnection {
                    subscriber_id: connection_id.clone(),
                    connection_id,
                    access: ConnectionAccess::Delegated(Box::new(actor)),
                    principal: PrincipalSource::LocalSession,
                    initial_local_principal: None,
                    session_epoch: 0,
                    supports_native_session: false,
                    remote_test: false,
                }))
            } else {
                reject(
                    io,
                    ServiceError::new(
                        "unauthorized",
                        "This worker capability was missing or invalid.",
                        false,
                    ),
                )?;
                Ok(None)
            }
        }
        _ => {
            reject(
                io,
                ServiceError::new(
                    "unauthorized",
                    "The local channel token was missing or invalid.",
                    false,
                ),
            )?;
            Ok(None)
        }
    }
}

fn reject<I: ConnectionIo>(io: &mut I, error: ServiceError) -> std::io::Result<()> {
    let error = crate::protocol_io::service_error_to_terminal(&error);
    let frame = serde_json::to_value(ServerTransportFrame::AuthRejected { error })
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    io.write_value(&frame)
}

fn persist_public_user(services: &Services, principal: Option<&WirePrincipal>) -> bool {
    let Some(user) = principal.and_then(|principal| principal.user.as_ref()) else {
        return true;
    };
    services.store.upsert_user(user).is_ok()
}

fn valid_principal(principal: &WirePrincipal) -> bool {
    !principal.user_id.trim().is_empty()
        && principal.user_id.len() <= 256
        && principal
            .user
            .as_ref()
            .is_none_or(|user| user.id == principal.user_id)
        && principal
            .organization_id
            .as_ref()
            .is_none_or(|value| !value.trim().is_empty() && value.len() <= 256)
        && principal
            .organization_role
            .as_ref()
            .is_none_or(|value| !value.trim().is_empty() && value.len() <= 256)
}

fn lock_socket_to_user(path: &std::path::Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
}
