//! Replay offline hook batches at startup and while the service is running.

use std::sync::Arc;
use std::time::Duration;

use exec_memory_protocol::errors::MemoryProtocolError;

use crate::db::DbHandle;
use crate::shutdown::ShutdownSignal;

use super::pipeline::ingest_single_event;
use super::spool::SpoolManager;

const POLL_INTERVAL: Duration = Duration::from_secs(2);
const MAX_RETRY_DELAY: Duration = Duration::from_secs(60);

/// A damaged batch stays on disk; independent later batches still replay.
pub(crate) async fn replay_once(
    db: &Arc<DbHandle>,
    spool: &SpoolManager,
    home_dir: Option<&str>,
) -> Result<usize, MemoryProtocolError> {
    let mut failures = 0;
    for path in spool.pending_files()? {
        let events = match SpoolManager::read_spool_file(&path) {
            Ok(events) => events,
            Err(_) => {
                failures += 1;
                continue;
            }
        };
        let home = home_dir.map(str::to_owned);
        let result = db
            .with_write(move |conn| {
                for event in &events {
                    ingest_single_event(conn, event, home.as_deref(), "user")?;
                }
                Ok(())
            })
            .await;
        if result.is_err() || SpoolManager::delete_spool_file(&path).is_err() {
            failures += 1;
        }
    }
    if failures > 0 {
        tracing::warn!(target: "exec-memoryd", failures, "offline hook batches remain pending for retry");
    }
    Ok(failures)
}

pub(crate) async fn run_replay_worker(
    db: Arc<DbHandle>,
    spool: SpoolManager,
    home_dir: Option<String>,
    mut shutdown: ShutdownSignal,
) {
    let mut retry_delay = POLL_INTERVAL;
    loop {
        let failed = match replay_once(&db, &spool, home_dir.as_deref()).await {
            Ok(count) => count > 0,
            Err(_error) => {
                tracing::warn!(target: "exec-memoryd", "offline hook replay failed");
                true
            }
        };
        let delay = if failed {
            let current = retry_delay;
            retry_delay = (retry_delay * 2).min(MAX_RETRY_DELAY);
            current
        } else {
            retry_delay = POLL_INTERVAL;
            POLL_INTERVAL
        };
        tokio::select! {
            _ = shutdown.recv() => break,
            _ = tokio::time::sleep(delay) => {}
        }
    }
}
