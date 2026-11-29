//! Owner-only native and SSH Unix socket listeners.
//!
//! This module owns only Unix permissions and the local authentication rule.
//! Framing, dispatch, stream negotiation, events, and backpressure all live in
//! `transport::connection`, which is also used by the M9 TLS test harness.

use std::io::{BufReader, BufWriter};
use std::os::unix::net::UnixStream;
use std::sync::atomic::AtomicUsize;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use exec_domain::reliability::ServiceError;

use crate::boot::Daemon;
use crate::services::Services;
use crate::supervise::Shutdown;
use crate::transport::connection::{
    serve_authenticated, AuthenticatedConnection, ConnectionIo, PrincipalSource,
};
use crate::transport::frame::{read_frame, write_frame};
use crate::transport::policy::ConnectionClass;
use crate::transport::random_connection_id;
use crate::transport::token::ChannelToken;
use crate::wire::{ClientTransportFrame, ServerTransportFrame, WirePrincipal};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
pub(crate) const SSH_SOCKET_NAME: &str = "ssh.sock";

mod socket;
use socket::SocketListener;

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
    let ssh_listener = if daemon_services.headless_runner {
        let data_root = socket_path.parent().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "missing runner data root")
        })?;
        Some(SocketListener::bind(
            data_root.join(SSH_SOCKET_NAME),
            ChannelToken::mint_ssh(data_root)?,
            ConnectionClass::SshRunner,
        )?)
    } else {
        None
    };
    let local = SocketListener::bind(socket_path.clone(), token, ConnectionClass::LocalNative)?;
    let listeners = [Some(local), ssh_listener];
    publish_macos_tmp_symlink(&socket_path, daemon_services.headless_runner);
    // Agent tools are optional: without them the daemon still serves Exec.
    let mcp_socket = socket_path.with_file_name(crate::mcp::SOCKET_NAME);
    let mcp_listener = crate::mcp::spawn(mcp_socket, daemon_services.mcp.clone(), shutdown.clone())
        .map_err(|error| tracing::warn!(target: "execd", kind = ?error.kind(), "agent tools are unavailable"))
        .ok();

    let connections = Arc::new(AtomicUsize::new(0));
    while !shutdown.is_requested() {
        let mut accepted = false;
        for listener in listeners.iter().flatten() {
            accepted |= listener.accept(&daemon_services, &shutdown, &connections);
        }
        if !accepted {
            thread::sleep(Duration::from_millis(50));
        }
    }

    if let Some(mcp_listener) = mcp_listener {
        let _ = mcp_listener.join();
    }
    crate::transport::connection::drain(&daemon_services, background, loop_engine, shutdown_owner);
    remove_macos_tmp_symlink(&socket_path, daemon_services.headless_runner);
    drop(listeners);
    let _ = _lock;
    Ok(())
}

fn handle_connection(
    stream: UnixStream,
    services: Services,
    token: Arc<crate::transport::token::ChannelToken>,
    shutdown: Arc<Shutdown>,
    class: ConnectionClass,
) -> std::io::Result<()> {
    stream.set_nonblocking(false)?;
    let mut io = LocalIo::new(stream)?;
    io.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    let Some(authenticated) = authenticate(&mut io, &token, &services, class)? else {
        return Ok(());
    };
    serve_authenticated(io, services, authenticated, shutdown)
}

fn authenticate<I: ConnectionIo>(
    io: &mut I,
    token: &crate::transport::token::ChannelToken,
    services: &Services,
    class: ConnectionClass,
) -> std::io::Result<Option<AuthenticatedConnection>> {
    let Some(frame) = io.read_value()? else {
        return Ok(None);
    };
    match serde_json::from_value::<ClientTransportFrame>(frame) {
        Ok(ClientTransportFrame::Auth {
            token: presented,
            principal,
            session_epoch,
        }) if token.verify(&presented)
            && principal.as_ref().is_none_or(valid_principal)
            && (class.accepts_native_control() || principal.is_some()) =>
        {
            if class == ConnectionClass::SshRunner {
                if let Some(runner) = &services.runner {
                    if let Err(code) = runner.adopt_from_disk() {
                        tracing::warn!(target: "runner", code = %code, "SSH enrollment admission refused");
                        reject(
                            io,
                            ServiceError::new(
                                "unauthorized",
                                "The runner enrollment is unavailable.",
                                false,
                            ),
                        )?;
                        return Ok(None);
                    }
                }
            }
            // A runner channel can assert its already-enrolled owner only.
            // Organization roles are never established by this SSH client.
            let principal = principal.map(|mut principal| {
                if class == ConnectionClass::SshRunner {
                    principal.organization_id = None;
                    principal.organization_role = None;
                }
                principal
            });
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
                principal: PrincipalSource::LocalSession,
                initial_principal: principal,
                session_epoch,
                class,
            }))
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

fn valid_principal(p: &WirePrincipal) -> bool {
    let ok_opt = |v: &Option<String>| {
        v.as_ref()
            .is_none_or(|s| !s.trim().is_empty() && s.len() <= 256)
    };
    !p.user_id.trim().is_empty()
        && p.user_id.len() <= 256
        && p.user.as_ref().is_none_or(|u| u.id == p.user_id)
        && ok_opt(&p.organization_id)
        && ok_opt(&p.organization_role)
}

pub(crate) fn publish_macos_tmp_symlink(socket_path: &std::path::Path, headless_runner: bool) {
    #[cfg(target_os = "macos")]
    if !headless_runner && socket_path != std::path::Path::new("/tmp/execd.sock") {
        let _ = std::fs::remove_file("/tmp/execd.sock");
        let _ = std::os::unix::fs::symlink(socket_path, "/tmp/execd.sock");
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (socket_path, headless_runner);
}

pub(crate) fn remove_macos_tmp_symlink(socket_path: &std::path::Path, headless_runner: bool) {
    #[cfg(target_os = "macos")]
    if !headless_runner
        && std::fs::read_link("/tmp/execd.sock").ok().as_deref() == Some(socket_path)
    {
        let _ = std::fs::remove_file("/tmp/execd.sock");
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (socket_path, headless_runner);
}

#[cfg(test)]
mod ssh_tests;
