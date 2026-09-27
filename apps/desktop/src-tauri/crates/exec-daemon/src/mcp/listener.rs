//! The user-only Unix socket agents' `exec-mcp` processes connect to.

use std::io;
use std::net::Shutdown as SocketShutdown;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use exec_mcp_hub::{Hub, Principal};
use exec_mcp_protocol::limits::{MAX_SESSIONS, WRITE_TIMEOUT};

use crate::supervise::Shutdown;

/// Connections admitted at once: every session seat plus a few mid-handshake.
/// Beyond it a connection is closed at accept, before any thread is spent.
const MAX_CONNECTIONS: usize = MAX_SESSIONS + 8;
/// How often idle loops look at the shutdown flag.
const POLL: Duration = Duration::from_millis(100);
const ACCEPT_IDLE: Duration = Duration::from_millis(50);

/// Bind `socket` and serve sessions on `hub` until `shutdown`. The daemon
/// holds the data-root lock, so a socket file left at `socket` is stale.
pub(crate) fn spawn(
    socket: PathBuf,
    hub: Arc<Hub>,
    shutdown: Arc<Shutdown>,
) -> io::Result<JoinHandle<()>> {
    let _ = std::fs::remove_file(&socket);
    let listener = UnixListener::bind(&socket)?;
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))?;
    listener.set_nonblocking(true)?;
    thread::Builder::new()
        .name("mcp-listener".to_owned())
        .spawn(move || {
            accept_until_shutdown(&listener, &hub, &shutdown);
            let _ = std::fs::remove_file(&socket);
        })
}

fn accept_until_shutdown(listener: &UnixListener, hub: &Arc<Hub>, shutdown: &Arc<Shutdown>) {
    let connections = Arc::new(AtomicUsize::new(0));
    while !shutdown.is_requested() {
        match listener.accept() {
            Ok((stream, _)) => admit(stream, hub, shutdown, &connections),
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => thread::sleep(ACCEPT_IDLE),
            Err(error) => {
                eprintln!("[execd] agent tools: accept failed: {error}");
                thread::sleep(POLL);
            }
        }
    }
}

fn admit(
    stream: UnixStream,
    hub: &Arc<Hub>,
    shutdown: &Arc<Shutdown>,
    connections: &Arc<AtomicUsize>,
) {
    if !super::peer::is_same_user(&stream) {
        eprintln!("[execd] agent tools: refused a connection from another user");
        return;
    }
    let admitted = connections
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |open| {
            (open < MAX_CONNECTIONS).then_some(open + 1)
        })
        .is_ok();
    if !admitted {
        return;
    }
    let permit = Permit(connections.clone());
    let (hub, shutdown) = (hub.clone(), shutdown.clone());
    let spawned = thread::Builder::new()
        .name("mcp-session".to_owned())
        .spawn(move || {
            let _permit = permit;
            if let Err(error) = serve(stream, &hub, &shutdown) {
                eprintln!("[execd] agent tools: session ended: {error}");
            }
        });
    if let Err(error) = spawned {
        eprintln!("[execd] agent tools: could not start a session: {error}");
    }
}

fn serve(stream: UnixStream, hub: &Hub, shutdown: &Shutdown) -> io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(POLL))?;
    stream.set_write_timeout(Some(WRITE_TIMEOUT))?;
    let reader = stream.try_clone()?;
    let closer = stream.try_clone()?;
    let close = move || {
        let _ = closer.shutdown(SocketShutdown::Both);
    };
    hub.serve(reader, stream, close, Principal::LocalUser, &|| {
        shutdown.is_requested()
    })
}

struct Permit(Arc<AtomicUsize>);

impl Drop for Permit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}
