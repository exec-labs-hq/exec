//! Bounded loopback listener that adapts TLS streams to the shared daemon session.

use std::io::BufReader;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use rustls::{ServerConfig, ServerConnection, StreamOwned};

use super::auth::{authenticate, RemoteTestAuthority};
use crate::boot::Daemon;
use crate::services::Services;
use crate::supervise::Shutdown;
use crate::transport::connection::{serve_authenticated, ConnectionIo};
use crate::transport::frame::{read_frame, write_frame};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_CONNECTIONS: usize = 16;

type TlsStream = StreamOwned<ServerConnection, TcpStream>;

struct TlsIo {
    stream: BufReader<TlsStream>,
}

impl ConnectionIo for TlsIo {
    fn set_read_timeout(&mut self, timeout: Option<Duration>) -> std::io::Result<()> {
        self.stream.get_ref().get_ref().set_read_timeout(timeout)
    }

    fn set_write_timeout(&mut self, timeout: Option<Duration>) -> std::io::Result<()> {
        self.stream.get_ref().get_ref().set_write_timeout(timeout)
    }

    fn read_value(&mut self) -> std::io::Result<Option<serde_json::Value>> {
        read_frame(&mut self.stream)
    }

    fn write_value(&mut self, value: &serde_json::Value) -> std::io::Result<()> {
        write_frame(self.stream.get_mut(), value)
    }
}

struct ConnectionPermit(Arc<AtomicUsize>);

impl Drop for ConnectionPermit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}

pub(super) fn serve_listener(
    daemon: Daemon,
    listener: TcpListener,
    tls: Arc<ServerConfig>,
    authority: Arc<RemoteTestAuthority>,
    shutdown: Arc<Shutdown>,
) -> std::io::Result<()> {
    let services = daemon.services.clone();
    let connections = Arc::new(AtomicUsize::new(0));
    while !shutdown.is_requested() {
        match listener.accept() {
            Ok((stream, _)) => {
                let previous = connections.fetch_add(1, Ordering::AcqRel);
                if previous >= MAX_CONNECTIONS {
                    connections.fetch_sub(1, Ordering::Release);
                    continue;
                }
                let services = services.clone();
                let tls = tls.clone();
                let authority = authority.clone();
                let shutdown = shutdown.clone();
                let permit = ConnectionPermit(connections.clone());
                thread::spawn(move || {
                    let _permit = permit;
                    if let Err(error) =
                        handle_connection(stream, services, tls, authority, shutdown)
                    {
                        tracing::warn!(target: "execd", kind = ?error.kind(), "remote test connection ended");
                    }
                });
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                tracing::warn!(target: "execd", kind = ?error.kind(), "remote test accept failed");
                thread::sleep(Duration::from_millis(100));
            }
        }
    }
    crate::transport::connection::drain(
        &daemon.services,
        daemon.background,
        daemon.loop_engine,
        daemon.shutdown_owner,
    );
    Ok(())
}

fn handle_connection(
    stream: TcpStream,
    services: Services,
    tls: Arc<ServerConfig>,
    authority: Arc<RemoteTestAuthority>,
    shutdown: Arc<Shutdown>,
) -> std::io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_nodelay(true)?;
    let connection = ServerConnection::new(tls)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let mut io = TlsIo {
        stream: BufReader::new(StreamOwned::new(connection, stream)),
    };
    io.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    let Some(authenticated) = authenticate(&mut io, &authority)? else {
        return Ok(());
    };
    serve_authenticated(io, services, authenticated, shutdown)
}
