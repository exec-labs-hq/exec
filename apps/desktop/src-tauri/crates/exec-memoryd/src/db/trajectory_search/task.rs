//! The background task that builds the external trajectory index while the daemon serves.

use std::sync::Arc;
use std::time::Duration;

use super::{backfill_batch, reconcile, Phase, Progress};
use crate::db::DbHandle;
use crate::shutdown::ShutdownSignal;

/// Pause between batches, so searches and ingest interleave with the build.
const BETWEEN_BATCHES: Duration = Duration::from_millis(40);
/// Wait after a failed batch. The build resumes from its stored cursor, so a retry loses nothing.
const RETRY_AFTER: Duration = Duration::from_secs(30);
/// A build that keeps failing stops rather than retrying forever; the next start tries again.
const MAX_FAILURES: u32 = 5;

/// Applies the switches, then builds until the external index is ready. Returns when there is
/// nothing left to build, on shutdown, or after repeated failures.
pub async fn run(db: Arc<DbHandle>, build: bool, cutover: bool, mut shutdown: ShutdownSignal) {
    let mut phase = match db
        .with_write_quiet(move |conn| reconcile(conn, build, cutover))
        .await
    {
        Ok(phase) => phase,
        Err(_error) => {
            tracing::warn!(target: "exec-memoryd", "trajectory search could not be prepared");
            return;
        }
    };
    let mut failures = 0;
    while phase == Phase::Building {
        let step = tokio::select! {
            _ = shutdown.recv() => return,
            step = db.with_write_quiet(backfill_batch) => step,
        };
        match step {
            Ok(Progress::More { .. }) => {
                failures = 0;
                tokio::select! {
                    _ = shutdown.recv() => return,
                    _ = tokio::time::sleep(BETWEEN_BATCHES) => {}
                }
            }
            Ok(Progress::Ready | Progress::Idle) => {
                // Cutover is only offered once the build is complete, and applies the switch.
                phase = match db
                    .with_write_quiet(move |conn| reconcile(conn, build, cutover))
                    .await
                {
                    Ok(phase) => phase,
                    Err(_error) => {
                        tracing::warn!(target: "exec-memoryd", "trajectory search cutover failed");
                        return;
                    }
                };
            }
            Err(_error) => {
                failures += 1;
                tracing::warn!(target: "exec-memoryd", failures, max_failures = MAX_FAILURES, "trajectory search build failed");
                if failures >= MAX_FAILURES {
                    return;
                }
                tokio::select! {
                    _ = shutdown.recv() => return,
                    _ = tokio::time::sleep(RETRY_AFTER) => {}
                }
            }
        }
    }
}
