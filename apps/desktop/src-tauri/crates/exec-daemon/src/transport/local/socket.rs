//! Owner-only sockets and bounded listener admission.

use std::io;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use crate::services::Services;
use crate::supervise::Shutdown;
use crate::transport::policy::ConnectionClass;
use crate::transport::token::ChannelToken;

const MAX_CONNECTIONS: usize = 16;

pub(super) struct SocketListener {
    path: PathBuf,
    listener: UnixListener,
    token: Arc<ChannelToken>,
    class: ConnectionClass,
}

impl SocketListener {
    pub(super) fn bind(
        path: PathBuf,
        token: ChannelToken,
        class: ConnectionClass,
    ) -> io::Result<Self> {
        let _ = std::fs::remove_file(&path);
        let socket = Self {
            listener: UnixListener::bind(&path)?,
            path,
            token: Arc::new(token),
            class,
        };
        std::fs::set_permissions(&socket.path, std::fs::Permissions::from_mode(0o600))?;
        socket.listener.set_nonblocking(true)?;
        Ok(socket)
    }

    pub(super) fn accept(
        &self,
        services: &Services,
        shutdown: &Arc<Shutdown>,
        connections: &Arc<AtomicUsize>,
    ) -> bool {
        let stream = match self.listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => return false,
            Err(error) => {
                tracing::warn!(target: "execd", kind = ?error.kind(), class = ?self.class, "accept failed");
                return false;
            }
        };
        let previous = connections.fetch_add(1, Ordering::AcqRel);
        if previous >= MAX_CONNECTIONS {
            connections.fetch_sub(1, Ordering::Release);
            tracing::warn!(target: "execd", class = ?self.class, "connection limit reached");
            return true;
        }
        let services = services.clone();
        let shutdown = shutdown.clone();
        let token = self.token.clone();
        let class = self.class;
        let permit = ConnectionPermit(connections.clone());
        std::thread::spawn(move || {
            let _permit = permit;
            if let Err(error) = super::handle_connection(stream, services, token, shutdown, class) {
                tracing::warn!(target: "execd", kind = ?error.kind(), ?class, "connection ended");
            }
        });
        true
    }
}

impl Drop for SocketListener {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

struct ConnectionPermit(Arc<AtomicUsize>);

impl Drop for ConnectionPermit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}
