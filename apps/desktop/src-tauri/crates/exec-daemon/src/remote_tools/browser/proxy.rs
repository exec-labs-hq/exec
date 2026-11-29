//! Chromium egress is restricted to a loopback SOCKS listener. The listener
//! resolves and vets every destination, then connects to the exact vetted IP.

use std::collections::BTreeSet;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::runtime::Handle;
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::timeout;

use super::egress::{check_ip_egress, is_localhost, is_private_hostname};
use super::grants::PortGrants;
use crate::remote_tools::CallerScope;

const MAX_CONNECTIONS: usize = 24;
const MAX_ADDRESSES: usize = 64;
const CONNECT_BUDGET: Duration = Duration::from_secs(8);
const RELAY_BUDGET: Duration = Duration::from_secs(300);

pub(super) struct BrowserProxy {
    address: SocketAddr,
    task: JoinHandle<()>,
    local_ports: Arc<Mutex<BTreeSet<u16>>>,
}

impl BrowserProxy {
    pub fn start(
        runtime: &Handle,
        grants: Arc<PortGrants>,
        scope: CallerScope,
    ) -> io::Result<Self> {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let address = listener.local_addr()?;
        let listener = {
            let _entered = runtime.enter();
            TcpListener::from_std(listener)?
        };
        let local_ports = Arc::new(Mutex::new(BTreeSet::new()));
        let task = runtime.spawn(serve(listener, grants, scope, local_ports.clone()));
        Ok(Self {
            address,
            task,
            local_ports,
        })
    }

    pub fn chromium_args(&self) -> [String; 5] {
        [
            format!("--proxy-server=socks5://{}", self.address),
            "--proxy-bypass-list=<-loopback>".into(),
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1".into(),
            "--disable-quic".into(),
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp".into(),
        ]
    }

    pub fn used_revoked_port(&self, allowed: &impl Fn(u16) -> bool) -> bool {
        self.local_ports
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .iter()
            .any(|port| !allowed(*port))
    }
}

impl Drop for BrowserProxy {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn serve(
    listener: TcpListener,
    grants: Arc<PortGrants>,
    scope: CallerScope,
    local_ports: Arc<Mutex<BTreeSet<u16>>>,
) {
    let scope = Arc::new(scope);
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            incoming = listener.accept(), if connections.len() < MAX_CONNECTIONS => {
                let Ok((socket, _)) = incoming else {
                    tracing::warn!(target: "remote-browser", code = "egress_listener", "Browser egress listener stopped");
                    return;
                };
                connections.spawn(relay(socket, grants.clone(), scope.clone(), local_ports.clone()));
            }
            _ = connections.join_next(), if !connections.is_empty() => {}
        }
    }
}

async fn relay(
    mut downstream: TcpStream,
    grants: Arc<PortGrants>,
    scope: Arc<CallerScope>,
    local_ports: Arc<Mutex<BTreeSet<u16>>>,
) {
    let mut changed = grants.subscribe();
    let Ok(Ok((host, port))) = timeout(CONNECT_BUDGET, read_destination(&mut downstream)).await
    else {
        return;
    };
    let (mut upstream, is_local) = match timeout(
        CONNECT_BUDGET,
        connect(host, port, &grants, &scope),
    )
    .await
    {
        Ok(Ok(connection)) => connection,
        Ok(Err(error)) => {
            if error.kind() == io::ErrorKind::PermissionDenied {
                tracing::debug!(target: "remote-browser", code = "egress_policy", "Browser connection refused");
                exec_runtime_metrics::inc(
                    exec_runtime_metrics::SSH_BROWSER_EGRESS_REFUSALS_TOTAL,
                    &[],
                );
            }
            let code = if error.kind() == io::ErrorKind::PermissionDenied {
                2
            } else {
                4
            };
            let _ = timeout(CONNECT_BUDGET, reply(&mut downstream, code)).await;
            return;
        }
        Err(_) => return,
    };
    if is_local {
        local_ports
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(port);
        if !grants.allowed(&scope, port) {
            let _ = timeout(CONNECT_BUDGET, reply(&mut downstream, 2)).await;
            return;
        }
    }
    let relay = async {
        reply(&mut downstream, 0).await?;
        tokio::io::copy_bidirectional(&mut downstream, &mut upstream)
            .await
            .map(|_| ())
    };
    let revoke = async {
        if !is_local {
            std::future::pending::<()>().await;
        }
        while grants.allowed(&scope, port) && changed.changed().await.is_ok() {}
    };
    tokio::select! {
        _ = timeout(RELAY_BUDGET, relay) => {}
        _ = revoke => {}
    }
}

enum Destination {
    Name(String),
    Address(IpAddr),
}

async fn read_destination(socket: &mut TcpStream) -> io::Result<(Destination, u16)> {
    let mut hello = [0u8; 2];
    socket.read_exact(&mut hello).await?;
    if hello[0] != 5 || hello[1] == 0 {
        return Err(invalid_frame());
    }
    let mut methods = [0u8; 255];
    let methods = &mut methods[..hello[1] as usize];
    socket.read_exact(methods).await?;
    if !methods.contains(&0) {
        socket.write_all(&[5, 255]).await?;
        return Err(invalid_frame());
    }
    socket.write_all(&[5, 0]).await?;
    let mut request = [0u8; 4];
    socket.read_exact(&mut request).await?;
    if request[..3] != [5, 1, 0] {
        return Err(invalid_frame());
    }
    let host = match request[3] {
        1 => {
            let mut bytes = [0u8; 4];
            socket.read_exact(&mut bytes).await?;
            Destination::Address(IpAddr::V4(bytes.into()))
        }
        4 => {
            let mut bytes = [0u8; 16];
            socket.read_exact(&mut bytes).await?;
            Destination::Address(IpAddr::V6(bytes.into()))
        }
        3 => {
            let len = socket.read_u8().await?;
            let mut host = vec![0u8; len as usize];
            socket.read_exact(&mut host).await?;
            if host.is_empty()
                || !host
                    .iter()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
            {
                return Err(invalid_frame());
            }
            Destination::Name(
                String::from_utf8(host)
                    .map_err(|_| invalid_frame())?
                    .to_ascii_lowercase(),
            )
        }
        _ => return Err(invalid_frame()),
    };
    let port = socket.read_u16().await?;
    if port == 0 {
        return Err(invalid_frame());
    }
    Ok((host, port))
}

async fn connect(
    host: Destination,
    port: u16,
    grants: &PortGrants,
    scope: &CallerScope,
) -> io::Result<(TcpStream, bool)> {
    let addresses = match host {
        Destination::Address(ip) => vec![SocketAddr::new(ip, port)],
        Destination::Name(name) => {
            let name = name.trim_end_matches('.');
            if is_private_hostname(name) {
                return Err(refused());
            }
            if is_localhost(name) {
                vec![
                    SocketAddr::new(Ipv4Addr::LOCALHOST.into(), port),
                    SocketAddr::new(Ipv6Addr::LOCALHOST.into(), port),
                ]
            } else {
                tokio::net::lookup_host((name, port))
                    .await
                    .map_err(|_| refused())?
                    .take(MAX_ADDRESSES + 1)
                    .collect()
            }
        }
    };
    if addresses.is_empty() || addresses.len() > MAX_ADDRESSES {
        return Err(refused());
    }
    let localhost = [port];
    let allowed_ports = if grants.allowed(scope, port) {
        localhost.as_slice()
    } else {
        &[]
    };
    for address in &addresses {
        check_ip_egress(address.ip(), port, allowed_ports).map_err(|_| refused())?;
    }
    // Trying approved addresses directly keeps DNS validation and the actual
    // network destination in the same admission decision.
    for address in addresses {
        let is_local = address.ip().is_loopback();
        if is_local && !grants.allowed(scope, port) {
            return Err(refused());
        }
        if let Ok(socket) = TcpStream::connect(address).await {
            return Ok((socket, is_local));
        }
    }
    Err(io::Error::new(
        io::ErrorKind::ConnectionRefused,
        "Browser destination unavailable",
    ))
}

async fn reply(socket: &mut TcpStream, status: u8) -> io::Result<()> {
    socket.write_all(&[5, status, 0, 1, 0, 0, 0, 0, 0, 0]).await
}

fn invalid_frame() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid Browser proxy request")
}

fn refused() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Browser destination refused",
    )
}

#[cfg(test)]
mod tests;
