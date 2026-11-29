//! Run-owned socket admission and worker shutdown.

use std::future::Future;
use std::io;

use tokio::sync::watch;
use tokio::task::JoinSet;

const MAX_CONNECTIONS: usize = 8;

pub(super) async fn serve<S, A, Accept, Handle>(
    mut stop: watch::Receiver<bool>,
    accept: impl Fn() -> Accept,
    handle: impl Fn(S) -> Handle,
) where
    Accept: Future<Output = io::Result<(S, A)>>,
    Handle: Future<Output = io::Result<()>> + Send + 'static,
{
    let mut workers = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = stop.changed() => break,
            result = workers.join_next(), if !workers.is_empty() => {
                match result {
                    Some(Ok(Err(_))) => tracing::debug!(target: "sandbox", code = "relay_connection_closed", "Sandbox relay connection ended"),
                    Some(Err(error)) if error.is_panic() => tracing::warn!(target: "sandbox", code = "relay_worker_failed", "Sandbox relay worker failed"),
                    _ => {}
                }
            }
            accepted = accept(), if workers.len() < MAX_CONNECTIONS => {
                match accepted {
                    Ok((stream, _)) => { workers.spawn(handle(stream)); }
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => {
                        tracing::warn!(target: "sandbox", code = "relay_accept_failed", "Sandbox relay could not accept a connection");
                        break;
                    }
                }
            }
        }
    }
    workers.shutdown().await;
}
